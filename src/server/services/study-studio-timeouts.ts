/**
 * Pure timeout budgeting and structured diagnostic helpers for Study Studio AI generation.
 *
 * Vercel Hobby function config in `vercel.json` sets `api/index.js` `maxDuration` to 60s.
 * Within that 60s ceiling:
 * - Total AI generation budget: 52s (leaves ~8s for cold start, auth, DB writes, and JSON response)
 * - DB reserve inside generation loop: 3s (leaves 49s net AI execution window)
 * - Primary model (`gemini-helium`) budget: 32s (realistic room for full-PDF thinking + JSON)
 * - Fallback Gemini (`gemini-3.5-flash-lite`) budget: 16s (leaves 16s+ even after a full 32s primary timeout)
 * - External fallback providers (`groq`, `openrouter`, `nvidia`): 15s cap (clamped to remaining budget)
 *
 * All values are safely overridable via env vars and clamped so primary/fallback never
 * push worst-case runtime past the configured Vercel `maxDuration`.
 */

export const VERCEL_MAX_DURATION_MS = 60_000;
export const MAX_SAFE_TOTAL_BUDGET_MS = 56_000;
export const MIN_SAFE_TOTAL_BUDGET_MS = 10_000;

export const DEFAULT_TOTAL_GENERATION_BUDGET_MS = 52_000;
export const DEFAULT_DB_RESERVE_MS = 3_000;
export const MIN_ATTEMPT_BUDGET_MS = 3_000;
export const DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS = 32_000;
export const DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS = 16_000;
export const DEFAULT_EXTERNAL_PROVIDER_TIMEOUT_MS = 15_000;
export const SDK_TIMEOUT_GRACE_MS = 500;

export interface StudyStudioTimeoutConfig {
  totalGenerationBudgetMs: number;
  dbReserveMs: number;
  minAttemptBudgetMs: number;
  geminiPrimaryTimeoutMs: number;
  geminiFallbackTimeoutMs: number;
  externalProviderTimeoutMs: number;
}

function parsePositiveIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (!raw || !raw.trim()) return fallback;
  const parsed = Number(raw.trim());
  if (!Number.isFinite(parsed) || !Number.isInteger(parsed)) return fallback;
  if (parsed < min) return min;
  if (parsed > max) return max;
  return parsed;
}

/**
 * Resolves Study Studio AI timeout budgets from environment variables with safe clamps.
 */
export function resolveStudyStudioTimeouts(
  env: Record<string, string | undefined> = process.env
): StudyStudioTimeoutConfig {
  const dbReserveMs = DEFAULT_DB_RESERVE_MS;
  const minAttemptBudgetMs = MIN_ATTEMPT_BUDGET_MS;
  const totalGenerationBudgetMs = parsePositiveIntEnv(
    env.STUDIO_TOTAL_GENERATION_BUDGET_MS,
    DEFAULT_TOTAL_GENERATION_BUDGET_MS,
    MIN_SAFE_TOTAL_BUDGET_MS,
    MAX_SAFE_TOTAL_BUDGET_MS
  );
  const netAiWindowMs = Math.max(minAttemptBudgetMs, totalGenerationBudgetMs - dbReserveMs);

  const geminiPrimaryTimeoutMs = parsePositiveIntEnv(
    env.GEMINI_PRIMARY_TIMEOUT_MS,
    Math.min(DEFAULT_GEMINI_PRIMARY_TIMEOUT_MS, netAiWindowMs),
    minAttemptBudgetMs,
    netAiWindowMs
  );
  const geminiFallbackTimeoutMs = parsePositiveIntEnv(
    env.GEMINI_FALLBACK_TIMEOUT_MS,
    Math.min(DEFAULT_GEMINI_FALLBACK_TIMEOUT_MS, netAiWindowMs),
    minAttemptBudgetMs,
    netAiWindowMs
  );
  const externalProviderTimeoutMs = parsePositiveIntEnv(
    env.EXTERNAL_PROVIDER_TIMEOUT_MS,
    Math.min(DEFAULT_EXTERNAL_PROVIDER_TIMEOUT_MS, netAiWindowMs),
    minAttemptBudgetMs,
    netAiWindowMs
  );

  return {
    totalGenerationBudgetMs,
    dbReserveMs,
    minAttemptBudgetMs,
    geminiPrimaryTimeoutMs,
    geminiFallbackTimeoutMs,
    externalProviderTimeoutMs,
  };
}

/**
 * Computes the timeout budget for an individual model attempt, or 0 if insufficient budget remains.
 */
export function computeAttemptTimeoutMs(params: {
  deadlineAt: number;
  nowMs: number;
  dbReserveMs: number;
  perModelTimeoutCap: number;
  minAttemptBudgetMs: number;
}): number {
  const remainingBudgetMs = params.deadlineAt - params.nowMs - params.dbReserveMs;
  if (remainingBudgetMs < params.minAttemptBudgetMs) {
    return 0;
  }
  return Math.max(
    params.minAttemptBudgetMs,
    Math.min(params.perModelTimeoutCap, remainingBudgetMs)
  );
}

export interface StudioAiFailureLogPayload {
  provider: string;
  model: string | null;
  elapsedMs: number;
  timeoutMs: number;
  sourceCharCount: number;
  toolKind: string;
  httpStatus: number | null;
  errorReason: string;
}

/**
 * Builds a structured, secret-free failure diagnostic object for runtime logs.
 */
export function buildStudioAiFailureLog(
  input: StudioAiFailureLogPayload
): StudioAiFailureLogPayload {
  return {
    provider: input.provider,
    model: input.model,
    elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
    timeoutMs: Math.max(0, Math.round(input.timeoutMs)),
    sourceCharCount: Math.max(0, Math.round(input.sourceCharCount)),
    toolKind: input.toolKind,
    httpStatus: typeof input.httpStatus === 'number' ? input.httpStatus : null,
    errorReason: input.errorReason,
  };
}
