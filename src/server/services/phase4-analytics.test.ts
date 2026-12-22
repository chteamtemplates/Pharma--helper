import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { chapters, modules } from '../db/schema';
import { AuthService } from './auth-service';
import { CurriculumService } from './curriculum-service';
import { QuestionService } from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { FlashcardService } from './flashcard-service';
import { RetentionService } from './retention-service';
import { AnalyticsError, AnalyticsService } from './analytics-service';
import {
  classifyReadinessBand,
  computeAccuracyMetrics,
  computeBetaPosterior,
  computeModuleReadiness,
  deduplicateAnswerEvents,
  getIsoWeekInfo,
  toLocalDateKey,
  validateIanaTimeZone,
} from './analytics-math';
import { createApiApp } from '../../../server';

async function setupPhase4Context(initialTimeIso = '2026-11-25T10:00:00.000Z') {
  let currentNowMs = Date.parse(initialTimeIso);
  const nowProvider = () => new Date(currentNowMs);
  const setNowIso = (iso: string) => {
    currentNowMs = Date.parse(iso);
  };
  const advanceMs = (deltaMs: number) => {
    currentNowMs += deltaMs;
  };

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn.db);
  const curriculumService = new CurriculumService(conn);
  const questionService = new QuestionService(conn);
  const practiceService = new PracticeService(conn.db, nowProvider);
  const examService = new ExamService(conn.db, nowProvider);
  const flashcardService = new FlashcardService(conn.db, nowProvider);
  const retentionService = new RetentionService(conn.db, flashcardService, nowProvider);
  const analyticsService = new AnalyticsService(conn.db, nowProvider);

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
    curriculumService,
    questionService,
    practiceService,
    examService,
    flashcardService,
    retentionService,
    analyticsService,
    pharmacoMod,
    admeChap,
    receptorsChap,
    nowProvider,
    setNowIso,
    advanceMs,
  };
}

async function createPublishedQ(
  questionService: QuestionService,
  actorId: string,
  params: {
    moduleId: string;
    chapterId: string | null;
    questionType?: 'QCS' | 'QCM';
    scoringMode?: 'strict' | 'partial';
    difficulty?: number;
    stem: string;
    options?: Array<{ label: 'A' | 'B' | 'C' | 'D'; optionText: string; isCorrect: boolean }>;
  }
) {
  const created = await questionService.createQuestion(actorId, {
    moduleId: params.moduleId,
    chapterId: params.chapterId,
    questionType: params.questionType ?? 'QCS',
    scoringMode: params.scoringMode ?? 'strict',
    language: 'fr',
    stem: params.stem,
    explanation: `Explication: ${params.stem}`,
    difficulty: params.difficulty ?? 2,
    options:
      params.options ?? [
        { label: 'A', optionText: 'Option A', isCorrect: true },
        { label: 'B', optionText: 'Option B', isCorrect: false },
        { label: 'C', optionText: 'Option C', isCorrect: false },
        { label: 'D', optionText: 'Option D', isCorrect: false },
      ],
  });
  return questionService.reviewQuestion(actorId, created.id, { decision: 'approve' });
}

