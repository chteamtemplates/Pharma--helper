import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApiApp } from '../../../server';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';
import {
  FREE_DAILY_AI_LIMIT,
  AuthService,
  computeUserQuota,
  getAlgiersDateString,
  getNextAlgiersMidnightIso,
} from '../services/auth-service';
import {
  SubscriptionService,
  computeExtendedProExpiry,
  ensureSubscriptionSchema,
  generateReferenceCode,
} from '../services/subscription-service';
import { getPublicSupportConfig } from '../services/google-oauth';

function copyMigrationsBefore(targetName: string): { dir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-sub-mig-'));
  const realDir = getMigrationsDir();
  for (const file of fs.readdirSync(realDir).sort()) {
    if (file.endsWith('.sql') && file < targetName) {
      fs.copyFileSync(path.join(realDir, file), path.join(tmpDir, file));
    }
  }
  return {
    dir: tmpDir,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function setupLocalMemoryEnv() {
  const prev = {
    DATABASE_PROVIDER: process.env.DATABASE_PROVIDER,
    SQLITE_PATH: process.env.SQLITE_PATH,
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  return () => {
    if (prev.DATABASE_PROVIDER === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prev.DATABASE_PROVIDER;
    if (prev.SQLITE_PATH === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prev.SQLITE_PATH;
    if (prev.TURSO_DATABASE_URL === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prev.TURSO_DATABASE_URL;
    if (prev.TURSO_AUTH_TOKEN === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prev.TURSO_AUTH_TOKEN;
  };
}

test('0026_subscriptions_and_pro migration preserves existing rows and backfills legacy pro users', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const pre = copyMigrationsBefore('0026_subscriptions_and_pro.sql');
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, pre.dir);

    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year, plan, daily_ai_count, daily_ai_date)
       VALUES ('u-free', 'free.user', 'hash', 'Free User', 'student', 2, 'free', 4, '2026-12-29')`
    );
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year, plan)
       VALUES ('u-legacy-pro', 'legacy.pro', 'hash', 'Legacy Pro', 'student', 3, 'pro')`
    );

    // Apply all migrations including 0026
    const applied = await runMigrations(conn);
    assert.ok(applied.includes('0026_subscriptions_and_pro.sql'));

    // Re-running ensureSubscriptionSchema must be completely idempotent
    await ensureSubscriptionSchema(conn);

    const freeRow = await conn.queryGet<{ plan_tier: string; pro_expires_at: string | null; daily_ai_count: number }>(
      `SELECT plan_tier, pro_expires_at, daily_ai_count FROM users WHERE id = 'u-free'`
    );
    assert.equal(freeRow?.plan_tier, 'free');
    assert.equal(freeRow?.pro_expires_at, null);
    assert.equal(freeRow?.daily_ai_count, 4);

    const proRow = await conn.queryGet<{ plan_tier: string }>(
      `SELECT plan_tier FROM users WHERE id = 'u-legacy-pro'`
    );
    assert.equal(proRow?.plan_tier, 'pro');
  } finally {
    conn.close();
    pre.cleanup();
    restoreEnv();
  }
});

test('effective plan computation & Africa/Algiers midnight reset boundary', () => {
  assert.equal(FREE_DAILY_AI_LIMIT, 10);

  // 2026-12-29 22:59:59 UTC == 2026-12-29 23:59:59 Africa/Algiers (UTC+1)
  const beforeMidnight = new Date('2026-12-29T22:59:59.000Z');
  assert.equal(getAlgiersDateString(beforeMidnight), '2026-12-29');
  assert.equal(getNextAlgiersMidnightIso(beforeMidnight), '2026-12-29T23:00:00.000Z');

  // 2026-12-29 23:00:00 UTC == 2026-12-30 00:00:00 Africa/Algiers
  const atMidnight = new Date('2026-12-29T23:00:00.000Z');
  assert.equal(getAlgiersDateString(atMidnight), '2026-12-30');
  assert.equal(getNextAlgiersMidnightIso(atMidnight), '2026-12-30T23:00:00.000Z');

  // Free user with 4 used today
  const freeQuota = computeUserQuota(
    { role: 'student', planTier: 'free', dailyAiCount: 4, dailyAiDate: '2026-12-29' },
    beforeMidnight
  );
  assert.equal(freeQuota.tier, 'free');
  assert.equal(freeQuota.isPro, false);
  assert.equal(freeQuota.isAdmin, false);
  assert.equal(freeQuota.dailyLimit, 10);
  assert.equal(freeQuota.usedToday, 4);
  assert.equal(freeQuota.remainingToday, 6);

  // Same user after Algiers midnight resets to 0
  const resetQuota = computeUserQuota(
    { role: 'student', planTier: 'free', dailyAiCount: 10, dailyAiDate: '2026-12-29' },
    atMidnight
  );
  assert.equal(resetQuota.usedToday, 0);
  assert.equal(resetQuota.remainingToday, 10);

  // Active Pro (future expiry)
  const activePro = computeUserQuota(
    {
      role: 'student',
      planTier: 'pro',
      proExpiresAt: '2027-03-01T00:00:00.000Z',
      dailyAiCount: 42,
      dailyAiDate: '2026-12-29',
    },
    beforeMidnight
  );
  assert.equal(activePro.tier, 'pro');
  assert.equal(activePro.isPro, true);
  assert.equal(activePro.dailyLimit, null);
  assert.equal(activePro.remainingToday, null);

  // Active Pro (permanent / null expiry)
  const permanentPro = computeUserQuota(
    { role: 'student', planTier: 'pro', proExpiresAt: null },
    beforeMidnight
  );
  assert.equal(permanentPro.isPro, true);
  assert.equal(permanentPro.dailyLimit, null);

  // Expired Pro falls back cleanly to free
  const expiredPro = computeUserQuota(
    {
      role: 'student',
      planTier: 'pro',
      proExpiresAt: '2026-12-29T12:00:00.000Z',
      dailyAiCount: 10,
      dailyAiDate: '2026-12-29',
    },
    beforeMidnight
  );
  assert.equal(expiredPro.tier, 'free');
  assert.equal(expiredPro.isPro, false);
  assert.equal(expiredPro.dailyLimit, 10);
  assert.equal(expiredPro.remainingToday, 0);

  // Admin is always unlimited
  const adminQuota = computeUserQuota(
    { role: 'admin', planTier: 'free', dailyAiCount: 99, dailyAiDate: '2026-12-29' },
    beforeMidnight
  );
  assert.equal(adminQuota.isAdmin, true);
  assert.equal(adminQuota.dailyLimit, null);
  assert.equal(adminQuota.remainingToday, null);
});

test('subscription request deduplication, PH-XXXX format, and expiry extension', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await conn.execute(
      `INSERT INTO users (id, username, email, password_hash, full_name, role, study_year)
       VALUES ('u-stu-1', 'amine.ph', 'amine@example.com', 'hash', 'Amine Student', 'student', 2)`
    );
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year)
       VALUES ('u-adm-1', 'admin.ph', 'hash', 'Admin User', 'admin', 6)`
    );

    const fixedNow = new Date('2026-12-29T12:00:00.000Z');
    const svc = new SubscriptionService(conn, () => fixedNow);

    // Reference code format
    const sampleCode = generateReferenceCode();
    assert.match(sampleCode, /^PH-[A-Z2-9]{4}$/);

    // First pending request created
    const first = await svc.createOrUpdatePendingRequest('u-stu-1', {
      contactChannel: 'telegram',
      contactHandle: '@amine_dz',
      requestedDuration: '1m',
      message: 'Je souhaite activer Pro.',
    });
    assert.equal(first.updatedExisting, false);
    assert.match(first.request.referenceCode, /^PH-[A-Z2-9]{4}$/);

    // Second submission updates existing pending request (no duplicate spam)
    const second = await svc.createOrUpdatePendingRequest('u-stu-1', {
      contactChannel: 'telegram',
      contactHandle: '@amine_updated',
      requestedDuration: 'semester',
      message: 'Updated note',
    });
    assert.equal(second.updatedExisting, true);
    assert.equal(second.request.id, first.request.id);
    assert.equal(second.request.referenceCode, first.request.referenceCode);
    assert.equal(second.request.contactHandle, '@amine_updated');

    // Approve for 30 days
    const approved = await svc.approveRequest(first.request.id, 'u-adm-1', {
      durationDays: 30,
      adminNote: 'OK Telegram',
    });
    assert.equal(approved.request.status, 'approved');
    assert.equal(approved.user.planTier, 'pro');
    assert.equal(approved.user.proExpiresAt, '2027-01-28T12:00:00.000Z');

    // Extending an active future expiry adds on top of existing expiry (not resetting to now)
    const extended = computeExtendedProExpiry(approved.user.proExpiresAt, 90, fixedNow);
    assert.equal(extended, '2027-04-28T12:00:00.000Z');

    // Permanent Pro override -> null expiry
    const permanent = await svc.setUserPlanDirect('u-stu-1', 'u-adm-1', {
      planTier: 'pro',
      durationDays: null,
    });
    assert.equal(permanent.isPro, true);
    assert.equal(permanent.proExpiresAt, null);

    // Downgrade to free
    const downgraded = await svc.setUserPlanDirect('u-stu-1', 'u-adm-1', {
      planTier: 'free',
    });
    assert.equal(downgraded.isPro, false);
    assert.equal(downgraded.planTier, 'free');
  } finally {
    conn.close();
    restoreEnv();
  }
});

test('HTTP routes enforce 401/403 RBAC, 429 STUDIO_DAILY_QUOTA_REACHED, and safe public contact config', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const prevEmail = process.env.PUBLIC_CONTACT_EMAIL;
  const prevGmailUser = process.env.GMAIL_USER;
  const prevGmailPass = process.env.GMAIL_APP_PASSWORD;
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGroq = process.env.GROQ_API_KEY;
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;
  const prevNvidia = process.env.NVIDIA_API_KEY;

  delete process.env.PUBLIC_CONTACT_EMAIL;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GROQ_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.NVIDIA_API_KEY;
  process.env.GMAIL_USER = 'support@pharma-test.dz';
  process.env.GMAIL_APP_PASSWORD = 'super-secret-app-password-should-never-leak';

  const fixedNow = new Date('2026-12-29T12:00:00.000Z');
  const conn = await createDatabase(':memory:');
  let server: ReturnType<Awaited<ReturnType<typeof createApiApp>>['app']['listen']> | null = null;
  try {
    await runMigrations(conn);
    const auth = new AuthService(conn);

    // Seed student, moderator, and admin
    await conn.execute(
      `INSERT INTO users (id, username, email, password_hash, full_name, role, study_year, plan, plan_tier, daily_ai_count, daily_ai_date)
       VALUES ('u-s1', 'stu.quota', 'stu@example.com', 'hash', 'Student Quota', 'student', 2, 'free', 'free', 10, '2026-12-29')`
    );
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year, plan, plan_tier, daily_ai_count, daily_ai_date)
       VALUES ('u-m1', 'mod.user', 'hash', 'Mod User', 'moderator', 5, 'free', 'free', 0, '2026-12-29')`
    );
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year, plan, plan_tier, daily_ai_count, daily_ai_date)
       VALUES ('u-a1', 'adm.user', 'hash', 'Admin User', 'admin', 6, 'free', 'free', 25, '2026-12-29')`
    );

    const stuSession = await auth.createSession('u-s1');
    const modSession = await auth.createSession('u-m1');
    const admSession = await auth.createSession('u-a1');

    const { app } = await createApiApp(conn, {
      nowProvider: () => fixedNow,
      skipStartupReconciliation: true,
    });
    server = app.listen(0);
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // Create study source via real endpoint (initializes study_sources lazily just like production)
    const srcRes = await fetch(`${base}/api/studio/sources`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${stuSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        title: 'Cours Pharmacologie',
        text: 'Contenu complet du cours de pharmacologie générale avec récepteurs et pharmacocinétique.',
      }),
    });
    assert.equal(srcRes.status, 201);
    const srcJson = (await srcRes.json()) as { source: { id: string } };
    const createdSourceId = srcJson.source.id;

    // Safe public config falls back cleanly to GMAIL_USER and NEVER leaks GMAIL_APP_PASSWORD
    const cfg = getPublicSupportConfig();
    assert.equal(cfg.contactEmail, 'support@pharma-test.dz');
    assert.equal(cfg.telegramUrl, 'https://t.me/Chahine00');
    assert.equal(cfg.telegramHandle, '@Chahine00');

    const infoRes = await fetch(`${base}/api/contact/info`);
    assert.equal(infoRes.status, 200);
    const infoBody = await infoRes.text();
    assert.ok(!infoBody.includes('super-secret-app-password'));

    // Unauthenticated -> 401
    const unauthStatus = await fetch(`${base}/api/subscription/status`);
    assert.equal(unauthStatus.status, 401);
    const unauthAdmin = await fetch(`${base}/api/admin/subscription/requests`);
    assert.equal(unauthAdmin.status, 401);

    // Student & Moderator -> 403 on admin endpoints
    const stuAdmin = await fetch(`${base}/api/admin/subscription/requests`, {
      headers: { Cookie: `ph_session=${stuSession.rawToken}` },
    });
    assert.equal(stuAdmin.status, 403);

    const modAdmin = await fetch(`${base}/api/admin/subscription/requests`, {
      headers: { Cookie: `ph_session=${modSession.rawToken}` },
    });
    assert.equal(modAdmin.status, 403);

    const stuOverride = await fetch(`${base}/api/admin/users/u-s1/plan`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${stuSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ planTier: 'pro' }),
    });
    assert.equal(stuOverride.status, 403);

    // Free student at 10/10 hits 429 STUDIO_DAILY_QUOTA_REACHED on 11th generation
    const genRes = await fetch(`${base}/api/studio/sources/${createdSourceId}/generate`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${stuSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ type: 'summary', language: 'mix' }),
    });
    assert.equal(genRes.status, 429);
    const genJson = (await genRes.json()) as { code?: string; usage?: { dailyLimit: number; usedToday: number } };
    assert.equal(genJson.code, 'STUDIO_DAILY_QUOTA_REACHED');
    assert.equal(genJson.usage?.dailyLimit, 10);
    assert.equal(genJson.usage?.usedToday, 10);

    // Admin at 25/day is NOT blocked by daily quota (gets past quota gate to AI provider check)
    const admSrcRes = await fetch(`${base}/api/studio/sources`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${admSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        title: 'Admin Source',
        text: 'Contenu complet du cours admin pour test de quota illimité.',
      }),
    });
    assert.equal(admSrcRes.status, 201);
    const admSrcJson = (await admSrcRes.json()) as { source: { id: string } };
    const admGenRes = await fetch(`${base}/api/studio/sources/${admSrcJson.source.id}/generate`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${admSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ type: 'summary', language: 'mix' }),
    });
    assert.notEqual(admGenRes.status, 429);

    // Student submits subscription request -> admin sees and approves it
    const reqRes = await fetch(`${base}/api/subscription/requests`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${stuSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        contactChannel: 'telegram',
        contactHandle: '@stu_quota',
        requestedDuration: 'semester',
      }),
    });
    assert.equal(reqRes.status, 201);
    const reqBody = (await reqRes.json()) as { request: { id: string; referenceCode: string } };
    assert.match(reqBody.request.referenceCode, /^PH-[A-Z2-9]{4}$/);

    const listRes = await fetch(`${base}/api/admin/subscription/requests?status=pending`, {
      headers: { Cookie: `ph_session=${admSession.rawToken}` },
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { requests: Array<{ id: string }> };
    assert.equal(listBody.requests.length, 1);

    const approveRes = await fetch(
      `${base}/api/admin/subscription/requests/${reqBody.request.id}/approve`,
      {
        method: 'POST',
        headers: {
          Cookie: `ph_session=${admSession.rawToken}`,
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({ durationDays: 90 }),
      }
    );
    assert.equal(approveRes.status, 200);

    // After approval, student status shows isPro=true and dailyLimit=null
    const afterStatus = await fetch(`${base}/api/subscription/status`, {
      headers: { Cookie: `ph_session=${stuSession.rawToken}` },
    });
    assert.equal(afterStatus.status, 200);
    const afterJson = (await afterStatus.json()) as { isPro: boolean; dailyLimit: number | null };
    assert.equal(afterJson.isPro, true);
    assert.equal(afterJson.dailyLimit, null);

    // Approved Pro student at 10/day is also NOT blocked by daily quota
    const proGenRes = await fetch(`${base}/api/studio/sources/${createdSourceId}/generate`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=${stuSession.rawToken}`,
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({ type: 'summary', language: 'mix' }),
    });
    assert.notEqual(proGenRes.status, 429);
  } finally {
    if (server) server.close();
    conn.close();
    if (prevEmail === undefined) delete process.env.PUBLIC_CONTACT_EMAIL;
    else process.env.PUBLIC_CONTACT_EMAIL = prevEmail;
    if (prevGmailUser === undefined) delete process.env.GMAIL_USER;
    else process.env.GMAIL_USER = prevGmailUser;
    if (prevGmailPass === undefined) delete process.env.GMAIL_APP_PASSWORD;
    else process.env.GMAIL_APP_PASSWORD = prevGmailPass;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = prevGroq;
    if (prevOpenRouter === undefined) delete process.env.OPENROUTER_API_KEY;
    else process.env.OPENROUTER_API_KEY = prevOpenRouter;
    if (prevNvidia === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = prevNvidia;
    restoreEnv();
  }
});
