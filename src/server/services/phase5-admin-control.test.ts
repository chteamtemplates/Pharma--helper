import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  chapters,
  decks,
  documents,
  flashcards,
  ingestionJobs,
  modules,
  sources,
} from '../db/schema';
import { AuthError, AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { FlashcardService } from './flashcard-service';
import { AdminControlService } from './admin-control-service';
import { createApiApp } from '../../../server';

async function setupPhase5Env(options?: { fileBacked?: boolean }) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-p5-'));
  const backupDir = path.join(tempRoot, 'backups');
  const dbPath = options?.fileBacked ? path.join(tempRoot, 'live.db') : ':memory:';
  const conn = await createDatabase(dbPath);
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn.db);
  const questionService = new QuestionService(conn);
  const flashcardService = new FlashcardService(conn.db);
  const adminControl = new AdminControlService(conn, { backupDir });

  const cleanup = () => {
    try {
      conn.close();
    } catch {
      // ignore
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  };

  return { tempRoot, backupDir, dbPath, conn, auth, questionService, flashcardService, adminControl, cleanup };
}

test('Phase 5: user management enforces last active admin protection, session revocation, and activity audit', async () => {
  const ctx = await setupPhase5Env();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'rootadmin',
      fullName: 'Root Admin',
      password: 'RootAdminPassword123!',
    });
    const mod = await ctx.auth.registerStudent({
      username: 'moduser',
      fullName: 'Mod User',
      password: 'Password123!',
      studyYear: 4,
    });
    const stu = await ctx.auth.registerStudent({
      username: 'stuuser',
      fullName: 'Student User',
      password: 'Password123!',
      studyYear: 3,
    });

    // Promote moduser -> moderator, and create second admin temporarily
    await ctx.auth.assignUserRole(admin.id, mod.id, 'moderator');

    // Last active admin protection: cannot self-demote or self-deactivate
    await assert.rejects(
      () => ctx.auth.assignUserRole(admin.id, admin.id, 'student'),
      (err: unknown) => err instanceof AuthError && err.code === 'SELF_DEMOTION_FORBIDDEN'
    );
    await assert.rejects(
      () => ctx.auth.setUserActiveStatus(admin.id, admin.id, false),
      (err: unknown) => err instanceof AuthError && err.code === 'SELF_DEACTIVATION_FORBIDDEN'
    );

    // Promote moduser -> admin, then create a session for moduser
    await ctx.auth.assignUserRole(admin.id, mod.id, 'admin');
    const modSess = await ctx.auth.createSession(mod.id);
    assert.ok(await ctx.auth.authenticateSessionToken(modSess.rawToken));

    // Deactivate admin? Wait: if admin tries to deactivate moduser when both active -> allowed!
    const deactivatedMod = await ctx.auth.setUserActiveStatus(admin.id, mod.id, false, 'Leave of absence');
    assert.equal(deactivatedMod.user.isActive, false);
    assert.equal(deactivatedMod.sessionsRevoked, 1);
    assert.equal(await ctx.auth.authenticateSessionToken(modSess.rawToken), null);

    // Now admin is the ONLY active admin (mod is inactive admin). Demoting/deactivating admin by mod (if mod were reactivated) vs another admin:
    // Reactivate mod, demote mod back to moderator, then check if a 2nd user tries to demote last active admin:
    await ctx.auth.setUserActiveStatus(admin.id, mod.id, true);
    await ctx.auth.assignUserRole(admin.id, mod.id, 'moderator');

    // Attempt to demote or deactivate the sole active admin from a hypothetical actor ID must throw LAST_ADMIN_PROTECTED
    await assert.rejects(
      () => ctx.auth.assignUserRole('usr-external-actor', admin.id, 'moderator'),
      (err: unknown) => err instanceof AuthError && err.code === 'LAST_ADMIN_PROTECTED'
    );
    await assert.rejects(
      () => ctx.auth.setUserActiveStatus('usr-external-actor', admin.id, false),
      (err: unknown) => err instanceof AuthError && err.code === 'LAST_ADMIN_PROTECTED'
    );

    // Deactivate & reactivate student revokes sessions and blocks login while inactive
    const stuSess = await ctx.auth.createSession(stu.id);
    const deactStu = await ctx.auth.setUserActiveStatus(admin.id, stu.id, false, 'Suspended');
    assert.equal(deactStu.sessionsRevoked, 1);
    assert.equal(await ctx.auth.authenticateSessionToken(stuSess.rawToken), null);
    await assert.rejects(
      () => ctx.auth.login({ username: 'stuuser', password: 'Password123!' }),
      (err: unknown) => err instanceof AuthError && err.code === 'ACCOUNT_INACTIVE'
    );

    await ctx.auth.setUserActiveStatus(admin.id, stu.id, true, 'Reinstated');
    const relogin = await ctx.auth.login({ username: 'stuuser', password: 'Password123!' });
    assert.equal(relogin.user.username, 'stuuser');

    // Revoke sessions explicitly
    const rev = await ctx.auth.revokeUserSessions(admin.id, stu.id, 'Security check');
    assert.equal(rev.sessionsRevoked, 1);
    assert.equal(await ctx.auth.authenticateSessionToken(relogin.token), null);

    // Search users & detail activity (zero passwordHash or tokens)
    const filtered = await ctx.auth.listUsersWithActivityForAdmin({ q: 'stu', role: 'student' });
    assert.equal(filtered.length, 1);
    assert.equal((filtered[0] as unknown as Record<string, unknown>).passwordHash, undefined);
    const detail = await ctx.auth.getUserDetailForAdmin(stu.id);
    assert.equal(detail.user.username, 'stuuser');
    assert.ok(detail.recentAuditLogs.some((l) => l.action === 'admin.sessions_revoked'));
  } finally {
    ctx.cleanup();
  }
});

