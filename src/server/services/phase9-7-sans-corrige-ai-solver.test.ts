import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  chapters,
  curriculumResources,
  documentPages,
  documents,
  modules,
  questions,
  sources,
} from '../db/schema';
import { AuthService } from './auth-service';
import { AdminControlService } from './admin-control-service';
import {
  QuestionService,
  SANS_CORRIGE_POOL_USER_ID,
} from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import {
  AI_TUTOR_MODEL,
  AiTutorError,
  AiTutorService,
} from './ai-tutor-service';
import { createApiApp } from '../../../server';

async function setupIsolatedEnv() {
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
    username: 'phase97.admin',
    fullName: 'Phase 9.7 Admin',
    password: 'AdminPassword12345',
  });
  const student = await auth.registerStudent({
    username: 'phase97.student',
    fullName: 'Phase 9.7 Student',
    password: 'StudentPassword12345',
    studyYear: 2,
  });

  const y2Module = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.studyYear, 2))
    .get();
  assert.ok(y2Module, 'Expected Year 2 module');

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

test('Phase 9.7: sans-corrigé promotion clears misaligned drafts, excludes missing_diagram, keeps verified official pool intact, and excludes sentinel user', async () => {
  const ctx = await setupIsolatedEnv();
  try {
    const questionService = new QuestionService(ctx.conn);
    const adminControlService = new AdminControlService(ctx.conn);

    // 1. Existing verified published QROC (must remain untouched, hasOfficialCorrige=true)
    const verifiedOfficial = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Définir le Km selon le modèle de Michaelis-Menten.',
      modelAnswer: 'Concentration en substrat pour laquelle v = Vmax / 2.',
      keywords: ['Michaelis', 'Vmax/2'],
      explanation: 'Définition officielle.',
      difficulty: 2,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD1#QROC-official-1',
    });
    await questionService.reviewQuestion(ctx.admin.id, verifiedOfficial.id, { decision: 'approve' });

    // 2. Existing published QCS (must remain untouched, hasOfficialCorrige=true)
    const officialQcs = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCS',
      language: 'fr',
      stem: 'Quelle enzyme catalyse la première étape de la glycolyse ?',
      explanation: 'Hexokinase.',
      difficulty: 1,
      initialStatus: 'in_review',
      options: [
        { label: 'A', optionText: 'Hexokinase', isCorrect: true },
        { label: 'B', optionText: 'Aldolase', isCorrect: false },
      ],
    });
    await questionService.reviewQuestion(ctx.admin.id, officialQcs.id, { decision: 'approve' });

    // 3. Two known misaligned draft QROCs that should be cleared and promoted to sans_corrige
    const misalignedPh = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Calculer le pH final de la solution tampon acétate.',
      modelAnswer: 'Mauvaise réponse copiée depuis un autre exercice.',
      explanation: '',
      difficulty: 3,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD 02 pH#QROC-ex4-q1',
    });

    const misalignedLipides = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Indiquer le nombre de doubles liaisons de l’acide linoléique.',
      modelAnswer: 'Réponse décalée erronée.',
      explanation: '',
      difficulty: 2,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD LIPIDES#QROC-ex1-q3',
    });

    // 4. Genuine unverified diagram-complete in_review QROC (must be promoted to sans_corrige)
    const diagramCompleteUnverified = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Expliquer le rôle du 2,3-bisphosphoglycérate dans la régulation allostérique de l’hémoglobine.',
      modelAnswer: '',
      explanation: '[answer_key_needs_verification] Extrait TD sans corrigé.',
      difficulty: 3,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD3#QROC-ex2-q1',
    });

    // 5. Missing-diagram in_review QROC without imageUrl (MUST stay in_review!)
    const missingDiagramQroc = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Écrire la structure ci-dessous du composé A obtenu après ozonolyse.',
      modelAnswer: '',
      explanation: '[missing_diagram] [answer_key_needs_verification]',
      difficulty: 4,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD3#QROC-ex2-q2',
    });

    // Run idempotent startup reconciliation
    const firstRun = await questionService.reconcilePhase97SansCorrigePromotionOnStartup();
    assert.equal(firstRun.alreadyCompleted, false);
    assert.equal(firstRun.misalignedClearedCount, 2);
    assert.equal(firstRun.promotedCount, 1);
    assert.equal(firstRun.skippedMissingDiagramCount, 1);

    // Second startup pass must be a strict no-op
    const secondRun = await questionService.reconcilePhase97SansCorrigePromotionOnStartup();
    assert.equal(secondRun.alreadyCompleted, true);
    assert.equal(secondRun.promotedCount, 0);

    // Verify misaligned QROCs had model_answer cleared, marker prepended, and were promoted
    const phRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, misalignedPh.id))
      .get();
    assert.ok(phRow);
    assert.equal(phRow.modelAnswer, '');
    assert.ok(phRow.explanation.includes('[answer_key_needs_verification]'));
    assert.equal(phRow.status, 'published');
    assert.equal(phRow.hasOfficialCorrige, false);
    assert.equal(phRow.verifiedBy, SANS_CORRIGE_POOL_USER_ID);

    const lipRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, misalignedLipides.id))
      .get();
    assert.ok(lipRow);
    assert.equal(lipRow.modelAnswer, '');
    assert.equal(lipRow.status, 'published');
    assert.equal(lipRow.hasOfficialCorrige, false);

    // Verify diagram-complete unverified QROC promoted
    const promoRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, diagramCompleteUnverified.id))
      .get();
    assert.ok(promoRow);
    assert.equal(promoRow.status, 'published');
    assert.equal(promoRow.hasOfficialCorrige, false);
    assert.equal(promoRow.verifiedBy, SANS_CORRIGE_POOL_USER_ID);

    // Verify missing-diagram QROC stayed strictly in_review!
    const missingRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, missingDiagramQroc.id))
      .get();
    assert.ok(missingRow);
    assert.equal(missingRow.status, 'in_review');

    // Verify official QROC & QCS untouched
    const officialRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, verifiedOfficial.id))
      .get();
    assert.ok(officialRow);
    assert.equal(officialRow.status, 'published');
    assert.equal(officialRow.hasOfficialCorrige, true);
    assert.equal(officialRow.verifiedBy, ctx.admin.id);

    // Check QROC queue stats & answerKeyStatus filters
    const stats = await questionService.getReviewQueueStats({ questionType: 'QROC' });
    assert.equal(stats.publishedCount, 4);
    assert.equal(stats.publishedOfficialCount, 1);
    assert.equal(stats.publishedSansCorrigeCount, 3);
    assert.equal(stats.inReviewCount, 1);

    const sansCorrigeStaff = await questionService.listQuestionsAndCountsForStaff({
      status: 'published',
      questionType: 'QROC',
      answerKeyStatus: 'sans_corrige',
    });
    assert.equal(sansCorrigeStaff.questions.length, 3);
    assert.ok(sansCorrigeStaff.questions.every((q) => q.hasOfficialCorrige === false));

    const officialStaff = await questionService.listQuestionsAndCountsForStaff({
      status: 'published',
      questionType: 'QROC',
      answerKeyStatus: 'official_only',
    });
    assert.equal(officialStaff.questions.length, 1);
    assert.equal(officialStaff.questions[0]!.id, verifiedOfficial.id);

    // Sentinel user `pool_sans_corrige` must NOT appear in admin user directory or CSV export
    const usersList = await ctx.auth.listUsersForAdmin();
    assert.equal(
      usersList.some((u) => u.id === SANS_CORRIGE_POOL_USER_ID),
      false
    );
    const activityList = await ctx.auth.listUsersWithActivityForAdmin({});
    assert.equal(
      activityList.some((u) => u.id === SANS_CORRIGE_POOL_USER_ID),
      false
    );
    const csvExport = await adminControlService.exportPlatformData(ctx.admin.id, {
      datasets: ['users_summary'],
      format: 'csv',
    });
    assert.equal(csvExport.body.includes(SANS_CORRIGE_POOL_USER_ID), false);
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.7: Practice corrigeFilter & Exam includeSansCorrige default exclusion', async () => {
  const ctx = await setupIsolatedEnv();
  try {
    const questionService = new QuestionService(ctx.conn);
    const practiceService = new PracticeService(ctx.conn);
    const examService = new ExamService(ctx.conn);

    const officialQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Citer un inhibiteur compétitif de la succinate déshydrogénase.',
      modelAnswer: 'Le malonate.',
      explanation: 'Inhibition compétitive classique.',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, officialQ.id, { decision: 'approve' });

    await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Calculer l’énergie libre standard de l’hydrolyse de l’ATP à pH 7.',
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      difficulty: 3,
      initialStatus: 'in_review',
    });
    await questionService.promoteUnverifiedQrocsToSansCorrigePool(ctx.admin.id);

    // Practice pool filtering
    const allPool = await practiceService.listPracticePool(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      corrigeFilter: 'all',
    });
    assert.equal(allPool.totalMatching, 2);

    const officialPool = await practiceService.listPracticePool(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      corrigeFilter: 'official_only',
    });
    assert.equal(officialPool.totalMatching, 1);
    assert.equal(officialPool.questions[0]!.hasOfficialCorrige, true);

    const sansPool = await practiceService.listPracticePool(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      corrigeFilter: 'sans_corrige_only',
    });
    assert.equal(sansPool.totalMatching, 1);
    assert.equal(sansPool.questions[0]!.hasOfficialCorrige, false);

    // Practice attempt respects corrigeFilter
    const attempt = await practiceService.startPracticeAttempt(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      corrigeFilter: 'sans_corrige_only',
      limit: 5,
    });
    assert.equal(attempt.items.length, 1);
    assert.equal(attempt.items[0]!.question.hasOfficialCorrige, false);

    // Exam preview defaults includeSansCorrige=false -> only 1 official QROC
    const previewDefault = await examService.previewRandomExamPool({
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
    });
    assert.equal(previewDefault.totalMatching, 1);

    const previewWithSans = await examService.previewRandomExamPool({
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      includeSansCorrige: true,
    });
    assert.equal(previewWithSans.totalMatching, 2);

    // Random exam start excludes sans_corrige by default
    const examDefault = await examService.startRandomExamAttempt(ctx.student.id, {
      moduleId: ctx.y2Module.id,
      questionCount: 1,
      durationMinutes: 15,
      scoringMode: 'strict',
      questionType: 'QROC',
    });
    assert.equal(examDefault.items.length, 1);
    assert.equal(examDefault.items[0]!.question.hasOfficialCorrige, true);
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.7: AiTutorService grounds in curriculum resources & official examples, caches safely without overwriting model_answer, invalidates on edit, and handles strict errors', async () => {
  const ctx = await setupIsolatedEnv();
  try {
    const questionService = new QuestionService(ctx.conn);

    // Seed an active curriculum resource + document page + 1 official QROC example
    await ctx.conn.db
      .insert(curriculumResources)
      .values({
        id: 'res-phase97-1',
        moduleId: ctx.y2Module.id,
        chapterId: ctx.y2Chapter?.id ?? null,
        resourceKind: 'reference',
        title: 'Cours Polarimétrie & Glucides',
        titleAr: 'درس الاستقطاب الضوئي والسكريات',
        driveFileId: 'drive-res-1',
        originalFilename: 'cours_glucides.pdf',
        curationNote: 'Loi de Biot : alpha = [alpha] * l * c',
        sortOrder: 1,
        isActive: true,
      })
      .run();

    await ctx.conn.db
      .insert(sources)
      .values({
        id: 'src-phase97-1',
        name: 'Cours Officiel Glucides',
        sourceType: 'admin_upload',
        licenseStatus: 'university_authorized',
      })
      .run();

    await ctx.conn.db
      .insert(documents)
      .values({
        id: 'doc-phase97-1',
        moduleId: ctx.y2Module.id,
        chapterId: ctx.y2Chapter?.id ?? null,
        sourceId: 'src-phase97-1',
        title: 'Polycopié Polarimétrie',
        language: 'fr',
        sha256Hash: 'sha256-phase97-doc-1',
        storageKey: 'docs/polycopie-polarimetrie.pdf',
        status: 'published',
        uploadedBy: ctx.admin.id,
      })
      .run();

    await ctx.conn.db
      .insert(documentPages)
      .values({
        id: 'page-phase97-1',
        documentId: 'doc-phase97-1',
        pageNumber: 1,
        extractedText:
          'Le pouvoir rotatoire spécifique dépend du solvant, de la température et de la longueur d’onde (raie D du sodium). Loi de Biot : α = [α] · l · C.',
      })
      .run();

    const officialExample = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Énoncer la loi de Biot en polarimétrie.',
      modelAnswer: 'α = [α] · l · C avec l en dm et C en g/mL.',
      explanation: 'Exemple officiel validé.',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await questionService.reviewQuestion(ctx.admin.id, officialExample.id, { decision: 'approve' });

    const sansCorrigeQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Calculer le pouvoir rotatoire spécifique [α] du saccharose à 20 °C selon la loi de Biot.',
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      difficulty: 3,
      initialStatus: 'in_review',
      sourceQuestionRef: 'TD2#QROC-biot-1',
    });
    await questionService.promoteUnverifiedQrocsToSansCorrigePool(ctx.admin.id);

    // Track calls to mocked interaction runner
    const capturedCalls: Array<{ model: string; system_instruction: string; input: string }> = [];
    const aiTutor = new AiTutorService(ctx.conn.db, async (params) => {
      const textInput =
        typeof params.input === 'string'
          ? params.input
          : params.input
              .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
              .map((p) => p.text)
              .join('\n');
      capturedCalls.push({
        model: params.model,
        system_instruction: params.system_instruction,
        input: textInput,
      });
      return textInput.includes('Tentative')
        ? '### 1. Rappel du cours & Formule applicable\nLoi de Biot\n### 5. Analyse de votre réponse\nCorrect sur les unités.'
        : '### 1. Rappel du cours & Formule applicable\nα = [α]·l·C\n### 3. Réponse finale synthétique\n+66,5°';
    });

    // 1. Canonical solve hits runner and caches ai_solution without touching model_answer
    const firstSolve = await aiTutor.solveQuestion({ questionId: sansCorrigeQ.id });
    assert.equal(firstSolve.cached, false);
    assert.equal(firstSolve.model, AI_TUTOR_MODEL);
    assert.ok(firstSolve.groundedResourcesCount >= 1);
    assert.equal(firstSolve.groundedDocumentsCount, 1);
    assert.equal(firstSolve.groundedExamplesCount, 1);
    assert.equal(capturedCalls.length, 1);
    assert.ok(capturedCalls[0]!.input.includes('Cours Polarimétrie & Glucides'));
    assert.ok(capturedCalls[0]!.input.includes('raie D du sodium'));
    assert.ok(capturedCalls[0]!.input.includes('Énoncer la loi de Biot'));

    const afterCanonicalRow = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, sansCorrigeQ.id))
      .get();
    assert.ok(afterCanonicalRow);
    assert.equal(afterCanonicalRow.modelAnswer, '');
    assert.ok(afterCanonicalRow.aiSolution?.includes('+66,5°'));
    assert.ok(afterCanonicalRow.aiSolutionUpdatedAt);

    // 2. Repeat canonical solve returns cached solution without calling runner
    const secondSolve = await aiTutor.solveQuestion({ questionId: sansCorrigeQ.id });
    assert.equal(secondSolve.cached, true);
    assert.equal(capturedCalls.length, 1);

    // 3. Student attempt evaluation calls runner and does NOT overwrite canonical cache
    const attemptEval = await aiTutor.solveQuestion({
      questionId: sansCorrigeQ.id,
      studentAttempt: 'J ai utilisé l en dm et c en g/mL.',
    });
    assert.equal(attemptEval.cached, false);
    assert.equal(capturedCalls.length, 2);
    assert.ok(attemptEval.solution.includes('Analyse de votre réponse'));

    const rowAfterAttempt = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, sansCorrigeQ.id))
      .get();
    assert.equal(rowAfterAttempt?.aiSolution, afterCanonicalRow.aiSolution);

    // 4. Editing question stem invalidates cached ai_solution
    await questionService.updateQuestion(ctx.admin.id, sansCorrigeQ.id, {
      stem: 'Calculer [α] du glucose à 20 °C selon la loi de Biot.',
    });
    const rowAfterEdit = await ctx.conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, sansCorrigeQ.id))
      .get();
    assert.equal(rowAfterEdit?.aiSolution, null);
    assert.equal(rowAfterEdit?.aiSolutionUpdatedAt, null);

    // 5. Missing GEMINI_API_KEY fails strictly with 503 AI_UNAVAILABLE (no fabricated fallback)
    const prevKey = process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_API_KEY;
    try {
      const strictAiTutor = new AiTutorService(ctx.conn.db);
      await assert.rejects(
        () => strictAiTutor.solveQuestion({ questionId: sansCorrigeQ.id }),
        (err: unknown) => err instanceof AiTutorError && err.statusCode === 503 && err.code === 'AI_UNAVAILABLE'
      );
    } finally {
      if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    }

    // 6. Unpublished question is rejected with 404
    const draftQ = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Question en cours de revue non publiée.',
      modelAnswer: '',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await assert.rejects(
      () => aiTutor.solveQuestion({ questionId: draftQ.id }),
      (err: unknown) => err instanceof AiTutorError && err.statusCode === 404
    );
  } finally {
    await ctx.restore();
  }
});

