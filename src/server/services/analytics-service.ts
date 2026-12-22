import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { resolveDb, type AppDatabase, type DatabaseOrConnection } from '../db/client';
import {
  attemptItems,
  attempts,
  auditLog,
  cardStates,
  chapters,
  decks,
  examSets,
  examTemplates,
  flashcards,
  goals,
  mistakeEntries,
  mistakeRetryLogs,
  modules,
  questions,
  reports,
  reviewLogs,
  revisionSessionItems,
  revisionSessions,
  topicMastery,
  users,
} from '../db/schema';
import {
  addCalendarDays,
  CHAPTER_CONFIDENCE_THRESHOLD,
  computeAccuracyMetrics,
  computeBetaPosterior,
  computeModuleReadiness,
  deduplicateAnswerEvents,
  enumerateLocalDates,
  getIsoWeekInfo,
  MODULE_CONFIDENCE_THRESHOLD,
  round2,
  toLocalDateKey,
  validateIanaTimeZone,
  type GradedAnswerEvent,
  type ModuleReadinessResult,
  type ReadinessBucketInput,
} from './analytics-math';
import { computeStudyStreak } from './smart-revision-planner';

export class AnalyticsError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'ANALYTICS_ERROR'
  ) {
    super(message);
  }
}

export interface StudentAnalyticsDto {
  generatedAt: string;
  timezone: {
    iana: string;
    source: 'query' | 'profile' | 'default_utc';
  };
  methodology: {
    accuracyFormula: string;
    fullCreditDefinition: string;
    chapterPrior: string;
    chapterConfidenceThreshold: number;
    moduleConfidenceThreshold: number;
    readinessWeightsWithExam: { mastery: number; coverage: number; exam: number };
    readinessWeightsNoExam: { mastery: number; coverage: number };
    readinessBands: { needsWorkBelow: number; developingBelow: number; readyAtOrAbove: number };
    limitations: string[];
  };
  overview: {
    overallAccuracyPercent: number | null;
    fullCreditRatePercent: number | null;
    totalAnswerAttempts: number;
    distinctQuestionsAnswered: number;
    fullCreditCount: number;
    partialCreditCount: number;
    zeroCreditCount: number;
    practiceSummary: {
      attemptsCount: number;
      completedCount: number;
      answeredItemsCount: number;
      meanAccuracyPercent: number | null;
      fullCreditRatePercent: number | null;
    };
    examSummary: {
      finishedExamsCount: number;
      meanScorePercent: number | null;
      bestScorePercent: number | null;
      latestScorePercent: number | null;
      latestDeltaPercent: number | null;
      totalTimeSpentSeconds: number;
      avgTimeSpentSeconds: number | null;
      answeredItemsAccuracyPercent: number | null;
    };
    retentionSummary: {
      cardsReviewedTotal: number;
      activeCardsCount: number;
      currentStreakDays: number;
      openMistakesCount: number;
      learningMistakesCount: number;
      masteredMistakesCount: number;
    };
    todayProgress: {
      localDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      totalActions: number;
      dailyTarget: number;
      progressPercent: number;
    };
    weeklyProgress: {
      isoWeek: string;
      weekStartDate: string;
      weekEndDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      activeDaysCount: number;
      examsCompleted: number;
    };
  };
  scoreTrends: {
    windowDays: number;
    dailySeries: Array<{
      date: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      accuracyPercent: number | null;
      fullCreditRatePercent: number | null;
    }>;
    weeklySeries: Array<{
      isoWeek: string;
      weekStartDate: string;
      weekEndDate: string;
      questionsAnswered: number;
      flashcardsReviewed: number;
      activeDaysCount: number;
      accuracyPercent: number | null;
      examsCount: number;
      examMeanScorePercent: number | null;
    }>;
    examTimeline: Array<{
      attemptId: string;
      titleFr: string;
      titleAr: string;
      moduleId: string | null;
      moduleCode: string | null;
      submittedAt: string;
      localDate: string;
      scorePercent: number;
      deltaFromPreviousPercent: number | null;
      timeSpentSeconds: number;
      scoringMode: 'strict' | 'partial';
      status: 'submitted' | 'expired';
    }>;
  };
  chapterMastery: Array<{
    chapterId: string;
    moduleId: string;
    moduleCode: string;
    moduleTitleFr: string;
    moduleTitleAr: string;
    chapterTitleFr: string;
    chapterTitleAr: string;
    publishedQuestionsCount: number;
    distinctQuestionsAnswered: number;
    totalAnswerAttempts: number;
    sampleCount: number;
    fullCreditCount: number;
    partialCreditCount: number;
    incorrectCount: number;
    alpha: number;
    beta: number;
    posteriorMasteryPercent: number;
    isEvaluated: boolean;
    lowConfidence: boolean;
    confidenceThreshold: number;
    recentTrendDeltaPercent: number | null;
  }>;
  moduleReadiness: Array<
    ModuleReadinessResult & {
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      moduleTitleFr: string;
      moduleTitleAr: string;
    }
  >;
  examPerformance: {
    attempts: Array<{
      attemptId: string;
      mode: 'exam_set' | 'exam_template';
      titleFr: string;
      titleAr: string;
      moduleId: string | null;
      moduleCode: string | null;
      scoringMode: 'strict' | 'partial';
      status: 'submitted' | 'expired';
      startedAt: string;
      submittedAt: string;
      localDate: string;
      durationMinutes: number;
      timeSpentSeconds: number;
      totalQuestions: number;
      answeredCount: number;
      unansweredCount: number;
      correctCount: number;
      scorePercent: number;
      deltaFromPreviousPercent: number | null;
      deltaFromPreviousSameModulePercent: number | null;
      trendDirection: 'improved' | 'regressed' | 'steady' | 'baseline';
    }>;
    chapterPerformance: Array<{
      chapterId: string | null;
      moduleCode: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      isVirtualUnassigned: boolean;
      totalQuestions: number;
      answeredCount: number;
      correctCount: number;
      accuracyPercent: number;
    }>;
  };
  weaknessAnalysis: {
    weakestChapters: Array<{
      chapterId: string;
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      chapterTitleFr: string;
      chapterTitleAr: string;
      posteriorMasteryPercent: number;
      distinctQuestionsAnswered: number;
      totalAnswerAttempts: number;
      lowConfidence: boolean;
      openMistakesCount: number;
    }>;
    mostFrequentlyMissedQuestions: Array<{
      questionId: string;
      stem: string;
      questionType: 'QCS' | 'QCM' | 'QROC';
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      wrongCount: number;
      attemptsCount: number;
      missRatePercent: number | null;
      mistakeStatus: 'open' | 'learning' | 'mastered';
      consecutiveCorrect: number;
      lastMissedAt: string;
    }>;
    repeatedMistakes: Array<{
      questionId: string;
      stem: string;
      moduleId: string;
      moduleCode: string;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      wrongCount: number;
      mistakeStatus: 'open' | 'learning' | 'mastered';
      lastMissedAt: string;
    }>;
    topicsNeedingRevision: Array<{
      moduleId: string;
      moduleCode: string;
      studyYear: number;
      moduleTitleFr: string;
      moduleTitleAr: string;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      reasonCode: 'low_mastery' | 'open_mistakes' | 'due_flashcards' | 'low_readiness';
      masteryPercent: number | null;
      openMistakesCount: number;
      dueFlashcardsCount: number;
      lowConfidence: boolean;
      recommendedAction: 'practice_chapter' | 'practice_incorrect' | 'revise_queue';
    }>;
  };
}

export interface AdminAnalyticsDto {
  generatedAt: string;
  students: {
    totalRegisteredStudents: number;
    activeRegisteredStudents: number;
    activeStudentsLast7Days: number;
    activeStudentsLast30Days: number;
    byStudyYear: Array<{ studyYear: number; count: number }>;
  };
  questionsByStatus: {
    draft: number;
    in_review: number;
    published: number;
    flagged: number;
    retired: number;
    total: number;
    qcsCount: number;
    qcmCount: number;
    qrocCount: number;
  };
  mostPracticedModules: Array<{
    moduleId: string;
    moduleCode: string;
    studyYear: number;
    titleFr: string;
    titleAr: string;
    publishedQuestionsCount: number;
    totalAttempts: number;
    distinctLearners: number;
    meanAccuracyPercent: number | null;
    fullCreditRatePercent: number | null;
  }>;
  aggregateQuestionPerformance: {
    totalPublishedQuestions: number;
    totalAnswerEvents: number;
    overallMeanAccuracyPercent: number | null;
    overallFullCreditRatePercent: number | null;
    finishedExamsCount: number;
    meanExamScorePercent: number | null;
    totalFlashcardReviews: number;
    hardestPublishedQuestions: Array<{
      questionId: string;
      moduleCode: string;
      questionType: 'QCS' | 'QCM' | 'QROC';
      difficulty: number;
      stem: string;
      attemptsCount: number;
      meanAccuracyPercent: number;
      fullCreditRatePercent: number;
    }>;
  };
  contentReviewActivity: {
    openReportsCount: number;
    resolvedReportsCount: number;
    actionsLast30Days: Array<{ action: string; count: number }>;
    dailySeriesLast14Days: Array<{
      date: string;
      publishedCount: number;
      reviewedCount: number;
      flaggedOrRetiredCount: number;
      importedCount: number;
    }>;
  };
}

