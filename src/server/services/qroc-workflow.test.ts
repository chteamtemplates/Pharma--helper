import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  chapters,
  documents,
  driveDiscoveryItems,
  driveDiscoveryScans,
  ingestionItems,
  ingestionJobs,
  mistakeEntries,
  modules,
  questionOptions,
  questionSourceTriage,
  questions,
  sources,
} from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionError, QuestionService } from './question-service';
import { ImporterService } from './importer-service';
import { QuestionSourceTriageService } from './question-source-triage-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { FlashcardService } from './flashcard-service';
import { RetentionService } from './retention-service';
import { AnalyticsService } from './analytics-service';
import { shouldSkipUnextractableQrocSource } from '../../lib/questionSourceTriageHelpers';
import { createApiApp } from '../../../server';

async function setupIsolatedQrocEnv() {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;

  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn);
  const admin = await auth.claimInitialAdmin({
    username: 'qroc.admin',
    fullName: 'QROC Admin',
    password: 'AdminPassword12345',
  });
  const student = await auth.registerStudent({
    username: 'qroc.student',
    fullName: 'QROC Student',
    password: 'StudentPassword12345',
    studyYear: 2,
  });

  const y2Module = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.studyYear, 2))
    .get();
  assert.ok(y2Module, 'Expected a Year 2 module to be seeded');
  const y2Chapter = await conn.db
    .select()
    .from(chapters)
    .where(eq(chapters.moduleId, y2Module.id))
    .get();

  const restore = async () => {
    await conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  };

  return {
    conn,
    auth,
    admin,
    student,
    y2Module,
    y2Chapter: y2Chapter ?? null,
    restore,
  };
}

test('QROC CRUD, FTS5 search on model_answer, CSV/JSON import strict in_review, and publish guards', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const questionService = new QuestionService(ctx.conn);
    const importerService = new ImporterService(ctx.conn);

    // 1. Create QROC without modelAnswer -> enters in_review, blocked on publish
    const createdEmpty = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Définir le phénomène de réplication semi-conservative de l’ADN.',
      modelAnswer: '',
      keywords: ['ADN polymérase', 'brin matrice'],
      explanation: '[answer_key_needs_verification] Extrait sans corrigé.',
      difficulty: 3,
      initialStatus: 'in_review',
    });

    assert.equal(createdEmpty.questionType, 'QROC');
    assert.equal(createdEmpty.status, 'in_review');
    assert.equal(createdEmpty.verifiedBy, null);
    assert.equal(createdEmpty.options.length, 0);

    await assert.rejects(
      () => questionService.reviewQuestion(ctx.admin.id, createdEmpty.id, { decision: 'approve' }),
      (err: unknown) => err instanceof QuestionError && err.code === 'EMPTY_MODEL_ANSWER'
    );

    // 2. Bulk publish must skip empty-key QROC while leaving it in_review
    const bulkBlockedRes = await questionService.bulkPublishVerifiedQuestions(ctx.admin.id, {
      questionType: 'QROC',
    });
    assert.equal(bulkBlockedRes.publishedCount, 0);
    assert.equal(bulkBlockedRes.blockedNeedsVerificationCount, 1);

    // 3. A QROC created with [answer_key_needs_verification] in explanation is blocked even if modelAnswer is non-empty
    const unverifiedKeyQroc = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Décrire la fonction de la primase lors de la réplication.',
      modelAnswer: 'Synthétise une amorce ARN pour initier le brin d’ADN.',
      keywords: ['amorce ARN'],
      explanation: '[answer_key_needs_verification] Corrigé partiel à vérifier.',
      difficulty: 3,
      initialStatus: 'in_review',
    });
    await assert.rejects(
      () => questionService.reviewQuestion(ctx.admin.id, unverifiedKeyQroc.id, { decision: 'approve' }),
      (err: unknown) =>
        err instanceof QuestionError && err.code === 'ANSWER_KEY_NEEDS_VERIFICATION'
    );

    // Updating modelAnswer cleans [answer_key_needs_verification] and allows FTS5 match + publish
    const updatedVerified = await questionService.updateQuestion(ctx.admin.id, createdEmpty.id, {
      modelAnswer:
        'Chaque molécule fille conserve un brin parental et un brin néosynthétisé grâce à l’ADN polymérase III.',
      keywords: ['brin parental', 'néosynthétisé', 'ADN polymérase'],
    });
    assert.equal(updatedVerified.modelAnswer.includes('néosynthétisé'), true);
    assert.equal(updatedVerified.explanation.includes('[answer_key_needs_verification]'), false);

    // Clean unverifiedKeyQroc too so bulkPublish publishes all verified items
    await questionService.updateQuestion(ctx.admin.id, unverifiedKeyQroc.id, {
      modelAnswer: 'Synthétise une courte amorce ARN indispensable à l’ADN polymérase III.',
    });

    const ftsMatch = await questionService.listQuestionsAndCountsForStaff({
      questionType: 'QROC',
      search: 'néosynthétisé',
    });
    assert.equal(ftsMatch.questions.some((q) => q.id === createdEmpty.id), true);

    // 5. CSV import (corrigé_type + mots_clés) and JSON import strictly enter in_review
    const csvPayload = [
      'module_code;stem;corrigé_type;mots_clés;difficulty;source_question_ref',
      `${ctx.y2Module.code};Citer les trois étapes de la traduction protéique chez les procaryotes.;Initiation, élongation et terminaison ribosomique.;initiation|élongation|terminaison;2;TD-Q2`,
    ].join('\n');

    const csvPreview = await importerService.previewImport(
      { format: 'csv', content: csvPayload, sourceName: 'TD Génétique CSV' },
      { defaultQuestionType: 'QROC' }
    );
    assert.equal(csvPreview.validCount, 1);
    assert.equal(csvPreview.items[0]?.questionType, 'QROC');
    assert.deepEqual(csvPreview.items[0]?.keywords, ['initiation', 'élongation', 'terminaison']);

    const csvCommit = await importerService.commitImport(
      ctx.admin.id,
      { format: 'csv', content: csvPayload, sourceName: 'TD Génétique CSV' },
      { defaultQuestionType: 'QROC' }
    );
    assert.equal(csvCommit.importedCount, 1);
    assert.equal(csvCommit.publishedCount, 0);

    const importedQroc = await questionService.getStaffQuestionById(
      csvCommit.importedQuestionIds[0]!
    );
    assert.equal(importedQroc.status, 'in_review');
    assert.equal(importedQroc.verifiedBy, null);
    assert.equal(importedQroc.questionType, 'QROC');
    assert.equal(
      importedQroc.modelAnswer,
      'Initiation, élongation et terminaison ribosomique.'
    );

    // Duplicate commit must detect existing database duplicate
    const dupPreview = await importerService.previewImport(
      { format: 'csv', content: csvPayload },
      { defaultQuestionType: 'QROC' }
    );
    assert.equal(dupPreview.duplicateCount, 1);
    assert.equal(dupPreview.validCount, 0);

    // 6. Bulk publish QROCs now publishes all 3 verified QROCs (createdEmpty, unverifiedKeyQroc, importedQroc)
    const bulkOk = await questionService.bulkPublishVerifiedQuestions(ctx.admin.id, {
      questionType: 'QROC',
    });
    assert.equal(bulkOk.publishedCount, 3);
    assert.equal(bulkOk.blockedNeedsVerificationCount, 0);
    assert.equal(bulkOk.stats.publishedCount, 3);
  } finally {
    await ctx.restore();
  }
});

