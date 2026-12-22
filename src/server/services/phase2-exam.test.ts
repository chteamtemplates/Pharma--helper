import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { chapters, modules, questionStats } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { PracticeError, PracticeService } from './practice-service';
import {
  ExamError,
  ExamService,
  selectRandomQuestionsWithDistribution,
} from './exam-service';
import { createApiApp } from '../../../server';

async function setupPhase2Context(initialTimeIso = '2026-11-25T10:00:00.000Z') {
  let currentNowMs = Date.parse(initialTimeIso);
  const nowProvider = () => new Date(currentNowMs);
  const advanceMs = (deltaMs: number) => {
    currentNowMs += deltaMs;
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn.db);
  const questionService = new QuestionService(conn);
  const practiceService = new PracticeService(conn.db);
  const examService = new ExamService(conn.db, nowProvider);

  const pharmacoMod = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.code, 'Y3-PHARMACO-GEN'))
    .get();
  assert.ok(pharmacoMod);

  const modChapters = await conn.db
    .select()
    .from(chapters)
    .where(eq(chapters.moduleId, pharmacoMod.id))
    .all();

  const admeChap = modChapters.find((c) => c.slug === 'pharmacocinetique-adme');
  const receptorsChap = modChapters.find((c) => c.slug === 'recepteurs-pharmacodynamie');
  assert.ok(admeChap);
  assert.ok(receptorsChap);

  return {
    conn,
    auth,
    questionService,
    practiceService,
    examService,
    pharmacoMod,
    admeChap,
    receptorsChap,
    nowProvider,
    advanceMs,
  };
}

async function createAndPublishQuestion(
  questionService: QuestionService,
  actorId: string,
  params: {
    moduleId: string;
    chapterId: string | null;
    questionType: 'QCS' | 'QCM';
    scoringMode?: 'strict' | 'partial';
    difficulty?: number;
    stem: string;
    explanation?: string;
    options: Array<{ label: 'A' | 'B' | 'C' | 'D' | 'E'; optionText: string; isCorrect: boolean }>;
  }
) {
  const created = await questionService.createQuestion(actorId, {
    moduleId: params.moduleId,
    chapterId: params.chapterId,
    questionType: params.questionType,
    scoringMode: params.scoringMode ?? 'strict',
    language: 'fr',
    stem: params.stem,
    explanation: params.explanation ?? `Explanation for ${params.stem}`,
    difficulty: params.difficulty ?? 3,
    initialStatus: 'in_review',
    options: params.options,
  });
  return questionService.reviewQuestion(actorId, created.id, { decision: 'approve' });
}

