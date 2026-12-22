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
  auditLog,
  bookmarks,
  chapters,
  examSetItems,
  examSets,
  examTemplates,
  mistakeEntries,
  modules,
  questionOptions,
  questionStats,
  questions,
  universities,
} from '../db/schema';
import {
  normalizeOptionLabels,
  scoreQrocSelfGrade,
  scoreQuestion,
  ScoringError,
  VALID_OPTION_LABELS,
  validateQrocSelfGradeScore,
  type OptionLabel,
  type QuestionType,
  type ScoringMode,
} from './scoring-service';
import { parseStoredKeywords } from './question-service';
import type {
  PracticeQrocRevealDto,
  StudentQuestionDto,
  StudentQuestionOptionDto,
} from './practice-service';
import { recordQuestionOutcomeTx } from './retention-service';
import {
  matchesModuleSemesterFilter,
  resolveEffectiveSemesterStatus,
  semesterStatusToDisplayNumber,
  type SemesterStatus,
} from './curriculum-service';
import {
  isQuestionBlockedForStudents,
  resolveSourcePagesForQuestions,
} from './source-page-service';

export const difficultyDistributionSchema = z.object({
  easy: z.coerce.number().min(0).max(100).default(34),
  medium: z.coerce.number().min(0).max(100).default(33),
  hard: z.coerce.number().min(0).max(100).default(33),
});

export type DifficultyDistribution = z.infer<typeof difficultyDistributionSchema>;

export const createExamSetSchema = z.object({
  moduleId: z.string().trim().min(1, 'Module is required'),
  chapterId: z.string().trim().optional().nullable(),
  universityId: z.string().trim().optional().nullable(),
  titleFr: z.string().trim().min(3, 'French title must be at least 3 characters').max(200),
  titleAr: z.string().trim().min(3, 'Arabic title must be at least 3 characters').max(200),
  academicYear: z.string().trim().max(40).optional().nullable(),
  durationMinutes: z.coerce.number().int().min(1).max(360).default(60),
  scoringMode: z.enum(['strict', 'partial']).default('strict'),
  instructionsFr: z.string().trim().max(2000).default(''),
  instructionsAr: z.string().trim().max(2000).default(''),
  questionIds: z
    .array(z.string().trim().min(1))
    .min(1, 'At least one published question is required')
    .max(200),
});

export const updateExamSetSchema = createExamSetSchema.partial().extend({
  questionIds: z.array(z.string().trim().min(1)).min(1).max(200).optional(),
});

export const publishExamSetSchema = z.object({
  isPublished: z.boolean(),
});

export type ExamQuestionTypeFilter = 'all' | 'QCM_QCS' | 'QCS' | 'QCM' | 'QROC';

const examQuestionTypeFilterSchema = z.preprocess((value) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (!trimmed || trimmed.toLowerCase() === 'all') return 'all';
  return trimmed.toUpperCase();
}, z.enum(['all', 'QCM_QCS', 'QCS', 'QCM', 'QROC']));

export const createExamTemplateSchema = z.object({
  moduleId: z.string().trim().min(1, 'Module is required'),
  chapterId: z.string().trim().optional().nullable(),
  universityId: z.string().trim().optional().nullable(),
  titleFr: z.string().trim().min(3, 'French title must be at least 3 characters').max(200),
  titleAr: z.string().trim().min(3, 'Arabic title must be at least 3 characters').max(200),
  questionCount: z.coerce.number().int().min(1).max(150).default(20),
  durationMinutes: z.coerce.number().int().min(1).max(360).default(30),
  scoringMode: z.enum(['strict', 'partial']).default('strict'),
  questionType: examQuestionTypeFilterSchema.default('all'),
  difficultyDistribution: difficultyDistributionSchema.default({
    easy: 34,
    medium: 33,
    hard: 33,
  }),
  isPublished: z.boolean().default(true),
});

export const updateExamTemplateSchema = createExamTemplateSchema.partial();

export const startExamSetSchema = z.object({
  examSetId: z.string().trim().min(1, 'examSetId is required'),
});

export const startRandomExamSchema = z.object({
  templateId: z.string().trim().optional(),
  moduleId: z.string().trim().optional(),
  chapterId: z.string().trim().optional().nullable(),
  questionCount: z.coerce.number().int().min(1).max(150).optional(),
  durationMinutes: z.coerce.number().int().min(1).max(360).optional(),
  scoringMode: z.enum(['strict', 'partial']).optional(),
  questionType: examQuestionTypeFilterSchema.optional(),
  includeSansCorrige: z.boolean().optional().default(false),
  difficultyDistribution: difficultyDistributionSchema.optional(),
});

export const autosaveExamItemSchema = z
  .object({
    selectedLabels: z.array(z.string()).max(5).optional(),
    studentAnswerText: z.string().max(4000).optional(),
    selfGradeScore: z.union([z.literal(0), z.literal(0.5), z.literal(1)]).nullable().optional(),
    isFlagged: z.boolean().optional(),
  })
  .refine(
    (v) =>
      v.selectedLabels !== undefined ||
      v.studentAnswerText !== undefined ||
      v.selfGradeScore !== undefined ||
      v.isFlagged !== undefined,
    {
      message:
        'Either selectedLabels, studentAnswerText, selfGradeScore, or isFlagged must be provided',
    }
  );

export const examQrocRevealSchema = z.object({
  questionId: z.string().trim().min(1, 'questionId is required'),
});

export interface ExamSetSummaryDto {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  universityId: string | null;
  effectiveUniversityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  titleFr: string;
  titleAr: string;
  academicYear: string | null;
  durationMinutes: number;
  scoringMode: ScoringMode;
  instructionsFr: string;
  instructionsAr: string;
  isPublished: boolean;
  questionCount: number;
  questionIds?: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ExamTemplateDto {
  id: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  moduleTitleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  universityId: string | null;
  effectiveUniversityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  titleFr: string;
  titleAr: string;
  questionCount: number;
  availablePublishedCount: number;
  durationMinutes: number;
  scoringMode: ScoringMode;
  questionType: ExamQuestionTypeFilter;
  difficultyDistribution: DifficultyDistribution;
  isPublished: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ChapterPerformanceDto {
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  totalQuestions: number;
  answeredCount: number;
  correctCount: number;
  incorrectCount: number;
  unansweredCount: number;
  earnedPoints: number;
  accuracyPercent: number;
}

export interface ExamAttemptSummaryDto {
  id: string;
  mode: 'exam_set' | 'exam_template';
  examSetId: string | null;
  examTemplateId: string | null;
  titleFr: string;
  titleAr: string;
  moduleId: string | null;
  moduleCode: string | null;
  studyYear: number | null;
  academicYear: string | null;
  scoringMode: ScoringMode;
  durationMinutes: number;
  status: 'in_progress' | 'submitted' | 'expired';
  startedAt: string;
  deadlineAt: string;
  serverNow: string;
  remainingSeconds: number;
  submittedAt: string | null;
  timeSpentSeconds: number;
  totalQuestions: number;
  answeredCount: number;
  flaggedCount: number;
  correctCount: number | null;
  incorrectCount: number | null;
  unansweredCount: number | null;
  earnedPoints: number | null;
  scorePercent: number | null;
}

export interface ExamAttemptItemDto {
  id: string;
  sortOrder: number;
  question: StudentQuestionDto;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string | null;
  selfGradeScore?: number | null;
  isFlagged: boolean;
  answeredAt: string | null;
  // Strictly null / undefined while status === 'in_progress' (except QROC selfGradeScore)
  isCorrect: boolean | null;
  earnedScore: number | null;
  correctLabels?: OptionLabel[];
  explanation?: string;
  modelAnswer?: string;
  keywords?: string[];
}

export interface ExamAttemptDetailDto {
  attempt: ExamAttemptSummaryDto;
  items: ExamAttemptItemDto[];
  chapterBreakdown: ChapterPerformanceDto[];
}

export interface ExamAutosaveResultDto {
  attemptId: string;
  questionId: string;
  selectedLabels: OptionLabel[];
  studentAnswerText?: string | null;
  selfGradeScore?: number | null;
  isFlagged: boolean;
  savedAt: string;
  serverNow: string;
  remainingSeconds: number;
  answeredCount: number;
  flaggedCount: number;
}

export class ExamError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'EXAM_ERROR'
  ) {
    super(message);
  }
}

interface StoredExamMetadata {
  titleFr: string;
  titleAr: string;
  moduleId: string | null;
  moduleCode: string | null;
  studyYear: number | null;
  academicYear: string | null;
  durationMinutes: number;
  scoringMode: ScoringMode;
  instructionsFr?: string;
  instructionsAr?: string;
}

interface StoredTemplateConfig {
  questionType?: ExamQuestionTypeFilter;
  difficultyDistribution?: DifficultyDistribution;
}

function hasAnsweredExamItem(item: {
  selectedLabelsJson: string;
  studentAnswerText?: string | null;
  answeredAt?: string | null;
}): boolean {
  try {
    const parsed = JSON.parse(item.selectedLabelsJson);
    if (Array.isArray(parsed) && parsed.length > 0) return true;
  } catch {
    // ignore
  }
  if (item.studentAnswerText && item.studentAnswerText.trim().length > 0) return true;
  if (item.answeredAt !== null && item.answeredAt !== undefined) return true;
  return false;
}

