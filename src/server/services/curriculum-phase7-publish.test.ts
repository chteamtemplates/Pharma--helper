import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  chapters,
  curriculumResources,
  curriculumStagingReviewItems,
  driveDiscoveryItems,
  driveDiscoveryScans,
  fullBackupRecords,
  modules,
  questions,
} from '../db/schema';
import { AuthService } from './auth-service';
import { CurriculumService } from './curriculum-service';
import { CurriculumStagingError, CurriculumStagingService } from './curriculum-staging-service';
import {
  buildPhase7AnnualSemestersUpdate,
  PHASE7_ANNUAL_MODULE_KEYS,
  PHASE7_MANIFEST_KEY,
  PHASE7_SEMESTER_EVIDENCE_NOTE,
} from './curriculum-curation-y2-phase7';
import { PHASE6_3_MANIFEST_KEY } from './curriculum-curation-y2-phase6-3';
import { buildPhase6_2Year2Fixture } from './curriculum-staging-test-fixtures';
import { createApiApp } from '../../../server';
import type { DriveInspectionStatus } from '../../lib/driveDiscoveryHelpers';

async function setupPhase7Context() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const auth = new AuthService(conn);
  const curriculum = new CurriculumService(conn);
  const staging = new CurriculumStagingService(conn);
  return { conn, auth, curriculum, staging };
}

async function seedFullYear2ThroughPhase6_3(params: {
  conn: Awaited<ReturnType<typeof createDatabase>>;
  staging: CurriculumStagingService;
  adminId: string;
  scanId: string;
}) {
  const { conn, staging, adminId, scanId } = params;
  const { inventory, itemRows } = buildPhase6_2Year2Fixture();

  await conn.db
    .insert(driveDiscoveryScans)
    .values({
      id: scanId,
      studyYear: 2,
      rootFolderId: 'root-y2-test',
      rootFolderName: '2ème année pharmacie',
      rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2-test',
      status: 'completed',
      inventoryJson: JSON.stringify(inventory),
      createdBy: adminId,
    })
    .run();

  for (const item of itemRows) {
    await conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: `ditem-${scanId}-${item.driveFileId}`,
        scanId,
        driveFileId: item.driveFileId,
        parentDriveId: 'parent-1',
        name: item.name,
        mimeType: 'application/pdf',
        itemKind: 'file',
        pathText: item.pathText,
        promoLabel: item.promoLabel,
        moduleLabel: item.moduleLabel,
        resourceCategory: 'cours',
        detectedSemester: item.detectedSemester,
        inspectionStatus: item.inspectionStatus as DriveInspectionStatus,
        extractedSummary: item.extractedSummary,
        extractedChaptersJson: '[]',
        extractedTopicsJson: '[]',
      })
      .run();
  }

  const staged = await staging.stageYear2FromDiscoveryScan(adminId, scanId);
  const postBackupTime = new Date(Date.parse(staged.draft.createdAt) + 5000).toISOString();
  await conn.db
    .insert(fullBackupRecords)
    .values({
      id: `fbkp-${scanId}`,
      filename: `pharma-test-${scanId}.phbkp`,
      sizeBytes: 1024,
      dbSha256: 'abc',
      archiveSha256: 'def',
      integrityOk: true,
      foreignKeysOk: true,
      tablesCount: 26,
      lastVerifiedAt: postBackupTime,
      createdBy: adminId,
      createdAt: postBackupTime,
    })
    .run();

  await staging.ensureTargetYear2Phase6ExecutedOnStartup(staged.draft.id);
  await staging.ensureTargetYear2Phase6_2ExecutedOnStartup(staged.draft.id);
  await staging.ensureTargetYear2Phase6_3ExecutedOnStartup(staged.draft.id);
  return staged.draft.id;
}

