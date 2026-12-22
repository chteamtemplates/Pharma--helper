import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { AuthService } from './auth-service';
import { CurriculumError, CurriculumService } from './curriculum-service';
import { CurriculumImportService } from './curriculum-import-service';
import { QuestionService } from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { createApiApp } from '../../../server';

async function setupStep3Context() {
  const nowProvider = () => new Date('2026-11-28T10:00:00.000Z');
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const authService = new AuthService(conn.db);
  const curriculumService = new CurriculumService(conn);
  const curriculumImportService = new CurriculumImportService(conn);
  const questionService = new QuestionService(conn);
  const practiceService = new PracticeService(conn.db, nowProvider);
  const examService = new ExamService(conn.db, nowProvider);

  return {
    conn,
    authService,
    curriculumService,
    curriculumImportService,
    questionService,
    practiceService,
    examService,
  };
}

function collectLeafKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

test('Step 3 i18n parity: FR and AR locale files have identical keys', () => {
  const fr = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')
  ) as Record<string, unknown>;
  const ar = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')
  ) as Record<string, unknown>;

  assert.deepEqual(collectLeafKeys(fr), collectLeafKeys(ar));
});

test('Demo curriculum remains isolated from real universities and cannot be verified as official', async () => {
  const ctx = await setupStep3Context();
  try {
    const admin = await ctx.authService.claimInitialAdmin({
      username: 'step3_admin_iso',
      fullName: 'Admin Step3',
      password: 'Password123!',
    });

    const allModules = await ctx.curriculumService.listCurriculum(undefined, true);
    assert.ok(allModules.length > 0);
    const demoMod = allModules.find((m) => m.isDemoSeed);
    assert.ok(demoMod);
    assert.equal(demoMod.universityId, null);
    assert.equal(demoMod.verificationStatus, 'draft');

    await assert.rejects(
      () =>
        ctx.curriculumService.updateModule(admin.id, demoMod.id, {
          universityId: 'univ-alger',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    await assert.rejects(
      () =>
        ctx.curriculumService.reviewCurriculumEntry(admin.id, {
          entityType: 'module',
          entityId: demoMod.id,
          decision: 'approve',
          sourceReference: 'Fake Decree',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    const officialOnly = await ctx.curriculumService.listCurriculum(undefined, true, {
      origin: 'official',
    });
    assert.equal(officialOnly.length, 0);

    const demoOnly = await ctx.curriculumService.listCurriculum(undefined, true, {
      origin: 'demo',
    });
    assert.equal(demoOnly.length, allModules.length);
  } finally {
    ctx.conn.close();
  }
});

test('Official curriculum supports nullable coefficient, optional single-language title, non-unique officialCode, and 2-level subchapters', async () => {
  const ctx = await setupStep3Context();
  try {
    const admin = await ctx.authService.claimInitialAdmin({
      username: 'step3_admin_tax',
      fullName: 'Admin Taxonomy',
      password: 'Password123!',
    });

    const m1 = await ctx.curriculumService.createModule(admin.id, {
      code: 'ALG-Y3-PHAR301',
      officialCode: 'PHAR-301',
      officialName: 'Pharmacologie spéciale',
      titleFr: 'Pharmacologie spéciale',
      studyYear: 3,
      semester: 1,
      universityId: 'univ-alger',
      coefficient: null,
      sourceReference: 'Programme Officiel Alger 2024',
      sourceUrl: 'https://facmed.univ-alger.dz/pharmacie',
    });

    const m2 = await ctx.curriculumService.createModule(admin.id, {
      code: 'ORN-Y3-PHAR301',
      officialCode: 'PHAR-301',
      officialName: 'علم الأدوية الخاص',
      titleAr: 'علم الأدوية الخاص',
      studyYear: 3,
      semester: 1,
      universityId: 'univ-oran',
      sourceReference: 'Canevas Oran 2024',
    });

    assert.equal(m1.coefficient, null);
    assert.equal(m1.titleAr, '');
    assert.equal(m2.coefficient, null);
    assert.equal(m2.titleFr, '');
    assert.equal(m1.officialCode, 'PHAR-301');
    assert.equal(m2.officialCode, 'PHAR-301');

    // Approve requires valid sourceReference
    await assert.rejects(
      () =>
        ctx.curriculumService.reviewCurriculumEntry(admin.id, {
          entityType: 'module',
          entityId: m1.id,
          decision: 'approve',
          sourceReference: '',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    const reviewed = await ctx.curriculumService.reviewCurriculumEntry(admin.id, {
      entityType: 'module',
      entityId: m1.id,
      decision: 'approve',
      sourceReference: 'Arrêté N° 104',
      verificationNote: 'Vérifié sur arrêté officiel',
    });
    assert.equal(reviewed.entityType, 'module');
    if (reviewed.entityType === 'module') {
      assert.equal(reviewed.module.verificationStatus, 'verified');
    }

    const chap = await ctx.curriculumService.createChapter(admin.id, {
      moduleId: m1.id,
      slug: 'antibiotiques',
      titleFr: 'Antibiotiques bêta-lactamines',
      sourceReference: 'Arrêté N° 104',
      verificationStatus: 'verified',
    });

    const subchap = await ctx.curriculumService.createChapter(admin.id, {
      moduleId: m1.id,
      parentChapterId: chap.id,
      slug: 'penicillines',
      titleFr: 'Pénicillines G et A',
      sourceReference: 'Arrêté N° 104',
      verificationStatus: 'verified',
    });

    assert.equal(subchap.parentChapterId, chap.id);

    // Block 3rd level nesting
    await assert.rejects(
      () =>
        ctx.curriculumService.createChapter(admin.id, {
          moduleId: m1.id,
          parentChapterId: subchap.id,
          slug: 'amoxicilline-sub',
          titleFr: 'Amoxicilline',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    // Block cross-module parentChapterId
    await assert.rejects(
      () =>
        ctx.curriculumService.createChapter(admin.id, {
          moduleId: m2.id,
          parentChapterId: chap.id,
          slug: 'cross-mod',
          titleFr: 'Cross module',
        }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    // Verify nested subchapters structure and FTS matching by officialName/officialCode
    const listedAlgiers = await ctx.curriculumService.listCurriculum(3, false, {
      semester: 1,
      universityId: 'univ-alger',
      universityScope: 'specific',
      origin: 'official',
      verificationStatus: 'verified',
    });
    assert.equal(listedAlgiers.length, 1);
    assert.equal(listedAlgiers[0]?.chapters.length, 1);
    assert.equal(listedAlgiers[0]?.chapters[0]?.subchapters?.length, 1);
    assert.equal(listedAlgiers[0]?.subchaptersCount, 1);

    const ftsMatch = await ctx.curriculumService.searchCurriculumFts('PHAR-301', 3, {
      universityId: 'univ-alger',
      universityScope: 'specific',
    });
    assert.equal(ftsMatch.modules.length, 1);
    assert.equal(ftsMatch.modules[0]?.id, m1.id);

    // Practice & Exam parent-chapter filtering includes subchapter questions
    const student = await ctx.authService.registerStudent({
      username: 'step3_student_sub',
      fullName: 'Student Sub',
      password: 'Password123!',
      studyYear: 3,
      universityId: 'univ-alger',
    });

    const createdQ = await ctx.questionService.createQuestion(admin.id, {
      moduleId: m1.id,
      chapterId: subchap.id,
      questionType: 'QCS',
      difficulty: 2,
      stem: 'Quel est le mécanisme principal des pénicillines ?',
      explanation: 'Inhibition des PLP (transpeptidases).',
      options: [
        { label: 'A', optionText: 'Inhibition de la synthèse du peptidoglycane', isCorrect: true },
        { label: 'B', optionText: 'Inhibition de la sous-unité 30S', isCorrect: false },
      ],
    });
    await ctx.questionService.reviewQuestion(admin.id, createdQ.id, { decision: 'approve' });

    const practicePool = await ctx.practiceService.listPracticePool(student.id, {
      moduleId: m1.id,
      chapterId: chap.id,
    });
    assert.equal(practicePool.questions.length, 1);
    assert.equal(practicePool.questions[0]?.id, createdQ.id);

    const randomExam = await ctx.examService.startRandomExamAttempt(student.id, {
      moduleId: m1.id,
      chapterId: chap.id,
      questionCount: 1,
      durationMinutes: 10,
      scoringMode: 'strict',
    });
    assert.equal(randomExam.items.length, 1);
    assert.equal(randomExam.items[0]?.question.id, createdQ.id);
  } finally {
    ctx.conn.close();
  }
});

test('CSV and JSON curriculum import: preview, validation, duplicate detection, staging, approval, and rollback protection', async () => {
  const ctx = await setupStep3Context();
  try {
    const admin = await ctx.authService.claimInitialAdmin({
      username: 'step3_admin_imp',
      fullName: 'Admin Importer',
      password: 'Password123!',
    });

    const csvContent = [
      'universityCode,studyYear,semester,moduleCode,officialCode,officialName,titleFr,titleAr,coefficient,sourceReference,sourceUrl,chapterSlug,chapterTitleFr,subchapterSlug,subchapterTitleFr',
      'ALGER-1,4,1,ALG-Y4-TOX,TOX-401,Toxicologie générale,Toxicologie générale,,3,Canevas Pharmacie Alger 2024,https://univ-alger.dz/tox,toxico-cinetique,Toxicocinétique,absorption-tox,Absorption des toxiques',
      'ALGER-1,4,1,ALG-Y4-TOX,TOX-401,Toxicologie générale,Toxicologie générale,,3,Canevas Pharmacie Alger 2024,https://univ-alger.dz/tox,toxico-cinetique,Toxicocinétique,absorption-tox,Absorption des toxiques',
      'UNKNOWN_UNIV,4,1,BAD-MOD,,Bad,Bad,,,Source,,ch1,Chap1,,',
      'ALGER-1,4,1,BAD-URL,,Bad URL,Bad URL,,,Source,javascript:alert(1),ch1,Chap1,,',
      'ALGER-1,4,1,NO-CHAP-SUB,,No Chap,No Chap,,,Source,,,,sub-only,Orphan Sub',
    ].join('\n');

    const beforeCount = (await ctx.curriculumService.listCurriculum(undefined, true)).length;

    const preview = await ctx.curriculumImportService.previewImport({
      format: 'csv',
      content: csvContent,
    });
    assert.equal(preview.totalRows, 5);
    assert.equal(preview.validCount, 1);
    assert.equal(preview.duplicateCount, 1);
    assert.equal(preview.invalidCount, 3);
    assert.equal(preview.summary.newModulesCount, 1);
    assert.equal(preview.summary.newChaptersCount, 1);
    assert.equal(preview.summary.newSubchaptersCount, 1);
    assert.equal(preview.items[1]?.duplicateReason, 'duplicate_in_batch');

    // Preview does not mutate DB
    assert.equal((await ctx.curriculumService.listCurriculum(undefined, true)).length, beforeCount);

    // Apply stages as in_review and inactive
    const applied = await ctx.curriculumImportService.applyImport(admin.id, {
      format: 'csv',
      content: csvContent,
    });
    assert.equal(applied.batch.status, 'applied');
    assert.equal(applied.batch.createdModulesCount, 1);
    assert.equal(applied.batch.createdChaptersCount, 1);
    assert.equal(applied.batch.createdSubchaptersCount, 1);

    // Active student view must NOT show unapproved staged entries
    assert.equal(
      (await ctx.curriculumService.listCurriculum(4, false, { origin: 'official' })).length,
      0
    );

    const stagedList = await ctx.curriculumService.listCurriculum(4, true, { origin: 'official' });
    assert.equal(stagedList.length, 1);
    assert.equal(stagedList[0]?.verificationStatus, 'in_review');
    assert.equal(stagedList[0]?.isActive, false);

    // Re-previewing same CSV detects existing_database duplicate
    const secondPreview = await ctx.curriculumImportService.previewImport({
      format: 'csv',
      content:
        'universityCode,studyYear,semester,moduleCode,officialCode,officialName,titleFr,sourceReference,chapterSlug,chapterTitleFr,subchapterSlug,subchapterTitleFr\nALGER-1,4,1,ALG-Y4-TOX,TOX-401,Toxicologie générale,Toxicologie générale,Canevas Pharmacie Alger 2024,toxico-cinetique,Toxicocinétique,absorption-tox,Absorption des toxiques',
    });
    assert.equal(secondPreview.duplicateCount, 1);
    assert.equal(secondPreview.items[0]?.duplicateReason, 'existing_database');

    // Approve batch activates & verifies all created entries
    const approvedBatch = await ctx.curriculumImportService.approveImportBatch(
      admin.id,
      applied.batch.id,
      'Approved after ministerial decree check'
    );
    assert.equal(approvedBatch.approvedModulesCount, 1);
    assert.equal(approvedBatch.approvedChaptersCount, 2);

    const activeOfficial = await ctx.curriculumService.listCurriculum(4, false, {
      origin: 'official',
      verificationStatus: 'verified',
    });
    assert.equal(activeOfficial.length, 1);
    assert.equal(activeOfficial[0]?.chapters[0]?.verificationStatus, 'verified');
    assert.equal(
      activeOfficial[0]?.chapters[0]?.subchapters?.[0]?.verificationStatus,
      'verified'
    );

    // JSON hierarchical import + clean rollback
    const jsonPayload = JSON.stringify({
      universityCode: 'CONST-3',
      sourceReference: 'Canevas Constantine 2024',
      modules: [
        {
          studyYear: 2,
          semester: 2,
          moduleCode: 'CST-Y2-BOT',
          officialName: 'Botanique pharmaceutique',
          titleFr: 'Botanique pharmaceutique',
          chapters: [
            {
              slug: 'systematique',
              titleFr: 'Systématique végétale',
              subchapters: [{ slug: 'alcaloide-plantes', titleFr: 'Plantes à alcaloïdes' }],
            },
          ],
        },
      ],
    });

    const jsonApplied = await ctx.curriculumImportService.applyImport(admin.id, {
      format: 'json',
      content: jsonPayload,
    });
    assert.equal(jsonApplied.batch.createdModulesCount, 1);
    assert.equal(jsonApplied.batch.createdChaptersCount, 1);
    assert.equal(jsonApplied.batch.createdSubchaptersCount, 1);

    const rolledBack = await ctx.curriculumImportService.rollbackImportBatch(
      admin.id,
      jsonApplied.batch.id,
      'Wrong academic year in JSON'
    );
    assert.equal(rolledBack.status, 'rolled_back');
    assert.equal(
      (
        await ctx.curriculumService.listCurriculum(2, true, { origin: 'official' })
      ).filter((m) => m.code === 'CST-Y2-BOT').length,
      0
    );

    // Dependency-safe rollback protection: attach a question to ALG-Y4-TOX and expect 409
    await ctx.questionService.createQuestion(admin.id, {
      moduleId: activeOfficial[0]!.id,
      chapterId: activeOfficial[0]!.chapters[0]!.id,
      questionType: 'QCS',
      difficulty: 1,
      stem: 'Question dépendante de TOX-401 ?',
      explanation: 'Explication test',
      options: [
        { label: 'A', optionText: 'Oui', isCorrect: true },
        { label: 'B', optionText: 'Non', isCorrect: false },
      ],
    });

    await assert.rejects(
      () =>
        ctx.curriculumImportService.rollbackImportBatch(
          admin.id,
          applied.batch.id,
          'Attempt blocked rollback'
        ),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 409
    );
  } finally {
    ctx.conn.close();
  }
});

test('HTTP RBAC protects Step 3 curriculum review/import routes and migration preserves existing data', async () => {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn);

  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await authService.claimInitialAdmin({
      username: 'http_admin_s3',
      fullName: 'HTTP Admin S3',
      password: 'Password123!',
    });
    await authService.registerStudent({
      username: 'http_student_s3',
      fullName: 'HTTP Student S3',
      password: 'Password123!',
      studyYear: 1,
    });

    const studentLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'http_student_s3', password: 'Password123!' }),
    });
    assert.equal(studentLogin.status, 200);
    const studentCookie = (studentLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'http_admin_s3', password: 'Password123!' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = (adminLogin.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    // Student blocked on Step 3 admin routes (403)
    const studentPreview = await fetch(`${baseUrl}/api/admin/curriculum/import/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: studentCookie, origin: baseUrl },
      body: JSON.stringify({ format: 'csv', content: 'moduleCode\nX' }),
    });
    assert.equal(studentPreview.status, 403);

    const studentBatches = await fetch(`${baseUrl}/api/admin/curriculum/import/batches`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(studentBatches.status, 403);

    // Admin can apply + approve + filter official verified curriculum
    const applyRes = await fetch(`${baseUrl}/api/admin/curriculum/import/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: adminCookie, origin: baseUrl },
      body: JSON.stringify({
        format: 'json',
        content: JSON.stringify({
          universityCode: 'SETIF-1',
          sourceReference: 'Canevas Sétif 2024',
          modules: [
            {
              studyYear: 1,
              semester: 1,
              moduleCode: 'STF-Y1-ANAT',
              officialName: 'Anatomie humaine',
              titleFr: 'Anatomie humaine',
              chapters: [{ slug: 'osteologie', titleFr: 'Ostéologie' }],
            },
          ],
        }),
      }),
    });
    assert.equal(applyRes.status, 201);
    const applyJson = (await applyRes.json()) as { batch: { id: string } };

    const approveRes = await fetch(
      `${baseUrl}/api/admin/curriculum/import/batches/${applyJson.batch.id}/approve`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: adminCookie, origin: baseUrl },
        body: JSON.stringify({ note: 'Validé' }),
      }
    );
    assert.equal(approveRes.status, 200);

    const officialRes = await fetch(
      `${baseUrl}/api/curriculum/modules?origin=official&verificationStatus=verified`,
      { headers: { cookie: studentCookie } }
    );
    assert.equal(officialRes.status, 200);
    const officialJson = (await officialRes.json()) as {
      modules: Array<{ code: string; universityCode: string | null }>;
    };
    assert.equal(officialJson.modules.length, 1);
    assert.equal(officialJson.modules[0]?.code, 'STF-Y1-ANAT');
    assert.equal(officialJson.modules[0]?.universityCode, 'SETIF-1');
  } finally {
    server.close();
    conn.close();
  }
});
