import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildStudioAiFailureLog,
  computeAttemptTimeoutMs,
  DEFAULT_DB_RESERVE_MS,
  DEFAULT_EXTERNAL_PROVIDER_TIMEOUT_MS,
  DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS,
  DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS,
  DEFAULT_TOTAL_GENERATION_BUDGET_MS,
  MAX_SAFE_TOTAL_BUDGET_MS,
  MIN_ATTEMPT_BUDGET_MS,
  resolveStudyStudioTimeouts,
  VERCEL_MAX_DURATION_MS,
} from './study-studio-timeouts';

test('default Study Studio timeouts give gemini-helium 32s and stay safely inside Vercel 60s maxDuration', () => {
  const cfg = resolveStudyStudioTimeouts({});
  assert.equal(cfg.totalGenerationBudgetMs, DEFAULT_TOTAL_GENERATION_BUDGET_MS);
  assert.equal(cfg.geminiPrimaryTimeoutMs, 32_000);
  assert.equal(cfg.geminiFallbackTimeoutMs, 16_000);
  assert.equal(cfg.externalProviderTimeoutMs, 15_000);

  // Even when primary consumes its full 32s timeout, fallback still gets its full 16s budget + 3s DB reserve
  const netAiWindow = cfg.totalGenerationBudgetMs - cfg.dbReserveMs;
  assert.ok(
    cfg.geminiPrimaryTimeoutMs + cfg.geminiFallbackTimeoutMs <= netAiWindow,
    'Primary + fallback must fit inside total budget minus DB reserve'
  );
  assert.ok(
    cfg.totalGenerationBudgetMs + 6_000 <= VERCEL_MAX_DURATION_MS,
    'Total budget must leave headroom under Vercel 60s maxDuration'
  );
});

test('resolveStudyStudioTimeouts respects valid env overrides and safely clamps extremes/invalid values', () => {
  const custom = resolveStudyStudioTimeouts({
    STUDIO_TOTAL_GENERATION_BUDGET_MS: '54000',
    GEMINI_PRIMARY_TIMEOUT_MS: '35000',
    GEMINI_FALLBACK_TIMEOUT_MS: '14000',
    EXTERNAL_PROVIDER_TIMEOUT_MS: '12000',
  });
  assert.equal(custom.totalGenerationBudgetMs, 54_000);
  assert.equal(custom.geminiPrimaryTimeoutMs, 35_000);
  assert.equal(custom.geminiFallbackTimeoutMs, 14_000);
  assert.equal(custom.externalProviderTimeoutMs, 12_000);

  // Out-of-range overrides are clamped safely
  const clamped = resolveStudyStudioTimeouts({
    STUDIO_TOTAL_GENERATION_BUDGET_MS: '999999',
    GEMINI_PRIMARY_TIMEOUT_MS: '120000',
    GEMINI_FALLBACK_TIMEOUT_MS: '500',
    EXTERNAL_PROVIDER_TIMEOUT_MS: 'not-a-number',
  });
  assert.equal(clamped.totalGenerationBudgetMs, MAX_SAFE_TOTAL_BUDGET_MS);
  assert.equal(clamped.geminiPrimaryTimeoutMs, MAX_SAFE_TOTAL_BUDGET_MS - DEFAULT_DB_RESERVE_MS);
  assert.equal(clamped.geminiFallbackTimeoutMs, MIN_ATTEMPT_BUDGET_MS);
  assert.equal(clamped.externalProviderTimeoutMs, DEFAULT_EXTERNAL_PROVIDER_TIMEOUT_MS);

  // Invalid total budget falls back cleanly to default
  const invalid = resolveStudyStudioTimeouts({
    STUDIO_TOTAL_GENERATION_BUDGET_MS: 'abc',
    GEMINI_PRIMARY_TIMEOUT_MS: '28000.5',
  });
  assert.equal(invalid.totalGenerationBudgetMs, DEFAULT_TOTAL_GENERATION_BUDGET_MS);
  assert.equal(invalid.geminiPrimaryTimeoutMs, DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS);
  assert.equal(invalid.geminiFallbackTimeoutMs, DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS);
});

test('computeAttemptTimeoutMs returns remaining budget, respects cap, and returns 0 when exhausted', () => {
  const now = 100_000;
  const deadline = now + DEFAULT_TOTAL_GENERATION_BUDGET_MS;

  // Primary attempt at t=0 gets full 32s cap
  assert.equal(
    computeAttemptTimeoutMs({
      deadlineAt: deadline,
      nowMs: now,
      dbReserveMs: DEFAULT_DB_RESERVE_MS,
      perModelTimeoutCap: DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS,
      minAttemptBudgetMs: MIN_ATTEMPT_BUDGET_MS,
    }),
    32_000
  );

  // After primary times out at 32s, fallback still gets its full 16s cap
  assert.equal(
    computeAttemptTimeoutMs({
      deadlineAt: deadline,
      nowMs: now + 32_000,
      dbReserveMs: DEFAULT_DB_RESERVE_MS,
      perModelTimeoutCap: DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS,
      minAttemptBudgetMs: MIN_ATTEMPT_BUDGET_MS,
    }),
    16_000
  );

  // Exhausted budget returns 0
  assert.equal(
    computeAttemptTimeoutMs({
      deadlineAt: deadline,
      nowMs: deadline - 4_000,
      dbReserveMs: DEFAULT_DB_RESERVE_MS,
      perModelTimeoutCap: DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS,
      minAttemptBudgetMs: MIN_ATTEMPT_BUDGET_MS,
    }),
    0
  );
});

test('buildStudioAiFailureLog produces clean rounded structured payload without extra fields', () => {
  const entry = buildStudioAiFailureLog({
    provider: 'gemini-primary',
    model: 'gemini-helium',
    elapsedMs: 32012.7,
    timeoutMs: 32000,
    sourceCharCount: 41234,
    toolKind: 'quiz',
    httpStatus: 504,
    errorReason: 'timed out after 32000ms',
  });
  assert.deepEqual(entry, {
    provider: 'gemini-primary',
    model: 'gemini-helium',
    elapsedMs: 32013,
    timeoutMs: 32000,
    sourceCharCount: 41234,
    toolKind: 'quiz',
    httpStatus: 504,
    errorReason: 'timed out after 32000ms',
  });
});