interface ResolvedExamMetadata {
  titleFr: string;
  titleAr: string;
  moduleId: string | null;
  moduleCode: string | null;
  durationMinutes: number;
  scoringMode: 'strict' | 'partial';
}

function hasNonEmptySelection(selectedLabelsJson: string): boolean {
  try {
    const parsed = JSON.parse(selectedLabelsJson);
    return Array.isArray(parsed) && parsed.length > 0;
  } catch {
    return false;
  }
}

function hasAttemptResponse(row: {
  selectedLabelsJson: string;
  studentAnswerText?: string | null;
  answeredAt?: string | null;
}): boolean {
  if (hasNonEmptySelection(row.selectedLabelsJson)) return true;
  if (row.studentAnswerText && row.studentAnswerText.trim().length > 0) return true;
  if (row.answeredAt !== null && row.answeredAt !== undefined) return true;
  return false;
}

export class AnalyticsService {
  private readonly db: AppDatabase;

  constructor(
    dbOrConn: DatabaseOrConnection,
    private readonly nowFn: () => Date = () => new Date()
  ) {
    this.db = resolveDb(dbOrConn);
  }

  private async resolveStudentTimeZone(
    userId: string,
    requestedTz?: string
  ): Promise<{ iana: string; source: 'query' | 'profile' | 'default_utc' }> {
    if (requestedTz !== undefined && requestedTz.trim().length > 0) {
      const valid = validateIanaTimeZone(requestedTz);
      if (!valid) {
        throw new AnalyticsError('Invalid IANA timezone identifier', 400, 'INVALID_TIMEZONE');
      }
      return { iana: valid, source: 'query' };
    }

    const userRow = await this.db
      .select({ preferredTimezone: users.preferredTimezone })
      .from(users)
      .where(eq(users.id, userId))
      .get();

    if (userRow?.preferredTimezone) {
      const valid = validateIanaTimeZone(userRow.preferredTimezone);
      if (valid) {
        return { iana: valid, source: 'profile' };
      }
    }

    return { iana: 'UTC', source: 'default_utc' };
  }

  private async collectStudentGradedEvents(userId: string): Promise<{
    events: GradedAnswerEvent[];
    practiceAttemptsRows: Array<{
      id: string;
      status: string;
      startedAt: string;
      submittedAt: string | null;
    }>;
    finishedExamRows: Array<{
      attempt: typeof attempts.$inferSelect;
      examSetModuleId: string | null;
      examSetTitleFr: string | null;
      examSetTitleAr: string | null;
      examSetDuration: number | null;
      examTemplateModuleId: string | null;
      examTemplateTitleFr: string | null;
      examTemplateTitleAr: string | null;
      examTemplateDuration: number | null;
    }>;
    finishedExamItems: Array<{
      attemptId: string;
      questionId: string;
      moduleId: string;
      chapterId: string | null;
      selectedLabelsJson: string;
      studentAnswerText: string | null;
      answeredAt: string | null;
      isCorrect: boolean | null;
      earnedScore: number | null;
    }>;
  }> {
    // 1. Practice + Exam attempts belonging strictly to userId
    const userAttempts = await this.db
      .select({
        attempt: attempts,
        examSetModuleId: examSets.moduleId,
        examSetTitleFr: examSets.titleFr,
        examSetTitleAr: examSets.titleAr,
        examSetDuration: examSets.durationMinutes,
        examTemplateModuleId: examTemplates.moduleId,
        examTemplateTitleFr: examTemplates.titleFr,
        examTemplateTitleAr: examTemplates.titleAr,
        examTemplateDuration: examTemplates.durationMinutes,
      })
      .from(attempts)
      .leftJoin(examSets, eq(attempts.examSetId, examSets.id))
      .leftJoin(examTemplates, eq(attempts.examTemplateId, examTemplates.id))
      .where(eq(attempts.userId, userId))
      .all();

    const practiceAttemptsRows = userAttempts
      .filter((r) => r.attempt.mode === 'practice')
      .map((r) => ({
        id: r.attempt.id,
        status: r.attempt.status,
        startedAt: r.attempt.startedAt,
        submittedAt: r.attempt.submittedAt ?? null,
      }));

    const finishedExamRows = userAttempts.filter(
      (r) =>
        (r.attempt.mode === 'exam_set' || r.attempt.mode === 'exam_template') &&
        (r.attempt.status === 'submitted' || r.attempt.status === 'expired') &&
        r.attempt.scorePercent !== null
    );

    const attemptItemRows = await this.db
      .select({
        id: attemptItems.id,
        attemptId: attemptItems.attemptId,
        questionId: attemptItems.questionId,
        selectedLabelsJson: attemptItems.selectedLabelsJson,
        studentAnswerText: attemptItems.studentAnswerText,
        isCorrect: attemptItems.isCorrect,
        earnedScore: attemptItems.earnedScore,
        answeredAt: attemptItems.answeredAt,
        attemptMode: attempts.mode,
        attemptStatus: attempts.status,
        attemptSubmittedAt: attempts.submittedAt,
        attemptScorePercent: attempts.scorePercent,
        moduleId: questions.moduleId,
        chapterId: questions.chapterId,
      })
      .from(attemptItems)
      .innerJoin(attempts, eq(attemptItems.attemptId, attempts.id))
      .innerJoin(questions, eq(attemptItems.questionId, questions.id))
      .where(eq(attempts.userId, userId))
      .all();

    const rawEvents: GradedAnswerEvent[] = [];
    const finishedExamItems: Array<{
      attemptId: string;
      questionId: string;
      moduleId: string;
      chapterId: string | null;
      selectedLabelsJson: string;
      studentAnswerText: string | null;
      answeredAt: string | null;
      isCorrect: boolean | null;
      earnedScore: number | null;
    }> = [];

    for (const row of attemptItemRows) {
      const isExam = row.attemptMode === 'exam_set' || row.attemptMode === 'exam_template';
      const isFinishedExam =
        isExam &&
        (row.attemptStatus === 'submitted' || row.attemptStatus === 'expired') &&
        row.attemptScorePercent !== null;

      if (isFinishedExam) {
        finishedExamItems.push({
          attemptId: row.attemptId,
          questionId: row.questionId,
          moduleId: row.moduleId,
          chapterId: row.chapterId ?? null,
          selectedLabelsJson: row.selectedLabelsJson,
          studentAnswerText: row.studentAnswerText ?? null,
          answeredAt: row.answeredAt ?? null,
          isCorrect: row.isCorrect ?? null,
          earnedScore: row.earnedScore ?? null,
        });
      }

      if (row.earnedScore === null || row.earnedScore === undefined) {
        continue;
      }
      if (!hasAttemptResponse(row)) {
        // Unanswered exam items remain 0 inside exam scorePercent, but are NOT counted as answered items
        continue;
      }

      if (row.attemptMode === 'practice') {
        if (!row.answeredAt) continue;
        rawEvents.push({
          eventKey: `att:${row.id}`,
          source: 'practice',
          questionId: row.questionId,
          moduleId: row.moduleId,
          chapterId: row.chapterId ?? null,
          earnedScore: row.earnedScore,
          isCorrect: Boolean(row.isCorrect),
          answeredAt: row.answeredAt,
        });
      } else if (isFinishedExam) {
        const ts = row.answeredAt ?? row.attemptSubmittedAt;
        if (!ts) continue;
        rawEvents.push({
          eventKey: `att:${row.id}`,
          source: 'exam',
          questionId: row.questionId,
          moduleId: row.moduleId,
          chapterId: row.chapterId ?? null,
          earnedScore: row.earnedScore,
          isCorrect: Boolean(row.isCorrect),
          answeredAt: ts,
        });
      }
    }

    // 2. Smart Revision answered question items
    const revItemRows = await this.db
      .select({
        id: revisionSessionItems.id,
        questionId: revisionSessionItems.questionId,
        completedAt: revisionSessionItems.completedAt,
        isCorrect: revisionSessionItems.isCorrect,
        earnedScore: revisionSessionItems.earnedScore,
        moduleId: questions.moduleId,
        chapterId: questions.chapterId,
      })
      .from(revisionSessionItems)
      .innerJoin(revisionSessions, eq(revisionSessionItems.sessionId, revisionSessions.id))
      .innerJoin(questions, eq(revisionSessionItems.questionId, questions.id))
      .where(
        and(
          eq(revisionSessions.userId, userId),
          sql`${revisionSessionItems.questionId} IS NOT NULL`,
          sql`${revisionSessionItems.completedAt} IS NOT NULL`,
          sql`${revisionSessionItems.earnedScore} IS NOT NULL`
        )
      )
      .all();

    for (const row of revItemRows) {
      if (!row.questionId || !row.completedAt || row.earnedScore === null) continue;
      rawEvents.push({
        eventKey: `rev:${row.id}`,
        source: 'revision',
        questionId: row.questionId,
        moduleId: row.moduleId,
        chapterId: row.chapterId ?? null,
        earnedScore: row.earnedScore,
        isCorrect: Boolean(row.isCorrect),
        answeredAt: row.completedAt,
      });
    }

    // 3. Mistake Notebook individual retries (mistake_retry_logs)
    const retryRows = await this.db
      .select({
        id: mistakeRetryLogs.id,
        questionId: mistakeRetryLogs.questionId,
        isCorrect: mistakeRetryLogs.isCorrect,
        earnedScore: mistakeRetryLogs.earnedScore,
        retriedAt: mistakeRetryLogs.retriedAt,
        moduleId: questions.moduleId,
        chapterId: questions.chapterId,
      })
      .from(mistakeRetryLogs)
      .innerJoin(questions, eq(mistakeRetryLogs.questionId, questions.id))
      .where(eq(mistakeRetryLogs.userId, userId))
      .all();

    for (const row of retryRows) {
      rawEvents.push({
        eventKey: `mis:${row.id}`,
        source: 'mistake_retry',
        questionId: row.questionId,
        moduleId: row.moduleId,
        chapterId: row.chapterId ?? null,
        earnedScore: row.earnedScore,
        isCorrect: Boolean(row.isCorrect),
        answeredAt: row.retriedAt,
      });
    }

    const events = deduplicateAnswerEvents(rawEvents).sort((a, b) =>
      a.answeredAt.localeCompare(b.answeredAt)
    );

    return {
      events,
      practiceAttemptsRows,
      finishedExamRows,
      finishedExamItems,
    };
  }

