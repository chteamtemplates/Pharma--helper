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
  attemptItems,
  attempts,
  bookmarks,
  chapters,
  mistakeEntries,
  modules,
  questionOptions,
  questionStats,
  questions,
} from '../db/schema';
import {
  normalizeOptionLabels,
  scoreQrocSelfGrade,
  scoreQuestion,
  ScoringError,
  VALID_OPTION_LABELS,
  validateQrocSelfGradeScore,
  validateStudentSelection,
  type OptionLabel,
  type QuestionType,
  type ScoringMode,
} from './scoring-service';
import { parseStoredKeywords } from './question-service';
import { recordQuestionOutcomeTx } from './retention-service';
import {
  matchesModuleSemesterFilter,
  resolveEffectiveSemesterStatus,
} from './curriculum-service';
import {
  isQuestionBlockedForStudents,
  resolveSourcePagesForQuestions,
} from './source-page-service';

export type PracticePoolFilter = 'all' | 'unseen' | 'incorrect' | 'bookmarked';
export type PracticeQuestionTypeFilter = 'all' | 'QCM_QCS' | 'QCS' | 'QCM' | 'QROC';
export type PracticeCorrigeFilter = 'all' | 'official_only' | 'sans_corrige_only';

const practiceQuestionTypeFilterSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return 'all';
  return trimmed.toUpperCase();
}, z.enum(['all', 'QCM_QCS', 'QCS', 'QCM', 'QROC']));

export const practiceFilterSchema = z.object({
  studyYear: z.coerce.number().int().min(1).max(6).optional(),
  semester: z.coerce.number().int().min(1).max(2).optional(),
  universityId: z.string().trim().optional(),
  universityScope: z.enum(['all', 'compatible', 'specific']).default('compatible'),
  moduleId: z.string().trim().optional(),
  chapterId: z.string().trim().optional(),
  questionType: practiceQuestionTypeFilterSchema.default('all'),
  corrigeFilter: z.enum(['all', 'official_only', 'sans_corrige_only']).default('all'),
  difficulty: z.coerce.number().int().min(1).max(5).optional(),
  filter: z.enum(['all', 'unseen', 'incorrect', 'bookmarked']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const startAttemptSchema = practiceFilterSchema.extend({
  questionIds: z.array(z.string().trim().min(1)).max(100).optional(),
});

export const submitAnswerSchema = z
  .object({
    questionId: z.string().trim().min(1, 'questionId is required'),
    selectedLabels: z.array(z.string()).optional(),
    studentAnswerText: z.string().max(4000).optional(),
    selfGradeScore: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).optional(),
    isFlagged: z.boolean().optional(),
  })
  .refine(
    (v) =>
      (Array.isArray(v.selectedLabels) && v.selectedLabels.length > 0) ||
      v.selfGradeScore !== undefined,
    {
      message: 'Select at least one option for QCM/QCS or provide selfGradeScore for QROC',
    }
  );

export const qrocRevealSchema = z.object({
  questionId: z.string().trim().min(1, 'questionId is required'),
});

export const bookmarkCreateSchema = z.object({
  questionId: z.string().trim().min(1, 'questionId is required'),
  note: z.string().trim().max(500).default(''),
});

export interface StudentQuestionOptionDto {
  label: OptionLabel;
  optionText: string;
  sortOrder: number;
}

export interface StudentQuestionDto {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  questionType: QuestionType;
  scoringMode: ScoringMode;
  language: 'fr' | 'ar';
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
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  version: number;
  isBookmarked: boolean;
  mistakeStatus: 'open' | 'learning' | 'mastered' | null;
  options: StudentQuestionOptionDto[];
}

export interface PracticeAttemptSummaryDto {
  id: string;
  mode: 'practice';
  status: 'in_progress' | 'submitted' | 'expired';
  startedAt: string;
  submittedAt: string | null;
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  earnedPoints: number;
  scorePercent: number | null;
}

export interface PracticeAttemptItemDto {
  id: string;
  question: StudentQuestionDto;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string | null;
  isFlagged: boolean;
  answeredAt: string | null;
  // Privacy rule: only populated after the item has been answered
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  explanation?: string;
  modelAnswer?: string;
  keywords?: string[];
}

export interface PracticeAttemptDetailDto {
  attempt: PracticeAttemptSummaryDto;
  items: PracticeAttemptItemDto[];
}

export interface PracticeQrocRevealDto {
  questionId: string;
  modelAnswer: string;
  keywords: string[];
  explanation: string;
  hasOfficialCorrige: boolean;
  aiSolution: string | null;
  aiSolutionUpdatedAt: string | null;
}

export interface SubmitAnswerResponseDto {
  attempt: PracticeAttemptSummaryDto;
  itemId: string;
  questionId: string;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string | null;
  correctLabels: OptionLabel[];
  isCorrect: boolean;
  earnedScore: number;
  explanation: string;
  modelAnswer?: string;
  keywords?: string[];
}

export class PracticeError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'PRACTICE_ERROR'
  ) {
    super(message);
  }
}

