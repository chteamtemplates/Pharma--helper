import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  driveDiscoveryItems,
  driveDiscoveryScans,
  modules,
  questionOptions,
  questionSourceTriage,
  questions,
} from '../db/schema';
import {
  detectMissingVisualOrContext,
  hasColorOrBoldOnlyKeyCue,
  repairUtf8Mojibake,
} from '../../lib/questionSourceExtractor';
import {
  buildQuestionSourceTriageSummary,
  enrichQuestionSourceCandidate,
  filterQuestionSourceItems,
  isLikelyLocalCourseFalsePositivePaces,
  parseFacultyProvenance,
} from '../../lib/questionSourceTriageHelpers';
import { sanitizeAiAuditResponse } from '../../lib/questionCropAndAuditHelpers';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { SourcePageService } from './source-page-service';
import {
  QuestionQaAuditService,
  type QaAuditRunner,
} from './question-qa-audit-service';
import { QuestionSourceTriageService } from './question-source-triage-service';

test('Phase 9.12: detectMissingVisualOrContext suppresses false-positive anaphoric flags on self-contained QCM/QCS only', () => {
  // Exact regression case from user screenshot
  const qcmSelfContained = detectMissingVisualOrContext(
    'Lesquelles de ces molécules sont des activateurs de la pyruvate kinase de la glycolyse :',
    [
      { optionText: 'Alanine' },
      { optionText: 'Fructose1-6P' },
      { optionText: 'ATP' },
      { optionText: 'Citrate' },
    ],
    { hasImage: false, questionType: 'QCM' },
    'QCM'
  );
  assert.equal(qcmSelfContained.missing, false);

  // Explicit visual references MUST still be flagged even on QCM/QCS with 4 options
  const qcmExplicitCurve = detectMissingVisualOrContext(
    'Sur la courbe ci-dessous, quelle affirmation est juste ?',
    [
      { optionText: 'Option A' },
      { optionText: 'Option B' },
      { optionText: 'Option C' },
      { optionText: 'Option D' },
    ],
    { hasImage: false, questionType: 'QCS' },
    'QCS'
  );
  assert.equal(qcmExplicitCurve.missing, true);
  assert.equal(qcmExplicitCurve.reason, 'visual_ref');

  // Placeholder image option MUST still be flagged
  const qcmPlaceholderOption = detectMissingVisualOrContext(
    'Parmi ces structures, laquelle correspond au glucose ?',
    [
      { optionText: '[image]' },
      { optionText: 'Option B' },
      { optionText: 'Option C' },
      { optionText: 'Option D' },
    ],
    { hasImage: false, questionType: 'QCS' },
    'QCS'
  );
  assert.equal(qcmPlaceholderOption.missing, true);

  // QROC strict rules MUST remain intact
  const qrocLipides = detectMissingVisualOrContext(
    'Nommer ces acides gras',
    [],
    { hasImage: false, questionType: 'QROC' },
    'QROC'
  );
  assert.equal(qrocLipides.missing, true);

  const qrocReactions = detectMissingVisualOrContext(
    "Compléter les équations de ces réactions et indiquer le sens de l'équilibre qui est favorisé (sens1 ou 2).",
    [],
    { hasImage: false, questionType: 'QROC' },
    'QROC'
  );
  assert.equal(qrocReactions.missing, true);
});

