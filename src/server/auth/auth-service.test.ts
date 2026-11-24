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
import { sessions, users } from '../db/schema';
import { eq } from 'drizzle-orm';
import { SlidingWindowRateLimiter } from '../services/rate-limit';

function setupTestAuth() {
  const conn = createDatabase(':memory:');
  runMigrations(conn.sqlite);
  seedDatabase(conn.db);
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
  const { conn, auth } = setupTestAuth();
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
    conn.close();
  }
});

test('Initial admin claim works once, locks atomically against concurrent claims, and rejects repeated claims', async () => {
  const { conn, auth } = setupTestAuth();
  try {
    assert.equal(auth.isAdminClaimed(), false);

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

    const admins = conn.db.select().from(users).where(eq(users.role, 'admin')).all();
    assert.equal(admins.length, 1);
    assert.equal(auth.isAdminClaimed(), true);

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
    conn.close();
  }
});

test('ADMIN_INITIAL_PASSWORD only initializes an admin when none exists and never overwrites an existing admin password on restart', async () => {
  const prevEnv = process.env.ADMIN_INITIAL_PASSWORD;
  try {
    // Case 1: Admin claimed via UI first; later restart with ADMIN_INITIAL_PASSWORD must NOT overwrite it
    delete process.env.ADMIN_INITIAL_PASSWORD;
    const setup1 = setupTestAuth();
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
      setup1.conn.close();
    }

    // Case 2: Fresh DB bootstrapped via env var; subsequent restart with a changed env password must NOT overwrite it
    const setup2 = setupTestAuth();
    try {
      process.env.ADMIN_INITIAL_PASSWORD = 'InitialEnvPassword2026!';
      await setup2.auth.syncEnvAdminIfConfigured();
      assert.equal(setup2.auth.isAdminClaimed(), true);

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
      setup2.conn.close();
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
  const { conn, auth } = setupTestAuth();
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

    const resolved = auth.authenticateSessionToken(loginRes.token);
    assert.equal(resolved?.id, loginRes.user.id);

    // Create an expired session and verify pruneExpiredSessions deletes only expired rows
    const expired = auth.createSession(loginRes.user.id, {}, -10_000);
    const prunedCount = auth.pruneExpiredSessions();
    assert.equal(prunedCount, 1);

    const remainingRows = conn.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, loginRes.user.id))
      .all();
    assert.equal(remainingRows.length, 1);
    assert.equal(auth.authenticateSessionToken(expired.rawToken), null);
    assert.equal(auth.authenticateSessionToken(loginRes.token)?.id, loginRes.user.id);

    // Revoke active session
    auth.revokeSessionToken(loginRes.token);
    assert.equal(auth.authenticateSessionToken(loginRes.token), null);
  } finally {
    conn.close();
  }
});

test('Changing a user role immediately invalidates all of their active sessions', async () => {
  const { conn, auth } = setupTestAuth();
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
    assert.equal(auth.authenticateSessionToken(userLogin.token)?.role, 'student');

    const promoted = auth.assignUserRole(admin.id, user.id, 'moderator');
    assert.equal(promoted.role, 'moderator');

    // Existing session issued before role change must be revoked
    assert.equal(auth.authenticateSessionToken(userLogin.token), null);

    // Fresh login succeeds with updated role
    const freshLogin = await auth.login({
      username: 'sara.mod',
      password: 'SaraPassword2026',
    });
    assert.equal(freshLogin.user.role, 'moderator');
  } finally {
    conn.close();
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
  const { conn, auth } = setupTestAuth();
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

    const exported = auth.exportUserData(student.id);
    assert.equal((exported.profile as { username: string }).username, 'student.export');
    assert.equal('passwordHash' in (exported.profile as Record<string, unknown>), false);

    auth.deleteUserAccount(student.id);
    await assert.rejects(
      () => auth.login({ username: 'student.export', password: 'StudentPassword123' }),
      (err: unknown) => err instanceof AuthError && err.statusCode === 401
    );

    assert.throws(
      () => auth.deleteUserAccount(admin.id),
      (err: unknown) => err instanceof AuthError && err.statusCode === 409
    );
  } finally {
    conn.close();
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
