import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  cardStates,
  chapters,
  dailyActivity,
  decks,
  examSets,
  flashcards,
  goals,
  mistakeEntries,
  mistakeRetryLogs,
  modules,
  questionOptions,
  questions,
  reviewLogs,
  revisionSessionItems,
  revisionSessions,
  topicMastery,
  userQuestionState,
} from '../db/schema';
import {
  normalizeOptionLabels,
  scoreQrocSelfGrade,
  scoreQuestion,
  ScoringError,
  validateQrocSelfGradeScore,
  validateStudentSelection,
  type OptionLabel,
  type QuestionType,
  type ScoringMode,
} from './scoring-service';
import { parseStoredKeywords } from './question-service';
import { FlashcardService, getUtcDateKey, type FlashcardDto } from './flashcard-service';
import {
  buildSmartRevisionPlan,
  computeStudyStreak,
  type PlannerQuestionCandidate,
  type RevisionDurationMinutes,
  type RevisionItemKind,
} from './smart-revision-planner';
import {
  isQuestionBlockedForStudents,
  resolveSourcePagesForQuestions,
} from './source-page-service';

export class RetentionError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string
  ) {
    super(message);
  }
}

export const updateMistakeNotesSchema = z.object({
  notes: z.string().max(2000),
});

export const retryMistakeSchema = z
  .object({
    selectedLabels: z.array(z.string()).optional(),
    studentAnswerText: z.string().max(4000).optional(),
    selfGradeScore: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).optional(),
  })
  .refine(
    (v) =>
      (Array.isArray(v.selectedLabels) && v.selectedLabels.length > 0) ||
      v.selfGradeScore !== undefined,
    {
      message: 'Select at least one option for QCM/QCS or provide selfGradeScore for QROC',
    }
  );

export const createRevisionSessionSchema = z.object({
  durationMinutes: z.union([z.literal(10), z.literal(20), z.literal(40)]),
});

export const answerRevisionQuestionSchema = z
  .object({
    selectedLabels: z.array(z.string()).optional(),
    studentAnswerText: z.string().max(4000).optional(),
    selfGradeScore: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).optional(),
  })
  .refine(
    (v) =>
      (Array.isArray(v.selectedLabels) && v.selectedLabels.length > 0) ||
      v.selfGradeScore !== undefined,
    {
      message: 'Select at least one option for QCM/QCS or provide selfGradeScore for QROC',
    }
  );

export const createGoalSchema = z.object({
  title: z.string().trim().min(2).max(160),
  moduleId: z.string().trim().min(1).nullable().optional(),
  targetDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Target date must be YYYY-MM-DD')
    .nullable()
    .optional(),
  dailyQuestionTarget: z.coerce.number().int().min(5).max(200).default(20),
});

export interface MistakeEntryDto {
  id: string;
  questionId: string;
  status: 'open' | 'learning' | 'mastered';
  wrongCount: number;
  consecutiveCorrect: number;
  notes: string;
  nextReviewAt: string | null;
  lastMissedAt: string;
  lastReviewedAt: string | null;
  masteredAt: string | null;
  updatedAt: string;
  question: {
    id: string;
    moduleId: string;
    moduleCode: string;
    moduleTitleFr: string;
    moduleTitleAr: string;
    chapterId: string | null;
    chapterTitleFr: string | null;
    chapterTitleAr: string | null;
    questionType: QuestionType;
    scoringMode: ScoringMode;
    stem: string;
    imageUrl: string | null;
    attachedImageUrl: string | null;
    secondaryImageUrl: string | null;
    sourcePageImageId: string | null;
    sourcePageNumber: number | null;
    sourceDriveFileId: string | null;
    sourceSecondaryPageImageId: string | null;
    sourcePageCrop?: { x: number; y: number; w: number; h: number } | null;
    hasOfficialCorrige: boolean;
    aiSolution: string | null;
    aiSolutionUpdatedAt: string | null;
    difficulty: number;
    language: 'fr' | 'ar';
    options: Array<{ label: OptionLabel; optionText: string; sortOrder: number }>;
  };
}

export interface RevisionQuestionPayload {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  questionType: QuestionType;
  scoringMode: ScoringMode;
  stem: string;
  imageUrl: string | null;
  attachedImageUrl: string | null;
  secondaryImageUrl: string | null;
  sourcePageImageId: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  sourceSecondaryPageImageId: string | null;
  sourcePageCrop?: { x: number; y: number; w: number; h: number } | null;
  hasOfficialCorrige: boolean;
  aiSolution: string | null;
  aiSolutionUpdatedAt: string | null;
  difficulty: number;
  language: 'fr' | 'ar';
  options: Array<{ label: OptionLabel; optionText: string; sortOrder: number }>;
}

export interface RevisionSessionItemDto {
  id: string;
  sortOrder: number;
  itemKind: RevisionItemKind;
  completedAt: string | null;
  rating: number | null;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string | null;
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  explanation?: string;
  modelAnswer?: string;
  keywords?: string[];
  flashcard?: FlashcardDto;
  question?: RevisionQuestionPayload;
}

export interface RevisionSessionDto {
  id: string;
  durationMinutes: RevisionDurationMinutes;
  status: 'in_progress' | 'completed';
  targetItemCount: number;
  completedItemCount: number;
  totalItems: number;
  startedAt: string;
  completedAt: string | null;
  countsByKind: Record<RevisionItemKind, number>;
  items: RevisionSessionItemDto[];
}

export interface LearningDashboardDto {
  cardsDueToday: number;
  cardsDueNow: number;
  cardsReviewedToday: number;
  questionsAnsweredToday: number;
  dailyTarget: number;
  dailyProgressPercent: number;
  currentStreakDays: number;
  mistakesSummary: {
    open: number;
    learning: number;
    mastered: number;
    total: number;
  };
  upcomingSchedule: Array<{
    date: string;
    dueFlashcards: number;
    dueMistakes: number;
  }>;
  chapterProgress: Array<{
    chapterId: string;
    moduleCode: string;
    chapterTitleFr: string;
    chapterTitleAr: string;
    masteryPercent: number;
    sampleCount: number;
  }>;
  goals: Array<{
    id: string;
    moduleId: string | null;
    moduleCode: string | null;
    title: string;
    targetDate: string | null;
    dailyQuestionTarget: number;
  }>;
  activeRevisionSession: {
    id: string;
    durationMinutes: number;
    completedItemCount: number;
    totalItems: number;
    startedAt: string;
  } | null;
  revisionAvailability: {
    dueFlashcardsCount: number;
    dueMistakesCount: number;
    publishedQuestionsCount: number;
    totalAvailableCount: number;
    canStartSession: boolean;
  };
}

type DbOrTx = Pick<AppDatabase, 'select' | 'insert' | 'update' | 'delete'>;

/**
 * Shared transactional learning-state updater invoked across:
 * - Practice Engine submissions
 * - Exam Simulator finalizations
 * - Mistakes Notebook retries
 * - Smart Revision Queue question answers
 */