test('analytics-math: untouched chapter keeps Beta(1,1) internally (50%) while contributing 0% to readiness', () => {
  const untouched = computeBetaPosterior([]);
  assert.equal(untouched.alpha, 1);
  assert.equal(untouched.beta, 1);
  assert.equal(untouched.masteryEstimate, 0.5);

  const readiness = computeModuleReadiness({
    totalPublishedQuestions: 10,
    distinctPublishedAnswered: 5,
    totalAnswerAttempts: 5,
    buckets: [
      {
        chapterId: 'chap-1',
        chapterTitleFr: 'Practiced',
        chapterTitleAr: 'متدرب',
        isVirtualUnassigned: false,
        publishedQuestionsCount: 5,
        distinctPublishedAnswered: 5,
        totalAnswerAttempts: 5,
        alpha: 6, // 5/5 correct
        beta: 1,
      },
      {
        chapterId: 'chap-2',
        chapterTitleFr: 'Untouched',
        chapterTitleAr: 'غير ممارس',
        isVirtualUnassigned: false,
        publishedQuestionsCount: 5,
        distinctPublishedAnswered: 0,
        totalAnswerAttempts: 0,
        alpha: 1,
        beta: 1,
      },
    ],
    finishedExamScorePercents: [],
  });

  const practicedBucket = readiness.buckets.find((b) => b.chapterId === 'chap-1')!;
  const untouchedBucket = readiness.buckets.find((b) => b.chapterId === 'chap-2')!;

  assert.equal(practicedBucket.isEvaluated, true);
  assert.equal(practicedBucket.posteriorMasteryPercent, 85.71);
  assert.equal(practicedBucket.readinessContributionPercent, 85.71);
  assert.equal(practicedBucket.lowConfidence, false);

  // Untouched keeps internal 50% posterior, contributes 0% to readiness, and is marked not evaluated
  assert.equal(untouchedBucket.isEvaluated, false);
  assert.equal(untouchedBucket.posteriorMasteryPercent, 50);
  assert.equal(untouchedBucket.readinessContributionPercent, 0);
  assert.equal(untouchedBucket.lowConfidence, true);

  // Average of 85.71% and 0% = 42.855 -> 42.86%
  assert.equal(readiness.chapterMasteryPercent, 42.86);
  // Coverage = 5/10 = 50%
  assert.equal(readiness.questionCoveragePercent, 50);
  // No exam weights: 50/70 * 0.42855 + 20/70 * 0.50 = 0.44896 -> 44.9%
  assert.equal(readiness.weightsApplied.examPercent, 0);
  assert.ok(Math.abs(readiness.weightsApplied.masteryPercent - 71.4286) < 0.001);
  assert.ok(Math.abs(readiness.weightsApplied.coveragePercent - 28.5714) < 0.001);
  assert.equal(readiness.readinessPercent, 44.9);
  assert.equal(readiness.band, 'needs_work');
});

test('analytics-math: readiness with exams (50/20/30), no_content, zero activity, and threshold bands', () => {
  const noContent = computeModuleReadiness({
    totalPublishedQuestions: 0,
    distinctPublishedAnswered: 0,
    totalAnswerAttempts: 0,
    buckets: [],
    finishedExamScorePercents: [],
  });
  assert.equal(noContent.band, 'no_content');
  assert.equal(noContent.readinessPercent, null);

  const zeroActivity = computeModuleReadiness({
    totalPublishedQuestions: 12,
    distinctPublishedAnswered: 0,
    totalAnswerAttempts: 0,
    buckets: [
      {
        chapterId: 'c1',
        chapterTitleFr: 'C1',
        chapterTitleAr: 'C1',
        isVirtualUnassigned: false,
        publishedQuestionsCount: 12,
        distinctPublishedAnswered: 0,
        totalAnswerAttempts: 0,
        alpha: 1,
        beta: 1,
      },
    ],
    finishedExamScorePercents: [],
  });
  assert.equal(zeroActivity.readinessPercent, 0);
  assert.equal(zeroActivity.band, 'needs_work');
  assert.equal(zeroActivity.lowConfidence, true);

  const withExam = computeModuleReadiness({
    totalPublishedQuestions: 10,
    distinctPublishedAnswered: 10,
    totalAnswerAttempts: 12,
    buckets: [
      {
        chapterId: 'c1',
        chapterTitleFr: 'C1',
        chapterTitleAr: 'C1',
        isVirtualUnassigned: false,
        publishedQuestionsCount: 10,
        distinctPublishedAnswered: 10,
        totalAnswerAttempts: 12,
        alpha: 10,
        beta: 2, // 10/12 = 83.33%
      },
    ],
    finishedExamScorePercents: [75, 85], // mean 80%
  });
  // 0.50 * 83.33% + 0.20 * 100% + 0.30 * 80% = 41.665 + 20 + 24 = 85.67%
  assert.equal(withExam.hasExamData, true);
  assert.equal(withExam.lowConfidence, false);
  assert.deepEqual(withExam.weightsApplied, { masteryPercent: 50, coveragePercent: 20, examPercent: 30 });
  assert.equal(withExam.examPerformancePercent, 80);
  assert.equal(withExam.readinessPercent, 85.67);
  assert.equal(withExam.band, 'ready');

  assert.equal(classifyReadinessBand(49.99), 'needs_work');
  assert.equal(classifyReadinessBand(50), 'developing');
  assert.equal(classifyReadinessBand(74.99), 'developing');
  assert.equal(classifyReadinessBand(75), 'ready');
});