  private resolveExamMeta(
    row: {
      attempt: typeof attempts.$inferSelect;
      examSetModuleId: string | null;
      examSetTitleFr: string | null;
      examSetTitleAr: string | null;
      examSetDuration: number | null;
      examTemplateModuleId: string | null;
      examTemplateTitleFr: string | null;
      examTemplateTitleAr: string | null;
      examTemplateDuration: number | null;
    },
    moduleCodeMap: Map<string, string>
  ): ResolvedExamMetadata {
    let parsedMeta: Partial<ResolvedExamMetadata> = {};
    if (row.attempt.examMetadataJson) {
      try {
        parsedMeta = JSON.parse(row.attempt.examMetadataJson) as Partial<ResolvedExamMetadata>;
      } catch {
        parsedMeta = {};
      }
    }

    const moduleId =
      parsedMeta.moduleId ?? row.examSetModuleId ?? row.examTemplateModuleId ?? null;
    const moduleCode =
      parsedMeta.moduleCode ?? (moduleId ? moduleCodeMap.get(moduleId) ?? null : null);

    return {
      titleFr:
        parsedMeta.titleFr ?? row.examSetTitleFr ?? row.examTemplateTitleFr ?? 'Examen simulé',
      titleAr:
        parsedMeta.titleAr ?? row.examSetTitleAr ?? row.examTemplateTitleAr ?? 'امتحان تجريبي',
      moduleId,
      moduleCode,
      durationMinutes:
        parsedMeta.durationMinutes ?? row.examSetDuration ?? row.examTemplateDuration ?? 60,
      scoringMode:
        (row.attempt.scoringMode as 'strict' | 'partial') ?? parsedMeta.scoringMode ?? 'strict',
    };
  }