export async function recordQuestionOutcomeTx(
  tx: DbOrTx,
  params: {
    userId: string;
    questionId: string;
    chapterId: string | null;
    isCorrect: boolean;
    earnedScore: number;
    nowIso: string;
    updateDailyActivity?: boolean;
  }
): Promise<void> {
  const { userId, questionId, chapterId, isCorrect, earnedScore, nowIso } = params;

  // Update real Error Bank state (user_question_state) preserving bookmarks
  await tx
    .insert(userQuestionState)
    .values({
      userId,
      questionId,
      wrongCount: isCorrect ? 0 : 1,
      correctCount: isCorrect ? 1 : 0,
      isBookmarked: false,
      lastAttemptAt: nowIso,
    })
    .onConflictDoUpdate({
      target: [userQuestionState.userId, userQuestionState.questionId],
      set: {
        wrongCount: sql`${userQuestionState.wrongCount} + ${isCorrect ? 0 : 1}`,
        correctCount: sql`${userQuestionState.correctCount} + ${isCorrect ? 1 : 0}`,
        lastAttemptAt: nowIso,
      },
    })
    .run();

  const existingMistake = await tx
    .select()
    .from(mistakeEntries)
    .where(and(eq(mistakeEntries.userId, userId), eq(mistakeEntries.questionId, questionId)))
    .get();

  if (!isCorrect) {
    if (existingMistake) {
      // Reopens mastered or learning mistakes if answered incorrectly again!
      await tx
        .update(mistakeEntries)
        .set({
          status: 'open',
          wrongCount: existingMistake.wrongCount + 1,
          consecutiveCorrect: 0,
          nextReviewAt: nowIso,
          lastMissedAt: nowIso,
          lastReviewedAt: nowIso,
          masteredAt: null,
          updatedAt: nowIso,
        })
        .where(eq(mistakeEntries.id, existingMistake.id))
        .run();
    } else {
      await tx
        .insert(mistakeEntries)
        .values({
          id: `mis-${crypto.randomUUID()}`,
          userId,
          questionId,
          status: 'open',
          wrongCount: 1,
          consecutiveCorrect: 0,
          notes: '',
          nextReviewAt: nowIso,
          lastMissedAt: nowIso,
          lastReviewedAt: nowIso,
          masteredAt: null,
          updatedAt: nowIso,
        })
        .run();
    }
  } else if (existingMistake) {
    const nextConsecutive = existingMistake.consecutiveCorrect + 1;
    const isNowMastered = nextConsecutive >= 2;
    const nextReviewAt = isNowMastered
      ? null
      : new Date(Date.parse(nowIso) + 24 * 60 * 60 * 1000).toISOString();

    await tx
      .update(mistakeEntries)
      .set({
        consecutiveCorrect: nextConsecutive,
        status: isNowMastered ? 'mastered' : 'learning',
        nextReviewAt,
        lastReviewedAt: nowIso,
        masteredAt: isNowMastered ? nowIso : null,
        updatedAt: nowIso,
      })
      .where(eq(mistakeEntries.id, existingMistake.id))
      .run();
  }

  if (chapterId) {
    const clampedScore = Math.max(0, Math.min(1, earnedScore));
    const existingMastery = await tx
      .select()
      .from(topicMastery)
      .where(and(eq(topicMastery.userId, userId), eq(topicMastery.chapterId, chapterId)))
      .get();

    if (existingMastery) {
      const nextAlpha = existingMastery.alpha + clampedScore;
      const nextBeta = existingMastery.beta + (1 - clampedScore);
      await tx
        .update(topicMastery)
        .set({
          alpha: nextAlpha,
          beta: nextBeta,
          sampleCount: existingMastery.sampleCount + 1,
          masteryEstimate: nextAlpha / (nextAlpha + nextBeta),
          updatedAt: nowIso,
        })
        .where(eq(topicMastery.id, existingMastery.id))
        .run();
    } else {
      const initAlpha = 1 + clampedScore;
      const initBeta = 1 + (1 - clampedScore);
      await tx
        .insert(topicMastery)
        .values({
          id: `tmas-${crypto.randomUUID()}`,
          userId,
          chapterId,
          alpha: initAlpha,
          beta: initBeta,
          sampleCount: 1,
          masteryEstimate: initAlpha / (initAlpha + initBeta),
          updatedAt: nowIso,
        })
        .run();
    }
  }

  if (params.updateDailyActivity) {
    const dateKey = nowIso.slice(0, 10);
    await tx
      .insert(dailyActivity)
      .values({
        id: `act-${crypto.randomUUID()}`,
        userId,
        activityDate: dateKey,
        questionsAnswered: 1,
        flashcardsReviewed: 0,
        minutesStudied: 1,
      })
      .onConflictDoUpdate({
        target: [dailyActivity.userId, dailyActivity.activityDate],
        set: {
          questionsAnswered: sql`${dailyActivity.questionsAnswered} + 1`,
          minutesStudied: sql`${dailyActivity.minutesStudied} + 1`,
        },
      })
      .run();
  }
}

