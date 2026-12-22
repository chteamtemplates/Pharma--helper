import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import {
  chapters,
  dailyActivity,
  modules,
  reviewLogs,
} from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { FlashcardError, FlashcardService } from './flashcard-service';
import {
  previewFsrsRatings,
  scheduleFsrsReview,
} from './fsrs-service';
import {
  buildSmartRevisionPlan,
  computeStudyStreak,
} from './smart-revision-planner';
import { RetentionError, RetentionService } from './retention-service';
import { createApiApp } from '../../../server';

async function setupPhase3Context(initialTimeIso = '2026-11-25T10:00:00.000Z') {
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
  const flashcardService = new FlashcardService(conn.db, nowProvider);
  const retentionService = new RetentionService(conn.db, flashcardService, nowProvider);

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
    flashcardService,
    retentionService,
    pharmacoMod,
    admeChap,
    receptorsChap,
    nowProvider,
    advanceMs,
  };
}

async function createPublishedQuestion(
  questionService: QuestionService,
  actorId: string,
  params: {
    moduleId: string;
    chapterId: string | null;
    questionType?: 'QCS' | 'QCM';
    scoringMode?: 'strict' | 'partial';
    difficulty?: number;
    language?: 'fr' | 'ar';
    stem: string;
    explanation?: string;
    options?: Array<{ label: 'A' | 'B' | 'C' | 'D'; optionText: string; isCorrect: boolean }>;
  }
) {
  const created = await questionService.createQuestion(actorId, {
    moduleId: params.moduleId,
    chapterId: params.chapterId,
    questionType: params.questionType ?? 'QCS',
    scoringMode: params.scoringMode ?? 'strict',
    language: params.language ?? 'fr',
    stem: params.stem,
    explanation: params.explanation ?? `Explanation for ${params.stem}`,
    difficulty: params.difficulty ?? 3,
    initialStatus: 'in_review',
    options: params.options ?? [
      { label: 'A', optionText: 'Correct answer', isCorrect: true },
      { label: 'B', optionText: 'Wrong answer', isCorrect: false },
    ],
  });
  return questionService.reviewQuestion(actorId, created.id, { decision: 'approve' });
}

test('FSRS integration: previewFsrsRatings & scheduleFsrsReview advance stability, difficulty, reps, lapses, and state', () => {
  const t0 = new Date('2026-11-25T10:00:00.000Z');
  const previews = previewFsrsRatings(null, t0);
  assert.equal(previews.length, 4);
  assert.deepEqual(
    previews.map((p) => p.label),
    ['again', 'hard', 'good', 'easy']
  );

  // Rate Good -> Review/Learning
  const firstGood = scheduleFsrsReview(null, 'good', t0);
  assert.equal(firstGood.reps, 1);
  assert.ok(firstGood.stability > 0);
  assert.ok(firstGood.difficulty > 0);
  assert.ok(Date.parse(firstGood.dueAt) >= t0.getTime());

  // Rate Easy next -> higher stability & scheduledDays
  const t1 = new Date(Date.parse(firstGood.dueAt));
  const secondEasy = scheduleFsrsReview(
    {
      dueAt: firstGood.dueAt,
      stability: firstGood.stability,
      difficulty: firstGood.difficulty,
      elapsedDays: firstGood.elapsedDays,
      scheduledDays: firstGood.scheduledDays,
      learningSteps: firstGood.learningSteps,
      reps: firstGood.reps,
      lapses: firstGood.lapses,
      state: firstGood.stateAfter,
      lastReviewAt: firstGood.lastReviewAt,
    },
    4,
    t1
  );
  assert.equal(secondEasy.reps, 2);
  assert.ok(secondEasy.scheduledDays >= firstGood.scheduledDays);
  assert.ok(secondEasy.stability > firstGood.stability);

  // Rate Again on a Review card -> increments lapses and resets to Relearning
  const t2 = new Date(Date.parse(secondEasy.dueAt));
  const missed = scheduleFsrsReview(
    {
      dueAt: secondEasy.dueAt,
      stability: secondEasy.stability,
      difficulty: secondEasy.difficulty,
      elapsedDays: secondEasy.elapsedDays,
      scheduledDays: secondEasy.scheduledDays,
      learningSteps: secondEasy.learningSteps,
      reps: secondEasy.reps,
      lapses: secondEasy.lapses,
      state: secondEasy.stateAfter,
      lastReviewAt: secondEasy.lastReviewAt,
    },
    'again',
    t2
  );
  assert.equal(missed.lapses, 1);
  assert.ok(Date.parse(missed.dueAt) < Date.parse(secondEasy.dueAt) + 3600_000);
});