test('Fixed exam creation validates published questions, rejects duplicates, preserves order, and enforces publish rules', async () => {
  const ctx = await setupPhase2Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'examadmin',
      password: 'ExamAdminPass#2026',
      fullName: 'Exam Admin',
    });

    const q1 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      stem: 'Fixed exam Q1 published',
      options: [
        { label: 'A', optionText: 'Ans A', isCorrect: true },
        { label: 'B', optionText: 'Ans B', isCorrect: false },
      ],
    });
    const q2 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.receptorsChap.id,
      questionType: 'QCM',
      scoringMode: 'partial',
      stem: 'Fixed exam Q2 published',
      options: [
        { label: 'A', optionText: 'Opt A', isCorrect: true },
        { label: 'B', optionText: 'Opt B', isCorrect: true },
        { label: 'C', optionText: 'Opt C', isCorrect: false },
      ],
    });
    const draftQ = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      stem: 'Unpublished draft question should be rejected',
      initialStatus: 'draft',
      options: [
        { label: 'A', optionText: 'A', isCorrect: true },
        { label: 'B', optionText: 'B', isCorrect: false },
      ],
    });

    // Reject unpublished question
    await assert.rejects(
      () =>
        ctx.examService.createExamSet(admin.id, {
          moduleId: ctx.pharmacoMod.id,
          titleFr: 'Examen invalide brouillon',
          titleAr: 'امتحان غير صالح',
          durationMinutes: 45,
          scoringMode: 'strict',
          questionIds: [q1.id, draftQ.id],
        }),
      (err: unknown) => err instanceof ExamError && err.code === 'UNPUBLISHED_OR_MISSING_QUESTION'
    );

    // Reject duplicate question IDs in fixed exam paper
    await assert.rejects(
      () =>
        ctx.examService.createExamSet(admin.id, {
          moduleId: ctx.pharmacoMod.id,
          titleFr: 'Examen doublon',
          titleAr: 'امتحان مكرر',
          durationMinutes: 45,
          scoringMode: 'strict',
          questionIds: [q1.id, q1.id],
        }),
      (err: unknown) => err instanceof ExamError && err.code === 'DUPLICATE_EXAM_QUESTION'
    );

    // Create valid fixed exam set with explicit order [q2, q1]
    const createdSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: null,
      titleFr: 'Examen Pharmacologie S1',
      titleAr: 'امتحان علم الأدوية السداسي 1',
      academicYear: '2025-2026',
      durationMinutes: 60,
      scoringMode: 'partial',
      questionIds: [q2.id, q1.id],
    });
    assert.equal(createdSet.isPublished, false);
    assert.equal(createdSet.questionCount, 2);
    assert.deepEqual(createdSet.questionIds, [q2.id, q1.id]);

    // Student cannot see or start unpublished exam set
    const student = await ctx.auth.registerStudent({
      username: 'stu_fixed',
      password: 'StudentPass#2026',
      fullName: 'Fixed Exam Student',
      studyYear: 3,
      preferredLocale: 'fr',
    });
    assert.equal((await ctx.examService.listExamSets({ includeUnpublished: false })).length, 0);
    await assert.rejects(
      () => ctx.examService.startFixedExamAttempt(student.id, { examSetId: createdSet.id }),
      (err: unknown) => err instanceof ExamError && err.statusCode === 404
    );

    // Publish fixed exam set
    const publishedSet = await ctx.examService.publishExamSet(admin.id, createdSet.id, {
      isPublished: true,
    });
    assert.equal(publishedSet.isPublished, true);

    const started = await ctx.examService.startFixedExamAttempt(student.id, {
      examSetId: createdSet.id,
    });
    assert.equal(started.items.length, 2);
    assert.equal(started.items[0]!.question.id, q2.id);
    assert.equal(started.items[1]!.question.id, q1.id);
    assert.equal(started.attempt.durationMinutes, 60);
    assert.equal(started.attempt.scoringMode, 'partial');
  } finally {
    ctx.conn.close();
  }
});