test('QROC Drive triage rescue preserves approved_for_qroc & QROC items across startup reconciliation and extracts in_review only', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const scanId = 'dscan-qroc-rescue-test';
    const fileId = 'drive-file-sol-td-gen';

    // Ensure official Y2-GENETIQUE module exists for mapping
    await ctx.conn.db
      .insert(modules)
      .values({
        id: 'mod-y2-gen-test',
        code: 'Y2-GENETIQUE',
        officialName: 'Génétique',
        studyYear: 2,
        semester: 1,
        semesterStatus: 'annual',
        titleFr: 'Génétique',
        titleAr: 'علم الوراثة',
        descriptionFr: 'Génétique moléculaire et formelle',
        descriptionAr: 'علم الوراثة الجزيئي',
        coefficient: 2,
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await ctx.conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: ctx.admin.id,
      })
      .run();

    await ctx.conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: `ditem-${scanId}-${fileId}`,
        scanId,
        driveFileId: fileId,
        parentDriveId: 'parent-gen',
        name: 'Solution td génétique moléculaire.txt',
        mimeType: 'text/plain',
        itemKind: 'file',
        pathText: '2eme annee pharmacie / Génétique / TD / Solution td génétique moléculaire.txt',
        promoLabel: 'Promo 2024/2025',
        moduleLabel: 'Génétique',
        resourceCategory: 'td',
        detectedSemester: 1,
        inspectionStatus: 'inspected',
        extractedSummary: 'Question n° 1 : Expliquer le rôle de l’ARN polymérase. Réponse : Synthèse d’ARN.',
        extractedChaptersJson: '[]',
        extractedTopicsJson: '["Génétique moléculaire"]',
      })
      .run();

    await ctx.conn.db
      .insert(questionSourceTriage)
      .values({
        id: 'qtriage-sol-td-gen',
        scanId,
        driveFileId: fileId,
        triageStatus: 'excluded_lecture_false_positive',
        targetModuleCode: 'Y2-GENETIQUE',
        notes: 'auto_reclassified_open_td_solution',
      })
      .run();

    // Seed an existing unverified non-QROC false positive vs an existing QROC from same source
    await ctx.conn.db
      .insert(sources)
      .values({
        id: 'src-test-gen',
        name: 'Drive Gen',
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();
    await ctx.conn.db
      .insert(documents)
      .values({
        id: 'doc-sol-td-gen',
        sourceId: 'src-test-gen',
        moduleId: 'mod-y2-gen-test',
        title: 'Solution td génétique moléculaire.txt',
        language: 'fr',
        sha256Hash: 'hash-doc-sol-td',
        storageKey: 'gdrive://drive-file-sol-td-gen',
        licenseStatus: 'university_authorized',
        status: 'reviewed',
        uploadedBy: ctx.admin.id,
      })
      .run();

    await ctx.conn.db
      .insert(questions)
      .values([
        {
          id: 'q-false-pos-qcm',
          moduleId: 'mod-y2-gen-test',
          questionType: 'QCM',
          scoringMode: 'partial',
          language: 'fr',
          stem: 'Question n° 1 : À l’aide du code génétique justifier',
          explanation: '[answer_key_needs_verification]',
          difficulty: 3,
          sourceDocumentId: 'doc-sol-td-gen',
          status: 'in_review',
          verifiedBy: null,
          contentHash: 'hash-fp-qcm',
        },
        {
          id: 'q-keep-qroc',
          moduleId: 'mod-y2-gen-test',
          questionType: 'QROC',
          scoringMode: 'strict',
          language: 'fr',
          stem: 'Question n° 1 : Décrire le rôle du codon STOP.',
          modelAnswer: 'Le codon STOP provoque la terminaison de la traduction.',
          keywordsJson: JSON.stringify(['codon STOP', 'terminaison']),
          explanation: 'TD Génétique',
          difficulty: 3,
          sourceDocumentId: 'doc-sol-td-gen',
          status: 'in_review',
          verifiedBy: null,
          contentHash: 'hash-keep-qroc',
        },
      ])
      .run();

    await ctx.conn.db
      .insert(questionOptions)
      .values([
        {
          id: 'opt-fp-a',
          questionId: 'q-false-pos-qcm',
          label: 'A',
          optionText: 'À l’aide du code génétique...',
          isCorrect: false,
          sortOrder: 0,
        },
      ])
      .run();

    const sampleTdContent = [
      'TD N°1 : Génétique moléculaire — Corrigé',
      '',
      'Question 1 : Qu’est-ce que l’épissage alternatif des pré-ARNm ?',
      'Réponse : Mécanisme permettant d’assembler différemment les exons d’un même pré-ARNm afin de produire plusieurs isoformes protéiques.',
      '',
      'Question 2 : Citer la fonction principale de la télomérase.',
      'Réponse : Maintenir la longueur des télomères en ajoutant des séquences répétées à l’extrémité 3’ des chromosomes.',
    ].join('\n');

    const mockDriveFetch: typeof fetch = async () =>
      new Response(sampleTdContent, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      });

    const triageService = new QuestionSourceTriageService(ctx.conn, {
      driveFetch: mockDriveFetch,
    });

    // Startup reconciliation deletes q-false-pos-qcm but preserves q-keep-qroc
    const recon = await triageService.reconcileGeneticTdFalsePositivesOnStartup(
      scanId,
      ctx.admin.id
    );
    assert.equal(recon.deletedQuestionsCount, 1);

    const remainingFp = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-false-pos-qcm'))
      .get();
    assert.equal(remainingFp, undefined);

    const preservedQroc = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-keep-qroc'))
      .get();
    assert.ok(preservedQroc);

    // Rescue & extract with mocked Drive OAuth token
    const rescueRes = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-drive-token',
      { reclassifyOnly: false, forceReextract: false }
    );

    assert.equal(rescueRes.rescue.reclassifiedCount, 1);
    assert.deepEqual(rescueRes.rescue.reclassifiedDriveFileIds, [fileId]);
    assert.equal(rescueRes.extraction.approvedQrocFilesProcessed, 1);
    assert.equal(rescueRes.extraction.newQrocInReview, 2);

    const triageRowAfter = await ctx.conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, fileId))
      .get();
    assert.equal(triageRowAfter?.triageStatus, 'approved_for_qroc');

    // Re-running startup reconciliation MUST preserve approved_for_qroc
    await triageService.reconcileGeneticTdFalsePositivesOnStartup(scanId, ctx.admin.id);
    const triageRowAfterRecon = await ctx.conn.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.driveFileId, fileId))
      .get();
    assert.equal(triageRowAfterRecon?.triageStatus, 'approved_for_qroc');

    // Verify all newly extracted QROCs are strictly in_review with verifiedBy = null
    const allQrocs = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.questionType, 'QROC'))
      .all();
    assert.equal(allQrocs.length, 3);
    assert.equal(
      allQrocs.every((q) => q.status === 'in_review' && q.verifiedBy === null),
      true
    );
  } finally {
    await ctx.restore();
  }
});