export function shuffleWithCrypto<T>(items: readonly T[]): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = crypto.randomInt(i + 1);
    const tmp = arr[i]!;
    arr[i] = arr[j]!;
    arr[j] = tmp;
  }
  return arr;
}

/**
 * Pure, unit-testable random question selector respecting difficulty distribution
 * (easy: 1–2, medium: 3, hard: 4–5) and guaranteeing zero duplicates.
 */
export function selectRandomQuestionsWithDistribution(
  pool: ReadonlyArray<{ id: string; difficulty: number }>,
  requestedCount: number,
  distribution: DifficultyDistribution
): string[] {
  // Deduplicate input pool defensively
  const uniqueMap = new Map<string, { id: string; difficulty: number }>();
  for (const q of pool) {
    if (!uniqueMap.has(q.id)) {
      uniqueMap.set(q.id, q);
    }
  }
  const uniquePool = Array.from(uniqueMap.values());

  if (uniquePool.length === 0) {
    throw new ExamError(
      'No published questions match the exam configuration',
      404,
      'NO_QUESTIONS_AVAILABLE'
    );
  }

  if (requestedCount < 1) {
    throw new ExamError('Question count must be at least 1', 400, 'INVALID_QUESTION_COUNT');
  }

  if (uniquePool.length < requestedCount) {
    throw new ExamError(
      `Only ${uniquePool.length} published question(s) available, cannot generate ${requestedCount}`,
      400,
      'INSUFFICIENT_QUESTIONS'
    );
  }

  const totalWeight = distribution.easy + distribution.medium + distribution.hard;
  if (totalWeight <= 0) {
    return shuffleWithCrypto(uniquePool)
      .slice(0, requestedCount)
      .map((q) => q.id);
  }

  const easyBucket = shuffleWithCrypto(uniquePool.filter((q) => q.difficulty <= 2));
  const mediumBucket = shuffleWithCrypto(uniquePool.filter((q) => q.difficulty === 3));
  const hardBucket = shuffleWithCrypto(uniquePool.filter((q) => q.difficulty >= 4));

  // Largest-remainder quota allocation so quotas always sum to requestedCount
  const rawQuotas = [
    { key: 'easy' as const, exact: (requestedCount * distribution.easy) / totalWeight },
    { key: 'medium' as const, exact: (requestedCount * distribution.medium) / totalWeight },
    { key: 'hard' as const, exact: (requestedCount * distribution.hard) / totalWeight },
  ];
  const quotas = new Map<'easy' | 'medium' | 'hard', number>();
  let allocated = 0;
  for (const item of rawQuotas) {
    const floorVal = Math.floor(item.exact);
    quotas.set(item.key, floorVal);
    allocated += floorVal;
  }
  const remainders = [...rawQuotas].sort(
    (a, b) => (b.exact - Math.floor(b.exact)) - (a.exact - Math.floor(a.exact))
  );
  let idx = 0;
  while (allocated < requestedCount) {
    const target = remainders[idx % remainders.length]!;
    quotas.set(target.key, (quotas.get(target.key) ?? 0) + 1);
    allocated += 1;
    idx += 1;
  }

  const pickedIds: string[] = [];
  const pickedSet = new Set<string>();

  const drawFrom = (bucket: Array<{ id: string; difficulty: number }>, count: number) => {
    let taken = 0;
    for (const q of bucket) {
      if (taken >= count) break;
      if (!pickedSet.has(q.id)) {
        pickedSet.add(q.id);
        pickedIds.push(q.id);
        taken += 1;
      }
    }
  };

  drawFrom(easyBucket, quotas.get('easy') ?? 0);
  drawFrom(mediumBucket, quotas.get('medium') ?? 0);
  drawFrom(hardBucket, quotas.get('hard') ?? 0);

  // Fill any shortfall from remaining unused published questions across buckets
  if (pickedIds.length < requestedCount) {
    const remaining = shuffleWithCrypto(uniquePool.filter((q) => !pickedSet.has(q.id)));
    for (const q of remaining) {
      if (pickedIds.length >= requestedCount) break;
      pickedSet.add(q.id);
      pickedIds.push(q.id);
    }
  }

  return shuffleWithCrypto(pickedIds);
}