test('Phase 5: report workflow, content governance, and sanitized searchable audit log', async () => {
  const ctx = await setupPhase5Env();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'adm',
      fullName: 'Admin',
      password: 'AdminPassword123!',
    });
    const mod = await ctx.auth.registerStudent({
      username: 'mod1',
      fullName: 'Mod One',
      password: 'Password123!',
      studyYear: 5,
    });
    await ctx.auth.assignUserRole(admin.id, mod.id, 'moderator');
    const stu = await ctx.auth.registerStudent({
      username: 'stu1',
      fullName: 'Student One',
      password: 'Password123!',
      studyYear: 3,
    });

    const modRow = (await ctx.conn.db.select().from(modules).where(eq(modules.code, 'Y3-PHARMACO-GEN')).get())!;
    const chapRow = (await ctx.conn.db.select().from(chapters).where(eq(chapters.moduleId, modRow.id)).get())!;

    const q = await ctx.questionService.createQuestion(mod.id, {
      moduleId: modRow.id,
      chapterId: chapRow.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Quelle enzyme hépatique majeure métabolise la majorité des médicaments ?',
      explanation: 'Les cytochromes P450 (CYP3A4 notamment).',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Cytochrome P450', isCorrect: true },
        { label: 'B', optionText: 'Amylase salivaire', isCorrect: false },
      ],
    });
    await ctx.questionService.reviewQuestion(mod.id, q.id, { decision: 'approve' });

    // Create source + document for provenance governance
    const srcId = `src-${crypto.randomUUID()}`;
    await ctx.conn.db
      .insert(sources)
      .values({
        id: srcId,
        name: 'Université d’Alger - Cours Officiel',
        sourceType: 'university_authorized' === 'university_authorized' ? 'admin_upload' : 'local_inbox',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();
    const docId = `doc-${crypto.randomUUID()}`;
    await ctx.conn.db
      .insert(documents)
      .values({
        id: docId,
        sourceId: srcId,
        moduleId: modRow.id,
        chapterId: chapRow.id,
        title: 'Polycopié Pharmacocinétique 2026',
        language: 'fr',
        sha256Hash: crypto.createHash('sha256').update('doc-content').digest('hex'),
        storageKey: 'docs/poly-pk.pdf',
        pageCount: 24,
        licenseStatus: 'university_authorized',
        status: 'published',
        uploadedBy: admin.id,
      })
      .run();

    // Create 1 personal deck and 1 official deck to verify separation
    const personalDeck = await ctx.flashcardService.createDeck(
      stu.id,
      { titleFr: 'Mon Paquet Secret Personnel', titleAr: 'رزمتي الشخصية' },
      { isOfficial: false }
    );
    await ctx.flashcardService.createFlashcard(
      stu.id,
      personalDeck.id,
      { frontText: 'Note privée étudiante', backText: 'Réponse privée', language: 'fr' },
      { allowOfficial: false }
    );
    const officialDeck = await ctx.flashcardService.createDeck(
      mod.id,
      { titleFr: 'Paquet Officiel CYP450', titleAr: 'رزمة رسمية', moduleId: modRow.id },
      { isOfficial: true }
    );
    await ctx.flashcardService.createFlashcard(
      mod.id,
      officialDeck.id,
      { frontText: 'CYP3A4', backText: 'Isoforme majeure', language: 'fr' },
      { allowOfficial: true }
    );

    // Student submits report on question
    const rep = await ctx.adminControl.createReport(stu.id, {
      entityType: 'question',
      entityId: q.id,
      reason: 'Ambiguous wording',
      details: 'Option B should specify pancreatic vs salivary.',
    });
    assert.equal(rep.status, 'open');
    assert.equal(await ctx.adminControl.getOpenReportsCount(), 1);

    // Moderator filters & inspects report
    const listed = await ctx.adminControl.listReportsForStaff({ entityType: 'question', status: 'open' });
    assert.equal(listed.reports.length, 1);
    assert.equal((listed.reports[0]!.targetPreview as { stem: string }).stem, q.stem);

    // Moderator assigns & resolves report + flags question
    const updated = await ctx.adminControl.updateReport(mod.id, rep.id, {
      handledBy: mod.id,
      status: 'resolved',
      resolutionNote: 'Question flagged for clarification of enzyme isozyme.',
      flagQuestion: true,
    });
    assert.equal(updated.status, 'resolved');
    assert.equal(updated.handledBy, mod.id);
    assert.ok(updated.resolvedAt);
    assert.equal(await ctx.adminControl.getOpenReportsCount(), 0);

    // Governance summary reflects flagged question, document provenance, and deck separation without personal deck titles
    const gov = await ctx.adminControl.getContentGovernanceSummary();
    assert.equal(gov.questionsByStatus.flagged, 1);
    assert.equal(gov.documentsAndProvenance.totalDocuments, 1);
    assert.equal(gov.contentSeparation.officialDecksCount, 1);
    assert.equal(gov.contentSeparation.personalDecksCount, 1);
    assert.equal(JSON.stringify(gov).includes('Mon Paquet Secret Personnel'), false);

    // Audit log sanitizes sensitive fields & supports filtering
    await ctx.auth.recordAudit(admin.id, 'admin.secret_test', 'system', 'sys-1', {
      passwordHash: 'argon2id$should-not-appear',
      nested: { token: 'secret-token-value', safeKey: 'visible-value' },
    });
    const auditRes = await ctx.auth.searchAuditLogs({ action: 'report.' });
    assert.ok(auditRes.logs.some((l) => l.action === 'report.resolved'));
    const secretAudit = await ctx.auth.searchAuditLogs({ q: 'secret_test' });
    assert.equal(secretAudit.logs.length, 1);
    assert.equal(secretAudit.logs[0]!.metadata.passwordHash, '[REDACTED]');
    assert.equal(
      (secretAudit.logs[0]!.metadata.nested as Record<string, unknown>).token,
      '[REDACTED]'
    );
    assert.equal(
      (secretAudit.logs[0]!.metadata.nested as Record<string, unknown>).safeKey,
      'visible-value'
    );
  } finally {
    ctx.cleanup();
  }
});