test('buildPhase7AnnualSemestersUpdate preserves Anglais S1 and marks the 8 remaining Year 2 modules annual', () => {
  const result = buildPhase7AnnualSemestersUpdate({
    draftId: 'draft-p7-unit',
    modules: [
      {
        id: 'm-ang',
        normalizedKey: 'anglais',
        proposedCode: 'Y2-ANGLAIS',
        titleFr: 'Anglais pharmaceutique et plantes',
        semester: 1,
        semesterStatus: 's1',
        semesterEvidenceNote: 'S1 confirmed',
      },
      ...PHASE7_ANNUAL_MODULE_KEYS.map((key, idx) => ({
        id: `m-${key}`,
        normalizedKey: key,
        proposedCode: `Y2-${key.toUpperCase()}`,
        titleFr: key,
        semester: null,
        semesterStatus: 'unconfirmed' as const,
        semesterEvidenceNote: `Pending ${idx}`,
      })),
    ],
    capturedAt: '2026-12-07T00:00:00.000Z',
  });

  assert.equal(result.summary.s1ModulesCount, 1);
  assert.equal(result.summary.annualModulesCount, 8);
  assert.equal(result.summary.unconfirmedModulesCount, 0);
  assert.equal(result.moduleUpdates.length, 8);
  assert.equal(result.operations.length, 8);
  assert.equal(result.beforeSnapshot.moduleSemesters.length, 9);
  for (const up of result.moduleUpdates) {
    assert.equal(up.semester, null);
    assert.equal(up.semesterStatus, 'annual');
    assert.equal(up.semesterEvidenceNote, PHASE7_SEMESTER_EVIDENCE_NOTE);
  }
  for (const op of result.operations) {
    assert.equal(op.opType, 'set_module_semester');
    assert.ok(op.before && op.after);
  }
});