test('Flashcard deck ownership, official deck RBAC, from-question creation, idempotency, and review logs', async () => {
  const ctx = await setupPhase3Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'phase3admin',
      password: 'AdminPassword#2026',
      fullName: 'Phase 3 Admin',
    });
    const modUser = await ctx.auth.registerStudent({
      username: 'phase3mod',
      password: 'ModPassword#2026',
      fullName: 'Phase 3 Moderator',
      studyYear: 3,
    });
    await ctx.auth.assignUserRole(admin.id, modUser.id, 'moderator');

    const studentA = await ctx.auth.registerStudent({
      username: 'studenta',
      password: 'StudentPass#2026',
      fullName: 'Student A',
      studyYear: 3,
    });
    const studentB = await ctx.auth.registerStudent({
      username: 'studentb',
      password: 'StudentPass#2026',
      fullName: 'Student B',
      studyYear: 3,
    });

    // Moderator creates an official deck and card (Arabic)
    const officialDeck = await ctx.flashcardService.createDeck(
      modUser.id,
      {
        titleFr: 'Pharmacologie Officielle',
        titleAr: 'علم الأدوية الرسمي',
        moduleId: ctx.pharmacoMod.id,
      },
      { isOfficial: true }
    );
    assert.equal(officialDeck.isOfficial, true);

    const officialCard = await ctx.flashcardService.createFlashcard(
      modUser.id,
      officialDeck.id,
      {
        frontText: 'ما هو الامتصاص الدوائي؟',
        backText: 'انتقال الدواء من موقع الإعطاء إلى الدورة الدموية الجهازية.',
        hints: 'ADME',
        language: 'ar',
      },
      { allowOfficial: true }
    );
    assert.equal(officialCard.language, 'ar');

    // Student A can see official deck, cannot mutate it
    const visibleToA = await ctx.flashcardService.listVisibleDecks(studentA.id);
    assert.ok(visibleToA.some((d) => d.id === officialDeck.id && d.canEdit === false));
    await assert.rejects(
      () =>
        ctx.flashcardService.updateDeck(
          studentA.id,
          officialDeck.id,
          { titleFr: 'Hijacked' },
          { allowOfficial: false }
        ),
      (err: unknown) => err instanceof FlashcardError && err.statusCode === 403
    );

    // Student A creates a personal deck; Student B cannot read (404) or edit (403) it
    const personalDeckA = await ctx.flashcardService.createDeck(studentA.id, {
      titleFr: 'Mes Fiches ADME',
      moduleId: ctx.pharmacoMod.id,
    });
    await assert.rejects(
      () => ctx.flashcardService.listDeckCards(studentB.id, personalDeckA.id),
      (err: unknown) => err instanceof FlashcardError && err.statusCode === 404
    );
    await assert.rejects(
      () =>
        ctx.flashcardService.updateDeck(studentB.id, personalDeckA.id, {
          titleFr: 'Hijack',
        }),
      (err: unknown) => err instanceof FlashcardError && err.statusCode === 403
    );

    // Generate flashcard from published question; reject unpublished question
    const pubQ = await createPublishedQuestion(ctx.questionService, modUser.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      stem: 'Quel paramètre mesure la biodisponibilité ?',
    });
    const draftQ = await ctx.questionService.createQuestion(modUser.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Draft question never exposed',
      explanation: 'Hidden',
      difficulty: 2,
      initialStatus: 'draft',
      options: [
        { label: 'A', optionText: 'A', isCorrect: true },
        { label: 'B', optionText: 'B', isCorrect: false },
      ],
    });

    await assert.rejects(
      () =>
        ctx.flashcardService.createFlashcardFromQuestion(studentA.id, {
          questionId: draftQ.id,
        }),
      (err: unknown) => err instanceof FlashcardError && err.statusCode === 404
    );

    const generatedCard = await ctx.flashcardService.createFlashcardFromQuestion(studentA.id, {
      questionId: pubQ.id,
      deckId: personalDeckA.id,
      includeHints: true,
    });
    assert.equal(generatedCard.sourceQuestionId, pubQ.id);
    assert.ok(generatedCard.backText.includes('Correct answer'));

    // Per-user independent FSRS review + duplicate idempotencyKey protection
    const reviewRes = await ctx.flashcardService.reviewFlashcard(studentA.id, officialCard.id, {
      rating: 'good',
      idempotencyKey: 'idem-card-1',
    });
    assert.equal(reviewRes.card.cardState.reps, 1);

    // Student B still sees officialCard as new (0 reps)
    const cardsForB = (await ctx.flashcardService.listDeckCards(studentB.id, officialDeck.id)).cards;
    assert.equal(cardsForB[0]!.cardState.reps, 0);

    // Duplicate idempotencyKey returns 409 and does NOT insert second review_log
    await assert.rejects(
      () =>
        ctx.flashcardService.reviewFlashcard(studentA.id, officialCard.id, {
          rating: 'easy',
          idempotencyKey: 'idem-card-1',
        }),
      (err: unknown) => err instanceof FlashcardError && err.statusCode === 409
    );

    const historyA = await ctx.flashcardService.getFlashcardHistory(studentA.id, officialCard.id);
    assert.equal(historyA.length, 1);
  } finally {
    ctx.conn.close();
  }
});

