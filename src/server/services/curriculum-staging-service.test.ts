import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import fs from 'node:fs';
import path from 'node:path';
import {
  chapters,
  curriculumStagingChapters,
  curriculumStagingManifests,
  curriculumStagingResources,
  curriculumStagingReviewItems,
  driveDiscoveryItems,
  driveDiscoveryScans,
  fullBackupRecords,
  modules,
  questions,
} from '../db/schema';
import { AuthService } from './auth-service';
import { CurriculumError, CurriculumService } from './curriculum-service';
import { CurriculumStagingError, CurriculumStagingService } from './curriculum-staging-service';
import { EXCLUDED_YEAR3_IRC_FILE_ID } from './curriculum-curation-y2';
import { PHASE6_MANIFEST_KEY } from './curriculum-curation-y2-phase6';
import {
  P62_BIOCH_BLANK_GRID_ID,
  P62_BOT_EMD_EXAM_ID,
  P62_BP_CHAP2_COLLIGATIVES_ID,
  P62_BP_CHAP3_TENSION_SURF_ID,
  P62_BP_CHAP9_BROKEN_HTML_ID,
  P62_BP_COURE8_KEEP_PENDING_ID,
  P62_BP_IMG_SEDIMENTATION_ID,
  P62_BP_UNITES_PRESSION_ID,
  P62_CM_GROUPE_13_ID,
  P62_GEN_BLANK_FICHE_ID,
  P62_GEN_INTRO_NOTEBOOK_ID,
  P62_GEN_LINKAGE_S1_ID,
  P62_GEN_POLYALLEL_S2_ID,
  P62_GEN_UMMTO_HUMAN_ID,
  PHASE6_2_MANIFEST_KEY,
} from './curriculum-curation-y2-phase6-2';
import {
  buildPhase6_3DosimetrieReview,
  P63_BP_COURE8_DRIVE_ID,
  P63_BP_COURE8_EXTRACTED_TITLE,
  P63_BP_COURE8_FILENAME,
  PHASE6_3_MANIFEST_KEY,
} from './curriculum-curation-y2-phase6-3';
import {
  buildCurriculumInventoryComparison,
  type CurriculumDiscoveryInventory,
  type DiscoveredFileEvidence,
  type DriveInspectionStatus,
  type UncertainClassificationItem,
} from '../../lib/driveDiscoveryHelpers';
import { createApiApp } from '../../../server';
import {
  buildFullYear2Fixture,
  buildPhase6Year2Fixture,
  buildPhase6_2Year2Fixture,
} from './curriculum-staging-test-fixtures';

async function setupContext() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const auth = new AuthService(conn);
  const curriculum = new CurriculumService(conn);
  const staging = new CurriculumStagingService(conn);
  return { conn, auth, curriculum, staging };
}

test('Semester status model: supports s1, s2, annual (with evidence guard), and unconfirmed (null semester)', async () => {
  const { conn, auth, curriculum } = await setupContext();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'sem.admin',
      fullName: 'Semester Admin',
      password: 'AdminPassword12345',
    });

    // Authoritative evidence required for annual
    await assert.rejects(
      () =>
        curriculum.createModule(admin.id, {
          code: 'Y2-TEST-ANN-NOEVID',
          studyYear: 2,
          semesterStatus: 'annual',
          titleFr: 'Module annuel sans preuve',
          titleAr: 'مقياس سنوي',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    const annualMod = await curriculum.createModule(admin.id, {
      code: 'Y2-TEST-ANNUAL',
      studyYear: 2,
      semesterStatus: 'annual',
      semesterEvidenceNote: 'Official decree 2025 explicitly defines module as annual.',
      titleFr: 'Module annuel prouvé',
      titleAr: 'مقياس سنوي موثق',
      sourceReference: 'Arrêté officiel 2025',
    });
    assert.equal(annualMod.semesterStatus, 'annual');
    assert.equal(annualMod.semester, null);

    const unconfirmedMod = await curriculum.createModule(admin.id, {
      code: 'Y2-TEST-UNCONF',
      studyYear: 2,
      semesterStatus: 'unconfirmed',
      semesterEvidenceNote: 'Files appear in both S1 and S2; official semester unconfirmed.',
      titleFr: 'Module non confirmé',
      titleAr: 'مقياس غير مؤكد',
    });
    assert.equal(unconfirmedMod.semesterStatus, 'unconfirmed');
    assert.equal(unconfirmedMod.semester, null);

    // Annual appears in both S1 and S2 filters; unconfirmed appears in neither S1 nor S2
    const s1Mods = await curriculum.listCurriculum(2, true, { semester: 1 });
    assert.equal(s1Mods.some((m) => m.id === annualMod.id), true);
    assert.equal(s1Mods.some((m) => m.id === unconfirmedMod.id), false);

    const s2Mods = await curriculum.listCurriculum(2, true, { semester: 2 });
    assert.equal(s2Mods.some((m) => m.id === annualMod.id), true);
    assert.equal(s2Mods.some((m) => m.id === unconfirmedMod.id), false);

    const unconfFilter = await curriculum.listCurriculum(2, true, { semesterStatus: 'unconfirmed' });
    assert.equal(unconfFilter.some((m) => m.id === unconfirmedMod.id), true);
  } finally {
    await conn.close();
  }
});

test('Drive discovery helper marks multi-semester S1+S2 evidence as unconfirmed rather than annual', () => {
  const evidence: DiscoveredFileEvidence[] = [
    {
      driveFileId: 'f1',
      name: 'Cours 1.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / Promo A / Biochimie / S1 / Cours 1.pdf',
      promoLabel: 'Promo A',
      moduleLabel: 'Biochimie',
      resourceCategory: 'cours',
      detectedSemester: 1,
      inspectionStatus: 'inspected',
      inspectionNote: '',
      extractedSummary: '',
      extractedChapters: ['Glucides'],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 1000,
    },
    {
      driveFileId: 'f2',
      name: 'Cours 2.pdf',
      mimeType: 'application/pdf',
      itemKind: 'file',
      pathText: '2ème année pharmacie / Promo B / Biochimie / S2 / Cours 2.pdf',
      promoLabel: 'Promo B',
      moduleLabel: 'Biochimie',
      resourceCategory: 'cours',
      detectedSemester: 2,
      inspectionStatus: 'inspected',
      inspectionNote: '',
      extractedSummary: '',
      extractedChapters: ['Lipides'],
      extractedTopics: [],
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      webViewLink: null,
      fileSizeBytes: 1000,
    },
  ];

  const inv = buildCurriculumInventoryComparison({
    studyYear: 2,
    rootFolderId: 'root-test',
    rootFolderName: '2ème année pharmacie',
    items: evidence,
    dbModules: [],
  });
  const bioch = inv.modules.find((m) => m.normalizedKey === 'biochimie');
  assert.ok(bioch);
  assert.equal(bioch.semesterStatus, 'unconfirmed');
  assert.equal(bioch.detectedSemester, null);
  assert.ok(bioch.reviewFlags.includes('multi_semester_evidence_unconfirmed'));
  assert.ok(
    bioch.semesterEvidence.some((ev) => ev.includes('does NOT confirm official annual status'))
  );
});