test('analytics-math: partial-credit accuracy AVG(earned_score)*100, fullCreditRate, and eventKey deduplication', () => {
  const deduped = deduplicateAnswerEvents([
    {
      eventKey: 'att:1',
      source: 'practice',
      questionId: 'q1',
      moduleId: 'm1',
      chapterId: 'c1',
      earnedScore: 1,
      isCorrect: true,
      answeredAt: '2026-11-25T10:00:00.000Z',
    },
    {
      // duplicate key must be dropped
      eventKey: 'att:1',
      source: 'practice',
      questionId: 'q1',
      moduleId: 'm1',
      chapterId: 'c1',
      earnedScore: 1,
      isCorrect: true,
      answeredAt: '2026-11-25T10:00:00.000Z',
    },
    {
      eventKey: 'att:2',
      source: 'practice',
      questionId: 'q2',
      moduleId: 'm1',
      chapterId: 'c1',
      earnedScore: 0.5,
      isCorrect: false,
      answeredAt: '2026-11-25T10:05:00.000Z',
    },
    {
      eventKey: 'rev:1',
      source: 'revision',
      questionId: 'q1', // repeated distinct question
      moduleId: 'm1',
      chapterId: 'c1',
      earnedScore: 0,
      isCorrect: false,
      answeredAt: '2026-11-25T10:10:00.000Z',
    },
  ]);

  assert.equal(deduped.length, 3);
  const acc = computeAccuracyMetrics(deduped);
  assert.equal(acc.totalAnswerAttempts, 3);
  assert.equal(acc.distinctQuestionsAnswered, 2);
  // (1 + 0.5 + 0) / 3 = 0.5 -> 50%
  assert.equal(acc.overallAccuracyPercent, 50);
  // 1/3 full credit -> 33.33%
  assert.equal(acc.fullCreditRatePercent, 33.33);
  assert.equal(acc.fullCreditCount, 1);
  assert.equal(acc.partialCreditCount, 1);
  assert.equal(acc.zeroCreditCount, 1);
});

test('analytics-math: IANA timezone validation, local date conversion, DST, and ISO Monday-Sunday week', () => {
  assert.equal(validateIanaTimeZone('Africa/Algiers'), 'Africa/Algiers');
  assert.equal(validateIanaTimeZone('America/New_York'), 'America/New_York');
  assert.equal(validateIanaTimeZone('UTC'), 'UTC');
  assert.equal(validateIanaTimeZone('CET'), null);
  assert.equal(validateIanaTimeZone('+01:00'), null);
  assert.equal(validateIanaTimeZone('Invalid/Zone'), null);

  // 2026-11-25T23:30:00Z is already 2026-11-26 in Africa/Algiers (UTC+1)
  assert.equal(toLocalDateKey('2026-11-25T23:30:00.000Z', 'Africa/Algiers'), '2026-11-26');
  assert.equal(toLocalDateKey('2026-11-25T23:30:00.000Z', 'UTC'), '2026-11-25');

  // DST jump day in New York: 2026-03-08 switches EST (-05) to EDT (-04) at 07:00 UTC
  assert.equal(toLocalDateKey('2026-03-08T04:30:00.000Z', 'America/New_York'), '2026-03-07');
  assert.equal(toLocalDateKey('2026-03-08T05:30:00.000Z', 'America/New_York'), '2026-03-08');
  assert.equal(toLocalDateKey('2026-03-09T03:30:00.000Z', 'America/New_York'), '2026-03-08');

  // ISO week Monday-Sunday check: 2026-11-25 is Wednesday -> Monday 2026-11-23 .. Sunday 2026-11-29
  const wk = getIsoWeekInfo('2026-11-25');
  assert.equal(wk.weekStartDate, '2026-11-23');
  assert.equal(wk.weekEndDate, '2026-11-29');
  assert.equal(wk.isoWeek, '2026-W48');
});