test('Mistakes Notebook collects practice & exam mistakes, transitions open -> learning -> mastered, and reopens on mistake', async () => {
  const ctx = await setupPhase3Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'mistadmin',
      password: 'AdminPassword#2026',
      fullName: 'Mistake Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'miststudent',
      password: 'StudentPass#2026',
      fullName: 'Mistake Student',
      studyYear: 3,
    });

    const q1 = await createPublishedQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      stem: 'Practice mistake Q1',
    });
    const q2 = await createPublishedQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.receptorsChap.id,
      stem: 'Exam mistake Q2',
    });

    // 1. Practice wrong answer -> creates mistake_entry (open, wrongCount = 1)
    const practiceAtt = await ctx.practiceService.startPracticeAttempt(student.id, {
      questionIds: [q1.id],
      filter: 'all',
      limit: 1,
    });
    await ctx.practiceService.submitPracticeAnswer(student.id, practiceAtt.attempt.id, {
      questionId: q1.id,
      selectedLabels: ['B'],
    });

    // 2. Exam Simulator wrong answer -> creates mistake_entry for q2
    const examSet = await ctx.examService.createExamSet(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      titleFr: 'Mini Exam',
      titleAr: 'امتحان مصغر',
      durationMinutes: 15,
      scoringMode: 'strict',
      questionIds: [q2.id],
    });
    await ctx.examService.publishExamSet(admin.id, examSet.id, { isPublished: true });
    const examAtt = await ctx.examService.startFixedExamAttempt(student.id, { examSetId: examSet.id });
    await ctx.examService.autosaveExamItem(student.id, examAtt.attempt.id, q2.id, {
      selectedLabels: ['B'],
      isFlagged: false,
    });
    await ctx.examService.submitExamAttempt(student.id, examAtt.attempt.id);

    const listed = await ctx.retentionService.listMistakes(student.id);
    assert.equal(listed.counts.open, 2);

    // Save personal notes
    const noted = await ctx.retentionService.updateMistakeNotes(student.id, q1.id, {
      notes: 'Revoir formule Clairance',
    });
    assert.equal(noted.notes, 'Revoir formule Clairance');

    // Retry 1st correct -> learning (1/2)
    const retry1 = await ctx.retentionService.retryMistakeQuestion(student.id, q1.id, {
      selectedLabels: ['A'],
    });
    assert.equal(retry1.isCorrect, true);
    assert.equal(retry1.mistakeEntry.status, 'learning');
    assert.equal(retry1.mistakeEntry.consecutiveCorrect, 1);

    // Retry 2nd correct -> mastered (2/2)
    const retry2 = await ctx.retentionService.retryMistakeQuestion(student.id, q1.id, {
      selectedLabels: ['A'],
    });
    assert.equal(retry2.isCorrect, true);
    assert.equal(retry2.mistakeEntry.status, 'mastered');
    assert.equal(retry2.mistakeEntry.consecutiveCorrect, 2);
    assert.ok(retry2.mistakeEntry.masteredAt);

    // Answer q1 incorrectly again -> REOPENS to 'open', resets consecutiveCorrect = 0, increments wrongCount!
    const retryWrong = await ctx.retentionService.retryMistakeQuestion(student.id, q1.id, {
      selectedLabels: ['B'],
    });
    assert.equal(retryWrong.isCorrect, false);
    assert.equal(retryWrong.mistakeEntry.status, 'open');
    assert.equal(retryWrong.mistakeEntry.consecutiveCorrect, 0);
    assert.equal(retryWrong.mistakeEntry.wrongCount, 2);
    assert.equal(retryWrong.mistakeEntry.masteredAt, null);
  } finally {
    ctx.conn.close();
  }
});