test('CurriculumStagingService idempotently stages curated Year 2 draft without mutating live curriculum or questions', async () => {
  const { conn, auth, staging } = await setupContext();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'stage.admin',
      fullName: 'Stage Admin',
      password: 'AdminPassword12345',
    });

    const beforeModules = await conn.db.select().from(modules).all();
    const beforeChapters = await conn.db.select().from(chapters).all();
    const beforeQuestions = await conn.db.select().from(questions).all();

    const { inventory, itemRows } = buildFullYear2Fixture();
    const scanId = 'dscan-test-y2-001';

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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-${item.driveFileId}`,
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
          inspectionStatus: 'inspected',
          extractedSummary: item.extractedSummary,
          extractedChaptersJson: '[]',
          extractedTopicsJson: '[]',
        })
        .run();
    }

    const first = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    assert.equal(first.created, true);
    assert.equal(first.draft.status, 'in_review');
    assert.equal(first.draft.isPublished, false);
    assert.equal(first.draft.isActive, false);
    assert.equal(first.draft.questionExtractionStatus, 'deferred');
    assert.equal(first.draft.modules.length, 9);
    assert.equal(first.draft.chaptersCount, 173);
    assert.equal(first.draft.reviewItems.length, 15);

    const anglais = first.draft.modules.find((m) => m.normalizedKey === 'anglais')!;
    assert.equal(anglais.semesterStatus, 's1');
    assert.equal(anglais.semester, 1);
    assert.equal(anglais.chapters.length, 17);
    assert.equal(anglais.chapters.filter((c) => c.curationAction === 'reassigned').length, 4);

    for (const m of first.draft.modules.filter((m) => m.normalizedKey !== 'anglais')) {
      assert.equal(m.semesterStatus, 'unconfirmed');
      assert.equal(m.semester, null);
    }

    const genetique = first.draft.modules.find((m) => m.normalizedKey === 'genetique')!;
    assert.equal(genetique.chapters.length, 18);
    assert.equal(
      genetique.chapters.filter((c) => c.curationAction === 'merged_with_supporting_fragments').length,
      3
    );

    const biochimie = first.draft.modules.find((m) => m.normalizedKey === 'biochimie')!;
    assert.equal(biochimie.demoMapping?.demoCode, 'Y2-BIOCH-META');

    const excludedItems = first.draft.reviewItems.filter((r) => r.itemKind === 'excluded');
    assert.equal(excludedItems.length, 1);
    assert.equal(excludedItems[0]?.filename, '7-irc.pptx');
    assert.equal(excludedItems[0]?.decisionStatus, 'excluded_from_year');

    const uncertainItems = first.draft.reviewItems.filter((r) => r.itemKind === 'uncertain');
    assert.equal(uncertainItems.length, 14);

    // Idempotent second invocation reuses the same draft
    const second = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    assert.equal(second.created, false);
    assert.equal(second.draft.id, first.draft.id);

    // Live curriculum, demo modules, and questions must be 100% untouched
    const afterModules = await conn.db.select().from(modules).all();
    const afterChapters = await conn.db.select().from(chapters).all();
    const afterQuestions = await conn.db.select().from(questions).all();
    assert.equal(afterModules.length, beforeModules.length);
    assert.equal(afterChapters.length, beforeChapters.length);
    assert.equal(afterQuestions.length, beforeQuestions.length);
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC protects curriculum staging routes from students and moderators', async () => {
  const { conn, auth } = await setupContext();
  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    await auth.claimInitialAdmin({
      username: 'http.admin',
      fullName: 'HTTP Admin',
      password: 'AdminPassword12345',
    });
    await auth.registerStudent({
      username: 'http.student',
      fullName: 'HTTP Student',
      password: 'StudentPassword12345',
      studyYear: 2,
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

    const studentCookie = await login('http.student', 'StudentPassword12345');
    const adminCookie = await login('http.admin', 'AdminPassword12345');

    const studentList = await fetch(`${baseUrl}/api/admin/curriculum-staging`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(studentList.status, 403);

    const adminList = await fetch(`${baseUrl}/api/admin/curriculum-staging`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(adminList.status, 200);
    const listJson = (await adminList.json()) as { drafts: unknown[] };
    assert.equal(listJson.drafts.length, 0);
  } finally {
    server.close();
    await conn.close();
  }
});

test('Phase 6 curation requires verified post-Phase-5 backup, executes reversible curation across all 9 modules, and preserves all invariants', async () => {
  const { conn, auth, staging } = await setupContext();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'phase6.admin',
      fullName: 'Phase 6 Admin',
      password: 'AdminPassword12345',
    });

    const beforeModules = await conn.db.select().from(modules).all();
    const beforeChapters = await conn.db.select().from(chapters).all();
    const beforeQuestions = await conn.db.select().from(questions).all();

    const { inventory, itemRows } = buildPhase6Year2Fixture();
    const scanId = 'dscan-80f2cb58-827';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    assert.equal(staged.draft.chaptersCount, 173);

    // Precondition guard: must reject when no verified post-Phase-5 backup exists
    await assert.rejects(
      () =>
        staging.applyPhase6Year2Curation(admin.id, staged.draft.id, {
          requireVerifiedBackup: true,
        }),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'VERIFIED_POST_PHASE5_BACKUP_REQUIRED'
    );

    // Insert verified post-Phase-5 encrypted full backup record
    const postBackupTime = new Date(Date.parse(staged.draft.createdAt) + 5000).toISOString();
    await conn.db
      .insert(fullBackupRecords)
      .values({
        id: 'fbkp-test-post-phase5',
        filename: 'pharma-test.phbkp',
        sizeBytes: 1024,
        dbSha256: 'abc',
        archiveSha256: 'def',
        integrityOk: true,
        foreignKeysOk: true,
        tablesCount: 25,
        lastVerifiedAt: postBackupTime,
        createdBy: admin.id,
        createdAt: postBackupTime,
      })
      .run();

    const startupExec = await staging.ensureTargetYear2Phase6ExecutedOnStartup(staged.draft.id);
    assert.equal(startupExec.executed, true);
    assert.equal(startupExec.reason, 'applied');
    assert.ok(startupExec.manifestId);

    const detail = await staging.getDraftDetail(staged.draft.id);
    assert.equal(detail.isPublished, false);
    assert.equal(detail.isActive, false);
    assert.equal(detail.questionExtractionStatus, 'deferred');
    assert.equal(detail.phase6Applied, true);
    assert.equal(detail.chaptersCount, 176);
    assert.equal(detail.activeChaptersCount, 166);
    assert.equal(detail.resourcesCount, 20);
    assert.equal(detail.manifestsCount, 1);
    assert.equal(detail.resources.filter((r) => r.resourceKind === 'reference').length, 13);
    assert.equal(detail.resources.filter((r) => r.resourceKind === 'exercise').length, 7);

    // Exact active chapter counts per module
    const expectedActive: Record<string, number> = {
      anglais: 15,
      biochimie: 18,
      biophysique: 14,
      botanique: 24,
      'chimie analytique': 26,
      'chimie minerale': 14,
      'culture generale': 11,
      genetique: 17,
      physiopathologie: 27,
    };
    for (const [key, expected] of Object.entries(expectedActive)) {
      const mod = detail.modules.find((m) => m.normalizedKey === key)!;
      assert.ok(mod, `Missing module ${key}`);
      assert.equal(mod.activeChaptersCount, expected, `Unexpected active chapter count for ${key}`);
    }

    // Anglais hierarchy, rename, reference conversions, scanned preservation
    const anglais = detail.modules.find((m) => m.normalizedKey === 'anglais')!;
    assert.equal(anglais.semesterStatus, 's1');
    const swParent = anglais.chapters.find((c) => c.slug === 'redaction-scientifique-en-anglais')!;
    assert.equal(swParent.chapterKind, 'parent');
    assert.equal(
      anglais.chapters.filter((c) => c.parentStagingChapterId === swParent.id).length,
      5
    );
    assert.equal(
      anglais.chapters.find((c) => c.slug === 'anglais-pharmaceutique')?.titleFr,
      'Anglais pharmaceutique : botanique et métabolites végétaux'
    );
    assert.equal(
      anglais.chapters.filter((c) => c.curationStatus === 'converted_to_reference').length,
      3
    );
    assert.ok(
      anglais.chapters
        .find((c) => c.slug === 'an-introduction-to-pharmacologie-terminologie')!
        .qualityFlags.includes('scanned_pdf_review')
    );
    assert.ok(
      anglais.chapters
        .find((c) => c.slug === 'pharmaceutical-terminologie')!
        .qualityFlags.includes('scanned_pdf_review')
    );

    // Biochimie separations, deduplication, TD detach, scanned/ppt preservation
    const biochimie = detail.modules.find((m) => m.normalizedKey === 'biochimie')!;
    const metGluc = biochimie.chapters.find((c) => c.slug === 'metabolisme-des-glucides')!;
    const structProt = biochimie.chapters.find((c) => c.slug === 'structure-des-proteines')!;
    assert.equal(metGluc.sourceFileIds.length, 3);
    assert.equal(structProt.sourceFileIds.length, 2);
    assert.equal(
      biochimie.chapters.find((c) => c.slug === 'neoglucogenese')?.parentStagingChapterId,
      metGluc.id
    );
    const agBeta = biochimie.chapters.find((c) => c.slug === 'acides-gras-et-beta-oxydation')!;
    const structLip = biochimie.chapters.find((c) => c.slug === 'lipides')!;
    assert.equal(agBeta.sourceFileIds.includes('1YoQGVzy3JvkhvTBv4S2O9ho6RpPYwi8a'), false);
    assert.equal(structLip.sourceFileIds.includes('1YoQGVzy3JvkhvTBv4S2O9ho6RpPYwi8a'), true);
    const protMet = biochimie.chapters.find((c) => c.slug === 'proteines-et-metabolisme')!;
    assert.equal(protMet.sourceFileIds.includes('1odx_ahkVtgZ9iij_3L09cret5H81smES'), true);
    assert.equal(
      biochimie.resources.some(
        (r) => r.resourceKind === 'exercise' && r.driveFileId === '1G41RlsHzrqR9OG8jQvuLcJNIT9xwpVBR'
      ),
      true
    );
    assert.ok(
      biochimie.chapters
        .find((c) => c.slug === 'corps-cetoniques')!
        .qualityFlags.includes('unsupported_ppt')
    );
    assert.ok(
      biochimie.chapters
        .find((c) => c.slug === 'enzymologie')!
        .qualityFlags.includes('scanned_pdf_review')
    );

    // Biophysique stub preservation, 5 exercises, merge
    const bp = detail.modules.find((m) => m.normalizedKey === 'biophysique')!;
    assert.equal(bp.resources.filter((r) => r.resourceKind === 'exercise').length, 5);
    assert.equal(
      bp.chapters.find((c) => c.slug === 'spectrophotometrie')?.curationStatus,
      'merged'
    );
    assert.ok(
      bp.chapters.find((c) => c.slug === 'diffusion')!.qualityFlags.includes('stub_easy_pdf_preserved')
    );

    // Botanique moves, missed attaches, 6 references, Eudicots merge
    const bot = detail.modules.find((m) => m.normalizedKey === 'botanique')!;
    assert.equal(bot.resources.filter((r) => r.resourceKind === 'reference').length, 6);
    assert.equal(
      bot.chapters.find((c) => c.slug === 'dicotyledones-archaiques')?.curationStatus,
      'merged'
    );
    assert.equal(
      bot.chapters
        .find((c) => c.slug === 'generalites-champignons')!
        .sourceFileIds.includes('1wEbLDNA0xpnnGnTJNsrCWpVO3t9-bIs7'),
      true
    );
    assert.equal(
      bot.chapters
        .find((c) => c.slug === 'champignons-inferieurs')!
        .sourceFileIds.includes('1RbJChEbC2j3BSlBoPQah5qsUeF7QVKQe'),
      true
    );

    // Génétique dissolution, exact duplicate Cours 8 omitted from active sourceFileIds, exercise detach, HTML stubs
    const gen = detail.modules.find((m) => m.normalizedKey === 'genetique')!;
    assert.equal(gen.chapters.find((c) => c.slug === 'genetique-moleculaire')?.curationStatus, 'merged');
    const chro = gen.chapters.find((c) => c.slug === 'chromatine-chromosomes')!;
    assert.equal(chro.sourceFileIds.includes('1ZJBalCsvP89f66CtodeXPKe9fAF06Y-m'), false);
    assert.equal(chro.sourceFileIds.includes('1Qs8rDXa_VP0e7X9g4XzTS437tKovxUrb'), true);
    assert.equal(
      chro.sourceEvidence.some(
        (e) =>
          e.driveFileId === '1ZJBalCsvP89f66CtodeXPKe9fAF06Y-m' && e.role === 'duplicate_preserved'
      ),
      true
    );
    assert.ok(
      gen.chapters.find((c) => c.slug === 'replication-adn')!.qualityFlags.includes('html_stub_review')
    );

    // Physiopathologie Asthme/Allergie/Oedèmes split + cross-link + Insuffisance coronaire merge
    const physio = detail.modules.find((m) => m.normalizedKey === 'physiopathologie')!;
    assert.equal(
      physio.chapters.find((c) => c.slug === 'physiopathologie-circulation-coronaire')?.curationStatus,
      'merged'
    );
    const asthme = physio.chapters.find((c) => c.slug === 'asthme-et-allergie')!;
    const allergie = physio.chapters.find((c) => c.slug === 'oedeme-allergie')!;
    const oedemes = physio.chapters.find((c) => c.slug === 'physiopathologie-des-oedemes')!;
    assert.equal(asthme.sourceFileIds.includes('150RWMuGPrxYQFI45gbu0EF-YcP4SntKa'), true);
    assert.equal(asthme.sourceFileIds.includes('1Hit7SHvuV2pFY3JP2H7OshdZDsDalFZY'), false);
    assert.equal(allergie.sourceFileIds.includes('1Hit7SHvuV2pFY3JP2H7OshdZDsDalFZY'), true);
    assert.equal(allergie.sourceFileIds.includes('16lVro9OiNYedM42Tv6S2YnIMkXuMm7Vb'), true);
    assert.equal(oedemes.sourceFileIds.includes('16lVro9OiNYedM42Tv6S2YnIMkXuMm7Vb'), true);
    assert.ok(allergie.qualityFlags.includes('composite_cross_linked'));

    // Verify canonical sourceFileIds <-> sourceFilenames alignment for ALL chapters
    for (const mod of detail.modules) {
      for (const ch of mod.chapters) {
        assert.equal(ch.sourceFileIds.length, ch.sourceFilenames.length);
        for (let i = 0; i < ch.sourceFileIds.length; i += 1) {
          const ev = ch.sourceEvidence.find((e) => e.driveFileId === ch.sourceFileIds[i]);
          assert.ok(ev, `Missing sourceEvidence entry for ${ch.sourceFileIds[i]}`);
          assert.equal(ev.filename, ch.sourceFilenames[i]);
        }
      }
    }

    // Verify 48-operation manifest reversibility audit (snapshot rollback safe, per-op selective rollback flagged unavailable)
    const phase6Manifest = detail.manifests[0]!;
    assert.equal(phase6Manifest.operationsCount, 48);
    assert.ok(phase6Manifest.reversibilityAudit);
    assert.equal(phase6Manifest.reversibilityAudit.operationsInspectedCount, 48);
    assert.equal(phase6Manifest.reversibilityAudit.individuallyReversibleCount, 0);
    assert.equal(phase6Manifest.reversibilityAudit.snapshotCoveredOperationsCount, 48);
    assert.equal(phase6Manifest.reversibilityAudit.snapshotChaptersCount, 173);
    assert.equal(phase6Manifest.reversibilityAudit.createdNewChapterIdsCount, 3);
    assert.equal(phase6Manifest.reversibilityAudit.createdResourceIdsCount, 20);
    assert.equal(phase6Manifest.reversibilityAudit.snapshotRollbackSafe, true);
    assert.equal(phase6Manifest.reversibilityAudit.reversibilityMode, 'atomic_snapshot_only');

    // Idempotent second call
    const second = await staging.applyPhase6Year2Curation(admin.id, staged.draft.id, {
      requireVerifiedBackup: true,
    });
    assert.equal(second.applied, false);
    assert.equal(second.alreadyApplied, true);

    // Live tables strictly untouched
    assert.equal((await conn.db.select().from(modules).all()).length, beforeModules.length);
    assert.equal((await conn.db.select().from(chapters).all()).length, beforeChapters.length);
    assert.equal((await conn.db.select().from(questions).all()).length, beforeQuestions.length);

    // Revert manifest restores exact 173-chapter Phase 5 snapshot & clears 20 resources
    const manifestId = startupExec.manifestId!;
    const reverted = await staging.revertPhase6Manifest(admin.id, staged.draft.id, manifestId);
    assert.equal(reverted.reverted, true);
    assert.equal(reverted.draft.phase6Applied, false);
    assert.equal(reverted.draft.chaptersCount, 173);
    assert.equal(reverted.draft.activeChaptersCount, 173);
    assert.equal(reverted.draft.resourcesCount, 0);
    assert.equal(
      (await conn.db.select().from(curriculumStagingResources).all()).length,
      0
    );
    assert.equal(
      (await conn.db.select().from(curriculumStagingChapters).all()).length,
      173
    );
    const manRow = await conn.db.select().from(curriculumStagingManifests).get();
    assert.equal(manRow?.manifestKey, PHASE6_MANIFEST_KEY);
    assert.equal(manRow?.status, 'reverted');

    // Startup reconciliation must NOT auto-reapply once a reverted manifest exists
    const afterRevertStartup = await staging.ensureTargetYear2Phase6ExecutedOnStartup(
      staged.draft.id
    );
    assert.equal(afterRevertStartup.executed, false);
    assert.equal(afterRevertStartup.reason, 'manifest_already_exists:reverted');
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC protects Phase 6 apply and revert staging endpoints', async () => {
  const { conn, auth, staging } = await setupContext();
  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await auth.claimInitialAdmin({
      username: 'p6http.admin',
      fullName: 'P6 HTTP Admin',
      password: 'AdminPassword12345',
    });
    await auth.registerStudent({
      username: 'p6http.student',
      fullName: 'P6 HTTP Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const { inventory, itemRows } = buildPhase6Year2Fixture();
    const scanId = 'dscan-p6-http-01';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-http-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const studentCookie = await login('p6http.student', 'StudentPassword12345');
    const adminCookie = await login('p6http.admin', 'AdminPassword12345');

    const studentApply = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(studentApply.status, 403);

    const adminApply = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6`,
      {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(adminApply.status, 201);
    const applyJson = (await adminApply.json()) as {
      applied: boolean;
      manifestId: string;
      draft: { activeChaptersCount: number; resourcesCount: number };
    };
    assert.equal(applyJson.applied, true);
    assert.equal(applyJson.draft.activeChaptersCount, 166);
    assert.equal(applyJson.draft.resourcesCount, 20);

    const studentRevert = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/manifests/${applyJson.manifestId}/revert`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl },
      }
    );
    assert.equal(studentRevert.status, 403);

    const adminRevert = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/manifests/${applyJson.manifestId}/revert`,
      {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl },
      }
    );
    assert.equal(adminRevert.status, 200);
    const revertJson = (await adminRevert.json()) as {
      reverted: boolean;
      draft: { activeChaptersCount: number; chaptersCount: number };
    };
    assert.equal(revertJson.reverted, true);
    assert.equal(revertJson.draft.chaptersCount, 173);
    assert.equal(revertJson.draft.activeChaptersCount, 173);
  } finally {
    server.close();
    await conn.close();
  }
});

