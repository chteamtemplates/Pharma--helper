import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';
import { questions, userQuestionState } from './schema';
import { recordQuestionOutcomeTx } from '../services/retention-service';
import {
  RevisionHubService,
  backfillMissingModuleSlugs,
  slugifyModuleName,
} from '../services/revision-hub-service';

function copyMigrationsBefore(targetName: string): { dir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-rev-mig-'));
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

test('0025_revision_hub migration preserves existing rows and powers Error Bank & Révision Hub API service', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;

  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const pre = copyMigrationsBefore('0025_revision_hub.sql');
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, pre.dir);

    // Seed pre-existing rows before 0025
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year)
       VALUES ('u-rev-1', 'student.rev', 'hash', 'Student Rev', 'student', 2)`
    );
    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
       VALUES ('mod-chimie', 'CHIM2', 2, 1, 's1', 'Chimie Analytique', 'الكيمياء التحليلية', 3, 1, 1)`
    );
    await conn.execute(
      `INSERT INTO questions (id, module_id, question_type, scoring_mode, language, stem, status)
       VALUES ('q-rev-1', 'mod-chimie', 'QCS', 'strict', 'fr', 'Quel est le pH de une solution neutre à 25°C ?', 'published')`
    );
    await conn.execute(
      `INSERT INTO question_options (id, question_id, label, option_text, is_correct, sort_order)
       VALUES ('opt-1', 'q-rev-1', 'A', '7', 1, 0), ('opt-2', 'q-rev-1', 'B', '5', 0, 1)`
    );

    // Apply 0025_revision_hub.sql
    const applied = await runMigrations(conn, getMigrationsDir());
    assert.ok(applied.includes('0025_revision_hub.sql'));

    // Re-running migrations is idempotent
    const appliedAgain = await runMigrations(conn, getMigrationsDir());
    assert.deepEqual(appliedAgain, []);

    // Verify existing rows preserved
    const modCheck = await conn.queryGet<{ title_fr: string; slug: string | null }>(
      `SELECT title_fr, slug FROM modules WHERE id = 'mod-chimie'`
    );
    assert.equal(modCheck?.title_fr, 'Chimie Analytique');
    assert.equal(modCheck?.slug ?? null, null);

    // Admin creates a Drive-backed resource and rejects javascript: URLs
    const hub = new RevisionHubService(conn);
    await assert.rejects(() =>
      hub.adminCreateResource({
        moduleId: 'mod-chimie',
        type: 'cours',
        title: 'Bad XSS Link',
        fileUrl: 'javascript:alert(1)',
      })
    );

    const driveId = '1ZyXwVuTsRqPoNmLkJiHgFeDcBa_98765';
    const createdRes = await hub.adminCreateResource({
      moduleId: 'mod-chimie',
      type: 'cours',
      title: 'Chapitre 1 — Acides & Bases',
      chapterOrder: 1,
      fileUrl: `https://drive.google.com/file/d/${driveId}/view?usp=sharing`,
      correctionUrl: `https://drive.google.com/open?id=${driveId}`,
      fileFormat: 'pdf',
      isPublished: true,
    });
    assert.equal(createdRes?.previewUrl, `https://drive.google.com/file/d/${driveId}/preview`);
    assert.equal(
      createdRes?.downloadUrl,
      `https://drive.google.com/uc?export=download&id=${driveId}`
    );
    assert.equal(
      createdRes?.correctionUrl,
      `https://drive.google.com/file/d/${driveId}/view`
    );

    // Link existing question to new resource
    await conn.db
      .update(questions)
      .set({ resourceId: createdRes!.id })
      .where(eq(questions.id, 'q-rev-1'))
      .run();

    // Bookmark question first, then answer wrong then right via recordQuestionOutcomeTx
    const bm1 = await hub.toggleBookmark('u-rev-1', 'q-rev-1');
    assert.equal(bm1.isBookmarked, true);

    await conn.runWriteTransaction(async (tx) => {
      await recordQuestionOutcomeTx(tx, {
        userId: 'u-rev-1',
        questionId: 'q-rev-1',
        chapterId: null,
        isCorrect: false,
        earnedScore: 0,
        nowIso: '2026-12-28T10:00:00.000Z',
        updateDailyActivity: false,
      });
      await recordQuestionOutcomeTx(tx, {
        userId: 'u-rev-1',
        questionId: 'q-rev-1',
        chapterId: null,
        isCorrect: true,
        earnedScore: 1,
        nowIso: '2026-12-28T10:05:00.000Z',
        updateDailyActivity: false,
      });
    });

    const state = await conn.db
      .select()
      .from(userQuestionState)
      .where(eq(userQuestionState.userId, 'u-rev-1'))
      .get();
    assert.equal(state?.wrongCount, 1);
    assert.equal(state?.correctCount, 1);
    assert.equal(Boolean(state?.isBookmarked), true);
    assert.equal(state?.lastAttemptAt, '2026-12-28T10:05:00.000Z');

    // Progress upsert
    const prog = await hub.upsertProgress('u-rev-1', {
      resourceId: createdRes!.id,
      status: 'done',
    });
    assert.equal(prog.status, 'done');
    assert.ok(prog.completedAt);

    // Module list with real per-user stats
    const list = await hub.listModulesWithStats('u-rev-1', 2);
    assert.equal(list.modules.length, 1);
    assert.equal(list.modules[0].stats.totalCours, 1);
    assert.equal(list.modules[0].stats.completedCount, 1);
    assert.equal(list.modules[0].stats.accuracyPct, 50);
    assert.equal(list.modules[0].stats.wrongCount, 1);
    assert.equal(list.modules[0].stats.bookmarkedCount, 1);

    // Module detail by fallback code/slug
    const detail = await hub.getModuleDetailBySlug('u-rev-1', 'chim2');
    assert.equal(detail.resources.cours.length, 1);
    assert.equal(detail.resources.cours[0].linkedQuestionCount, 1);

    // Question filtering modes
    const allQ = await hub.listQuestions('u-rev-1', { moduleId: 'mod-chimie', mode: 'all' });
    const errQ = await hub.listQuestions('u-rev-1', { resourceId: createdRes!.id, mode: 'errors' });
    const bmQ = await hub.listQuestions('u-rev-1', { mode: 'bookmarks' });
    assert.equal(allQ.count, 1);
    assert.equal(errQ.count, 1);
    assert.equal(bmQ.count, 1);

    // Toggle bookmark off
    const bm2 = await hub.toggleBookmark('u-rev-1', 'q-rev-1');
    assert.equal(bm2.isBookmarked, false);
    const bmAfter = await hub.listQuestions('u-rev-1', { mode: 'bookmarks' });
    assert.equal(bmAfter.count, 0);

    // Slug auto-backfill (including colliding module names)
    assert.equal(slugifyModuleName('Chimie Analytique — S1!'), 'chimie-analytique-s1');
    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active, slug)
       VALUES ('mod-chimie-dup', 'CHIM2B', 2, 2, 's2', 'Chimie Analytique', 'الكيمياء التحليلية', 2, 2, 1, NULL)`
    );
    await backfillMissingModuleSlugs(conn);
    const mod1After = await conn.queryGet<{ slug: string | null }>(
      `SELECT slug FROM modules WHERE id = 'mod-chimie'`
    );
    const mod2After = await conn.queryGet<{ slug: string | null }>(
      `SELECT slug FROM modules WHERE id = 'mod-chimie-dup'`
    );
    assert.equal(mod1After?.slug, 'chimie-analytique');
    assert.equal(mod2After?.slug, 'chimie-analytique-2');

    // Detail lookup works with both backfilled slug and raw module id fallback
    const detailBySlug = await hub.getModuleDetailBySlug('u-rev-1', 'chimie-analytique');
    const detailById = await hub.getModuleDetailBySlug('u-rev-1', 'mod-chimie');
    assert.equal(detailBySlug.module.id, 'mod-chimie');
    assert.equal(detailById.module.slug, 'chimie-analytique');

    // listModulesWithStats always returns non-empty slug
    const listAfterBackfill = await hub.listModulesWithStats('u-rev-1', 2);
    assert.ok(listAfterBackfill.modules.every((m) => m.slug && m.slug.length > 0));

    // searchResources matches title and returns backfilled moduleSlug
    const searchHits = await hub.searchResources('acides', 2);
    assert.equal(searchHits.results.length, 1);
    assert.equal(searchHits.results[0].moduleSlug, 'chimie-analytique');
  } finally {
    conn.close();
    pre.cleanup();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});

test('syncExistingContentToRevisionHub imports from existing tables, classifies types, deduplicates, and is idempotent', async () => {
  const { syncExistingContentToRevisionHub, classifyRevisionResourceType } = await import(
    '../services/revision-hub-sync'
  );

  // Pure classifier checks
  assert.equal(
    classifyRevisionResourceType({
      title: 'Examen E.M.D II — Botanique Pharmaceutique (Annaba, 30 juin 2021)',
      resourceKind: 'exercise',
    }),
    'exam'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'Travaux dirigés de Biochimie N°9 — Bioénergétique',
      resourceKind: 'exercise',
    }),
    'td'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'TP N°2 — Dosage acidimétrique',
      filename: 'tp2.pdf',
    }),
    'tp'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'Articles (a, an, the) — Fiche de grammaire',
      resourceKind: 'reference',
    }),
    'cours'
  );

  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, getMigrationsDir());

    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
       VALUES
         ('mod-bot', 'Y2-BOT', 2, 1, 's1', 'Botanique', 'علم النبات', 3, 1, 1),
         ('mod-bio', 'Y2-BIO', 2, 1, 's1', 'Biochimie', 'الكيمياء الحيوية', 4, 2, 1)`
    );

    const driveExamId = '1ExamBotaniqueDriveId_ABCDE12345';
    const driveTdId = '1TdBiochimieDriveId_ABCDE12345';
    const driveDupId = '1DupDriveId_ABCDE1234567890';
    const driveCourseId = '1CoursBotaniqueDriveId_ABCDE12';

    await conn.execute(
      `INSERT INTO curriculum_resources (id, module_id, resource_kind, title, drive_file_id, original_filename, web_view_link, sort_order, is_active)
       VALUES
         ('cr-1', 'mod-bot', 'exercise', 'Examen E.M.D II — Botanique (2021)', '${driveExamId}', 'emd_bota.pdf', 'https://drive.google.com/file/d/${driveExamId}/view?usp=sharing', 1, 1),
         ('cr-2', 'mod-bio', 'exercise', 'Travaux dirigés de Biochimie N°9', '${driveTdId}', 'td9.pdf', 'https://drive.google.com/file/d/${driveTdId}/view', 2, 1),
         ('cr-3', 'mod-bot', 'reference', 'Planches Botaniques', '${driveDupId}', 'planches.pdf', 'https://drive.google.com/file/d/${driveDupId}/view', 3, 1)`
    );

    // Document with valid URL + document with non-URL local storage key (should be skipped)
    await conn.execute(
      `INSERT INTO documents (id, module_id, title, sha256_hash, storage_key, source_url, status)
       VALUES
         ('doc-1', 'mod-bot', 'Cours Botanique Pharmaceutique', 'hash-1', 'local/bot.pdf', 'https://drive.google.com/file/d/${driveCourseId}/view', 'published'),
         ('doc-local', 'mod-bot', 'Local Only File', 'hash-2', 'local/only.pdf', NULL, 'published')`
    );

    // drive_discovery_items: one duplicate Drive ID (skipped) + one new scanned TP (inserted)
    const driveTpId = '1TpBiochimieScanned_ABCDE12345';
    await conn.execute(
      `INSERT INTO drive_discovery_scans (id, root_folder_id, root_folder_url, study_year, status)
       VALUES ('scan-1', 'root-1', 'https://drive.google.com/drive/folders/root-1', 2, 'completed')`
    );
    await conn.execute(
      `INSERT INTO drive_discovery_items (id, scan_id, drive_file_id, name, mime_type, item_kind, path_text, module_label, resource_category, file_size_bytes, web_view_link, inspection_status)
       VALUES
         ('ddi-dup', 'scan-1', '${driveDupId}', 'Planches Botaniques.pdf', 'application/pdf', 'file', '2e/Botanique/planches.pdf', 'Botanique', 'cours', 2097152, 'https://drive.google.com/file/d/${driveDupId}/view', 'inspected'),
         ('ddi-tp', 'scan-1', '${driveTpId}', 'TP 1 Biochimie.pdf', 'application/pdf', 'file', '2e/Biochimie/TP 1.pdf', 'Biochimie', 'tp', 1572864, 'https://drive.google.com/file/d/${driveTpId}/view', 'scanned_pdf_review')`
    );

    // First sync run
    const first = await syncExistingContentToRevisionHub(conn);
    assert.equal(first.insertedTotal, 5);
    assert.equal(first.bySource.curriculumResources.inserted, 3);
    assert.equal(first.bySource.documents.inserted, 1);
    assert.equal(first.bySource.driveDiscoveryItems.inserted, 1);
    assert.equal(first.skippedDuplicates, 1);

    const examRow = await conn.queryGet<{
      type: string;
      exam_year: number | null;
      session_type: string | null;
      preview_url: string | null;
    }>(`SELECT type, exam_year, session_type, preview_url FROM revision_resources WHERE title LIKE 'Examen%'`);
    assert.equal(examRow?.type, 'exam');
    assert.equal(examRow?.exam_year, 2021);
    assert.equal(examRow?.session_type, 'normale');
    assert.equal(examRow?.preview_url, `https://drive.google.com/file/d/${driveExamId}/preview`);

    const tpRow = await conn.queryGet<{ type: string; is_scanned: number; file_size_mb: number | null }>(
      `SELECT type, is_scanned, file_size_mb FROM revision_resources WHERE title = 'TP 1 Biochimie'`
    );
    assert.equal(tpRow?.type, 'tp');
    assert.equal(tpRow?.is_scanned, 1);
    assert.equal(tpRow?.file_size_mb, 1.5);

    // Second run is strictly idempotent (0 new inserts)
    const second = await syncExistingContentToRevisionHub(conn);
    assert.equal(second.insertedTotal, 0);
    assert.equal(second.skippedDuplicates, 6);

    // Source rows are completely preserved
    const crCount = await conn.queryGet<{ c: number }>(`SELECT count(*) AS c FROM curriculum_resources`);
    assert.equal(Number(crCount?.c ?? 0), 3);
  } finally {
    conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});