test('Smart Revision planner & session: combines sources, deduplicates, excludes unpublished, and updates state', async () => {
  const ctx = await setupPhase3Context();
  try {
    // Pure planner check: deduplication & unpublished exclusion
    const plan = buildSmartRevisionPlan({
      durationMinutes: 20,
      dueFlashcards: [
        { flashcardId: 'fc-1', dueAt: '2026-11-25T09:00:00Z' },
        { flashcardId: 'fc-1', dueAt: '2026-11-25T09:30:00Z' }, // duplicate
      ],
      dueMistakes: [
        { questionId: 'q-pub-1', status: 'open', nextReviewAt: null, wrongCount: 3 },
      ],
      weakChapterQuestions: [
        { questionId: 'q-pub-1', status: 'published', priorityScore: 0.9 }, // dup with mistake
        { questionId: 'q-draft', status: 'draft', priorityScore: 1.0 }, // unpublished!
        { questionId: 'q-pub-2', status: 'published', priorityScore: 0.8 },
      ],
      examPriorityQuestions: [
        { questionId: 'q-pub-2', status: 'published', priorityScore: 0.9 }, // dup
        { questionId: 'q-pub-3', status: 'published', priorityScore: 0.7 },
      ],
    });

    const fcIds = plan.items.filter((i) => i.flashcardId).map((i) => i.flashcardId);
    const qIds = plan.items.filter((i) => i.questionId).map((i) => i.questionId);
    assert.deepEqual(fcIds, ['fc-1']);
    assert.equal(new Set(qIds).size, qIds.length);
    assert.ok(!qIds.includes('q-draft'));

    // Full service session check
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'revadmin',
      password: 'AdminPassword#2026',
      fullName: 'Rev Admin',
    });
    const student = await ctx.auth.registerStudent({
      username: 'revstudent',
      password: 'StudentPass#2026',
      fullName: 'Rev Student',
      studyYear: 3,
    });

    const q1 = await createPublishedQuestion(ctx.questionService, admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      stem: 'Revision published question 1',
    });
    const deck = await ctx.flashcardService.createDeck(student.id, {
      titleFr: 'Deck Revision',
      moduleId: ctx.pharmacoMod.id,
    });
    const card = await ctx.flashcardService.createFlashcard(student.id, deck.id, {
      frontText: 'Card Front',
      backText: 'Card Back',
    });

    const session = await ctx.retentionService.createRevisionSession(student.id, student.studyYear, {
      durationMinutes: 10,
    });
    assert.equal(session.durationMinutes, 10);
    assert.equal(session.totalItems, 2);

    const fcItem = session.items.find((i) => i.flashcard?.id === card.id)!;
    const qItem = session.items.find((i) => i.question?.id === q1.id)!;
    assert.ok(fcItem);
    assert.ok(qItem);

    await ctx.retentionService.reviewRevisionFlashcard(student.id, session.id, fcItem.id, {
      rating: 'good',
      idempotencyKey: 'rev-session-fc-1',
    });
    const afterQ = await ctx.retentionService.answerRevisionQuestion(student.id, session.id, qItem.id, {
      selectedLabels: ['A'],
    });
    assert.equal(afterQ.isCorrect, true);
    assert.equal(afterQ.session.status, 'completed');
    assert.equal(afterQ.session.completedItemCount, 2);
  } finally {
    ctx.conn.close();
  }
});