test('Student Practice, Exam Simulator, Mistakes Retry, Smart Revision & Analytics QROC end-to-end', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const questionService = new QuestionService(ctx.conn);
    const practiceService = new PracticeService(ctx.conn.db);
    const examService = new ExamService(ctx.conn.db);
    const flashcardService = new FlashcardService(ctx.conn.db);
    const retentionService = new RetentionService(ctx.conn.db, flashcardService);
    const analyticsService = new AnalyticsService(ctx.conn.db);

    // Seed 1 published QCS and 2 published QROCs in Year 2
    const qcs = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCS',
      stem: 'Quelle enzyme catalyse la première étape irréversible de la glycolyse ?',
      explanation: 'Hexokinase.',
      difficulty: 2,
      initialStatus: 'in_review',
      options: [
        { label: 'A', optionText: 'Hexokinase', isCorrect: true },
        { label: 'B', optionText: 'Pyruvate déshydrogénase', isCorrect: false },
        { label: 'C', optionText: 'Lactate déshydrogénase', isCorrect: false },
      ],
    });
    await questionService.reviewQuestion(ctx.admin.id, qcs.id, { decision: 'approve' });

    const qroc1 = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Quel est le bilan énergétique net en ATP d’une molécule de glucose par la glycolyse anaérobie ?',
      modelAnswer: '2 ATP nets et 2 molécules de lactate (les 2 NADH sont réoxydés en NAD+).',
      keywords: ['2 ATP', 'lactate', 'NADH'],
      explanation: 'Glycolyse anaérobie.',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, qroc1.id, { decision: 'approve' });

    const qroc2 = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Citer le cofacteur indispensable à la réaction de transamination.',
      modelAnswer: 'Le phosphate de pyridoxal (PLP), dérivé actif de la vitamine B6.',
      keywords: ['PLP', 'vitamine B6'],
      explanation: 'Transaminases.',
      difficulty: 3,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, qroc2.id, { decision: 'approve' });

    // 1. Practice pool filtering (QROC vs QCM_QCS) & zero modelAnswer leak on start
    const qrocPool = await practiceService.listPracticePool(ctx.student.id, {
      studyYear: 2,
      questionType: 'QROC',
    });
    assert.equal(qrocPool.questions.length, 2);
    assert.equal(qrocPool.questions.every((q) => q.questionType === 'QROC'), true);

    const qcmQcsPool = await practiceService.listPracticePool(ctx.student.id, {
      studyYear: 2,
      questionType: 'QCM_QCS',
    });
    assert.equal(qcmQcsPool.questions.length, 1);
    assert.equal(qcmQcsPool.questions[0]?.id, qcs.id);

    const practiceAttempt = await practiceService.startPracticeAttempt(ctx.student.id, {
      studyYear: 2,
      questionType: 'QROC',
      questionIds: [qroc1.id, qroc2.id],
    });
    assert.equal(practiceAttempt.items.length, 2);
    assert.equal(practiceAttempt.items[0]?.modelAnswer, undefined);
    assert.equal(practiceAttempt.items[0]?.keywords, undefined);

    // Reveal on-demand
    const revealedPractice = await practiceService.revealPracticeQrocAnswer(
      ctx.student.id,
      practiceAttempt.attempt.id,
      { questionId: qroc1.id }
    );
    assert.equal(revealedPractice.modelAnswer.includes('2 ATP nets'), true);
    assert.deepEqual(revealedPractice.keywords, ['2 ATP', 'lactate', 'NADH']);

    // Self-grade 0.5 -> earnedScore = 0.5, isCorrect = false, logs Mistake entry
    const submitHalf = await practiceService.submitPracticeAnswer(
      ctx.student.id,
      practiceAttempt.attempt.id,
      {
        questionId: qroc1.id,
        studentAnswerText: '2 ATP nets produits.',
        selfGradeScore: 0.5,
      }
    );
    assert.equal(submitHalf.earnedScore, 0.5);
    assert.equal(submitHalf.isCorrect, false);
    assert.equal(submitHalf.studentAnswerText, '2 ATP nets produits.');

    // Self-grade 1 -> earnedScore = 1, isCorrect = true
    const submitFull = await practiceService.submitPracticeAnswer(
      ctx.student.id,
      practiceAttempt.attempt.id,
      {
        questionId: qroc2.id,
        studentAnswerText: 'Phosphate de pyridoxal (vitamine B6).',
        selfGradeScore: 1,
      }
    );
    assert.equal(submitFull.earnedScore, 1);
    assert.equal(submitFull.isCorrect, true);

    const finishedPractice = await practiceService.finishAttempt(
      ctx.student.id,
      practiceAttempt.attempt.id
    );
    assert.equal(finishedPractice.earnedPoints, 1.5);
    assert.equal(finishedPractice.scorePercent, 75);

    // Confirm qroc1 created an open Mistake entry
    const mistakes = await retentionService.listMistakes(ctx.student.id, { status: 'open' });
    assert.equal(mistakes.entries.some((m) => m.questionId === qroc1.id), true);

    // 2. Exam Simulator random QROC exam: autosave -> reveal -> submit
    const examPreview = await examService.previewRandomExamPool({
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
    });
    assert.equal(examPreview.totalMatching, 2);

    const examAttempt = await examService.startRandomExamAttempt(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionCount: 2,
      durationMinutes: 15,
      questionType: 'QROC',
    });
    assert.equal(examAttempt.items.length, 2);
    assert.equal(examAttempt.items[0]?.modelAnswer, undefined);

    await examService.autosaveExamItem(ctx.student.id, examAttempt.attempt.id, qroc1.id, {
      studentAnswerText: '2 ATP + lactate',
    });
    const revealedExam = await examService.revealExamQrocAnswer(
      ctx.student.id,
      examAttempt.attempt.id,
      { questionId: qroc1.id }
    );
    assert.equal(revealedExam.modelAnswer.includes('2 ATP nets'), true);

    await examService.autosaveExamItem(ctx.student.id, examAttempt.attempt.id, qroc1.id, {
      studentAnswerText: '2 ATP + lactate',
      selfGradeScore: 0.5,
    });
    await examService.autosaveExamItem(ctx.student.id, examAttempt.attempt.id, qroc2.id, {
      studentAnswerText: 'PLP vitamine B6',
      selfGradeScore: 1,
    });

    const submittedExam = await examService.submitExamAttempt(
      ctx.student.id,
      examAttempt.attempt.id
    );
    assert.equal(submittedExam.attempt.status, 'submitted');
    assert.equal(submittedExam.attempt.earnedPoints, 1.5);
    assert.equal(submittedExam.attempt.scorePercent, 75);
    assert.equal(submittedExam.chapterBreakdown.length > 0, true);

    // 3. Mistakes retry QROC reveal + self-grade 1 moves mistake toward learning/mastered
    const mistakeReveal = await retentionService.revealMistakeQrocAnswer(
      ctx.student.id,
      qroc1.id
    );
    assert.equal(mistakeReveal.modelAnswer.includes('2 ATP nets'), true);

    const mistakeRetry = await retentionService.retryMistakeQuestion(ctx.student.id, qroc1.id, {
      studentAnswerText: '2 ATP nets et 2 lactates.',
      selfGradeScore: 1,
    });
    assert.equal(mistakeRetry.isCorrect, true);
    assert.equal(mistakeRetry.earnedScore, 1);

    // 4. Smart Revision session QROC reveal + answer
    const revSession = await retentionService.createRevisionSession(ctx.student.id, 2, {
      durationMinutes: 10,
    });
    const revQrocItem = revSession.items.find((i) => i.question?.questionType === 'QROC');
    assert.ok(revQrocItem, 'Expected Smart Revision session to include a QROC question');
    assert.equal(revQrocItem.modelAnswer, undefined);

    const revReveal = await retentionService.revealRevisionQrocAnswer(
      ctx.student.id,
      revSession.id,
      revQrocItem.id
    );
    assert.ok(revReveal.modelAnswer.length > 0);

    const revAnswer = await retentionService.answerRevisionQuestion(
      ctx.student.id,
      revSession.id,
      revQrocItem.id,
      {
        studentAnswerText: 'Réponse révision QROC',
        selfGradeScore: 1,
      }
    );
    assert.equal(revAnswer.isCorrect, true);
    assert.equal(revAnswer.earnedScore, 1);

    // 5. Admin analytics tracks qrocCount accurately
    const adminStats = await analyticsService.getAdminAnalytics();
    assert.equal(adminStats.questionsByStatus.qrocCount, 2);
  } finally {
    await ctx.restore();
  }
});

