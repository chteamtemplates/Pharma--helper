import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { chapters, modules, questionOptions, questions } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionError, QuestionService } from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { FlashcardService } from './flashcard-service';
import { RetentionService } from './retention-service';
import { hasMissingDiagramMarker, stripMissingDiagramMarker } from '../../lib/questionDiagramHelpers';

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function setupIsolatedDiagramEnv() {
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
    username: 'diag.admin',
    fullName: 'Diagram Admin',
    password: 'AdminPassword12345',
  });
  const student = await auth.registerStudent({
    username: 'diag.student',
    fullName: 'Diagram Student',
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

  return { conn, admin, student, y2Module, y2Chapter: y2Chapter ?? null, restore };
}

test('Phase 9.2 reconciliation quarantines missing-diagram questions, strips trailing R : cues, blocks publish until image attached, and serves imageUrl in Practice/Exam/Revision', async () => {
  const ctx = await setupIsolatedDiagramEnv();
  try {
    const questionService = new QuestionService(ctx.conn);
    const practiceService = new PracticeService(ctx.conn.db);
    const examService = new ExamService(ctx.conn.db);
    const flashcardService = new FlashcardService(ctx.conn.db);
    const retentionService = new RetentionService(ctx.conn.db, flashcardService);

    // 1. Insert a legacy published diagram-dependent question with a trailing "R :" cue on option E
    const legacyDiag = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCM',
      language: 'fr',
      stem: 'Concernant la molécule ci-dessous, indiquez-la (les) proposition(s) exacte(s) :',
      explanation: 'Source Biochimie glucides',
      difficulty: 3,
      initialStatus: 'in_review',
      options: [
        { label: 'A', optionText: 'C’est un disaccharide réducteur', isCorrect: true },
        { label: 'B', optionText: 'Contient une liaison alpha(1-4)', isCorrect: false },
        { label: 'C', optionText: 'Formé de galactose et glucose', isCorrect: true },
        { label: 'D', optionText: 'Hydrolysé par la sucrase', isCorrect: false },
        { label: 'E', optionText: 'lactose R :', isCorrect: false },
      ],
    });
    // Simulate legacy pre-Phase-9.2 published row with raw trailing "R :" and no [missing_diagram] marker
    await ctx.conn.db
      .update(questions)
      .set({
        status: 'published',
        verifiedBy: ctx.admin.id,
        verifiedAt: new Date().toISOString(),
        explanation: 'Source Biochimie glucides',
      })
      .where(eq(questions.id, legacyDiag.id))
      .run();
    const optE = legacyDiag.options.find((o) => o.label === 'E')!;
    await ctx.conn.db
      .update(questionOptions)
      .set({ optionText: 'lactose R :' })
      .where(eq(questionOptions.id, optE.id))
      .run();

    // 2. Create a valid published non-diagram question with "propositions ci-dessous" (must NOT be quarantined)
    const cleanTextOnly = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCS',
      language: 'fr',
      stem: 'Parmi les propositions ci-dessous concernant l’ATP, laquelle est exacte ?',
      explanation: 'Hydrolyse exergonique.',
      difficulty: 2,
      initialStatus: 'in_review',
      options: [
        { label: 'A', optionText: 'Contient deux liaisons phosphoanhydrides riches en énergie', isCorrect: true },
        { label: 'B', optionText: 'Est synthétisé uniquement dans le noyau', isCorrect: false },
        { label: 'C', optionText: 'Est un acide aminé essentiel', isCorrect: false },
      ],
    });
    await questionService.reviewQuestion(ctx.admin.id, cleanTextOnly.id, { decision: 'approve' });

    // 3. Create another ready-to-publish in_review non-diagram question for bulkPublish test
    const readyNonDiag = await questionService.createQuestion(ctx.admin.id, {
      moduleId: ctx.y2Module.id,
      chapterId: ctx.y2Chapter?.id ?? null,
      questionType: 'QCS',
      language: 'fr',
      stem: 'Quelle enzyme catalyse la phosphorylation du glucose en glucose-6-phosphate ?',
      explanation: 'Première étape de la glycolyse.',
      difficulty: 2,
      initialStatus: 'in_review',
      options: [
        { label: 'A', optionText: 'Hexokinase', isCorrect: true },
        { label: 'B', optionText: 'Pyruvate kinase', isCorrect: false },
        { label: 'C', optionText: 'Aldolase', isCorrect: false },
      ],
    });

    // 4. Run Phase 9.2 startup reconciliation
    const cleanup = await questionService.reconcileMissingDiagramsAndTrailingOptionCues(ctx.admin.id);
    assert.equal(cleanup.quarantinedFromPublished, 1);
    assert.equal(cleanup.trailingOptionCuesCleaned, 1);

    // Idempotent second pass
    const cleanup2 = await questionService.reconcileMissingDiagramsAndTrailingOptionCues(ctx.admin.id);
    assert.equal(cleanup2.quarantinedFromPublished, 0);
    assert.equal(cleanup2.trailingOptionCuesCleaned, 0);
    assert.equal(cleanup2.totalMissingDiagramInReview, 1);

    const quarantined = await questionService.getStaffQuestionById(legacyDiag.id);
    assert.equal(quarantined.status, 'in_review');
    assert.equal(quarantined.verifiedBy, null);
    assert.equal(quarantined.verifiedAt, null);
    assert.equal(hasMissingDiagramMarker(quarantined.explanation), true);
    assert.equal(quarantined.options.find((o) => o.label === 'E')?.optionText, 'lactose');

    const untouchedTextOnly = await questionService.getStaffQuestionById(cleanTextOnly.id);
    assert.equal(untouchedTextOnly.status, 'published');

    // 5. Filter by missing_diagram & verify publish block
    const filteredMissing = await questionService.listQuestionsAndCountsForStaff({
      status: 'in_review',
      answerKeyStatus: 'missing_diagram',
    });
    assert.equal(filteredMissing.questions.some((q) => q.id === legacyDiag.id), true);
    assert.equal(filteredMissing.filteredCounts.missingDiagram, 1);
    assert.equal(filteredMissing.filteredCounts.verified, 1); // Only readyNonDiag!

    await assert.rejects(
      () => questionService.reviewQuestion(ctx.admin.id, legacyDiag.id, { decision: 'approve' }),
      (err: unknown) => err instanceof QuestionError && err.code === 'MISSING_DIAGRAM'
    );

    const bulkRes = await questionService.bulkPublishVerifiedQuestions(ctx.admin.id, {
      questionType: 'QCM_QCS',
    });
    assert.equal(bulkRes.publishedCount, 1);
    assert.equal(bulkRes.blockedMissingDiagramCount, 1);
    assert.equal((await questionService.getStaffQuestionById(readyNonDiag.id)).status, 'published');
    assert.equal((await questionService.getStaffQuestionById(legacyDiag.id)).status, 'in_review');

    // 6. Reject unsafe SVG/XSS image URL
    await assert.rejects(
      () =>
        questionService.updateQuestion(ctx.admin.id, legacyDiag.id, {
          imageUrl: 'data:image/svg+xml;base64,PHN2Zz4=',
        }),
      (err: unknown) => err instanceof QuestionError && err.code === 'INVALID_IMAGE_URL'
    );

    // 7. Attach safe PNG image -> clears [missing_diagram], allows publish
    const updatedWithImage = await questionService.updateQuestion(ctx.admin.id, legacyDiag.id, {
      imageUrl: TINY_PNG_DATA_URL,
      explanation: stripMissingDiagramMarker(quarantined.explanation),
    });
    assert.equal(updatedWithImage.imageUrl, TINY_PNG_DATA_URL);
    assert.equal(hasMissingDiagramMarker(updatedWithImage.explanation), false);

    const publishedWithImage = await questionService.reviewQuestion(ctx.admin.id, legacyDiag.id, {
      decision: 'approve',
    });
    assert.equal(publishedWithImage.status, 'published');

    // 8. Verify imageUrl flows to Practice, Mistakes, Revision, and Exam Simulator
    const pracSession = await practiceService.startPracticeAttempt(ctx.student.id, {
      questionIds: [legacyDiag.id],
    });
    assert.equal(pracSession.items[0]?.question.imageUrl, TINY_PNG_DATA_URL);

    // Submit wrong option in Practice -> creates mistake entry -> check imageUrl in listMistakes & Revision
    await practiceService.submitPracticeAnswer(ctx.student.id, pracSession.attempt.id, {
      questionId: legacyDiag.id,
      selectedLabels: ['B'],
    });
    const mistakes = await retentionService.listMistakes(ctx.student.id, { status: 'all' });
    assert.equal(mistakes.entries[0]?.question.imageUrl, TINY_PNG_DATA_URL);

    const revSession = await retentionService.createRevisionSession(ctx.student.id, 2, {
      durationMinutes: 10,
    });
    const revQuestionItem = revSession.items.find((i) => i.question?.id === legacyDiag.id);
    assert.equal(revQuestionItem?.question?.imageUrl, TINY_PNG_DATA_URL);

    const examSet = await examService.createExamSet(ctx.admin.id, {
      titleFr: 'Examen Biochimie Diagramme',
      titleAr: 'امتحان الكيمياء الحيوية',
      moduleId: ctx.y2Module.id,
      studyYear: 2,
      durationMinutes: 15,
      scoringMode: 'strict',
      questionIds: [legacyDiag.id],
    });
    await examService.publishExamSet(ctx.admin.id, examSet.id, { isPublished: true });
    const examAttempt = await examService.startFixedExamAttempt(ctx.student.id, {
      examSetId: examSet.id,
    });
    assert.equal(examAttempt.items[0]?.question.imageUrl, TINY_PNG_DATA_URL);

    // 9. Removing imageUrl from a published diagram-dependent question auto-demotes back to in_review
    const demoted = await questionService.updateQuestion(ctx.admin.id, legacyDiag.id, {
      imageUrl: null,
    });
    assert.equal(demoted.imageUrl, null);
    assert.equal(demoted.status, 'in_review');
    assert.equal(hasMissingDiagramMarker(demoted.explanation), true);
  } finally {
    await ctx.restore();
  }
});