test('Phase 9.7 HTTP routes enforce permissions, publish sans-corrige, and return strict 503 without GEMINI_API_KEY', async () => {
  const ctx = await setupIsolatedEnv();
  const prevKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  const { app } = await createApiApp(ctx.conn, { skipStartupReconciliation: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'phase97.admin', password: 'AdminPassword12345' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie')?.split(';')[0] ?? '';

    const studentLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'phase97.student', password: 'StudentPassword12345' }),
    });
    assert.equal(studentLogin.status, 200);
    const studentCookie = studentLogin.headers.get('set-cookie')?.split(';')[0] ?? '';

    const qs = new QuestionService(ctx.conn);
    const unverifiedQroc = await qs.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Décrire les liaisons stabilisant la structure tertiaire des protéines.',
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    // Student cannot trigger admin publish-sans-corrige
    const forbiddenPublish = await fetch(`${baseUrl}/api/admin/qroc/publish-sans-corrige`, {
      method: 'POST',
      headers: { Cookie: studentCookie, origin: baseUrl },
    });
    assert.equal(forbiddenPublish.status, 403);

    // Admin can publish sans-corrige
    const okPublish = await fetch(`${baseUrl}/api/admin/qroc/publish-sans-corrige`, {
      method: 'POST',
      headers: { Cookie: adminCookie, origin: baseUrl },
    });
    assert.equal(okPublish.status, 200);
    const pubJson = (await okPublish.json()) as {
      promotedCount: number;
      stats: { publishedSansCorrigeCount: number };
    };
    assert.equal(pubJson.promotedCount, 1);
    assert.equal(pubJson.stats.publishedSansCorrigeCount, 1);

    // Student calling /api/questions/:id/ai-solve without GEMINI_API_KEY gets strict 503
    const solveRes = await fetch(`${baseUrl}/api/questions/${unverifiedQroc.id}/ai-solve`, {
      method: 'POST',
      headers: {
        Cookie: studentCookie,
        'Content-Type': 'application/json',
        origin: baseUrl,
      },
      body: JSON.stringify({}),
    });
    assert.equal(solveRes.status, 503);
    const solveErr = (await solveRes.json()) as { code: string };
    assert.equal(solveErr.code, 'AI_UNAVAILABLE');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    await ctx.restore();
  }
});

test('Phase 9.7 FR and AR i18n message files maintain 100% key parity', () => {
  const fr = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')
  ) as Record<string, unknown>;
  const ar = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')
  ) as Record<string, unknown>;

  function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
    const out: string[] = [];
    for (const [k, v] of Object.entries(obj)) {
      const fullKey = prefix ? `${prefix}.${k}` : k;
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        out.push(...collectKeys(v as Record<string, unknown>, fullKey));
      } else {
        out.push(fullKey);
      }
    }
    return out.sort();
  }

  const frKeys = collectKeys(fr);
  const arKeys = collectKeys(ar);
  assert.deepEqual(frKeys, arKeys);
});