test('HTTP endpoints for QROC import, practice/exam/mistakes/revision reveal, and QROC triage rescue', async () => {
  const ctx = await setupIsolatedQrocEnv();
  const { app } = await createApiApp(ctx.conn, { skipStartupReconciliation: true });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const login = async (username: string, password: string) => {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      return res.headers.get('set-cookie')?.split(';')[0] ?? '';
    };

    const adminCookie = await login('qroc.admin', 'AdminPassword12345');
    const studentCookie = await login('qroc.student', 'StudentPassword12345');

    // QROC JSON import preview & commit via /api/staff/qroc/import/*
    const jsonPayload = JSON.stringify([
      {
        module_code: ctx.y2Module.code,
        stem: 'Quel est le rôle physiologique de la céruloplasmine ?',
        model_answer: 'Transport plasmatique du cuivre et activité ferroxydase.',
        keywords: ['cuivre', 'ferroxydase'],
        difficulty: 3,
      },
    ]);

    const prevRes = await fetch(`${baseUrl}/api/staff/qroc/import/preview`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'json', content: jsonPayload }),
    });
    assert.equal(prevRes.status, 200);
    const prevBody = (await prevRes.json()) as { validCount: number };
    assert.equal(prevBody.validCount, 1);

    const commitRes = await fetch(`${baseUrl}/api/staff/qroc/import/commit`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ format: 'json', content: jsonPayload }),
    });
    assert.equal(commitRes.status, 201);
    const commitBody = (await commitRes.json()) as {
      importedCount: number;
      publishedCount: number;
      importedQuestionIds: string[];
    };
    assert.equal(commitBody.importedCount, 1);
    assert.equal(commitBody.publishedCount, 0);

    // Publish via HTTP
    const qId = commitBody.importedQuestionIds[0]!;
    const pubRes = await fetch(`${baseUrl}/api/staff/questions/${qId}/review`, {
      method: 'POST',
      headers: { cookie: adminCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approve' }),
    });
    assert.equal(pubRes.status, 200);

    // Student practice start -> qroc-reveal -> answer 0.5
    const startPrac = await fetch(`${baseUrl}/api/practice/attempts`, {
      method: 'POST',
      headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ studyYear: 2, questionType: 'QROC', questionIds: [qId] }),
    });
    assert.equal(startPrac.status, 201);
    const pracData = (await startPrac.json()) as {
      attempt: { id: string };
      items: Array<{ modelAnswer?: string }>;
    };
    assert.equal(pracData.items[0]?.modelAnswer, undefined);

    const revPrac = await fetch(
      `${baseUrl}/api/practice/attempts/${pracData.attempt.id}/qroc-reveal`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({ questionId: qId }),
      }
    );
    assert.equal(revPrac.status, 200);
    const revPracBody = (await revPrac.json()) as { modelAnswer: string };
    assert.equal(revPracBody.modelAnswer.includes('cuivre'), true);

    const ansPrac = await fetch(
      `${baseUrl}/api/practice/attempts/${pracData.attempt.id}/answer`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: JSON.stringify({
          questionId: qId,
          studentAnswerText: 'Transport du cuivre',
          selfGradeScore: 0.5,
        }),
      }
    );
    assert.equal(ansPrac.status, 200);

    // Mistakes reveal via HTTP
    const revMistake = await fetch(`${baseUrl}/api/mistakes/${qId}/qroc-reveal`, {
      method: 'POST',
      headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
      body: '{}',
    });
    assert.equal(revMistake.status, 200);

    // Student forbidden on QROC rescue endpoint
    const studentRescueForbidden = await fetch(
      `${baseUrl}/api/admin/drive-discovery/scans/nonexistent/qroc-rescue-and-extract`,
      {
        method: 'POST',
        headers: { cookie: studentCookie, origin: baseUrl, 'content-type': 'application/json' },
        body: '{}',
      }
    );
    assert.equal(studentRescueForbidden.status, 403);
  } finally {
    server.close();
    await ctx.restore();
  }
});

