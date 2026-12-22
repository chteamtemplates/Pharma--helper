import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  ARGON2_OPTIONS,
  AuthError,
  AuthService,
  hasPermission,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from '../services/auth-service';
import type { AddressInfo } from 'node:net';
import type { Request, Response } from 'express';
import { sessions, users } from '../db/schema';
import { eq } from 'drizzle-orm';
import { SlidingWindowRateLimiter } from '../services/rate-limit';
import { clearSessionCookie, isHttpsRequest, setSessionCookie } from './middleware';
import { createApiApp } from '../../../server';

async function setupTestAuth() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const auth = new AuthService(conn.db);
  return { conn, auth };
}

test('Argon2id hashes and verifies passwords using explicit Phase 0 cost parameters', async () => {
  assert.equal(ARGON2_OPTIONS.memoryCost, 19456);
  assert.equal(ARGON2_OPTIONS.timeCost, 2);
  assert.equal(ARGON2_OPTIONS.parallelism, 1);

  const hash = await hashPassword('Pharmacie2026!');
  assert.ok(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$'));
  assert.equal(await verifyPassword(hash, 'Pharmacie2026!'), true);
  assert.equal(await verifyPassword(hash, 'WrongPassword!'), false);
});

test('Public registration always forces student role and rejects duplicates', async () => {
  const { conn, auth } = await setupTestAuth();
  try {
    const created = await auth.registerStudent({
      username: 'Amina.Pharm',
      email: 'amina@univ-alger.dz',
      password: 'StrongPassword123',
      fullName: 'Amina Benali',
      studyYear: 3,
      universityId: 'univ-alger',
      preferredLocale: 'fr',
      role: 'admin', // attempted privilege escalation must be ignored
    });

    assert.equal(created.username, 'amina.pharm');
    assert.equal(created.role, 'student');
    assert.equal(created.studyYear, 3);

    await assert.rejects(
      () =>
        auth.registerStudent({
          username: 'amina.pharm',
          password: 'AnotherPassword123',
          fullName: 'Duplicate User',
          studyYear: 1,
        }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 409
    );
  } finally {
    await conn.close();
  }
});

test('Initial admin claim works once, locks atomically against concurrent claims, and rejects repeated claims', async () => {
  const { conn, auth } = await setupTestAuth();
  try {
    assert.equal(await auth.isAdminClaimed(), false);

    // Simulate two simultaneous initial admin claim requests racing on an unclaimed DB
    const results = await Promise.allSettled([
      auth.claimInitialAdmin({
        username: 'chief.admin',
        fullName: 'Dr. Karim Admin',
        password: 'AdminSecretPassword2026',
      }),
      auth.claimInitialAdmin({
        username: 'rival.admin',
        fullName: 'Rival Admin',
        password: 'RivalSecretPassword2026',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1, 'Exactly one concurrent initial admin claim must succeed');
    assert.equal(rejected.length, 1, 'Concurrent second initial admin claim must be rejected');
    assert.equal(
      rejected[0].status === 'rejected' &&
        rejected[0].reason instanceof AuthError &&
        rejected[0].reason.statusCode === 409,
      true
    );

    const admins = await conn.db.select().from(users).where(eq(users.role, 'admin')).all();
    assert.equal(admins.length, 1);
    assert.equal(await auth.isAdminClaimed(), true);

    await assert.rejects(
      () =>
        auth.claimInitialAdmin({
          username: 'second.admin',
          fullName: 'Intruder',
          password: 'AdminSecretPassword999',
        }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 409
    );
  } finally {
    await conn.close();
  }
});

test('ADMIN_INITIAL_PASSWORD only initializes an admin when none exists and never overwrites an existing admin password on restart', async () => {
  const prevEnv = process.env.ADMIN_INITIAL_PASSWORD;
  try {
    // Case 1: Admin claimed via UI first; later restart with ADMIN_INITIAL_PASSWORD must NOT overwrite it
    delete process.env.ADMIN_INITIAL_PASSWORD;
    const setup1 = await setupTestAuth();
    try {
      await setup1.auth.claimInitialAdmin({
        username: 'claimed.admin',
        fullName: 'Claimed Admin',
        password: 'OriginalClaimedPassword2026!',
      });

      process.env.ADMIN_INITIAL_PASSWORD = 'DifferentEnvPassword2026!';
      await setup1.auth.syncEnvAdminIfConfigured();

      const okWithOriginal = await setup1.auth.login({
        username: 'claimed.admin',
        password: 'OriginalClaimedPassword2026!',
      });
      assert.equal(okWithOriginal.user.role, 'admin');

      await assert.rejects(
        () =>
          setup1.auth.login({
            username: 'claimed.admin',
            password: 'DifferentEnvPassword2026!',
          }),
        (err: unknown) => err instanceof AuthError && err.statusCode === 401
      );
    } finally {
      await setup1.conn.close();
    }

    // Case 2: Fresh DB bootstrapped via env var; subsequent restart with a changed env password must NOT overwrite it
    const setup2 = await setupTestAuth();
    try {
      process.env.ADMIN_INITIAL_PASSWORD = 'InitialEnvPassword2026!';
      await setup2.auth.syncEnvAdminIfConfigured();
      assert.equal(await setup2.auth.isAdminClaimed(), true);

      process.env.ADMIN_INITIAL_PASSWORD = 'RotatedEnvPassword9999!';
      await setup2.auth.syncEnvAdminIfConfigured();

      const okFirst = await setup2.auth.login({
        username: 'admin',
        password: 'InitialEnvPassword2026!',
      });
      assert.equal(okFirst.user.role, 'admin');

      await assert.rejects(
        () =>
          setup2.auth.login({
            username: 'admin',
            password: 'RotatedEnvPassword9999!',
          }),
        (err: unknown) => err instanceof AuthError && err.statusCode === 401
      );
    } finally {
      await setup2.conn.close();
    }
  } finally {
    if (prevEnv === undefined) {
      delete process.env.ADMIN_INITIAL_PASSWORD;
    } else {
      process.env.ADMIN_INITIAL_PASSWORD = prevEnv;
    }
  }
});

test('Login creates hashed session tokens, validates expiry, prunes expired sessions, and revokes cleanly', async () => {
  const { conn, auth } = await setupTestAuth();
  try {
    await auth.registerStudent({
      username: 'yacine99',
      password: 'ValidPassword2026',
      fullName: 'Yacine Khelifi',
      studyYear: 2,
    });

    const loginRes = await auth.login({
      username: 'yacine99',
      password: 'ValidPassword2026',
    });
    assert.equal(loginRes.user.username, 'yacine99');

    // Stored session must use SHA-256 hash, not raw token
    const storedHash = hashSessionToken(loginRes.token);
    assert.notEqual(storedHash, loginRes.token);

    const resolved = await auth.authenticateSessionToken(loginRes.token);
    assert.equal(resolved?.id, loginRes.user.id);

    // Create an expired session and verify pruneExpiredSessions deletes only expired rows
    const expired = await auth.createSession(loginRes.user.id, {}, -10_000);
    const prunedCount = await auth.pruneExpiredSessions();
    assert.equal(prunedCount, 1);

    const remainingRows = await conn.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, loginRes.user.id))
      .all();
    assert.equal(remainingRows.length, 1);
    assert.equal(await auth.authenticateSessionToken(expired.rawToken), null);
    assert.equal((await auth.authenticateSessionToken(loginRes.token))?.id, loginRes.user.id);

    // Revoke active session
    await auth.revokeSessionToken(loginRes.token);
    assert.equal(await auth.authenticateSessionToken(loginRes.token), null);
  } finally {
    await conn.close();
  }
});

test('Changing a user role immediately invalidates all of their active sessions', async () => {
  const { conn, auth } = await setupTestAuth();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'main.admin',
      fullName: 'Main Admin',
      password: 'AdminPassword12345',
    });
    const user = await auth.registerStudent({
      username: 'sara.mod',
      password: 'SaraPassword2026',
      fullName: 'Sara Boudiaf',
      studyYear: 5,
    });

    const userLogin = await auth.login({
      username: 'sara.mod',
      password: 'SaraPassword2026',
    });
    assert.equal((await auth.authenticateSessionToken(userLogin.token))?.role, 'student');

    const promoted = await auth.assignUserRole(admin.id, user.id, 'moderator');
    assert.equal(promoted.role, 'moderator');

    // Existing session issued before role change must be revoked
    assert.equal(await auth.authenticateSessionToken(userLogin.token), null);

    // Fresh login succeeds with updated role
    const freshLogin = await auth.login({
      username: 'sara.mod',
      password: 'SaraPassword2026',
    });
    assert.equal(freshLogin.user.role, 'moderator');
  } finally {
    await conn.close();
  }
});

test('RBAC cleanly separates student, moderator, and admin permissions', () => {
  assert.equal(hasPermission('student', 'study:read'), true);
  assert.equal(hasPermission('student', 'questions:review'), false);
  assert.equal(hasPermission('student', 'curriculum:write'), false);
  assert.equal(hasPermission('student', 'users:manage'), false);

  assert.equal(hasPermission('moderator', 'questions:review'), true);
  assert.equal(hasPermission('moderator', 'reports:triage'), true);
  assert.equal(hasPermission('moderator', 'moderator:workspace'), true);
  assert.equal(hasPermission('moderator', 'curriculum:write'), false);
  assert.equal(hasPermission('moderator', 'users:manage'), false);
  assert.equal(hasPermission('moderator', 'settings:write'), false);

  assert.equal(hasPermission('admin', 'curriculum:write'), true);
  assert.equal(hasPermission('admin', 'users:manage'), true);
  assert.equal(hasPermission('admin', 'audit:read'), true);
  assert.equal(hasPermission('admin', 'admin:console'), true);
});

test('Student can export and delete their account data, while sole admin cannot self-delete', async () => {
  const { conn, auth } = await setupTestAuth();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'admin1',
      fullName: 'Main Admin',
      password: 'AdminPassword12345',
    });
    const student = await auth.registerStudent({
      username: 'student.export',
      password: 'StudentPassword123',
      fullName: 'Meriem Export',
      studyYear: 4,
    });

    const exported = await auth.exportUserData(student.id);
    assert.equal((exported.profile as { username: string }).username, 'student.export');
    assert.equal('passwordHash' in (exported.profile as Record<string, unknown>), false);

    await auth.deleteUserAccount(student.id);
    await assert.rejects(
      () => auth.login({ username: 'student.export', password: 'StudentPassword123' }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 401
    );

    await assert.rejects(
      () => auth.deleteUserAccount(admin.id),
      (err: unknown) => err instanceof AuthError && err.statusCode === 409
    );
  } finally {
    await conn.close();
  }
});

