import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  auditLog,
  chapters,
  curriculumStagingDrafts,
  curriculumStagingModules,
  curriculumStagingResources,
  documents,
  driveDiscoveryItems,
  driveDiscoveryScans,
  ingestionItems,
  ingestionJobs,
  modules,
  questionOptions,
  questions,
  questionSourceTriage,
  sources,
} from '../db/schema';
import { computeQuestionContentHash } from './question-service';
import { createApiApp } from '../../../server';

async function createTriageTestContext() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  return { conn, authService, baseUrl, server };
}

test('Phase 8.1 Question Source Triage API enforces RBAC, classifies candidates, persists triage + audit_log, and never mutates questions or discovery', async () => {
  const { conn, authService, baseUrl, server } = await createTriageTestContext();
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'triage_admin',
      fullName: 'Triage Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    const modUser = await authService.registerStudent({
      username: 'triage_mod',
      fullName: 'Triage Mod',
      password: 'ModPassword123!',
      studyYear: 2,
    });
    const moderator = await authService.assignUserRole(admin.id, modUser.id, 'moderator');
    const modSess = await authService.createSession(moderator.id);

    const student = await authService.registerStudent({
      username: 'triage_student',
      fullName: 'Triage Student',
      password: 'StudentPassword123!',
      studyYear: 2,
    });
    const studentSess = await authService.createSession(student.id);

    const scanId = 'dscan-80f2cb58-827';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    // Seed discovery files covering all inclusion union criteria + non-candidate lecture
    await conn.db
      .insert(driveDiscoveryItems)
      .values([
        {
          id: 'ddi-1',
          scanId,
          driveFileId: 'file-exam-corrig',
          name: 'EMD1 Botanique Corrigé 2024.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2023-2024/Botanique/EMD1 Botanique Corrigé 2024.pdf',
          promoLabel: 'Promo 2023/2024',
          moduleLabel: 'Botanique',
          resourceCategory: 'exam',
          detectedSemester: 1,
          webViewLink: 'https://drive.google.com/file/d/file-exam-corrig/view',
          inspectionStatus: 'inspected',
          extractedSummary: 'Question 1: ... Réponse juste A',
          extractedQuestionsCount: 320,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-2',
          scanId,
          driveFileId: 'file-paces-cours',
          name: 'QCM Bioch PACES Tutorat.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2022-2023/Biochimie/QCM Bioch PACES Tutorat.pdf',
          promoLabel: 'Promo 2022/2023',
          moduleLabel: 'Biochimie',
          resourceCategory: 'cours',
          detectedSemester: 1,
          webViewLink: 'https://drive.google.com/file/d/file-paces-cours/view',
          inspectionStatus: 'inspected',
          extractedSummary: 'Tutorat PACES concours médecine France 1.',
          extractedQuestionsCount: 256,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-3',
          scanId,
          driveFileId: 'file-scanned-exam',
          name: 'Emd Botanique de deuxième semestre',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2020-2021/Botanique/Emd Botanique de deuxième semestre',
          promoLabel: 'Promo 2020/2021',
          moduleLabel: 'Botanique',
          resourceCategory: 'exam',
          detectedSemester: 2,
          webViewLink: 'https://drive.google.com/file/d/file-scanned-exam/view',
          inspectionStatus: 'scanned_pdf_review',
          extractedSummary: '',
          extractedQuestionsCount: 0,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-4',
          scanId,
          driveFileId: 'file-staging-exercise',
          name: 'Exercices de concentration.docx',
          mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2024-2025/Chimie analytique/Exercices de concentration.docx',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Chimie analytique',
          resourceCategory: 'other',
          detectedSemester: 1,
          webViewLink: 'https://drive.google.com/file/d/file-staging-exercise/view',
          inspectionStatus: 'inspected',
          extractedSummary: 'Série TD exercices.',
          extractedQuestionsCount: 0,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-5-ignored',
          scanId,
          driveFileId: 'file-regular-cours',
          name: 'Cours 1 Introduction.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2024-2025/Botanique/Cours 1 Introduction.pdf',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Botanique',
          resourceCategory: 'cours',
          detectedSemester: 1,
          inspectionStatus: 'inspected',
          extractedSummary: 'Cours magistral sans QCM',
          extractedQuestionsCount: 0,
          hasCorrectionCue: false,
        },
      ])
      .run();

    // Link ddi-4 via curriculum_staging_resources (resource_kind = 'exercise')
    await conn.db
      .insert(curriculumStagingDrafts)
      .values({
        id: 'sdraft-test-y2',
        scanId,
        studyYear: 2,
        title: 'Year 2 Staging',
        status: 'in_review',
      })
      .run();
    await conn.db
      .insert(curriculumStagingModules)
      .values({
        id: 'smod-ca',
        draftId: 'sdraft-test-y2',
        normalizedKey: 'chimie-analytique',
        proposedCode: 'Y2-CHIMIE-ANALYTIQUE',
        officialName: 'Chimie analytique',
        titleFr: 'Chimie analytique',
        titleAr: 'الكيمياء التحليلية',
        studyYear: 2,
      })
      .run();
    await conn.db
      .insert(curriculumStagingResources)
      .values({
        id: 'sres-ex-1',
        draftId: 'sdraft-test-y2',
        stagingModuleId: 'smod-ca',
        resourceKind: 'exercise',
        titleFr: 'Exercices de concentration',
        driveFileId: 'file-staging-exercise',
        filename: 'Exercices de concentration.docx',
        pathText: '2eme annee/Promo 2024-2025/Chimie analytique/Exercices de concentration.docx',
      })
      .run();

    const baselineQuestionsCount = (await conn.db.select().from(questions).all()).length;
    const baselineModulesCount = (await conn.db.select().from(modules).all()).length;
    const baselineChaptersCount = (await conn.db.select().from(chapters).all()).length;

    // 1. Unauthenticated / Student / Moderator rejected
    const unauthRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources`
    );
    assert.equal(unauthRes.status, 401);

    const studentRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources`,
      { headers: { Cookie: `ph_session=${studentSess.rawToken}` } }
    );
    assert.equal(studentRes.status, 403);

    const modRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources`,
      { headers: { Cookie: `ph_session=${modSess.rawToken}` } }
    );
    assert.equal(modRes.status, 403);

    // 2. Admin GET returns 4 candidate files (576 total detections; excludes plain cours with 0 questions)
    const getRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources`,
      { headers: { Cookie: `ph_session=${adminSess.rawToken}` } }
    );
    assert.equal(getRes.status, 200);
    const body = (await getRes.json()) as {
      summary: {
        totalCandidateFiles: number;
        totalDetectedQuestions: number;
        filesWithCorrectionCue: number;
        scannedNeedsOcrCount: number;
        suspectedExternalPacesCount: number;
        likelyLectureFalsePositiveCount: number;
        stagingExerciseResourcesCount: number;
      };
      items: Array<{
        driveFileId: string;
        triageStatus: string;
        targetModuleCode: string | null;
        suspectedExternalPaces: boolean;
        likelyLectureFalsePositive: boolean;
        needsOcr: boolean;
      }>;
    };

    assert.equal(body.summary.totalCandidateFiles, 4);
    assert.equal(body.summary.totalDetectedQuestions, 576);
    assert.equal(body.summary.filesWithCorrectionCue, 1);
    assert.equal(body.summary.scannedNeedsOcrCount, 1);
    assert.equal(body.summary.suspectedExternalPacesCount, 1);
    assert.equal(body.summary.likelyLectureFalsePositiveCount, 1);
    assert.equal(body.summary.stagingExerciseResourcesCount, 1);
    assert.equal(
      body.items.find((i) => i.driveFileId === 'file-staging-exercise')?.targetModuleCode,
      'Y2-CHIMIE-ANALYTIQUE'
    );

    // 3. Admin PATCH persists decision + writes audit_log without wiping heuristics
    const patchRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources/file-exam-corrig/triage`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({
          triageStatus: 'approved_for_extraction',
          targetModuleCode: 'Y2-BOTANIQUE',
          notes: 'Source officielle Annaba vérifiée avec corrigé.',
        }),
      }
    );
    assert.equal(patchRes.status, 200);
    const patchData = (await patchRes.json()) as {
      summary: { approvedDetectedQuestionsCount: number; triageCounts: Record<string, number> };
      updatedItem: { triageStatus: string; targetModuleCode: string; notes: string };
    };
    assert.equal(patchData.updatedItem.triageStatus, 'approved_for_extraction');
    assert.equal(patchData.updatedItem.targetModuleCode, 'Y2-BOTANIQUE');
    assert.equal(patchData.summary.approvedDetectedQuestionsCount, 320);
    assert.equal(patchData.summary.triageCounts.approved_for_extraction, 1);

    // Verify row persisted in question_source_triage & audit_log
    const persisted = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, 'file-exam-corrig'))
      .get();
    assert.ok(persisted);
    assert.equal(persisted.triageStatus, 'approved_for_extraction');

    const auditEntry = await conn.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'question_source_triage.updated'))
      .get();
    assert.ok(auditEntry);
    assert.equal(auditEntry.targetId, `${scanId}:file-exam-corrig`);

    // 4. PATCH a PACES item -> excludes without removing heuristic indicator
    const pacesPatch = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources/file-paces-cours/triage`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({
          triageStatus: 'excluded_external_paces',
          notes: 'Tutorat France hors programme Annaba.',
        }),
      }
    );
    assert.equal(pacesPatch.status, 200);
    const pacesBody = (await pacesPatch.json()) as {
      updatedItem: { suspectedExternalPaces: boolean; triageStatus: string };
    };
    assert.equal(pacesBody.updatedItem.suspectedExternalPaces, true);
    assert.equal(pacesBody.updatedItem.triageStatus, 'excluded_external_paces');

    // 5. Invariant check: 0 questions, modules, or chapters created/modified
    assert.equal((await conn.db.select().from(questions).all()).length, baselineQuestionsCount);
    assert.equal((await conn.db.select().from(modules).all()).length, baselineModulesCount);
    assert.equal((await conn.db.select().from(chapters).all()).length, baselineChaptersCount);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('Phase 8.2 auto-triage cleanup + Drive extraction imports into in_review with deduplication, never overwrites manual decisions, and blocks unverified-key publishing', async () => {
  const driveFilesByUrl = new Map<string, { status: number; body: string; contentType?: string }>();
  const mockDriveFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    for (const [pattern, payload] of driveFilesByUrl.entries()) {
      if (url.includes(pattern)) {
        return new Response(payload.body, {
          status: payload.status,
          headers: { 'Content-Type': payload.contentType ?? 'text/plain; charset=utf-8' },
        });
      }
    }
    return new Response(JSON.stringify({ error: { message: 'Mock file not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService, questionService } = await createApiApp(conn, {
    skipStartupReconciliation: true,
    driveApiFetch: mockDriveFetch,
    retryDelayMs: 0,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await authService.claimInitialAdmin({
      username: 'phase82_admin',
      fullName: 'Phase 8.2 Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    const modUser = await authService.registerStudent({
      username: 'phase82_mod',
      fullName: 'Phase 8.2 Mod',
      password: 'ModPassword123!',
      studyYear: 2,
    });
    const moderator = await authService.assignUserRole(admin.id, modUser.id, 'moderator');
    const modSess = await authService.createSession(moderator.id);

    const student = await authService.registerStudent({
      username: 'phase82_student',
      fullName: 'Phase 8.2 Student',
      password: 'StudentPassword123!',
      studyYear: 2,
    });
    const studentSess = await authService.createSession(student.id);

    // Seed published Year 2 module + active chapters + untouched demo placeholders
    await conn.db
      .insert(modules)
      .values([
        {
          id: 'mod-y2-biochimie',
          code: 'Y2-BIOCHIMIE',
          officialCode: 'Y2-BIOCHIMIE',
          titleFr: 'Biochimie',
          titleAr: 'الكيمياء الحيوية',
          studyYear: 2,
          semester: 1,
          semesterStatus: 'annual',
          sortOrder: 1,
          isActive: true,
          isDemoSeed: false,
        },
        {
          id: 'mod-y2-bioch-meta',
          code: 'Y2-BIOCH-META',
          officialCode: 'Y2-BIOCH-META',
          titleFr: 'Biochimie Métabolique (Démo)',
          titleAr: 'الكيمياء الحيوية الأيضية',
          studyYear: 2,
          semester: 1,
          semesterStatus: 's1',
          sortOrder: 90,
          isActive: false,
          isDemoSeed: true,
        },
        {
          id: 'mod-y2-chim-ana',
          code: 'Y2-CHIM-ANA',
          officialCode: 'Y2-CHIM-ANA',
          titleFr: 'Chimie Analytique (Démo)',
          titleAr: 'الكيمياء التحليلية',
          studyYear: 2,
          semester: 2,
          semesterStatus: 's2',
          sortOrder: 91,
          isActive: false,
          isDemoSeed: true,
        },
      ])
      .onConflictDoNothing()
      .run();

    await conn.db
      .insert(chapters)
      .values([
        {
          id: 'ch-y2-glucides',
          moduleId: 'mod-y2-biochimie',
          slug: 'biochimie-glucides',
          titleFr: 'Structure et métabolisme des glucides',
          titleAr: 'بنية واستقلاب السكريات',
          chapterKind: 'lecture',
          sortOrder: 1,
          isActive: true,
        },
        {
          id: 'ch-y2-lipides',
          moduleId: 'mod-y2-biochimie',
          slug: 'biochimie-lipides',
          titleFr: 'Lipides et acides gras',
          titleAr: 'الدهون والأحماض الدهنية',
          chapterKind: 'lecture',
          sortOrder: 2,
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .run();

    const baselineModulesCount = (await conn.db.select().from(modules).all()).length;
    const baselineChaptersCount = (await conn.db.select().from(chapters).all()).length;

    const scanId = 'dscan-80f2cb58-827';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values([
        {
          id: 'ddi-manual-ok',
          scanId,
          driveFileId: 'drive-manual-exam',
          name: 'EMD Biochimie Glucides 2024.txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2024-2025/Biochimie/EMD Biochimie Glucides 2024.txt',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          detectedSemester: 1,
          webViewLink: 'https://drive.google.com/file/d/drive-manual-exam/view',
          inspectionStatus: 'inspected',
          extractedSummary: 'EMD Biochimie Glucides avec corrigé.',
          extractedQuestionsCount: 3,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-auto-approve',
          scanId,
          driveFileId: 'drive-auto-td-gdoc',
          name: 'TD Lipides Corrigé',
          mimeType: 'application/vnd.google-apps.document',
          itemKind: 'file',
          pathText: '2eme annee/Promo 2023-2024/Biochimie/TD Lipides Corrigé',
          promoLabel: 'Promo 2023/2024',
          moduleLabel: 'Biochimie',
          resourceCategory: 'td',
          detectedSemester: 2,
          webViewLink: 'https://drive.google.com/file/d/drive-auto-td-gdoc/view',
          inspectionStatus: 'inspected',
          extractedSummary: 'TD Lipides avec corrigé type.',
          extractedQuestionsCount: 1,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-manual-keep-paces',
          scanId,
          driveFileId: 'drive-manual-keep-paces',
          name: 'Exam Biochimie Corrigé (manual PACES override).pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/Exam.pdf',
          promoLabel: 'Promo 2022/2023',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'inspected',
          extractedSummary: 'Exam avec corrigé.',
          extractedQuestionsCount: 12,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-auto-paces',
          scanId,
          driveFileId: 'drive-auto-paces',
          name: 'Annales Tutorat PACES Lyon.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Extra/Annales Tutorat PACES Lyon.pdf',
          promoLabel: 'Promo 2022/2023',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'inspected',
          extractedSummary: 'Poly du tutorat PACES UE1 concours médecine France.',
          extractedQuestionsCount: 25,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-auto-ocr',
          scanId,
          driveFileId: 'drive-auto-ocr',
          name: 'Exam Scan.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/Exam Scan.pdf',
          promoLabel: 'Promo 2020/2021',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'scanned_pdf_review',
          extractedSummary: '',
          extractedQuestionsCount: 0,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-auto-zero',
          scanId,
          driveFileId: 'drive-auto-zero',
          name: 'Sujet vide.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/Sujet vide.pdf',
          promoLabel: 'Promo 2021/2022',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'inspected',
          extractedSummary: '',
          extractedQuestionsCount: 0,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-auto-cours-fp',
          scanId,
          driveFileId: 'drive-auto-cours-fp',
          name: 'Cours Enzymes.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/Cours Enzymes.pdf',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Biochimie',
          resourceCategory: 'cours',
          inspectionStatus: 'inspected',
          extractedSummary: '1. Cinétique enzymatique 2. Inhibiteurs',
          extractedQuestionsCount: 6,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-auto-no-key',
          scanId,
          driveFileId: 'drive-auto-no-key',
          name: 'EMD Biochimie sans corrigé.pdf',
          mimeType: 'application/pdf',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/EMD Biochimie sans corrigé.pdf',
          promoLabel: 'Promo 2022/2023',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'inspected',
          extractedSummary: 'Série de QCM sans corrigé.',
          extractedQuestionsCount: 15,
          hasCorrectionCue: false,
        },
      ])
      .run();

    // Pre-existing manual decisions: 1 approved, 1 excluded_external_paces (must NEVER be overwritten by auto-triage!)
    await conn.db
      .insert(questionSourceTriage)
      .values([
        {
          id: 'qt-pre-approved',
          scanId,
          driveFileId: 'drive-manual-exam',
          triageStatus: 'approved_for_extraction',
          targetModuleCode: 'Y2-BIOCHIMIE',
          notes: 'Décision admin manuelle',
          updatedBy: admin.id,
        },
        {
          id: 'qt-pre-excluded',
          scanId,
          driveFileId: 'drive-manual-keep-paces',
          triageStatus: 'excluded_external_paces',
          targetModuleCode: 'Y2-BIOCHIMIE',
          notes: 'Exclu manuellement malgré cue',
          updatedBy: admin.id,
        },
      ])
      .run();

    // 1. RBAC rejection checks on POST /auto-triage-and-extract
    for (const badCookie of [undefined, `ph_session=${studentSess.rawToken}`, `ph_session=${modSess.rawToken}`]) {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (badCookie) headers.Cookie = badCookie;
      const r = await fetch(
        `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
        { method: 'POST', headers, body: JSON.stringify({ autoTriageOnly: true }) }
      );
      assert.equal(r.status, badCookie ? 403 : 401);
    }

    // 2. Call without Google token -> 401 DRIVE_TOKEN_REQUIRED, yet auto-triage cleanup STILL persists!
    const noTokenRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ autoTriageOnly: false }),
      }
    );
    assert.equal(noTokenRes.status, 401);
    const noTokenBody = (await noTokenRes.json()) as {
      code: string;
      autoTriage: { autoCleanedCount: number; preservedExistingCount: number };
    };
    assert.equal(noTokenBody.code, 'DRIVE_TOKEN_REQUIRED');
    assert.equal(noTokenBody.autoTriage.autoCleanedCount, 6);
    assert.equal(noTokenBody.autoTriage.preservedExistingCount, 2);

    const savedManualKeep = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, 'drive-manual-keep-paces'))
      .get();
    assert.equal(savedManualKeep?.triageStatus, 'excluded_external_paces');
    assert.equal(savedManualKeep?.notes, 'Exclu manuellement malgré cue');

    const savedAutoOutcomes = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.scanId, scanId))
      .all();
    const byId = new Map(savedAutoOutcomes.map((r) => [r.driveFileId, r]));
    assert.equal(byId.get('drive-auto-paces')?.triageStatus, 'excluded_external_paces');
    assert.equal(byId.get('drive-auto-ocr')?.triageStatus, 'needs_ocr');
    assert.equal(byId.get('drive-auto-zero')?.triageStatus, 'excluded_lecture_false_positive');
    assert.equal(byId.get('drive-auto-cours-fp')?.triageStatus, 'excluded_lecture_false_positive');
    assert.equal(byId.get('drive-auto-td-gdoc')?.triageStatus, 'approved_for_extraction');
    assert.equal(byId.get('drive-auto-no-key')?.triageStatus, 'excluded_no_answer_key');

    // 3. Mock Drive downloads for the 2 approved files (TXT + Google Doc export)
    driveFilesByUrl.set('/files/drive-manual-exam?alt=media', {
      status: 200,
      body: [
        'Chapitre: Structure et métabolisme des glucides',
        '1. Concernant les oses réducteurs (QCS) :',
        'A. Le saccharose est un sucre réducteur',
        'B. Le glucose possède une fonction aldéhyde libre',
        'C. Le tréhalose réduit la liqueur de Fehling',
        'D. Aucun hexose n’est réducteur',
        '',
        '2. Parmi les propositions sur la glycolyse (QCM) :',
        'A. Elle a lieu dans le cytosol',
        'B. L’hexokinase consomme de l’ATP',
        'C. Elle produit du pyruvate',
        'D. Elle est exclusivement mitochondriale',
        '',
        '3. Question sans corrigé détecté sur les polyosides :',
        'A. L’amidon est exclusivement animal',
        'B. Le glycogène est ramifié en alpha 1-6',
        'C. La cellulose est digestible par l’amylase humaine',
        '',
        'Corrigé type:',
        '1: B',
        '2: A, B, C',
      ].join('\n'),
    });

    driveFilesByUrl.set('/files/drive-auto-td-gdoc/export?mimeType=text%2Fplain', {
      status: 200,
      body: [
        'TD Lipides et acides gras',
        '1. À propos des acides gras essentiels :',
        'A. L’acide linoléique est un oméga-6 (*)',
        'B. L’acide palmitique est essentiel',
        'C. L’acide stéarique possède 18 carbones et 2 doubles liaisons',
      ].join('\n'),
    });

    const extractRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Drive-OAuth-Token': 'ya29.mock-drive-token-0123456789abcdef',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ autoTriageOnly: false, forceReextract: false }),
      }
    );
    assert.equal(extractRes.status, 200);
    const extractBody = (await extractRes.json()) as {
      extraction: {
        jobId: string | null;
        approvedFilesTotal: number;
        approvedFilesProcessed: number;
        filesSkippedAlreadyExtracted: number;
        newQuestionsInReview: number;
        duplicatesSkipped: number;
        needsAnswerKeyCount: number;
      };
    };

    assert.ok(extractBody.extraction.jobId);
    assert.equal(extractBody.extraction.approvedFilesTotal, 2);
    assert.equal(extractBody.extraction.approvedFilesProcessed, 2);
    assert.equal(extractBody.extraction.filesSkippedAlreadyExtracted, 0);
    assert.equal(extractBody.extraction.newQuestionsInReview, 4);
    assert.equal(extractBody.extraction.duplicatesSkipped, 0);
    assert.equal(extractBody.extraction.needsAnswerKeyCount, 1);

    // 4. Verify all inserted questions are strictly 'in_review' with verifiedBy: null
    const biochQuestions = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.moduleId, 'mod-y2-biochimie'))
      .all();
    assert.equal(biochQuestions.length, 4);
    for (const q of biochQuestions) {
      assert.equal(q.status, 'in_review');
      assert.equal(q.verifiedBy, null);
      assert.equal(q.verifiedAt, null);
    }

    const glucidesQuestions = biochQuestions.filter((q) => q.chapterId === 'ch-y2-glucides');
    const lipidesQuestions = biochQuestions.filter((q) => q.chapterId === 'ch-y2-lipides');
    assert.equal(glucidesQuestions.length, 3);
    assert.equal(lipidesQuestions.length, 1);

    const unverifiedKeyQuestion = biochQuestions.find((q) =>
      q.explanation.includes('[answer_key_needs_verification]')
    );
    assert.ok(unverifiedKeyQuestion);

    // Cannot approve/publish unverified-key question before moderator picks a correct option
    await assert.rejects(
      () =>
        questionService.reviewQuestion(admin.id, unverifiedKeyQuestion.id, {
          decision: 'approve',
          note: 'Attempt publish without key',
        }),
      (err: Error) => err.message.length > 0
    );

    // 5. Re-run extraction -> idempotent skip already extracted
    const rerunRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Drive-OAuth-Token': 'ya29.mock-drive-token-0123456789abcdef',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ autoTriageOnly: false, forceReextract: false }),
      }
    );
    assert.equal(rerunRes.status, 200);
    const rerunBody = (await rerunRes.json()) as {
      extraction: { approvedFilesProcessed: number; filesSkippedAlreadyExtracted: number; newQuestionsInReview: number };
    };
    assert.equal(rerunBody.extraction.approvedFilesProcessed, 0);
    assert.equal(rerunBody.extraction.filesSkippedAlreadyExtracted, 2);
    assert.equal(rerunBody.extraction.newQuestionsInReview, 0);

    // 6. Force re-extract -> deduplicates via contentHash (0 new, 4 skipped duplicates)
    const forceRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Drive-OAuth-Token': 'ya29.mock-drive-token-0123456789abcdef',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ autoTriageOnly: false, forceReextract: true }),
      }
    );
    assert.equal(forceRes.status, 200);
    const forceBody = (await forceRes.json()) as {
      extraction: { approvedFilesProcessed: number; newQuestionsInReview: number; duplicatesSkipped: number };
    };
    assert.equal(forceBody.extraction.approvedFilesProcessed, 2);
    assert.equal(forceBody.extraction.newQuestionsInReview, 0);
    assert.equal(forceBody.extraction.duplicatesSkipped, 4);

    // 7. Audit log recorded + curriculum modules/chapters untouched
    const batchAudit = await conn.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'question_source_triage.batch_extracted'))
      .get();
    assert.ok(batchAudit);

    assert.equal((await conn.db.select().from(modules).all()).length, baselineModulesCount);
    assert.equal((await conn.db.select().from(chapters).all()).length, baselineChaptersCount);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('Phase 8.3 purges noisy Phase 8.2 in_review items, reclassifies non-QCM TD/lecture files, repairs mojibake, upgrades OS TEAM answer keys in place, and preserves published items', async () => {
  const driveFilesByUrl = new Map<string, { status: number; body: string; contentType?: string }>();
  const mockDriveFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    for (const [pattern, payload] of driveFilesByUrl.entries()) {
      if (url.includes(pattern)) {
        return new Response(payload.body, {
          status: payload.status,
          headers: { 'Content-Type': payload.contentType ?? 'text/plain; charset=utf-8' },
        });
      }
    }
    return new Response(JSON.stringify({ error: { message: 'Mock file not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn, {
    skipStartupReconciliation: true,
    driveApiFetch: mockDriveFetch,
    retryDelayMs: 0,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await authService.claimInitialAdmin({
      username: 'phase83_admin',
      fullName: 'Phase 8.3 Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    await conn.db
      .insert(modules)
      .values([
        {
          id: 'mod-y2-biochimie',
          code: 'Y2-BIOCHIMIE',
          officialCode: 'Y2-BIOCHIMIE',
          titleFr: 'Biochimie',
          titleAr: 'الكيمياء الحيوية',
          studyYear: 2,
          semester: 1,
          semesterStatus: 'annual',
          sortOrder: 1,
          isActive: true,
          isDemoSeed: false,
        },
        {
          id: 'mod-y2-ca',
          code: 'Y2-CHIMIE-ANALYTIQUE',
          officialCode: 'Y2-CHIMIE-ANALYTIQUE',
          titleFr: 'Chimie analytique',
          titleAr: 'الكيمياء التحليلية',
          studyYear: 2,
          semester: 1,
          semesterStatus: 'annual',
          sortOrder: 2,
          isActive: true,
          isDemoSeed: false,
        },
      ])
      .onConflictDoNothing()
      .run();

    await conn.db
      .insert(chapters)
      .values([
        {
          id: 'ch-y2-enzymo',
          moduleId: 'mod-y2-biochimie',
          slug: 'enzymologie',
          titleFr: 'Enzymologie',
          titleAr: 'الإنزيمات',
          chapterKind: 'lecture',
          sortOrder: 1,
          isActive: true,
        },
        {
          id: 'ch-y2-bioenerg',
          moduleId: 'mod-y2-biochimie',
          slug: 'bioenergetique',
          titleFr: 'Bioénergétique',
          titleAr: 'الطاقة الحيوية',
          chapterKind: 'lecture',
          sortOrder: 2,
          isActive: true,
        },
        {
          id: 'ch-y2-complex',
          moduleId: 'mod-y2-ca',
          slug: 'reactions-complexation',
          titleFr: 'Réactions de complexation',
          titleAr: 'تفاعلات المعقدات',
          chapterKind: 'lecture',
          sortOrder: 1,
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .run();

    // Pre-existing published question (must NEVER be touched!)
    const publishedHash = computeQuestionContentHash({
      moduleId: 'mod-y2-biochimie',
      questionType: 'QCS',
      language: 'fr',
      stem: 'Question publiée vérifiée avant la phase 8.3 ?',
      options: [
        { label: 'A', optionText: 'Réponse exacte' },
        { label: 'B', optionText: 'Fausse' },
        { label: 'C', optionText: 'Fausse 2' },
      ],
    });
    await conn.db
      .insert(questions)
      .values({
        id: 'q-published-protected',
        moduleId: 'mod-y2-biochimie',
        chapterId: 'ch-y2-enzymo',
        questionType: 'QCS',
        scoringMode: 'strict',
        language: 'fr',
        stem: 'Question publiée vérifiée avant la phase 8.3 ?',
        explanation: 'Explication officielle publiée',
        difficulty: 2,
        contentHash: publishedHash,
        status: 'published',
        version: 1,
        verifiedBy: admin.id,
        verifiedAt: new Date().toISOString(),
        createdBy: admin.id,
      })
      .run();
    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qopt-pub-a', questionId: 'q-published-protected', label: 'A', optionText: 'Réponse exacte', isCorrect: true, sortOrder: 0 },
        { id: 'qopt-pub-b', questionId: 'q-published-protected', label: 'B', optionText: 'Fausse', isCorrect: false, sortOrder: 1 },
        { id: 'qopt-pub-c', questionId: 'q-published-protected', label: 'C', optionText: 'Fausse 2', isCorrect: false, sortOrder: 2 },
      ])
      .run();

    const scanId = 'dscan-80f2cb58-827';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values([
        {
          id: 'ddi-83-cours',
          scanId,
          driveFileId: 'drive-cours-complex',
          name: 'Cours Réactions de complexation.txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: '2eme annee/Chimie analytique/Cours Réactions de complexation.txt',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Chimie analytique',
          resourceCategory: 'cours',
          inspectionStatus: 'inspected',
          extractedSummary: 'Cours magistral complexation.',
          extractedQuestionsCount: 8,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-83-td',
          scanId,
          driveFileId: 'drive-td-aa-mojibake',
          name: '1-TD NÂ°1 Les acides aminÃ©s.txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/1-TD NÂ°1 Les acides aminÃ©s.txt',
          promoLabel: 'Promo 2024/2025',
          moduleLabel: 'Biochimie',
          resourceCategory: 'td',
          inspectionStatus: 'inspected',
          extractedSummary: 'Exercices de TD NÂ°1 sur les acides aminÃ©s.',
          extractedQuestionsCount: 4,
          hasCorrectionCue: true,
        },
        {
          id: 'ddi-83-osteam',
          scanId,
          driveFileId: 'drive-osteam-bioch',
          name: 'QCM et QCS corrigés en Biochimie (1).txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: '2eme annee/Biochimie/QCM et QCS corrigés en Biochimie (1).txt',
          promoLabel: 'Promo 2023/2024',
          moduleLabel: 'Biochimie',
          resourceCategory: 'exam',
          inspectionStatus: 'inspected',
          extractedSummary: 'Compilation QCM et QCS corrigés OS TEAM.',
          extractedQuestionsCount: 25,
          hasCorrectionCue: true,
        },
      ])
      .run();

    await conn.db
      .insert(questionSourceTriage)
      .values([
        {
          id: 'qt-83-cours',
          scanId,
          driveFileId: 'drive-cours-complex',
          triageStatus: 'approved_for_extraction',
          targetModuleCode: 'Y2-CHIMIE-ANALYTIQUE',
          lastExtractedAt: '2026-12-09T00:00:00.000Z',
          extractedQuestionsInserted: 1,
          updatedBy: admin.id,
        },
        {
          id: 'qt-83-td',
          scanId,
          driveFileId: 'drive-td-aa-mojibake',
          triageStatus: 'approved_for_extraction',
          targetModuleCode: 'Y2-BIOCHIMIE',
          lastExtractedAt: '2026-12-09T00:00:00.000Z',
          extractedQuestionsInserted: 1,
          updatedBy: admin.id,
        },
        {
          id: 'qt-83-osteam',
          scanId,
          driveFileId: 'drive-osteam-bioch',
          triageStatus: 'approved_for_extraction',
          targetModuleCode: 'Y2-BIOCHIMIE',
          lastExtractedAt: '2026-12-09T00:00:00.000Z',
          extractedQuestionsInserted: 1,
          extractedNeedsKeyCount: 1,
          updatedBy: admin.id,
        },
      ])
      .run();

    // Seed Phase 8.2 source, documents, ingestion_job, and noisy in_review items
    const sourceId = `src-drive-${scanId}`;
    await conn.db
      .insert(sources)
      .values({
        id: sourceId,
        name: `Google Drive Discovery (${scanId})`,
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    await conn.db
      .insert(ingestionJobs)
      .values({
        id: 'ing-phase82-old',
        sourceId,
        stage: 'extract',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(documents)
      .values([
        {
          id: 'doc-cours-82',
          sourceId,
          moduleId: 'mod-y2-ca',
          title: 'Cours Réactions de complexation.txt',
          language: 'fr',
          sha256Hash: 'hash-cours-82',
          storageKey: `drive://${scanId}/drive-cours-complex`,
          status: 'reviewed',
          uploadedBy: admin.id,
        },
        {
          id: 'doc-td-82',
          sourceId,
          moduleId: 'mod-y2-biochimie',
          title: '1-TD NÂ°1 Les acides aminÃ©s.txt',
          language: 'fr',
          sha256Hash: 'hash-td-82',
          storageKey: `drive://${scanId}/drive-td-aa-mojibake`,
          status: 'reviewed',
          uploadedBy: admin.id,
        },
        {
          id: 'doc-osteam-82',
          sourceId,
          moduleId: 'mod-y2-biochimie',
          title: 'QCM et QCS corrigés en Biochimie (1).txt',
          language: 'fr',
          sha256Hash: 'hash-osteam-82',
          storageKey: `drive://${scanId}/drive-osteam-bioch`,
          status: 'reviewed',
          uploadedBy: admin.id,
        },
      ])
      .run();

    const noisyTdHash = computeQuestionContentHash({
      moduleId: 'mod-y2-biochimie',
      questionType: 'QCM',
      language: 'fr',
      stem: 'Calculer le pHi des acides aminÃ©s :',
      options: [
        { label: 'A', optionText: 'Glycine pK1 = 2,34' },
        { label: 'B', optionText: 'Alanine pK2 = 9,69' },
      ],
    });
    const noisyLectureHash = computeQuestionContentHash({
      moduleId: 'mod-y2-ca',
      questionType: 'QCM',
      language: 'fr',
      stem: 'Cours de chimie analytique très long '.repeat(25),
      options: [
        { label: 'A', optionText: 'Sous-titre 1' },
        { label: 'B', optionText: 'Sous-titre 2' },
      ],
    });
    const upgradeableOsteamStem = 'Concernant la cinétique michaelienne en enzymologie :';
    const upgradeableOsteamOpts = [
      { label: 'A' as const, optionText: 'Km varie en inhibition compétitive' },
      { label: 'B' as const, optionText: 'Vmax varie en inhibition compétitive' },
      { label: 'C' as const, optionText: 'La courbe suit une droite linéaire' },
      { label: 'D' as const, optionText: 'La vitesse dépend de la concentration en substrat' },
    ];
    const upgradeableOsteamHash = computeQuestionContentHash({
      moduleId: 'mod-y2-biochimie',
      questionType: 'QCM',
      language: 'fr',
      stem: upgradeableOsteamStem,
      options: upgradeableOsteamOpts,
    });

    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q-noise-td-2opts',
          moduleId: 'mod-y2-biochimie',
          chapterId: 'ch-y2-enzymo',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: 'Calculer le pHi des acides aminÃ©s :',
          explanation: '[answer_key_needs_verification] Corrigé non détecté.',
          difficulty: 3,
          sourceDocumentId: 'doc-td-82',
          sourceQuestionRef: '1-TD NÂ°1 Les acides aminÃ©s#Q1',
          contentHash: noisyTdHash,
          status: 'in_review',
          version: 1,
          verifiedBy: null,
          createdBy: admin.id,
        },
        {
          id: 'q-noise-cours-long',
          moduleId: 'mod-y2-ca',
          chapterId: 'ch-y2-complex',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: 'Cours de chimie analytique très long '.repeat(25),
          explanation: '[answer_key_needs_verification] Corrigé non détecté.',
          difficulty: 3,
          sourceDocumentId: 'doc-cours-82',
          sourceQuestionRef: 'Cours Réactions de complexation#Q1',
          contentHash: noisyLectureHash,
          status: 'in_review',
          version: 1,
          verifiedBy: null,
          createdBy: admin.id,
        },
        {
          id: 'q-osteam-needs-upgrade',
          moduleId: 'mod-y2-biochimie',
          chapterId: 'ch-y2-enzymo',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: upgradeableOsteamStem,
          explanation: '[answer_key_needs_verification] Corrigé non détecté.',
          difficulty: 3,
          sourceDocumentId: 'doc-osteam-82',
          sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#Q1',
          contentHash: upgradeableOsteamHash,
          status: 'in_review',
          version: 1,
          verifiedBy: null,
          createdBy: admin.id,
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qopt-n1a', questionId: 'q-noise-td-2opts', label: 'A', optionText: 'Glycine pK1 = 2,34', isCorrect: false, sortOrder: 0 },
        { id: 'qopt-n1b', questionId: 'q-noise-td-2opts', label: 'B', optionText: 'Alanine pK2 = 9,69', isCorrect: false, sortOrder: 1 },
        { id: 'qopt-n2a', questionId: 'q-noise-cours-long', label: 'A', optionText: 'Sous-titre 1', isCorrect: false, sortOrder: 0 },
        { id: 'qopt-n2b', questionId: 'q-noise-cours-long', label: 'B', optionText: 'Sous-titre 2', isCorrect: false, sortOrder: 1 },
        { id: 'qopt-os1a', questionId: 'q-osteam-needs-upgrade', label: 'A', optionText: upgradeableOsteamOpts[0].optionText, isCorrect: false, sortOrder: 0 },
        { id: 'qopt-os1b', questionId: 'q-osteam-needs-upgrade', label: 'B', optionText: upgradeableOsteamOpts[1].optionText, isCorrect: false, sortOrder: 1 },
        { id: 'qopt-os1c', questionId: 'q-osteam-needs-upgrade', label: 'C', optionText: upgradeableOsteamOpts[2].optionText, isCorrect: false, sortOrder: 2 },
        { id: 'qopt-os1d', questionId: 'q-osteam-needs-upgrade', label: 'D', optionText: upgradeableOsteamOpts[3].optionText, isCorrect: false, sortOrder: 3 },
      ])
      .run();

    await conn.db
      .insert(ingestionItems)
      .values([
        {
          id: 'ingi-noise-1',
          jobId: 'ing-phase82-old',
          documentId: 'doc-td-82',
          rawPayloadJson: JSON.stringify({ questionId: 'q-noise-td-2opts' }),
          reviewStatus: 'pending',
        },
        {
          id: 'ingi-noise-2',
          jobId: 'ing-phase82-old',
          documentId: 'doc-cours-82',
          rawPayloadJson: JSON.stringify({ questionId: 'q-noise-cours-long' }),
          reviewStatus: 'pending',
        },
        {
          id: 'ingi-osteam-1',
          jobId: 'ing-phase82-old',
          documentId: 'doc-osteam-82',
          rawPayloadJson: JSON.stringify({ questionId: 'q-osteam-needs-upgrade', answerKeyNeedsVerification: true }),
          reviewStatus: 'pending',
        },
      ])
      .run();

    // Verify GET question-sources cleans UTF-8 mojibake on metadata
    const listRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/question-sources`,
      { headers: { Cookie: `ph_session=${adminSess.rawToken}` } }
    );
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as { items: Array<{ driveFileId: string; name: string }> };
    assert.equal(
      listBody.items.find((i) => i.driveFileId === 'drive-td-aa-mojibake')?.name,
      '1-TD N°1 Les acides aminés.txt'
    );

    // Mock Drive file contents for Phase 8.3 purge & re-extract
    driveFilesByUrl.set('/files/drive-cours-complex?alt=media', {
      status: 200,
      body: [
        'Cours Réactions de complexation',
        '1. Définition générale des ligands :',
        'a. Ligand monodentate',
        'b. Chélation',
      ].join('\n'),
    });
    driveFilesByUrl.set('/files/drive-td-aa-mojibake?alt=media', {
      status: 200,
      body: [
        '1-TD N°1 Les acides aminés',
        'Exercice n° 1 :',
        '1. Étude acido-basique :',
        'A. Calculer le pHi de la lysine',
        'B. Tracer la courbe de titration',
        'C. Déduire la charge à pH physiologique',
      ].join('\n'),
    });
    driveFilesByUrl.set('/files/drive-osteam-bioch?alt=media', {
      status: 200,
      body: [
        'Enzymologie',
        `1. ${upgradeableOsteamStem}`,
        `A. ${upgradeableOsteamOpts[0].optionText}`,
        `B. ${upgradeableOsteamOpts[1].optionText}`,
        `C. ${upgradeableOsteamOpts[2].optionText}`,
        `D. ${upgradeableOsteamOpts[3].optionText}`,
        '',
        'Bioénergétique',
        '1. À propos de la chaîne respiratoire mitochondriale :',
        'A. Le complexe I oxyde le NADH',
        'B. Le complexe IV consomme du CO2',
        'C. L’ATP synthase utilise le gradient de protons',
        'D. L’oxygène est l’accepteur final d’électrons',
        '',
        'Correction',
        'Enzymologie',
        '1- A, D',
        'Bioénergétique',
        '1: [A, C, D]',
      ].join('\n'),
    });

    const purgeRes = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Drive-OAuth-Token': 'ya29.mock-drive-token-0123456789abcdef',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ purgeAndReextract: true }),
      }
    );
    assert.equal(purgeRes.status, 200);
    const purgeBody = (await purgeRes.json()) as {
      extraction: {
        purgeAndReextract: boolean;
        purgedNoisyQuestionsCount: number;
        purgedOrphanedIngestionItemsCount: number;
        reclassifiedNonQcmFilesCount: number;
        cleanQuestionsUpdatedInPlace: number;
        newQuestionsInReview: number;
        totalCleanInReviewQuestions: number;
        matchedAnswerKeyCount: number;
        needsAnswerKeyCount: number;
      };
      items: Array<{ driveFileId: string; triageStatus: string; notes: string }>;
    };

    assert.equal(purgeBody.extraction.purgeAndReextract, true);
    assert.equal(purgeBody.extraction.purgedNoisyQuestionsCount, 2);
    assert.equal(purgeBody.extraction.purgedOrphanedIngestionItemsCount, 2);
    assert.equal(purgeBody.extraction.reclassifiedNonQcmFilesCount, 2);
    assert.equal(purgeBody.extraction.cleanQuestionsUpdatedInPlace, 1);
    assert.equal(purgeBody.extraction.newQuestionsInReview, 1);
    assert.equal(purgeBody.extraction.totalCleanInReviewQuestions, 2);
    assert.equal(purgeBody.extraction.matchedAnswerKeyCount, 2);
    assert.equal(purgeBody.extraction.needsAnswerKeyCount, 0);

    // Non-QCM files were reclassified cleanly
    const coursItem = purgeBody.items.find((i) => i.driveFileId === 'drive-cours-complex');
    const tdItem = purgeBody.items.find((i) => i.driveFileId === 'drive-td-aa-mojibake');
    assert.equal(coursItem?.triageStatus, 'excluded_lecture_false_positive');
    assert.equal(coursItem?.notes, 'auto_reclassified_non_qcm_td_or_lecture');
    assert.equal(tdItem?.triageStatus, 'excluded_lecture_false_positive');
    assert.equal(tdItem?.notes, 'auto_reclassified_non_qcm_td_or_lecture');

    // Noisy questions deleted, upgraded + new OS TEAM questions stay strictly in_review, published untouched
    const allQuestions = await conn.db.select().from(questions).all();
    assert.equal(allQuestions.some((q) => q.id === 'q-noise-td-2opts'), false);
    assert.equal(allQuestions.some((q) => q.id === 'q-noise-cours-long'), false);

    const publishedQ = allQuestions.find((q) => q.id === 'q-published-protected');
    assert.equal(publishedQ?.status, 'published');
    assert.equal(publishedQ?.verifiedBy, admin.id);

    const inReviewDriveQuestions = allQuestions.filter((q) => q.status === 'in_review');
    assert.equal(inReviewDriveQuestions.length, 2);
    for (const q of inReviewDriveQuestions) {
      assert.equal(q.verifiedBy, null);
      assert.equal(q.verifiedAt, null);
      assert.ok(!q.explanation.includes('[answer_key_needs_verification]'));
    }

    // Verify upgraded OS TEAM question options now reflect A, D correct
    const upgradedOpts = await conn.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, 'q-osteam-needs-upgrade'))
      .all();
    const upgradedCorrect = upgradedOpts
      .filter((o) => o.isCorrect)
      .map((o) => o.label)
      .sort();
    assert.deepEqual(upgradedCorrect, ['A', 'D']);

    // Verify TD doc title had mojibake repaired & orphaned ingestion_items removed
    const tdDoc = await conn.db.select().from(documents).where(eq(documents.id, 'doc-td-82')).get();
    assert.equal(tdDoc?.title, '1-TD N°1 Les acides aminés.txt');
    const remainingIng = await conn.db.select().from(ingestionItems).all();
    assert.equal(remainingIng.some((r) => r.id === 'ingi-noise-1' || r.id === 'ingi-noise-2'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('Phase 8.4 purgeAndReextract replaces old swallowed R : and merged C-/D- questions with clean split options + matched keys strictly in_review', async () => {
  const driveFilesByUrl = new Map<string, { status: number; body: string; contentType?: string }>();
  const mockDriveFetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === 'string' ? input : input.toString();
    for (const [pattern, payload] of driveFilesByUrl.entries()) {
      if (url.includes(pattern)) {
        return new Response(payload.body, {
          status: payload.status,
          headers: { 'Content-Type': payload.contentType ?? 'text/plain; charset=utf-8' },
        });
      }
    }
    return new Response(JSON.stringify({ error: { message: 'Mock file not found' } }), {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const { app, authService } = await createApiApp(conn, {
    skipStartupReconciliation: true,
    driveApiFetch: mockDriveFetch,
    retryDelayMs: 0,
  });
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admin = await authService.claimInitialAdmin({
      username: 'phase84_admin',
      fullName: 'Phase 8.4 Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    await conn.db
      .insert(modules)
      .values({
        id: 'mod-y2-biochimie',
        code: 'Y2-BIOCHIMIE',
        officialCode: 'Y2-BIOCHIMIE',
        titleFr: 'Biochimie',
        titleAr: 'الكيمياء الحيوية',
        studyYear: 2,
        semester: 1,
        semesterStatus: 'annual',
        sortOrder: 1,
        isActive: true,
        isDemoSeed: false,
      })
      .onConflictDoNothing()
      .run();

    await conn.db
      .insert(chapters)
      .values([
        {
          id: 'ch-y2-ag',
          moduleId: 'mod-y2-biochimie',
          slug: 'acides-gras',
          titleFr: 'Les acides gras',
          titleAr: 'الأحماض الدهنية',
          chapterKind: 'lecture',
          sortOrder: 1,
          isActive: true,
        },
        {
          id: 'ch-y2-lip-complexes',
          moduleId: 'mod-y2-biochimie',
          slug: 'lipides-complexes',
          titleFr: 'Les lipides complexes',
          titleAr: 'الدهون المركبة',
          chapterKind: 'lecture',
          sortOrder: 2,
          isActive: true,
        },
      ])
      .onConflictDoNothing()
      .run();

    // Protected published question must never be mutated
    const publishedHash = computeQuestionContentHash({
      moduleId: 'mod-y2-biochimie',
      questionType: 'QCS',
      language: 'fr',
      stem: 'Question publiée protégée avant Phase 8.4 ?',
      options: [
        { label: 'A', optionText: 'Vrai' },
        { label: 'B', optionText: 'Faux 1' },
        { label: 'C', optionText: 'Faux 2' },
      ],
    });
    await conn.db
      .insert(questions)
      .values({
        id: 'q-pub-84-safe',
        moduleId: 'mod-y2-biochimie',
        chapterId: 'ch-y2-ag',
        questionType: 'QCS',
        scoringMode: 'strict',
        language: 'fr',
        stem: 'Question publiée protégée avant Phase 8.4 ?',
        explanation: 'Publiée',
        difficulty: 2,
        contentHash: publishedHash,
        status: 'published',
        version: 1,
        verifiedBy: admin.id,
        verifiedAt: new Date().toISOString(),
        createdBy: admin.id,
      })
      .run();
    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qopt-p84-a', questionId: 'q-pub-84-safe', label: 'A', optionText: 'Vrai', isCorrect: true, sortOrder: 0 },
        { id: 'qopt-p84-b', questionId: 'q-pub-84-safe', label: 'B', optionText: 'Faux 1', isCorrect: false, sortOrder: 1 },
        { id: 'qopt-p84-c', questionId: 'q-pub-84-safe', label: 'C', optionText: 'Faux 2', isCorrect: false, sortOrder: 2 },
      ])
      .run();

    const scanId = 'dscan-80f2cb58-827';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: 'ddi-84-osteam',
        scanId,
        driveFileId: 'drive-osteam-84',
        name: 'QCM et QCS corrigés en Biochimie (1).txt',
        mimeType: 'text/plain',
        itemKind: 'file',
        pathText: '2eme annee/Biochimie/QCM et QCS corrigés en Biochimie (1).txt',
        promoLabel: 'Promo 2023/2024',
        moduleLabel: 'Biochimie',
        resourceCategory: 'exam',
        inspectionStatus: 'inspected',
        extractedSummary: 'OS TEAM Lipides R :',
        extractedQuestionsCount: 12,
        hasCorrectionCue: true,
      })
      .run();

    await conn.db
      .insert(questionSourceTriage)
      .values({
        id: 'qt-84-osteam',
        scanId,
        driveFileId: 'drive-osteam-84',
        triageStatus: 'approved_for_extraction',
        targetModuleCode: 'Y2-BIOCHIMIE',
        lastExtractedAt: '2026-12-10T00:00:00.000Z',
        extractedQuestionsInserted: 1,
        extractedNeedsKeyCount: 1,
        updatedBy: admin.id,
      })
      .run();

    const sourceId = `src-drive-${scanId}`;
    await conn.db
      .insert(sources)
      .values({
        id: sourceId,
        name: `Google Drive Discovery (${scanId})`,
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    await conn.db
      .insert(documents)
      .values({
        id: 'doc-osteam-84',
        sourceId,
        moduleId: 'mod-y2-biochimie',
        title: 'QCM et QCS corrigés en Biochimie (1).txt',
        language: 'fr',
        sha256Hash: 'hash-osteam-84',
        storageKey: `drive://${scanId}/drive-osteam-84`,
        status: 'reviewed',
        uploadedBy: admin.id,
      })
      .run();

    // Seed old Phase 8.3 in_review row with merged C- and swallowed R : in Option E
    const oldDirtyOpts = [
      { label: 'A' as const, optionText: "Ils contiennent du D-glucose. C-Ce sont des molécules amphipathiques." },
      { label: 'B' as const, optionText: "Ils sont solubles dans l'eau. D-Elles traversent la bicouche." },
      { label: 'C' as const, optionText: 'Option C provisoire' },
      { label: 'E' as const, optionText: "L'acide linoléique R : 01 b 02 A C" },
    ];
    const oldDirtyHash = computeQuestionContentHash({
      moduleId: 'mod-y2-biochimie',
      questionType: 'QCM',
      language: 'fr',
      stem: "À propos des acides gras essentiels en biochimie :",
      options: oldDirtyOpts,
    });
    await conn.db
      .insert(questions)
      .values({
        id: 'q-old-83-dirty-r',
        moduleId: 'mod-y2-biochimie',
        chapterId: 'ch-y2-ag',
        questionType: 'QCM',
        scoringMode: 'partial',
        language: 'fr',
        stem: "À propos des acides gras essentiels en biochimie :",
        explanation: '[answer_key_needs_verification] Corrigé non détecté.',
        difficulty: 3,
        sourceDocumentId: 'doc-osteam-84',
        sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#Q1',
        contentHash: oldDirtyHash,
        status: 'in_review',
        version: 1,
        verifiedBy: null,
        createdBy: admin.id,
      })
      .run();
    await conn.db
      .insert(questionOptions)
      .values(
        oldDirtyOpts.map((o, idx) => ({
          id: `qopt-old83-${idx}`,
          questionId: 'q-old-83-dirty-r',
          label: o.label,
          optionText: o.optionText,
          isCorrect: false,
          sortOrder: idx,
        }))
      )
      .run();

    // Mock clean Drive text using Phase 8.4 patterns (mid-line C-/D- + R : two-column block + • Les lipides complexes :)
    driveFilesByUrl.set('/files/drive-osteam-84?alt=media', {
      status: 200,
      body: [
        '• Les acides gras :',
        '1. À propos des acides gras essentiels en biochimie :',
        "A- Ils contiennent du D-glucose. C-Ce sont des molécules amphipathiques.",
        "B- Ils sont solubles dans l'eau. D-Elles traversent la bicouche.",
        "E. L'acide linoléique",
        '',
        '2. Concernant les acides gras polyinsaturés :',
        "A- L'acide oléique a 18 carbones. C-Ils possèdent des doubles liaisons cis.",
        "B- Ils sont tous saturés. D-Ils dérivent de l'acétyl-CoA.",
        "E. L'acide linoléique R : 01 b 02 A C b • Les lipides complexes :",
        '',
        '1. Concernant les phospholipides membranaires :',
        'A- Ils possèdent un pôle hydrophile',
        'B- Ils possèdent des chaînes hydrophobes',
        'C-Ce sont des constituants majeurs des membranes',
        'D- Ils sont dépourvus de glycérol',
        'R : 01 A B C',
      ].join('\n'),
    });

    const res = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/auto-triage-and-extract`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'X-Drive-OAuth-Token': 'ya29.mock-drive-token-0123456789abcdef',
          Cookie: `ph_session=${adminSess.rawToken}`,
        },
        body: JSON.stringify({ purgeAndReextract: true }),
      }
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      extraction: {
        purgedNoisyQuestionsCount: number;
        newQuestionsInReview: number;
        totalCleanInReviewQuestions: number;
        matchedAnswerKeyCount: number;
        needsAnswerKeyCount: number;
      };
    };

    assert.equal(body.extraction.purgedNoisyQuestionsCount, 1);
    assert.equal(body.extraction.newQuestionsInReview, 3);
    assert.equal(body.extraction.totalCleanInReviewQuestions, 3);
    assert.equal(body.extraction.matchedAnswerKeyCount, 3);
    assert.equal(body.extraction.needsAnswerKeyCount, 0);

    const allQuestions = await conn.db.select().from(questions).all();
    assert.equal(allQuestions.some((q) => q.id === 'q-old-83-dirty-r'), false);

    // Published question untouched
    const pubQ = allQuestions.find((q) => q.id === 'q-pub-84-safe');
    assert.equal(pubQ?.status, 'published');
    assert.equal(pubQ?.verifiedBy, admin.id);

    // All 3 newly extracted questions stay strictly in_review with verifiedBy = null and clean split options + keys
    const inReview = allQuestions.filter((q) => q.status === 'in_review');
    assert.equal(inReview.length, 3);
    for (const q of inReview) {
      assert.equal(q.verifiedBy, null);
      assert.equal(q.verifiedAt, null);
      assert.ok(!q.explanation.includes('[answer_key_needs_verification]'));
    }

    const q1 = inReview.find((q) => q.stem.includes('essentiels'));
    assert.ok(q1);
    assert.equal(q1.chapterId, 'ch-y2-ag');
    const q1Opts = await conn.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, q1.id))
      .all();
    assert.equal(q1Opts.length, 5);
    assert.equal(q1Opts.find((o) => o.label === 'A')?.optionText, 'Ils contiennent du D-glucose.');
    assert.equal(q1Opts.find((o) => o.label === 'C')?.optionText, 'Ce sont des molécules amphipathiques.');
    assert.equal(q1Opts.find((o) => o.label === 'E')?.optionText, "L'acide linoléique");
    assert.deepEqual(
      q1Opts.filter((o) => o.isCorrect).map((o) => o.label),
      ['B']
    );

    const q3 = inReview.find((q) => q.stem.includes('phospholipides'));
    assert.ok(q3);
    assert.equal(q3.chapterId, 'ch-y2-lip-complexes');
    const q3Opts = await conn.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, q3.id))
      .all();
    assert.deepEqual(
      q3Opts.filter((o) => o.isCorrect).map((o) => o.label).sort(),
      ['A', 'B', 'C']
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

test('Phase 8.5 idempotently purges open-ended Genetic TD false positives, filters verified keys, and bulk-publishes ONLY verified in_review questions', async () => {
  const { conn, authService, baseUrl, server } = await createTriageTestContext();
  try {
    const admin = await authService.claimInitialAdmin({
      username: 'phase85_admin',
      fullName: 'Phase 8.5 Admin',
      password: 'AdminPassword123!',
    });
    const adminSess = await authService.createSession(admin.id);

    const modUser = await authService.registerStudent({
      username: 'phase85_mod',
      fullName: 'Phase 8.5 Mod',
      password: 'ModPassword123!',
      studyYear: 2,
    });
    const moderator = await authService.assignUserRole(admin.id, modUser.id, 'moderator');
    const modSess = await authService.createSession(moderator.id);

    const student = await authService.registerStudent({
      username: 'phase85_student',
      fullName: 'Phase 8.5 Student',
      password: 'StudentPassword123!',
      studyYear: 2,
    });
    const studentSess = await authService.createSession(student.id);

    await conn.db
      .insert(modules)
      .values({
        id: 'mod-y2-gen-85',
        code: 'Y2-GENETIQUE',
        officialCode: 'Y2-GENETIQUE',
        titleFr: 'Génétique',
        titleAr: 'علم الوراثة',
        studyYear: 2,
        semesterStatus: 'annual',
        sortOrder: 1,
        isActive: true,
        isDemoSeed: false,
      })
      .run();

    const scanId = 'dscan-80f2cb58-827';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: 'ddi-gen-sol-td',
        scanId,
        driveFileId: 'file-sol-td-gen',
        name: 'Solution td génétique moléculaire.pdf',
        mimeType: 'application/pdf',
        itemKind: 'file',
        pathText: '2eme annee/Génétique/Solution td génétique moléculaire.pdf',
        promoLabel: 'Promo 2024/2025',
        moduleLabel: 'Génétique',
        resourceCategory: 'correction',
        detectedSemester: 1,
        inspectionStatus: 'inspected',
        extractedQuestionsCount: 4,
        hasCorrectionCue: true,
      })
      .run();

    await conn.db
      .insert(questionSourceTriage)
      .values({
        id: 'qtriage-sol-td-gen',
        scanId,
        driveFileId: 'file-sol-td-gen',
        triageStatus: 'approved_for_extraction',
        targetModuleCode: 'Y2-GENETIQUE',
        updatedBy: admin.id,
      })
      .run();

    await conn.db
      .insert(sources)
      .values({
        id: 'src-gen-td-85',
        name: 'Solution td génétique moléculaire.pdf',
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    await conn.db
      .insert(documents)
      .values({
        id: 'doc-gen-td-85',
        sourceId: 'src-gen-td-85',
        moduleId: 'mod-y2-gen-85',
        title: 'Solution td génétique moléculaire.pdf',
        language: 'fr',
        sha256Hash: 'hash-sol-td-gen-85',
        storageKey: `drive://${scanId}/file-sol-td-gen`,
        status: 'reviewed',
        uploadedBy: admin.id,
      })
      .run();

    // 1) Open-ended TD false positive in_review (should be purged on startup reconciliation)
    await conn.db
      .insert(questions)
      .values({
        id: 'q-gen-td-fp',
        moduleId: 'mod-y2-gen-85',
        questionType: 'QCM',
        scoringMode: 'partial',
        language: 'fr',
        stem: 'Exercice de génétique moléculaire sur la traduction :',
        explanation: '[answer_key_needs_verification] Corrigé non détecté',
        difficulty: 2,
        sourceDocumentId: 'doc-gen-td-85',
        sourceQuestionRef: 'solution-td-genetique-moleculaire#Q1',
        contentHash: computeQuestionContentHash({
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCM',
          language: 'fr',
          stem: 'Exercice de génétique moléculaire sur la traduction :',
          options: [
            { label: 'A', optionText: 'Question n° 1 : séquence' },
            { label: 'B', optionText: "À l'aide du code génétique" },
            { label: 'C', optionText: 'Justifier cette affirmation' },
          ],
        }),
        status: 'in_review',
        verifiedBy: null,
      })
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qo-fp-a', questionId: 'q-gen-td-fp', label: 'A', optionText: 'Question n° 1 : séquence', isCorrect: false, sortOrder: 0 },
        { id: 'qo-fp-b', questionId: 'q-gen-td-fp', label: 'B', optionText: "À l'aide du code génétique", isCorrect: false, sortOrder: 1 },
        { id: 'qo-fp-c', questionId: 'q-gen-td-fp', label: 'C', optionText: 'Justifier cette affirmation', isCorrect: false, sortOrder: 2 },
      ])
      .run();

    await conn.db
      .insert(ingestionJobs)
      .values({
        id: 'ijob-85',
        sourceId: 'src-gen-td-85',
        stage: 'extract',
        status: 'completed',
        createdBy: admin.id,
      })
      .run();

    await conn.db
      .insert(ingestionItems)
      .values({
        id: 'iitem-fp-85',
        jobId: 'ijob-85',
        documentId: 'doc-gen-td-85',
        reviewStatus: 'pending',
        rawPayloadJson: JSON.stringify({ questionId: 'q-gen-td-fp' }),
      })
      .run();

    // 2) Already-published question (MUST NEVER be touched by purge or bulk publish)
    await conn.db
      .insert(questions)
      .values({
        id: 'q-already-pub-85',
        moduleId: 'mod-y2-gen-85',
        questionType: 'QCS',
        scoringMode: 'strict',
        language: 'fr',
        stem: 'Question déjà publiée sur la réplication :',
        explanation: 'L’ADN polymérase III synthétise de 5’ vers 3’.',
        difficulty: 2,
        contentHash: computeQuestionContentHash({
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCS',
          language: 'fr',
          stem: 'Question déjà publiée sur la réplication :',
          options: [
            { label: 'A', optionText: '5’ vers 3’' },
            { label: 'B', optionText: '3’ vers 5’' },
            { label: 'C', optionText: 'Bidirectionnelle par une seule enzyme' },
          ],
        }),
        status: 'published',
        verifiedBy: admin.id,
        verifiedAt: '2026-12-10T00:00:00.000Z',
      })
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qo-pub-a', questionId: 'q-already-pub-85', label: 'A', optionText: '5’ vers 3’', isCorrect: true, sortOrder: 0 },
        { id: 'qo-pub-b', questionId: 'q-already-pub-85', label: 'B', optionText: '3’ vers 5’', isCorrect: false, sortOrder: 1 },
        { id: 'qo-pub-c', questionId: 'q-already-pub-85', label: 'C', optionText: 'Bidirectionnelle par une seule enzyme', isCorrect: false, sortOrder: 2 },
      ])
      .run();

    // 3) Verified QCM in_review + Verified QCS in_review
    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q-ver-qcm-85',
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: 'Concernant les acides nucléiques (corrigé vérifié) :',
          explanation: 'Corrigé officiel vérifié.',
          difficulty: 2,
          contentHash: computeQuestionContentHash({
            moduleId: 'mod-y2-gen-85',
            questionType: 'QCM',
            language: 'fr',
            stem: 'Concernant les acides nucléiques (corrigé vérifié) :',
            options: [
              { label: 'A', optionText: 'L’ADN contient du désoxyribose' },
              { label: 'B', optionText: 'L’ARN contient de l’uracile' },
              { label: 'C', optionText: 'L’ADN contient de l’uracile' },
            ],
          }),
          status: 'in_review',
          verifiedBy: null,
        },
        {
          id: 'q-ver-qcs-85',
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCS',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Quel codon initie la traduction chez les eucaryotes ?',
          explanation: '',
          difficulty: 1,
          contentHash: computeQuestionContentHash({
            moduleId: 'mod-y2-gen-85',
            questionType: 'QCS',
            language: 'fr',
            stem: 'Quel codon initie la traduction chez les eucaryotes ?',
            options: [
              { label: 'A', optionText: 'UAA' },
              { label: 'B', optionText: 'AUG' },
              { label: 'C', optionText: 'UGA' },
            ],
          }),
          status: 'in_review',
          verifiedBy: null,
        },
        // 4) Unverified items in_review (MUST remain strictly in_review after bulk publish)
        {
          id: 'q-unver-nokey-85',
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: 'Question QCM sans corrigé détecté :',
          explanation: '[answer_key_needs_verification] Vérifier les réponses.',
          difficulty: 2,
          contentHash: computeQuestionContentHash({
            moduleId: 'mod-y2-gen-85',
            questionType: 'QCM',
            language: 'fr',
            stem: 'Question QCM sans corrigé détecté :',
            options: [
              { label: 'A', optionText: 'Prop A' },
              { label: 'B', optionText: 'Prop B' },
              { label: 'C', optionText: 'Prop C' },
            ],
          }),
          status: 'in_review',
          verifiedBy: null,
        },
        {
          id: 'q-unver-flagged-even-if-opt-85',
          moduleId: 'mod-y2-gen-85',
          questionType: 'QCS',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Question marquée answer_key_needs_verification :',
          explanation: '[answer_key_needs_verification] Nécessite validation manuelle.',
          difficulty: 2,
          contentHash: computeQuestionContentHash({
            moduleId: 'mod-y2-gen-85',
            questionType: 'QCS',
            language: 'fr',
            stem: 'Question marquée answer_key_needs_verification :',
            options: [
              { label: 'A', optionText: 'Option 1' },
              { label: 'B', optionText: 'Option 2' },
              { label: 'C', optionText: 'Option 3' },
            ],
          }),
          status: 'in_review',
          verifiedBy: null,
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'qo-vqcm-a', questionId: 'q-ver-qcm-85', label: 'A', optionText: 'L’ADN contient du désoxyribose', isCorrect: true, sortOrder: 0 },
        { id: 'qo-vqcm-b', questionId: 'q-ver-qcm-85', label: 'B', optionText: 'L’ARN contient de l’uracile', isCorrect: true, sortOrder: 1 },
        { id: 'qo-vqcm-c', questionId: 'q-ver-qcm-85', label: 'C', optionText: 'L’ADN contient de l’uracile', isCorrect: false, sortOrder: 2 },
        { id: 'qo-vqcs-a', questionId: 'q-ver-qcs-85', label: 'A', optionText: 'UAA', isCorrect: false, sortOrder: 0 },
        { id: 'qo-vqcs-b', questionId: 'q-ver-qcs-85', label: 'B', optionText: 'AUG', isCorrect: true, sortOrder: 1 },
        { id: 'qo-vqcs-c', questionId: 'q-ver-qcs-85', label: 'C', optionText: 'UGA', isCorrect: false, sortOrder: 2 },
        { id: 'qo-unk-a', questionId: 'q-unver-nokey-85', label: 'A', optionText: 'Prop A', isCorrect: false, sortOrder: 0 },
        { id: 'qo-unk-b', questionId: 'q-unver-nokey-85', label: 'B', optionText: 'Prop B', isCorrect: false, sortOrder: 1 },
        { id: 'qo-unk-c', questionId: 'q-unver-nokey-85', label: 'C', optionText: 'Prop C', isCorrect: false, sortOrder: 2 },
        { id: 'qo-uf-a', questionId: 'q-unver-flagged-even-if-opt-85', label: 'A', optionText: 'Option 1', isCorrect: true, sortOrder: 0 },
        { id: 'qo-uf-b', questionId: 'q-unver-flagged-even-if-opt-85', label: 'B', optionText: 'Option 2', isCorrect: false, sortOrder: 1 },
        { id: 'qo-uf-c', questionId: 'q-unver-flagged-even-if-opt-85', label: 'C', optionText: 'Option 3', isCorrect: false, sortOrder: 2 },
      ])
      .run();

    // Run idempotent startup TD cleanup via service directly (simulating server.ts boot)
    const { QuestionSourceTriageService } = await import('./question-source-triage-service');
    const triageSvc = new QuestionSourceTriageService(conn);
    const firstCleanup = await triageSvc.reconcileGeneticTdFalsePositivesOnStartup(scanId, null);
    assert.equal(firstCleanup.executed, true);
    assert.equal(firstCleanup.deletedQuestionsCount, 1);
    assert.equal(firstCleanup.deletedIngestionItemsCount, 1);
    assert.equal(firstCleanup.reclassifiedFilesCount, 1);

    // Second run MUST be a 0-write no-op
    const secondCleanup = await triageSvc.reconcileGeneticTdFalsePositivesOnStartup(scanId, null);
    assert.equal(secondCleanup.executed, false);
    assert.equal(secondCleanup.reason, 'already_clean');
    assert.equal(secondCleanup.deletedQuestionsCount, 0);

    // Confirm Solution td reclassified & false positive purged
    const fpGone = await conn.db.select().from(questions).where(eq(questions.id, 'q-gen-td-fp')).get();
    assert.equal(fpGone, undefined);
    const triageUpdated = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.id, 'qtriage-sol-td-gen'))
      .get();
    assert.equal(triageUpdated?.triageStatus, 'excluded_lecture_false_positive');

    // Test server-side verification filter + exact counts via GET /api/staff/questions
    const filterVerifiedRes = await fetch(
      `${baseUrl}/api/staff/questions?status=in_review&answerKeyStatus=verified&moduleId=mod-y2-gen-85`,
      { headers: { Cookie: `ph_session=${adminSess.rawToken}` } }
    );
    assert.equal(filterVerifiedRes.status, 200);
    const filterVerifiedBody = (await filterVerifiedRes.json()) as {
      questions: Array<{ id: string }>;
      filteredCounts: { total: number; verified: number; needsVerification: number };
      stats: { inReviewVerifiedCount: number; inReviewNeedsKeyCount: number };
    };
    assert.deepEqual(
      filterVerifiedBody.questions.map((q) => q.id).sort(),
      ['q-ver-qcm-85', 'q-ver-qcs-85']
    );
    assert.equal(filterVerifiedBody.filteredCounts.total, 4);
    assert.equal(filterVerifiedBody.filteredCounts.verified, 2);
    assert.equal(filterVerifiedBody.filteredCounts.needsVerification, 2);
    assert.equal(filterVerifiedBody.stats.inReviewVerifiedCount, 2);
    assert.equal(filterVerifiedBody.stats.inReviewNeedsKeyCount, 2);

    const filterNeedsKeyRes = await fetch(
      `${baseUrl}/api/staff/questions?status=in_review&answerKeyStatus=needs_verification&moduleId=mod-y2-gen-85`,
      { headers: { Cookie: `ph_session=${adminSess.rawToken}` } }
    );
    assert.equal(filterNeedsKeyRes.status, 200);
    const filterNeedsKeyBody = (await filterNeedsKeyRes.json()) as {
      questions: Array<{ id: string }>;
    };
    assert.deepEqual(
      filterNeedsKeyBody.questions.map((q) => q.id).sort(),
      ['q-unver-flagged-even-if-opt-85', 'q-unver-nokey-85']
    );

    // RBAC checks on POST /api/admin/questions/bulk-publish-verified
    const unauthBulk = await fetch(`${baseUrl}/api/admin/questions/bulk-publish-verified`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({}),
    });
    assert.equal(unauthBulk.status, 401);

    const studentBulk = await fetch(`${baseUrl}/api/admin/questions/bulk-publish-verified`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `ph_session=${studentSess.rawToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(studentBulk.status, 403);

    const modBulk = await fetch(`${baseUrl}/api/admin/questions/bulk-publish-verified`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `ph_session=${modSess.rawToken}`,
      },
      body: JSON.stringify({}),
    });
    assert.equal(modBulk.status, 403);

    // Admin executes bulk-publish-verified
    const adminBulk = await fetch(`${baseUrl}/api/admin/questions/bulk-publish-verified`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `ph_session=${adminSess.rawToken}`,
      },
      body: JSON.stringify({ moduleId: 'mod-y2-gen-85' }),
    });
    assert.equal(adminBulk.status, 200);
    const bulkBody = (await adminBulk.json()) as {
      publishedCount: number;
      blockedNeedsVerificationCount: number;
      stats: { inReviewVerifiedCount: number; inReviewNeedsKeyCount: number; publishedCount: number };
    };
    assert.equal(bulkBody.publishedCount, 2);
    assert.equal(bulkBody.blockedNeedsVerificationCount, 2);
    assert.equal(bulkBody.stats.inReviewVerifiedCount, 0);
    assert.equal(bulkBody.stats.inReviewNeedsKeyCount, 2);

    // Verify DB state: 2 verified published with verifiedBy=admin.id, 2 unverified strictly still in_review
    const qVerQcm = await conn.db.select().from(questions).where(eq(questions.id, 'q-ver-qcm-85')).get();
    const qVerQcs = await conn.db.select().from(questions).where(eq(questions.id, 'q-ver-qcs-85')).get();
    assert.equal(qVerQcm?.status, 'published');
    assert.equal(qVerQcm?.verifiedBy, admin.id);
    assert.ok(qVerQcm?.verifiedAt);
    assert.equal(qVerQcs?.status, 'published');
    assert.equal(qVerQcs?.verifiedBy, admin.id);

    const qUnver1 = await conn.db.select().from(questions).where(eq(questions.id, 'q-unver-nokey-85')).get();
    const qUnver2 = await conn.db.select().from(questions).where(eq(questions.id, 'q-unver-flagged-even-if-opt-85')).get();
    assert.equal(qUnver1?.status, 'in_review');
    assert.equal(qUnver1?.verifiedBy, null);
    assert.equal(qUnver2?.status, 'in_review');
    assert.equal(qUnver2?.verifiedBy, null);

    // Previously published question remains untouched
    const qAlreadyPub = await conn.db.select().from(questions).where(eq(questions.id, 'q-already-pub-85')).get();
    assert.equal(qAlreadyPub?.status, 'published');
    assert.equal(qAlreadyPub?.verifiedAt, '2026-12-10T00:00:00.000Z');

    // Audit log recorded
    const audRows = await conn.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, 'question.bulk_publish_verified'))
      .all();
    assert.equal(audRows.length, 1);
    const meta = JSON.parse(audRows[0].metadataJson) as {
      publishedCount: number;
      blockedNeedsVerificationCount: number;
    };
    assert.equal(meta.publishedCount, 2);
    assert.equal(meta.blockedNeedsVerificationCount, 2);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
  }
});