test('Random question generation respects difficulty distribution and guarantees zero duplicates', async () => {
  // Pure distribution test
  const samplePool = [
    { id: 'e1', difficulty: 1 },
    { id: 'e2', difficulty: 2 },
    { id: 'm1', difficulty: 3 },
    { id: 'm2', difficulty: 3 },
    { id: 'h1', difficulty: 4 },
    { id: 'h2', difficulty: 5 },
    // Intentional duplicate input entry to test defensive deduplication
    { id: 'e1', difficulty: 1 },
  ];

  const selected = selectRandomQuestionsWithDistribution(samplePool, 4, {
    easy: 50,
    medium: 25,
    hard: 25,
  });
  assert.equal(selected.length, 4);
  assert.equal(new Set(selected).size, 4);
  assert.equal(selected.filter((id) => id.startsWith('e')).length, 2);
  assert.equal(selected.filter((id) => id.startsWith('m')).length, 1);
  assert.equal(selected.filter((id) => id.startsWith('h')).length, 1);

  // Shortfall in hard bucket falls back to other buckets without duplicates
  const fallbackSelected = selectRandomQuestionsWithDistribution(samplePool, 5, {
    easy: 0,
    medium: 0,
    hard: 100,
  });
  assert.equal(fallbackSelected.length, 5);
  assert.equal(new Set(fallbackSelected).size, 5);

  // Requesting more than available published questions fails cleanly instead of duplicating
  assert.throws(
    () => selectRandomQuestionsWithDistribution(samplePool, 7, { easy: 34, medium: 33, hard: 33 }),
    (err: unknown) => err instanceof ExamError && err.code === 'INSUFFICIENT_QUESTIONS'
  );

  // Full DB template generation test
  const ctx = await setupPhase2Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'tpladmin',
      password: 'TplAdminPass#2026',
      fullName: 'Template Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'stu_rand',
      password: 'StudentPass#2026',
      fullName: 'Random Student',
      studyYear: 3,
      preferredLocale: 'fr',
    });

    for (let i = 1; i <= 6; i += 1) {
      await createAndPublishQuestion(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: i <= 3 ? ctx.admeChap.id : ctx.receptorsChap.id,
        questionType: i % 2 === 0 ? 'QCM' : 'QCS',
        difficulty: i <= 2 ? 1 : i <= 4 ? 3 : 5,
        stem: `Random exam pool question #${i}`,
        options:
          i % 2 === 0
            ? [
                { label: 'A', optionText: 'A', isCorrect: true },
                { label: 'B', optionText: 'B', isCorrect: true },
                { label: 'C', optionText: 'C', isCorrect: false },
              ]
            : [
                { label: 'A', optionText: 'A', isCorrect: true },
                { label: 'B', optionText: 'B', isCorrect: false },
              ],
      });
    }

    const tpl = await ctx.examService.createExamTemplate(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: null,
      titleFr: 'Concours blanc ADME & Récepteurs',
      titleAr: 'امتحان تجريبي',
      questionCount: 4,
      durationMinutes: 25,
      scoringMode: 'partial',
      questionType: 'all',
      difficultyDistribution: { easy: 50, medium: 25, hard: 25 },
      isPublished: true,
    });

    const attempt = await ctx.examService.startRandomExamAttempt(student.id, { templateId: tpl.id });
    assert.equal(attempt.items.length, 4);
    assert.equal(new Set(attempt.items.map((i) => i.question.id)).size, 4);
    assert.equal(attempt.attempt.durationMinutes, 25);
    assert.equal(attempt.attempt.scoringMode, 'partial');
  } finally {
    ctx.conn.close();
  }
});