test('AnalyticsService: empty dataset, confidence thresholds, unchaptered virtual bucket, and module-level fallback', async () => {
  const ctx = await setupPhase4Context('2026-11-25T10:00:00.000Z');
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'admin1',
      password: 'AdminPassword123',
      fullName: 'Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'student_empty',
      password: 'StudentPassword123',
      fullName: 'Empty Student',
      studyYear: 3,
    });

    // Create a module with NO chapter records and 1 published question
    const noChapMod = await ctx.curriculumService.createModule(admin.id, {
      code: 'Y3-NOCHAP',
      studyYear: 3,
      semester: 1,
      titleFr: 'Module sans chapitres',
      titleAr: 'مقياس بدون فصول',
      descriptionFr: 'Desc',
      descriptionAr: 'وصف',
      coefficient: 1,
    });
    const qNoChap = await createPublishedQ(ctx.questionService, admin.id, {
      moduleId: noChapMod.id,
      chapterId: null,
      stem: 'Question without chapter record',
    });

    // Also create an unchaptered published question inside pharmacoMod (which HAS chapters)
    const qUnassigned = await createPublishedQ(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: null,
      stem: 'Unassigned question in Pharmaco',
    });

    // Empty student analytics check
    const emptyDto = await ctx.analyticsService.getStudentAnalytics(student.id, {
      timeZone: 'Africa/Algiers',
      windowDays: 30,
    });
    assert.equal(emptyDto.timezone.iana, 'Africa/Algiers');
    assert.equal(emptyDto.timezone.source, 'query');
    assert.equal(emptyDto.overview.overallAccuracyPercent, null);
    assert.equal(emptyDto.overview.fullCreditRatePercent, null);
    assert.equal(emptyDto.overview.totalAnswerAttempts, 0);
    assert.equal(emptyDto.overview.examSummary.finishedExamsCount, 0);
    assert.equal(emptyDto.scoreTrends.dailySeries.length, 30);
    assert.equal(emptyDto.scoreTrends.weeklySeries.length, 8);

    const pharmacoEmpty = emptyDto.moduleReadiness.find((m) => m.moduleId === ctx.pharmacoMod.id)!;
    assert.equal(pharmacoEmpty.readinessPercent, 0);
    assert.equal(pharmacoEmpty.band, 'needs_work');
    assert.equal(pharmacoEmpty.lowConfidence, true);
    // Virtual Unassigned Questions bucket must be included alongside active published-content chapters
    const virtualBucket = pharmacoEmpty.buckets.find((b) => b.isVirtualUnassigned);
    assert.ok(virtualBucket);
    assert.equal(virtualBucket.chapterTitleFr, 'Unassigned Questions');
    assert.equal(virtualBucket.isEvaluated, false);
    assert.equal(virtualBucket.readinessContributionPercent, 0);

    // Answer qNoChap and qUnassigned, plus repeat qUnassigned 12 times in separate sessions
    // to verify N_mod = 10 uses distinct question IDs (still 1 distinct < 10 -> lowConfidence = true)
    const att1 = await ctx.practiceService.startPracticeAttempt(student.id, {
      questionIds: [qNoChap.id, qUnassigned.id],
      filter: 'all',
      limit: 2,
    });
    await ctx.practiceService.submitPracticeAnswer(student.id, att1.attempt.id, {
      questionId: qNoChap.id,
      selectedLabels: ['A'],
    });
    await ctx.practiceService.submitPracticeAnswer(student.id, att1.attempt.id, {
      questionId: qUnassigned.id,
      selectedLabels: ['A'],
    });
    await ctx.practiceService.finishAttempt(student.id, att1.attempt.id);

    for (let i = 0; i < 10; i += 1) {
      const rep = await ctx.practiceService.startPracticeAttempt(student.id, {
        questionIds: [qUnassigned.id],
        filter: 'all',
        limit: 1,
      });
      await ctx.practiceService.submitPracticeAnswer(student.id, rep.attempt.id, {
        questionId: qUnassigned.id,
        selectedLabels: ['A'],
      });
      await ctx.practiceService.finishAttempt(student.id, rep.attempt.id);
    }

    const populatedDto = await ctx.analyticsService.getStudentAnalytics(student.id, {
      timeZone: 'Africa/Algiers',
    });
    const noChapReadiness = populatedDto.moduleReadiness.find((m) => m.moduleId === noChapMod.id)!;
    assert.equal(noChapReadiness.usedModuleLevelFallback, true);
    assert.equal(noChapReadiness.distinctPublishedAnswered, 1);
    // Beta(1+1, 1+0) = 2/3 = 66.67%
    assert.equal(noChapReadiness.chapterMasteryPercent, 66.67);
    assert.equal(noChapReadiness.lowConfidence, true);

    const pharmacoAfter = populatedDto.moduleReadiness.find((m) => m.moduleId === ctx.pharmacoMod.id)!;
    assert.equal(pharmacoAfter.distinctPublishedAnswered, 1);
    assert.equal(pharmacoAfter.totalAnswerAttempts, 11);
    assert.equal(pharmacoAfter.lowConfidence, true); // 1 distinct < 10 even though 11 attempts!
    assert.equal(pharmacoAfter.questionCoveragePercent, 100);
  } finally {
    ctx.conn.close();
  }
});