test('Phase 9.3 reconcileMismatchedTdGlucidesQrocs quarantines collided published TD 2 Glucides QROCs idempotently without deletions', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const questionService = new QuestionService(ctx.conn);

    await ctx.conn.db
      .insert(sources)
      .values({
        id: 'src-td-glucides',
        name: 'Drive Y2',
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    await ctx.conn.db
      .insert(documents)
      .values({
        id: 'doc-td-glucides-2025',
        sourceId: 'src-td-glucides',
        moduleId: ctx.y2Module.id,
        title: 'TD 2 Glucides 2025.pdf',
        language: 'fr',
        sha256Hash: 'hash-td-glucides-2025',
        storageKey: 'gdrive://td-glucides-2025',
        licenseStatus: 'university_authorized',
        status: 'reviewed',
        uploadedBy: ctx.admin.id,
      })
      .run();

    // Seed 2 mismatched published TD 2 Glucides QROCs + 1 valid published QROC
    const mismatched1 = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: "Calculer l'angle de rotation optique de la solution A de D-glucose.",
      modelAnswer: 'Ce glucide est-il réducteur ? Oui, il réduit la liqueur de Fehling.',
      keywords: ['polarimétrie'],
      explanation: 'TD 2 Glucides',
      sourceDocumentId: 'doc-td-glucides-2025',
      sourceQuestionRef: 'TD 2 Glucides 2025#QROC-Q1',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, mismatched1.id, { decision: 'approve' });

    const mismatched2 = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Donnez le nom et la structure du polysaccharide étudié.',
      modelAnswer: 'Conclusions sur la structure des aldoses : série D.',
      keywords: ['polysaccharide'],
      explanation: 'TD 2 Glucides',
      sourceDocumentId: 'doc-td-glucides-2025',
      sourceQuestionRef: 'TD 2 Glucides 2025#QROC-Q2',
      difficulty: 3,
      initialStatus: 'in_review',
    });
    // Simulate legacy pre-Phase-9.10 published row directly in DB
    await ctx.conn.db
      .update(questions)
      .set({ status: 'published' })
      .where(eq(questions.id, mismatched2.id))
      .run();

    const validPublished = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Soit un pentaholoside : ce glucide est-il réducteur ?',
      modelAnswer: 'Ce glucide est-il réducteur ? Oui, il possède un OH hémiacétalique libre.',
      keywords: ['pentaholoside'],
      explanation: 'TD 2 Glucides',
      sourceDocumentId: 'doc-td-glucides-2025',
      sourceQuestionRef: 'TD 2 Glucides 2025#QROC-Q4',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, validPublished.id, { decision: 'approve' });

    const res1 = await questionService.reconcileMismatchedTdGlucidesQrocs(ctx.admin.id);
    assert.equal(res1.scannedPublishedQrocs, 3);
    assert.equal(res1.quarantinedCount, 2);

    const q1After = await questionService.getStaffQuestionById(mismatched1.id);
    const q2After = await questionService.getStaffQuestionById(mismatched2.id);
    const validAfter = await questionService.getStaffQuestionById(validPublished.id);

    assert.equal(q1After.status, 'in_review');
    assert.equal(q1After.verifiedBy, null);
    assert.equal(q1After.explanation.includes('[answer_key_needs_verification]'), true);

    assert.equal(q2After.status, 'in_review');
    assert.equal(q2After.verifiedBy, null);
    assert.equal(q2After.explanation.includes('[answer_key_needs_verification]'), true);

    assert.equal(validAfter.status, 'published');
    assert.equal(validAfter.verifiedBy, ctx.admin.id);

    // Idempotent second run changes 0 rows
    const res2 = await questionService.reconcileMismatchedTdGlucidesQrocs(ctx.admin.id);
    assert.equal(res2.quarantinedCount, 0);
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.3 rescueAndExtractQrocSources processes approved_for_qroc files in configurable batches and skips diapo decks', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const scanId = 'dscan-qroc-batch-test';
    await ctx.conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2-batch',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: ctx.admin.id,
      })
      .run();

    const files = [
      { id: 'f-diapo', name: 'Diapo Biochimie.pptx', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
      { id: 'f-td-1', name: 'TD 1 Biochimie.txt', mime: 'text/plain' },
      { id: 'f-td-2', name: 'TD 2 Biochimie.txt', mime: 'text/plain' },
      { id: 'f-td-3', name: 'TD 3 Biochimie.txt', mime: 'text/plain' },
    ];

    for (const f of files) {
      await ctx.conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-${scanId}-${f.id}`,
          scanId,
          driveFileId: f.id,
          parentDriveId: 'parent-bioch',
          name: f.name,
          mimeType: f.mime,
          itemKind: 'file',
          pathText: `2eme annee pharmacie / ${ctx.y2Module.titleFr} / TD / ${f.name}`,
          promoLabel: 'Promo 2025',
          moduleLabel: ctx.y2Module.titleFr,
          resourceCategory: 'td',
          detectedSemester: 1,
          inspectionStatus: 'inspected',
          extractedSummary: 'Question 1 : Décrire la structure ?',
          extractedChaptersJson: '[]',
          extractedTopicsJson: '[]',
        })
        .run();

      await ctx.conn.db
        .insert(questionSourceTriage)
        .values({
          id: `qtriage-${f.id}`,
          scanId,
          driveFileId: f.id,
          triageStatus: 'approved_for_qroc',
          targetModuleCode: ctx.y2Module.code,
          notes: 'seed_batch_test',
        })
        .run();
    }

    let fetchCount = 0;
    const mockDriveFetch: typeof fetch = async (input) => {
      fetchCount += 1;
      const url = typeof input === 'string' ? input : input.toString();
      const idx = url.includes('f-td-1') ? 1 : url.includes('f-td-2') ? 2 : 3;
      return new Response(
        `TD ${idx}\nQuestion 1 : Quel est le rôle de l'enzyme E${idx} ?\nRéponse : Catalyse de la réaction R${idx}.\n`,
        { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }
      );
    };

    const triageService = new QuestionSourceTriageService(ctx.conn, {
      driveFetch: mockDriveFetch,
    });

    // Batch 1 (batchSize = 2): skips f-diapo and processes f-td-1 -> 2 remaining
    const batch1 = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-batch-drive-token',
      { reclassifyOnly: false, batchSize: 2 }
    );
    assert.equal(batch1.extraction.batchSize, 2);
    assert.equal(batch1.extraction.batchProcessedCount, 2);
    assert.equal(batch1.extraction.approvedQrocFilesTotal, 4);
    assert.equal(batch1.extraction.totalExtractedCount, 2);
    assert.equal(batch1.extraction.remainingToExtractCount, 2);
    assert.equal(batch1.extraction.newQrocInReview, 1);
    assert.equal(fetchCount, 1);

    // Batch 2 (batchSize = 2): processes f-td-2 and f-td-3 -> 0 remaining
    const batch2 = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-batch-drive-token',
      { reclassifyOnly: false, batchSize: 2 }
    );
    assert.equal(batch2.extraction.batchProcessedCount, 2);
    assert.equal(batch2.extraction.totalExtractedCount, 4);
    assert.equal(batch2.extraction.remainingToExtractCount, 0);
    assert.equal(batch2.extraction.newQrocInReview, 2);
    assert.equal(fetchCount, 3);

    // Verify all 3 extracted QROCs entered strictly in_review with verifiedBy = null
    const extractedQrocs = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.questionType, 'QROC'))
      .all();
    assert.equal(extractedQrocs.length, 3);
    assert.equal(
      extractedQrocs.every((q) => q.status === 'in_review' && q.verifiedBy === null),
      true
    );
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.4 shouldSkipUnextractableQrocSource skips diapo/PPT and known OCR/zero-text files before Drive download while keeping normal TD PDFs', () => {
  assert.equal(
    shouldSkipUnextractableQrocSource({
      name: 'Diapo Enzymologie.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    }).skip,
    true
  );

  assert.equal(
    shouldSkipUnextractableQrocSource({
      name: 'TD 4 Biochimie scan.pdf',
      mimeType: 'application/pdf',
      inspectionStatus: 'scanned_pdf_review',
    }).skip,
    true
  );

  assert.equal(
    shouldSkipUnextractableQrocSource({
      name: 'TD 5 Biochimie.pdf',
      mimeType: 'application/pdf',
      triageStatus: 'approved_for_qroc',
      inspectionStatus: 'excluded_ocr_required',
    }).skip,
    true
  );

  assert.equal(
    shouldSkipUnextractableQrocSource({
      name: 'TD 6 Biochimie.pdf',
      mimeType: 'application/pdf',
      inspectionStatus: 'inspected',
      inspectionNote: 'Image-only PDF: no extractable text found.',
    }).skip,
    true
  );

  assert.equal(
    shouldSkipUnextractableQrocSource({
      name: 'TD 2 Glucides 2025.pdf',
      mimeType: 'application/pdf',
      triageStatus: 'approved_for_qroc',
      inspectionStatus: 'inspected',
      inspectionNote: 'Extracted 4 pages cleanly.',
    }).skip,
    false
  );
});