test('Learning Dashboard, study streak calculation, goals CRUD, and HTTP API end-to-end', async () => {
  assert.equal(
    computeStudyStreak(
      ['2026-11-23', '2026-11-24', '2026-11-25'],
      '2026-11-25'
    ),
    3
  );
  assert.equal(
    computeStudyStreak(['2026-11-23', '2026-11-24'], '2026-11-25'),
    2
  );
  assert.equal(computeStudyStreak(['2026-11-20'], '2026-11-25'), 0);

  const ctx = await setupPhase3Context();
  const { app } = await createApiApp(ctx.conn);
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Setup admin + student over HTTP
    await ctx.auth.claimInitialAdmin({
      username: 'httpadmin',
      password: 'AdminPassword#2026',
      fullName: 'HTTP Admin',
    });

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      },
      body: JSON.stringify({
        username: 'httpstudent',
        password: 'StudentPassword#2026',
        fullName: 'HTTP Student',
        studyYear: 3,
      }),
    });
    assert.equal(regRes.status, 201);
    const cookie = regRes.headers.get('set-cookie')!.split(';')[0]!;
    const regJson = (await regRes.json()) as { user: { id: string } };

    // Seed yesterday's activity so streak increments cleanly when student reviews today
    await ctx.conn.db
      .insert(dailyActivity)
      .values({
        id: 'act-prev',
        userId: regJson.user.id,
        activityDate: '2026-11-24',
        questionsAnswered: 2,
        flashcardsReviewed: 3,
        minutesStudied: 10,
      })
      .run();

    // Create personal deck + card + review via HTTP
    const deckRes = await fetch(`${baseUrl}/api/decks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({
        titleFr: 'HTTP Deck',
        moduleId: ctx.pharmacoMod.id,
      }),
    });
    assert.equal(deckRes.status, 201);
    const deckJson = (await deckRes.json()) as { deck: { id: string } };

    const cardRes = await fetch(`${baseUrl}/api/decks/${deckJson.deck.id}/cards`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({
        frontText: 'HTTP Card Front',
        backText: 'HTTP Card Back',
        language: 'fr',
      }),
    });
    assert.equal(cardRes.status, 201);
    const cardJson = (await cardRes.json()) as { card: { id: string } };

    // Student blocked from staff official decks API (403)
    const forbiddenRes = await fetch(`${baseUrl}/api/staff/decks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({ titleFr: 'Should fail' }),
    });
    assert.equal(forbiddenRes.status, 403);

    // Invalid rating returns 400
    const badRatingRes = await fetch(`${baseUrl}/api/flashcards/${cardJson.card.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({ rating: 99 }),
    });
    assert.equal(badRatingRes.status, 400);

    // Valid rating
    const okReviewRes = await fetch(`${baseUrl}/api/flashcards/${cardJson.card.id}/review`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({ rating: 3, idempotencyKey: 'http-idem-1' }),
    });
    assert.equal(okReviewRes.status, 200);

    // Goal creation
    const goalRes = await fetch(`${baseUrl}/api/goals`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
      body: JSON.stringify({
        title: 'Examen Pharmaco',
        moduleId: ctx.pharmacoMod.id,
        dailyQuestionTarget: 30,
      }),
    });
    assert.equal(goalRes.status, 201);
    const goalJson = (await goalRes.json()) as { goal: { id: string } };

    // Dashboard check
    const dashRes = await fetch(`${baseUrl}/api/retention/dashboard`, {
      headers: { Cookie: cookie },
    });
    assert.equal(dashRes.status, 200);
    const dashJson = (await dashRes.json()) as {
      dashboard: {
        cardsReviewedToday: number;
        dailyTarget: number;
        upcomingSchedule: Array<{ date: string }>;
        goals: Array<{ id: string }>;
      };
    };
    assert.equal(dashJson.dashboard.cardsReviewedToday, 1);
    assert.equal(dashJson.dashboard.dailyTarget, 30);
    assert.equal(dashJson.dashboard.upcomingSchedule.length, 7);
    assert.equal(dashJson.dashboard.goals.length, 1);

    // Delete goal
    const delGoalRes = await fetch(`${baseUrl}/api/goals/${goalJson.goal.id}`, {
      method: 'DELETE',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Cookie: cookie,
      },
    });
    assert.equal(delGoalRes.status, 200);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.conn.close();
  }
});