test('AnalyticsService: practice + exam + revision + mistake_retry_logs, unanswered exam items, timezone boundaries & isolation', async () => {
  const ctx = await setupPhase4Context('2026-11-25T23:30:00.000Z'); // 2026-11-26 00:30 in Africa/Algiers
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'admin2',
      password: 'AdminPassword123',
      fullName: 'Admin',
    });
    const studentA = await ctx.auth.registerStudent({
      username: 'student_a',
      password: 'StudentPassword123',
      fullName: 'Student A',
      studyYear: 3,
    });
    const studentB = await ctx.auth.registerStudent({
      username: 'student_b',
      password: 'StudentPassword123',
      fullName: 'Student B',
      studyYear: 3,
    });

    // Create 5 distinct published questions in admeChap (meets N_ch = 5)
    const qs = [
      await createPublishedQ(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: ctx.admeChap.id,
        questionType: 'QCM',
        scoringMode: 'partial',
        stem: 'QCM Partial ADME 1',
        options: [
          { label: 'A', optionText: 'C1', isCorrect: true },
          { label: 'B', optionText: 'C2', isCorrect: true },
          { label: 'C', optionText: 'W1', isCorrect: false },
          { label: 'D', optionText: 'W2', isCorrect: false },
        ],
      }),
      await createPublishedQ(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: ctx.admeChap.id,
        stem: 'QCS ADME 2',
      }),
      await createPublishedQ(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: ctx.admeChap.id,
        stem: 'QCS ADME 3',
      }),
      await createPublishedQ(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: ctx.admeChap.id,
        stem: 'QCS ADME 4',
      }),
      await createPublishedQ(ctx.questionService, admin.id, {
        moduleId: ctx.pharmacoMod.id,
        chapterId: ctx.admeChap.id,
        stem: 'QCS ADME 5',
      }),
    ];

    // Practice attempt: Q0 gets 0.5 partial credit (select A only out of A,B), Q1 gets 0 (select B), Q2 gets 1 (select A)
    const pAtt = await ctx.practiceService.startPracticeAttempt(studentA.id, {
      questionIds: [qs[0].id, qs[1].id, qs[2].id],
      filter: 'all',
      limit: 3,
    });
    await ctx.practiceService.submitPracticeAnswer(studentA.id, pAtt.attempt.id, {
      questionId: qs[0].id,
      selectedLabels: ['A'],
    });
    await ctx.practiceService.submitPracticeAnswer(studentA.id, pAtt.attempt.id, {
      questionId: qs[1].id,
      selectedLabels: ['B'],
    });
    await ctx.practiceService.submitPracticeAnswer(studentA.id, pAtt.attempt.id, {
      questionId: qs[2].id,
      selectedLabels: ['A'],
    });
    await ctx.practiceService.finishAttempt(studentA.id, pAtt.attempt.id);

    // Mistake retry logged in mistake_retry_logs for Q1 (answered correctly on retry -> +1)
    ctx.advanceMs(5 * 60_000);
    await ctx.retentionService.retryMistakeQuestion(studentA.id, qs[1].id, {
      selectedLabels: ['A'],
    });

    // Fixed Exam with Q3 (answered right) and Q4 (left UNANSWERED)
    const examSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      titleFr: 'Examen ADME',
      titleAr: 'امتحان ADME',
      durationMinutes: 30,
      scoringMode: 'strict',
      questionIds: [qs[3].id, qs[4].id],
    });
    await ctx.examService.publishExamSet(admin.id, examSet.id, { isPublished: true });
    ctx.advanceMs(60_000);
    const eAtt = await ctx.examService.startFixedExamAttempt(studentA.id, { examSetId: examSet.id });
    ctx.advanceMs(120_000); // 2 minutes spent
    await ctx.examService.autosaveExamItem(studentA.id, eAtt.attempt.id, qs[3].id, {
      selectedLabels: ['A'],
      isFlagged: false,
    });
    // Intentionally leave qs[4] unanswered!
    await ctx.examService.submitExamAttempt(studentA.id, eAtt.attempt.id);

    // Also start an abandoned in_progress exam for studentA -> must NOT count toward exam readiness or finished stats
    const abandoned = await ctx.examService.startFixedExamAttempt(studentA.id, { examSetId: examSet.id });
    await ctx.examService.autosaveExamItem(studentA.id, abandoned.attempt.id, qs[3].id, {
      selectedLabels: ['B'],
      isFlagged: false,
    });

    // Student A answers Smart Revision item on qs[2]
    const revSession = await ctx.retentionService.createRevisionSession(studentA.id, 3, {
      durationMinutes: 10,
    });
    const revQItem = revSession.items.find((i) => i.question?.id === qs[2].id || i.question);
    if (revQItem?.question) {
      await ctx.retentionService.answerRevisionQuestion(studentA.id, revSession.id, revQItem.id, {
        selectedLabels: ['A'],
      });
    }

    // Update Student A preferredTimezone to Africa/Algiers
    await ctx.auth.updateProfile(studentA.id, { preferredTimezone: 'Africa/Algiers' });

    const dtoA = await ctx.analyticsService.getStudentAnalytics(studentA.id);
    assert.equal(dtoA.timezone.iana, 'Africa/Algiers');
    assert.equal(dtoA.timezone.source, 'profile');
    // 2026-11-25T23:30Z is 2026-11-26 in Africa/Algiers
    assert.equal(dtoA.overview.todayProgress.localDate, '2026-11-26');
    assert.ok(dtoA.overview.todayProgress.questionsAnswered >= 5);

    // Verify answered items exclude unanswered exam item qs[4]:
    // Practice: qs[0]=0.5, qs[1]=0, qs[2]=1
    // Mistake retry: qs[1]=1
    // Exam finished: qs[3]=1 (qs[4] unanswered so excluded from answered-item accuracy, while exam scorePercent = 50%)
    assert.equal(dtoA.overview.examSummary.finishedExamsCount, 1);
    assert.equal(dtoA.overview.examSummary.meanScorePercent, 50);
    assert.equal(dtoA.overview.examSummary.totalTimeSpentSeconds, 120);
    assert.equal(dtoA.overview.examSummary.answeredItemsAccuracyPercent, 100);
    assert.equal(dtoA.overview.practiceSummary.meanAccuracyPercent, 50); // (0.5 + 0 + 1) / 3 = 50%

    // Verify Student B isolation: Student B sees 0 attempts and 0 exam scores
    const dtoB = await ctx.analyticsService.getStudentAnalytics(studentB.id);
    assert.equal(dtoB.overview.totalAnswerAttempts, 0);
    assert.equal(dtoB.overview.examSummary.finishedExamsCount, 0);
    assert.equal(dtoB.weaknessAnalysis.mostFrequentlyMissedQuestions.length, 0);

    // Invalid timezone throws AnalyticsError 400
    await assert.rejects(
      () => ctx.analyticsService.getStudentAnalytics(studentA.id, { timeZone: 'Mars/Olympus' }),
      (err: unknown) => err instanceof AnalyticsError && err.statusCode === 400
    );
  } finally {
    ctx.conn.close();
  }
});