export class RetentionService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly flashcardService: FlashcardService,
    private readonly nowFn: () => Date = () => new Date()
  ) {
    this.db = resolveDb(dbOrConn);
  }

  private async hydrateMistakes(
    rows: Array<typeof mistakeEntries.$inferSelect>
  ): Promise<MistakeEntryDto[]> {
    if (rows.length === 0) return [];
    const qIds = rows.map((r) => r.questionId);

    // Strictly restrict visible mistakes to published questions
    const qRows = await this.db
      .select()
      .from(questions)
      .where(and(inArray(questions.id, qIds), eq(questions.status, 'published')))
      .all();
    const qMap = new Map(qRows.map((q) => [q.id, q]));

    const publishedQIds = qRows.map((q) => q.id);
    if (publishedQIds.length === 0) return [];

    const modIds = Array.from(new Set(qRows.map((q) => q.moduleId)));
    const chapIds = Array.from(new Set(qRows.map((q) => q.chapterId).filter(Boolean) as string[]));

    const modMap = new Map(
      (
        await this.db
          .select()
          .from(modules)
          .where(inArray(modules.id, modIds))
          .all()
      ).map((m) => [m.id, m])
    );

    const chapMap =
      chapIds.length > 0
        ? new Map(
            (
              await this.db
                .select()
                .from(chapters)
                .where(inArray(chapters.id, chapIds))
                .all()
            ).map((c) => [c.id, c])
          )
        : new Map<string, typeof chapters.$inferSelect>();

    const optRows = await this.db
      .select({
        questionId: questionOptions.questionId,
        label: questionOptions.label,
        optionText: questionOptions.optionText,
        sortOrder: questionOptions.sortOrder,
      })
      .from(questionOptions)
      .where(inArray(questionOptions.questionId, publishedQIds))
      .orderBy(asc(questionOptions.sortOrder))
      .all();

    const optMap = new Map<
      string,
      Array<{ label: OptionLabel; optionText: string; sortOrder: number }>
    >();
    for (const o of optRows) {
      const list = optMap.get(o.questionId) ?? [];
      list.push({
        label: o.label as OptionLabel,
        optionText: o.optionText,
        sortOrder: o.sortOrder,
      });
      optMap.set(o.questionId, list);
    }

    const resolvedImages = await resolveSourcePagesForQuestions(this.db, qRows);

    const result: MistakeEntryDto[] = [];
    for (const r of rows) {
      const q = qMap.get(r.questionId);
      if (!q) continue;
      const opts = optMap.get(q.id) ?? [];
      const img = resolvedImages.get(q.id);
      const attached = img?.attachedImageUrl ?? q.imageUrl ?? null;
      if (
        isQuestionBlockedForStudents({
          stem: q.stem,
          explanation: q.explanation,
          options: opts,
          attachedImageUrl: attached,
          sourcePageImageId: q.sourcePageImageId,
        })
      ) {
        continue;
      }
      const mod = modMap.get(q.moduleId);
      const chap = q.chapterId ? chapMap.get(q.chapterId) : undefined;
      result.push({
        id: r.id,
        questionId: r.questionId,
        status: r.status as 'open' | 'learning' | 'mastered',
        wrongCount: r.wrongCount,
        consecutiveCorrect: r.consecutiveCorrect,
        notes: r.notes,
        nextReviewAt: r.nextReviewAt ?? null,
        lastMissedAt: r.lastMissedAt,
        lastReviewedAt: r.lastReviewedAt ?? null,
        masteredAt: r.masteredAt ?? null,
        updatedAt: r.updatedAt,
        question: {
          id: q.id,
          moduleId: q.moduleId,
          moduleCode: mod?.code ?? '',
          moduleTitleFr: mod?.titleFr ?? '',
          moduleTitleAr: mod?.titleAr ?? '',
          chapterId: q.chapterId ?? null,
          chapterTitleFr: chap?.titleFr ?? null,
          chapterTitleAr: chap?.titleAr ?? null,
          questionType: q.questionType as QuestionType,
          scoringMode: q.scoringMode as ScoringMode,
          stem: q.stem,
          imageUrl: attached,
          attachedImageUrl: attached,
          secondaryImageUrl: img?.secondaryImageUrl ?? null,
          sourcePageImageId: img?.sourcePageImageId ?? null,
          sourcePageNumber: img?.sourcePageNumber ?? null,
          sourceDriveFileId: img?.sourceDriveFileId ?? null,
          sourceSecondaryPageImageId: img?.sourceSecondaryPageImageId ?? null,
          sourcePageCrop: img?.sourcePageCrop ?? null,
          hasOfficialCorrige: Boolean(q.hasOfficialCorrige),
          aiSolution: q.aiSolution ?? null,
          aiSolutionUpdatedAt: q.aiSolutionUpdatedAt ?? null,
          difficulty: q.difficulty,
          language: (q.language as 'fr' | 'ar') ?? 'fr',
          options: opts,
        },
      });
    }

    return result;
  }

  async listMistakes(
    userId: string,
    filters: { status?: 'all' | 'open' | 'learning' | 'mastered'; moduleId?: string; search?: string } = {}
  ): Promise<{
    entries: MistakeEntryDto[];
    counts: { all: number; open: number; learning: number; mastered: number };
  }> {
    const allRows = await this.db
      .select()
      .from(mistakeEntries)
      .where(eq(mistakeEntries.userId, userId))
      .orderBy(desc(mistakeEntries.lastMissedAt))
      .all();

    const allHydrated = await this.hydrateMistakes(allRows);
    const counts = {
      all: allHydrated.length,
      open: allHydrated.filter((e) => e.status === 'open').length,
      learning: allHydrated.filter((e) => e.status === 'learning').length,
      mastered: allHydrated.filter((e) => e.status === 'mastered').length,
    };

    const filtered = allHydrated.filter((entry) => {
      if (filters.status && filters.status !== 'all' && entry.status !== filters.status) {
        return false;
      }
      if (filters.moduleId && entry.question.moduleId !== filters.moduleId) {
        return false;
      }
      if (filters.search && filters.search.trim().length > 0) {
        const needle = filters.search.trim().toLowerCase();
        const hay = `${entry.question.stem} ${entry.notes} ${entry.question.moduleCode}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });

    return { entries: filtered, counts };
  }

  async updateMistakeNotes(
    userId: string,
    questionId: string,
    input: unknown
  ): Promise<MistakeEntryDto> {
    const parsed = updateMistakeNotesSchema.safeParse(input);
    if (!parsed.success) {
      throw new RetentionError(
        parsed.error.issues[0]?.message ?? 'Invalid notes payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.db
      .select()
      .from(mistakeEntries)
      .where(and(eq(mistakeEntries.userId, userId), eq(mistakeEntries.questionId, questionId)))
      .get();

    if (!existing) {
      throw new RetentionError('Mistake entry not found', 404, 'MISTAKE_NOT_FOUND');
    }

    const nowIso = this.nowFn().toISOString();
    await this.db
      .update(mistakeEntries)
      .set({
        notes: parsed.data.notes,
        updatedAt: nowIso,
      })
      .where(eq(mistakeEntries.id, existing.id))
      .run();

    const updated = (await this.db
      .select()
      .from(mistakeEntries)
      .where(eq(mistakeEntries.id, existing.id))
      .get())!;
    const hydrated = await this.hydrateMistakes([updated]);
    if (hydrated.length === 0) {
      throw new RetentionError('Question is not published', 404, 'QUESTION_NOT_FOUND');
    }
    return hydrated[0]!;
  }

  async revealMistakeQrocAnswer(
    userId: string,
    questionId: string
  ): Promise<{
    questionId: string;
    modelAnswer: string;
    keywords: string[];
    explanation: string;
    hasOfficialCorrige: boolean;
    aiSolution: string | null;
    aiSolutionUpdatedAt: string | null;
  }> {
    const existing = await this.db
      .select({ id: mistakeEntries.id })
      .from(mistakeEntries)
      .where(and(eq(mistakeEntries.userId, userId), eq(mistakeEntries.questionId, questionId)))
      .get();
    if (!existing) {
      throw new RetentionError('Mistake entry not found', 404, 'MISTAKE_NOT_FOUND');
    }

    const question = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        questionType: questions.questionType,
        modelAnswer: questions.modelAnswer,
        keywordsJson: questions.keywordsJson,
        explanation: questions.explanation,
        hasOfficialCorrige: questions.hasOfficialCorrige,
        aiSolution: questions.aiSolution,
        aiSolutionUpdatedAt: questions.aiSolutionUpdatedAt,
      })
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();
    if (!question || question.status !== 'published') {
      throw new RetentionError('Published question not found', 404, 'QUESTION_NOT_FOUND');
    }
    if (question.questionType !== 'QROC') {
      throw new RetentionError(
        'Model answer reveal is only available for QROC questions',
        400,
        'NOT_QROC_QUESTION'
      );
    }

    return {
      questionId: question.id,
      modelAnswer: question.modelAnswer ?? '',
      keywords: parseStoredKeywords(question.keywordsJson),
      explanation: question.explanation,
      hasOfficialCorrige: Boolean(question.hasOfficialCorrige),
      aiSolution: question.aiSolution ?? null,
      aiSolutionUpdatedAt: question.aiSolutionUpdatedAt ?? null,
    };
  }

  async retryMistakeQuestion(
    userId: string,
    questionId: string,
    input: unknown
  ): Promise<{
    isCorrect: boolean;
    earnedScore: number;
    correctLabels: OptionLabel[];
    studentAnswerText?: string | null;
    modelAnswer?: string;
    keywords?: string[];
    explanation: string;
    mistakeEntry: MistakeEntryDto;
  }> {
    const parsed = retryMistakeSchema.safeParse(input);
    if (!parsed.success) {
      throw new RetentionError(
        parsed.error.issues[0]?.message ?? 'Invalid answer submission',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.db
      .select()
      .from(mistakeEntries)
      .where(and(eq(mistakeEntries.userId, userId), eq(mistakeEntries.questionId, questionId)))
      .get();
    if (!existing) {
      throw new RetentionError('Mistake entry not found', 404, 'MISTAKE_NOT_FOUND');
    }

    const question = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();
    if (!question || question.status !== 'published') {
      throw new RetentionError('Published question not found', 404, 'QUESTION_NOT_FOUND');
    }

    let selectedLabels: OptionLabel[] = [];
    let correctLabels: OptionLabel[] = [];
    let studentAnswerText: string | null = null;
    let qrocModelAnswer: string | undefined;
    let qrocKeywords: string[] | undefined;
    let scoreRes: { isCorrect: boolean; earnedScore: number; maxScore: 1 };

    if (question.questionType === 'QROC') {
      if (parsed.data.selfGradeScore === undefined) {
        throw new RetentionError(
          'QROC retry requires selfGradeScore (0, 0.5, or 1)',
          400,
          'QROC_SELF_GRADE_REQUIRED'
        );
      }
      try {
        const valid = validateQrocSelfGradeScore(parsed.data.selfGradeScore);
        scoreRes = scoreQrocSelfGrade(valid);
      } catch (err) {
        if (err instanceof ScoringError) {
          throw new RetentionError(err.message, err.statusCode, err.code);
        }
        throw err;
      }
      studentAnswerText = (parsed.data.studentAnswerText ?? '').trim();
      qrocModelAnswer = question.modelAnswer ?? '';
      qrocKeywords = parseStoredKeywords(question.keywordsJson);
    } else {
      if (!parsed.data.selectedLabels || parsed.data.selectedLabels.length === 0) {
        throw new RetentionError('Select at least one option', 400, 'VALIDATION_ERROR');
      }
      const optionRows = await this.db
        .select()
        .from(questionOptions)
        .where(eq(questionOptions.questionId, questionId))
        .orderBy(asc(questionOptions.sortOrder))
        .all();

      const availableLabels = optionRows.map((o) => o.label as OptionLabel);
      correctLabels = normalizeOptionLabels(
        optionRows.filter((o) => Boolean(o.isCorrect)).map((o) => o.label)
      );

      try {
        selectedLabels = validateStudentSelection(
          question.questionType as QuestionType,
          parsed.data.selectedLabels,
          availableLabels
        );
        scoreRes = scoreQuestion(
          question.scoringMode as ScoringMode,
          question.questionType as QuestionType,
          correctLabels,
          selectedLabels,
          availableLabels.length
        );
      } catch (err) {
        if (err instanceof ScoringError) {
          throw new RetentionError(err.message, err.statusCode, err.code);
        }
        throw err;
      }
    }

    const nowIso = this.nowFn().toISOString();
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(mistakeRetryLogs)
        .values({
          id: `mret-${crypto.randomUUID()}`,
          userId,
          questionId,
          selectedLabelsJson: JSON.stringify(selectedLabels),
          studentAnswerText,
          isCorrect: scoreRes.isCorrect,
          earnedScore: scoreRes.earnedScore,
          retriedAt: nowIso,
        })
        .run();

      await recordQuestionOutcomeTx(tx, {
        userId,
        questionId,
        chapterId: question.chapterId ?? null,
        isCorrect: scoreRes.isCorrect,
        earnedScore: scoreRes.earnedScore,
        nowIso,
        updateDailyActivity: true,
      });
    });

    const updated = (await this.db
      .select()
      .from(mistakeEntries)
      .where(eq(mistakeEntries.id, existing.id))
      .get())!;
    const hydrated = (await this.hydrateMistakes([updated]))[0]!;

    return {
      isCorrect: scoreRes.isCorrect,
      earnedScore: scoreRes.earnedScore,
      correctLabels,
      ...(question.questionType === 'QROC'
        ? {
            studentAnswerText,
            modelAnswer: qrocModelAnswer,
            keywords: qrocKeywords,
          }
        : {}),
      explanation: question.explanation,
      mistakeEntry: hydrated,
    };
  }

  private async hydrateRevisionSession(
    userId: string,
    sessionRow: typeof revisionSessions.$inferSelect
  ): Promise<RevisionSessionDto> {
    const rawItems = await this.db
      .select()
      .from(revisionSessionItems)
      .where(eq(revisionSessionItems.sessionId, sessionRow.id))
      .orderBy(asc(revisionSessionItems.sortOrder))
      .all();

    const flashcardIds = Array.from(
      new Set(rawItems.map((i) => i.flashcardId).filter(Boolean) as string[])
    );
    const questionIds = Array.from(
      new Set(rawItems.map((i) => i.questionId).filter(Boolean) as string[])
    );

    // Hydrate flashcards via visible decks
    const fcMap = new Map<string, FlashcardDto>();
    if (flashcardIds.length > 0) {
      const visibleDecks = await this.flashcardService.listVisibleDecks(userId);
      for (const deck of visibleDecks) {
        const { cards } = await this.flashcardService.listDeckCards(userId, deck.id);
        for (const c of cards) {
          if (flashcardIds.includes(c.id)) {
            fcMap.set(c.id, c);
          }
        }
      }
    }

    // Hydrate published questions
    const qMap = new Map<string, RevisionQuestionPayload>();
    const explanationMap = new Map<string, string>();
    const modelAnswerMap = new Map<string, string>();
    const keywordsMap = new Map<string, string[]>();
    const correctLabelsMap = new Map<string, OptionLabel[]>();

    if (questionIds.length > 0) {
      const qRows = await this.db
        .select()
        .from(questions)
        .where(and(inArray(questions.id, questionIds), eq(questions.status, 'published')))
        .all();

      const modIds = Array.from(new Set(qRows.map((q) => q.moduleId)));
      const chapIds = Array.from(
        new Set(qRows.map((q) => q.chapterId).filter(Boolean) as string[])
      );

      const modMap =
        modIds.length > 0
          ? new Map(
              (
                await this.db
                  .select()
                  .from(modules)
                  .where(inArray(modules.id, modIds))
                  .all()
              ).map((m) => [m.id, m])
            )
          : new Map<string, typeof modules.$inferSelect>();

      const chapMap =
        chapIds.length > 0
          ? new Map(
              (
                await this.db
                  .select()
                  .from(chapters)
                  .where(inArray(chapters.id, chapIds))
                  .all()
              ).map((c) => [c.id, c])
            )
          : new Map<string, typeof chapters.$inferSelect>();

      const optRows =
        qRows.length > 0
          ? await this.db
              .select()
              .from(questionOptions)
              .where(inArray(questionOptions.questionId, qRows.map((q) => q.id)))
              .orderBy(asc(questionOptions.sortOrder))
              .all()
          : [];

      const optMap = new Map<
        string,
        Array<{ label: OptionLabel; optionText: string; sortOrder: number }>
      >();
      for (const o of optRows) {
        const list = optMap.get(o.questionId) ?? [];
        list.push({
          label: o.label as OptionLabel,
          optionText: o.optionText,
          sortOrder: o.sortOrder,
        });
        optMap.set(o.questionId, list);
        if (o.isCorrect) {
          const cl = correctLabelsMap.get(o.questionId) ?? [];
          cl.push(o.label as OptionLabel);
          correctLabelsMap.set(o.questionId, normalizeOptionLabels(cl));
        }
      }

      const resolvedImages = await resolveSourcePagesForQuestions(this.db, qRows);

      for (const q of qRows) {
        const mod = modMap.get(q.moduleId);
        const chap = q.chapterId ? chapMap.get(q.chapterId) : undefined;
        const img = resolvedImages.get(q.id);
        const attached = img?.attachedImageUrl ?? q.imageUrl ?? null;
        explanationMap.set(q.id, q.explanation);
        if (q.questionType === 'QROC') {
          modelAnswerMap.set(q.id, q.modelAnswer ?? '');
          keywordsMap.set(q.id, parseStoredKeywords(q.keywordsJson));
        }
        qMap.set(q.id, {
          id: q.id,
          moduleId: q.moduleId,
          moduleCode: mod?.code ?? '',
          moduleTitleFr: mod?.titleFr ?? '',
          moduleTitleAr: mod?.titleAr ?? '',
          chapterId: q.chapterId ?? null,
          chapterTitleFr: chap?.titleFr ?? null,
          chapterTitleAr: chap?.titleAr ?? null,
          questionType: q.questionType as QuestionType,
          scoringMode: q.scoringMode as ScoringMode,
          stem: q.stem,
          imageUrl: attached,
          attachedImageUrl: attached,
          secondaryImageUrl: img?.secondaryImageUrl ?? null,
          sourcePageImageId: img?.sourcePageImageId ?? null,
          sourcePageNumber: img?.sourcePageNumber ?? null,
          sourceDriveFileId: img?.sourceDriveFileId ?? null,
          sourceSecondaryPageImageId: img?.sourceSecondaryPageImageId ?? null,
          sourcePageCrop: img?.sourcePageCrop ?? null,
          hasOfficialCorrige: Boolean(q.hasOfficialCorrige),
          aiSolution: q.aiSolution ?? null,
          aiSolutionUpdatedAt: q.aiSolutionUpdatedAt ?? null,
          difficulty: q.difficulty,
          language: (q.language as 'fr' | 'ar') ?? 'fr',
          options: optMap.get(q.id) ?? [],
        });
      }
    }

    const countsByKind: Record<RevisionItemKind, number> = {
      flashcard: 0,
      mistake_question: 0,
      weak_chapter_question: 0,
      exam_priority_question: 0,
    };

    const items: RevisionSessionItemDto[] = [];
    for (const raw of rawItems) {
      const kind = raw.itemKind as RevisionItemKind;
      countsByKind[kind] += 1;

      let selectedLabels: OptionLabel[] = [];
      try {
        const parsedSel = JSON.parse(raw.selectedLabelsJson);
        if (Array.isArray(parsedSel)) {
          selectedLabels = normalizeOptionLabels(parsedSel.map(String));
        }
      } catch {
        selectedLabels = [];
      }

      const isCompleted = raw.completedAt !== null;
      const dto: RevisionSessionItemDto = {
        id: raw.id,
        sortOrder: raw.sortOrder,
        itemKind: kind,
        completedAt: raw.completedAt ?? null,
        rating: raw.rating ?? null,
        selectedLabels,
        studentAnswerText: raw.studentAnswerText ?? null,
        isCorrect: isCompleted && raw.isCorrect !== null ? Boolean(raw.isCorrect) : null,
        earnedScore: isCompleted ? raw.earnedScore ?? null : null,
      };

      if (raw.flashcardId) {
        dto.flashcard = fcMap.get(raw.flashcardId);
      }
      if (raw.questionId) {
        dto.question = qMap.get(raw.questionId);
        if (isCompleted) {
          dto.correctLabels = correctLabelsMap.get(raw.questionId) ?? [];
          dto.explanation = explanationMap.get(raw.questionId) ?? '';
          if (dto.question?.questionType === 'QROC') {
            dto.modelAnswer = modelAnswerMap.get(raw.questionId) ?? '';
            dto.keywords = keywordsMap.get(raw.questionId) ?? [];
          }
        }
      }

      items.push(dto);
    }

    return {
      id: sessionRow.id,
      durationMinutes: sessionRow.durationMinutes as RevisionDurationMinutes,
      status: sessionRow.status as 'in_progress' | 'completed',
      targetItemCount: sessionRow.targetItemCount,
      completedItemCount: sessionRow.completedItemCount,
      totalItems: items.length,
      startedAt: sessionRow.startedAt,
      completedAt: sessionRow.completedAt ?? null,
      countsByKind,
      items,
    };
  }

  async createRevisionSession(
    userId: string,
    studyYear: number,
    input: unknown
  ): Promise<RevisionSessionDto> {
    const parsed = createRevisionSessionSchema.safeParse(input);
    if (!parsed.success) {
      throw new RetentionError(
        parsed.error.issues[0]?.message ?? 'Invalid revision duration (choose 10, 20, or 40)',
        400,
        'VALIDATION_ERROR'
      );
    }

    const now = this.nowFn();
    const nowIso = now.toISOString();
    const todayIso = getUtcDateKey(now);

    // 1. Due FSRS flashcards (visible personal + official decks)
    const dueCards = await this.flashcardService.listDueFlashcardsForUser(userId);
    const dueFlashcards = dueCards.map((c) => ({
      flashcardId: c.id,
      dueAt: c.cardState.dueAt,
    }));

    // 2. Due mistakes (strictly published questions)
    const rawMistakes = await this.db
      .select({
        questionId: mistakeEntries.questionId,
        status: mistakeEntries.status,
        nextReviewAt: mistakeEntries.nextReviewAt,
        wrongCount: mistakeEntries.wrongCount,
        qStatus: questions.status,
      })
      .from(mistakeEntries)
      .innerJoin(questions, eq(mistakeEntries.questionId, questions.id))
      .where(
        and(
          eq(mistakeEntries.userId, userId),
          eq(questions.status, 'published'),
          sql`${mistakeEntries.status} IN ('open', 'learning')`
        )
      )
      .all();

    const dueMistakes = rawMistakes
      .filter((m) => !m.nextReviewAt || m.nextReviewAt <= nowIso)
      .map((m) => ({
        questionId: m.questionId,
        status: m.status as 'open' | 'learning',
        nextReviewAt: m.nextReviewAt ?? null,
        wrongCount: m.wrongCount,
      }));

    // 3. Published questions from weak chapters (lowest topic_mastery first)
    const masteryRows = await this.db
      .select()
      .from(topicMastery)
      .where(eq(topicMastery.userId, userId))
      .all();
    const masteryByChapter = new Map(masteryRows.map((m) => [m.chapterId, m.masteryEstimate]));

    const rawPublishedQuestions = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        moduleId: questions.moduleId,
        chapterId: questions.chapterId,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
        difficulty: questions.difficulty,
        studyYear: modules.studyYear,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(eq(questions.status, 'published'))
      .all();

    const revQcmIds = rawPublishedQuestions
      .filter((r) => r.questionType !== 'QROC' && !r.imageUrl && !r.sourcePageImageId)
      .map((r) => r.id);
    const revOptsByQ = new Map<string, Array<{ optionText: string }>>();
    for (let i = 0; i < revQcmIds.length; i += 180) {
      const chunk = revQcmIds.slice(i, i + 180);
      const optRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          optionText: questionOptions.optionText,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const o of optRows) {
        const list = revOptsByQ.get(o.questionId) ?? [];
        list.push({ optionText: o.optionText });
        revOptsByQ.set(o.questionId, list);
      }
    }

    const publishedQuestions = rawPublishedQuestions.filter(
      (q) =>
        !isQuestionBlockedForStudents({
          stem: q.stem,
          explanation: q.explanation,
          options: revOptsByQ.get(q.id) ?? [],
          attachedImageUrl: q.imageUrl,
          sourcePageImageId: q.sourcePageImageId,
        })
    );
    const allowedPublishedIdSet = new Set(publishedQuestions.map((q) => q.id));

    const filteredDueMistakes = dueMistakes.filter((m) => allowedPublishedIdSet.has(m.questionId));

    const weakChapterQuestions: PlannerQuestionCandidate[] = publishedQuestions.map((q) => {
      const mastery = q.chapterId ? (masteryByChapter.get(q.chapterId) ?? 0.5) : 0.55;
      const yearBonus = q.studyYear === studyYear ? 0.25 : 0;
      // Lower mastery => higher priority score
      return {
        questionId: q.id,
        status: q.status,
        priorityScore: (1 - mastery) + yearBonus,
      };
    });

    // 4. Published questions aligned with upcoming exam priorities (user goals + published exam sets in user's study year)
    const userGoals = await this.db
      .select()
      .from(goals)
      .where(eq(goals.userId, userId))
      .all();

    const priorityModuleWeights = new Map<string, number>();
    for (const g of userGoals) {
      if (!g.moduleId) continue;
      let weight = 1.0;
      if (g.targetDate && g.targetDate >= todayIso) {
        const daysAway = Math.max(
          1,
          Math.ceil((Date.parse(`${g.targetDate}T00:00:00.000Z`) - now.getTime()) / 86_400_000)
        );
        weight += Math.max(0.2, 30 / daysAway);
      }
      priorityModuleWeights.set(
        g.moduleId,
        Math.max(priorityModuleWeights.get(g.moduleId) ?? 0, weight)
      );
    }

    const activeExamSets = await this.db
      .select({ moduleId: examSets.moduleId })
      .from(examSets)
      .innerJoin(modules, eq(examSets.moduleId, modules.id))
      .where(and(eq(examSets.isPublished, true), eq(modules.studyYear, studyYear)))
      .all();
    for (const es of activeExamSets) {
      priorityModuleWeights.set(es.moduleId, (priorityModuleWeights.get(es.moduleId) ?? 0) + 0.5);
    }

    const examPriorityQuestions: PlannerQuestionCandidate[] = publishedQuestions
      .filter((q) => priorityModuleWeights.has(q.moduleId) || q.studyYear === studyYear)
      .map((q) => ({
        questionId: q.id,
        status: q.status,
        priorityScore:
          (priorityModuleWeights.get(q.moduleId) ?? 0) + (q.studyYear === studyYear ? 0.4 : 0),
      }));

    const plan = buildSmartRevisionPlan({
      durationMinutes: parsed.data.durationMinutes,
      dueFlashcards,
      dueMistakes: filteredDueMistakes,
      weakChapterQuestions,
      examPriorityQuestions,
    });

    if (plan.items.length === 0) {
      throw new RetentionError(
        'No due flashcards, mistakes, or published questions are currently available for revision.',
        409,
        'EMPTY_REVISION_POOL'
      );
    }

    const sessionId = `rev-${crypto.randomUUID()}`;
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(revisionSessions)
        .values({
          id: sessionId,
          userId,
          durationMinutes: plan.durationMinutes,
          status: 'in_progress',
          targetItemCount: plan.items.length,
          completedItemCount: 0,
          startedAt: nowIso,
          completedAt: null,
          metadataJson: JSON.stringify({ countsByKind: plan.countsByKind }),
        })
        .run();

      for (const [index, item] of plan.items.entries()) {
        await tx
          .insert(revisionSessionItems)
          .values({
            id: `revi-${crypto.randomUUID()}`,
            sessionId,
            sortOrder: index,
            itemKind: item.itemKind,
            flashcardId: item.flashcardId,
            questionId: item.questionId,
            completedAt: null,
            rating: null,
            selectedLabelsJson: '[]',
            isCorrect: null,
            earnedScore: null,
          })
          .run();
      }
    });

    const created = (await this.db
      .select()
      .from(revisionSessions)
      .where(eq(revisionSessions.id, sessionId))
      .get())!;
    return this.hydrateRevisionSession(userId, created);
  }

  async getRevisionSession(userId: string, sessionId: string): Promise<RevisionSessionDto> {
    const row = await this.db
      .select()
      .from(revisionSessions)
      .where(and(eq(revisionSessions.id, sessionId), eq(revisionSessions.userId, userId)))
      .get();
    if (!row) {
      throw new RetentionError('Revision session not found', 404, 'REVISION_SESSION_NOT_FOUND');
    }
    return this.hydrateRevisionSession(userId, row);
  }

  async reviewRevisionFlashcard(
    userId: string,
    sessionId: string,
    itemId: string,
    input: unknown
  ): Promise<{
    card: FlashcardDto;
    session: RevisionSessionDto;
  }> {
    const sessionRow = await this.db
      .select()
      .from(revisionSessions)
      .where(and(eq(revisionSessions.id, sessionId), eq(revisionSessions.userId, userId)))
      .get();
    if (!sessionRow) {
      throw new RetentionError('Revision session not found', 404, 'REVISION_SESSION_NOT_FOUND');
    }

    const itemRow = await this.db
      .select()
      .from(revisionSessionItems)
      .where(and(eq(revisionSessionItems.id, itemId), eq(revisionSessionItems.sessionId, sessionId)))
      .get();
    if (!itemRow || itemRow.itemKind !== 'flashcard' || !itemRow.flashcardId) {
      throw new RetentionError('Revision flashcard item not found', 404, 'REVISION_ITEM_NOT_FOUND');
    }
    if (itemRow.completedAt !== null) {
      throw new RetentionError(
        'This revision item has already been reviewed',
        409,
        'REVISION_ITEM_ALREADY_COMPLETED'
      );
    }

    const reviewOutcome = await this.flashcardService.reviewFlashcard(
      userId,
      itemRow.flashcardId,
      input
    );

    const nowIso = this.nowFn().toISOString();
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(revisionSessionItems)
        .set({
          completedAt: nowIso,
          rating: reviewOutcome.reviewLog.rating,
        })
        .where(eq(revisionSessionItems.id, itemId))
        .run();

      const allItems = await tx
        .select({ completedAt: revisionSessionItems.completedAt })
        .from(revisionSessionItems)
        .where(eq(revisionSessionItems.sessionId, sessionId))
        .all();

      const completedCount = allItems.filter((i) => i.completedAt !== null).length;
      const allDone = completedCount >= allItems.length;

      await tx
        .update(revisionSessions)
        .set({
          completedItemCount: completedCount,
          status: allDone ? 'completed' : 'in_progress',
          completedAt: allDone ? nowIso : null,
        })
        .where(eq(revisionSessions.id, sessionId))
        .run();
    });

    return {
      card: reviewOutcome.card,
      session: await this.getRevisionSession(userId, sessionId),
    };
  }

  async revealRevisionQrocAnswer(
    userId: string,
    sessionId: string,
    itemId: string
  ): Promise<{
    questionId: string;
    modelAnswer: string;
    keywords: string[];
    explanation: string;
    hasOfficialCorrige: boolean;
    aiSolution: string | null;
    aiSolutionUpdatedAt: string | null;
  }> {
    const sessionRow = await this.db
      .select({ id: revisionSessions.id })
      .from(revisionSessions)
      .where(and(eq(revisionSessions.id, sessionId), eq(revisionSessions.userId, userId)))
      .get();
    if (!sessionRow) {
      throw new RetentionError('Revision session not found', 404, 'REVISION_SESSION_NOT_FOUND');
    }

    const itemRow = await this.db
      .select({ questionId: revisionSessionItems.questionId })
      .from(revisionSessionItems)
      .where(and(eq(revisionSessionItems.id, itemId), eq(revisionSessionItems.sessionId, sessionId)))
      .get();
    if (!itemRow || !itemRow.questionId) {
      throw new RetentionError('Revision question item not found', 404, 'REVISION_ITEM_NOT_FOUND');
    }

    const question = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        questionType: questions.questionType,
        modelAnswer: questions.modelAnswer,
        keywordsJson: questions.keywordsJson,
        explanation: questions.explanation,
        hasOfficialCorrige: questions.hasOfficialCorrige,
        aiSolution: questions.aiSolution,
        aiSolutionUpdatedAt: questions.aiSolutionUpdatedAt,
      })
      .from(questions)
      .where(eq(questions.id, itemRow.questionId))
      .get();
    if (!question || question.status !== 'published') {
      throw new RetentionError('Published question not found', 404, 'QUESTION_NOT_FOUND');
    }
    if (question.questionType !== 'QROC') {
      throw new RetentionError(
        'Model answer reveal is only available for QROC questions',
        400,
        'NOT_QROC_QUESTION'
      );
    }

    return {
      questionId: question.id,
      modelAnswer: question.modelAnswer ?? '',
      keywords: parseStoredKeywords(question.keywordsJson),
      explanation: question.explanation,
      hasOfficialCorrige: Boolean(question.hasOfficialCorrige),
      aiSolution: question.aiSolution ?? null,
      aiSolutionUpdatedAt: question.aiSolutionUpdatedAt ?? null,
    };
  }

  async answerRevisionQuestion(
    userId: string,
    sessionId: string,
    itemId: string,
    input: unknown
  ): Promise<{
    isCorrect: boolean;
    earnedScore: number;
    correctLabels: OptionLabel[];
    studentAnswerText?: string | null;
    modelAnswer?: string;
    keywords?: string[];
    explanation: string;
    session: RevisionSessionDto;
  }> {
    const parsed = answerRevisionQuestionSchema.safeParse(input);
    if (!parsed.success) {
      throw new RetentionError(
        parsed.error.issues[0]?.message ?? 'Invalid answer payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const sessionRow = await this.db
      .select()
      .from(revisionSessions)
      .where(and(eq(revisionSessions.id, sessionId), eq(revisionSessions.userId, userId)))
      .get();
    if (!sessionRow) {
      throw new RetentionError('Revision session not found', 404, 'REVISION_SESSION_NOT_FOUND');
    }

    const itemRow = await this.db
      .select()
      .from(revisionSessionItems)
      .where(and(eq(revisionSessionItems.id, itemId), eq(revisionSessionItems.sessionId, sessionId)))
      .get();
    if (!itemRow || !itemRow.questionId) {
      throw new RetentionError('Revision question item not found', 404, 'REVISION_ITEM_NOT_FOUND');
    }
    if (itemRow.completedAt !== null) {
      throw new RetentionError(
        'This revision question has already been answered',
        409,
        'REVISION_ITEM_ALREADY_COMPLETED'
      );
    }

    const question = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, itemRow.questionId))
      .get();
    if (!question || question.status !== 'published') {
      throw new RetentionError('Published question not found', 404, 'QUESTION_NOT_FOUND');
    }

    let selectedLabels: OptionLabel[] = [];
    let correctLabels: OptionLabel[] = [];
    let studentAnswerText: string | null = null;
    let qrocModelAnswer: string | undefined;
    let qrocKeywords: string[] | undefined;
    let scoreRes: { isCorrect: boolean; earnedScore: number; maxScore: 1 };

    if (question.questionType === 'QROC') {
      if (parsed.data.selfGradeScore === undefined) {
        throw new RetentionError(
          'QROC submission requires selfGradeScore (0, 0.5, or 1)',
          400,
          'QROC_SELF_GRADE_REQUIRED'
        );
      }
      try {
        const valid = validateQrocSelfGradeScore(parsed.data.selfGradeScore);
        scoreRes = scoreQrocSelfGrade(valid);
      } catch (err) {
        if (err instanceof ScoringError) {
          throw new RetentionError(err.message, err.statusCode, err.code);
        }
        throw err;
      }
      studentAnswerText = (parsed.data.studentAnswerText ?? '').trim();
      qrocModelAnswer = question.modelAnswer ?? '';
      qrocKeywords = parseStoredKeywords(question.keywordsJson);
    } else {
      if (!parsed.data.selectedLabels || parsed.data.selectedLabels.length === 0) {
        throw new RetentionError('Select at least one option', 400, 'VALIDATION_ERROR');
      }
      const optionRows = await this.db
        .select()
        .from(questionOptions)
        .where(eq(questionOptions.questionId, question.id))
        .orderBy(asc(questionOptions.sortOrder))
        .all();
      const availableLabels = optionRows.map((o) => o.label as OptionLabel);
      correctLabels = normalizeOptionLabels(
        optionRows.filter((o) => Boolean(o.isCorrect)).map((o) => o.label)
      );

      try {
        selectedLabels = validateStudentSelection(
          question.questionType as QuestionType,
          parsed.data.selectedLabels,
          availableLabels
        );
        scoreRes = scoreQuestion(
          question.scoringMode as ScoringMode,
          question.questionType as QuestionType,
          correctLabels,
          selectedLabels,
          availableLabels.length
        );
      } catch (err) {
        if (err instanceof ScoringError) {
          throw new RetentionError(err.message, err.statusCode, err.code);
        }
        throw err;
      }
    }

    const nowIso = this.nowFn().toISOString();
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(revisionSessionItems)
        .set({
          completedAt: nowIso,
          selectedLabelsJson: JSON.stringify(selectedLabels),
          studentAnswerText,
          isCorrect: scoreRes.isCorrect,
          earnedScore: scoreRes.earnedScore,
        })
        .where(eq(revisionSessionItems.id, itemId))
        .run();

      await recordQuestionOutcomeTx(tx, {
        userId,
        questionId: question.id,
        chapterId: question.chapterId ?? null,
        isCorrect: scoreRes.isCorrect,
        earnedScore: scoreRes.earnedScore,
        nowIso,
        updateDailyActivity: true,
      });

      const allItems = await tx
        .select({ completedAt: revisionSessionItems.completedAt })
        .from(revisionSessionItems)
        .where(eq(revisionSessionItems.sessionId, sessionId))
        .all();

      const completedCount = allItems.filter((i) => i.completedAt !== null).length;
      const allDone = completedCount >= allItems.length;

      await tx
        .update(revisionSessions)
        .set({
          completedItemCount: completedCount,
          status: allDone ? 'completed' : 'in_progress',
          completedAt: allDone ? nowIso : null,
        })
        .where(eq(revisionSessions.id, sessionId))
        .run();
    });

    return {
      isCorrect: scoreRes.isCorrect,
      earnedScore: scoreRes.earnedScore,
      correctLabels,
      ...(question.questionType === 'QROC'
        ? {
            studentAnswerText,
            modelAnswer: qrocModelAnswer,
            keywords: qrocKeywords,
          }
        : {}),
      explanation: question.explanation,
      session: await this.getRevisionSession(userId, sessionId),
    };
  }

  async createGoal(userId: string, input: unknown) {
    const parsed = createGoalSchema.safeParse(input);
    if (!parsed.success) {
      throw new RetentionError(
        parsed.error.issues[0]?.message ?? 'Invalid study goal',
        400,
        'VALIDATION_ERROR'
      );
    }

    if (parsed.data.moduleId) {
      const mod = await this.db
        .select({ id: modules.id })
        .from(modules)
        .where(eq(modules.id, parsed.data.moduleId))
        .get();
      if (!mod) {
        throw new RetentionError('Module not found', 404, 'MODULE_NOT_FOUND');
      }
    }

    const id = `gol-${crypto.randomUUID()}`;
    await this.db
      .insert(goals)
      .values({
        id,
        userId,
        moduleId: parsed.data.moduleId ?? null,
        title: parsed.data.title,
        targetDate: parsed.data.targetDate ?? null,
        dailyQuestionTarget: parsed.data.dailyQuestionTarget,
        createdAt: this.nowFn().toISOString(),
      })
      .run();

    return (await this.db.select().from(goals).where(eq(goals.id, id)).get())!;
  }

  async deleteGoal(userId: string, goalId: string): Promise<void> {
    const existing = await this.db.select().from(goals).where(eq(goals.id, goalId)).get();
    if (!existing) {
      throw new RetentionError('Goal not found', 404, 'GOAL_NOT_FOUND');
    }
    if (existing.userId !== userId) {
      throw new RetentionError('Forbidden', 403, 'GOAL_FORBIDDEN');
    }
    await this.db.delete(goals).where(eq(goals.id, goalId)).run();
  }

  async getLearningDashboard(userId: string): Promise<LearningDashboardDto> {
    const now = this.nowFn();
    const todayUtc = getUtcDateKey(now);
    const endOfTodayIso = `${todayUtc}T23:59:59.999Z`;
    const nowIso = now.toISOString();

    const visibleDecks = await this.flashcardService.listVisibleDecks(userId);
    const deckIds = visibleDecks.map((d) => d.id);

    let allCardIds: string[] = [];
    if (deckIds.length > 0) {
      allCardIds = (
        await this.db
          .select({ id: flashcards.id })
          .from(flashcards)
          .where(inArray(flashcards.deckId, deckIds))
          .all()
      ).map((c) => c.id);
    }

    const userCardStates =
      allCardIds.length > 0
        ? await this.db
            .select()
            .from(cardStates)
            .where(and(eq(cardStates.userId, userId), inArray(cardStates.flashcardId, allCardIds)))
            .all()
        : [];
    const stateByCardId = new Map(userCardStates.map((s) => [s.flashcardId, s]));

    let cardsDueNow = 0;
    let cardsDueToday = 0;
    const dueByDate = new Map<string, number>();

    for (const cardId of allCardIds) {
      const st = stateByCardId.get(cardId);
      if (!st) {
        cardsDueNow += 1;
        cardsDueToday += 1;
        dueByDate.set(todayUtc, (dueByDate.get(todayUtc) ?? 0) + 1);
      } else {
        if (st.dueAt <= nowIso) cardsDueNow += 1;
        if (st.dueAt <= endOfTodayIso) {
          cardsDueToday += 1;
          dueByDate.set(todayUtc, (dueByDate.get(todayUtc) ?? 0) + 1);
        } else {
          const dayKey = st.dueAt.slice(0, 10);
          dueByDate.set(dayKey, (dueByDate.get(dayKey) ?? 0) + 1);
        }
      }
    }

    // Cards reviewed today directly from review_logs for exact accuracy
    const startOfTodayIso = `${todayUtc}T00:00:00.000Z`;
    const reviewedTodayRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reviewLogs)
      .where(
        and(
          eq(reviewLogs.userId, userId),
          sql`${reviewLogs.reviewedAt} >= ${startOfTodayIso}`,
          sql`${reviewLogs.reviewedAt} <= ${endOfTodayIso}`
        )
      )
      .get();
    const cardsReviewedToday = Number(reviewedTodayRow?.count ?? 0);

    // Daily activity & streak
    const activityRows = await this.db
      .select()
      .from(dailyActivity)
      .where(eq(dailyActivity.userId, userId))
      .all();
    const todayActivity = activityRows.find((a) => a.activityDate === todayUtc);
    const questionsAnsweredToday = todayActivity?.questionsAnswered ?? 0;

    const activeDates = activityRows
      .filter((a) => a.questionsAnswered > 0 || a.flashcardsReviewed > 0)
      .map((a) => a.activityDate);
    const currentStreakDays = computeStudyStreak(activeDates, todayUtc);

    // Mistakes summary (strictly published questions)
    const { entries: mistakeList, counts: mistakesSummary } = await this.listMistakes(userId);
    const mistakeDueByDate = new Map<string, number>();
    for (const m of mistakeList) {
      if (m.status === 'mastered') continue;
      if (!m.nextReviewAt || m.nextReviewAt <= endOfTodayIso) {
        mistakeDueByDate.set(todayUtc, (mistakeDueByDate.get(todayUtc) ?? 0) + 1);
      } else {
        const dKey = m.nextReviewAt.slice(0, 10);
        mistakeDueByDate.set(dKey, (mistakeDueByDate.get(dKey) ?? 0) + 1);
      }
    }

    // 7-day upcoming schedule starting today
    const baseMs = Date.parse(`${todayUtc}T00:00:00.000Z`);
    const upcomingSchedule = Array.from({ length: 7 }, (_, offset) => {
      const dateStr = new Date(baseMs + offset * 86_400_000).toISOString().slice(0, 10);
      return {
        date: dateStr,
        dueFlashcards: dueByDate.get(dateStr) ?? 0,
        dueMistakes: mistakeDueByDate.get(dateStr) ?? 0,
      };
    });

    // Chapter progress (topic_mastery)
    const masteryRows = await this.db
      .select({
        chapterId: topicMastery.chapterId,
        masteryEstimate: topicMastery.masteryEstimate,
        sampleCount: topicMastery.sampleCount,
        chapterTitleFr: chapters.titleFr,
        chapterTitleAr: chapters.titleAr,
        moduleCode: modules.code,
      })
      .from(topicMastery)
      .innerJoin(chapters, eq(topicMastery.chapterId, chapters.id))
      .innerJoin(modules, eq(chapters.moduleId, modules.id))
      .where(eq(topicMastery.userId, userId))
      .orderBy(asc(topicMastery.masteryEstimate))
      .limit(12)
      .all();

    const chapterProgress = masteryRows.map((row) => ({
      chapterId: row.chapterId,
      moduleCode: row.moduleCode,
      chapterTitleFr: row.chapterTitleFr,
      chapterTitleAr: row.chapterTitleAr,
      masteryPercent: Math.round(row.masteryEstimate * 100),
      sampleCount: row.sampleCount,
    }));

    // User study goals & daily target
    const goalRows = await this.db
      .select({
        id: goals.id,
        moduleId: goals.moduleId,
        moduleCode: modules.code,
        title: goals.title,
        targetDate: goals.targetDate,
        dailyQuestionTarget: goals.dailyQuestionTarget,
      })
      .from(goals)
      .leftJoin(modules, eq(goals.moduleId, modules.id))
      .where(eq(goals.userId, userId))
      .orderBy(asc(goals.targetDate), desc(goals.createdAt))
      .all();

    const dailyTarget = goalRows[0]?.dailyQuestionTarget ?? 20;
    const completedUnitsToday = questionsAnsweredToday + cardsReviewedToday;
    const dailyProgressPercent = Math.min(
      100,
      Math.round((completedUnitsToday / Math.max(1, dailyTarget)) * 100)
    );

    const activeRev = await this.db
      .select()
      .from(revisionSessions)
      .where(
        and(eq(revisionSessions.userId, userId), eq(revisionSessions.status, 'in_progress'))
      )
      .orderBy(desc(revisionSessions.startedAt))
      .get();

    const dueMistakesCount = mistakeList.filter(
      (m) => m.status !== 'mastered' && (!m.nextReviewAt || m.nextReviewAt <= nowIso)
    ).length;

    const publishedQuestionsCountRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(and(eq(questions.status, 'published'), eq(modules.isActive, true)))
      .get();
    const publishedQuestionsCount = Number(publishedQuestionsCountRow?.count ?? 0);
    const totalAvailableCount = cardsDueNow + dueMistakesCount + publishedQuestionsCount;

    return {
      cardsDueToday,
      cardsDueNow,
      cardsReviewedToday,
      questionsAnsweredToday,
      dailyTarget,
      dailyProgressPercent,
      currentStreakDays,
      mistakesSummary: {
        open: mistakesSummary.open,
        learning: mistakesSummary.learning,
        mastered: mistakesSummary.mastered,
        total: mistakesSummary.all,
      },
      upcomingSchedule,
      chapterProgress,
      goals: goalRows.map((g) => ({
        id: g.id,
        moduleId: g.moduleId ?? null,
        moduleCode: g.moduleCode ?? null,
        title: g.title,
        targetDate: g.targetDate ?? null,
        dailyQuestionTarget: g.dailyQuestionTarget,
      })),
      activeRevisionSession: activeRev
        ? {
            id: activeRev.id,
            durationMinutes: activeRev.durationMinutes,
            completedItemCount: activeRev.completedItemCount,
            totalItems: activeRev.targetItemCount,
            startedAt: activeRev.startedAt,
          }
        : null,
      revisionAvailability: {
        dueFlashcardsCount: cardsDueNow,
        dueMistakesCount,
        publishedQuestionsCount,
        totalAvailableCount,
        canStartSession: totalAvailableCount > 0,
      },
    };
  }
}