  async getStudentAnalytics(
    userId: string,
    options?: { timeZone?: string; windowDays?: number }
  ): Promise<StudentAnalyticsDto> {
    const tz = await this.resolveStudentTimeZone(userId, options?.timeZone);
    const windowDays =
      options?.windowDays && [7, 14, 30, 90].includes(options.windowDays)
        ? options.windowDays
        : 30;

    const now = this.nowFn();
    const nowIso = now.toISOString();
    const todayLocal = toLocalDateKey(nowIso, tz.iana) ?? nowIso.slice(0, 10);
    const todayWeek = getIsoWeekInfo(todayLocal);

    const { events, practiceAttemptsRows, finishedExamRows, finishedExamItems } =
      await this.collectStudentGradedEvents(userId);

    // Load active curriculum & published questions
    const activeModules = await this.db
      .select()
      .from(modules)
      .where(eq(modules.isActive, true))
      .orderBy(asc(modules.studyYear), asc(modules.sortOrder))
      .all();

    const activeChapters = await this.db
      .select()
      .from(chapters)
      .where(eq(chapters.isActive, true))
      .orderBy(asc(chapters.sortOrder))
      .all();

    const publishedQRows = await this.db
      .select({
        id: questions.id,
        moduleId: questions.moduleId,
        chapterId: questions.chapterId,
        questionType: questions.questionType,
        stem: questions.stem,
        difficulty: questions.difficulty,
      })
      .from(questions)
      .where(eq(questions.status, 'published'))
      .all();

    const moduleMap = new Map(activeModules.map((m) => [m.id, m]));
    const moduleCodeMap = new Map(activeModules.map((m) => [m.id, m.code]));
    const chapterMap = new Map(activeChapters.map((c) => [c.id, c]));
    const publishedSet = new Set(publishedQRows.map((q) => q.id));

    // Overall accuracy & practice breakdown
    const overallAcc = computeAccuracyMetrics(events);
    const practiceEvents = events.filter((e) => e.source === 'practice');
    const practiceAcc = computeAccuracyMetrics(practiceEvents);
    const examItemEvents = events.filter((e) => e.source === 'exam');
    const examItemsAcc = computeAccuracyMetrics(examItemEvents);

    // Flashcard reviews from review_logs (never double-counted from revision_session_items)
    const userReviews = await this.db
      .select({
        id: reviewLogs.id,
        reviewedAt: reviewLogs.reviewedAt,
      })
      .from(reviewLogs)
      .where(eq(reviewLogs.userId, userId))
      .all();

    const activeCardsRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(cardStates)
      .where(eq(cardStates.userId, userId))
      .get();

    // Mistakes notebook rows (strictly published questions)
    const userMistakeRows = await this.db
      .select({
        mistake: mistakeEntries,
        qStatus: questions.status,
        qStem: questions.stem,
        qType: questions.questionType,
        qModuleId: questions.moduleId,
        qChapterId: questions.chapterId,
      })
      .from(mistakeEntries)
      .innerJoin(questions, eq(mistakeEntries.questionId, questions.id))
      .where(and(eq(mistakeEntries.userId, userId), eq(questions.status, 'published')))
      .orderBy(desc(mistakeEntries.wrongCount), desc(mistakeEntries.lastMissedAt))
      .all();

    let openMistakesCount = 0;
    let learningMistakesCount = 0;
    let masteredMistakesCount = 0;
    const openMistakesByChapter = new Map<string, number>();
    const openMistakesByModule = new Map<string, number>();

    for (const r of userMistakeRows) {
      if (r.mistake.status === 'open') openMistakesCount += 1;
      else if (r.mistake.status === 'learning') learningMistakesCount += 1;
      else if (r.mistake.status === 'mastered') masteredMistakesCount += 1;

      if (r.mistake.status === 'open' || r.mistake.status === 'learning') {
        if (r.qChapterId) {
          openMistakesByChapter.set(
            r.qChapterId,
            (openMistakesByChapter.get(r.qChapterId) ?? 0) + 1
          );
        }
        openMistakesByModule.set(r.qModuleId, (openMistakesByModule.get(r.qModuleId) ?? 0) + 1);
      }
    }

    // Goals daily target
    const goalRows = await this.db
      .select({
        dailyQuestionTarget: goals.dailyQuestionTarget,
        targetDate: goals.targetDate,
        createdAt: goals.createdAt,
      })
      .from(goals)
      .where(eq(goals.userId, userId))
      .orderBy(asc(goals.targetDate), desc(goals.createdAt))
      .all();
    const dailyTarget = goalRows[0]?.dailyQuestionTarget ?? 20;

    // Group events and flashcard reviews by student local calendar day
    const eventsByLocalDate = new Map<string, GradedAnswerEvent[]>();
    for (const ev of events) {
      const localDate = toLocalDateKey(ev.answeredAt, tz.iana);
      if (!localDate) continue;
      const list = eventsByLocalDate.get(localDate) ?? [];
      list.push(ev);
      eventsByLocalDate.set(localDate, list);
    }

    const reviewsByLocalDate = new Map<string, number>();
    for (const rev of userReviews) {
      const localDate = toLocalDateKey(rev.reviewedAt, tz.iana);
      if (!localDate) continue;
      reviewsByLocalDate.set(localDate, (reviewsByLocalDate.get(localDate) ?? 0) + 1);
    }

    const activeLocalDates = Array.from(
      new Set([...eventsByLocalDate.keys(), ...reviewsByLocalDate.keys()])
    );
    const currentStreakDays = computeStudyStreak(activeLocalDates, todayLocal);

    const todayEvents = eventsByLocalDate.get(todayLocal) ?? [];
    const todayFlashcards = reviewsByLocalDate.get(todayLocal) ?? 0;
    const todayTotalActions = todayEvents.length + todayFlashcards;

    // Daily trend series for requested window
    const windowStartLocal = addCalendarDays(todayLocal, -(windowDays - 1));
    const windowDates = enumerateLocalDates(windowStartLocal, todayLocal);
    const dailySeries = windowDates.map((dateStr) => {
      const dayEvents = eventsByLocalDate.get(dateStr) ?? [];
      const dayAcc = computeAccuracyMetrics(dayEvents);
      return {
        date: dateStr,
        questionsAnswered: dayEvents.length,
        flashcardsReviewed: reviewsByLocalDate.get(dateStr) ?? 0,
        accuracyPercent: dayAcc.overallAccuracyPercent,
        fullCreditRatePercent: dayAcc.fullCreditRatePercent,
      };
    });

    // Finished exams chronological timeline + deltas
    const chronologicalExams = [...finishedExamRows].sort((a, b) =>
      (a.attempt.submittedAt ?? a.attempt.startedAt).localeCompare(
        b.attempt.submittedAt ?? b.attempt.startedAt
      )
    );

    const itemsByExamAttempt = new Map<string, typeof finishedExamItems>();
    for (const it of finishedExamItems) {
      const list = itemsByExamAttempt.get(it.attemptId) ?? [];
      list.push(it);
      itemsByExamAttempt.set(it.attemptId, list);
    }

    const lastScoreByModule = new Map<string, number>();
    let prevOverallScore: number | null = null;
    let totalExamTimeSpentSeconds = 0;

    const examEntries = chronologicalExams.map((row) => {
      const meta = this.resolveExamMeta(row, moduleCodeMap);
      const submittedAt = row.attempt.submittedAt ?? row.attempt.startedAt;
      const startedMs = Date.parse(row.attempt.startedAt);
      const submittedMs = Date.parse(submittedAt);
      const maxSeconds = meta.durationMinutes * 60;
      const timeSpentSeconds =
        Number.isNaN(startedMs) || Number.isNaN(submittedMs)
          ? 0
          : Math.min(maxSeconds, Math.max(0, Math.floor((submittedMs - startedMs) / 1000)));
      totalExamTimeSpentSeconds += timeSpentSeconds;

      const attItems = itemsByExamAttempt.get(row.attempt.id) ?? [];
      let answeredCount = 0;
      let unansweredCount = 0;
      let correctCount = 0;
      for (const it of attItems) {
        if (hasAttemptResponse(it)) {
          answeredCount += 1;
          if (it.isCorrect) correctCount += 1;
        } else {
          unansweredCount += 1;
        }
      }

      const scorePercent = round2(row.attempt.scorePercent ?? 0);
      const deltaFromPreviousPercent =
        prevOverallScore !== null ? round2(scorePercent - prevOverallScore) : null;
      prevOverallScore = scorePercent;

      const prevSameModule = meta.moduleId ? lastScoreByModule.get(meta.moduleId) ?? null : null;
      const deltaFromPreviousSameModulePercent =
        prevSameModule !== null ? round2(scorePercent - prevSameModule) : null;
      if (meta.moduleId) {
        lastScoreByModule.set(meta.moduleId, scorePercent);
      }

      const trendRef = deltaFromPreviousSameModulePercent ?? deltaFromPreviousPercent;
      const trendDirection: 'improved' | 'regressed' | 'steady' | 'baseline' =
        trendRef === null
          ? 'baseline'
          : trendRef > 0.5
            ? 'improved'
            : trendRef < -0.5
              ? 'regressed'
              : 'steady';

      const localDate = toLocalDateKey(submittedAt, tz.iana) ?? submittedAt.slice(0, 10);

      return {
        attemptId: row.attempt.id,
        mode: row.attempt.mode as 'exam_set' | 'exam_template',
        titleFr: meta.titleFr,
        titleAr: meta.titleAr,
        moduleId: meta.moduleId,
        moduleCode: meta.moduleCode,
        scoringMode: meta.scoringMode,
        status: row.attempt.status as 'submitted' | 'expired',
        startedAt: row.attempt.startedAt,
        submittedAt,
        localDate,
        durationMinutes: meta.durationMinutes,
        timeSpentSeconds,
        totalQuestions: attItems.length,
        answeredCount,
        unansweredCount,
        correctCount,
        scorePercent,
        deltaFromPreviousPercent,
        deltaFromPreviousSameModulePercent,
        trendDirection,
      };
    });

    // Weekly trend series (last 8 local ISO weeks including current week)
    const examsByLocalWeek = new Map<string, number[]>();
    const examsCountByLocalDate = new Map<string, number>();
    for (const ex of examEntries) {
      const wk = getIsoWeekInfo(ex.localDate).isoWeek;
      const arr = examsByLocalWeek.get(wk) ?? [];
      arr.push(ex.scorePercent);
      examsByLocalWeek.set(wk, arr);
      examsCountByLocalDate.set(ex.localDate, (examsCountByLocalDate.get(ex.localDate) ?? 0) + 1);
    }

    const weeklySeries: StudentAnalyticsDto['scoreTrends']['weeklySeries'] = [];
    for (let offset = -7; offset <= 0; offset += 1) {
      const refDay = addCalendarDays(todayWeek.weekStartDate, offset * 7);
      const info = getIsoWeekInfo(refDay);
      const datesInWeek = enumerateLocalDates(info.weekStartDate, info.weekEndDate);

      const weekEvents: GradedAnswerEvent[] = [];
      let weekFlashcards = 0;
      let activeDaysCount = 0;
      for (const d of datesInWeek) {
        const dEvents = eventsByLocalDate.get(d) ?? [];
        const dReviews = reviewsByLocalDate.get(d) ?? 0;
        if (dEvents.length > 0 || dReviews > 0) {
          activeDaysCount += 1;
        }
        weekEvents.push(...dEvents);
        weekFlashcards += dReviews;
      }

      const weekAcc = computeAccuracyMetrics(weekEvents);
      const weekExams = examsByLocalWeek.get(info.isoWeek) ?? [];
      weeklySeries.push({
        isoWeek: info.isoWeek,
        weekStartDate: info.weekStartDate,
        weekEndDate: info.weekEndDate,
        questionsAnswered: weekEvents.length,
        flashcardsReviewed: weekFlashcards,
        activeDaysCount,
        accuracyPercent: weekAcc.overallAccuracyPercent,
        examsCount: weekExams.length,
        examMeanScorePercent:
          weekExams.length > 0
            ? round2(weekExams.reduce((a, b) => a + b, 0) / weekExams.length)
            : null,
      });
    }

    const currentWeekSummary = weeklySeries[weeklySeries.length - 1]!;

    // Exam chapter-level breakdown aggregated across all finished exams
    const examChapterBuckets = new Map<
      string,
      {
        chapterId: string | null;
        moduleCode: string | null;
        chapterTitleFr: string | null;
        chapterTitleAr: string | null;
        isVirtualUnassigned: boolean;
        totalQuestions: number;
        answeredCount: number;
        correctCount: number;
        earnedSum: number;
      }
    >();
    for (const it of finishedExamItems) {
      const key = it.chapterId ?? `unassigned:${it.moduleId}`;
      const chap = it.chapterId ? chapterMap.get(it.chapterId) : undefined;
      const modCode = moduleCodeMap.get(it.moduleId) ?? null;
      let bucket = examChapterBuckets.get(key);
      if (!bucket) {
        bucket = {
          chapterId: it.chapterId,
          moduleCode: modCode,
          chapterTitleFr: chap?.titleFr ?? 'Questions non assignées',
          chapterTitleAr: chap?.titleAr ?? 'أسئلة غير مصنفة',
          isVirtualUnassigned: !it.chapterId,
          totalQuestions: 0,
          answeredCount: 0,
          correctCount: 0,
          earnedSum: 0,
        };
        examChapterBuckets.set(key, bucket);
      }
      bucket.totalQuestions += 1;
      if (hasAttemptResponse(it)) {
        bucket.answeredCount += 1;
        if (it.isCorrect) bucket.correctCount += 1;
        bucket.earnedSum += it.earnedScore ?? 0;
      }
    }
    const examChapterPerformance = Array.from(examChapterBuckets.values())
      .map((b) => ({
        chapterId: b.chapterId,
        moduleCode: b.moduleCode,
        chapterTitleFr: b.chapterTitleFr,
        chapterTitleAr: b.chapterTitleAr,
        isVirtualUnassigned: b.isVirtualUnassigned,
        totalQuestions: b.totalQuestions,
        answeredCount: b.answeredCount,
        correctCount: b.correctCount,
        accuracyPercent:
          b.answeredCount > 0 ? round2((b.earnedSum / b.answeredCount) * 100) : 0,
      }))
      .sort((a, b) => a.accuracyPercent - b.accuracyPercent);

    // Topic mastery rows & answer events per chapter/module
    const masteryRows = await this.db
      .select()
      .from(topicMastery)
      .where(eq(topicMastery.userId, userId))
      .all();
    const masteryByChapter = new Map(masteryRows.map((m) => [m.chapterId, m]));

    const eventsByChapter = new Map<string, GradedAnswerEvent[]>();
    const eventsByModule = new Map<string, GradedAnswerEvent[]>();
    const unchapteredEventsByModule = new Map<string, GradedAnswerEvent[]>();
    const eventsByQuestion = new Map<string, GradedAnswerEvent[]>();

    for (const ev of events) {
      const mList = eventsByModule.get(ev.moduleId) ?? [];
      mList.push(ev);
      eventsByModule.set(ev.moduleId, mList);

      if (ev.chapterId) {
        const cList = eventsByChapter.get(ev.chapterId) ?? [];
        cList.push(ev);
        eventsByChapter.set(ev.chapterId, cList);
      } else {
        const uList = unchapteredEventsByModule.get(ev.moduleId) ?? [];
        uList.push(ev);
        unchapteredEventsByModule.set(ev.moduleId, uList);
      }

      const qList = eventsByQuestion.get(ev.questionId) ?? [];
      qList.push(ev);
      eventsByQuestion.set(ev.questionId, qList);
    }

    const publishedByModule = new Map<string, typeof publishedQRows>();
    const publishedByChapter = new Map<string, typeof publishedQRows>();
    const unchapteredPublishedByModule = new Map<string, typeof publishedQRows>();

    for (const q of publishedQRows) {
      const mList = publishedByModule.get(q.moduleId) ?? [];
      mList.push(q);
      publishedByModule.set(q.moduleId, mList);

      if (q.chapterId) {
        const cList = publishedByChapter.get(q.chapterId) ?? [];
        cList.push(q);
        publishedByChapter.set(q.chapterId, cList);
      } else {
        const uList = unchapteredPublishedByModule.get(q.moduleId) ?? [];
        uList.push(q);
        unchapteredPublishedByModule.set(q.moduleId, uList);
      }
    }

    // Due FSRS flashcards per module for actionable revision topics
    const allDeckCards = (
      await this.db
        .select({
          cardId: flashcards.id,
          moduleId: flashcards.moduleId,
          deckIsOfficial: decks.isOfficial,
          deckOwnerId: decks.ownerUserId,
          deckIsPublic: decks.isPublic,
        })
        .from(flashcards)
        .innerJoin(decks, eq(flashcards.deckId, decks.id))
        .all()
    ).filter((c) => c.deckIsOfficial || c.deckOwnerId === userId || c.deckIsPublic);
    const userCardStateRows = await this.db
      .select({
        flashcardId: cardStates.flashcardId,
        dueAt: cardStates.dueAt,
      })
      .from(cardStates)
      .where(eq(cardStates.userId, userId))
      .all();
    const cardStateMap = new Map(userCardStateRows.map((s) => [s.flashcardId, s.dueAt]));
    const dueCardsByModule = new Map<string, number>();
    for (const c of allDeckCards) {
      if (!c.moduleId) continue;
      const dueAt = cardStateMap.get(c.cardId);
      if (!dueAt || dueAt <= nowIso) {
        dueCardsByModule.set(c.moduleId, (dueCardsByModule.get(c.moduleId) ?? 0) + 1);
      }
    }

    // Chapter mastery list (all active chapters with published content OR historical mastery)
    const chapterMasteryList: StudentAnalyticsDto['chapterMastery'] = [];
    for (const chap of activeChapters) {
      const mod = moduleMap.get(chap.moduleId);
      if (!mod) continue;

      const pubQs = publishedByChapter.get(chap.id) ?? [];
      const chapEvents = eventsByChapter.get(chap.id) ?? [];
      const existingTm = masteryByChapter.get(chap.id);

      if (pubQs.length === 0 && !existingTm && chapEvents.length === 0) {
        continue;
      }

      const distinctPublishedAnswered = new Set(
        chapEvents.filter((e) => publishedSet.has(e.questionId)).map((e) => e.questionId)
      ).size;

      // Always keep existing Beta(1,1) posterior unchanged internally
      const fallbackBeta = computeBetaPosterior(chapEvents.map((e) => e.earnedScore));
      const alpha = existingTm ? existingTm.alpha : fallbackBeta.alpha;
      const beta = existingTm ? existingTm.beta : fallbackBeta.beta;
      const posteriorMasteryPercent = round2((alpha / (alpha + beta)) * 100);
      const sampleCount = existingTm ? existingTm.sampleCount : chapEvents.length;

      const acc = computeAccuracyMetrics(chapEvents);
      let recentTrendDeltaPercent: number | null = null;
      if (chapEvents.length >= 4) {
        const splitIdx = Math.floor(chapEvents.length / 2);
        const earlier = chapEvents.slice(Math.max(0, splitIdx - 5), splitIdx);
        const recent = chapEvents.slice(-Math.min(5, chapEvents.length - splitIdx));
        if (earlier.length > 0 && recent.length > 0) {
          const eMean = (earlier.reduce((s, x) => s + x.earnedScore, 0) / earlier.length) * 100;
          const rMean = (recent.reduce((s, x) => s + x.earnedScore, 0) / recent.length) * 100;
          recentTrendDeltaPercent = round2(rMean - eMean);
        }
      }

      const isEvaluated = distinctPublishedAnswered > 0;

      chapterMasteryList.push({
        chapterId: chap.id,
        moduleId: mod.id,
        moduleCode: mod.code,
        moduleTitleFr: mod.titleFr,
        moduleTitleAr: mod.titleAr,
        chapterTitleFr: chap.titleFr,
        chapterTitleAr: chap.titleAr,
        publishedQuestionsCount: pubQs.length,
        distinctQuestionsAnswered: distinctPublishedAnswered,
        totalAnswerAttempts: chapEvents.length,
        sampleCount,
        fullCreditCount: acc.fullCreditCount,
        partialCreditCount: acc.partialCreditCount,
        incorrectCount: acc.zeroCreditCount,
        alpha: round2(alpha),
        beta: round2(beta),
        posteriorMasteryPercent,
        isEvaluated,
        lowConfidence: distinctPublishedAnswered < CHAPTER_CONFIDENCE_THRESHOLD,
        confidenceThreshold: CHAPTER_CONFIDENCE_THRESHOLD,
        recentTrendDeltaPercent,
      });
    }

    // Module Readiness calculation
    const chaptersByModule = new Map<string, typeof activeChapters>();
    for (const chap of activeChapters) {
      const list = chaptersByModule.get(chap.moduleId) ?? [];
      list.push(chap);
      chaptersByModule.set(chap.moduleId, list);
    }

    const finishedExamsByModule = new Map<string, number[]>();
    for (const ex of examEntries) {
      if (!ex.moduleId) continue;
      const list = finishedExamsByModule.get(ex.moduleId) ?? [];
      list.push(ex.scorePercent);
      finishedExamsByModule.set(ex.moduleId, list);
    }

    const moduleReadiness: StudentAnalyticsDto['moduleReadiness'] = activeModules.map((mod) => {
      const modPublished = publishedByModule.get(mod.id) ?? [];
      const modEvents = eventsByModule.get(mod.id) ?? [];
      const modChapters = chaptersByModule.get(mod.id) ?? [];
      const modUnchapteredPublished = unchapteredPublishedByModule.get(mod.id) ?? [];
      const modUnchapteredEvents = unchapteredEventsByModule.get(mod.id) ?? [];

      const distinctPublishedAnswered = new Set(
        modEvents.filter((e) => publishedSet.has(e.questionId)).map((e) => e.questionId)
      ).size;

      const buckets: ReadinessBucketInput[] = [];

      if (modChapters.length > 0) {
        // Include all active published-content chapters, including untouched ones
        for (const chap of modChapters) {
          const chapPub = publishedByChapter.get(chap.id) ?? [];
          if (chapPub.length === 0) continue;

          const chapEvents = eventsByChapter.get(chap.id) ?? [];
          const chapDistinctPub = new Set(
            chapEvents.filter((e) => publishedSet.has(e.questionId)).map((e) => e.questionId)
          ).size;

          const tm = masteryByChapter.get(chap.id);
          const fallback = computeBetaPosterior(chapEvents.map((e) => e.earnedScore));
          buckets.push({
            chapterId: chap.id,
            chapterTitleFr: chap.titleFr,
            chapterTitleAr: chap.titleAr,
            isVirtualUnassigned: false,
            publishedQuestionsCount: chapPub.length,
            distinctPublishedAnswered: chapDistinctPub,
            totalAnswerAttempts: chapEvents.length,
            alpha: tm ? tm.alpha : fallback.alpha,
            beta: tm ? tm.beta : fallback.beta,
          });
        }

        // Virtual bucket for unchaptered published questions when module has chapters
        if (modUnchapteredPublished.length > 0) {
          const distinctUnassignedPub = new Set(
            modUnchapteredEvents
              .filter((e) => publishedSet.has(e.questionId))
              .map((e) => e.questionId)
          ).size;
          const post = computeBetaPosterior(modUnchapteredEvents.map((e) => e.earnedScore));
          buckets.push({
            chapterId: null,
            chapterTitleFr: 'Unassigned Questions',
            chapterTitleAr: 'أسئلة غير مصنفة',
            isVirtualUnassigned: true,
            publishedQuestionsCount: modUnchapteredPublished.length,
            distinctPublishedAnswered: distinctUnassignedPub,
            totalAnswerAttempts: modUnchapteredEvents.length,
            alpha: post.alpha,
            beta: post.beta,
          });
        }
      }

      const moduleFallbackBeta =
        modChapters.length === 0
          ? computeBetaPosterior(
              modEvents.filter((e) => publishedSet.has(e.questionId)).map((e) => e.earnedScore)
            )
          : null;

      const readiness = computeModuleReadiness({
        totalPublishedQuestions: modPublished.length,
        distinctPublishedAnswered,
        totalAnswerAttempts: modEvents.length,
        buckets,
        moduleFallbackBeta,
        finishedExamScorePercents: finishedExamsByModule.get(mod.id) ?? [],
      });

      return {
        moduleId: mod.id,
        moduleCode: mod.code,
        studyYear: mod.studyYear,
        moduleTitleFr: mod.titleFr,
        moduleTitleAr: mod.titleAr,
        ...readiness,
      };
    });

    // Weakness Analysis
    const weakestChapters = chapterMasteryList
      .filter((c) => c.publishedQuestionsCount > 0)
      .sort((a, b) => {
        if (a.isEvaluated !== b.isEvaluated) return a.isEvaluated ? -1 : 1;
        return a.posteriorMasteryPercent - b.posteriorMasteryPercent;
      })
      .slice(0, 8)
      .map((c) => {
        const mod = moduleMap.get(c.moduleId);
        return {
          chapterId: c.chapterId,
          moduleId: c.moduleId,
          moduleCode: c.moduleCode,
          studyYear: mod?.studyYear ?? 1,
          chapterTitleFr: c.chapterTitleFr,
          chapterTitleAr: c.chapterTitleAr,
          posteriorMasteryPercent: c.posteriorMasteryPercent,
          distinctQuestionsAnswered: c.distinctQuestionsAnswered,
          totalAnswerAttempts: c.totalAnswerAttempts,
          lowConfidence: c.lowConfidence,
          openMistakesCount: openMistakesByChapter.get(c.chapterId) ?? 0,
        };
      });

    const mostFrequentlyMissedQuestions = userMistakeRows.slice(0, 10).map((r) => {
      const mod = moduleMap.get(r.qModuleId);
      const chap = r.qChapterId ? chapterMap.get(r.qChapterId) : undefined;
      const qEvents = eventsByQuestion.get(r.mistake.questionId) ?? [];
      const missCountInEvents = qEvents.filter((e) => !e.isCorrect).length;
      const attemptsCount = qEvents.length;
      return {
        questionId: r.mistake.questionId,
        stem: r.qStem,
        questionType: r.qType as 'QCS' | 'QCM' | 'QROC',
        moduleId: r.qModuleId,
        moduleCode: mod?.code ?? '',
        studyYear: mod?.studyYear ?? 1,
        chapterId: r.qChapterId ?? null,
        chapterTitleFr: chap?.titleFr ?? null,
        chapterTitleAr: chap?.titleAr ?? null,
        wrongCount: r.mistake.wrongCount,
        attemptsCount,
        missRatePercent:
          attemptsCount > 0 ? round2((missCountInEvents / attemptsCount) * 100) : null,
        mistakeStatus: r.mistake.status as 'open' | 'learning' | 'mastered',
        consecutiveCorrect: r.mistake.consecutiveCorrect,
        lastMissedAt: r.mistake.lastMissedAt,
      };
    });

    const repeatedMistakes = userMistakeRows
      .filter((r) => r.mistake.wrongCount >= 2)
      .slice(0, 10)
      .map((r) => {
        const mod = moduleMap.get(r.qModuleId);
        const chap = r.qChapterId ? chapterMap.get(r.qChapterId) : undefined;
        return {
          questionId: r.mistake.questionId,
          stem: r.qStem,
          moduleId: r.qModuleId,
          moduleCode: mod?.code ?? '',
          chapterId: r.qChapterId ?? null,
          chapterTitleFr: chap?.titleFr ?? null,
          chapterTitleAr: chap?.titleAr ?? null,
          wrongCount: r.mistake.wrongCount,
          mistakeStatus: r.mistake.status as 'open' | 'learning' | 'mastered',
          lastMissedAt: r.mistake.lastMissedAt,
        };
      });

    // Actionable revision topics linked strictly to real evidence (zero fabricated advice)
    const topicsNeedingRevision: StudentAnalyticsDto['weaknessAnalysis']['topicsNeedingRevision'] = [];
    const addedChapterTargets = new Set<string>();

    for (const c of chapterMasteryList) {
      const openM = openMistakesByChapter.get(c.chapterId) ?? 0;
      const mod = moduleMap.get(c.moduleId);
      if (!mod) continue;
      if ((c.isEvaluated && c.posteriorMasteryPercent < 70) || openM > 0) {
        addedChapterTargets.add(c.chapterId);
        topicsNeedingRevision.push({
          moduleId: mod.id,
          moduleCode: mod.code,
          studyYear: mod.studyYear,
          moduleTitleFr: mod.titleFr,
          moduleTitleAr: mod.titleAr,
          chapterId: c.chapterId,
          chapterTitleFr: c.chapterTitleFr,
          chapterTitleAr: c.chapterTitleAr,
          reasonCode: openM > 0 && c.posteriorMasteryPercent >= 70 ? 'open_mistakes' : 'low_mastery',
          masteryPercent: c.isEvaluated ? c.posteriorMasteryPercent : null,
          openMistakesCount: openM,
          dueFlashcardsCount: dueCardsByModule.get(mod.id) ?? 0,
          lowConfidence: c.lowConfidence,
          recommendedAction: openM > 0 ? 'practice_incorrect' : 'practice_chapter',
        });
      }
    }

    for (const mr of moduleReadiness) {
      if (mr.band === 'no_content') continue;
      const dueCards = dueCardsByModule.get(mr.moduleId) ?? 0;
      const openM = openMistakesByModule.get(mr.moduleId) ?? 0;
      const hasChapterEntry = topicsNeedingRevision.some((t) => t.moduleId === mr.moduleId);
      if (!hasChapterEntry && (dueCards > 0 || openM > 0 || (mr.readinessPercent !== null && mr.readinessPercent > 0 && mr.readinessPercent < 75))) {
        topicsNeedingRevision.push({
          moduleId: mr.moduleId,
          moduleCode: mr.moduleCode,
          studyYear: mr.studyYear,
          moduleTitleFr: mr.moduleTitleFr,
          moduleTitleAr: mr.moduleTitleAr,
          chapterId: null,
          chapterTitleFr: null,
          chapterTitleAr: null,
          reasonCode: dueCards > 0 ? 'due_flashcards' : openM > 0 ? 'open_mistakes' : 'low_readiness',
          masteryPercent: mr.chapterMasteryPercent,
          openMistakesCount: openM,
          dueFlashcardsCount: dueCards,
          lowConfidence: mr.lowConfidence,
          recommendedAction: dueCards > 0 ? 'revise_queue' : 'practice_chapter',
        });
      }
    }

    const finishedExamsCount = examEntries.length;
    const meanExamScorePercent =
      finishedExamsCount > 0
        ? round2(examEntries.reduce((s, e) => s + e.scorePercent, 0) / finishedExamsCount)
        : null;
    const bestExamScorePercent =
      finishedExamsCount > 0
        ? round2(Math.max(...examEntries.map((e) => e.scorePercent)))
        : null;
    const latestExam = finishedExamsCount > 0 ? examEntries[examEntries.length - 1]! : null;

    return {
      generatedAt: nowIso,
      timezone: tz,
      methodology: {
        accuracyFormula: 'AVG(earned_score) * 100 across graded answered items',
        fullCreditDefinition: 'Percentage of graded answered items with earned_score = 1',
        chapterPrior: 'Beta(1, 1): alpha = 1 + sum(earned_score), beta = 1 + sum(1 - earned_score)',
        chapterConfidenceThreshold: CHAPTER_CONFIDENCE_THRESHOLD,
        moduleConfidenceThreshold: MODULE_CONFIDENCE_THRESHOLD,
        readinessWeightsWithExam: { mastery: 50, coverage: 20, exam: 30 },
        readinessWeightsNoExam: { mastery: 71.4286, coverage: 28.5714 },
        readinessBands: { needsWorkBelow: 50, developingBelow: 75, readyAtOrAbove: 75 },
        limitations: [
          'Pre-Phase-4 Mistake Notebook retries (before mistake_retry_logs) do not have individual event records and are not reconstructed from wrong_count.',
          'Practice attempts do not record bounded per-question response times (avg_response_ms = 0).',
          'Date-only historical rows in daily_activity (UTC) are not extrapolated into local timezone history.',
        ],
      },
      overview: {
        overallAccuracyPercent: overallAcc.overallAccuracyPercent,
        fullCreditRatePercent: overallAcc.fullCreditRatePercent,
        totalAnswerAttempts: overallAcc.totalAnswerAttempts,
        distinctQuestionsAnswered: overallAcc.distinctQuestionsAnswered,
        fullCreditCount: overallAcc.fullCreditCount,
        partialCreditCount: overallAcc.partialCreditCount,
        zeroCreditCount: overallAcc.zeroCreditCount,
        practiceSummary: {
          attemptsCount: practiceAttemptsRows.length,
          completedCount: practiceAttemptsRows.filter((a) => a.status === 'submitted').length,
          answeredItemsCount: practiceAcc.totalAnswerAttempts,
          meanAccuracyPercent: practiceAcc.overallAccuracyPercent,
          fullCreditRatePercent: practiceAcc.fullCreditRatePercent,
        },
        examSummary: {
          finishedExamsCount,
          meanScorePercent: meanExamScorePercent,
          bestScorePercent: bestExamScorePercent,
          latestScorePercent: latestExam ? latestExam.scorePercent : null,
          latestDeltaPercent: latestExam ? latestExam.deltaFromPreviousPercent : null,
          totalTimeSpentSeconds: totalExamTimeSpentSeconds,
          avgTimeSpentSeconds:
            finishedExamsCount > 0 ? Math.round(totalExamTimeSpentSeconds / finishedExamsCount) : null,
          answeredItemsAccuracyPercent: examItemsAcc.overallAccuracyPercent,
        },
        retentionSummary: {
          cardsReviewedTotal: userReviews.length,
          activeCardsCount: Number(activeCardsRow?.count ?? 0),
          currentStreakDays,
          openMistakesCount,
          learningMistakesCount,
          masteredMistakesCount,
        },
        todayProgress: {
          localDate: todayLocal,
          questionsAnswered: todayEvents.length,
          flashcardsReviewed: todayFlashcards,
          totalActions: todayTotalActions,
          dailyTarget,
          progressPercent: Math.min(100, Math.round((todayTotalActions / Math.max(1, dailyTarget)) * 100)),
        },
        weeklyProgress: {
          isoWeek: currentWeekSummary.isoWeek,
          weekStartDate: currentWeekSummary.weekStartDate,
          weekEndDate: currentWeekSummary.weekEndDate,
          questionsAnswered: currentWeekSummary.questionsAnswered,
          flashcardsReviewed: currentWeekSummary.flashcardsReviewed,
          activeDaysCount: currentWeekSummary.activeDaysCount,
          examsCompleted: currentWeekSummary.examsCount,
        },
      },
      scoreTrends: {
        windowDays,
        dailySeries,
        weeklySeries,
        examTimeline: examEntries.map((e) => ({
          attemptId: e.attemptId,
          titleFr: e.titleFr,
          titleAr: e.titleAr,
          moduleId: e.moduleId,
          moduleCode: e.moduleCode,
          submittedAt: e.submittedAt,
          localDate: e.localDate,
          scorePercent: e.scorePercent,
          deltaFromPreviousPercent: e.deltaFromPreviousPercent,
          timeSpentSeconds: e.timeSpentSeconds,
          scoringMode: e.scoringMode,
          status: e.status,
        })),
      },
      chapterMastery: chapterMasteryList,
      moduleReadiness,
      examPerformance: {
        attempts: [...examEntries].reverse(),
        chapterPerformance: examChapterPerformance,
      },
      weaknessAnalysis: {
        weakestChapters,
        mostFrequentlyMissedQuestions,
        repeatedMistakes,
        topicsNeedingRevision: topicsNeedingRevision.slice(0, 10),
      },
    };
  }