test('SlidingWindowRateLimiter enforces request ceiling and resets after window', () => {
  const limiter = new SlidingWindowRateLimiter(3, 60_000);
  const t0 = 1_000_000;

  assert.equal(limiter.check('ip:1', t0).allowed, true);
  assert.equal(limiter.check('ip:1', t0 + 100).allowed, true);
  assert.equal(limiter.check('ip:1', t0 + 200).allowed, true);

  const blocked = limiter.check('ip:1', t0 + 300);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  assert.equal(limiter.check('ip:1', t0 + 61_000).allowed, true);
});

test('Proxy HTTPS detection emits Secure; SameSite=None; Partitioned for Cloud Run / AI Studio proxies and SameSite=Lax for local HTTP', () => {
  function makeMockReq(overrides: {
    secure?: boolean;
    protocol?: string;
    headers?: Record<string, string | string[] | undefined>;
  }): Request {
    return {
      secure: overrides.secure ?? false,
      protocol: overrides.protocol ?? 'http',
      headers: overrides.headers ?? {},
    } as unknown as Request;
  }

  function captureCookieHeader(req: Request, clear = false): string {
    const headers = new Map<string, string | string[]>();
    const res = {
      getHeader: (name: string) => headers.get(name.toLowerCase()),
      setHeader: (name: string, val: string | string[]) => {
        headers.set(name.toLowerCase(), val);
      },
    } as unknown as Response;

    if (clear) {
      clearSessionCookie(req, res);
    } else {
      setSessionCookie(req, res, 'test-token-value-123456', new Date(Date.now() + 60_000).toISOString());
    }
    const raw = headers.get('set-cookie');
    return Array.isArray(raw) ? raw.join('; ') : String(raw ?? '');
  }

  // Plain local HTTP request -> SameSite=Lax without Secure
  const localReq = makeMockReq({ headers: { host: 'localhost:3000', origin: 'http://localhost:3000' } });
  assert.equal(isHttpsRequest(localReq), false);
  const localCookie = captureCookieHeader(localReq);
  assert.match(localCookie, /SameSite=Lax/);
  assert.doesNotMatch(localCookie, /Secure/);

  // Multi-hop x-forwarded-proto
  const xfpReq = makeMockReq({ headers: { 'x-forwarded-proto': 'https, http', host: '127.0.0.1:3000' } });
  assert.equal(isHttpsRequest(xfpReq), true);
  const xfpCookie = captureCookieHeader(xfpReq);
  assert.match(xfpCookie, /Secure/);
  assert.match(xfpCookie, /SameSite=None/);
  assert.match(xfpCookie, /Partitioned/);

  // Cloud Run host or HTTPS Origin even if proxy drops X-Forwarded-Proto
  const cloudRunReq = makeMockReq({
    headers: {
      host: 'ais-dev-example.europe-west2.run.app',
      origin: 'https://ais-dev-example.europe-west2.run.app',
    },
  });
  assert.equal(isHttpsRequest(cloudRunReq), true);
  const cloudRunCookie = captureCookieHeader(cloudRunReq);
  assert.match(cloudRunCookie, /Secure; SameSite=None; Partitioned/);

  const clearedCloudRunCookie = captureCookieHeader(cloudRunReq, true);
  assert.match(clearedCloudRunCookie, /Max-Age=0/);
  assert.match(clearedCloudRunCookie, /Secure; SameSite=None; Partitioned/);
});