test('Phase 5: file-backed SQLite online backup includes WAL transactions, verifies integrity, preserves existing backups, and strips secrets', async () => {
  const ctx = await setupPhase5Env({ fileBacked: true });
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'backupadm',
      fullName: 'Backup Admin',
      password: 'BackupAdminPassword123!',
    });
    const stu = await ctx.auth.registerStudent({
      username: 'walstu',
      fullName: 'WAL Student',
      password: 'Password123!',
      studyYear: 2,
    });
    const stuSess = await ctx.auth.createSession(stu.id);
    assert.ok(stuSess.rawToken);

    // Write additional WAL transaction before taking online backup
    const modRow = (await ctx.conn.db.select().from(modules).where(eq(modules.code, 'Y3-PHARMACO-GEN')).get())!;
    const createdQ = await ctx.questionService.createQuestion(admin.id, {
      moduleId: modRow.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question WAL non checkpointée avant backup',
      explanation: 'Test WAL',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Vrai', isCorrect: true },
        { label: 'B', optionText: 'Faux', isCorrect: false },
      ],
    });

    const b1 = await ctx.adminControl.createVerifiedBackup(admin.id, { note: 'First verified backup' });
    assert.equal(b1.integrityOk, true);
    assert.equal(b1.foreignKeysOk, true);
    assert.ok(b1.sizeBytes > 0);
    assert.match(b1.sha256Hash, /^[a-f0-9]{64}$/);

    const b1Path = path.join(ctx.backupDir, b1.filename);
    assert.equal(fs.existsSync(b1Path), true);

    // Inspect backup SQLite artifact directly: WAL question is present, integrity is ok, sessions & password_hash stripped!
    const verifyDb = new Database(b1Path, { readonly: true });
    try {
      const integrity = verifyDb.pragma('integrity_check', { simple: true });
      assert.equal(integrity, 'ok');
      const fkViolations = verifyDb.pragma('foreign_key_check') as unknown[];
      assert.equal(fkViolations.length, 0);

      const qInBackup = verifyDb
        .prepare('SELECT stem FROM questions WHERE id = ?')
        .get(createdQ.id) as { stem: string } | undefined;
      assert.equal(qInBackup?.stem, 'Question WAL non checkpointée avant backup');

      const sessCount = verifyDb.prepare('SELECT count(*) AS cnt FROM sessions').get() as {
        cnt: number;
      };
      assert.equal(sessCount.cnt, 0);

      const hashes = verifyDb.prepare('SELECT password_hash FROM users').all() as Array<{
        password_hash: string;
      }>;
      assert.ok(hashes.length >= 2);
      for (const h of hashes) {
        assert.equal(h.password_hash, '[REDACTED]');
      }
    } finally {
      verifyDb.close();
    }

    // Creating a second backup MUST NOT delete the first backup
    const b2 = await ctx.adminControl.createVerifiedBackup(admin.id, { note: 'Second backup' });
    assert.notEqual(b1.id, b2.id);
    assert.equal(fs.existsSync(b1Path), true);
    assert.equal(fs.existsSync(path.join(ctx.backupDir, b2.filename)), true);
    assert.equal((await ctx.adminControl.listBackups()).length, 2);

    // Failed ingestion job appears in system health diagnostics without leaking paths or secrets
    await ctx.conn.db
      .insert(ingestionJobs)
      .values({
        id: `job-${crypto.randomUUID()}`,
        stage: 'ocr',
        status: 'failed',
        summaryJson: JSON.stringify({ reason: 'Corrupted PDF page 3', token: 'secret-leak-check' }),
        createdBy: admin.id,
      })
      .run();

    const health = await ctx.adminControl.getSystemHealth();
    assert.equal(health.phase, 5);
    assert.equal(health.database.walMode, 'wal');
    assert.equal(health.migrations.upToDate, true);
    assert.equal(health.storage.verifiedBackupsCount, 2);
    assert.equal(health.failedIngestionJobs.length, 1);
    assert.equal(
      (health.failedIngestionJobs[0]!.summary as Record<string, unknown>).token,
      '[REDACTED]'
    );
    const serializedHealth = JSON.stringify(health);
    assert.equal(serializedHealth.includes(ctx.tempRoot), false);
  } finally {
    ctx.cleanup();
  }
});