test('Server-authoritative timer, autosave, browser refresh recovery, automatic expiration, and idempotent submission', async () => {
  const ctx = await setupPhase2Context('2026-11-25T10:00:00.000Z');
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'timeradmin',
      password: 'TimerAdminPass#2026',
      fullName: 'Timer Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'stu_timer',
      password: 'StudentPass#2026',
      fullName: 'Timer Student',
      studyYear: 3,
      preferredLocale: 'fr',
    });

    const q1 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      stem: 'Timer test Q1 (QCS)',
      explanation: 'Secret Q1 explanation',
      options: [
        { label: 'A', optionText: 'Wrong', isCorrect: false },
        { label: 'B', optionText: 'Right', isCorrect: true },
      ],
    });
    const q2 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.receptorsChap.id,
      questionType: 'QCM',
      scoringMode: 'strict',
      stem: 'Timer test Q2 (QCM partial at exam level)',
      explanation: 'Secret Q2 explanation',
      options: [
        { label: 'A', optionText: 'Correct 1', isCorrect: true },
        { label: 'B', optionText: 'Correct 2', isCorrect: true },
        { label: 'C', optionText: 'Wrong 1', isCorrect: false },
        { label: 'D', optionText: 'Wrong 2', isCorrect: false },
      ],
    });
    const q3 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.receptorsChap.id,
      questionType: 'QCM',
      stem: 'Timer test Q3 (unanswered)',
      explanation: 'Secret Q3 explanation',
      options: [
        { label: 'A', optionText: 'Correct', isCorrect: true },
        { label: 'B', optionText: 'Wrong', isCorrect: false },
      ],
    });

    const examSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      titleFr: 'Examen Chronométré 10 min',
      titleAr: 'امتحان مؤقت 10 دقائق',
      durationMinutes: 10,
      scoringMode: 'partial',
      questionIds: [q1.id, q2.id, q3.id],
    });
    await ctx.examService.publishExamSet(admin.id, examSet.id, { isPublished: true });

    const started = await ctx.examService.startFixedExamAttempt(student.id, { examSetId: examSet.id });
    assert.equal(started.attempt.startedAt, '2026-11-25T10:00:00.000Z');
    assert.equal(started.attempt.deadlineAt, '2026-11-25T10:10:00.000Z');
    assert.equal(started.attempt.remainingSeconds, 600);

    // Answer privacy check BEFORE submission: no correctLabels, no explanation, no isCorrect, no score
    for (const item of started.items) {
      assert.equal(item.correctLabels, undefined);
      assert.equal(item.explanation, undefined);
      assert.equal(item.isCorrect, null);
      assert.equal(item.earnedScore, null);
      for (const opt of item.question.options) {
        assert.equal('isCorrect' in opt, false);
      }
    }

    // PracticeService must reject exam attempt IDs (prevents cross-mode answer leakage)
    await assert.rejects(
      () => ctx.practiceService.getAttemptDetail(student.id, started.attempt.id),
      (err: unknown) => err instanceof PracticeError && err.code === 'ATTEMPT_NOT_FOUND'
    );

    // Advance 3 minutes, autosave Q1 & Q2 + flag Q3, and test client-clock spoofing payloads are ignored
    ctx.advanceMs(3 * 60_000);
    const save1 = await ctx.examService.autosaveExamItem(student.id, started.attempt.id, q1.id, {
      selectedLabels: ['B'],
      isFlagged: false,
      // Malicious client manipulation fields must be ignored by server
      deadlineAt: '2099-01-01T00:00:00.000Z',
      scorePercent: 100,
    });
    assert.equal(save1.remainingSeconds, 420);
    assert.equal(save1.answeredCount, 1);
    assert.equal(save1.flaggedCount, 0);
    assert.equal('correctLabels' in save1, false);
    assert.equal('explanation' in save1, false);

    // Save partial QCM answer on Q2 (1 of 2 correct, 0 wrong => 0.5) and toggle flag on Q3
    await ctx.examService.autosaveExamItem(student.id, started.attempt.id, q2.id, {
      selectedLabels: ['A'],
    });
    await ctx.examService.autosaveExamItem(student.id, started.attempt.id, q3.id, {
      isFlagged: true,
    });

    // Simulate browser refresh recovery after 2 more minutes (total 5 min elapsed)
    ctx.advanceMs(2 * 60_000);
    const recovered = await ctx.examService.getActiveExamAttempt(student.id);
    assert.ok(recovered);
    assert.equal(recovered.attempt.id, started.attempt.id);
    assert.equal(recovered.attempt.deadlineAt, '2026-11-25T10:10:00.000Z'); // unchanged!
    assert.equal(recovered.attempt.remainingSeconds, 300);
    assert.equal(recovered.attempt.answeredCount, 2);
    assert.equal(recovered.attempt.flaggedCount, 1);
    assert.deepEqual(recovered.items[0]!.selectedLabels, ['B']);
    assert.deepEqual(recovered.items[1]!.selectedLabels, ['A']);
    assert.equal(recovered.items[2]!.isFlagged, true);
    assert.equal(recovered.items[2]!.explanation, undefined);

    // Advance past server deadline (total 11 min elapsed > 10 min deadline)
    ctx.advanceMs(6 * 60_000);

    // Late autosave MUST be rejected AND commit automatic expiration of existing answers
    await assert.rejects(
      () =>
        ctx.examService.autosaveExamItem(student.id, started.attempt.id, q3.id, {
          selectedLabels: ['A'],
        }),
      (err: unknown) => err instanceof ExamError && err.code === 'EXAM_DEADLINE_EXPIRED'
    );

    // Fetching detail returns expired attempt with saved Q1 (1.0), saved Q2 (0.5), unanswered Q3 (0.0)
    const expiredResult = await ctx.examService.getExamAttemptDetail(student.id, started.attempt.id);
    assert.equal(expiredResult.attempt.status, 'expired');
    assert.equal(expiredResult.attempt.submittedAt, '2026-11-25T10:10:00.000Z');
    assert.equal(expiredResult.attempt.timeSpentSeconds, 600); // capped at duration
    assert.equal(expiredResult.attempt.correctCount, 1);
    assert.equal(expiredResult.attempt.incorrectCount, 1);
    assert.equal(expiredResult.attempt.unansweredCount, 1);
    assert.equal(expiredResult.attempt.earnedPoints, 1.5);
    assert.equal(expiredResult.attempt.scorePercent, 50); // (1 + 0.5 + 0) / 3 * 100 = 50%

    // Q3 was NOT updated by the rejected late autosave
    assert.deepEqual(expiredResult.items[2]!.selectedLabels, []);
    assert.equal(expiredResult.items[2]!.earnedScore, 0);
    // Explanations and correctLabels are now revealed
    assert.deepEqual(expiredResult.items[0]!.correctLabels, ['B']);
    assert.equal(expiredResult.items[0]!.explanation, 'Secret Q1 explanation');
    assert.equal(expiredResult.chapterBreakdown.length, 2);

    // Idempotent repeated submission must NOT alter score or double-increment question_stats
    const q1StatsBefore = await ctx.conn.db
      .select()
      .from(questionStats)
      .where(eq(questionStats.questionId, q1.id))
      .get();
    assert.equal(q1StatsBefore?.attemptsCount, 1);

    const repeatedSubmit = await ctx.examService.submitExamAttempt(student.id, started.attempt.id);
    assert.equal(repeatedSubmit.attempt.status, 'expired');
    assert.equal(repeatedSubmit.attempt.scorePercent, 50);
    assert.equal(repeatedSubmit.attempt.submittedAt, '2026-11-25T10:10:00.000Z');

    const q1StatsAfter = await ctx.conn.db
      .select()
      .from(questionStats)
      .where(eq(questionStats.questionId, q1.id))
      .get();
    assert.equal(q1StatsAfter?.attemptsCount, 1);
  } finally {
    ctx.conn.close();
  }
});