test('Phase 9.4 rescueAndExtractQrocSources pre-skips OCR/zero-text files before Drive download and supports >40 sequential HTTP batches without 429', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const scanId = 'dscan-qroc-p94-skip-test';
    await ctx.conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2-p94',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: ctx.admin.id,
      })
      .run();

    const files = [
      {
        id: 'f-ocr-1',
        name: 'TD Scan 1.pdf',
        inspectionStatus: 'scanned_pdf_review',
        inspectionNote: 'Scanned image-only PDF',
      },
      {
        id: 'f-ocr-2',
        name: 'TD Zero Text 2.pdf',
        inspectionStatus: 'inspected',
        inspectionNote: 'Zero text extracted (image-only PDF)',
      },
      {
        id: 'f-td-ok',
        name: 'TD Valid P94.txt',
        inspectionStatus: 'inspected',
        inspectionNote: 'Extracted cleanly',
      },
    ] as const;

    for (const f of files) {
      await ctx.conn.db
        .insert(driveDiscoveryItems)
        .values({
          id: `ditem-${scanId}-${f.id}`,
          scanId,
          driveFileId: f.id,
          parentDriveId: 'parent-bioch',
          name: f.name,
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: `2eme annee pharmacie / ${ctx.y2Module.titleFr} / TD / ${f.name}`,
          promoLabel: 'Promo 2025',
          moduleLabel: ctx.y2Module.titleFr,
          resourceCategory: 'td',
          detectedSemester: 1,
          inspectionStatus: f.inspectionStatus,
          inspectionNote: f.inspectionNote,
          extractedSummary: 'Question 1 : Quel est le mécanisme ?',
          extractedChaptersJson: '[]',
          extractedTopicsJson: '[]',
        })
        .run();

      await ctx.conn.db
        .insert(questionSourceTriage)
        .values({
          id: `qtriage-p94-${f.id}`,
          scanId,
          driveFileId: f.id,
          triageStatus: 'approved_for_qroc',
          targetModuleCode: ctx.y2Module.code,
          notes: 'seed_p94_test',
        })
        .run();
    }

    const downloadedIds: string[] = [];
    const mockDriveFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      downloadedIds.push(url);
      return new Response(
        "TD Valid P94\nQuestion 1 : Quelle enzyme catalyse la première étape de la glycolyse ?\nRéponse : L'hexokinase (ou glucokinase hépatique).\n",
        { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }
      );
    };

    const triageService = new QuestionSourceTriageService(ctx.conn, {
      driveFetch: mockDriveFetch,
    });

    const batchRes = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-p94-drive-token',
      { reclassifyOnly: false, batchSize: 30 }
    );

    assert.equal(batchRes.extraction.batchProcessedCount, 3);
    assert.equal(batchRes.extraction.remainingToExtractCount, 0);
    assert.equal(batchRes.extraction.totalExtractedCount, 3);
    assert.equal(batchRes.extraction.filesFailedOrSkipped, 2);
    assert.equal(batchRes.extraction.newQrocInReview, 1);
    assert.equal(downloadedIds.length, 1);
    assert.equal(downloadedIds[0]?.includes('f-td-ok'), true);

    // Verify HTTP route allows >40 sequential auto-chained calls without hitting HTTP 429
    const { app } = await createApiApp(ctx.conn, { skipStartupReconciliation: true });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username: 'qroc.admin', password: 'AdminPassword12345' }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

      for (let i = 0; i < 45; i += 1) {
        const res = await fetch(
          `${baseUrl}/api/admin/drive-discovery/scans/${scanId}/qroc-rescue-and-extract`,
          {
            method: 'POST',
            headers: {
              cookie: adminCookie,
              origin: baseUrl,
              'content-type': 'application/json',
            },
            body: JSON.stringify({ reclassifyOnly: true, batchSize: 30 }),
          }
        );
        assert.equal(res.status, 200, `Expected 200 on sequential batch call #${i + 1}`);
      }
    } finally {
      server.close();
    }
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.5 / 9.6 reconcileLegacyQrocFalsePositivesOnStartup and POST /api/admin/qroc/purge-legacy-noise purge unverified legacy lecture/draft QROCs while preserving TD/EMD, published, and QCM items', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    await ctx.conn.db
      .insert(sources)
      .values({
        id: 'src-p95-purge',
        name: 'Phase 9.5 Purge Source',
        sourceType: 'approved_web',
        licenseStatus: 'university_authorized',
        isApproved: true,
      })
      .run();

    await ctx.conn.db
      .insert(documents)
      .values([
        {
          id: 'doc-p95-lecture',
          sourceId: 'src-p95-purge',
          moduleId: ctx.y2Module.id,
          title: "Physiopathologie de l'asthme et DES BPCO.pdf",
          language: 'fr',
          sha256Hash: 'sha-p95-lecture',
          storageKey: 'drive://dscan/lecture-asthme',
          licenseStatus: 'university_authorized',
          status: 'reviewed',
        },
        {
          id: 'doc-p96-unlabelled-lecture',
          sourceId: 'src-p95-purge',
          moduleId: ctx.y2Module.id,
          title: 'Cardiologie Chapitre 4.pdf',
          language: 'fr',
          sha256Hash: 'sha-p96-unlabelled',
          storageKey: 'drive://dscan/chapitre-4-cardio',
          licenseStatus: 'university_authorized',
          status: 'reviewed',
        },
        {
          id: 'doc-p95-emd',
          sourceId: 'src-p95-purge',
          moduleId: ctx.y2Module.id,
          title: '1 EMD Botanique 24 25.pdf',
          language: 'fr',
          sha256Hash: 'sha-p95-emd',
          storageKey: 'drive://dscan/emd-bot',
          licenseStatus: 'university_authorized',
          status: 'reviewed',
        },
        {
          id: 'doc-p95-glucides',
          sourceId: 'src-p95-purge',
          moduleId: ctx.y2Module.id,
          title: 'TD 2 Glucides 2025.pdf',
          language: 'fr',
          sha256Hash: 'sha-p95-glucides',
          storageKey: 'drive://dscan/td-glucides',
          licenseStatus: 'university_authorized',
          status: 'reviewed',
        },
      ])
      .run();

    await ctx.conn.db
      .insert(ingestionJobs)
      .values({
        id: 'ing-p95-job',
        sourceId: 'src-p95-purge',
        stage: 'extract',
        status: 'completed',
        createdBy: ctx.admin.id,
      })
      .run();

    const questionService = new QuestionService(ctx.conn);

    // 1. Legacy lecture dump in_review (unverified, no model answer) -> MUST BE PURGED
    const legacyLectureQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: "L'asthme est une maladie inflammatoire chronique des bronches avec hyperréactivité bronchique.",
      modelAnswer: '',
      keywords: ['asthme'],
      explanation: '[answer_key_needs_verification] Extrait cours',
      sourceDocumentId: 'doc-p95-lecture',
      sourceQuestionRef: 'Physiopathologie asthme#QROC-Q1',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    // 2. Declarative lecture paragraph with narrative verb ("montre", "caractérise") from non-TD/exam file -> MUST BE PURGED
    const nonQuestionQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: "L'insuffisance coronarienne se caractérise par une diminution de la perfusion myocardique comme le montre l'ECG.",
      modelAnswer: '',
      keywords: ['coronarienne'],
      explanation: '[answer_key_needs_verification]',
      sourceDocumentId: 'doc-p96-unlabelled-lecture',
      sourceQuestionRef: 'Cardiologie Chapitre 4#QROC-Q9',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    // 3. Quarantined draft TD 2 Glucides QROC (verifiedBy null) AND previously-published-then-unpublished draft QROC (verifiedBy != null) -> BOTH MUST BE PURGED
    const draftGlucidesQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: "Calculer l'angle de rotation optique de la solution.",
      modelAnswer: 'Ancien corrigé collidé',
      keywords: ['polarimétrie'],
      explanation: '[answer_key_needs_verification]',
      sourceDocumentId: 'doc-p95-glucides',
      sourceQuestionRef: 'TD 2 Glucides 2025#QROC-Q1',
      difficulty: 3,
      initialStatus: 'draft',
    });

    const draftUnpublishedQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Quelles sont vos conclusions sur ce composé ?',
      modelAnswer: 'Ancienne réponse collidée.',
      keywords: ['glucides'],
      explanation: 'Dépublié pour quarantaine',
      sourceDocumentId: 'doc-p95-emd',
      sourceQuestionRef: 'S-TD N 08#QROC-Q2',
      difficulty: 3,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, draftUnpublishedQ.id, { decision: 'approve' });
    await questionService.reviewQuestion(ctx.admin.id, draftUnpublishedQ.id, { decision: 'unpublish' });

    // 4. Unverified item from EMD/TD file (even without strict verb cue) -> MUST SURVIVE
    const protectedEmdInReviewQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: "Schématiser l'appareil reproducteur des Bryophytes à partir de l'observation.",
      modelAnswer: '',
      keywords: ['bryophytes'],
      explanation: '[answer_key_needs_verification]',
      sourceDocumentId: 'doc-p95-emd',
      sourceQuestionRef: '1 EMD Botanique 24 25#QROC-Q1',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    // 5. Published QROC (even if short/lecture-like) -> MUST NEVER BE TOUCHED
    const publishedProtectedQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      stem: 'Physiopathologie : obstruction bronchique réversible.',
      modelAnswer: 'Asthme bronchique.',
      keywords: ['asthme'],
      explanation: 'Validé',
      sourceDocumentId: 'doc-p95-lecture',
      sourceQuestionRef: 'Published-Q1',
      difficulty: 1,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, publishedProtectedQ.id, {
      decision: 'approve',
    });

    // 6. Published QCM -> MUST NEVER BE TOUCHED
    const publishedQcm = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCM',
      stem: 'Concernant la paroi cellulaire végétale :',
      options: [
        { label: 'A', optionText: 'Contient de la cellulose', isCorrect: true },
        { label: 'B', optionText: 'Contient du peptidoglycane', isCorrect: false },
        { label: 'C', optionText: 'Absente chez les plantes', isCorrect: false },
      ],
      explanation: 'QCM botanique validé',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, publishedQcm.id, {
      decision: 'approve',
    });

    await ctx.conn.db
      .insert(ingestionItems)
      .values([
        {
          id: 'ingi-p95-lecture',
          jobId: 'ing-p95-job',
          documentId: 'doc-p95-lecture',
          rawPayloadJson: JSON.stringify({ questionId: legacyLectureQ.id }),
          reviewStatus: 'pending',
        },
        {
          id: 'ingi-p95-emd-valid',
          jobId: 'ing-p95-job',
          documentId: 'doc-p95-emd',
          rawPayloadJson: JSON.stringify({ questionId: protectedEmdInReviewQ.id }),
          reviewStatus: 'pending',
        },
      ])
      .run();

    // Test via HTTP endpoint POST /api/admin/qroc/purge-legacy-noise
    const { app } = await createApiApp(ctx.conn, { skipStartupReconciliation: true });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const port = (server.address() as AddressInfo).port;
      const baseUrl = `http://127.0.0.1:${port}`;
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: baseUrl },
        body: JSON.stringify({ username: 'qroc.admin', password: 'AdminPassword12345' }),
      });
      const adminCookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

      const purgeRes = await fetch(`${baseUrl}/api/admin/qroc/purge-legacy-noise`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl },
      });
      assert.equal(purgeRes.status, 200);
      const body = (await purgeRes.json()) as {
        executed: boolean;
        purgedLegacyInReviewCount: number;
        purgedQuarantinedDraftCount: number;
        deletedQuestionsCount: number;
        deletedIngestionItemsCount: number;
        stats: { draftCount: number; inReviewCount: number; publishedCount: number };
      };
      assert.equal(body.executed, true);
      assert.equal(body.purgedLegacyInReviewCount, 2);
      assert.equal(body.purgedQuarantinedDraftCount, 2);
      assert.equal(body.deletedQuestionsCount, 4);
      assert.equal(body.deletedIngestionItemsCount, 1);
      assert.equal(body.stats.draftCount, 0);

      // Idempotent second run changes 0 rows
      const purgeRes2 = await fetch(`${baseUrl}/api/admin/qroc/purge-legacy-noise`, {
        method: 'POST',
        headers: { cookie: adminCookie, origin: baseUrl },
      });
      assert.equal(purgeRes2.status, 200);
      const body2 = (await purgeRes2.json()) as { executed: boolean; deletedQuestionsCount: number };
      assert.equal(body2.executed, false);
      assert.equal(body2.deletedQuestionsCount, 0);
    } finally {
      server.close();
    }

    const surviving = await ctx.conn.db.select().from(questions).all();
    const survivingIds = new Set(surviving.map((q) => q.id));
    assert.equal(survivingIds.has(legacyLectureQ.id), false);
    assert.equal(survivingIds.has(nonQuestionQ.id), false);
    assert.equal(survivingIds.has(draftGlucidesQ.id), false);
    assert.equal(survivingIds.has(draftUnpublishedQ.id), false);
    assert.equal(survivingIds.has(protectedEmdInReviewQ.id), true);
    assert.equal(survivingIds.has(publishedProtectedQ.id), true);
    assert.equal(survivingIds.has(publishedQcm.id), true);

    const remainingIng = await ctx.conn.db.select().from(ingestionItems).all();
    assert.deepEqual(
      remainingIng.map((i) => i.id),
      ['ingi-p95-emd-valid']
    );
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.5 rescueAndExtractQrocSources pairs companion corrigé-type file and upgrades existing unverified in_review QROCs in place', async () => {
  const ctx = await setupIsolatedQrocEnv();
  try {
    const scanId = 'dscan-qroc-companion-p95';
    await ctx.conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: scanId,
        studyYear: 2,
        rootFolderId: 'root-y2-p95',
        rootFolderName: '2eme annee pharmacie',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-y2',
        status: 'completed',
        createdBy: ctx.admin.id,
      })
      .run();

    await ctx.conn.db
      .insert(driveDiscoveryItems)
      .values([
        {
          id: `ditem-${scanId}-subj`,
          scanId,
          driveFileId: 'f-emd-bot-subj',
          parentDriveId: 'parent-bot',
          name: '1 EMD Botanique 24 25.txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: `2eme annee pharmacie / ${ctx.y2Module.titleFr} / EMD / 1 EMD Botanique 24 25.txt`,
          promoLabel: 'Promo 2025',
          moduleLabel: ctx.y2Module.titleFr,
          resourceCategory: 'exam',
          detectedSemester: 1,
          inspectionStatus: 'inspected',
          extractedSummary: '1. Définir la notion d espèce végétale ?',
          extractedChaptersJson: '[]',
          extractedTopicsJson: '[]',
        },
        {
          id: `ditem-${scanId}-corr`,
          scanId,
          driveFileId: 'f-emd-bot-corr',
          parentDriveId: 'parent-bot',
          name: '1 EMD Botanique 24 25 corrigé type(1).txt',
          mimeType: 'text/plain',
          itemKind: 'file',
          pathText: `2eme annee pharmacie / ${ctx.y2Module.titleFr} / EMD / 1 EMD Botanique 24 25 corrigé type(1).txt`,
          promoLabel: 'Promo 2025',
          moduleLabel: ctx.y2Module.titleFr,
          resourceCategory: 'correction',
          detectedSemester: 1,
          inspectionStatus: 'inspected',
          extractedSummary: 'Corrigé type 1 EMD Botanique',
          extractedChaptersJson: '[]',
          extractedTopicsJson: '[]',
        },
      ])
      .run();

    await ctx.conn.db
      .insert(questionSourceTriage)
      .values({
        id: 'qtriage-p95-subj',
        scanId,
        driveFileId: 'f-emd-bot-subj',
        triageStatus: 'approved_for_qroc',
        targetModuleCode: ctx.y2Module.code,
        notes: 'seed_p95_subject',
      })
      .run();

    let serveCompanion = false;
    const mockDriveFetch: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.includes('f-emd-bot-subj')) {
        return new Response(
          [
            '1 EMD Botanique 2024/2025',
            "1. Définir la notion d'espèce végétale ?",
            '2. Quels sont les rôles principaux du xylème chez les plantes vasculaires ?',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }
        );
      }
      if (url.includes('f-emd-bot-corr')) {
        if (!serveCompanion) {
          return new Response('Not found', { status: 404 });
        }
        return new Response(
          [
            'CORRIGÉ TYPE 1 EMD BOTANIQUE 2024/2025',
            "1. Ensemble d'individus interféconds partageant des caractères stables.",
            'Mots-clés : espèce, interféconds, caractères',
            '2. Transport de la sève brute (eau et sels minéraux) et soutien mécanique.',
          ].join('\n'),
          { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } }
        );
      }
      return new Response('Not found', { status: 404 });
    };

    const triageService = new QuestionSourceTriageService(ctx.conn, {
      driveFetch: mockDriveFetch,
    });

    // Pass 1: subject extracted before companion is available -> 2 unverified QROCs in_review
    const pass1 = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-p95-drive-token',
      { reclassifyOnly: false, batchSize: 30 }
    );
    assert.equal(pass1.extraction.newQrocInReview, 2);
    assert.equal(pass1.extraction.needsModelAnswerCount, 2);
    assert.equal(pass1.extraction.companionMatchedCount, 0);

    // Pass 2: companion corrigé-type now available; run pairCompanionsOnly -> upgrades existing in_review QROCs in place!
    serveCompanion = true;
    const pass2 = await triageService.rescueAndExtractQrocSources(
      ctx.admin.id,
      scanId,
      'ya29.mock-p95-drive-token',
      { reclassifyOnly: false, pairCompanionsOnly: true, batchSize: 30 }
    );
    assert.equal(pass2.extraction.newQrocInReview, 0);
    assert.equal(pass2.extraction.upgradedExistingQrocsCount, 2);
    assert.equal(pass2.extraction.companionMatchedCount, 2);
    assert.equal(pass2.extraction.needsModelAnswerCount, 0);

    const storedQrocs = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.questionType, 'QROC'))
      .all();
    assert.equal(storedQrocs.length, 2);
    for (const q of storedQrocs) {
      // Strictly never auto-published
      assert.equal(q.status, 'in_review');
      assert.equal(q.verifiedBy, null);
      assert.equal(q.modelAnswer.trim().length > 0, true);
      assert.equal(q.explanation.includes('[answer_key_needs_verification]'), false);
    }
  } finally {
    await ctx.restore();
  }
});