test('Phase 5 HTTP RBAC, backup authorization, sanitized JSON/CSV exports, and diagnostics', async () => {
  const ctx = await setupPhase5Env({ fileBacked: true });
  const prevAdminPass = process.env.ADMIN_INITIAL_PASSWORD;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;
  process.env.ADMIN_INITIAL_PASSWORD = 'super-secret-env-admin-pass';
  process.env.TURSO_AUTH_TOKEN = 'super-secret-turso-token-xyz';

  const { app } = await createApiApp(ctx.conn, { backupDir: ctx.backupDir });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await ctx.auth.claimInitialAdmin({
      username: 'httpadm',
      fullName: 'HTTP Admin',
      password: 'HttpAdminPassword123!',
    }).catch(() => null);
    // Note: claimInitialAdmin rejects when ADMIN_INITIAL_PASSWORD is set; use syncEnvAdminIfConfigured!
    assert.equal(admin, null);
    await ctx.auth.syncEnvAdminIfConfigured();
    const admLogin = await ctx.auth.login({
      username: 'admin',
      password: 'super-secret-env-admin-pass',
    });

    const mod = await ctx.auth.registerStudent({
      username: 'httpmod',
      fullName: 'HTTP Mod',
      password: 'Password123!',
      studyYear: 4,
    });
    await ctx.auth.assignUserRole(admLogin.user.id, mod.id, 'moderator');
    const modLogin = await ctx.auth.login({ username: 'httpmod', password: 'Password123!' });

    const stu = await ctx.auth.registerStudent({
      username: 'httpstu',
      fullName: '=SUM(1,1) Student',
      password: 'Password123!',
      studyYear: 2,
    });
    const stuLogin = await ctx.auth.login({ username: 'httpstu', password: 'Password123!' });

    const modRow = (await ctx.conn.db.select().from(modules).where(eq(modules.code, 'Y3-PHARMACO-GEN')).get())!;
    const q = await ctx.questionService.createQuestion(admLogin.user.id, {
      moduleId: modRow.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question export FK test',
      explanation: 'Explication',
      difficulty: 3,
      options: [
        { label: 'A', optionText: 'Option A', isCorrect: true },
        { label: 'B', optionText: 'Option B', isCorrect: false },
      ],
    });
    await ctx.questionService.reviewQuestion(admLogin.user.id, q.id, { decision: 'approve' });

    const headersFor = (tok: string) => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'XMLHttpRequest',
      Cookie: `ph_session=${encodeURIComponent(tok)}`,
    });

    // 1. Student & Moderator denied admin endpoints (403)
    for (const tok of [stuLogin.token, modLogin.token]) {
      const uRes = await fetch(`${baseUrl}/api/admin/users`, { headers: headersFor(tok) });
      assert.equal(uRes.status, 403);
      const bRes = await fetch(`${baseUrl}/api/admin/backups`, { headers: headersFor(tok) });
      assert.equal(bRes.status, 403);
      const bPost = await fetch(`${baseUrl}/api/admin/backups`, {
        method: 'POST',
        headers: headersFor(tok),
        body: JSON.stringify({}),
      });
      assert.equal(bPost.status, 403);
      const eRes = await fetch(`${baseUrl}/api/admin/exports`, { headers: headersFor(tok) });
      assert.equal(eRes.status, 403);
      const hRes = await fetch(`${baseUrl}/api/admin/system-health`, { headers: headersFor(tok) });
      assert.equal(hRes.status, 403);
    }

    // 2. Student submits report, Moderator triages & resolves it via HTTP
    const repPost = await fetch(`${baseUrl}/api/reports`, {
      method: 'POST',
      headers: headersFor(stuLogin.token),
      body: JSON.stringify({
        entityType: 'question',
        entityId: q.id,
        reason: 'Typo in stem',
        details: 'Please check accent.',
      }),
    });
    assert.equal(repPost.status, 201);
    const repBody = (await repPost.json()) as { report: { id: string } };

    // Student cannot read staff reports
    const stuStaffRep = await fetch(`${baseUrl}/api/staff/reports`, {
      headers: headersFor(stuLogin.token),
    });
    assert.equal(stuStaffRep.status, 403);

    // Moderator can read & update report
    const modStaffRep = await fetch(`${baseUrl}/api/staff/reports?entityType=question&status=open`, {
      headers: headersFor(modLogin.token),
    });
    assert.equal(modStaffRep.status, 200);
    const modPatchRep = await fetch(`${baseUrl}/api/staff/reports/${repBody.report.id}`, {
      method: 'PATCH',
      headers: headersFor(modLogin.token),
      body: JSON.stringify({
        status: 'resolved',
        handledBy: mod.id,
        resolutionNote: 'Fixed over API.',
      }),
    });
    assert.equal(modPatchRep.status, 200);

    // Moderator can read content governance summary
    const modGov = await fetch(`${baseUrl}/api/staff/governance`, {
      headers: headersFor(modLogin.token),
    });
    assert.equal(modGov.status, 200);

    // 3. Admin creates backup, downloads it, exports JSON & CSV cleanly with zero secrets
    const bkCreate = await fetch(`${baseUrl}/api/admin/backups`, {
      method: 'POST',
      headers: headersFor(admLogin.token),
      body: JSON.stringify({ note: 'HTTP test backup' }),
    });
    assert.equal(bkCreate.status, 201);
    const bkData = (await bkCreate.json()) as { backup: { id: string; integrityOk: boolean } };
    assert.equal(bkData.backup.integrityOk, true);

    const bkDownload = await fetch(`${baseUrl}/api/admin/backups/${bkData.backup.id}/download`, {
      headers: headersFor(admLogin.token),
    });
    assert.equal(bkDownload.status, 200);
    const bkBytes = Buffer.from(await bkDownload.arrayBuffer());
    assert.ok(bkBytes.byteLength > 1024);

    // JSON export excludes secrets & preserves FKs
    const jsonExportRes = await fetch(
      `${baseUrl}/api/admin/exports?datasets=questions,users_summary,reports&format=json`,
      { headers: headersFor(admLogin.token) }
    );
    assert.equal(jsonExportRes.status, 200);
    const jsonText = await jsonExportRes.text();
    assert.equal(jsonText.includes('super-secret-env-admin-pass'), false);
    assert.equal(jsonText.includes('super-secret-turso-token-xyz'), false);
    assert.equal(jsonText.includes('passwordHash'), false);
    assert.equal(jsonText.includes(modRow.id), true);

    // CSV export neutralizes formula injection
    const csvExportRes = await fetch(
      `${baseUrl}/api/admin/exports?datasets=users_summary&format=csv`,
      { headers: headersFor(admLogin.token) }
    );
    assert.equal(csvExportRes.status, 200);
    const csvText = await csvExportRes.text();
    assert.equal(csvText.includes("'=SUM(1,1) Student"), true);
    assert.equal(csvText.includes('super-secret-env-admin-pass'), false);

    // System health excludes secrets
    const healthRes = await fetch(`${baseUrl}/api/admin/system-health`, {
      headers: headersFor(admLogin.token),
    });
    assert.equal(healthRes.status, 200);
    const healthText = await healthRes.text();
    assert.equal(healthText.includes('super-secret-env-admin-pass'), false);
    assert.equal(healthText.includes('super-secret-turso-token-xyz'), false);
    assert.equal(healthText.includes(ctx.tempRoot), false);

    // Deactivating student via HTTP immediately invalidates their active session
    const deactRes = await fetch(`${baseUrl}/api/admin/users/${stu.id}/status`, {
      method: 'PATCH',
      headers: headersFor(admLogin.token),
      body: JSON.stringify({ isActive: false, reason: 'Policy hold' }),
    });
    assert.equal(deactRes.status, 200);
    const stuMeAfter = await fetch(`${baseUrl}/api/auth/me`, {
      headers: headersFor(stuLogin.token),
    });
    const stuMeJson = (await stuMeAfter.json()) as { user: unknown };
    assert.equal(stuMeJson.user, null);
  } finally {
    server.close();
    ctx.cleanup();
    if (prevAdminPass === undefined) delete process.env.ADMIN_INITIAL_PASSWORD;
    else process.env.ADMIN_INITIAL_PASSWORD = prevAdminPass;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});