test('Manual submission, strict vs partial QCM scoring, W=0 partial edge case, and result persistence', async () => {
  const ctx = await setupPhase2Context('2026-11-25T12:00:00.000Z');
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'scoreadmin',
      password: 'ScoreAdminPass#2026',
      fullName: 'Score Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'stu_score',
      password: 'StudentPass#2026',
      fullName: 'Score Student',
      studyYear: 3,
      preferredLocale: 'fr',
    });

    // QCM with W = 0 (all 3 options correct)
    const qAllCorrect = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCM',
      stem: 'All 3 options are correct (W=0)',
      options: [
        { label: 'A', optionText: 'C1', isCorrect: true },
        { label: 'B', optionText: 'C2', isCorrect: true },
        { label: 'C', optionText: 'C3', isCorrect: true },
      ],
    });
    // QCS (must stay strict even in partial-mode exam)
    const qSingle = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      stem: 'QCS inside partial exam',
      options: [
        { label: 'A', optionText: 'Right', isCorrect: true },
        { label: 'B', optionText: 'Wrong', isCorrect: false },
      ],
    });

    // 1) Partial-mode exam
    const partialSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      titleFr: 'Examen Partiel W=0',
      titleAr: 'امتحان جزئي',
      durationMinutes: 30,
      scoringMode: 'partial',
      questionIds: [qAllCorrect.id, qSingle.id],
    });
    await ctx.examService.publishExamSet(admin.id, partialSet.id, { isPublished: true });

    const attPartial = await ctx.examService.startFixedExamAttempt(student.id, {
      examSetId: partialSet.id,
    });
    // Pick 2 of 3 correct (W=0 => 2/3 = 0.666667) + QCS right (1)
    await ctx.examService.autosaveExamItem(student.id, attPartial.attempt.id, qAllCorrect.id, {
      selectedLabels: ['A', 'B'],
    });
    await ctx.examService.autosaveExamItem(student.id, attPartial.attempt.id, qSingle.id, {
      selectedLabels: ['A'],
    });
    ctx.advanceMs(95_000);
    const resPartial = await ctx.examService.submitExamAttempt(student.id, attPartial.attempt.id);
    assert.equal(resPartial.attempt.status, 'submitted');
    assert.equal(resPartial.attempt.timeSpentSeconds, 95);
    assert.equal(resPartial.items[0]!.earnedScore, 0.666667);
    assert.equal(resPartial.items[1]!.earnedScore, 1);
    assert.equal(resPartial.attempt.earnedPoints, 1.666667);
    // (1.666667 / 2) * 100 = 83.3334 (4 decimals stored)
    assert.equal(resPartial.attempt.scorePercent, 83.3334);

    // 2) Strict-mode exam with same questions
    const strictSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      titleFr: 'Examen Strict',
      titleAr: 'امتحان صارم',
      durationMinutes: 30,
      scoringMode: 'strict',
      questionIds: [qAllCorrect.id, qSingle.id],
    });
    await ctx.examService.publishExamSet(admin.id, strictSet.id, { isPublished: true });

    const attStrict = await ctx.examService.startFixedExamAttempt(student.id, {
      examSetId: strictSet.id,
    });
    await ctx.examService.autosaveExamItem(student.id, attStrict.attempt.id, qAllCorrect.id, {
      selectedLabels: ['A', 'B'], // incomplete => 0 in strict mode!
    });
    await ctx.examService.autosaveExamItem(student.id, attStrict.attempt.id, qSingle.id, {
      selectedLabels: ['A'], // 1
    });
    const resStrict = await ctx.examService.submitExamAttempt(student.id, attStrict.attempt.id);
    assert.equal(resStrict.items[0]!.earnedScore, 0);
    assert.equal(resStrict.items[1]!.earnedScore, 1);
    assert.equal(resStrict.attempt.scorePercent, 50);

    // History persistence
    const history = await ctx.examService.listExamHistory(student.id);
    assert.equal(history.length, 2);
    assert.equal(history[0]!.scorePercent, 50);
    assert.equal(history[1]!.scorePercent, 83.3334);
  } finally {
    ctx.conn.close();
  }
});