  /**
   * Administrator-only aggregate analytics.
   * Strictly returns anonymized platform totals, distributions, and module/question statistics.
   * Never exposes personal student names, usernames, emails, or individual histories.
   */
  async getAdminAnalytics(): Promise<AdminAnalyticsDto> {
    const now = this.nowFn();
    const nowMs = now.getTime();
    const nowIso = now.toISOString();
    const cutoff7Iso = new Date(nowMs - 7 * 86_400_000).toISOString();
    const cutoff30Iso = new Date(nowMs - 30 * 86_400_000).toISOString();
    const todayUtc = nowIso.slice(0, 10);

    // 1. Registered student totals (role = 'student')
    const studentUsers = await this.db
      .select({
        id: users.id,
        studyYear: users.studyYear,
        isActive: users.isActive,
      })
      .from(users)
      .where(eq(users.role, 'student'))
      .all();

    const studentIdSet = new Set(studentUsers.map((u) => u.id));
    const yearCounts = new Map<number, number>();
    for (let y = 1; y <= 6; y += 1) yearCounts.set(y, 0);
    let activeRegisteredStudents = 0;
    for (const s of studentUsers) {
      if (s.isActive) activeRegisteredStudents += 1;
      yearCounts.set(s.studyYear, (yearCounts.get(s.studyYear) ?? 0) + 1);
    }

    // Active students over last 7d & 30d across attempts, review_logs, mistake_retry_logs, revision_sessions
    const active7Set = new Set<string>();
    const active30Set = new Set<string>();

    const trackActivity = (uid: string, ts: string | null | undefined) => {
      if (!ts || !studentIdSet.has(uid)) return;
      if (ts >= cutoff30Iso) active30Set.add(uid);
      if (ts >= cutoff7Iso) active7Set.add(uid);
    };

    for (const r of await this.db
      .select({ userId: attempts.userId, startedAt: attempts.startedAt, submittedAt: attempts.submittedAt })
      .from(attempts)
      .where(sql`${attempts.startedAt} >= ${cutoff30Iso} OR ${attempts.submittedAt} >= ${cutoff30Iso}`)
      .all()) {
      trackActivity(r.userId, r.submittedAt ?? r.startedAt);
    }
    for (const r of await this.db
      .select({ userId: reviewLogs.userId, reviewedAt: reviewLogs.reviewedAt })
      .from(reviewLogs)
      .where(sql`${reviewLogs.reviewedAt} >= ${cutoff30Iso}`)
      .all()) {
      trackActivity(r.userId, r.reviewedAt);
    }
    for (const r of await this.db
      .select({ userId: mistakeRetryLogs.userId, retriedAt: mistakeRetryLogs.retriedAt })
      .from(mistakeRetryLogs)
      .where(sql`${mistakeRetryLogs.retriedAt} >= ${cutoff30Iso}`)
      .all()) {
      trackActivity(r.userId, r.retriedAt);
    }
    for (const r of await this.db
      .select({ userId: revisionSessions.userId, startedAt: revisionSessions.startedAt })
      .from(revisionSessions)
      .where(sql`${revisionSessions.startedAt} >= ${cutoff30Iso}`)
      .all()) {
      trackActivity(r.userId, r.startedAt);
    }

    // 2. Questions by status & type
    const allQuestions = await this.db
      .select({
        id: questions.id,
        moduleId: questions.moduleId,
        status: questions.status,
        questionType: questions.questionType,
        difficulty: questions.difficulty,
        stem: questions.stem,
      })
      .from(questions)
      .all();

    const questionsByStatus = {
      draft: 0,
      in_review: 0,
      published: 0,
      flagged: 0,
      retired: 0,
      total: allQuestions.length,
      qcsCount: 0,
      qcmCount: 0,
      qrocCount: 0,
    };

    const qMap = new Map(allQuestions.map((q) => [q.id, q]));
    const publishedCountByModule = new Map<string, number>();

    for (const q of allQuestions) {
      if (q.status === 'draft') questionsByStatus.draft += 1;
      else if (q.status === 'in_review') questionsByStatus.in_review += 1;
      else if (q.status === 'published') {
        questionsByStatus.published += 1;
        publishedCountByModule.set(
          q.moduleId,
          (publishedCountByModule.get(q.moduleId) ?? 0) + 1
        );
      } else if (q.status === 'flagged') questionsByStatus.flagged += 1;
      else if (q.status === 'retired') questionsByStatus.retired += 1;

      if (q.questionType === 'QCS') questionsByStatus.qcsCount += 1;
      else if (q.questionType === 'QCM') questionsByStatus.qcmCount += 1;
      else if (q.questionType === 'QROC') questionsByStatus.qrocCount += 1;
    }

    // 3. Aggregate graded answer events across platform (deduplicated)
    const allModules = await this.db
      .select()
      .from(modules)
      .orderBy(asc(modules.studyYear), asc(modules.sortOrder))
      .all();
    const modMap = new Map(allModules.map((m) => [m.id, m]));

    const moduleAgg = new Map<
      string,
      {
        totalAttempts: number;
        learners: Set<string>;
        earnedSum: number;
        fullCreditCount: number;
      }
    >();
    const questionAgg = new Map<
      string,
      { totalAttempts: number; earnedSum: number; fullCreditCount: number }
    >();

    let totalAnswerEvents = 0;
    let totalEarnedSum = 0;
    let totalFullCreditCount = 0;

    const addAggregateEvent = (userId: string, questionId: string, earnedScore: number) => {
      const q = qMap.get(questionId);
      if (!q) return;
      const clamped = Math.max(0, Math.min(1, earnedScore));
      const isFull = clamped >= 0.999999;

      totalAnswerEvents += 1;
      totalEarnedSum += clamped;
      if (isFull) totalFullCreditCount += 1;

      let mEntry = moduleAgg.get(q.moduleId);
      if (!mEntry) {
        mEntry = { totalAttempts: 0, learners: new Set(), earnedSum: 0, fullCreditCount: 0 };
        moduleAgg.set(q.moduleId, mEntry);
      }
      mEntry.totalAttempts += 1;
      mEntry.learners.add(userId);
      mEntry.earnedSum += clamped;
      if (isFull) mEntry.fullCreditCount += 1;

      if (q.status === 'published') {
        let qEntry = questionAgg.get(questionId);
        if (!qEntry) {
          qEntry = { totalAttempts: 0, earnedSum: 0, fullCreditCount: 0 };
          questionAgg.set(questionId, qEntry);
        }
        qEntry.totalAttempts += 1;
        qEntry.earnedSum += clamped;
        if (isFull) qEntry.fullCreditCount += 1;
      }
    };

    for (const row of await this.db
      .select({
        userId: attempts.userId,
        mode: attempts.mode,
        status: attempts.status,
        scorePercent: attempts.scorePercent,
        questionId: attemptItems.questionId,
        selectedLabelsJson: attemptItems.selectedLabelsJson,
        studentAnswerText: attemptItems.studentAnswerText,
        earnedScore: attemptItems.earnedScore,
        answeredAt: attemptItems.answeredAt,
      })
      .from(attemptItems)
      .innerJoin(attempts, eq(attemptItems.attemptId, attempts.id))
      .all()) {
      if (row.earnedScore === null) continue;
      if (!hasAttemptResponse(row)) continue;
      if (row.mode === 'practice' && !row.answeredAt) continue;
      if (
        (row.mode === 'exam_set' || row.mode === 'exam_template') &&
        (row.status === 'in_progress' || row.scorePercent === null)
      ) {
        continue;
      }
      addAggregateEvent(row.userId, row.questionId, row.earnedScore);
    }

    for (const row of await this.db
      .select({
        userId: revisionSessions.userId,
        questionId: revisionSessionItems.questionId,
        earnedScore: revisionSessionItems.earnedScore,
      })
      .from(revisionSessionItems)
      .innerJoin(revisionSessions, eq(revisionSessionItems.sessionId, revisionSessions.id))
      .where(
        and(
          sql`${revisionSessionItems.questionId} IS NOT NULL`,
          sql`${revisionSessionItems.completedAt} IS NOT NULL`,
          sql`${revisionSessionItems.earnedScore} IS NOT NULL`
        )
      )
      .all()) {
      if (!row.questionId || row.earnedScore === null) continue;
      addAggregateEvent(row.userId, row.questionId, row.earnedScore);
    }

    for (const row of await this.db
      .select({
        userId: mistakeRetryLogs.userId,
        questionId: mistakeRetryLogs.questionId,
        earnedScore: mistakeRetryLogs.earnedScore,
      })
      .from(mistakeRetryLogs)
      .all()) {
      addAggregateEvent(row.userId, row.questionId, row.earnedScore);
    }

    const mostPracticedModules = allModules
      .map((m) => {
        const agg = moduleAgg.get(m.id);
        const total = agg?.totalAttempts ?? 0;
        return {
          moduleId: m.id,
          moduleCode: m.code,
          studyYear: m.studyYear,
          titleFr: m.titleFr,
          titleAr: m.titleAr,
          publishedQuestionsCount: publishedCountByModule.get(m.id) ?? 0,
          totalAttempts: total,
          distinctLearners: agg?.learners.size ?? 0,
          meanAccuracyPercent: total > 0 && agg ? round2((agg.earnedSum / total) * 100) : null,
          fullCreditRatePercent:
            total > 0 && agg ? round2((agg.fullCreditCount / total) * 100) : null,
        };
      })
      .filter((m) => m.totalAttempts > 0 || m.publishedQuestionsCount > 0)
      .sort((a, b) => b.totalAttempts - a.totalAttempts || b.publishedQuestionsCount - a.publishedQuestionsCount)
      .slice(0, 12);

    const hardestPublishedQuestions = Array.from(questionAgg.entries())
      .filter(([, agg]) => agg.totalAttempts >= 3)
      .map(([qId, agg]) => {
        const q = qMap.get(qId)!;
        const mod = modMap.get(q.moduleId);
        return {
          questionId: q.id,
          moduleCode: mod?.code ?? '',
          questionType: q.questionType as 'QCS' | 'QCM' | 'QROC',
          difficulty: q.difficulty,
          stem: q.stem,
          attemptsCount: agg.totalAttempts,
          meanAccuracyPercent: round2((agg.earnedSum / agg.totalAttempts) * 100),
          fullCreditRatePercent: round2((agg.fullCreditCount / agg.totalAttempts) * 100),
        };
      })
      .sort((a, b) => a.meanAccuracyPercent - b.meanAccuracyPercent)
      .slice(0, 10);

    const finishedExams = await this.db
      .select({ scorePercent: attempts.scorePercent })
      .from(attempts)
      .where(
        and(
          sql`${attempts.mode} IN ('exam_set', 'exam_template')`,
          sql`${attempts.status} IN ('submitted', 'expired')`,
          sql`${attempts.scorePercent} IS NOT NULL`
        )
      )
      .all();

    const totalFlashcardReviewsRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reviewLogs)
      .get();