test('HTTP integration: /api/analytics/student, /api/auth/profile timezone, and /api/admin/analytics RBAC + zero PII', async () => {
  const ctx = await setupPhase4Context('2026-11-25T10:00:00.000Z');
  const { app } = await createApiApp(ctx.conn, { nowProvider: ctx.nowProvider });

  const admin = await ctx.auth.claimInitialAdmin({
    username: 'admin_http',
    password: 'AdminPassword123',
    fullName: 'Secret Admin Name',
  });
  const modUser = await ctx.auth.registerStudent({
    username: 'mod_http',
    password: 'ModPassword123',
    fullName: 'Moderator User',
    studyYear: 4,
  });
  await ctx.auth.assignUserRole(admin.id, modUser.id, 'moderator');

  const student = await ctx.auth.registerStudent({
    username: 'privacy_student_unique',
    password: 'StudentPassword123',
    fullName: 'Amina Private Fullname',
    email: 'amina.private@example.dz',
    studyYear: 3,
  });

  const q1 = await createPublishedQ(ctx.questionService, admin.id, {
    moduleId: ctx.pharmacoMod.id,
    chapterId: ctx.admeChap.id,
    stem: 'Hard Pharmacokinetics Q',
  });
  for (let i = 0; i < 3; i += 1) {
    const att = await ctx.practiceService.startPracticeAttempt(student.id, {
      questionIds: [q1.id],
      filter: 'all',
      limit: 1,
    });
    await ctx.practiceService.submitPracticeAnswer(student.id, att.attempt.id, {
      questionId: q1.id,
      selectedLabels: ['B'],
    });
    await ctx.practiceService.finishAttempt(student.id, att.attempt.id);
  }

  const adminSession = await ctx.auth.createSession(admin.id);
  const modSession = await ctx.auth.createSession(modUser.id);
  const studentSession = await ctx.auth.createSession(student.id);

  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health reports phase >= 4
    const healthRes = await fetch(`${baseUrl}/api/health`);
    const healthJson = (await healthRes.json()) as { phase: number };
    assert.equal(healthRes.status, 200);
    assert.ok(healthJson.phase >= 4);

    // 2. Unauthenticated rejected (401)
    const unauthStu = await fetch(`${baseUrl}/api/analytics/student`);
    assert.equal(unauthStu.status, 401);
    const unauthAdm = await fetch(`${baseUrl}/api/admin/analytics`);
    assert.equal(unauthAdm.status, 401);

    // 3. Invalid timezone rejected (400)
    const badTzRes = await fetch(`${baseUrl}/api/analytics/student?tz=NotATimezone`, {
      headers: { Cookie: `ph_session=${studentSession.rawToken}` },
    });
    assert.equal(badTzRes.status, 400);

    // 4. Profile preferredTimezone persistence
    const patchProfRes = await fetch(`${baseUrl}/api/auth/profile`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: `ph_session=${studentSession.rawToken}`,
      },
      body: JSON.stringify({ preferredTimezone: 'Africa/Algiers' }),
    });
    assert.equal(patchProfRes.status, 200);
    const patchProfJson = (await patchProfRes.json()) as { user: { preferredTimezone: string | null } };
    assert.equal(patchProfJson.user.preferredTimezone, 'Africa/Algiers');

    // 5. Student analytics uses profile timezone when ?tz omitted
    const stuRes = await fetch(`${baseUrl}/api/analytics/student?days=14`, {
      headers: { Cookie: `ph_session=${studentSession.rawToken}` },
    });
    assert.equal(stuRes.status, 200);
    const stuJson = (await stuRes.json()) as {
      analytics: Awaited<ReturnType<AnalyticsService['getStudentAnalytics']>>;
    };
    assert.equal(stuJson.analytics.timezone.iana, 'Africa/Algiers');
    assert.equal(stuJson.analytics.timezone.source, 'profile');
    assert.equal(stuJson.analytics.scoreTrends.windowDays, 14);
    assert.equal(stuJson.analytics.overview.totalAnswerAttempts, 3);

    // 6. RBAC: student and moderator get 403 on /api/admin/analytics
    const stuAdminRes = await fetch(`${baseUrl}/api/admin/analytics`, {
      headers: { Cookie: `ph_session=${studentSession.rawToken}` },
    });
    assert.equal(stuAdminRes.status, 403);
    const modAdminRes = await fetch(`${baseUrl}/api/admin/analytics`, {
      headers: { Cookie: `ph_session=${modSession.rawToken}` },
    });
    assert.equal(modAdminRes.status, 403);

    // 7. Admin gets 200 with aggregate stats and zero student PII
    const admRes = await fetch(`${baseUrl}/api/admin/analytics`, {
      headers: { Cookie: `ph_session=${adminSession.rawToken}` },
    });
    assert.equal(admRes.status, 200);
    const admText = await admRes.text();
    assert.equal(admText.includes('privacy_student_unique'), false);
    assert.equal(admText.includes('Amina Private Fullname'), false);
    assert.equal(admText.includes('amina.private@example.dz'), false);

    const admJson = JSON.parse(admText) as {
      analytics: Awaited<ReturnType<AnalyticsService['getAdminAnalytics']>>;
    };
    assert.equal(admJson.analytics.students.totalRegisteredStudents, 1);
    assert.equal(admJson.analytics.students.activeStudentsLast7Days, 1);
    assert.equal(admJson.analytics.aggregateQuestionPerformance.totalAnswerEvents, 3);
    assert.equal(admJson.analytics.aggregateQuestionPerformance.hardestPublishedQuestions.length, 1);
    assert.equal(
      admJson.analytics.aggregateQuestionPerformance.hardestPublishedQuestions[0]!.meanAccuracyPercent,
      0
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.conn.close();
  }
});