test('HTTP authorization, attempt ownership protection, and answer privacy over API', async () => {
  const ctx = await setupPhase2Context('2026-11-25T14:00:00.000Z');
  const { app } = await createApiApp(ctx.conn, { nowProvider: ctx.nowProvider });
  const server = app.listen(0);

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const admin = await ctx.auth.claimInitialAdmin({
      username: 'httpadmin',
      password: 'HttpAdminPass#2026',
      fullName: 'HTTP Admin',
    });
    await ctx.auth.registerStudent({
      username: 'http_stu1',
      password: 'StudentPass#2026',
      fullName: 'Student One',
      studyYear: 3,
      preferredLocale: 'fr',
    });
    await ctx.auth.registerStudent({
      username: 'http_stu2',
      password: 'StudentPass#2026',
      fullName: 'Student Two',
      studyYear: 3,
      preferredLocale: 'fr',
    });
    const modUser = await ctx.auth.registerStudent({
      username: 'http_mod',
      password: 'ModPass#2026',
      fullName: 'Moderator',
      studyYear: 3,
      preferredLocale: 'fr',
    });
    await ctx.auth.assignUserRole(admin.id, modUser.id, 'moderator');

    const q1 = await createAndPublishQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      stem: 'HTTP privacy check question',
      explanation: 'Hidden until submission',
      options: [
        { label: 'A', optionText: 'Yes', isCorrect: true },
        { label: 'B', optionText: 'No', isCorrect: false },
      ],
    });

    async function loginAndCookie(username: string, password: string): Promise<string> {
      const res = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ username, password }),
      });
      assert.equal(res.status, 200);
      const setCookie = res.headers.get('set-cookie');
      assert.ok(setCookie);
      return setCookie.split(';')[0]!;
    }

    const adminCookie = await loginAndCookie('httpadmin', 'HttpAdminPass#2026');
    const modCookie = await loginAndCookie('http_mod', 'ModPass#2026');
    const stu1Cookie = await loginAndCookie('http_stu1', 'StudentPass#2026');
    const stu2Cookie = await loginAndCookie('http_stu2', 'StudentPass#2026');

    // Student and moderator cannot access admin exam management routes
    const stuCreateRes = await fetch(`${baseUrl}/api/admin/exam-sets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: stu1Cookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(stuCreateRes.status, 403);

    const modCreateRes = await fetch(`${baseUrl}/api/admin/exam-sets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: modCookie,
      },
      body: JSON.stringify({}),
    });
    assert.equal(modCreateRes.status, 403);

    // Admin creates & publishes an exam set via HTTP
    const createSetRes = await fetch(`${baseUrl}/api/admin/exam-sets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        moduleId: ctx.pharmacoMod.id,
        titleFr: 'Examen HTTP Test',
        titleAr: 'امتحان تجريبي',
        durationMinutes: 15,
        scoringMode: 'strict',
        questionIds: [q1.id],
      }),
    });
    assert.equal(createSetRes.status, 201);
    const { examSet } = (await createSetRes.json()) as { examSet: { id: string } };

    const pubRes = await fetch(`${baseUrl}/api/admin/exam-sets/${examSet.id}/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ isPublished: true }),
    });
    assert.equal(pubRes.status, 200);

    // Student 1 starts exam
    const startRes = await fetch(`${baseUrl}/api/exams/attempts/fixed`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: stu1Cookie,
      },
      body: JSON.stringify({ examSetId: examSet.id }),
    });
    assert.equal(startRes.status, 201);
    const startedRaw = await startRes.text();
    assert.equal(startedRaw.includes('Hidden until submission'), false);
    const startedBody = JSON.parse(startedRaw) as { attempt: { id: string } };

    // Student 2 cannot read, autosave, or submit Student 1's attempt
    const stu2Get = await fetch(`${baseUrl}/api/exams/attempts/${startedBody.attempt.id}`, {
      headers: { Cookie: stu2Cookie },
    });
    assert.equal(stu2Get.status, 404);

    const stu2Save = await fetch(
      `${baseUrl}/api/exams/attempts/${startedBody.attempt.id}/items/${q1.id}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: stu2Cookie,
        },
        body: JSON.stringify({ selectedLabels: ['A'] }),
      }
    );
    assert.equal(stu2Save.status, 404);

    const stu2Submit = await fetch(`${baseUrl}/api/exams/attempts/${startedBody.attempt.id}/submit`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: stu2Cookie },
    });
    assert.equal(stu2Submit.status, 404);

    // Student 1 autosaves and submits
    const saveRes = await fetch(
      `${baseUrl}/api/exams/attempts/${startedBody.attempt.id}/items/${q1.id}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Cookie: stu1Cookie,
        },
        body: JSON.stringify({ selectedLabels: ['A'] }),
      }
    );
    assert.equal(saveRes.status, 200);

    const submitRes = await fetch(`${baseUrl}/api/exams/attempts/${startedBody.attempt.id}/submit`, {
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: stu1Cookie },
    });
    assert.equal(submitRes.status, 200);
    const submitData = (await submitRes.json()) as {
      attempt: { scorePercent: number; status: string };
      items: Array<{ explanation: string; correctLabels: string[] }>;
    };
    assert.equal(submitData.attempt.status, 'submitted');
    assert.equal(submitData.attempt.scorePercent, 100);
    assert.equal(submitData.items[0]!.explanation, 'Hidden until submission');
    assert.deepEqual(submitData.items[0]!.correctLabels, ['A']);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.conn.close();
  }
});