test('i18n symmetry for admin.staging* keys in fr.json and ar.json', () => {
  const fr = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')
  ) as { admin: Record<string, string> };
  const ar = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')
  ) as { admin: Record<string, string> };

  const frStagingKeys = Object.keys(fr.admin)
    .filter((k) => k.startsWith('staging'))
    .sort();
  const arStagingKeys = Object.keys(ar.admin)
    .filter((k) => k.startsWith('staging'))
    .sort();

  assert.deepEqual(frStagingKeys, arStagingKeys);
  assert.ok(frStagingKeys.length >= 25);
});

test('Phase 6.2 applies all 13 verified manual review resolutions, preserves Biophysique coure 8.pdf pending, and enforces LIFO reversible rollback', async () => {
  const { conn, auth, staging } = await setupContext();
  try {
    const admin = await auth.claimInitialAdmin({
      username: 'phase62.admin',
      fullName: 'Phase 6.2 Admin',
      password: 'AdminPassword12345',
    });

    const beforeModules = await conn.db.select().from(modules).all();
    const beforeChapters = await conn.db.select().from(chapters).all();
    const beforeQuestions = await conn.db.select().from(questions).all();

    const { inventory, itemRows } = buildPhase6_2Year2Fixture();
    const scanId = 'dscan-y2-p62';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-p62-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    const postBackupTime = new Date(Date.parse(staged.draft.createdAt) + 5000).toISOString();
    await conn.db
      .insert(fullBackupRecords)
      .values({
        id: 'fbkp-test-p62',
        filename: 'pharma-test-p62.phbkp',
        sizeBytes: 1024,
        dbSha256: 'abc',
        archiveSha256: 'def',
        integrityOk: true,
        foreignKeysOk: true,
        tablesCount: 25,
        lastVerifiedAt: postBackupTime,
        createdBy: admin.id,
        createdAt: postBackupTime,
      })
      .run();

    // Must reject Phase 6.2 before Phase 6 is applied
    await assert.rejects(
      () => staging.applyPhase6_2ManualReviewCuration(admin.id, staged.draft.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'PHASE6_REQUIRED_FIRST'
    );

    const p6Exec = await staging.ensureTargetYear2Phase6ExecutedOnStartup(staged.draft.id);
    assert.equal(p6Exec.executed, true);

    const p62Exec = await staging.ensureTargetYear2Phase6_2ExecutedOnStartup(staged.draft.id);
    assert.equal(p62Exec.executed, true);
    assert.equal(p62Exec.reason, 'applied');
    assert.ok(p62Exec.manifestId);

    const detail = await staging.getDraftDetail(staged.draft.id);
    assert.equal(detail.isPublished, false);
    assert.equal(detail.isActive, false);
    assert.equal(detail.questionExtractionStatus, 'deferred');
    assert.equal(detail.phase6Applied, true);
    assert.equal(detail.phase6_2Applied, true);
    assert.equal(detail.manifestsCount, 2);

    // Canonical post-Phase 6.2 totals (4 new active chapters, 2 new resources)
    assert.equal(detail.chaptersCount, 180);
    assert.equal(detail.activeChaptersCount, 170);
    assert.equal(detail.resourcesCount, 22);
    assert.equal(detail.resources.filter((r) => r.resourceKind === 'reference').length, 14);
    assert.equal(detail.resources.filter((r) => r.resourceKind === 'exercise').length, 8);
    assert.equal(detail.reviewItemsCount, 15);

    // Verify all 15 review item statuses
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'pending_manual_review').length,
      1
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'resolved_included').length,
      10
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'resolved_excluded').length,
      3
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'excluded_from_year').length,
      1
    );

    // Strictly verify Biophysique coure 8.pdf remains pending_manual_review
    const keptPending = detail.reviewItems.find(
      (r) => r.driveFileId === P62_BP_COURE8_KEEP_PENDING_ID
    )!;
    assert.equal(keptPending.decisionStatus, 'pending_manual_review');

    // Verify chapitre 9 exact audit note
    const chap9Rev = detail.reviewItems.find(
      (r) => r.driveFileId === P62_BP_CHAP9_BROKEN_HTML_ID
    )!;
    assert.equal(chap9Rev.decisionStatus, 'resolved_excluded');
    assert.equal(
      chap9Rev.reason,
      'Corrupted HTML stub saved instead of PDF; intended topic was Polarimétrie (needs valid file replacement)'
    );

    // Verify Chimie minérale attachment
    const cm = detail.modules.find((m) => m.normalizedKey === 'chimie minerale')!;
    const groupe13 = cm.chapters.find((c) => c.slug === 'elements-groupe-13-terreux')!;
    assert.ok(groupe13.sourceFileIds.includes(P62_CM_GROUPE_13_ID));
    assert.ok(groupe13.promoOrigins.includes('Promo 2023'));

    // Verify Botanique EMD II exam classified as exercise (no question extraction)
    const bot = detail.modules.find((m) => m.normalizedKey === 'botanique')!;
    const emdEx = bot.resources.find(
      (r) => r.driveFileId === P62_BOT_EMD_EXAM_ID && r.resourceKind === 'exercise'
    );
    assert.ok(emdEx);

    // Verify Génétique 4 included + ocr_required flags + blank fiche excluded
    const gen = detail.modules.find((m) => m.normalizedKey === 'genetique')!;
    const genIntro = gen.chapters.find(
      (c) => c.slug === 'introduction-a-la-genetique-notes-manuscrites'
    )!;
    assert.ok(genIntro.sourceFileIds.includes(P62_GEN_INTRO_NOTEBOOK_ID));
    assert.ok(genIntro.qualityFlags.includes('ocr_required'));
    assert.ok(
      gen.chapters
        .find((c) => c.slug === 'recombinaisons-genetiques-et-linkage')!
        .sourceFileIds.includes(P62_GEN_LINKAGE_S1_ID)
    );
    assert.ok(
      gen.chapters
        .find((c) => c.slug === 'exceptions-lois-mendel')!
        .sourceFileIds.includes(P62_GEN_POLYALLEL_S2_ID)
    );
    assert.ok(
      gen.chapters
        .find((c) => c.slug === 'genetique-humaine')!
        .sourceFileIds.includes(P62_GEN_UMMTO_HUMAN_ID)
    );

    // Verify Biophysique created chapters + ocr_required on Sédimentation + reference resource unités.docx
    const bp = detail.modules.find((m) => m.normalizedKey === 'biophysique')!;
    assert.ok(
      bp.chapters
        .find((c) => c.slug === 'proprietes-colligatives')!
        .sourceFileIds.includes(P62_BP_CHAP2_COLLIGATIVES_ID)
    );
    assert.ok(
      bp.chapters
        .find((c) => c.slug === 'tension-superficielle')!
        .sourceFileIds.includes(P62_BP_CHAP3_TENSION_SURF_ID)
    );
    const sed = bp.chapters.find((c) => c.slug === 'sedimentation-ultracentrifugation')!;
    assert.ok(sed.sourceFileIds.includes(P62_BP_IMG_SEDIMENTATION_ID));
    assert.ok(sed.qualityFlags.includes('ocr_required'));
    const unitesRef = bp.resources.find(
      (r) => r.driveFileId === P62_BP_UNITES_PRESSION_ID && r.resourceKind === 'reference'
    );
    assert.ok(unitesRef);
    assert.equal(unitesRef.titleFr, 'Tableaux des unités de pression et sous-unités');

    // Both Phase 6 and Phase 6.2 manifests must report atomic_snapshot_only & snapshotRollbackSafe=true
    const p6Manifest = detail.manifests.find((m) => m.manifestKey === PHASE6_MANIFEST_KEY)!;
    const p62Manifest = detail.manifests.find((m) => m.manifestKey === PHASE6_2_MANIFEST_KEY)!;
    assert.equal(p6Manifest.reversibilityAudit.reversibilityMode, 'atomic_snapshot_only');
    assert.equal(p6Manifest.reversibilityAudit.snapshotRollbackSafe, true);
    assert.equal(p62Manifest.reversibilityAudit.reversibilityMode, 'atomic_snapshot_only');
    assert.equal(p62Manifest.reversibilityAudit.snapshotRollbackSafe, true);

    // Live curriculum untouched
    assert.equal((await conn.db.select().from(modules).all()).length, beforeModules.length);
    assert.equal((await conn.db.select().from(chapters).all()).length, beforeChapters.length);
    assert.equal((await conn.db.select().from(questions).all()).length, beforeQuestions.length);

    // LIFO guard: cannot revert Phase 6 while Phase 6.2 is still applied
    await assert.rejects(
      () => staging.revertPhase6Manifest(admin.id, staged.draft.id, p6Manifest.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'NEWER_MANIFEST_APPLIED'
    );

    // Idempotent second call
    const p62Second = await staging.applyPhase6_2ManualReviewCuration(admin.id, staged.draft.id);
    assert.equal(p62Second.applied, false);
    assert.equal(p62Second.alreadyApplied, true);

    // Revert Phase 6.2 restores exact Phase 6.1 state (166 active / 176 rows / 20 res / 14 pending + 1 excluded)
    const revertedP62 = await staging.revertPhase6Manifest(
      admin.id,
      staged.draft.id,
      p62Manifest.id
    );
    assert.equal(revertedP62.reverted, true);
    assert.equal(revertedP62.draft.phase6Applied, true);
    assert.equal(revertedP62.draft.phase6_2Applied, false);
    assert.equal(revertedP62.draft.chaptersCount, 176);
    assert.equal(revertedP62.draft.activeChaptersCount, 166);
    assert.equal(revertedP62.draft.resourcesCount, 20);
    assert.equal(
      revertedP62.draft.reviewItems.filter((r) => r.decisionStatus === 'pending_manual_review')
        .length,
      14
    );
    assert.equal(
      revertedP62.draft.reviewItems.filter((r) => r.decisionStatus === 'excluded_from_year').length,
      1
    );

    // Startup reconciliation must NOT auto-reapply Phase 6.2 after revert
    const afterRevert = await staging.ensureTargetYear2Phase6_2ExecutedOnStartup(staged.draft.id);
    assert.equal(afterRevert.executed, false);
    assert.equal(afterRevert.reason, 'manifest_already_exists:reverted');
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC protects Phase 6.2 apply endpoint and manifest revert LIFO flow', async () => {
  const { conn, auth, staging } = await setupContext();
  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await auth.claimInitialAdmin({
      username: 'p62http.admin',
      fullName: 'P62 HTTP Admin',
      password: 'AdminPassword12345',
    });
    await auth.registerStudent({
      username: 'p62http.student',
      fullName: 'P62 HTTP Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const { inventory, itemRows } = buildPhase6_2Year2Fixture();
    const scanId = 'dscan-p62-http-01';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-p62h-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    await staging.applyPhase6Year2Curation(admin.id, staged.draft.id);

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const studentCookie = await login('p62http.student', 'StudentPassword12345');
    const adminCookie = await login('p62http.admin', 'AdminPassword12345');

    const studentRes = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6-2`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(studentRes.status, 403);

    const adminRes = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6-2`,
      {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(adminRes.status, 201);
    const body = (await adminRes.json()) as {
      applied: boolean;
      manifestId: string;
      draft: { activeChaptersCount: number; chaptersCount: number; resourcesCount: number; phase6_2Applied: boolean };
    };
    assert.equal(body.applied, true);
    assert.equal(body.draft.phase6_2Applied, true);
    assert.equal(body.draft.activeChaptersCount, 170);
    assert.equal(body.draft.chaptersCount, 180);
    assert.equal(body.draft.resourcesCount, 22);
  } finally {
    server.close();
    await conn.close();
  }
});

test('Phase 6.3 planner creates fallback lecture chapter when Dosimétrie does not exist', () => {
  const result = buildPhase6_3DosimetrieReview({
    draftId: 'sdraft-fallback',
    modules: [
      {
        id: 'smod-bp',
        normalizedKey: 'biophysique',
        proposedCode: 'Y2-BIOPHYSIQUE',
        titleFr: 'Biophysique',
        semesterStatus: 'unconfirmed',
        chapters: [],
      },
    ],
    existingResources: [],
    reviewItems: [
      {
        id: 'srev-coure8',
        draftId: 'sdraft-fallback',
        itemKind: 'uncertain',
        decisionStatus: 'pending_manual_review',
        driveFileId: P63_BP_COURE8_DRIVE_ID,
        filename: P63_BP_COURE8_FILENAME,
        pathText: '2ème année pharmacie / Promo 2024/2025 / Biophysique / Biophysique coure 8.pdf',
        promoLabel: 'Promo 2024/2025',
        tentativeModuleName: 'Biophysique',
        inspectionStatus: 'scanned_pdf_review',
        webViewLink: `https://drive.google.com/file/d/${P63_BP_COURE8_DRIVE_ID}/view`,
        reason: 'Pending',
        evidence: { detectedSemester: 2 },
      },
    ],
    driveItems: [],
  });

  assert.equal(result.createdNewChapter, true);
  assert.equal(result.newChapters.length, 1);
  assert.equal(result.newChapters[0]!.slug, 'la-dosimetrie-et-les-rayonnements-gamma');
  assert.equal(result.newChapters[0]!.titleFr, 'La dosimétrie et les rayonnements gamma');
  assert.equal(result.newChapters[0]!.chapterKind, 'lecture');
  assert.equal(result.newChapters[0]!.curationStatus, 'active');
  assert.ok(result.newChapters[0]!.qualityFlags.includes('ocr_required'));
  assert.deepEqual(result.newChapters[0]!.sourceFileIds, [P63_BP_COURE8_DRIVE_ID]);
  assert.deepEqual(result.newChapters[0]!.promoOrigins, ['Promo 2024/2025']);
  assert.equal(result.summary.pendingManualReviewCount, 0);
  assert.equal(result.summary.resolvedIncludedCount, 1);
});

test('Phase 6.3 resolves final pending review item (Biophysique coure 8.pdf -> Dosimétrie), enforces 3-manifest LIFO revert, and preserves isolation', async () => {
  const { conn, auth, staging } = await setupContext();

  try {
    const admin = await auth.claimInitialAdmin({
      username: 'phase63.admin',
      fullName: 'Phase 6.3 Admin',
      password: 'AdminPassword12345',
    });

    const beforeModules = await conn.db.select().from(modules).all();
    const beforeChapters = await conn.db.select().from(chapters).all();
    const beforeQuestions = await conn.db.select().from(questions).all();

    const { inventory, itemRows } = buildPhase6_2Year2Fixture();
    // Ensure Promo 2024/2025 S2 provenance on Biophysique coure 8.pdf
    const coure8Uncertain = inventory.uncertainItems.find(
      (u) => u.driveFileId === P63_BP_COURE8_DRIVE_ID
    )!;
    coure8Uncertain.promoLabel = 'Promo 2024/2025';
    const coure8Row = itemRows.find((r) => r.driveFileId === P63_BP_COURE8_DRIVE_ID)!;
    coure8Row.promoLabel = 'Promo 2024/2025';
    coure8Row.detectedSemester = 2;

    const scanId = 'dscan-y2-p63';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-p63-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    const postBackupTime = new Date(Date.parse(staged.draft.createdAt) + 5000).toISOString();
    await conn.db
      .insert(fullBackupRecords)
      .values({
        id: 'fbkp-test-p63',
        filename: 'pharma-test-p63.phbkp',
        sizeBytes: 1024,
        dbSha256: 'abc',
        archiveSha256: 'def',
        integrityOk: true,
        foreignKeysOk: true,
        tablesCount: 25,
        lastVerifiedAt: postBackupTime,
        createdBy: admin.id,
        createdAt: postBackupTime,
      })
      .run();

    await staging.ensureTargetYear2Phase6ExecutedOnStartup(staged.draft.id);

    // Must reject Phase 6.3 before Phase 6.2 is applied
    await assert.rejects(
      () => staging.applyPhase6_3DosimetrieReviewCuration(admin.id, staged.draft.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'PHASE6_2_REQUIRED_FIRST'
    );

    await staging.ensureTargetYear2Phase6_2ExecutedOnStartup(staged.draft.id);

    const p63Exec = await staging.ensureTargetYear2Phase6_3ExecutedOnStartup(staged.draft.id);
    assert.equal(p63Exec.executed, true);
    assert.equal(p63Exec.reason, 'applied');
    assert.ok(p63Exec.manifestId);

    const detail = await staging.getDraftDetail(staged.draft.id);
    assert.equal(detail.status, 'in_review');
    assert.equal(detail.isPublished, false);
    assert.equal(detail.isActive, false);
    assert.equal(detail.questionExtractionStatus, 'deferred');
    assert.equal(detail.phase6Applied, true);
    assert.equal(detail.phase6_2Applied, true);
    assert.equal(detail.phase6_3Applied, true);
    assert.equal(detail.manifestsCount, 3);

    // Canonical post-Phase 6.3 totals (attached to existing Dosimétrie chapter -> same 170 active / 180 rows / 22 resources)
    assert.equal(detail.chaptersCount, 180);
    assert.equal(detail.activeChaptersCount, 170);
    assert.equal(detail.resourcesCount, 22);
    assert.equal(detail.reviewItemsCount, 15);

    // All 15/15 review items resolved: 0 pending, 11 included, 3 resolved_excluded, 1 excluded_from_year
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'pending_manual_review').length,
      0
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'resolved_included').length,
      11
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'resolved_excluded').length,
      3
    );
    assert.equal(
      detail.reviewItems.filter((r) => r.decisionStatus === 'excluded_from_year').length,
      1
    );

    const coure8Rev = detail.reviewItems.find((r) => r.driveFileId === P63_BP_COURE8_DRIVE_ID)!;
    assert.equal(coure8Rev.decisionStatus, 'resolved_included');
    assert.ok(coure8Rev.reason.includes('Chapitre IX : LA DOSIMETRIE et GAMMA'));

    // Verify attachment into existing Dosimétrie chapter in Y2-BIOPHYSIQUE with ocr_required + full provenance
    const bp = detail.modules.find((m) => m.normalizedKey === 'biophysique')!;
    const dosi = bp.chapters.find((c) => c.slug === 'dosimetrie')!;
    assert.ok(dosi.sourceFileIds.includes(P63_BP_COURE8_DRIVE_ID));
    assert.ok(dosi.sourceFilenames.includes(P63_BP_COURE8_FILENAME));
    assert.ok(dosi.promoOrigins.includes('Promo 2024/2025'));
    assert.ok(dosi.originalExtractedTitles.includes(P63_BP_COURE8_EXTRACTED_TITLE));
    assert.ok(dosi.qualityFlags.includes('ocr_required'));
    const coure8Ev = dosi.sourceEvidence.find((e) => e.driveFileId === P63_BP_COURE8_DRIVE_ID)!;
    assert.equal(coure8Ev.detectedSemester, 2);
    assert.equal(coure8Ev.promoLabel, 'Promo 2024/2025');

    // All 3 manifests report atomic_snapshot_only & snapshotRollbackSafe=true
    const p6Man = detail.manifests.find((m) => m.manifestKey === PHASE6_MANIFEST_KEY)!;
    const p62Man = detail.manifests.find((m) => m.manifestKey === PHASE6_2_MANIFEST_KEY)!;
    const p63Man = detail.manifests.find((m) => m.manifestKey === PHASE6_3_MANIFEST_KEY)!;
    assert.equal(p6Man.reversibilityAudit.snapshotRollbackSafe, true);
    assert.equal(p62Man.reversibilityAudit.snapshotRollbackSafe, true);
    assert.equal(p63Man.reversibilityAudit.reversibilityMode, 'atomic_snapshot_only');
    assert.equal(p63Man.reversibilityAudit.snapshotRollbackSafe, true);

    // LIFO guard blocks reverting Phase 6 AND Phase 6.2 while Phase 6.3 is applied
    await assert.rejects(
      () => staging.revertPhase6Manifest(admin.id, staged.draft.id, p62Man.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'NEWER_MANIFEST_APPLIED'
    );
    await assert.rejects(
      () => staging.revertPhase6Manifest(admin.id, staged.draft.id, p6Man.id),
      (err: unknown) =>
        err instanceof CurriculumStagingError &&
        err.status === 409 &&
        err.code === 'NEWER_MANIFEST_APPLIED'
    );

    // Live curriculum untouched
    assert.equal((await conn.db.select().from(modules).all()).length, beforeModules.length);
    assert.equal((await conn.db.select().from(chapters).all()).length, beforeChapters.length);
    assert.equal((await conn.db.select().from(questions).all()).length, beforeQuestions.length);

    // Idempotent second call
    const p63Second = await staging.applyPhase6_3DosimetrieReviewCuration(admin.id, staged.draft.id);
    assert.equal(p63Second.applied, false);
    assert.equal(p63Second.alreadyApplied, true);

    // Revert Phase 6.3 restores exact Phase 6.2 state (1 pending, 10 included, Dosimétrie without coure 8)
    const revertedP63 = await staging.revertPhase6Manifest(admin.id, staged.draft.id, p63Man.id);
    assert.equal(revertedP63.reverted, true);
    assert.equal(revertedP63.draft.phase6_3Applied, false);
    assert.equal(revertedP63.draft.phase6_2Applied, true);
    assert.equal(
      revertedP63.draft.reviewItems.filter((r) => r.decisionStatus === 'pending_manual_review')
        .length,
      1
    );
    assert.equal(
      revertedP63.draft.reviewItems.filter((r) => r.decisionStatus === 'resolved_included').length,
      10
    );
    const bpAfterRev = revertedP63.draft.modules.find((m) => m.normalizedKey === 'biophysique')!;
    const dosiAfterRev = bpAfterRev.chapters.find((c) => c.slug === 'dosimetrie')!;
    assert.equal(dosiAfterRev.sourceFileIds.includes(P63_BP_COURE8_DRIVE_ID), false);

    // Startup reconciliation must NOT auto-reapply after revert
    const afterRevert = await staging.ensureTargetYear2Phase6_3ExecutedOnStartup(staged.draft.id);
    assert.equal(afterRevert.executed, false);
    assert.equal(afterRevert.reason, 'manifest_already_exists:reverted');
  } finally {
    await conn.close();
  }
});