test('HTTP admin login sets session cookie, authenticates /api/admin/full-backups, and logout invalidates subsequent calls', async () => {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const { app, authService } = await createApiApp(conn, { skipStartupReconciliation: true });
  await authService.claimInitialAdmin({
    username: 'admin',
    fullName: 'Platform Admin',
    password: 'StrongAdminPassword2026!',
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Unauthenticated full-backups returns 401 UNAUTHENTICATED
    const unauthRes = await fetch(`${baseUrl}/api/admin/full-backups`);
    assert.equal(unauthRes.status, 401);
    const unauthBody = (await unauthRes.json()) as { code?: string };
    assert.equal(unauthBody.code, 'UNAUTHENTICATED');

    // 2. Login behind simulated HTTPS proxy emits Partitioned Secure SameSite=None cookie
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-Proto': 'https',
        'X-Forwarded-Host': 'ais-dev-test.europe-west2.run.app',
        Origin: 'https://ais-dev-test.europe-west2.run.app',
      },
      body: JSON.stringify({
        username: 'admin',
        password: 'StrongAdminPassword2026!',
      }),
    });
    assert.equal(loginRes.status, 200);
    const setCookieHeader = loginRes.headers.get('set-cookie') ?? '';
    assert.match(setCookieHeader, /ph_session=/);
    assert.match(setCookieHeader, /Secure/);
    assert.match(setCookieHeader, /SameSite=None/);
    assert.match(setCookieHeader, /Partitioned/);

    const cookiePair = setCookieHeader.split(';')[0] ?? '';

    // 3. Revalidating /api/auth/me and /api/admin/full-backups succeeds with cookie
    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(meRes.status, 200);
    const meBody = (await meRes.json()) as { user: { role: string } | null };
    assert.equal(meBody.user?.role, 'admin');

    // 3b. Duplicate ph_session cookies (e.g. stale unpartitioned + new Partitioned) still authenticate via valid token
    const duplicateCookieRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: `ph_session=stale-unpartitioned-token-value-123456; ${cookiePair}` },
    });
    assert.equal(duplicateCookieRes.status, 200);
    const duplicateBody = (await duplicateCookieRes.json()) as {
      user: { role: string } | null;
      devAuthDiagnostics?: {
        phSessionCookieCount: number;
        cookieDerivedHashExists: boolean;
        storedHashExists: boolean;
        storedHashLength: number | null;
        cookieDerivedHashLength: number | null;
        encodingType: string;
        hashEqualityResult: boolean | null;
        databaseHostnameMatch: boolean | null;
      };
    };
    assert.equal(duplicateBody.user?.role, 'admin');
    if (duplicateBody.devAuthDiagnostics) {
      assert.equal(duplicateBody.devAuthDiagnostics.phSessionCookieCount, 2);
      assert.equal(duplicateBody.devAuthDiagnostics.cookieDerivedHashExists, true);
      assert.equal(duplicateBody.devAuthDiagnostics.storedHashExists, true);
      assert.equal(duplicateBody.devAuthDiagnostics.storedHashLength, 64);
      assert.equal(duplicateBody.devAuthDiagnostics.cookieDerivedHashLength, 64);
      assert.equal(duplicateBody.devAuthDiagnostics.encodingType, 'sha256-hex');
      assert.equal(duplicateBody.devAuthDiagnostics.hashEqualityResult, true);
      assert.equal(duplicateBody.devAuthDiagnostics.databaseHostnameMatch, true);
    }

    const fullBackupsRes = await fetch(`${baseUrl}/api/admin/full-backups`, {
      headers: { Cookie: `ph_session=stale-unpartitioned-token-value-123456; ${cookiePair}` },
    });
    assert.equal(fullBackupsRes.status, 200);

    // 4. Logout clears cookie and revokes valid session even when shadowed by stale cookie
    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: {
        Cookie: `ph_session=stale-unpartitioned-token-value-123456; ${cookiePair}`,
        'X-Requested-With': 'XMLHttpRequest',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(logoutRes.status, 200);
    const logoutSetCookie = logoutRes.headers.get('set-cookie') ?? '';
    assert.match(logoutSetCookie, /Max-Age=0/);
    assert.match(logoutSetCookie, /Partitioned/);

    const afterLogoutRes = await fetch(`${baseUrl}/api/admin/full-backups`, {
      headers: { Cookie: cookiePair },
    });
    assert.equal(afterLogoutRes.status, 401);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});
