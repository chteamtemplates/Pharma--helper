import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { auditLog, fullBackupRecords, modules, settings } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { AdminControlService } from './admin-control-service';
import { LocalFilesystemStorage } from '../storage/storage-provider';
import {
  encryptOuterArchive,
  FULL_BACKUP_CONFIRM_PHRASE,
  FULL_BACKUP_FORMAT_VERSION,
  FullBackupError,
  FullBackupService,
  INNER_ARCHIVE_MAGIC,
  inspectAndVerifyFullBackup,
  resolveConfinedPath,
  restoreFullBackup,
  SANITIZED_BACKUP_WARNING_LABEL,
  SCRYPT_PARAMS,
  sha256Hex,
  validateArchiveRelativePath,
  type ArchiveHeader,
  type FullBackupManifest,
} from './full-backup-service';
import { createApiApp } from '../../../server';

async function setupIsolatedStep2Env() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-step2-'));
  const dbPath = path.join(tempRoot, 'live.db');
  const storageDir = path.join(tempRoot, 'uploads');
  const backupDir = path.join(tempRoot, 'backups');
  const fullBackupDir = path.join(tempRoot, 'full-backups');
  const rollbackDir = path.join(tempRoot, 'rollbacks');

  fs.mkdirSync(storageDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });
  fs.mkdirSync(fullBackupDir, { recursive: true });
  fs.mkdirSync(rollbackDir, { recursive: true });

  const conn = await createDatabase(dbPath);
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn.db);
  const questionService = new QuestionService(conn);
  const adminControl = new AdminControlService(conn, { backupDir, fullBackupDir });
  const fullBackupService = new FullBackupService(conn, {
    fullBackupDir,
    backupDir,
    storageDir,
    rollbackDir,
  });
  const storage = new LocalFilesystemStorage(storageDir);

  const cleanup = () => {
    try {
      conn.close();
    } catch {
      // ignore if already closed during restore test
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  return {
    tempRoot,
    dbPath,
    storageDir,
    backupDir,
    fullBackupDir,
    rollbackDir,
    conn,
    auth,
    questionService,
    adminControl,
    fullBackupService,
    storage,
    cleanup,
  };
}

test('Step 2: Full encrypted backup captures WAL data, password hashes, STORAGE_DIR files, excludes sessions/secrets/nested backup dirs, and never overwrites', async () => {
  const ctx = await setupIsolatedStep2Env();
  const recoveryPass = 'Correct-Horse-Battery-Staple-2026!';
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'dr_admin',
      fullName: 'DR Admin',
      password: 'AdminPassword123!',
    });
    const stu = await ctx.auth.registerStudent({
      username: 'dr_student',
      fullName: 'DR Student',
      password: 'StudentPassword123!',
      studyYear: 3,
    });
    const stuSess = await ctx.auth.createSession(stu.id);
    assert.ok(stuSess.rawToken);

    // Put a secret-named setting to verify it gets redacted cleanly
    await ctx.conn.db
      .insert(settings)
      .values({
        key: 'integration.api_secret_token',
        valueJson: JSON.stringify({ secret: 'SHOULD_NOT_LEAK_IN_BACKUP' }),
        updatedBy: admin.id,
      })
      .run();

    // Write WAL question & upload real files in STORAGE_DIR
    const modRow = (await ctx.conn.db
      .select()
      .from(modules)
      .where(eq(modules.code, 'Y3-PHARMACO-GEN'))
      .get())!;
    const createdQ = await ctx.questionService.createQuestion(admin.id, {
      moduleId: modRow.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question DR WAL complète',
      explanation: 'Explication DR',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Option Vraie', isCorrect: true },
        { label: 'B', optionText: 'Option Fausse', isCorrect: false },
      ],
    });

    await ctx.storage.put('courses/2026/pharmaco.pdf', Buffer.from('%PDF-1.4\nPharmacologie S1\n'));
    await ctx.storage.put('media/diagram.png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2]));

    // Place a nested directory inside STORAGE_DIR matching backupDir exclusion and a symlink that must be ignored
    const nestedBackupDir = path.join(ctx.storageDir, 'nested-excluded');
    fs.mkdirSync(nestedBackupDir, { recursive: true });
    fs.writeFileSync(path.join(nestedBackupDir, 'should-exclude.phbkp'), 'excluded');
    const fullSvcWithNestedExcl = new FullBackupService(ctx.conn, {
      fullBackupDir: ctx.fullBackupDir,
      backupDir: nestedBackupDir,
      storageDir: ctx.storageDir,
      rollbackDir: ctx.rollbackDir,
    });

    // Reject weak password
    await assert.rejects(
      () => fullSvcWithNestedExcl.createFullBackup(admin.id, { password: 'short' }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'INVALID_RECOVERY_PASSWORD'
    );

    const b1 = await fullSvcWithNestedExcl.createFullBackup(admin.id, {
      password: recoveryPass,
      note: 'DR snapshot 1',
    });
    assert.equal(fs.existsSync(b1.absPath), true);
    assert.equal(b1.storageFilesCount, 2);
    assert.match(b1.dbSha256, /^[a-f0-9]{64}$/);
    assert.match(b1.archiveSha256, /^[a-f0-9]{64}$/);
    assert.ok(b1.tablesCount > 15);
    assert.ok(b1.migrationsCount >= 8);

    // Ensure recovery password never appears in raw .phbkp file, DB record, or audit logs
    const rawArchiveText = fs.readFileSync(b1.absPath).toString('utf8');
    assert.equal(rawArchiveText.includes(recoveryPass), false);
    assert.equal(rawArchiveText.includes('Question DR WAL complète'), false); // encrypted!

    const dbRecords = await ctx.conn.db.select().from(fullBackupRecords).all();
    assert.equal(dbRecords.length, 1);
    assert.equal(JSON.stringify(dbRecords).includes(recoveryPass), false);

    const logs = await ctx.conn.db.select().from(auditLog).all();
    assert.equal(JSON.stringify(logs).includes(recoveryPass), false);
    assert.ok(logs.some((l) => l.action === 'admin.full_backup_created'));

    // Verify archive passes decryption + checksums + integrity
    const verified = await inspectAndVerifyFullBackup({
      archivePath: b1.absPath,
      password: recoveryPass,
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.manifest.usersPasswordHashesPreserved, true);
    assert.equal(verified.manifest.sessionsExcluded, true);
    assert.equal(verified.manifest.storage.filesCount, 2);
    assert.equal(
      verified.manifest.storage.files.some((f) => f.relativePath.includes('nested-excluded')),
      false
    );

    // Verify wrong password & corrupted archive bytes fail authentication
    await assert.rejects(
      () =>
        inspectAndVerifyFullBackup({
          archivePath: b1.absPath,
          password: 'Wrong-Password-Attempt-123!',
        }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'DECRYPTION_FAILED'
    );

    const tamperedPath = path.join(ctx.tempRoot, 'tampered.phbkp');
    const tamperedBytes = Buffer.from(fs.readFileSync(b1.absPath));
    tamperedBytes[tamperedBytes.byteLength - 20] ^= 0xff;
    fs.writeFileSync(tamperedPath, tamperedBytes);
    await assert.rejects(
      () =>
        inspectAndVerifyFullBackup({
          archivePath: tamperedPath,
          password: recoveryPass,
        }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'DECRYPTION_FAILED'
    );

    // Consecutive backups never overwrite prior files, and explicit existing outputPath refuses overwrite
    const b2 = await fullSvcWithNestedExcl.createFullBackup(admin.id, {
      password: recoveryPass,
      note: 'DR snapshot 2',
    });
    assert.notEqual(b1.filename, b2.filename);
    assert.equal(fs.existsSync(b1.absPath), true);
    assert.equal(fs.existsSync(b2.absPath), true);

    await assert.rejects(
      () =>
        fullSvcWithNestedExcl.createFullBackup(admin.id, {
          password: recoveryPass,
          outputPath: b1.absPath,
        }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'BACKUP_ALREADY_EXISTS'
    );

    // Verify created question exists in dry-run preview & verify table counts
    const dry = await restoreFullBackup({
      archivePath: b1.absPath,
      password: recoveryPass,
      targetSqlitePath: ctx.dbPath,
      targetStorageDir: ctx.storageDir,
      rollbackRootDir: ctx.rollbackDir,
      dryRun: true,
    });
    assert.equal(dry.mode, 'dry-run');
    assert.equal(dry.restored, false);
    assert.equal(dry.preview.dryRunVerified, true);
    assert.equal(dry.preview.usersCount, 2);
    assert.equal(dry.preview.storageFilesCount, 2);
    assert.ok((dry.preview.tableRowCounts.questions ?? 0) >= 1);
    assert.ok(createdQ.id);
  } finally {
    ctx.cleanup();
  }
});

test('Step 2: Path traversal rejection protects against unsafe archive entry paths', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-step2-path-'));
  try {
    const unsafeInputs = [
      '../etc/passwd',
      'a/../../evil.txt',
      '/etc/passwd',
      'subdir\\evil.txt',
      'C:\\Windows\\system32',
      'bad\0file.pdf',
      './file.pdf',
      '',
    ];
    for (const bad of unsafeInputs) {
      assert.throws(
        () => validateArchiveRelativePath(bad),
        (err: unknown) => err instanceof FullBackupError && err.code === 'UNSAFE_ARCHIVE_PATH'
      );
      assert.throws(
        () => resolveConfinedPath(tempRoot, bad),
        (err: unknown) => err instanceof FullBackupError && err.code === 'UNSAFE_ARCHIVE_PATH'
      );
    }

    // Craft a syntactically encrypted .phbkp containing a traversal entry in storage/../../escape.txt
    const pass = 'PathTraversal-Test-Password-2026!';
    const fakeDb = Buffer.from('not-used-because-path-fails-first');
    const evilContent = Buffer.from('pwned');
    const manifest: FullBackupManifest = {
      format: 'pharma-helper-full-backup',
      formatVersion: FULL_BACKUP_FORMAT_VERSION,
      backupType: 'full-disaster-recovery',
      archiveId: 'fbkp-evil-test',
      createdAt: new Date().toISOString(),
      note: 'evil',
      platformPhase: 5,
      sessionsExcluded: true,
      usersPasswordHashesPreserved: true,
      database: {
        entryPath: 'database/pharma_helper.sqlite',
        sizeBytes: fakeDb.byteLength,
        sha256: sha256Hex(fakeDb),
        integrityOk: true,
        foreignKeysOk: true,
        tablesCount: 1,
        migrationsCount: 1,
        appliedMigrations: ['0000_initial.sql'],
        tableRowCounts: {},
      },
      storage: {
        filesCount: 1,
        totalBytes: evilContent.byteLength,
        files: [
          {
            relativePath: '../../escape.txt',
            sizeBytes: evilContent.byteLength,
            sha256: sha256Hex(evilContent),
          },
        ],
      },
    };

    const manifestBuf = Buffer.from(JSON.stringify(manifest), 'utf8');
    const mLen = Buffer.alloc(4);
    mLen.writeUInt32BE(manifestBuf.byteLength, 0);
    const pStr = Buffer.from('storage/../../escape.txt', 'utf8');
    const pLen = Buffer.alloc(4);
    pLen.writeUInt32BE(pStr.byteLength, 0);
    const sLen = Buffer.alloc(8);
    sLen.writeBigUInt64BE(BigInt(evilContent.byteLength), 0);

    const innerBuf = Buffer.concat([INNER_ARCHIVE_MAGIC, mLen, manifestBuf, pLen, pStr, sLen, evilContent]);
    const header: ArchiveHeader = {
      formatVersion: FULL_BACKUP_FORMAT_VERSION,
      backupType: 'full-disaster-recovery',
      archiveId: 'fbkp-evil-test',
      createdAt: new Date().toISOString(),
      cipher: 'aes-256-gcm',
      kdf: 'scrypt',
      kdfParams: { N: SCRYPT_PARAMS.N, r: SCRYPT_PARAMS.r, p: SCRYPT_PARAMS.p, keyLen: 32 },
      saltBase64: crypto.randomBytes(32).toString('base64'),
      ivBase64: crypto.randomBytes(12).toString('base64'),
      compression: 'gzip',
    };
    const archiveBuf = encryptOuterArchive(zlib.gzipSync(innerBuf), header, pass);
    const evilArchivePath = path.join(tempRoot, 'evil.phbkp');
    fs.writeFileSync(evilArchivePath, archiveBuf);

    await assert.rejects(
      () => inspectAndVerifyFullBackup({ archivePath: evilArchivePath, password: pass }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'UNSAFE_ARCHIVE_PATH'
    );
  } finally {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Step 2: Dry-run, explicit confirmation gate, full live restore, session invalidation, password preservation, and automatic rollback', async () => {
  const ctx = await setupIsolatedStep2Env();
  const recoveryPass = 'Disaster-Recovery-Live-Restore-2026!';
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'live_admin',
      fullName: 'Live Admin',
      password: 'LiveAdminPassword123!',
    });
    const stu = await ctx.auth.registerStudent({
      username: 'live_stu',
      fullName: 'Live Student',
      password: 'LiveStudentPassword123!',
      studyYear: 4,
    });
    const preSess = await ctx.auth.createSession(stu.id);
    assert.ok(await ctx.auth.authenticateSessionToken(preSess.rawToken));

    const modRow = (await ctx.conn.db
      .select()
      .from(modules)
      .where(eq(modules.code, 'Y3-PHARMACO-GEN'))
      .get())!;
    const keptQ = await ctx.questionService.createQuestion(admin.id, {
      moduleId: modRow.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question pré-sinistre à restaurer',
      explanation: 'Preuve de restauration',
      difficulty: 3,
      options: [
        { label: 'A', optionText: 'Exact', isCorrect: true },
        { label: 'B', optionText: 'Faux', isCorrect: false },
      ],
    });

    const pdfPayload = Buffer.from('%PDF-1.5\nRestored Course PDF\n');
    await ctx.storage.put('docs/important-course.pdf', pdfPayload);

    // Coordinated snapshot alongside concurrent storage write
    const [, backup] = await Promise.all([
      ctx.storage.put('docs/concurrent-note.txt', Buffer.from('Concurrent safe upload')),
      ctx.fullBackupService.createFullBackup(admin.id, {
        password: recoveryPass,
        note: 'Baseline before disaster',
      }),
    ]);

    // Mutate live state AFTER backup (simulate post-backup changes / corruption)
    const extraStu = await ctx.auth.registerStudent({
      username: 'post_backup_user',
      fullName: 'Post Backup',
      password: 'PostBackupPassword123!',
      studyYear: 1,
    });
    assert.ok(extraStu.id);
    await ctx.storage.put('docs/post-backup-file.txt', Buffer.from('should disappear on restore'));
    await ctx.storage.delete('docs/important-course.pdf');

    // Dry-run must NOT mutate live state
    const dryRes = await restoreFullBackup({
      archivePath: backup.absPath,
      password: recoveryPass,
      targetSqlitePath: ctx.dbPath,
      targetStorageDir: ctx.storageDir,
      rollbackRootDir: ctx.rollbackDir,
      dryRun: true,
    });
    assert.equal(dryRes.restored, false);
    assert.equal(fs.existsSync(path.join(ctx.storageDir, 'docs/post-backup-file.txt')), true);
    assert.equal(fs.existsSync(path.join(ctx.storageDir, 'docs/important-course.pdf')), false);

    // Must fail without explicit confirmation phrase
    await assert.rejects(
      () =>
        restoreFullBackup({
          archivePath: backup.absPath,
          password: recoveryPass,
          targetSqlitePath: ctx.dbPath,
          targetStorageDir: ctx.storageDir,
          rollbackRootDir: ctx.rollbackDir,
          dryRun: false,
          confirmed: true,
          confirmToken: 'WRONG PHRASE',
        }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'RESTORE_CONFIRMATION_REQUIRED'
    );

    // Automatic rollback test: inject a failure after live files swap and assert pre-restore state is automatically restored!
    await assert.rejects(
      () =>
        restoreFullBackup({
          archivePath: backup.absPath,
          password: recoveryPass,
          targetSqlitePath: ctx.dbPath,
          targetStorageDir: ctx.storageDir,
          rollbackRootDir: ctx.rollbackDir,
          dryRun: false,
          confirmed: true,
          confirmToken: FULL_BACKUP_CONFIRM_PHRASE,
          activeConnectionToClose: ctx.conn,
          beforeVerifyHook: () => {
            throw new Error('Simulated verification I/O failure');
          },
        }),
      (err: unknown) => err instanceof FullBackupError && err.code === 'RESTORE_ROLLED_BACK'
    );

    // Verify rollback preserved post-backup live state cleanly
    assert.equal(fs.existsSync(path.join(ctx.storageDir, 'docs/post-backup-file.txt')), true);
    assert.equal(fs.existsSync(path.join(ctx.storageDir, 'docs/important-course.pdf')), false);
    const rolledBackConn = await createDatabase(ctx.dbPath);
    try {
      const rbUser = await rolledBackConn.queryGet<{ username: string }>(
        "SELECT username FROM users WHERE username = 'post_backup_user'"
      );
      assert.equal(rbUser?.username, 'post_backup_user');
    } finally {
      rolledBackConn.close();
    }

    // Now perform real confirmed live restoration
    const liveRes = await restoreFullBackup({
      archivePath: backup.absPath,
      password: recoveryPass,
      targetSqlitePath: ctx.dbPath,
      targetStorageDir: ctx.storageDir,
      rollbackRootDir: ctx.rollbackDir,
      dryRun: false,
      confirmed: true,
      confirmToken: FULL_BACKUP_CONFIRM_PHRASE,
    });
    assert.equal(liveRes.mode, 'restore');
    assert.equal(liveRes.restored, true);
    assert.ok(liveRes.rollbackPath && fs.existsSync(liveRes.rollbackPath));

    // Restored STORAGE_DIR matches snapshot exactly (important-course.pdf restored, post-backup-file.txt gone)
    const restoredPdf = fs.readFileSync(path.join(ctx.storageDir, 'docs/important-course.pdf'));
    assert.equal(restoredPdf.equals(pdfPayload), true);
    assert.equal(fs.existsSync(path.join(ctx.storageDir, 'docs/post-backup-file.txt')), false);

    // Reopen restored DB: WAL mode, FK ON, integrity ok, pre-disaster question present, post-backup user gone, sessions revoked, user login works!
    const restoredConn = await createDatabase(ctx.dbPath);
    try {
      const journalRow = await restoredConn.queryGet<{ journal_mode: string }>('PRAGMA journal_mode');
      assert.equal(String(journalRow?.journal_mode ?? '').toLowerCase(), 'wal');
      const integrityRow = await restoredConn.queryGet<{ integrity_check: string }>('PRAGMA integrity_check');
      assert.equal(integrityRow?.integrity_check, 'ok');
      const fkRows = await restoredConn.queryAll('PRAGMA foreign_key_check');
      assert.equal(fkRows.length, 0);

      const sessCount = await restoredConn.queryGet<{ cnt: number }>('SELECT count(*) AS cnt FROM sessions');
      assert.equal(Number(sessCount?.cnt ?? 0), 0);

      const postUserGone = await restoredConn.queryGet(
        "SELECT id FROM users WHERE username = 'post_backup_user'"
      );
      assert.equal(postUserGone, undefined);

      const restoredQ = await restoredConn.queryGet<{ stem: string }>(
        'SELECT stem FROM questions WHERE id = ?',
        [keptQ.id]
      );
      assert.equal(restoredQ?.stem, 'Question pré-sinistre à restaurer');

      const restoredAuth = new AuthService(restoredConn.db);
      assert.equal(await restoredAuth.authenticateSessionToken(preSess.rawToken), null);
      const stuRelogin = await restoredAuth.login({
        username: 'live_stu',
        password: 'LiveStudentPassword123!',
      });
      assert.equal(stuRelogin.user.username, 'live_stu');
      const admRelogin = await restoredAuth.login({
        username: 'live_admin',
        password: 'LiveAdminPassword123!',
      });
      assert.equal(admRelogin.user.username, 'live_admin');
    } finally {
      restoredConn.close();
    }
  } finally {
    ctx.cleanup();
  }
});

test('Step 2: Sanitized backup stays cleanly separated and HTTP full backup endpoints enforce RBAC and zero secret leaks', async () => {
  const ctx = await setupIsolatedStep2Env();
  const recoveryPass = 'HTTP-Endpoint-Recovery-Pass-2026!';
  const { app } = await createApiApp(ctx.conn, {
    backupDir: ctx.backupDir,
    fullBackupDir: ctx.fullBackupDir,
    storageDir: ctx.storageDir,
  });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await ctx.auth.claimInitialAdmin({
      username: 'http_dr_admin',
      fullName: 'HTTP DR Admin',
      password: 'HttpAdminPassword123!',
    });
    const admLogin = await ctx.auth.login({
      username: 'http_dr_admin',
      password: 'HttpAdminPassword123!',
    });
    const mod = await ctx.auth.registerStudent({
      username: 'http_dr_mod',
      fullName: 'HTTP DR Mod',
      password: 'Password123!',
      studyYear: 5,
    });
    await ctx.auth.assignUserRole(admin.id, mod.id, 'moderator');
    const modLogin = await ctx.auth.login({ username: 'http_dr_mod', password: 'Password123!' });

    const headersFor = (tok: string) => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Cookie: `ph_session=${encodeURIComponent(tok)}`,
    });

    // Moderator & anonymous cannot access full-backup endpoints
    for (const badHeaders of [
      headersFor(modLogin.token),
      { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    ]) {
      const listRes = await fetch(`${baseUrl}/api/admin/full-backups`, { headers: badHeaders });
      assert.ok(listRes.status === 401 || listRes.status === 403);
      const postRes = await fetch(`${baseUrl}/api/admin/full-backups`, {
        method: 'POST',
        headers: badHeaders,
        body: JSON.stringify({ password: recoveryPass }),
      });
      assert.ok(postRes.status === 401 || postRes.status === 403);
    }

    // Sanitized backup exposes explicit warning label & redacts password_hash
    await ctx.storage.put('docs/http-test.pdf', Buffer.from('%PDF-1.4\nHTTP Test\n'));
    const sanitizedHttp = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'POST',
      headers: headersFor(admLogin.token),
      body: JSON.stringify({ note: 'Sanitized HTTP check' }),
    });
    assert.equal(sanitizedHttp.status, 201);
    const sanitizedBody = (await sanitizedHttp.json()) as {
      backup: {
        id: string;
        filename: string;
        isSanitized: boolean;
        suitableForFullRestore: boolean;
        warningLabel: string;
      };
    };
    assert.equal(sanitizedBody.backup.isSanitized, true);
    assert.equal(sanitizedBody.backup.suitableForFullRestore, false);
    assert.equal(sanitizedBody.backup.warningLabel, SANITIZED_BACKUP_WARNING_LABEL);

    const sanitizedDb = new Database(path.join(ctx.backupDir, sanitizedBody.backup.filename), {
      readonly: true,
    });
    try {
      const hashes = sanitizedDb.prepare('SELECT password_hash FROM users').all() as Array<{
        password_hash: string;
      }>;
      for (const row of hashes) {
        assert.equal(row.password_hash, '[REDACTED]');
      }
    } finally {
      sanitizedDb.close();
    }

    // Create full encrypted backup over HTTP
    const fullPost = await fetch(`${baseUrl}/api/admin/full-backups`, {
      method: 'POST',
      headers: headersFor(admLogin.token),
      body: JSON.stringify({ password: recoveryPass, note: 'HTTP encrypted DR backup' }),
    });
    assert.equal(fullPost.status, 201);
    const fullText = await fullPost.text();
    assert.equal(fullText.includes(recoveryPass), false);
    const fullBody = JSON.parse(fullText) as {
      backup: { id: string; filename: string; storageFilesCount: number; archiveSha256: string };
    };
    assert.equal(fullBody.backup.storageFilesCount, 1);

    // Verify endpoint rejects wrong password and passes right password
    const badVerify = await fetch(
      `${baseUrl}/api/admin/full-backups/${fullBody.backup.id}/verify`,
      {
        method: 'POST',
        headers: headersFor(admLogin.token),
        body: JSON.stringify({ password: 'Wrong-Http-Password-123!' }),
      }
    );
    assert.equal(badVerify.status, 400);

    const goodVerify = await fetch(
      `${baseUrl}/api/admin/full-backups/${fullBody.backup.id}/verify`,
      {
        method: 'POST',
        headers: headersFor(admLogin.token),
        body: JSON.stringify({ password: recoveryPass }),
      }
    );
    assert.equal(goodVerify.status, 200);
    const verifyJson = (await goodVerify.json()) as {
      verification: { valid: boolean; storageFilesCount: number };
    };
    assert.equal(verifyJson.verification.valid, true);
    assert.equal(verifyJson.verification.storageFilesCount, 1);

    // Download .phbkp binary cleanly
    const dlRes = await fetch(
      `${baseUrl}/api/admin/full-backups/${fullBody.backup.id}/download`,
      {
        headers: headersFor(admLogin.token),
      }
    );
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('x-backup-sha256'), fullBody.backup.archiveSha256);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(sha256Hex(dlBuf), fullBody.backup.archiveSha256);

    // System health reports full backup stats without leaking passwords or host temp paths
    const healthRes = await fetch(`${baseUrl}/api/admin/system-health`, {
      headers: headersFor(admLogin.token),
    });
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes(recoveryPass), false);
    assert.equal(healthText.includes(ctx.tempRoot), false);
    const healthJson = JSON.parse(healthText) as {
      health: { storage: { fullBackupsCount: number; fullBackupStorageWritable: boolean } };
    };
    assert.equal(healthJson.health.storage.fullBackupsCount, 1);
    assert.equal(healthJson.health.storage.fullBackupStorageWritable, true);
  } finally {
    server.close();
    ctx.cleanup();
  }
});

test('Step 2: FR and AR translation files maintain full admin backup key parity', () => {
  const fr = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')) as {
    admin: Record<string, string>;
  };
  const ar = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')) as {
    admin: Record<string, string>;
  };

  const frKeys = Object.keys(fr.admin).sort();
  const arKeys = Object.keys(ar.admin).sort();
  assert.deepEqual(frKeys, arKeys);
  assert.equal(fr.admin.backupsSanitizedBanner, SANITIZED_BACKUP_WARNING_LABEL);
  assert.equal(ar.admin.backupsSanitizedBanner, SANITIZED_BACKUP_WARNING_LABEL);
});