export class PracticeService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly nowProvider: () => Date = () => new Date()
  ) {
    this.db = resolveDb(dbOrConn);
  }

  private sortOptions<T extends { label: string }>(options: T[]): T[] {
    const orderMap = new Map<string, number>(
      VALID_OPTION_LABELS.map((label, idx) => [label, idx])
    );
    return [...options].sort(
      (a, b) => (orderMap.get(a.label) ?? 99) - (orderMap.get(b.label) ?? 99)
    );
  }

  private async hydrateStudentQuestions(
    userId: string,
    questionIds: string[]
  ): Promise<StudentQuestionDto[]> {
    if (questionIds.length === 0) return [];

    const rows = await this.db
      .select({
        question: questions,
        module: modules,
        chapter: chapters,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .leftJoin(chapters, eq(questions.chapterId, chapters.id))
      .where(inArray(questions.id, questionIds))
      .all();

    // Explicitly project ONLY non-answer option columns (label, optionText, sortOrder).
    const optRows = await this.db
      .select({
        questionId: questionOptions.questionId,
        label: questionOptions.label,
        optionText: questionOptions.optionText,
        sortOrder: questionOptions.sortOrder,
      })
      .from(questionOptions)
      .where(inArray(questionOptions.questionId, questionIds))
      .orderBy(asc(questionOptions.sortOrder))
      .all();

    const optsByQuestion = new Map<string, StudentQuestionOptionDto[]>();
    for (const opt of optRows) {
      const list = optsByQuestion.get(opt.questionId) ?? [];
      list.push({
        label: opt.label as OptionLabel,
        optionText: opt.optionText,
        sortOrder: opt.sortOrder,
      });
      optsByQuestion.set(opt.questionId, list);
    }

    const userBookmarks = new Set(
      (
        await this.db
          .select({ entityId: bookmarks.entityId })
          .from(bookmarks)
          .where(
            and(
              eq(bookmarks.userId, userId),
              eq(bookmarks.entityType, 'question'),
              inArray(bookmarks.entityId, questionIds)
            )
          )
          .all()
      ).map((b) => b.entityId)
    );

    const userMistakes = new Map(
      (
        await this.db
          .select({
            questionId: mistakeEntries.questionId,
            status: mistakeEntries.status,
          })
          .from(mistakeEntries)
          .where(
            and(
              eq(mistakeEntries.userId, userId),
              inArray(mistakeEntries.questionId, questionIds)
            )
          )
          .all()
      ).map((m) => [m.questionId, m.status as 'open' | 'learning' | 'mastered'])
    );

    const resolvedImages = await resolveSourcePagesForQuestions(
      this.db,
      rows.map((r) => r.question)
    );

    const rowMap = new Map(rows.map((r) => [r.question.id, r]));

    return questionIds
      .map((id) => rowMap.get(id))
      .filter((r): r is NonNullable<typeof r> => Boolean(r))
      .map(({ question: q, module: m, chapter: c }) => {
        const img = resolvedImages.get(q.id);
        const attached = img?.attachedImageUrl ?? q.imageUrl ?? null;
        return {
          id: q.id,
          moduleId: q.moduleId,
          moduleCode: m.code,
          moduleTitleFr: m.titleFr,
          moduleTitleAr: m.titleAr,
          studyYear: m.studyYear,
          chapterId: q.chapterId ?? null,
          chapterTitleFr: c?.titleFr ?? null,
          chapterTitleAr: c?.titleAr ?? null,
          questionType: q.questionType as QuestionType,
          scoringMode: q.scoringMode as ScoringMode,
          language: q.language as 'fr' | 'ar',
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
          sourcePage: q.sourcePage ?? null,
          sourceQuestionRef: q.sourceQuestionRef ?? null,
          version: q.version,
          isBookmarked: userBookmarks.has(q.id),
          mistakeStatus: userMistakes.get(q.id) ?? null,
          options: this.sortOptions(optsByQuestion.get(q.id) ?? []),
        };
      });
  }

  private async filterPublishedQuestionIds(
    userId: string,
    filters: z.infer<typeof practiceFilterSchema>
  ): Promise<string[]> {
    let allowedChapterIds: Set<string> | null = null;
    if (filters.chapterId) {
      const childIds = (
        await this.db
          .select({ id: chapters.id })
          .from(chapters)
          .where(eq(chapters.parentChapterId, filters.chapterId))
          .all()
      ).map((c) => c.id);
      allowedChapterIds = new Set([filters.chapterId, ...childIds]);
    }

    const candidateRows = (
      await this.db
        .select({
          id: questions.id,
          moduleId: questions.moduleId,
          chapterId: questions.chapterId,
          questionType: questions.questionType,
          stem: questions.stem,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          hasOfficialCorrige: questions.hasOfficialCorrige,
          difficulty: questions.difficulty,
          studyYear: modules.studyYear,
          semester: modules.semester,
          semesterStatus: modules.semesterStatus,
          universityId: modules.universityId,
          moduleActive: modules.isActive,
        })
        .from(questions)
        .innerJoin(modules, eq(questions.moduleId, modules.id))
        .where(eq(questions.status, 'published'))
        .orderBy(asc(modules.studyYear), asc(questions.createdAt))
        .all()
    )
      .filter((row) => Boolean(row.moduleActive))
      .filter((row) => (filters.studyYear ? row.studyYear === filters.studyYear : true))
      .filter((row) =>
        matchesModuleSemesterFilter(
          resolveEffectiveSemesterStatus(row.semesterStatus, row.semester),
          filters.semester
        )
      )
      .filter((row) => {
        if (!filters.universityId || filters.universityScope === 'all') return true;
        if (filters.universityScope === 'specific') {
          return row.universityId === filters.universityId;
        }
        return row.universityId === filters.universityId || row.universityId === null;
      })
      .filter((row) => (filters.moduleId ? row.moduleId === filters.moduleId : true))
      .filter((row) =>
        allowedChapterIds ? Boolean(row.chapterId && allowedChapterIds.has(row.chapterId)) : true
      )
      .filter((row) => {
        if (filters.questionType === 'all') return true;
        if (filters.questionType === 'QCM_QCS') {
          return row.questionType === 'QCS' || row.questionType === 'QCM';
        }
        return row.questionType === filters.questionType;
      })
      .filter((row) => {
        if (filters.corrigeFilter === 'official_only') return Boolean(row.hasOfficialCorrige);
        if (filters.corrigeFilter === 'sans_corrige_only') return !row.hasOfficialCorrige;
        return true;
      })
      .filter((row) => (filters.difficulty ? row.difficulty === filters.difficulty : true));

    // Hard Student API Gate (Phase 9.10): exclude naked/missing-diagram questions without image
    const qcmIds = candidateRows
      .filter((r) => r.questionType !== 'QROC' && !r.imageUrl && !r.sourcePageImageId)
      .map((r) => r.id);
    const optsByQ = new Map<string, Array<{ optionText: string }>>();
    for (let i = 0; i < qcmIds.length; i += 180) {
      const chunk = qcmIds.slice(i, i + 180);
      const optRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          optionText: questionOptions.optionText,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const o of optRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ optionText: o.optionText });
        optsByQ.set(o.questionId, list);
      }
    }

    const publishedRows = candidateRows.filter(
      (row) =>
        !isQuestionBlockedForStudents({
          stem: row.stem,
          explanation: row.explanation,
          options: optsByQ.get(row.id) ?? [],
          attachedImageUrl: row.imageUrl,
          sourcePageImageId: row.sourcePageImageId,
        })
    );

    if (publishedRows.length === 0) {
      return [];
    }

    if (filters.filter === 'all') {
      return publishedRows.map((r) => r.id);
    }

    if (filters.filter === 'unseen') {
      const seenSet = new Set(
        (
          await this.db
            .select({ questionId: attemptItems.questionId })
            .from(attemptItems)
            .innerJoin(attempts, eq(attemptItems.attemptId, attempts.id))
            .where(eq(attempts.userId, userId))
            .all()
        ).map((r) => r.questionId)
      );
      return publishedRows.filter((r) => !seenSet.has(r.id)).map((r) => r.id);
    }

    if (filters.filter === 'incorrect') {
      const incorrectSet = new Set(
        (
          await this.db
            .select({ questionId: mistakeEntries.questionId, status: mistakeEntries.status })
            .from(mistakeEntries)
            .where(eq(mistakeEntries.userId, userId))
            .all()
        )
          .filter((r) => r.status === 'open' || r.status === 'learning')
          .map((r) => r.questionId)
      );
      return publishedRows.filter((r) => incorrectSet.has(r.id)).map((r) => r.id);
    }

    // bookmarked
    const bookmarkedSet = new Set(
      (
        await this.db
          .select({ entityId: bookmarks.entityId })
          .from(bookmarks)
          .where(and(eq(bookmarks.userId, userId), eq(bookmarks.entityType, 'question')))
          .all()
      ).map((b) => b.entityId)
    );
    return publishedRows.filter((r) => bookmarkedSet.has(r.id)).map((r) => r.id);
  }

  async listPracticePool(
    userId: string,
    rawFilters: unknown
  ): Promise<{ totalMatching: number; questions: StudentQuestionDto[] }> {
    const parsed = practiceFilterSchema.safeParse(rawFilters ?? {});
    if (!parsed.success) {
      throw new PracticeError(
        parsed.error.issues[0]?.message ?? 'Invalid practice filter',
        400,
        'VALIDATION_ERROR'
      );
    }

    const matchingIds = await this.filterPublishedQuestionIds(userId, parsed.data);
    const sliced = matchingIds.slice(0, parsed.data.limit);
    return {
      totalMatching: matchingIds.length,
      questions: await this.hydrateStudentQuestions(userId, sliced),
    };
  }

  async startPracticeAttempt(userId: string, input: unknown): Promise<PracticeAttemptDetailDto> {
    const parsed = startAttemptSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new PracticeError(
        parsed.error.issues[0]?.message ?? 'Invalid practice start parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    let selectedIds: string[];
    if (parsed.data.questionIds && parsed.data.questionIds.length > 0) {
      // Strictly allow ONLY published, complete (non-naked) questions
      const published = await this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          stem: questions.stem,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
        })
        .from(questions)
        .where(
          and(
            inArray(questions.id, parsed.data.questionIds),
            eq(questions.status, 'published')
          )
        )
        .all();
      const optRows =
        published.length > 0
          ? await this.db
              .select({
                questionId: questionOptions.questionId,
                optionText: questionOptions.optionText,
              })
              .from(questionOptions)
              .where(inArray(questionOptions.questionId, published.map((p) => p.id)))
              .all()
          : [];
      const optsByQ = new Map<string, Array<{ optionText: string }>>();
      for (const o of optRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ optionText: o.optionText });
        optsByQ.set(o.questionId, list);
      }
      const publishedSet = new Set(
        published
          .filter(
            (p) =>
              !isQuestionBlockedForStudents({
                stem: p.stem,
                explanation: p.explanation,
                options: optsByQ.get(p.id) ?? [],
                attachedImageUrl: p.imageUrl,
                sourcePageImageId: p.sourcePageImageId,
              })
          )
          .map((p) => p.id)
      );
      selectedIds = parsed.data.questionIds.filter((id) => publishedSet.has(id));
    } else {
      selectedIds = (await this.filterPublishedQuestionIds(userId, parsed.data)).slice(
        0,
        parsed.data.limit
      );
    }

    if (selectedIds.length === 0) {
      throw new PracticeError(
        'No published questions match the selected filters',
        404,
        'NO_QUESTIONS_AVAILABLE'
      );
    }

    const questionRows = await this.db
      .select({ id: questions.id, version: questions.version })
      .from(questions)
      .where(inArray(questions.id, selectedIds))
      .all();
    const versionMap = new Map(questionRows.map((q) => [q.id, q.version]));

    const attemptId = `att-${crypto.randomUUID()}`;
    const startedAt = this.nowProvider().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(attempts)
        .values({
          id: attemptId,
          userId,
          mode: 'practice',
          status: 'in_progress',
          startedAt,
          scorePercent: null,
        })
        .run();

      for (const qId of selectedIds) {
        await tx
          .insert(attemptItems)
          .values({
            id: `aiti-${crypto.randomUUID()}`,
            attemptId,
            questionId: qId,
            questionVersion: versionMap.get(qId) ?? 1,
            selectedLabelsJson: '[]',
            isFlagged: false,
            isCorrect: null,
            earnedScore: null,
            answeredAt: null,
          })
          .run();
      }
    });

    return this.getAttemptDetail(userId, attemptId);
  }

  private async buildAttemptSummary(
    attemptRow: typeof attempts.$inferSelect
  ): Promise<PracticeAttemptSummaryDto> {
    const items = await this.db
      .select({
        answeredAt: attemptItems.answeredAt,
        isCorrect: attemptItems.isCorrect,
        earnedScore: attemptItems.earnedScore,
      })
      .from(attemptItems)
      .where(eq(attemptItems.attemptId, attemptRow.id))
      .all();

    const totalQuestions = items.length;
    const answeredItems = items.filter((i) => i.answeredAt !== null);
    const correctCount = answeredItems.filter((i) => Boolean(i.isCorrect)).length;
    const earnedSum = answeredItems.reduce((acc, i) => acc + (i.earnedScore ?? 0), 0);
    const earnedPoints = Math.round(earnedSum * 1_000_000) / 1_000_000;

    return {
      id: attemptRow.id,
      mode: 'practice',
      status: attemptRow.status as 'in_progress' | 'submitted' | 'expired',
      startedAt: attemptRow.startedAt,
      submittedAt: attemptRow.submittedAt ?? null,
      totalQuestions,
      answeredCount: answeredItems.length,
      correctCount,
      earnedPoints,
      scorePercent: attemptRow.scorePercent ?? null,
    };
  }

  async getAttemptDetail(userId: string, attemptId: string): Promise<PracticeAttemptDetailDto> {
    const attemptRow = await this.db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .get();

    if (!attemptRow || attemptRow.userId !== userId || attemptRow.mode !== 'practice') {
      throw new PracticeError('Practice attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }

    const rawItems = await this.db
      .select()
      .from(attemptItems)
      .where(eq(attemptItems.attemptId, attemptId))
      .orderBy(asc(sql`rowid`))
      .all();

    const qIds = rawItems.map((i) => i.questionId);
    const hydratedQuestions = await this.hydrateStudentQuestions(userId, qIds);
    const questionMap = new Map(hydratedQuestions.map((q) => [q.id, q]));

    // Fetch explanations & correct labels ONLY for items that have already been answered!
    const answeredQuestionIds = rawItems
      .filter((i) => i.answeredAt !== null)
      .map((i) => i.questionId);

    const explanationMap = new Map<string, string>();
    const modelAnswerMap = new Map<string, string>();
    const keywordsMap = new Map<string, string[]>();
    const correctLabelsMap = new Map<string, OptionLabel[]>();

    if (answeredQuestionIds.length > 0) {
      const qExpRows = await this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          explanation: questions.explanation,
          modelAnswer: questions.modelAnswer,
          keywordsJson: questions.keywordsJson,
        })
        .from(questions)
        .where(inArray(questions.id, answeredQuestionIds))
        .all();
      for (const row of qExpRows) {
        explanationMap.set(row.id, row.explanation);
        if (row.questionType === 'QROC') {
          modelAnswerMap.set(row.id, row.modelAnswer ?? '');
          keywordsMap.set(row.id, parseStoredKeywords(row.keywordsJson));
        }
      }

      const correctOptRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          label: questionOptions.label,
        })
        .from(questionOptions)
        .where(
          and(
            inArray(questionOptions.questionId, answeredQuestionIds),
            eq(questionOptions.isCorrect, true)
          )
        )
        .all();

      for (const opt of correctOptRows) {
        const list = correctLabelsMap.get(opt.questionId) ?? [];
        list.push(opt.label as OptionLabel);
        correctLabelsMap.set(opt.questionId, normalizeOptionLabels(list));
      }
    }

    const items: PracticeAttemptItemDto[] = rawItems
      .filter((item) => questionMap.has(item.questionId))
      .map((item) => {
        let selectedLabels: OptionLabel[] = [];
        try {
          const parsed = JSON.parse(item.selectedLabelsJson);
          if (Array.isArray(parsed)) {
            selectedLabels = normalizeOptionLabels(parsed.map(String));
          }
        } catch {
          selectedLabels = [];
        }

        const qDto = questionMap.get(item.questionId)!;
        const isAnswered = item.answeredAt !== null;
        const base: PracticeAttemptItemDto = {
          id: item.id,
          question: qDto,
          selectedLabels,
          studentAnswerText: item.studentAnswerText ?? null,
          isFlagged: Boolean(item.isFlagged),
          answeredAt: item.answeredAt ?? null,
          isCorrect: isAnswered ? Boolean(item.isCorrect) : null,
          earnedScore: isAnswered ? (item.earnedScore ?? 0) : null,
        };

        if (isAnswered) {
          base.correctLabels = correctLabelsMap.get(item.questionId) ?? [];
          base.explanation = explanationMap.get(item.questionId) ?? '';
          if (qDto.questionType === 'QROC') {
            base.modelAnswer = modelAnswerMap.get(item.questionId) ?? '';
            base.keywords = keywordsMap.get(item.questionId) ?? [];
          }
        }

        return base;
      });

    return {
      attempt: await this.buildAttemptSummary(attemptRow),
      items,
    };
  }

  async revealPracticeQrocAnswer(
    userId: string,
    attemptId: string,
    input: unknown
  ): Promise<PracticeQrocRevealDto> {
    const parsed = qrocRevealSchema.safeParse(input);
    if (!parsed.success) {
      throw new PracticeError(
        parsed.error.issues[0]?.message ?? 'questionId is required',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { questionId } = parsed.data;
    const attemptRow = await this.db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .get();

    if (!attemptRow || attemptRow.userId !== userId || attemptRow.mode !== 'practice') {
      throw new PracticeError('Practice attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }

    const itemRow = await this.db
      .select({ id: attemptItems.id })
      .from(attemptItems)
      .where(and(eq(attemptItems.attemptId, attemptId), eq(attemptItems.questionId, questionId)))
      .get();

    if (!itemRow) {
      throw new PracticeError(
        'Question is not part of this practice attempt',
        404,
        'ATTEMPT_ITEM_NOT_FOUND'
      );
    }

    const questionRow = await this.db
      .select({
        id: questions.id,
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

    if (!questionRow) {
      throw new PracticeError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }
    if (questionRow.questionType !== 'QROC') {
      throw new PracticeError(
        'Model answer reveal is only available for QROC questions',
        400,
        'NOT_QROC_QUESTION'
      );
    }

    return {
      questionId: questionRow.id,
      modelAnswer: questionRow.modelAnswer ?? '',
      keywords: parseStoredKeywords(questionRow.keywordsJson),
      explanation: questionRow.explanation,
      hasOfficialCorrige: Boolean(questionRow.hasOfficialCorrige),
      aiSolution: questionRow.aiSolution ?? null,
      aiSolutionUpdatedAt: questionRow.aiSolutionUpdatedAt ?? null,
    };
  }

  async submitPracticeAnswer(
    userId: string,
    attemptId: string,
    input: unknown
  ): Promise<SubmitAnswerResponseDto> {
    const parsed = submitAnswerSchema.safeParse(input);
    if (!parsed.success) {
      throw new PracticeError(
        parsed.error.issues[0]?.message ?? 'Invalid answer submission',
        400,
        'VALIDATION_ERROR'
      );
    }

    const {
      questionId,
      selectedLabels: rawSelected,
      studentAnswerText: rawStudentAnswerText,
      selfGradeScore: rawSelfGradeScore,
      isFlagged,
    } = parsed.data;

    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const attemptRow = await tx
        .select()
        .from(attempts)
        .where(eq(attempts.id, attemptId))
        .get();

      if (!attemptRow || attemptRow.userId !== userId || attemptRow.mode !== 'practice') {
        throw new PracticeError('Practice attempt not found', 404, 'ATTEMPT_NOT_FOUND');
      }
      if (attemptRow.status !== 'in_progress') {
        throw new PracticeError(
          'This practice attempt has already been submitted',
          409,
          'ATTEMPT_ALREADY_SUBMITTED'
        );
      }

      const itemRow = await tx
        .select()
        .from(attemptItems)
        .where(
          and(eq(attemptItems.attemptId, attemptId), eq(attemptItems.questionId, questionId))
        )
        .get();

      if (!itemRow) {
        throw new PracticeError(
          'Question is not part of this practice attempt',
          404,
          'ATTEMPT_ITEM_NOT_FOUND'
        );
      }

      if (itemRow.answeredAt !== null) {
        throw new PracticeError(
          'Question has already been answered in this attempt',
          409,
          'QUESTION_ALREADY_ANSWERED'
        );
      }

      const questionRow = await tx
        .select()
        .from(questions)
        .where(eq(questions.id, questionId))
        .get();

      if (!questionRow || questionRow.status !== 'published') {
        throw new PracticeError('Published question not found', 404, 'QUESTION_NOT_FOUND');
      }

      let selectedLabels: OptionLabel[] = [];
      let correctLabels: OptionLabel[] = [];
      let studentAnswerText: string | null = null;
      let scoreResult: { isCorrect: boolean; earnedScore: number; maxScore: 1 };
      let qrocKeywords: string[] | undefined;
      let qrocModelAnswer: string | undefined;

      if (questionRow.questionType === 'QROC') {
        if (rawSelfGradeScore === undefined) {
          throw new PracticeError(
            'QROC submission requires selfGradeScore (0, 0.5, or 1)',
            400,
            'QROC_SELF_GRADE_REQUIRED'
          );
        }
        try {
          const validScore = validateQrocSelfGradeScore(rawSelfGradeScore);
          scoreResult = scoreQrocSelfGrade(validScore);
        } catch (err) {
          if (err instanceof ScoringError) {
            throw new PracticeError(err.message, err.statusCode, err.code);
          }
          throw err;
        }
        studentAnswerText = (rawStudentAnswerText ?? '').trim();
        qrocModelAnswer = questionRow.modelAnswer ?? '';
        qrocKeywords = parseStoredKeywords(questionRow.keywordsJson);
      } else {
        if (!rawSelected || rawSelected.length === 0) {
          throw new PracticeError('Select at least one option', 400, 'VALIDATION_ERROR');
        }
        const optionRows = await tx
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
            questionRow.questionType as QuestionType,
            rawSelected,
            availableLabels
          );
          scoreResult = scoreQuestion(
            questionRow.scoringMode as ScoringMode,
            questionRow.questionType as QuestionType,
            correctLabels,
            selectedLabels,
            availableLabels.length
          );
        } catch (err) {
          if (err instanceof ScoringError) {
            throw new PracticeError(err.message, err.statusCode, err.code);
          }
          throw err;
        }
      }

      const nowIso = this.nowProvider().toISOString();

      await tx
        .update(attemptItems)
        .set({
          selectedLabelsJson: JSON.stringify(selectedLabels),
          studentAnswerText,
          isFlagged: isFlagged ?? Boolean(itemRow.isFlagged),
          isCorrect: scoreResult.isCorrect,
          earnedScore: scoreResult.earnedScore,
          answeredAt: nowIso,
        })
        .where(eq(attemptItems.id, itemRow.id))
        .run();

      // Update mistake_entries, topic_mastery, and daily_activity via shared retention hook
      await recordQuestionOutcomeTx(tx, {
        userId,
        questionId,
        chapterId: questionRow.chapterId ?? null,
        isCorrect: scoreResult.isCorrect,
        earnedScore: scoreResult.earnedScore,
        nowIso,
        updateDailyActivity: true,
      });

      // Update aggregate question_stats
      const existingStats = await tx
        .select()
        .from(questionStats)
        .where(eq(questionStats.questionId, questionId))
        .get();

      if (existingStats) {
        await tx
          .update(questionStats)
          .set({
            attemptsCount: existingStats.attemptsCount + 1,
            correctCount: existingStats.correctCount + (scoreResult.isCorrect ? 1 : 0),
            updatedAt: nowIso,
          })
          .where(eq(questionStats.questionId, questionId))
          .run();
      } else {
        await tx
          .insert(questionStats)
          .values({
            questionId,
            attemptsCount: 1,
            correctCount: scoreResult.isCorrect ? 1 : 0,
            avgResponseMs: 0,
            updatedAt: nowIso,
          })
          .run();
      }

      // Recompute running attempt progress and finalize when all items are answered
      const allItems = await tx
        .select()
        .from(attemptItems)
        .where(eq(attemptItems.attemptId, attemptId))
        .all();

      const answeredItems = allItems.filter((i) => i.answeredAt !== null);
      const totalQuestions = allItems.length;
      const correctCount = answeredItems.filter((i) => Boolean(i.isCorrect)).length;
      const earnedSum = answeredItems.reduce((acc, i) => acc + (i.earnedScore ?? 0), 0);
      const earnedPoints = Math.round(earnedSum * 1_000_000) / 1_000_000;
      const runningScorePercent =
        answeredItems.length > 0
          ? Math.round((earnedSum / answeredItems.length) * 1_000_000) / 10_000
          : 0;

      const allDone = answeredItems.length === totalQuestions;
      if (allDone) {
        await tx
          .update(attempts)
          .set({
            status: 'submitted',
            submittedAt: nowIso,
            scorePercent: runningScorePercent,
          })
          .where(eq(attempts.id, attemptId))
          .run();
      } else {
        await tx
          .update(attempts)
          .set({
            scorePercent: runningScorePercent,
          })
          .where(eq(attempts.id, attemptId))
          .run();
      }

      return {
        attempt: {
          id: attemptRow.id,
          mode: 'practice',
          status: allDone ? 'submitted' : 'in_progress',
          startedAt: attemptRow.startedAt,
          submittedAt: allDone ? nowIso : null,
          totalQuestions,
          answeredCount: answeredItems.length,
          correctCount,
          earnedPoints,
          scorePercent: runningScorePercent,
        },
        itemId: itemRow.id,
        questionId,
        selectedLabels,
        ...(questionRow.questionType === 'QROC'
          ? {
              studentAnswerText,
              modelAnswer: qrocModelAnswer,
              keywords: qrocKeywords,
            }
          : {}),
        correctLabels,
        isCorrect: scoreResult.isCorrect,
        earnedScore: scoreResult.earnedScore,
        explanation: questionRow.explanation,
      };
    });
  }

  async finishAttempt(userId: string, attemptId: string): Promise<PracticeAttemptSummaryDto> {
    const attemptRow = await this.db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .get();

    if (!attemptRow || attemptRow.userId !== userId || attemptRow.mode !== 'practice') {
      throw new PracticeError('Practice attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }

    if (attemptRow.status === 'submitted') {
      return this.buildAttemptSummary(attemptRow);
    }

    const items = await this.db
      .select()
      .from(attemptItems)
      .where(eq(attemptItems.attemptId, attemptId))
      .all();

    const answered = items.filter((i) => i.answeredAt !== null);
    const earnedSum = answered.reduce((acc, i) => acc + (i.earnedScore ?? 0), 0);
    const scorePercent =
      answered.length > 0 ? Math.round((earnedSum / answered.length) * 1_000_000) / 10_000 : 0;
    const nowIso = this.nowProvider().toISOString();

    await this.db
      .update(attempts)
      .set({
        status: 'submitted',
        submittedAt: nowIso,
        scorePercent,
      })
      .where(eq(attempts.id, attemptId))
      .run();

    const refreshed = (await this.db.select().from(attempts).where(eq(attempts.id, attemptId)).get())!;
    return this.buildAttemptSummary(refreshed);
  }

  async listPracticeHistory(
    userId: string,
    limit = 30
  ): Promise<PracticeAttemptSummaryDto[]> {
    const rows = await this.db
      .select()
      .from(attempts)
      .where(and(eq(attempts.userId, userId), eq(attempts.mode, 'practice')))
      .orderBy(desc(attempts.startedAt))
      .limit(limit)
      .all();

    const summaries: PracticeAttemptSummaryDto[] = [];
    for (const row of rows) {
      summaries.push(await this.buildAttemptSummary(row));
    }
    return summaries;
  }

  async listIncorrectQuestions(userId: string): Promise<
    Array<{
      question: StudentQuestionDto;
      mistakeStatus: 'open' | 'learning';
      consecutiveCorrect: number;
      lastMissedAt: string;
    }>
  > {
    const mistakes = await this.db
      .select()
      .from(mistakeEntries)
      .where(
        and(
          eq(mistakeEntries.userId, userId),
          sql`${mistakeEntries.status} IN ('open', 'learning')`
        )
      )
      .orderBy(desc(mistakeEntries.lastMissedAt))
      .all();

    if (mistakes.length === 0) return [];

    const publishedCandidates = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
      })
      .from(questions)
      .where(
        and(
          inArray(
            questions.id,
            mistakes.map((m) => m.questionId)
          ),
          eq(questions.status, 'published')
        )
      )
      .all();

    const optRowsMistake =
      publishedCandidates.length > 0
        ? await this.db
            .select({
              questionId: questionOptions.questionId,
              optionText: questionOptions.optionText,
            })
            .from(questionOptions)
            .where(inArray(questionOptions.questionId, publishedCandidates.map((q) => q.id)))
            .all()
        : [];
    const mistakeOptsByQ = new Map<string, Array<{ optionText: string }>>();
    for (const o of optRowsMistake) {
      const list = mistakeOptsByQ.get(o.questionId) ?? [];
      list.push({ optionText: o.optionText });
      mistakeOptsByQ.set(o.questionId, list);
    }

    const publishedIds = new Set(
      publishedCandidates
        .filter(
          (q) =>
            !isQuestionBlockedForStudents({
              stem: q.stem,
              explanation: q.explanation,
              options: mistakeOptsByQ.get(q.id) ?? [],
              attachedImageUrl: q.imageUrl,
              sourcePageImageId: q.sourcePageImageId,
            })
        )
        .map((q) => q.id)
    );

    const visibleMistakes = mistakes.filter((m) => publishedIds.has(m.questionId));
    const hydrated = await this.hydrateStudentQuestions(
      userId,
      visibleMistakes.map((m) => m.questionId)
    );
    const qMap = new Map(hydrated.map((q) => [q.id, q]));

    return visibleMistakes
      .filter((m) => qMap.has(m.questionId))
      .map((m) => ({
        question: qMap.get(m.questionId)!,
        mistakeStatus: m.status as 'open' | 'learning',
        consecutiveCorrect: m.consecutiveCorrect,
        lastMissedAt: m.lastMissedAt,
      }));
  }

  async addBookmark(userId: string, input: unknown): Promise<{ ok: true; questionId: string }> {
    const parsed = bookmarkCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new PracticeError(
        parsed.error.issues[0]?.message ?? 'Invalid bookmark input',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { questionId, note } = parsed.data;
    const questionRow = await this.db
      .select({ id: questions.id, status: questions.status })
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!questionRow || questionRow.status !== 'published') {
      throw new PracticeError('Published question not found', 404, 'QUESTION_NOT_FOUND');
    }

    const existing = await this.db
      .select({ id: bookmarks.id })
      .from(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.entityType, 'question'),
          eq(bookmarks.entityId, questionId)
        )
      )
      .get();

    if (existing) {
      await this.db
        .update(bookmarks)
        .set({ note })
        .where(eq(bookmarks.id, existing.id))
        .run();
    } else {
      await this.db
        .insert(bookmarks)
        .values({
          id: `bmk-${crypto.randomUUID()}`,
          userId,
          entityType: 'question',
          entityId: questionId,
          note,
        })
        .run();
    }

    return { ok: true, questionId };
  }

  async removeBookmark(userId: string, questionId: string): Promise<{ ok: true }> {
    await this.db
      .delete(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.entityType, 'question'),
          eq(bookmarks.entityId, questionId)
        )
      )
      .run();
    return { ok: true };
  }

  async listBookmarkedQuestions(userId: string): Promise<
    Array<{
      question: StudentQuestionDto;
      note: string;
      bookmarkedAt: string;
    }>
  > {
    const rows = await this.db
      .select()
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, userId), eq(bookmarks.entityType, 'question')))
      .orderBy(desc(bookmarks.createdAt))
      .all();

    if (rows.length === 0) return [];

    const publishedBookmarks = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
      })
      .from(questions)
      .where(
        and(
          inArray(
            questions.id,
            rows.map((r) => r.entityId)
          ),
          eq(questions.status, 'published')
        )
      )
      .all();

    const bmOptRows =
      publishedBookmarks.length > 0
        ? await this.db
            .select({
              questionId: questionOptions.questionId,
              optionText: questionOptions.optionText,
            })
            .from(questionOptions)
            .where(inArray(questionOptions.questionId, publishedBookmarks.map((q) => q.id)))
            .all()
        : [];
    const bmOptsByQ = new Map<string, Array<{ optionText: string }>>();
    for (const o of bmOptRows) {
      const list = bmOptsByQ.get(o.questionId) ?? [];
      list.push({ optionText: o.optionText });
      bmOptsByQ.set(o.questionId, list);
    }

    const publishedIds = new Set(
      publishedBookmarks
        .filter(
          (q) =>
            !isQuestionBlockedForStudents({
              stem: q.stem,
              explanation: q.explanation,
              options: bmOptsByQ.get(q.id) ?? [],
              attachedImageUrl: q.imageUrl,
              sourcePageImageId: q.sourcePageImageId,
            })
        )
        .map((q) => q.id)
    );

    const visible = rows.filter((r) => publishedIds.has(r.entityId));
    const hydrated = await this.hydrateStudentQuestions(
      userId,
      visible.map((r) => r.entityId)
    );
    const qMap = new Map(hydrated.map((q) => [q.id, q]));

    return visible
      .filter((r) => qMap.has(r.entityId))
      .map((r) => ({
        question: qMap.get(r.entityId)!,
        note: r.note,
        bookmarkedAt: r.createdAt,
      }));
  }
}