    // 4. Content review activity (audit_log & reports, zero actor PII)
    const reportRows = await this.db
      .select({ status: reports.status })
      .from(reports)
      .all();
    const openReportsCount = reportRows.filter(
      (r) => r.status === 'open' || r.status === 'in_review'
    ).length;
    const resolvedReportsCount = reportRows.filter(
      (r) => r.status === 'resolved' || r.status === 'dismissed'
    ).length;

    const relevantAuditRows = await this.db
      .select({
        action: auditLog.action,
        createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .where(sql`${auditLog.createdAt} >= ${cutoff30Iso}`)
      .all();

    const actionCounts = new Map<string, number>();
    const dailyReviewMap = new Map<
      string,
      { publishedCount: number; reviewedCount: number; flaggedOrRetiredCount: number; importedCount: number }
    >();

    for (const row of relevantAuditRows) {
      actionCounts.set(row.action, (actionCounts.get(row.action) ?? 0) + 1);
      const dayKey = row.createdAt.slice(0, 10);
      const bucket = dailyReviewMap.get(dayKey) ?? {
        publishedCount: 0,
        reviewedCount: 0,
        flaggedOrRetiredCount: 0,
        importedCount: 0,
      };
      if (
        row.action === 'question.review_approve' ||
        row.action === 'question.published' ||
        row.action === 'exam_set.published'
      ) {
        bucket.publishedCount += 1;
      } else if (
        row.action === 'question.review_send_to_review' ||
        row.action === 'question.reviewed' ||
        row.action === 'question.updated'
      ) {
        bucket.reviewedCount += 1;
      } else if (
        row.action === 'question.review_flag' ||
        row.action === 'question.review_reject' ||
        row.action === 'question.review_unpublish' ||
        row.action === 'question.flagged_from_report' ||
        row.action === 'question.flagged' ||
        row.action === 'question.retired' ||
        row.action === 'question.unpublished'
      ) {
        bucket.flaggedOrRetiredCount += 1;
      } else if (row.action === 'question.bulk_imported') {
        bucket.importedCount += 1;
      }
      dailyReviewMap.set(dayKey, bucket);
    }

    const start14 = addCalendarDays(todayUtc, -13);
    const dailySeriesLast14Days = enumerateLocalDates(start14, todayUtc).map((dateStr) => {
      const b = dailyReviewMap.get(dateStr) ?? {
        publishedCount: 0,
        reviewedCount: 0,
        flaggedOrRetiredCount: 0,
        importedCount: 0,
      };
      return { date: dateStr, ...b };
    });

    return {
      generatedAt: nowIso,
      students: {
        totalRegisteredStudents: studentUsers.length,
        activeRegisteredStudents,
        activeStudentsLast7Days: active7Set.size,
        activeStudentsLast30Days: active30Set.size,
        byStudyYear: Array.from({ length: 6 }, (_, i) => ({
          studyYear: i + 1,
          count: yearCounts.get(i + 1) ?? 0,
        })),
      },
      questionsByStatus,
      mostPracticedModules,
      aggregateQuestionPerformance: {
        totalPublishedQuestions: questionsByStatus.published,
        totalAnswerEvents,
        overallMeanAccuracyPercent:
          totalAnswerEvents > 0 ? round2((totalEarnedSum / totalAnswerEvents) * 100) : null,
        overallFullCreditRatePercent:
          totalAnswerEvents > 0 ? round2((totalFullCreditCount / totalAnswerEvents) * 100) : null,
        finishedExamsCount: finishedExams.length,
        meanExamScorePercent:
          finishedExams.length > 0
            ? round2(
                finishedExams.reduce((s, e) => s + (e.scorePercent ?? 0), 0) /
                  finishedExams.length
              )
            : null,
        totalFlashcardReviews: Number(totalFlashcardReviewsRow?.count ?? 0),
        hardestPublishedQuestions,
      },
      contentReviewActivity: {
        openReportsCount,
        resolvedReportsCount,
        actionsLast30Days: Array.from(actionCounts.entries())
          .map(([action, count]) => ({ action, count }))
          .sort((a, b) => b.count - a.count),
        dailySeriesLast14Days,
      },
    };
  }
}