export class ExamService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly nowProvider: () => Date = () => new Date()
  ) {
    this.db = resolveDb(dbOrConn);
  }

  private now(): Date {
    return this.nowProvider();
  }

  private sortOptions<T extends { label: string }>(options: T[]): T[] {
    const orderMap = new Map<string, number>(
      VALID_OPTION_LABELS.map((label, idx) => [label, idx])
    );
    return [...options].sort(
      (a, b) => (orderMap.get(a.label) ?? 99) - (orderMap.get(b.label) ?? 99)
    );
  }

  private async validateModuleAndChapter(
    moduleId: string,
    chapterId?: string | null
  ): Promise<{ moduleRow: typeof modules.$inferSelect; chapterRow: typeof chapters.$inferSelect | null }> {
    const moduleRow = await this.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    if (!moduleRow) {
      throw new ExamError('Module not found', 404, 'MODULE_NOT_FOUND');
    }

    let chapterRow: typeof chapters.$inferSelect | null = null;
    if (chapterId) {
      chapterRow =
        (await this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get()) ?? null;
      if (!chapterRow || chapterRow.moduleId !== moduleId) {
        throw new ExamError(
          'Chapter does not belong to the selected module',
          400,
          'INVALID_CHAPTER'
        );
      }
    }

    return { moduleRow, chapterRow };
  }

  private async assertValidUniversityId(universityId: string | null | undefined): Promise<string | null> {
    if (!universityId) return null;
    const found = await this.db
      .select({ id: universities.id })
      .from(universities)
      .where(eq(universities.id, universityId))
      .get();
    if (!found) {
      throw new ExamError('University not found', 404, 'UNIVERSITY_NOT_FOUND');
    }
    return found.id;
  }

  private async validatePublishedExamQuestions(
    questionIds: readonly string[]
  ): Promise<Map<string, number>> {
    const seen = new Set<string>();
    for (const qId of questionIds) {
      if (seen.has(qId)) {
        throw new ExamError(
          `Duplicate question ID ${qId} is not allowed in an exam paper`,
          400,
          'DUPLICATE_EXAM_QUESTION'
        );
      }
      seen.add(qId);
    }

    const rows = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        version: questions.version,
      })
      .from(questions)
      .where(inArray(questions.id, [...questionIds]))
      .all();

    const rowMap = new Map(rows.map((r) => [r.id, r]));
    for (const qId of questionIds) {
      const found = rowMap.get(qId);
      if (!found || found.status !== 'published') {
        throw new ExamError(
          `Question ${qId} must exist and be published before inclusion in an exam`,
          400,
          'UNPUBLISHED_OR_MISSING_QUESTION'
        );
      }
    }

    return new Map(rows.map((r) => [r.id, r.version]));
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

  // ============================================================================
  // ADMIN — FIXED EXAM SETS MANAGEMENT
  // ============================================================================

  async listExamSets(options: {
    includeUnpublished: boolean;
    studyYear?: number;
    semester?: number;
    moduleId?: string;
    universityId?: string;
    universityScope?: 'all' | 'compatible' | 'specific';
  }): Promise<ExamSetSummaryDto[]> {
    const scope = options.universityScope ?? 'compatible';
    const univMap = new Map(
      (
        await this.db
          .select()
          .from(universities)
          .all()
      ).map((u) => [u.id, u])
    );

    const rows = (
      await this.db
        .select({
          examSet: examSets,
          module: modules,
          chapter: chapters,
        })
        .from(examSets)
        .innerJoin(modules, eq(examSets.moduleId, modules.id))
        .leftJoin(chapters, eq(examSets.chapterId, chapters.id))
        .orderBy(desc(examSets.createdAt))
        .all()
    )
      .filter((r) => (options.includeUnpublished ? true : Boolean(r.examSet.isPublished)))
      .filter((r) =>
        options.studyYear ? (r.examSet.studyYear ?? r.module.studyYear) === options.studyYear : true
      )
      .filter((r) =>
        matchesModuleSemesterFilter(
          resolveEffectiveSemesterStatus(r.module.semesterStatus, r.module.semester),
          options.semester
        )
      )
      .filter((r) => (options.moduleId ? r.examSet.moduleId === options.moduleId : true))
      .filter((r) => {
        if (!options.universityId || scope === 'all') return true;
        const effectiveUnivId = r.examSet.universityId ?? r.module.universityId ?? null;
        if (scope === 'specific') {
          return effectiveUnivId === options.universityId;
        }
        return effectiveUnivId === options.universityId || effectiveUnivId === null;
      });

    if (rows.length === 0) return [];

    const setIds = rows.map((r) => r.examSet.id);
    const items = await this.db
      .select()
      .from(examSetItems)
      .where(inArray(examSetItems.examSetId, setIds))
      .orderBy(asc(examSetItems.sortOrder))
      .all();

    const itemsBySet = new Map<string, string[]>();
    for (const item of items) {
      const list = itemsBySet.get(item.examSetId) ?? [];
      list.push(item.questionId);
      itemsBySet.set(item.examSetId, list);
    }

    return rows.map(({ examSet: es, module: m, chapter: c }) => {
      const qIds = itemsBySet.get(es.id) ?? [];
      const effectiveUnivId = es.universityId ?? m.universityId ?? null;
      const univ = effectiveUnivId ? univMap.get(effectiveUnivId) : undefined;
      const semStatus = resolveEffectiveSemesterStatus(m.semesterStatus, m.semester);
      return {
        id: es.id,
        moduleId: es.moduleId,
        moduleCode: m.code,
        moduleTitleFr: m.titleFr,
        moduleTitleAr: m.titleAr,
        studyYear: es.studyYear ?? m.studyYear,
        semester: semesterStatusToDisplayNumber(semStatus),
        semesterStatus: semStatus,
        chapterId: es.chapterId ?? null,
        chapterTitleFr: c?.titleFr ?? null,
        chapterTitleAr: c?.titleAr ?? null,
        universityId: es.universityId ?? null,
        effectiveUniversityId: effectiveUnivId,
        universityCode: univ?.code ?? null,
        universityNameFr: univ?.nameFr ?? null,
        universityNameAr: univ?.nameAr ?? null,
        titleFr: es.titleFr,
        titleAr: es.titleAr,
        academicYear: es.academicYear ?? null,
        durationMinutes: es.durationMinutes,
        scoringMode: es.scoringMode as ScoringMode,
        instructionsFr: es.instructionsFr ?? '',
        instructionsAr: es.instructionsAr ?? '',
        isPublished: Boolean(es.isPublished),
        questionCount: qIds.length,
        questionIds: options.includeUnpublished ? qIds : undefined,
        createdAt: es.createdAt,
        updatedAt: es.updatedAt || es.createdAt,
      };
    });
  }

  async createExamSet(actorUserId: string, input: unknown): Promise<ExamSetSummaryDto> {
    const parsed = createExamSetSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid fixed exam paper payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const { moduleRow } = await this.validateModuleAndChapter(data.moduleId, data.chapterId);
    const validUnivId = await this.assertValidUniversityId(data.universityId);
    const versionMap = await this.validatePublishedExamQuestions(data.questionIds);

    const examSetId = `exs-${crypto.randomUUID()}`;
    const nowIso = this.now().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(examSets)
        .values({
          id: examSetId,
          moduleId: data.moduleId,
          chapterId: data.chapterId || null,
          studyYear: moduleRow.studyYear,
          universityId: validUnivId,
          titleFr: data.titleFr,
          titleAr: data.titleAr,
          academicYear: data.academicYear || null,
          durationMinutes: data.durationMinutes,
          scoringMode: data.scoringMode,
          instructionsFr: data.instructionsFr,
          instructionsAr: data.instructionsAr,
          isPublished: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      for (const [index, qId] of data.questionIds.entries()) {
        await tx
          .insert(examSetItems)
          .values({
            id: `exsi-${crypto.randomUUID()}`,
            examSetId,
            questionId: qId,
            questionVersion: versionMap.get(qId) ?? 1,
            sortOrder: index,
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_set.created',
          targetType: 'exam_set',
          targetId: examSetId,
          metadataJson: JSON.stringify({
            moduleId: data.moduleId,
            questionCount: data.questionIds.length,
            scoringMode: data.scoringMode,
          }),
        })
        .run();
    });

    return (await this.listExamSets({ includeUnpublished: true })).find((e) => e.id === examSetId)!;
  }

  async updateExamSet(
    actorUserId: string,
    examSetId: string,
    input: unknown
  ): Promise<ExamSetSummaryDto> {
    const existing = await this.db.select().from(examSets).where(eq(examSets.id, examSetId)).get();
    if (!existing) {
      throw new ExamError('Exam paper not found', 404, 'EXAM_SET_NOT_FOUND');
    }

    const parsed = updateExamSetSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid fixed exam paper update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const nextModuleId = data.moduleId ?? existing.moduleId;
    const nextChapterId = data.chapterId !== undefined ? data.chapterId : existing.chapterId;
    const { moduleRow } = await this.validateModuleAndChapter(nextModuleId, nextChapterId);
    const nextUniversityId =
      data.universityId !== undefined
        ? await this.assertValidUniversityId(data.universityId)
        : existing.universityId;
    const versionMap = data.questionIds
      ? await this.validatePublishedExamQuestions(data.questionIds)
      : null;

    const nowIso = this.now().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(examSets)
        .set({
          moduleId: nextModuleId,
          chapterId: nextChapterId || null,
          studyYear: moduleRow.studyYear,
          universityId: nextUniversityId,
          titleFr: data.titleFr ?? existing.titleFr,
          titleAr: data.titleAr ?? existing.titleAr,
          academicYear: data.academicYear !== undefined ? data.academicYear || null : existing.academicYear,
          durationMinutes: data.durationMinutes ?? existing.durationMinutes,
          scoringMode: data.scoringMode ?? existing.scoringMode,
          instructionsFr: data.instructionsFr ?? existing.instructionsFr,
          instructionsAr: data.instructionsAr ?? existing.instructionsAr,
          updatedAt: nowIso,
        })
        .where(eq(examSets.id, examSetId))
        .run();

      if (data.questionIds && versionMap) {
        await tx.delete(examSetItems).where(eq(examSetItems.examSetId, examSetId)).run();
        for (const [index, qId] of data.questionIds.entries()) {
          await tx
            .insert(examSetItems)
            .values({
              id: `exsi-${crypto.randomUUID()}`,
              examSetId,
              questionId: qId,
              questionVersion: versionMap.get(qId) ?? 1,
              sortOrder: index,
            })
            .run();
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_set.updated',
          targetType: 'exam_set',
          targetId: examSetId,
          metadataJson: JSON.stringify({
            updatedQuestions: Boolean(data.questionIds),
          }),
        })
        .run();
    });

    return (await this.listExamSets({ includeUnpublished: true })).find((e) => e.id === examSetId)!;
  }

  async publishExamSet(
    actorUserId: string,
    examSetId: string,
    input: unknown
  ): Promise<ExamSetSummaryDto> {
    const parsed = publishExamSetSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError('Invalid publish payload', 400, 'VALIDATION_ERROR');
    }

    const existing = await this.db.select().from(examSets).where(eq(examSets.id, examSetId)).get();
    if (!existing) {
      throw new ExamError('Exam paper not found', 404, 'EXAM_SET_NOT_FOUND');
    }

    if (parsed.data.isPublished) {
      const items = await this.db
        .select({ questionId: examSetItems.questionId })
        .from(examSetItems)
        .where(eq(examSetItems.examSetId, examSetId))
        .orderBy(asc(examSetItems.sortOrder))
        .all();

      if (items.length === 0) {
        throw new ExamError(
          'Cannot publish an exam paper with zero questions',
          400,
          'EMPTY_EXAM_SET'
        );
      }
      await this.validatePublishedExamQuestions(items.map((i) => i.questionId));
    }

    const nowIso = this.now().toISOString();
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(examSets)
        .set({
          isPublished: parsed.data.isPublished,
          updatedAt: nowIso,
        })
        .where(eq(examSets.id, examSetId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: parsed.data.isPublished ? 'exam_set.published' : 'exam_set.unpublished',
          targetType: 'exam_set',
          targetId: examSetId,
          metadataJson: JSON.stringify({ isPublished: parsed.data.isPublished }),
        })
        .run();
    });

    return (await this.listExamSets({ includeUnpublished: true })).find((e) => e.id === examSetId)!;
  }

  async deleteExamSet(actorUserId: string, examSetId: string): Promise<void> {
    const existing = await this.db.select().from(examSets).where(eq(examSets.id, examSetId)).get();
    if (!existing) {
      throw new ExamError('Exam paper not found', 404, 'EXAM_SET_NOT_FOUND');
    }

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx.delete(examSets).where(eq(examSets.id, examSetId)).run();
      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_set.deleted',
          targetType: 'exam_set',
          targetId: examSetId,
          metadataJson: JSON.stringify({ titleFr: existing.titleFr }),
        })
        .run();
    });
  }

  // ============================================================================
  // ADMIN & STUDENT — RANDOM EXAM TEMPLATES
  // ============================================================================

  private async getMatchingPublishedPool(filters: {
    moduleId: string;
    chapterId?: string | null;
    questionType?: ExamQuestionTypeFilter;
    includeSansCorrige?: boolean;
  }): Promise<Array<{ id: string; difficulty: number }>> {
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

    const includeSansCorrige = Boolean(filters.includeSansCorrige);

    const candidates = (
      await this.db
        .select({
          id: questions.id,
          difficulty: questions.difficulty,
          chapterId: questions.chapterId,
          questionType: questions.questionType,
          stem: questions.stem,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          hasOfficialCorrige: questions.hasOfficialCorrige,
        })
        .from(questions)
        .where(and(eq(questions.moduleId, filters.moduleId), eq(questions.status, 'published')))
        .all()
    )
      .filter((r) => (includeSansCorrige ? true : Boolean(r.hasOfficialCorrige)))
      .filter((r) =>
        allowedChapterIds ? Boolean(r.chapterId && allowedChapterIds.has(r.chapterId)) : true
      )
      .filter((r) => {
        if (!filters.questionType || filters.questionType === 'all') return true;
        if (filters.questionType === 'QCM_QCS') {
          return r.questionType === 'QCS' || r.questionType === 'QCM';
        }
        return r.questionType === filters.questionType;
      });

    const qcmIds = candidates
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

    return candidates
      .filter(
        (r) =>
          !isQuestionBlockedForStudents({
            stem: r.stem,
            explanation: r.explanation,
            options: optsByQ.get(r.id) ?? [],
            attachedImageUrl: r.imageUrl,
            sourcePageImageId: r.sourcePageImageId,
          })
      )
      .map((r) => ({ id: r.id, difficulty: r.difficulty }));
  }

  async listExamTemplates(options: {
    includeUnpublished: boolean;
    studyYear?: number;
    semester?: number;
    moduleId?: string;
    universityId?: string;
    universityScope?: 'all' | 'compatible' | 'specific';
  }): Promise<ExamTemplateDto[]> {
    const scope = options.universityScope ?? 'compatible';
    const univMap = new Map(
      (
        await this.db
          .select()
          .from(universities)
          .all()
      ).map((u) => [u.id, u])
    );

    const rows = (
      await this.db
        .select({
          template: examTemplates,
          module: modules,
          chapter: chapters,
        })
        .from(examTemplates)
        .innerJoin(modules, eq(examTemplates.moduleId, modules.id))
        .leftJoin(chapters, eq(examTemplates.chapterId, chapters.id))
        .orderBy(desc(examTemplates.createdAt))
        .all()
    )
      .filter((r) => (options.includeUnpublished ? true : Boolean(r.template.isPublished)))
      .filter((r) =>
        options.studyYear ? (r.template.studyYear ?? r.module.studyYear) === options.studyYear : true
      )
      .filter((r) =>
        matchesModuleSemesterFilter(
          resolveEffectiveSemesterStatus(r.module.semesterStatus, r.module.semester),
          options.semester
        )
      )
      .filter((r) => (options.moduleId ? r.template.moduleId === options.moduleId : true))
      .filter((r) => {
        if (!options.universityId || scope === 'all') return true;
        const effectiveUnivId = r.template.universityId ?? r.module.universityId ?? null;
        if (scope === 'specific') {
          return effectiveUnivId === options.universityId;
        }
        return effectiveUnivId === options.universityId || effectiveUnivId === null;
      });

    const result: ExamTemplateDto[] = [];
    for (const { template: tpl, module: m, chapter: c } of rows) {
      let cfg: StoredTemplateConfig = {};
      try {
        cfg = JSON.parse(tpl.configJson || '{}') as StoredTemplateConfig;
      } catch {
        cfg = {};
      }
      const questionType = cfg.questionType ?? 'all';
      const difficultyDistribution: DifficultyDistribution = {
        easy: cfg.difficultyDistribution?.easy ?? 34,
        medium: cfg.difficultyDistribution?.medium ?? 33,
        hard: cfg.difficultyDistribution?.hard ?? 33,
      };
      const available = (
        await this.getMatchingPublishedPool({
          moduleId: tpl.moduleId,
          chapterId: tpl.chapterId,
          questionType,
        })
      ).length;
      const effectiveUnivId = tpl.universityId ?? m.universityId ?? null;
      const univ = effectiveUnivId ? univMap.get(effectiveUnivId) : undefined;
      const semStatus = resolveEffectiveSemesterStatus(m.semesterStatus, m.semester);

      result.push({
        id: tpl.id,
        moduleId: tpl.moduleId,
        moduleCode: m.code,
        moduleTitleFr: m.titleFr,
        moduleTitleAr: m.titleAr,
        studyYear: tpl.studyYear ?? m.studyYear,
        semester: semesterStatusToDisplayNumber(semStatus),
        semesterStatus: semStatus,
        chapterId: tpl.chapterId ?? null,
        chapterTitleFr: c?.titleFr ?? null,
        chapterTitleAr: c?.titleAr ?? null,
        universityId: tpl.universityId ?? null,
        effectiveUniversityId: effectiveUnivId,
        universityCode: univ?.code ?? null,
        universityNameFr: univ?.nameFr ?? null,
        universityNameAr: univ?.nameAr ?? null,
        titleFr: tpl.titleFr,
        titleAr: tpl.titleAr,
        questionCount: tpl.questionCount,
        availablePublishedCount: available,
        durationMinutes: tpl.durationMinutes,
        scoringMode: tpl.scoringMode as ScoringMode,
        questionType,
        difficultyDistribution,
        isPublished: Boolean(tpl.isPublished),
        createdAt: tpl.createdAt,
        updatedAt: tpl.updatedAt || tpl.createdAt,
      });
    }
    return result;
  }

  async createExamTemplate(actorUserId: string, input: unknown): Promise<ExamTemplateDto> {
    const parsed = createExamTemplateSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid exam template payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const { moduleRow } = await this.validateModuleAndChapter(data.moduleId, data.chapterId);
    const validUnivId = await this.assertValidUniversityId(data.universityId);

    const id = `ext-${crypto.randomUUID()}`;
    const nowIso = this.now().toISOString();
    const configJson = JSON.stringify({
      questionType: data.questionType,
      difficultyDistribution: data.difficultyDistribution,
    });

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(examTemplates)
        .values({
          id,
          moduleId: data.moduleId,
          chapterId: data.chapterId || null,
          studyYear: moduleRow.studyYear,
          universityId: validUnivId,
          titleFr: data.titleFr,
          titleAr: data.titleAr,
          questionCount: data.questionCount,
          durationMinutes: data.durationMinutes,
          scoringMode: data.scoringMode,
          isPublished: data.isPublished,
          configJson,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_template.created',
          targetType: 'exam_template',
          targetId: id,
          metadataJson: JSON.stringify({
            moduleId: data.moduleId,
            questionCount: data.questionCount,
            scoringMode: data.scoringMode,
          }),
        })
        .run();
    });

    return (await this.listExamTemplates({ includeUnpublished: true })).find((t) => t.id === id)!;
  }

  async updateExamTemplate(
    actorUserId: string,
    templateId: string,
    input: unknown
  ): Promise<ExamTemplateDto> {
    const existing = await this.db
      .select()
      .from(examTemplates)
      .where(eq(examTemplates.id, templateId))
      .get();
    if (!existing) {
      throw new ExamError('Exam template not found', 404, 'EXAM_TEMPLATE_NOT_FOUND');
    }

    const parsed = updateExamTemplateSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid exam template update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const nextModuleId = data.moduleId ?? existing.moduleId;
    const nextChapterId = data.chapterId !== undefined ? data.chapterId : existing.chapterId;
    const { moduleRow } = await this.validateModuleAndChapter(nextModuleId, nextChapterId);
    const nextUniversityId =
      data.universityId !== undefined
        ? await this.assertValidUniversityId(data.universityId)
        : existing.universityId;

    let prevCfg: StoredTemplateConfig = {};
    try {
      prevCfg = JSON.parse(existing.configJson || '{}') as StoredTemplateConfig;
    } catch {
      prevCfg = {};
    }

    const nextConfigJson = JSON.stringify({
      questionType: data.questionType ?? prevCfg.questionType ?? 'all',
      difficultyDistribution: data.difficultyDistribution ??
        prevCfg.difficultyDistribution ?? { easy: 34, medium: 33, hard: 33 },
    });

    const nowIso = this.now().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(examTemplates)
        .set({
          moduleId: nextModuleId,
          chapterId: nextChapterId || null,
          studyYear: moduleRow.studyYear,
          universityId: nextUniversityId,
          titleFr: data.titleFr ?? existing.titleFr,
          titleAr: data.titleAr ?? existing.titleAr,
          questionCount: data.questionCount ?? existing.questionCount,
          durationMinutes: data.durationMinutes ?? existing.durationMinutes,
          scoringMode: data.scoringMode ?? existing.scoringMode,
          isPublished: data.isPublished ?? existing.isPublished,
          configJson: nextConfigJson,
          updatedAt: nowIso,
        })
        .where(eq(examTemplates.id, templateId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_template.updated',
          targetType: 'exam_template',
          targetId: templateId,
          metadataJson: JSON.stringify({ moduleId: nextModuleId }),
        })
        .run();
    });

    return (await this.listExamTemplates({ includeUnpublished: true })).find(
      (t) => t.id === templateId
    )!;
  }

  async deleteExamTemplate(actorUserId: string, templateId: string): Promise<void> {
    const existing = await this.db
      .select()
      .from(examTemplates)
      .where(eq(examTemplates.id, templateId))
      .get();
    if (!existing) {
      throw new ExamError('Exam template not found', 404, 'EXAM_TEMPLATE_NOT_FOUND');
    }

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx.delete(examTemplates).where(eq(examTemplates.id, templateId)).run();
      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'exam_template.deleted',
          targetType: 'exam_template',
          targetId: templateId,
          metadataJson: JSON.stringify({ titleFr: existing.titleFr }),
        })
        .run();
    });
  }

  // ============================================================================
  // STUDENT — EXAM CATALOG & RANDOM GENERATOR PREVIEW
  // ============================================================================

  async previewRandomExamPool(input: {
    moduleId: string;
    chapterId?: string | null;
    questionType?: ExamQuestionTypeFilter;
    includeSansCorrige?: boolean;
  }): Promise<{
    totalMatching: number;
    easyCount: number;
    mediumCount: number;
    hardCount: number;
  }> {
    await this.validateModuleAndChapter(input.moduleId, input.chapterId);
    const pool = await this.getMatchingPublishedPool(input);
    return {
      totalMatching: pool.length,
      easyCount: pool.filter((q) => q.difficulty <= 2).length,
      mediumCount: pool.filter((q) => q.difficulty === 3).length,
      hardCount: pool.filter((q) => q.difficulty >= 4).length,
    };
  }

  // ============================================================================
  // STUDENT — START FIXED OR RANDOM EXAM ATTEMPT
  // ============================================================================

  async startFixedExamAttempt(userId: string, input: unknown): Promise<ExamAttemptDetailDto> {
    const parsed = startExamSetSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'examSetId is required',
        400,
        'VALIDATION_ERROR'
      );
    }

    const row = await this.db
      .select({
        examSet: examSets,
        module: modules,
      })
      .from(examSets)
      .innerJoin(modules, eq(examSets.moduleId, modules.id))
      .where(eq(examSets.id, parsed.data.examSetId))
      .get();

    if (!row || !row.examSet.isPublished) {
      throw new ExamError('Published exam paper not found', 404, 'EXAM_SET_NOT_FOUND');
    }

    const itemRows = await this.db
      .select({
        questionId: examSetItems.questionId,
        sortOrder: examSetItems.sortOrder,
        status: questions.status,
        version: questions.version,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
      })
      .from(examSetItems)
      .innerJoin(questions, eq(examSetItems.questionId, questions.id))
      .where(eq(examSetItems.examSetId, row.examSet.id))
      .orderBy(asc(examSetItems.sortOrder))
      .all();

    const examOptRows =
      itemRows.length > 0
        ? await this.db
            .select({
              questionId: questionOptions.questionId,
              optionText: questionOptions.optionText,
            })
            .from(questionOptions)
            .where(inArray(questionOptions.questionId, itemRows.map((i) => i.questionId)))
            .all()
        : [];
    const examOptsByQ = new Map<string, Array<{ optionText: string }>>();
    for (const o of examOptRows) {
      const list = examOptsByQ.get(o.questionId) ?? [];
      list.push({ optionText: o.optionText });
      examOptsByQ.set(o.questionId, list);
    }

    const publishedItems = itemRows.filter(
      (i) =>
        i.status === 'published' &&
        !isQuestionBlockedForStudents({
          stem: i.stem,
          explanation: i.explanation,
          options: examOptsByQ.get(i.questionId) ?? [],
          attachedImageUrl: i.imageUrl,
          sourcePageImageId: i.sourcePageImageId,
        })
    );
    if (publishedItems.length === 0) {
      throw new ExamError(
        'This exam paper has no published questions available',
        400,
        'NO_QUESTIONS_AVAILABLE'
      );
    }

    // Deduplicate defensively while preserving exact exam set sortOrder
    const uniqueOrdered: Array<{ questionId: string; version: number }> = [];
    const seen = new Set<string>();
    for (const item of publishedItems) {
      if (!seen.has(item.questionId)) {
        seen.add(item.questionId);
        uniqueOrdered.push({ questionId: item.questionId, version: item.version });
      }
    }

    const nowDate = this.now();
    const startedAt = nowDate.toISOString();
    const deadlineAt = new Date(
      nowDate.getTime() + row.examSet.durationMinutes * 60_000
    ).toISOString();

    const metadata: StoredExamMetadata = {
      titleFr: row.examSet.titleFr,
      titleAr: row.examSet.titleAr,
      moduleId: row.examSet.moduleId,
      moduleCode: row.module.code,
      studyYear: row.examSet.studyYear ?? row.module.studyYear,
      academicYear: row.examSet.academicYear ?? null,
      durationMinutes: row.examSet.durationMinutes,
      scoringMode: row.examSet.scoringMode as ScoringMode,
      instructionsFr: row.examSet.instructionsFr ?? '',
      instructionsAr: row.examSet.instructionsAr ?? '',
    };

    const attemptId = `att-${crypto.randomUUID()}`;
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(attempts)
        .values({
          id: attemptId,
          userId,
          mode: 'exam_set',
          examSetId: row.examSet.id,
          examTemplateId: null,
          scoringMode: row.examSet.scoringMode as ScoringMode,
          examMetadataJson: JSON.stringify(metadata),
          status: 'in_progress',
          startedAt,
          deadlineAt,
          submittedAt: null,
          scorePercent: null,
        })
        .run();

      for (const item of uniqueOrdered) {
        await tx
          .insert(attemptItems)
          .values({
            id: `aiti-${crypto.randomUUID()}`,
            attemptId,
            questionId: item.questionId,
            questionVersion: item.version,
            selectedLabelsJson: '[]',
            isFlagged: false,
            isCorrect: null,
            earnedScore: null,
            answeredAt: null,
          })
          .run();
      }
    });

    return this.getExamAttemptDetail(userId, attemptId);
  }

  async startRandomExamAttempt(userId: string, input: unknown): Promise<ExamAttemptDetailDto> {
    const parsed = startRandomExamSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid random exam configuration',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;

    let moduleId = data.moduleId ?? '';
    let chapterId: string | null = data.chapterId ?? null;
    let questionCount = data.questionCount ?? 20;
    let durationMinutes = data.durationMinutes ?? 30;
    let scoringMode: ScoringMode = data.scoringMode ?? 'strict';
    let questionType: ExamQuestionTypeFilter = data.questionType ?? 'all';
    let distribution: DifficultyDistribution = data.difficultyDistribution ?? {
      easy: 34,
      medium: 33,
      hard: 33,
    };
    let titleFr = '';
    let titleAr = '';
    let examTemplateId: string | null = null;

    if (data.templateId) {
      const tpl = await this.db
        .select()
        .from(examTemplates)
        .where(eq(examTemplates.id, data.templateId))
        .get();
      if (!tpl || !tpl.isPublished) {
        throw new ExamError('Published exam template not found', 404, 'EXAM_TEMPLATE_NOT_FOUND');
      }

      let cfg: StoredTemplateConfig = {};
      try {
        cfg = JSON.parse(tpl.configJson || '{}') as StoredTemplateConfig;
      } catch {
        cfg = {};
      }

      examTemplateId = tpl.id;
      moduleId = tpl.moduleId;
      chapterId = tpl.chapterId ?? null;
      questionCount = tpl.questionCount;
      durationMinutes = tpl.durationMinutes;
      scoringMode = tpl.scoringMode as ScoringMode;
      questionType = cfg.questionType ?? 'all';
      distribution = cfg.difficultyDistribution ?? { easy: 34, medium: 33, hard: 33 };
      titleFr = tpl.titleFr;
      titleAr = tpl.titleAr;
    }

    if (!moduleId) {
      throw new ExamError('moduleId or templateId is required', 400, 'VALIDATION_ERROR');
    }

    const { moduleRow, chapterRow } = await this.validateModuleAndChapter(moduleId, chapterId);
    if (!titleFr) {
      titleFr = chapterRow
        ? `Examen aléatoire — ${moduleRow.code} (${chapterRow.titleFr})`
        : `Examen aléatoire — ${moduleRow.code}`;
      titleAr = chapterRow
        ? `امتحان عشوائي — ${moduleRow.code} (${chapterRow.titleAr})`
        : `امتحان عشوائي — ${moduleRow.code}`;
    }

    const pool = await this.getMatchingPublishedPool({
      moduleId,
      chapterId,
      questionType,
      includeSansCorrige: data.includeSansCorrige,
    });
    const selectedIds = selectRandomQuestionsWithDistribution(pool, questionCount, distribution);

    const versionRows = await this.db
      .select({ id: questions.id, version: questions.version })
      .from(questions)
      .where(inArray(questions.id, selectedIds))
      .all();
    const versionMap = new Map(versionRows.map((q) => [q.id, q.version]));

    const nowDate = this.now();
    const startedAt = nowDate.toISOString();
    const deadlineAt = new Date(nowDate.getTime() + durationMinutes * 60_000).toISOString();

    const metadata: StoredExamMetadata = {
      titleFr,
      titleAr,
      moduleId: moduleRow.id,
      moduleCode: moduleRow.code,
      studyYear: moduleRow.studyYear,
      academicYear: null,
      durationMinutes,
      scoringMode,
    };

    const attemptId = `att-${crypto.randomUUID()}`;
    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .insert(attempts)
        .values({
          id: attemptId,
          userId,
          mode: 'exam_template',
          examSetId: null,
          examTemplateId,
          scoringMode,
          examMetadataJson: JSON.stringify(metadata),
          status: 'in_progress',
          startedAt,
          deadlineAt,
          submittedAt: null,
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

    return this.getExamAttemptDetail(userId, attemptId);
  }

  // ============================================================================
  // SERVER-AUTHORITATIVE FINALIZATION / EXPIRATION (ATOMIC & IDEMPOTENT)
  // ============================================================================

  private parseExamMetadata(attemptRow: typeof attempts.$inferSelect): StoredExamMetadata {
    if (attemptRow.examMetadataJson) {
      try {
        return JSON.parse(attemptRow.examMetadataJson) as StoredExamMetadata;
      } catch {
        // fallback below
      }
    }

    return {
      titleFr: 'Examen simulé',
      titleAr: 'امتحان تجريبي',
      moduleId: null,
      moduleCode: null,
      studyYear: null,
      academicYear: null,
      durationMinutes: 60,
      scoringMode: (attemptRow.scoringMode as ScoringMode) ?? 'strict',
    };
  }

  private async finalizeExamTx(
    tx: AppDatabase,
    attemptRow: typeof attempts.$inferSelect,
    reason: 'submitted' | 'expired',
    nowIso: string
  ): Promise<typeof attempts.$inferSelect> {
    // Re-read inside immediate transaction to guarantee idempotency across concurrent calls
    const freshAttempt = await tx
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptRow.id))
      .get();

    if (!freshAttempt) {
      throw new ExamError('Exam attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }

    if (freshAttempt.status !== 'in_progress') {
      return freshAttempt;
    }

    const meta = this.parseExamMetadata(freshAttempt);
    const effectiveScoringMode: ScoringMode =
      (freshAttempt.scoringMode as ScoringMode) ?? meta.scoringMode ?? 'strict';

    const items = await tx
      .select()
      .from(attemptItems)
      .where(eq(attemptItems.attemptId, freshAttempt.id))
      .orderBy(asc(sql`rowid`))
      .all();

    const qIds = items.map((i) => i.questionId);
    const qRows =
      qIds.length > 0
        ? await tx
            .select({
              id: questions.id,
              questionType: questions.questionType,
              chapterId: questions.chapterId,
            })
            .from(questions)
            .where(inArray(questions.id, qIds))
            .all()
        : [];
    const qTypeMap = new Map(qRows.map((q) => [q.id, q.questionType as QuestionType]));
    const qChapterMap = new Map(qRows.map((q) => [q.id, q.chapterId ?? null]));

    const optRows =
      qIds.length > 0
        ? await tx
            .select({
              questionId: questionOptions.questionId,
              label: questionOptions.label,
              isCorrect: questionOptions.isCorrect,
            })
            .from(questionOptions)
            .where(inArray(questionOptions.questionId, qIds))
            .all()
        : [];

    const totalOptsMap = new Map<string, number>();
    const correctLabelsMap = new Map<string, OptionLabel[]>();
    for (const opt of optRows) {
      totalOptsMap.set(opt.questionId, (totalOptsMap.get(opt.questionId) ?? 0) + 1);
      if (opt.isCorrect) {
        const list = correctLabelsMap.get(opt.questionId) ?? [];
        list.push(opt.label as OptionLabel);
        correctLabelsMap.set(opt.questionId, normalizeOptionLabels(list));
      }
    }

    const submissionTimestamp =
      reason === 'expired' && freshAttempt.deadlineAt ? freshAttempt.deadlineAt : nowIso;

    let totalEarned = 0;

    for (const item of items) {
      let selectedLabels: OptionLabel[] = [];
      try {
        const parsed = JSON.parse(item.selectedLabelsJson);
        if (Array.isArray(parsed)) {
          selectedLabels = normalizeOptionLabels(parsed.map(String));
        }
      } catch {
        selectedLabels = [];
      }

      const qType = qTypeMap.get(item.questionId) ?? 'QCM';
      const correctLabels = correctLabelsMap.get(item.questionId) ?? [];
      const totalOptionsCount = totalOptsMap.get(item.questionId) ?? 0;

      let isCorrect = false;
      let earnedScore = 0;
      let isAnswered = false;

      if (qType === 'QROC') {
        const hasSelfGrade =
          item.earnedScore === 0 || item.earnedScore === 0.5 || item.earnedScore === 1;
        isAnswered =
          Boolean(item.studentAnswerText && item.studentAnswerText.trim().length > 0) ||
          item.answeredAt !== null ||
          hasSelfGrade;
        if (hasSelfGrade && item.earnedScore !== null) {
          earnedScore = item.earnedScore;
          isCorrect = item.earnedScore >= 0.999999;
        }
      } else {
        isAnswered = selectedLabels.length > 0;
        if (selectedLabels.length > 0 && correctLabels.length > 0) {
          const scoreRes = scoreQuestion(
            effectiveScoringMode,
            qType,
            correctLabels,
            selectedLabels,
            totalOptionsCount
          );
          isCorrect = scoreRes.isCorrect;
          earnedScore = scoreRes.earnedScore;
        }
      }

      totalEarned += earnedScore;

      await tx
        .update(attemptItems)
        .set({
          isCorrect,
          earnedScore,
        })
        .where(eq(attemptItems.id, item.id))
        .run();

      // Track mistake_entries, topic_mastery, daily_activity, and question_stats for answered items
      if (isAnswered) {
        await recordQuestionOutcomeTx(tx, {
          userId: freshAttempt.userId,
          questionId: item.questionId,
          chapterId: qChapterMap.get(item.questionId) ?? null,
          isCorrect,
          earnedScore,
          nowIso: submissionTimestamp,
          updateDailyActivity: true,
        });

        const existingStats = await tx
          .select()
          .from(questionStats)
          .where(eq(questionStats.questionId, item.questionId))
          .get();
        if (existingStats) {
          await tx
            .update(questionStats)
            .set({
              attemptsCount: existingStats.attemptsCount + 1,
              correctCount: existingStats.correctCount + (isCorrect ? 1 : 0),
              updatedAt: submissionTimestamp,
            })
            .where(eq(questionStats.questionId, item.questionId))
            .run();
        } else {
          await tx
            .insert(questionStats)
            .values({
              questionId: item.questionId,
              attemptsCount: 1,
              correctCount: isCorrect ? 1 : 0,
              avgResponseMs: 0,
              updatedAt: submissionTimestamp,
            })
            .run();
        }
      }
    }

    const totalQuestions = items.length;
    const scorePercent =
      totalQuestions > 0 ? Math.round((totalEarned / totalQuestions) * 1_000_000) / 10_000 : 0;

    // Guard update with WHERE status = 'in_progress' for atomic idempotency
    await tx
      .update(attempts)
      .set({
        status: reason,
        submittedAt: submissionTimestamp,
        scorePercent,
      })
      .where(and(eq(attempts.id, freshAttempt.id), eq(attempts.status, 'in_progress')))
      .run();

    return (await tx.select().from(attempts).where(eq(attempts.id, freshAttempt.id)).get())!;
  }

  private async expireOverdueAttemptsForUser(userId: string): Promise<void> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const activeRows = await this.db
      .select()
      .from(attempts)
      .where(
        and(
          eq(attempts.userId, userId),
          sql`${attempts.mode} IN ('exam_set', 'exam_template')`,
          eq(attempts.status, 'in_progress')
        )
      )
      .all();

    const overdue = activeRows.filter(
      (a) => a.deadlineAt !== null && nowMs >= Date.parse(a.deadlineAt)
    );

    if (overdue.length === 0) return;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      for (const att of overdue) {
        await this.finalizeExamTx(tx, att, 'expired', nowIso);
      }
    });
  }

  // ============================================================================
  // AUTOSAVE & FLAG TOGGLE (SERVER DEADLINE ENFORCED)
  // ============================================================================

  async autosaveExamItem(
    userId: string,
    attemptId: string,
    questionId: string,
    input: unknown
  ): Promise<ExamAutosaveResultDto> {
    const parsed = autosaveExamItemSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'Invalid autosave payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const outcome = await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const attemptRow = await tx
        .select()
        .from(attempts)
        .where(eq(attempts.id, attemptId))
        .get();

      if (
        !attemptRow ||
        attemptRow.userId !== userId ||
        (attemptRow.mode !== 'exam_set' && attemptRow.mode !== 'exam_template')
      ) {
        return { kind: 'not_found' as const };
      }

      if (attemptRow.status === 'submitted') {
        return { kind: 'already_submitted' as const };
      }

      if (attemptRow.status === 'expired') {
        return { kind: 'expired' as const };
      }

      if (attemptRow.deadlineAt && nowMs >= Date.parse(attemptRow.deadlineAt)) {
        // Commit automatic expiration before rejecting late answer
        await this.finalizeExamTx(tx, attemptRow, 'expired', nowIso);
        return { kind: 'expired' as const };
      }

      const itemRow = await tx
        .select()
        .from(attemptItems)
        .where(
          and(eq(attemptItems.attemptId, attemptId), eq(attemptItems.questionId, questionId))
        )
        .get();

      if (!itemRow) {
        return { kind: 'item_not_found' as const };
      }

      const questionRow = await tx
        .select({ id: questions.id, questionType: questions.questionType })
        .from(questions)
        .where(eq(questions.id, questionId))
        .get();

      if (!questionRow) {
        return { kind: 'item_not_found' as const };
      }

      let nextSelectedLabels: OptionLabel[] = [];
      let nextStudentAnswerText = itemRow.studentAnswerText ?? null;
      let nextEarnedScore = itemRow.earnedScore ?? null;
      let nextIsCorrect = itemRow.isCorrect ?? null;
      let nextAnsweredAt = itemRow.answeredAt ?? null;

      if (questionRow.questionType === 'QROC') {
        if (parsed.data.selectedLabels !== undefined && parsed.data.selectedLabels.length > 0) {
          throw new ExamError(
            'QROC questions do not accept option selections',
            400,
            'QROC_NO_OPTIONS'
          );
        }
        if (parsed.data.studentAnswerText !== undefined) {
          nextStudentAnswerText = parsed.data.studentAnswerText;
        }
        if (parsed.data.selfGradeScore !== undefined) {
          if (parsed.data.selfGradeScore === null) {
            nextEarnedScore = null;
            nextIsCorrect = null;
          } else {
            try {
              const valid = validateQrocSelfGradeScore(parsed.data.selfGradeScore);
              const scored = scoreQrocSelfGrade(valid);
              nextEarnedScore = scored.earnedScore;
              nextIsCorrect = scored.isCorrect;
            } catch (err) {
              if (err instanceof ScoringError) {
                throw new ExamError(err.message, err.statusCode, err.code);
              }
              throw err;
            }
          }
        }
        if (
          parsed.data.studentAnswerText !== undefined ||
          parsed.data.selfGradeScore !== undefined
        ) {
          const hasText = Boolean(nextStudentAnswerText && nextStudentAnswerText.trim().length > 0);
          const hasSelfGrade =
            nextEarnedScore === 0 || nextEarnedScore === 0.5 || nextEarnedScore === 1;
          nextAnsweredAt = hasText || hasSelfGrade ? nowIso : null;
        }
      } else {
        const optRows = await tx
          .select({ label: questionOptions.label })
          .from(questionOptions)
          .where(eq(questionOptions.questionId, questionId))
          .all();
        const availableSet = new Set(optRows.map((o) => o.label as OptionLabel));

        try {
          if (parsed.data.selectedLabels !== undefined) {
            nextSelectedLabels = normalizeOptionLabels(parsed.data.selectedLabels);
            if (questionRow.questionType === 'QCS' && nextSelectedLabels.length > 1) {
              throw new ExamError(
                'QCS questions accept at most one selected option',
                400,
                'INVALID_QCS_SELECTION'
              );
            }
            for (const label of nextSelectedLabels) {
              if (!availableSet.has(label)) {
                throw new ExamError(
                  `Option ${label} is not available for this question`,
                  400,
                  'UNKNOWN_OPTION_LABEL'
                );
              }
            }
          } else {
            const prev = JSON.parse(itemRow.selectedLabelsJson);
            nextSelectedLabels = Array.isArray(prev)
              ? normalizeOptionLabels(prev.map(String))
              : [];
          }
        } catch (err) {
          if (err instanceof ScoringError) {
            throw new ExamError(err.message, err.statusCode, err.code);
          }
          throw err;
        }

        if (parsed.data.selectedLabels !== undefined) {
          nextAnsweredAt = nextSelectedLabels.length > 0 ? nowIso : null;
        }
      }

      const nextIsFlagged =
        parsed.data.isFlagged !== undefined ? parsed.data.isFlagged : Boolean(itemRow.isFlagged);

      await tx
        .update(attemptItems)
        .set({
          selectedLabelsJson: JSON.stringify(nextSelectedLabels),
          studentAnswerText: nextStudentAnswerText,
          earnedScore: nextEarnedScore,
          isCorrect: nextIsCorrect,
          isFlagged: nextIsFlagged,
          answeredAt: nextAnsweredAt,
        })
        .where(eq(attemptItems.id, itemRow.id))
        .run();

      const allItems = await tx
        .select({
          selectedLabelsJson: attemptItems.selectedLabelsJson,
          studentAnswerText: attemptItems.studentAnswerText,
          answeredAt: attemptItems.answeredAt,
          isFlagged: attemptItems.isFlagged,
        })
        .from(attemptItems)
        .where(eq(attemptItems.attemptId, attemptId))
        .all();

      let answeredCount = 0;
      let flaggedCount = 0;
      for (const it of allItems) {
        if (it.isFlagged) flaggedCount += 1;
        if (hasAnsweredExamItem(it)) answeredCount += 1;
      }

      const deadlineMs = attemptRow.deadlineAt ? Date.parse(attemptRow.deadlineAt) : nowMs;
      const remainingSeconds = Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));

      return {
        kind: 'saved' as const,
        payload: {
          attemptId,
          questionId,
          selectedLabels: nextSelectedLabels,
          ...(questionRow.questionType === 'QROC'
            ? {
                studentAnswerText: nextStudentAnswerText,
                selfGradeScore: nextEarnedScore,
              }
            : {}),
          isFlagged: nextIsFlagged,
          savedAt: nowIso,
          serverNow: nowIso,
          remainingSeconds,
          answeredCount,
          flaggedCount,
        },
      };
    });

    if (outcome.kind === 'not_found') {
      throw new ExamError('Exam attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }
    if (outcome.kind === 'item_not_found') {
      throw new ExamError('Question is not part of this exam attempt', 404, 'ATTEMPT_ITEM_NOT_FOUND');
    }
    if (outcome.kind === 'already_submitted') {
      throw new ExamError(
        'This exam attempt has already been submitted',
        409,
        'EXAM_ALREADY_SUBMITTED'
      );
    }
    if (outcome.kind === 'expired') {
      throw new ExamError(
        'Exam deadline has expired; late answers cannot be accepted',
        409,
        'EXAM_DEADLINE_EXPIRED'
      );
    }

    return outcome.payload;
  }

  async revealExamQrocAnswer(
    userId: string,
    attemptId: string,
    input: unknown
  ): Promise<PracticeQrocRevealDto> {
    const parsed = examQrocRevealSchema.safeParse(input);
    if (!parsed.success) {
      throw new ExamError(
        parsed.error.issues[0]?.message ?? 'questionId is required',
        400,
        'VALIDATION_ERROR'
      );
    }

    const attemptRow = await this.db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .get();

    if (
      !attemptRow ||
      attemptRow.userId !== userId ||
      (attemptRow.mode !== 'exam_set' && attemptRow.mode !== 'exam_template')
    ) {
      throw new ExamError('Exam attempt not found', 404, 'ATTEMPT_NOT_FOUND');
    }

    const itemRow = await this.db
      .select({ id: attemptItems.id })
      .from(attemptItems)
      .where(
        and(
          eq(attemptItems.attemptId, attemptId),
          eq(attemptItems.questionId, parsed.data.questionId)
        )
      )
      .get();

    if (!itemRow) {
      throw new ExamError(
        'Question is not part of this exam attempt',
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
      .where(eq(questions.id, parsed.data.questionId))
      .get();

    if (!questionRow) {
      throw new ExamError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }
    if (questionRow.questionType !== 'QROC') {
      throw new ExamError(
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

  // ============================================================================
  // SUBMISSION (MANUAL & AUTOMATIC EXPIRATION — IDEMPOTENT)
  // ============================================================================

  async submitExamAttempt(userId: string, attemptId: string): Promise<ExamAttemptDetailDto> {
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const attemptRow = await tx
        .select()
        .from(attempts)
        .where(eq(attempts.id, attemptId))
        .get();

      if (
        !attemptRow ||
        attemptRow.userId !== userId ||
        (attemptRow.mode !== 'exam_set' && attemptRow.mode !== 'exam_template')
      ) {
        throw new ExamError('Exam attempt not found', 404, 'ATTEMPT_NOT_FOUND');
      }

      if (attemptRow.status !== 'in_progress') {
        // Idempotent: already submitted or expired
        return;
      }

      const isExpired =
        attemptRow.deadlineAt !== null && nowMs >= Date.parse(attemptRow.deadlineAt);
      await this.finalizeExamTx(tx, attemptRow, isExpired ? 'expired' : 'submitted', nowIso);
    });

    return this.getExamAttemptDetail(userId, attemptId);
  }

  // ============================================================================
  // ATTEMPT QUERIES, SESSION RECOVERY & RESULTS
  // ============================================================================

  private buildExamAttemptSummary(
    attemptRow: typeof attempts.$inferSelect,
    rawItems: Array<typeof attemptItems.$inferSelect>
  ): ExamAttemptSummaryDto {
    const meta = this.parseExamMetadata(attemptRow);
    const nowDate = this.now();
    const nowMs = nowDate.getTime();
    const nowIso = nowDate.toISOString();

    const startedMs = Date.parse(attemptRow.startedAt);
    const deadlineIso =
      attemptRow.deadlineAt ??
      new Date(startedMs + meta.durationMinutes * 60_000).toISOString();
    const deadlineMs = Date.parse(deadlineIso);
    const maxDurationSeconds = Math.max(0, Math.round((deadlineMs - startedMs) / 1000));

    const isFinished = attemptRow.status === 'submitted' || attemptRow.status === 'expired';

    const remainingSeconds = isFinished
      ? 0
      : Math.max(0, Math.floor((deadlineMs - nowMs) / 1000));

    const submittedMs = attemptRow.submittedAt ? Date.parse(attemptRow.submittedAt) : nowMs;
    const rawElapsed = Math.max(0, Math.floor((submittedMs - startedMs) / 1000));
    const timeSpentSeconds = isFinished
      ? Math.min(maxDurationSeconds, rawElapsed)
      : Math.min(maxDurationSeconds, Math.max(0, Math.floor((nowMs - startedMs) / 1000)));

    let answeredCount = 0;
    let flaggedCount = 0;
    let correctCount = 0;
    let incorrectCount = 0;
    let unansweredCount = 0;
    let earnedSum = 0;

    for (const item of rawItems) {
      if (item.isFlagged) flaggedCount += 1;
      if (hasAnsweredExamItem(item)) {
        answeredCount += 1;
        if (isFinished) {
          if (item.isCorrect) {
            correctCount += 1;
          } else {
            incorrectCount += 1;
          }
          earnedSum += item.earnedScore ?? 0;
        }
      } else if (isFinished) {
        unansweredCount += 1;
      }
    }

    const earnedPoints = isFinished ? Math.round(earnedSum * 1_000_000) / 1_000_000 : null;

    return {
      id: attemptRow.id,
      mode: attemptRow.mode as 'exam_set' | 'exam_template',
      examSetId: attemptRow.examSetId ?? null,
      examTemplateId: attemptRow.examTemplateId ?? null,
      titleFr: meta.titleFr,
      titleAr: meta.titleAr,
      moduleId: meta.moduleId ?? null,
      moduleCode: meta.moduleCode ?? null,
      studyYear: meta.studyYear ?? null,
      academicYear: meta.academicYear ?? null,
      scoringMode: (attemptRow.scoringMode as ScoringMode) ?? meta.scoringMode ?? 'strict',
      durationMinutes: meta.durationMinutes,
      status: attemptRow.status as 'in_progress' | 'submitted' | 'expired',
      startedAt: attemptRow.startedAt,
      deadlineAt: deadlineIso,
      serverNow: nowIso,
      remainingSeconds,
      submittedAt: attemptRow.submittedAt ?? null,
      timeSpentSeconds,
      totalQuestions: rawItems.length,
      answeredCount,
      flaggedCount,
      correctCount: isFinished ? correctCount : null,
      incorrectCount: isFinished ? incorrectCount : null,
      unansweredCount: isFinished ? unansweredCount : null,
      earnedPoints,
      scorePercent: isFinished ? (attemptRow.scorePercent ?? 0) : null,
    };
  }

  async getExamAttemptDetail(userId: string, attemptId: string): Promise<ExamAttemptDetailDto> {
    await this.expireOverdueAttemptsForUser(userId);

    const attemptRow = await this.db
      .select()
      .from(attempts)
      .where(eq(attempts.id, attemptId))
      .get();

    if (
      !attemptRow ||
      attemptRow.userId !== userId ||
      (attemptRow.mode !== 'exam_set' && attemptRow.mode !== 'exam_template')
    ) {
      throw new ExamError('Exam attempt not found', 404, 'ATTEMPT_NOT_FOUND');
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

    const isFinished = attemptRow.status === 'submitted' || attemptRow.status === 'expired';

    // Privacy guarantee: answer keys and explanations are NEVER fetched or returned while in_progress
    const explanationMap = new Map<string, string>();
    const modelAnswerMap = new Map<string, string>();
    const keywordsMap = new Map<string, string[]>();
    const correctLabelsMap = new Map<string, OptionLabel[]>();

    if (isFinished && qIds.length > 0) {
      const qExpRows = await this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          explanation: questions.explanation,
          modelAnswer: questions.modelAnswer,
          keywordsJson: questions.keywordsJson,
        })
        .from(questions)
        .where(inArray(questions.id, qIds))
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
        .where(and(inArray(questionOptions.questionId, qIds), eq(questionOptions.isCorrect, true)))
        .all();

      for (const opt of correctOptRows) {
        const list = correctLabelsMap.get(opt.questionId) ?? [];
        list.push(opt.label as OptionLabel);
        correctLabelsMap.set(opt.questionId, normalizeOptionLabels(list));
      }
    }

    const items: ExamAttemptItemDto[] = rawItems
      .filter((item) => questionMap.has(item.questionId))
      .map((item, idx) => {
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
        const base: ExamAttemptItemDto = {
          id: item.id,
          sortOrder: idx + 1,
          question: qDto,
          selectedLabels,
          studentAnswerText: item.studentAnswerText ?? null,
          ...(qDto.questionType === 'QROC' ? { selfGradeScore: item.earnedScore ?? null } : {}),
          isFlagged: Boolean(item.isFlagged),
          answeredAt: item.answeredAt ?? null,
          isCorrect: isFinished ? Boolean(item.isCorrect) : null,
          earnedScore: isFinished ? (item.earnedScore ?? 0) : null,
        };

        if (isFinished) {
          base.correctLabels = correctLabelsMap.get(item.questionId) ?? [];
          base.explanation = explanationMap.get(item.questionId) ?? '';
          if (qDto.questionType === 'QROC') {
            base.modelAnswer = modelAnswerMap.get(item.questionId) ?? '';
            base.keywords = keywordsMap.get(item.questionId) ?? [];
          }
        }

        return base;
      });

    // Compute chapter-level breakdown ONLY after submission/expiration
    const chapterBreakdown: ChapterPerformanceDto[] = [];
    if (isFinished) {
      const chapterGroups = new Map<string, ChapterPerformanceDto>();
      for (const item of items) {
        const key = item.question.chapterId ?? '__general__';
        let entry = chapterGroups.get(key);
        if (!entry) {
          entry = {
            chapterId: item.question.chapterId,
            chapterTitleFr: item.question.chapterTitleFr,
            chapterTitleAr: item.question.chapterTitleAr,
            totalQuestions: 0,
            answeredCount: 0,
            correctCount: 0,
            incorrectCount: 0,
            unansweredCount: 0,
            earnedPoints: 0,
            accuracyPercent: 0,
          };
          chapterGroups.set(key, entry);
        }

        entry.totalQuestions += 1;
        const itemAnswered =
          item.selectedLabels.length > 0 ||
          Boolean(item.studentAnswerText && item.studentAnswerText.trim().length > 0) ||
          item.answeredAt !== null;
        if (itemAnswered) {
          entry.answeredCount += 1;
          if (item.isCorrect) {
            entry.correctCount += 1;
          } else {
            entry.incorrectCount += 1;
          }
          entry.earnedPoints += item.earnedScore ?? 0;
        } else {
          entry.unansweredCount += 1;
        }
      }

      for (const entry of chapterGroups.values()) {
        entry.earnedPoints = Math.round(entry.earnedPoints * 1_000_000) / 1_000_000;
        entry.accuracyPercent =
          entry.totalQuestions > 0
            ? Math.round((entry.earnedPoints / entry.totalQuestions) * 1_000_000) / 10_000
            : 0;
        chapterBreakdown.push(entry);
      }
    }

    return {
      attempt: this.buildExamAttemptSummary(attemptRow, rawItems),
      items,
      chapterBreakdown,
    };
  }

  async getActiveExamAttempt(userId: string): Promise<ExamAttemptDetailDto | null> {
    await this.expireOverdueAttemptsForUser(userId);

    const activeRow = await this.db
      .select()
      .from(attempts)
      .where(
        and(
          eq(attempts.userId, userId),
          sql`${attempts.mode} IN ('exam_set', 'exam_template')`,
          eq(attempts.status, 'in_progress')
        )
      )
      .orderBy(desc(attempts.startedAt))
      .get();

    if (!activeRow) return null;
    return this.getExamAttemptDetail(userId, activeRow.id);
  }

  async listExamHistory(userId: string, limit = 30): Promise<ExamAttemptSummaryDto[]> {
    await this.expireOverdueAttemptsForUser(userId);

    const rows = await this.db
      .select()
      .from(attempts)
      .where(
        and(
          eq(attempts.userId, userId),
          sql`${attempts.mode} IN ('exam_set', 'exam_template')`
        )
      )
      .orderBy(desc(attempts.startedAt))
      .limit(limit)
      .all();

    if (rows.length === 0) return [];

    const attIds = rows.map((r) => r.id);
    const allItems = await this.db
      .select()
      .from(attemptItems)
      .where(inArray(attemptItems.attemptId, attIds))
      .all();

    const itemsByAttempt = new Map<string, Array<typeof attemptItems.$inferSelect>>();
    for (const item of allItems) {
      const list = itemsByAttempt.get(item.attemptId) ?? [];
      list.push(item);
      itemsByAttempt.set(item.attemptId, list);
    }

    return rows.map((row) =>
      this.buildExamAttemptSummary(row, itemsByAttempt.get(row.id) ?? [])
    );
  }
}