test('Phase 7 annual semester assignment, manifest revert, publish, student library tree/resources, unpublish, and re-publish lifecycle', async () => {
  const { conn, auth, curriculum, staging } = await setupPhase7Context();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'phase7.admin',
      fullName: 'Phase 7 Admin',
      password: 'AdminPassword12345',
    });

    const beforeQuestionsCount = (await conn.db.select().from(questions).all()).length;
    const beforeDemoYear2 = (
      await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).all()
    ).filter((m) => Boolean(m.isDemoSeed) && Boolean(m.isActive));
    assert.equal(beforeDemoYear2.length, 2);

    const draftId = await seedFullYear2ThroughPhase6_3({
      conn,
      staging,
      adminId: admin.id,
      scanId: 'dscan-p7-lifecycle',
    });

    // Startup reconciliation applies Phase 7 annual semesters once WITHOUT publishing
    const p7Startup = await staging.ensureTargetYear2Phase7SemestersExecutedOnStartup(draftId);
    assert.equal(p7Startup.executed, true);
    assert.equal(p7Startup.reason, 'applied');

    const p7SecondStartup = await staging.ensureTargetYear2Phase7SemestersExecutedOnStartup(draftId);
    assert.equal(p7SecondStartup.executed, false);
    assert.ok(p7SecondStartup.reason.startsWith('manifest_already_exists:applied'));

    let detail = await staging.getDraftDetail(draftId);
    assert.equal(detail.status, 'in_review');
    assert.equal(detail.isPublished, false);
    assert.equal(detail.isActive, false);
    assert.equal(detail.publishedAt, null);
    assert.equal(detail.phase7Applied, true);
    assert.equal(detail.manifestsCount, 4);

    assert.equal(detail.modules.filter((m) => m.semesterStatus === 's1').length, 1);
    assert.equal(detail.modules.filter((m) => m.semesterStatus === 'annual').length, 8);
    assert.equal(detail.modules.filter((m) => m.semesterStatus === 'unconfirmed').length, 0);
    const anglaisMod = detail.modules.find((m) => m.normalizedKey === 'anglais')!;
    assert.equal(anglaisMod.semesterStatus, 's1');
    assert.equal(anglaisMod.semester, 1);

    const p7Man = detail.manifests.find((m) => m.manifestKey === PHASE7_MANIFEST_KEY)!;
    assert.equal(p7Man.reversibilityAudit.reversibilityMode, 'atomic_snapshot_only');
    assert.equal(p7Man.reversibilityAudit.snapshotRollbackSafe, true);
    assert.equal(p7Man.reversibilityAudit.individuallyReversibleCount, 8);

    // LIFO guard prevents reverting Phase 6.3 while Phase 7 is applied
    const p63Man = detail.manifests.find((m) => m.manifestKey === PHASE6_3_MANIFEST_KEY)!;
    await assert.rejects(
      () => staging.revertPhase6Manifest(admin.id, draftId, p63Man.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'NEWER_MANIFEST_APPLIED'
    );

    // Revert Phase 7 restores the 8 modules back to unconfirmed, and startup won't auto-reapply
    const revertedP7 = await staging.revertPhase6Manifest(admin.id, draftId, p7Man.id);
    assert.equal(revertedP7.reverted, true);
    assert.equal(revertedP7.draft.phase7Applied, false);
    assert.equal(revertedP7.draft.modules.filter((m) => m.semesterStatus === 'unconfirmed').length, 8);
    const startupAfterRevert = await staging.ensureTargetYear2Phase7SemestersExecutedOnStartup(draftId);
    assert.equal(startupAfterRevert.executed, false);
    assert.equal(startupAfterRevert.reason, 'manifest_already_exists:reverted');

    // Re-apply Phase 7 explicitly before publishing
    const reappliedP7 = await staging.applyPhase7AnnualSemesters(admin.id, draftId);
    assert.equal(reappliedP7.applied, true);
    assert.equal(reappliedP7.draft.phase7Applied, true);

    // Publish Year 2 staging draft
    const pubRes = await staging.approveAndPublishStagingDraft(draftId, admin.id);
    assert.equal(pubRes.published, true);
    assert.equal(pubRes.draft.status, 'published');
    assert.equal(pubRes.draft.isPublished, true);
    assert.equal(pubRes.draft.isActive, true);
    assert.ok(pubRes.draft.publishedAt);
    assert.equal(pubRes.publishSummary.promotedModulesCount, 9);
    assert.equal(pubRes.publishSummary.promotedChaptersCount, 170);
    assert.equal(pubRes.publishSummary.promotedResourcesCount, 22);
    assert.equal(pubRes.publishSummary.deactivatedDemoModuleCodes.length, 2);

    // Demo Year 2 modules safely deactivated (never deleted)
    const liveYear2All = await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).all();
    const demoYear2After = liveYear2All.filter((m) => Boolean(m.isDemoSeed));
    assert.equal(demoYear2After.length, 2);
    for (const dm of demoYear2After) {
      assert.equal(Boolean(dm.isActive), false);
    }

    // Question extraction remains deferred (zero questions extracted)
    assert.equal((await conn.db.select().from(questions).all()).length, beforeQuestionsCount);

    // Live chapters exclude historical merged/converted rows (170 active promoted)
    const officialYear2Mods = liveYear2All.filter((m) => !Boolean(m.isDemoSeed) && Boolean(m.isActive));
    assert.equal(officialYear2Mods.length, 9);
    const liveResRows = await conn.db.select().from(curriculumResources).all();
    assert.equal(liveResRows.filter((r) => Boolean(r.isActive)).length, 22);
    assert.equal(
      liveResRows.filter((r) => Boolean(r.isActive) && r.resourceKind === 'reference').length,
      14
    );
    assert.equal(
      liveResRows.filter((r) => Boolean(r.isActive) && r.resourceKind === 'exercise').length,
      8
    );

    // Student Library DTOs: 9 modules, recursive subchapters, resources, and annual semester filtering
    const studentY2 = await curriculum.listCurriculum(2);
    assert.equal(studentY2.length, 9);
    const studentY2S1 = await curriculum.listCurriculum(2, false, { semester: 1 });
    assert.equal(studentY2S1.length, 9);
    const studentY2S2 = await curriculum.listCurriculum(2, false, { semester: 2 });
    assert.equal(studentY2S2.length, 8);
    assert.equal(studentY2S2.some((m) => m.code === 'Y2-ANGLAIS'), false);

    // Verify Botanique 3-level nesting (parent -> subsection -> subsection/child)
    const bot = studentY2.find((m) => m.code === 'Y2-BOTANIQUE')!;
    const systAngio = bot.chapters.find((c) => c.slug === 'introduction-systematique-angiospermes')!;
    assert.equal(systAngio.chapterKind, 'parent');
    assert.ok((systAngio.subchapters?.length ?? 0) > 0);
    const hasGrandchildren = systAngio.subchapters!.some((s) => (s.subchapters?.length ?? 0) > 0);
    assert.equal(hasGrandchildren, true);

    // Verify Botanique E.M.D II exam resource + Biophysique Dosimétrie ocr_required flag
    assert.ok(bot.resources.some((r) => r.resourceKind === 'exercise'));
    const bp = studentY2.find((m) => m.code === 'Y2-BIOPHYSIQUE')!;
    const bpDosi = bp.chapters.find((c) => c.slug === 'dosimetrie')!;
    assert.ok(bpDosi.qualityFlags.includes('ocr_required'));

    // FTS5 search indexes promoted modules/chapters and hides deactivated demo modules
    const ftsRes = await curriculum.searchCurriculumFts('Dosimétrie', 2);
    assert.ok(ftsRes.chapters.some((c) => c.id === bpDosi.id));

    // Unpublish restores Year 2 demo modules and returns draft to in_review
    const unpubRes = await staging.unpublishStagingDraft(draftId, admin.id);
    assert.equal(unpubRes.unpublished, true);
    assert.equal(unpubRes.draft.status, 'in_review');
    assert.equal(unpubRes.draft.isPublished, false);
    assert.equal(unpubRes.draft.isActive, false);
    assert.equal(unpubRes.draft.publishedAt, null);
    assert.equal(unpubRes.unpublishSummary.deactivatedModulesCount, 9);
    assert.equal(unpubRes.unpublishSummary.restoredDemoModuleCodes.length, 2);

    const studentY2AfterUnpub = await curriculum.listCurriculum(2);
    assert.equal(studentY2AfterUnpub.length, 2);
    assert.equal(studentY2AfterUnpub.every((m) => m.isDemoSeed), true);

    // Re-publishing succeeds cleanly without unique constraint conflicts
    const repubRes = await staging.approveAndPublishStagingDraft(draftId, admin.id);
    assert.equal(repubRes.published, true);
    assert.equal((await curriculum.listCurriculum(2)).length, 9);
    const liveChaptersAfterRepub = await conn.db.select().from(chapters).all();
    assert.ok(liveChaptersAfterRepub.filter((c) => !Boolean(c.isDemoSeed) && Boolean(c.isActive)).length === 170);
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC and pending-review guard for Phase 7 apply, publish, and unpublish endpoints', async () => {
  const { conn, auth, staging } = await setupPhase7Context();
  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await auth.claimInitialAdmin({
      username: 'p7http.admin',
      fullName: 'P7 HTTP Admin',
      password: 'AdminPassword12345',
    });
    await auth.registerStudent({
      username: 'p7http.student',
      fullName: 'P7 HTTP Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const draftId = await seedFullYear2ThroughPhase6_3({
      conn,
      staging,
      adminId: admin.id,
      scanId: 'dscan-p7-http',
    });

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const studentCookie = await login('p7http.student', 'StudentPassword12345');
    const adminCookie = await login('p7http.admin', 'AdminPassword12345');

    // Student forbidden on apply-phase7, publish, unpublish
    for (const ep of ['apply-phase7', 'publish', 'unpublish']) {
      const sRes = await fetch(`${baseUrl}/api/admin/curriculum-staging/${draftId}/${ep}`, {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(sRes.status, 403);
    }

    // Apply Phase 7 via HTTP
    const p7Res = await fetch(`${baseUrl}/api/admin/curriculum-staging/${draftId}/apply-phase7`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(p7Res.status, 201);

    // Simulate an unresolved pending review item -> publish must return 409
    const revRow = await conn.db
      .select()
      .from(curriculumStagingReviewItems)
      .where(eq(curriculumStagingReviewItems.draftId, draftId))
      .get();
    assert.ok(revRow);
    const originalDecision = revRow.decisionStatus;
    await conn.db
      .update(curriculumStagingReviewItems)
      .set({ decisionStatus: 'pending_manual_review' })
      .where(eq(curriculumStagingReviewItems.id, revRow.id))
      .run();

    const blockedPub = await fetch(`${baseUrl}/api/admin/curriculum-staging/${draftId}/publish`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(blockedPub.status, 409);

    // Restore review item and publish cleanly
    await conn.db
      .update(curriculumStagingReviewItems)
      .set({ decisionStatus: originalDecision })
      .where(eq(curriculumStagingReviewItems.id, revRow.id))
      .run();

    const pubRes = await fetch(`${baseUrl}/api/admin/curriculum-staging/${draftId}/publish`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(pubRes.status, 200);

    // Student GET /api/curriculum/modules?year=2 reflects 9 official modules + resources
    const libRes = await fetch(`${baseUrl}/api/curriculum/modules?year=2`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(libRes.status, 200);
    const libData = (await libRes.json()) as {
      modules: Array<{ code: string; resources?: unknown[] }>;
    };
    assert.equal(libData.modules.length, 9);

    // Unpublish cleanly via HTTP
    const unpubRes = await fetch(`${baseUrl}/api/admin/curriculum-staging/${draftId}/unpublish`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(unpubRes.status, 200);

    const libAfterUnpub = await fetch(`${baseUrl}/api/curriculum/modules?year=2`, {
      headers: { cookie: studentCookie },
    });
    const libAfterData = (await libAfterUnpub.json()) as {
      modules: Array<{ isDemoSeed: boolean }>;
    };
    assert.equal(libAfterData.modules.length, 2);
    assert.equal(libAfterData.modules.every((m) => m.isDemoSeed), true);
  } finally {
    server.close();
    await conn.close();
  }
});