test('Phase 9.12: mojibake repair, color/bold cue detection, faculty provenance, and false-PACES local course helper', () => {
  assert.equal(
    repairUtf8Mojibake('1-TD NÂ°1 Les acides aminÃ©s 2024.pdf'),
    '1-TD N°1 Les acides aminés 2024.pdf'
  );

  assert.equal(hasColorOrBoldOnlyKeyCue('Bonnes réponses en rouge'), true);
  assert.equal(hasColorOrBoldOnlyKeyCue('Corrigé en gras sur la feuille'), true);
  assert.equal(hasColorOrBoldOnlyKeyCue('Corrigé type standard A, C'), false);

  const ummto = parseFacultyProvenance({
    name: 'EMD Biochimie UMMTO 2023-2024.pdf',
    pathText: '2eme annee/Biochimie/Examens',
    promoLabel: 'Promo 2023/2024',
  });
  assert.equal(ummto.facultyLabel, 'Tizi Ouzou · UMMTO');
  assert.equal(ummto.promoYear, '2023/2024');
  assert.equal(ummto.isLocalAlgerian, true);

  const annaba = parseFacultyProvenance({
    name: 'O.G.M.pdf',
    pathText: '2eme annee/Botanique/cours/O.G.M.pdf',
    extractedSummary: 'Université Badji Mokhtar Annaba · Pr K.OUNASSIA · Botanique Médicale',
  });
  assert.equal(annaba.facultyLabel, 'Annaba');
  assert.equal(annaba.isLocalAlgerian, true);

  // Local Algerian course mislabeled in excluded_external_paces MUST be caught
  assert.equal(
    isLikelyLocalCourseFalsePositivePaces({
      name: 'O.G.M.pdf',
      pathText: '2eme annee/Botanique/cours/O.G.M.pdf',
      resourceCategory: 'cours',
      extractedSummary: 'Pr K.OUNASSIA Botanique Médicale 2ème année pharmacie promo 2024/2025',
      triageStatus: 'excluded_external_paces',
    }),
    true
  );

  // Real French PACES/Tutorat file MUST NOT be reclassified
  assert.equal(
    isLikelyLocalCourseFalsePositivePaces({
      name: 'QCM Bioch Tutorat Lyon PACES.pdf',
      pathText: '2eme annee/Biochimie/PACES/QCM Bioch Tutorat Lyon PACES.pdf',
      resourceCategory: 'cours',
      extractedSummary: 'Poly du tutorat PACES UE1 concours médecine France',
      triageStatus: 'excluded_external_paces',
    }),
    false
  );
});