test('strict classifier, natural numeric sort, corrigé pairing, and reclassifyAndDeduplicateRevisionHub', async () => {
  const {
    classifyRevisionResourceType,
    detectExamMeta,
    reclassifyAndDeduplicateRevisionHub,
  } = await import('../services/revision-hub-sync');
  const { sortRevisionResourcesByTab, extractNumericOrder } = await import('../../lib/revisionSort');

  // Tricky filenames MUST override generic categories (reference / cours)
  assert.equal(
    classifyRevisionResourceType({
      title: '1-1-TD6-Electrophorese.pdf',
      resourceCategory: 'cours',
      resourceKind: 'reference',
    }),
    'td'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'TP_02_Optique.pdf',
      resourceCategory: 'cours',
    }),
    'tp'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'T.D. n°4 - Cinétique.pdf',
      resourceCategory: 'cours',
    }),
    'td'
  );
  assert.equal(
    classifyRevisionResourceType({
      title: 'EMD_2024_Normale.pdf',
      resourceCategory: 'cours',
      resourceKind: 'reference',
    }),
    'exam'
  );
  const emdMeta = detectExamMeta('exam', 'EMD_2024_Normale.pdf');
  assert.equal(emdMeta.examYear, 2024);
  assert.equal(emdMeta.sessionType, 'normale');

  assert.equal(
    classifyRevisionResourceType({
      title: 'Cours 10 - Osmométrie.pdf',
      pathText: '2e/Biophysique/Cours & TD/',
    }),
    'cours'
  );

  // False-positive safety: http, type, atp, rat must NOT match tp/td/exam
  for (const safeTitle of [
    'http_protocole_guide.pdf',
    'Types_de_liaisons_chimiques.pdf',
    'Metabolisme_ATP_Synthase.pdf',
    'Anatomie_du_rat_de_laboratoire.pdf',
  ]) {
    assert.equal(
      classifyRevisionResourceType({ title: safeTitle }),
      'cours',
      `Expected ${safeTitle} to stay in cours`
    );
  }

  // Numeric extraction picks type-specific number (TD6 -> 6, not leading 1)
  assert.equal(extractNumericOrder('1-1-TD6-Electrophorese.pdf', 'td').groupNum, 6);
  assert.equal(extractNumericOrder('Cours 10 - Osmométrie.pdf', 'cours').groupNum, 10);

  // Natural numeric sort for Cours (1, 2, 10 — not 1, 10, 2)
  const sortedCours = sortRevisionResourcesByTab(
    [
      { title: 'Cours 10 - Osmométrie.pdf', chapterOrder: 0 },
      { title: 'Cours 2 - Statique.pdf', chapterOrder: 0 },
      { title: 'Cours 1 - Introduction.pdf', chapterOrder: 0 },
    ],
    'cours'
  );
  assert.deepEqual(
    sortedCours.map((x) => x.title),
    [
      'Cours 1 - Introduction.pdf',
      'Cours 2 - Statique.pdf',
      'Cours 10 - Osmométrie.pdf',
    ]
  );

  // TD sort pairs corrigé right after its matching TD
  const sortedTd = sortRevisionResourcesByTab(
    [
      { title: 'TD 10 - Thermodynamique' },
      { title: 'Corrigé TD 6 - Electrophorèse' },
      { title: '1-1-TD6-Electrophorese.pdf' },
      { title: 'TD 2 - Solutions' },
    ],
    'td'
  );
  assert.deepEqual(
    sortedTd.map((x) => x.title),
    [
      'TD 2 - Solutions',
      '1-1-TD6-Electrophorese.pdf',
      'Corrigé TD 6 - Electrophorèse',
      'TD 10 - Thermodynamique',
    ]
  );

  // Exam sort: examYear DESC, normale before rattrapage
  const sortedExams = sortRevisionResourcesByTab(
    [
      { title: 'EMD 2022', examYear: 2022, sessionType: 'normale' },
      { title: 'Rattrapage 2024', examYear: 2024, sessionType: 'rattrapage' },
      { title: 'EMD 2024 Normale', examYear: 2024, sessionType: 'normale' },
    ],
    'exam'
  );
  assert.deepEqual(
    sortedExams.map((x) => x.title),
    ['EMD 2024 Normale', 'Rattrapage 2024', 'EMD 2022']
  );

  // DB audit/reclassification & safe duplicate merging
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, getMigrationsDir());
    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
       VALUES ('mod-bioph', 'Y2-BIOPHYSIQUE', 2, 1, 's1', 'Biophysique', 'الفيزياء الحيوية', 3, 1, 1)`
    );

    const sharedDriveId = '1BiophysiqueTD6SharedId_ABCDEF';
    const tpDriveId = '1BiophysiqueTP2DriveId_ABCDEFGH';
    const emdDriveId = '1BiophysiqueEMD2024Id_ABCDEFGH';

    await conn.execute(
      `INSERT INTO revision_resources (id, module_id, type, title, chapter_order, file_url, file_format, is_published)
       VALUES
         ('rr-td-wrong', 'mod-bioph', 'cours', '1-1-TD6-Electrophorese.pdf', 0, 'https://drive.google.com/file/d/${sharedDriveId}/view', 'pdf', 1),
         ('rr-td-dup', 'mod-bioph', 'cours', '1-1-TD6-Electrophorese', 0, 'https://drive.google.com/file/d/${sharedDriveId}/view', 'pdf', 1),
         ('rr-tp-wrong', 'mod-bioph', 'cours', 'TP_02_Optique.pdf', 0, 'https://drive.google.com/file/d/${tpDriveId}/view', 'pdf', 1),
         ('rr-emd-wrong', 'mod-bioph', 'cours', 'EMD_2024_Normale.pdf', 0, 'https://drive.google.com/file/d/${emdDriveId}/view', 'pdf', 1)`
    );
    await conn.execute(
      `INSERT INTO questions (id, module_id, resource_id, question_type, scoring_mode, language, stem, status)
       VALUES ('q-link-1', 'mod-bioph', 'rr-td-dup', 'QCS', 'strict', 'fr', 'Question liée au doublon', 'published')`
    );

    const audit = await reclassifyAndDeduplicateRevisionHub(conn);
    assert.equal(audit.totalBefore, 4);
    assert.equal(audit.totalAfter, 3);
    assert.equal(audit.deduplicatedCount, 1);
    assert.equal(audit.reclassifiedCount, 3);

    const modStats = audit.byModuleBeforeAfter.find((m) => m.moduleCode === 'Y2-BIOPHYSIQUE');
    assert.deepEqual(modStats?.before, { cours: 4, td: 0, tp: 0, exam: 0, qcm_bank: 0 });
    assert.deepEqual(modStats?.after, { cours: 0, td: 1, tp: 1, exam: 1, qcm_bank: 0 });

    // Question stayed attached to surviving keeper row
    const qAfter = await conn.queryGet<{ resource_id: string | null }>(
      `SELECT resource_id FROM questions WHERE id = 'q-link-1'`
    );
    assert.equal(qAfter?.resource_id, 'rr-td-dup');
  } finally {
    conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});