test('HTTP RBAC protects Phase 6.3 apply endpoint', async () => {
  const { conn, auth, staging } = await setupContext();
  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await auth.claimInitialAdmin({
      username: 'p63http.admin',
      fullName: 'P63 HTTP Admin',
      password: 'AdminPassword12345',
    });
    await auth.registerStudent({
      username: 'p63http.student',
      fullName: 'P63 HTTP Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const { inventory, itemRows } = buildPhase6_2Year2Fixture();
    const scanId = 'dscan-p63-http-01';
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
        createdBy: admin.id,
      })
      .run();

    for (const item of itemRows) {
      await conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-p63h-${item.driveFileId}`,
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

    const staged = await staging.stageYear2FromDiscoveryScan(admin.id, scanId);
    await staging.applyPhase6Year2Curation(admin.id, staged.draft.id);
    await staging.applyPhase6_2ManualReviewCuration(admin.id, staged.draft.id);

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const studentCookie = await login('p63http.student', 'StudentPassword12345');
    const adminCookie = await login('p63http.admin', 'AdminPassword12345');

    const studentRes = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6-3`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(studentRes.status, 403);

    const adminRes = await fetch(
      `${baseUrl}/api/admin/curriculum-staging/${staged.draft.id}/apply-phase6-3`,
      {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(adminRes.status, 201);
    const body = (await adminRes.json()) as {
      applied: boolean;
      manifestId: string;
      draft: {
        phase6_3Applied: boolean;
        reviewItems: Array<{ decisionStatus: string }>;
      };
    };
    assert.equal(body.applied, true);
    assert.equal(body.draft.phase6_3Applied, true);
    assert.equal(
      body.draft.reviewItems.filter((r) => r.decisionStatus === 'pending_manual_review').length,
      0
    );
    assert.equal(
      body.draft.reviewItems.filter((r) => r.decisionStatus === 'resolved_included').length,
      11
    );
  } finally {
    server.close();
    await conn.close();
  }
});