test('Phase 9.12: triage summary reconciles all 7 statuses to totalCandidateFiles, splits avec corrigé buckets, and isolates OCR by module', () => {
  const items = [
    enrichQuestionSourceCandidate({
      scanId: 'scan-test',
      driveFileId: 'f-qcm-extracted',
      name: 'EMD 1 Botanique Annaba 2024.pdf',
      mimeType: 'application/pdf',
      pathText: '2eme/Botanique/Examens/EMD 1 Botanique Annaba 2024.pdf',
      promoLabel: 'Promo 2024/2025',
      moduleLabel: 'Botanique',
      resourceCategory: 'exam',
      detectedSemester: 1,
      fileSizeBytes: 1000,
      webViewLink: null,
      inspectionStatus: 'inspected',
      inspectionNote: '',
      extractedSummary: 'QCM corrigé type',
      extractedQuestionsCount: 20,
      hasCorrectionCue: true,
      isStagingExerciseResource: false,
      savedTriageStatus: 'approved_for_extraction',
      extractedQuestionsInserted: 18,
      lastExtractedAt: '2026-12-01T00:00:00.000Z',
    }),
    enrichQuestionSourceCandidate({
      scanId: 'scan-test',
      driveFileId: 'f-qroc-td',
      name: '1-TD NÂ°1 Les acides aminÃ©s 2024.pdf',
      mimeType: 'application/pdf',
      pathText: '2eme/Biochimie/TD/1-TD NÂ°1 Les acides aminÃ©s 2024.pdf',
      promoLabel: 'Promo 2024/2025',
      moduleLabel: 'Biochimie',
      resourceCategory: 'td',
      detectedSemester: 1,
      fileSizeBytes: 1000,
      webViewLink: null,
      inspectionStatus: 'inspected',
      inspectionNote: '',
      extractedSummary: 'TD avec correction',
      extractedQuestionsCount: 8,
      hasCorrectionCue: true,
      isStagingExerciseResource: true,
      savedTriageStatus: 'approved_for_qroc',
    }),
    enrichQuestionSourceCandidate({
      scanId: 'scan-test',
      driveFileId: 'f-ocr',
      name: 'Emd Scanne.pdf',
      mimeType: 'application/pdf',
      pathText: '2eme/Botanique/Examens/Emd Scanne.pdf',
      promoLabel: 'Promo 2023/2024',
      moduleLabel: 'Botanique',
      resourceCategory: 'exam',
      detectedSemester: 1,
      fileSizeBytes: 1000,
      webViewLink: null,
      inspectionStatus: 'scanned_pdf_review',
      inspectionNote: 'Scanned PDF',
      extractedSummary: '',
      extractedQuestionsCount: 0,
      hasCorrectionCue: false,
      isStagingExerciseResource: false,
      savedTriageStatus: 'needs_ocr',
    }),
    enrichQuestionSourceCandidate({
      scanId: 'scan-test',
      driveFileId: 'f-false-paces',
      name: 'O.G.M.pdf',
      mimeType: 'application/pdf',
      pathText: '2eme/Botanique/cours/O.G.M.pdf',
      promoLabel: 'Promo 2024/2025',
      moduleLabel: 'Botanique',
      resourceCategory: 'cours',
      detectedSemester: 1,
      fileSizeBytes: 1000,
      webViewLink: null,
      inspectionStatus: 'inspected',
      inspectionNote: '',
      extractedSummary: 'Pr K.OUNASSIA Botanique Médicale Annaba',
      extractedQuestionsCount: 3,
      hasCorrectionCue: true,
      isStagingExerciseResource: false,
      savedTriageStatus: 'excluded_external_paces',
    }),
  ];

  // Mojibake repaired on enriched item display label
  assert.equal(items[1]!.name, '1-TD N°1 Les acides aminés 2024.pdf');
  assert.equal(items[1]!.correctionBucket, 'qroc_reclassified');
  assert.equal(items[3]!.correctionBucket, 'lecture_noise');
  assert.equal(items[3]!.isLocalCourseFalsePositivePaces, true);

  const summary = buildQuestionSourceTriageSummary({
    scanId: 'scan-test',
    scanRootFolderName: '2Ã¨me AnnÃ©e',
    studyYear: 2,
    items,
  });

  const statusSum = Object.values(summary.triageCounts).reduce((a, b) => a + b, 0);
  assert.equal(summary.triageProgressTotal, 4);
  assert.equal(statusSum, summary.totalCandidateFiles);
  assert.equal(summary.scanRootFolderName, '2ème Année');
  assert.deepEqual(summary.withCorrectionBreakdown, {
    qcmExtracted: 1,
    qcmPending: 0,
    qrocReclassified: 1,
    lectureNoise: 1,
  });
  assert.deepEqual(summary.ocrByModule, [{ moduleLabel: 'Botanique', count: 1 }]);
  assert.equal(summary.falsePositivePacesCount, 1);

  assert.equal(filterQuestionSourceItems(items, { cue: 'qcm_with_key_extracted' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { cue: 'qroc_reclassified_cue' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { cue: 'lecture_cue' }).length, 1);
});

test('Phase 9.12 DB integration: counter reconciliation, false-positive MCQ cleanup, QCM AI audit, sans-corrigé promotion, and false-PACES reclassification', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';

  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await seedDatabase(conn.db);
    const authService = new AuthService(conn);
    const admin = await authService.claimInitialAdmin({
      username: 'admin_p912',
      fullName: 'Admin 9.12',
      password: 'Password123!',
    });
    const mod = await conn.db.select().from(modules).get();
    assert.ok(mod);

    const qs = new QuestionService(conn);
    const sps = new SourcePageService(conn.db);
    const nowIso = new Date().toISOString();

    // 1. Insert 3 in_review QCM/QCS questions to test counter reconciliation + cleanup + promotion:
    //    - q-fp: self-contained QCM wrongly tagged [missing_diagram], with NO correct option marked
    //    - q-verified-blocked: QCS with verified correct option AND real explicit visual ref ("courbe ci-dessous")
    //    - q-verified-ready: QCS with verified correct option and NO missing diagram
    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q-fp',
          moduleId: mod.id,
          questionType: 'QCM',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Lesquelles de ces molécules sont des activateurs de la pyruvate kinase de la glycolyse :',
          explanation: '[missing_diagram] [answer_key_needs_verification]',
          status: 'in_review',
          hasOfficialCorrige: false,
          contentHash: 'hash-q-fp-912',
          createdBy: admin.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'q-verified-blocked',
          moduleId: mod.id,
          questionType: 'QCS',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Sur la courbe ci-dessous, quelle affirmation est juste ?',
          explanation: '[missing_diagram]',
          status: 'in_review',
          hasOfficialCorrige: true,
          contentHash: 'hash-q-vb-912',
          createdBy: admin.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'q-verified-ready',
          moduleId: mod.id,
          questionType: 'QCS',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Quelle enzyme catalyse la dernière étape de la glycolyse ?',
          explanation: '',
          status: 'in_review',
          hasOfficialCorrige: true,
          contentHash: 'hash-q-vr-912',
          createdBy: admin.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'o-fp-a', questionId: 'q-fp', label: 'A', optionText: 'Alanine', isCorrect: false },
        { id: 'o-fp-b', questionId: 'q-fp', label: 'B', optionText: 'Fructose1-6P', isCorrect: false },
        { id: 'o-fp-c', questionId: 'q-fp', label: 'C', optionText: 'ATP', isCorrect: false },
        { id: 'o-fp-d', questionId: 'q-fp', label: 'D', optionText: 'Citrate', isCorrect: false },
        { id: 'o-vb-a', questionId: 'q-verified-blocked', label: 'A', optionText: 'Hausse', isCorrect: true },
        { id: 'o-vb-b', questionId: 'q-verified-blocked', label: 'B', optionText: 'Baisse', isCorrect: false },
        { id: 'o-vb-c', questionId: 'q-verified-blocked', label: 'C', optionText: 'Plateau', isCorrect: false },
        { id: 'o-vr-a', questionId: 'q-verified-ready', label: 'A', optionText: 'Hexokinase', isCorrect: false },
        { id: 'o-vr-b', questionId: 'q-verified-ready', label: 'B', optionText: 'Pyruvate kinase', isCorrect: true },
        { id: 'o-vr-c', questionId: 'q-verified-ready', label: 'C', optionText: 'Aldolase', isCorrect: false },
      ])
      .run();

    // Clear false-positive [missing_diagram] on q-fp (MUST leave q-verified-blocked untouched!)
    const cleared = await sps.clearFalsePositiveMcqMissingDiagramMarkers(admin.id);
    assert.equal(cleared.clearedCount, 1);
    assert.deepEqual(cleared.clearedQuestionIds, ['q-fp']);

    const qFpAfter = await conn.db.select().from(questions).where(eq(questions.id, 'q-fp')).get();
    assert.ok(qFpAfter);
    assert.equal(qFpAfter.status, 'in_review'); // zero auto-publish!
    assert.equal(qFpAfter.explanation.includes('[missing_diagram]'), false);

    const qVbAfter = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-verified-blocked'))
      .get();
    assert.ok(qVbAfter);
    assert.equal(qVbAfter.explanation.includes('[missing_diagram]'), true);

    // Check strict 3-bucket counter reconciliation invariant
    const statsBefore = await qs.getReviewQueueStats({ questionType: 'QCM_QCS' });
    assert.equal(
      statsBefore.inReviewVerifiedCount +
        statsBefore.inReviewVerifiedMissingDiagramCount +
        statsBefore.inReviewNeedsKeyCount,
      statsBefore.inReviewCount
    );
    assert.ok(statsBefore.inReviewVerifiedMissingDiagramCount >= 1);

    // 2. QCM AI QA Audit (mock runner): never overwrites official keys or auto-publishes
    assert.ok(
      sanitizeAiAuditResponse(
        JSON.stringify({
          status: 'missing_key',
          reason: 'Clé non extraite.',
          suggestedAnswer: 'B',
          suggestedOptions: [
            { label: 'A', optionText: 'Alanine', isCorrect: false },
            { label: 'B', optionText: 'Fructose1-6P', isCorrect: true },
          ],
        })
      )
    );

    const mockRunner: QaAuditRunner = async () =>
      JSON.stringify({
        status: 'missing_key',
        reason: 'La bonne réponse n’était pas marquée dans le PDF.',
        suggestedAnswer: 'B',
        suggestedOptions: [
          { label: 'A', optionText: 'Alanine', isCorrect: false },
          { label: 'B', optionText: 'Fructose1-6P', isCorrect: true },
          { label: 'C', optionText: 'ATP', isCorrect: false },
          { label: 'D', optionText: 'Citrate', isCorrect: false },
        ],
      });

    const qaService = new QuestionQaAuditService(conn, mockRunner);
    const auditRes = await qaService.auditQcmBatch(admin.id, {
      questionIds: ['q-fp'],
    });
    assert.equal(auditRes.auditedCount, 1);
    assert.equal(auditRes.results[0]?.qaAudit?.status, 'missing_key');

    // Original option key MUST NOT be overwritten automatically by audit
    const fpOptsAfterAudit = await conn.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, 'q-fp'))
      .all();
    assert.equal(fpOptsAfterAudit.some((o) => o.isCorrect), false);

    // 3. Promote unkeyed complete QCMs to Sans corrigé officiel (IA) pool
    const promo = await qs.promoteUnverifiedMcqsToSansCorrigePool(admin.id);
    assert.ok(promo.promotedCount >= 1);
    const qFpPromoted = await conn.db.select().from(questions).where(eq(questions.id, 'q-fp')).get();
    assert.equal(qFpPromoted?.status, 'published');
    assert.equal(qFpPromoted?.hasOfficialCorrige, false);

    // Verified QCS blocked by diagram MUST remain in_review
    const qVbStillInReview = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-verified-blocked'))
      .get();
    assert.equal(qVbStillInReview?.status, 'in_review');

    // 4. False-PACES reclassification dryRun + commit
    const scanId = 'dscan-test-912';
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        rootFolderId: 'root-912',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-912',
        rootFolderName: '2ème Année',
        studyYear: 2,
        status: 'completed',
        createdBy: admin.id,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values([
        {
          id: 'ddi-ogm',
          scanId,
          driveFileId: 'drive-ogm-1',
          name: 'O.G.M.pdf',
          itemKind: 'file',
          mimeType: 'application/pdf',
          pathText: '2eme/Botanique/cours/O.G.M.pdf',
          moduleLabel: 'Botanique',
          resourceCategory: 'cours',
          inspectionStatus: 'inspected',
          extractedSummary: 'Université Badji Mokhtar Annaba Pr K.OUNASSIA Botanique Médicale',
          extractedQuestionsCount: 2,
          hasCorrectionCue: false,
        },
        {
          id: 'ddi-real-paces',
          scanId,
          driveFileId: 'drive-paces-1',
          name: 'Concours PACES Lyon.pdf',
          itemKind: 'file',
          mimeType: 'application/pdf',
          pathText: '2eme/Biochimie/PACES/Concours PACES Lyon.pdf',
          moduleLabel: 'Biochimie',
          resourceCategory: 'cours',
          inspectionStatus: 'inspected',
          extractedSummary: 'Tutorat Santé Lyon PACES',
          extractedQuestionsCount: 10,
          hasCorrectionCue: true,
        },
      ])
      .run();

    await conn.db
      .insert(questionSourceTriage)
      .values([
        {
          id: 'qt-ogm',
          scanId,
          driveFileId: 'drive-ogm-1',
          triageStatus: 'excluded_external_paces',
          notes: 'old auto',
          updatedBy: admin.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'qt-real-paces',
          scanId,
          driveFileId: 'drive-paces-1',
          triageStatus: 'excluded_external_paces',
          notes: 'real paces',
          updatedBy: admin.id,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    const triageSvc = new QuestionSourceTriageService(conn);
    const dryRun = await triageSvc.reclassifyFalsePacesLocalCourses(admin.id, scanId, {
      dryRun: true,
    });
    assert.equal(dryRun.candidateCount, 1);
    assert.equal(dryRun.reclassifiedCount, 0);

    const committed = await triageSvc.reclassifyFalsePacesLocalCourses(admin.id, scanId, {
      dryRun: false,
    });
    assert.equal(committed.reclassifiedCount, 1);

    const ogmAfter = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, 'drive-ogm-1'))
      .get();
    assert.equal(ogmAfter?.triageStatus, 'excluded_lecture_false_positive');

    const realPacesAfter = await conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, 'drive-paces-1'))
      .get();
    assert.equal(realPacesAfter?.triageStatus, 'excluded_external_paces');
  } finally {
    await conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
  }
});
