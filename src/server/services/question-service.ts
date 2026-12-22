import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import {
  auditLog,
  chapters,
  documents,
  modules,
  questionOptions,
  questions,
  settings,
  users,
} from '../db/schema';
import {
  normalizeQrocKeywords,
  ScoringError,
  VALID_OPTION_LABELS,
  validateQuestionOptions,
  type OptionLabel,
  type QuestionType,
  type ScoringMode,
} from './scoring-service';
import {
  hasMissingDiagramMarker,
  MAX_QUESTION_IMAGE_DATA_URL_LENGTH,
  prependMissingDiagramMarker,
  prependNeedsVerificationMarker,
  questionRequiresDiagram,
  stripMissingDiagramMarker,
  stripNeedsVerificationMarker,
  stripTrailingOptionAnswerCue,
  validateSafeQuestionImageUrl,
} from '../../lib/questionDiagramHelpers';
import {
  detectMissingVisualOrContext,
  isMismatchedTdGlucidesQroc,
} from '../../lib/questionSourceExtractor';
import { resolveSourcePagesForQuestions } from './source-page-service';
import {
  extractQuestionBlockKey,
  isUnscopedOrMismatchedGridExplanation,
} from '../../lib/officialKeyRecoveryHelpers';

import {
  parseQaAuditJson,
  type QaAuditRecord,
  type QaAuditStatus,
  type SourcePageCropRect,
} from '../../lib/questionCropAndAuditHelpers';

export { stripNeedsVerificationMarker };

export const SANS_CORRIGE_POOL_USER_ID = 'pool_sans_corrige';
export const PHASE9_7_INITIAL_PROMOTION_SETTING_KEY =
  'phase9_7_sans_corrige_initial_promotion_done';

export type QuestionStatus = 'draft' | 'in_review' | 'published' | 'flagged' | 'retired';
export type AnswerKeyStatusFilter =
  | 'all'
  | 'verified'
  | 'needs_verification'
  | 'missing_diagram'
  | 'sans_corrige'
  | 'official_only';
export type QuestionTypeStaffFilter = QuestionType | 'QCM_QCS' | 'all';
export type QuestionReviewDecision =
  | 'approve'
  | 'reject'
  | 'flag'
  | 'send_to_review'
  | 'unpublish';

const normalizedQuestionTypeSchema = z.preprocess(
  (value) => (typeof value === 'string' ? value.trim().toUpperCase() : value),
  z.enum(['QCS', 'QCM', 'QROC'])
);

export const bulkPublishVerifiedSchema = z.object({
  moduleId: z.string().trim().min(1).optional().nullable(),
  studyYear: z.coerce.number().int().min(1).max(6).optional().nullable(),
  questionType: z.preprocess(
    (value) => (typeof value === 'string' && value.trim().toUpperCase() !== 'ALL' ? value.trim().toUpperCase() : value),
    z.enum(['QCS', 'QCM', 'QROC', 'QCM_QCS', 'all']).optional()
  ),
});

export const questionOptionInputSchema = z.object({
  label: z.enum(['A', 'B', 'C', 'D', 'E']),
  optionText: z.string().trim().min(1, 'Option text is required').max(1000),
  isCorrect: z.boolean(),
});

export const questionCreateSchema = z.object({
  moduleId: z.string().trim().min(1, 'Module is required'),
  chapterId: z.string().trim().optional().nullable(),
  questionType: normalizedQuestionTypeSchema,
  scoringMode: z.enum(['strict', 'partial']).default('strict'),
  language: z.enum(['fr', 'ar']).default('fr'),
  stem: z.string().trim().min(5, 'Question stem must be at least 5 characters').max(4000),
  explanation: z.string().trim().max(4000).default(''),
  modelAnswer: z.string().trim().max(4000).default(''),
  keywords: z.array(z.string().trim().min(1).max(160)).max(24).default([]),
  difficulty: z.coerce.number().int().min(1).max(5).default(3),
  sourceDocumentId: z.string().trim().optional().nullable(),
  sourcePage: z.coerce.number().int().min(1).max(10000).optional().nullable(),
  sourceQuestionRef: z.string().trim().max(160).optional().nullable(),
  imageUrl: z.string().max(MAX_QUESTION_IMAGE_DATA_URL_LENGTH).nullable().optional(),
  initialStatus: z.enum(['draft', 'in_review']).default('draft'),
  options: z.array(questionOptionInputSchema).max(5).default([]),
});

export const questionUpdateSchema = z.object({
  moduleId: z.string().trim().min(1).optional(),
  chapterId: z.string().trim().optional().nullable(),
  questionType: normalizedQuestionTypeSchema.optional(),
  scoringMode: z.enum(['strict', 'partial']).optional(),
  language: z.enum(['fr', 'ar']).optional(),
  stem: z.string().trim().min(5).max(4000).optional(),
  explanation: z.string().trim().max(4000).optional(),
  modelAnswer: z.string().trim().max(4000).optional(),
  keywords: z.array(z.string().trim().min(1).max(160)).max(24).optional(),
  difficulty: z.coerce.number().int().min(1).max(5).optional(),
  sourceDocumentId: z.string().trim().optional().nullable(),
  sourcePage: z.coerce.number().int().min(1).max(10000).optional().nullable(),
  sourceQuestionRef: z.string().trim().max(160).optional().nullable(),
  imageUrl: z.string().max(MAX_QUESTION_IMAGE_DATA_URL_LENGTH).nullable().optional(),
  options: z.array(questionOptionInputSchema).max(5).optional(),
});

export const questionReviewSchema = z.object({
  decision: z.enum(['approve', 'reject', 'flag', 'send_to_review', 'unpublish']),
  note: z.string().trim().max(500).optional(),
});

export interface StaffQuestionOptionDto {
  id: string;
  label: OptionLabel;
  optionText: string;
  isCorrect: boolean;
  sortOrder: number;
}

export interface StaffQuestionDto {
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
  explanation: string;
  modelAnswer: string;
  keywords: string[];
  difficulty: number;
  sourceDocumentId: string | null;
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  imageUrl: string | null;
  attachedImageUrl: string | null;
  secondaryImageUrl: string | null;
  sourcePageImageId: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  sourceSecondaryPageImageId: string | null;
  sourcePageCrop: SourcePageCropRect | null;
  qaAudit: QaAuditRecord | null;
  hasOfficialCorrige: boolean;
  aiSolution: string | null;
  aiSolutionUpdatedAt: string | null;
  contentHash: string | null;
  status: QuestionStatus;
  version: number;
  verifiedBy: string | null;
  verifiedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  options: StaffQuestionOptionDto[];
}

export class QuestionError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'QUESTION_ERROR'
  ) {
    super(message);
  }
}

function normalizeForHash(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function parseStoredKeywords(keywordsJson: string | null | undefined): string[] {
  if (!keywordsJson) return [];
  try {
    const parsed = JSON.parse(keywordsJson);
    if (!Array.isArray(parsed)) return [];
    return normalizeQrocKeywords(parsed.map((item) => String(item ?? '')));
  } catch {
    return [];
  }
}

export function computeQuestionContentHash(input: {
  moduleId: string;
  questionType: QuestionType;
  language: 'fr' | 'ar';
  stem: string;
  modelAnswer?: string;
  options: ReadonlyArray<{ label: OptionLabel; optionText: string }>;
}): string {
  if (input.questionType === 'QROC') {
    const canonical = JSON.stringify({
      moduleId: input.moduleId.trim(),
      questionType: 'QROC',
      language: input.language,
      stem: normalizeForHash(input.stem),
      modelAnswer: normalizeForHash(input.modelAnswer ?? ''),
      options: [],
    });
    return crypto.createHash('sha256').update(canonical).digest('hex');
  }

  const orderMap = new Map<string, number>(
    VALID_OPTION_LABELS.map((label, idx) => [label, idx])
  );
  const sortedOptions = [...input.options]
    .sort((a, b) => (orderMap.get(a.label) ?? 0) - (orderMap.get(b.label) ?? 0))
    .map((opt) => `${opt.label}:${normalizeForHash(opt.optionText)}`);

  const canonical = JSON.stringify({
    moduleId: input.moduleId.trim(),
    questionType: input.questionType,
    language: input.language,
    stem: normalizeForHash(input.stem),
    options: sortedOptions,
  });

  return crypto.createHash('sha256').update(canonical).digest('hex');
}

function sanitizeFtsQuery(raw: string): string {
  const tokens = raw
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/[^\p{L}\p{N}-]/gu, ''))
    .filter((token) => token.length >= 1);

  if (tokens.length === 0) return '';
  return tokens.map((token) => `"${token}"*`).join(' AND ');
}

function chunkIds<T>(items: ReadonlyArray<T>, size = 200): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function isQuestionAnswerKeyVerified(
  questionType: QuestionType,
  explanation: string | null | undefined,
  options: ReadonlyArray<{ label: OptionLabel; optionText: string; isCorrect: boolean }>,
  modelAnswer?: string | null | undefined
): boolean {
  if ((explanation ?? '').includes('[answer_key_needs_verification]')) {
    return false;
  }
  if (questionType === 'QROC') {
    return Boolean(modelAnswer && modelAnswer.trim().length > 0);
  }
  if (!options.some((o) => Boolean(o.isCorrect))) {
    return false;
  }
  try {
    validateQuestionOptions(questionType, options);
    return true;
  } catch (err) {
    if (err instanceof ScoringError) {
      return false;
    }
    throw err;
  }
}

export function isQuestionMissingDiagram(
  explanation: string | null | undefined,
  stem: string,
  options: ReadonlyArray<{ optionText: string }>,
  imageUrl: string | null | undefined,
  sourcePageImageId?: string | null | undefined,
  questionType?: QuestionType | string
): boolean {
  const hasImage = Boolean(
    (imageUrl && imageUrl.trim().length > 0) ||
      (sourcePageImageId && sourcePageImageId.trim().length > 0)
  );
  if (hasImage) {
    return false;
  }
  if (hasMissingDiagramMarker(explanation)) {
    return true;
  }
  return detectMissingVisualOrContext(
    stem,
    options as Array<{ optionText?: string }>,
    { hasImage: false, questionType },
    questionType
  ).missing;
}

export class QuestionService {
  private readonly db: AppDatabase;

  constructor(private readonly conn: DatabaseConnection) {
    this.db = conn.db;
  }

  private sortOptions<T extends { label: string }>(options: T[]): T[] {
    const orderMap = new Map<string, number>(
      VALID_OPTION_LABELS.map((label, idx) => [label, idx])
    );
    return [...options].sort(
      (a, b) => (orderMap.get(a.label) ?? 99) - (orderMap.get(b.label) ?? 99)
    );
  }

  private async assertModuleAndChapter(
    moduleId: string,
    chapterId: string | null | undefined
  ): Promise<void> {
    const mod = await this.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.id, moduleId))
      .get();
    if (!mod) {
      throw new QuestionError('Selected module does not exist', 404, 'MODULE_NOT_FOUND');
    }

    if (chapterId) {
      const chap = await this.db
        .select({ id: chapters.id, moduleId: chapters.moduleId })
        .from(chapters)
        .where(eq(chapters.id, chapterId))
        .get();
      if (!chap) {
        throw new QuestionError('Selected chapter does not exist', 404, 'CHAPTER_NOT_FOUND');
      }
      if (chap.moduleId !== moduleId) {
        throw new QuestionError(
          'Selected chapter does not belong to the selected module',
          400,
          'CHAPTER_MODULE_MISMATCH'
        );
      }
    }
  }

  private async assertSourceDocument(sourceDocumentId: string | null | undefined): Promise<void> {
    if (!sourceDocumentId) return;
    const doc = await this.db
      .select({ id: documents.id })
      .from(documents)
      .where(eq(documents.id, sourceDocumentId))
      .get();
    if (!doc) {
      throw new QuestionError('Referenced source document does not exist', 404, 'DOCUMENT_NOT_FOUND');
    }
  }

  private async hydrateStaffQuestions(questionIds: string[]): Promise<StaffQuestionDto[]> {
    if (questionIds.length === 0) return [];

    const rows: Array<{
      question: typeof questions.$inferSelect;
      module: typeof modules.$inferSelect;
      chapter: typeof chapters.$inferSelect | null;
    }> = [];
    const optRows: Array<typeof questionOptions.$inferSelect> = [];

    for (const chunk of chunkIds(questionIds)) {
      const chunkRows = await this.db
        .select({
          question: questions,
          module: modules,
          chapter: chapters,
        })
        .from(questions)
        .innerJoin(modules, eq(questions.moduleId, modules.id))
        .leftJoin(chapters, eq(questions.chapterId, chapters.id))
        .where(inArray(questions.id, chunk))
        .all();
      rows.push(...chunkRows);

      const chunkOpts = await this.db
        .select()
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .orderBy(asc(questionOptions.sortOrder))
        .all();
      optRows.push(...chunkOpts);
    }

    const optsByQuestion = new Map<string, StaffQuestionOptionDto[]>();
    for (const opt of optRows) {
      const list = optsByQuestion.get(opt.questionId) ?? [];
      list.push({
        id: opt.id,
        label: opt.label as OptionLabel,
        optionText: opt.optionText,
        isCorrect: Boolean(opt.isCorrect),
        sortOrder: opt.sortOrder,
      });
      optsByQuestion.set(opt.questionId, list);
    }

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
          explanation: q.explanation,
          modelAnswer: q.modelAnswer ?? '',
          keywords: parseStoredKeywords(q.keywordsJson),
          difficulty: q.difficulty,
          sourceDocumentId: q.sourceDocumentId ?? null,
          sourcePage: q.sourcePage ?? null,
          sourceQuestionRef: q.sourceQuestionRef ?? null,
          imageUrl: q.imageUrl ?? null,
          attachedImageUrl: img?.attachedImageUrl ?? q.imageUrl ?? null,
          secondaryImageUrl: img?.secondaryImageUrl ?? null,
          sourcePageImageId: img?.sourcePageImageId ?? null,
          sourcePageNumber: img?.sourcePageNumber ?? null,
          sourceDriveFileId: img?.sourceDriveFileId ?? null,
          sourceSecondaryPageImageId: img?.sourceSecondaryPageImageId ?? null,
          sourcePageCrop: img?.sourcePageCrop ?? null,
          qaAudit: parseQaAuditJson(q.qaAuditJson),
          hasOfficialCorrige: Boolean(q.hasOfficialCorrige),
          aiSolution: q.aiSolution ?? null,
          aiSolutionUpdatedAt: q.aiSolutionUpdatedAt ?? null,
          contentHash: q.contentHash ?? null,
          status: q.status as QuestionStatus,
          version: q.version,
          verifiedBy: q.verifiedBy ?? null,
          verifiedAt: q.verifiedAt ?? null,
          createdBy: q.createdBy ?? null,
          createdAt: q.createdAt,
          updatedAt: q.updatedAt,
          options: this.sortOptions(optsByQuestion.get(q.id) ?? []),
        };
      });
  }

  async getStaffQuestionById(questionId: string): Promise<StaffQuestionDto> {
    const [found] = await this.hydrateStaffQuestions([questionId]);
    if (!found) {
      throw new QuestionError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }
    return found;
  }

  private async loadOptionsByQuestionId(
    questionIds: ReadonlyArray<string>,
    dbOrTx: AppDatabase = this.db
  ): Promise<
    Map<string, Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>>
  > {
    const map = new Map<
      string,
      Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>
    >();
    for (const chunk of chunkIds(questionIds)) {
      const opts = await dbOrTx
        .select({
          questionId: questionOptions.questionId,
          label: questionOptions.label,
          optionText: questionOptions.optionText,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const opt of opts) {
        const list = map.get(opt.questionId) ?? [];
        list.push({
          label: opt.label as OptionLabel,
          optionText: opt.optionText,
          isCorrect: Boolean(opt.isCorrect),
        });
        map.set(opt.questionId, list);
      }
    }
    return map;
  }

  async listQuestionsAndCountsForStaff(filters?: {
    status?: QuestionStatus | 'all';
    moduleId?: string;
    studyYear?: number;
    questionType?: QuestionTypeStaffFilter;
    answerKeyStatus?: AnswerKeyStatusFilter;
    qaAuditStatus?: QaAuditStatus | 'unaudited' | 'all';
    search?: string;
    limit?: number;
  }): Promise<{
    questions: StaffQuestionDto[];
    filteredCounts: {
      total: number;
      verified: number;
      verifiedMissingDiagram: number;
      needsVerification: number;
      missingDiagram: number;
      sansCorrige: number;
      officialOnly: number;
    };
  }> {
    let ftsMatchedIds: Set<string> | null = null;
    if (filters?.search?.trim()) {
      const ftsQuery = sanitizeFtsQuery(filters.search);
      if (!ftsQuery) {
        return {
          questions: [],
          filteredCounts: {
            total: 0,
            verified: 0,
            verifiedMissingDiagram: 0,
            needsVerification: 0,
            missingDiagram: 0,
            sansCorrige: 0,
            officialOnly: 0,
          },
        };
      }
      const matches = await this.conn.queryAll<{ id: string }>(
        `SELECT question_id as id FROM questions_fts WHERE questions_fts MATCH ? LIMIT 500`,
        [ftsQuery]
      );
      ftsMatchedIds = new Set(matches.map((m) => m.id));
      if (ftsMatchedIds.size === 0) {
        return {
          questions: [],
          filteredCounts: {
            total: 0,
            verified: 0,
            verifiedMissingDiagram: 0,
            needsVerification: 0,
            missingDiagram: 0,
            sansCorrige: 0,
            officialOnly: 0,
          },
        };
      }
    }

    const rawRows = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        moduleId: questions.moduleId,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        modelAnswer: questions.modelAnswer,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
        qaAuditJson: questions.qaAuditJson,
        hasOfficialCorrige: questions.hasOfficialCorrige,
        studyYear: modules.studyYear,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .orderBy(desc(questions.updatedAt))
      .all();

    const baseMatched = rawRows.filter((row) => {
      if (filters?.status && filters.status !== 'all' && row.status !== filters.status) {
        return false;
      }
      if (filters?.moduleId && row.moduleId !== filters.moduleId) {
        return false;
      }
      if (filters?.studyYear && row.studyYear !== filters.studyYear) {
        return false;
      }
      if (filters?.questionType && filters.questionType !== 'all') {
        if (filters.questionType === 'QCM_QCS') {
          if (row.questionType !== 'QCS' && row.questionType !== 'QCM') return false;
        } else if (row.questionType !== filters.questionType) {
          return false;
        }
      }
      if (ftsMatchedIds !== null && !ftsMatchedIds.has(row.id)) {
        return false;
      }
      return true;
    });

    const optsByQuestionId = await this.loadOptionsByQuestionId(baseMatched.map((r) => r.id));

    let verifiedCount = 0;
    let needsVerificationCount = 0;
    let missingDiagramCount = 0;
    let sansCorrigeCount = 0;
    let officialOnlyCount = 0;
    const answerKeyFilter = filters?.answerKeyStatus ?? 'all';
    const matchingRows: typeof baseMatched = [];

    for (const row of baseMatched) {
      const opts = optsByQuestionId.get(row.id) ?? [];
      const verifiedKey = isQuestionAnswerKeyVerified(
        row.questionType as QuestionType,
        row.explanation,
        opts,
        row.modelAnswer
      );
      const missingDiagram = isQuestionMissingDiagram(
        row.explanation,
        row.stem,
        opts,
        row.imageUrl,
        row.sourcePageImageId,
        row.questionType
      );
      const readyToPublish = verifiedKey && !missingDiagram;
      const isSansCorrige = !row.hasOfficialCorrige;

      if (readyToPublish) verifiedCount += 1;
      if (!verifiedKey) needsVerificationCount += 1;
      if (missingDiagram) missingDiagramCount += 1;
      if (isSansCorrige) sansCorrigeCount += 1;
      else officialOnlyCount += 1;

      if (answerKeyFilter === 'verified' && !readyToPublish) continue;
      if (answerKeyFilter === 'needs_verification' && verifiedKey) continue;
      if (answerKeyFilter === 'missing_diagram' && !missingDiagram) continue;
      if (answerKeyFilter === 'sans_corrige' && !isSansCorrige) continue;
      if (answerKeyFilter === 'official_only' && isSansCorrige) continue;

      const qaFilter = filters?.qaAuditStatus ?? 'all';
      if (qaFilter !== 'all') {
        const parsedAudit = parseQaAuditJson(row.qaAuditJson);
        if (qaFilter === 'unaudited' && parsedAudit !== null) continue;
        if (qaFilter !== 'unaudited' && parsedAudit?.status !== qaFilter) continue;
      }

      matchingRows.push(row);
    }

    const verifiedMissingDiagramCount = Math.max(
      0,
      baseMatched.length - verifiedCount - needsVerificationCount
    );
    const limit = Math.min(Math.max(filters?.limit ?? 150, 1), 500);
    const hydrated = await this.hydrateStaffQuestions(
      matchingRows.slice(0, limit).map((r) => r.id)
    );

    return {
      questions: hydrated,
      filteredCounts: {
        total: baseMatched.length,
        verified: verifiedCount,
        verifiedMissingDiagram: verifiedMissingDiagramCount,
        needsVerification: needsVerificationCount,
        missingDiagram: missingDiagramCount,
        sansCorrige: sansCorrigeCount,
        officialOnly: officialOnlyCount,
      },
    };
  }

  async listQuestionsForStaff(filters?: {
    status?: QuestionStatus | 'all';
    moduleId?: string;
    studyYear?: number;
    questionType?: QuestionTypeStaffFilter;
    answerKeyStatus?: AnswerKeyStatusFilter;
    search?: string;
    limit?: number;
  }): Promise<StaffQuestionDto[]> {
    const res = await this.listQuestionsAndCountsForStaff(filters);
    return res.questions;
  }

  async getReviewQueueStats(filters?: {
    questionType?: QuestionTypeStaffFilter;
  }): Promise<{
    reviewQueueCount: number;
    draftCount: number;
    inReviewCount: number;
    inReviewVerifiedCount: number;
    inReviewVerifiedMissingDiagramCount: number;
    inReviewUnscopedGridCount?: number;
    inReviewNeedsKeyCount: number;
    inReviewMissingDiagramCount: number;
    flaggedCount: number;
    publishedCount: number;
    publishedOfficialCount: number;
    publishedSansCorrigeCount: number;
  }> {
    const allRaw = await this.db
      .select({
        id: questions.id,
        status: questions.status,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        modelAnswer: questions.modelAnswer,
        imageUrl: questions.imageUrl,
        sourcePageImageId: questions.sourcePageImageId,
        sourceQuestionRef: questions.sourceQuestionRef,
        hasOfficialCorrige: questions.hasOfficialCorrige,
      })
      .from(questions)
      .all();

    const all = allRaw.filter((row) => {
      if (!filters?.questionType || filters.questionType === 'all') return true;
      if (filters.questionType === 'QCM_QCS') {
        return row.questionType === 'QCS' || row.questionType === 'QCM';
      }
      return row.questionType === filters.questionType;
    });

    let draftCount = 0;
    let inReviewCount = 0;
    let flaggedCount = 0;
    let publishedCount = 0;
    let publishedOfficialCount = 0;
    let publishedSansCorrigeCount = 0;
    const inReviewRows: typeof all = [];

    for (const row of all) {
      if (row.status === 'draft') draftCount += 1;
      else if (row.status === 'in_review') {
        inReviewCount += 1;
        inReviewRows.push(row);
      } else if (row.status === 'flagged') flaggedCount += 1;
      else if (row.status === 'published') {
        publishedCount += 1;
        if (row.hasOfficialCorrige) publishedOfficialCount += 1;
        else publishedSansCorrigeCount += 1;
      }
    }

    // Phase 9.18: Count distinct #blockPrefixes per source PDF to identify multi-block PDFs
    const blocksBySource = new Map<string, Set<string>>();
    for (const row of allRaw) {
      if (row.questionType !== 'QCM' && row.questionType !== 'QCS') continue;
      const ref = row.sourceQuestionRef ?? '';
      const src = ref.split('#')[0]?.trim() || 'Sans référence';
      const set = blocksBySource.get(src) ?? new Set<string>();
      set.add(extractQuestionBlockKey(ref));
      blocksBySource.set(src, set);
    }

    const optsByQuestionId = await this.loadOptionsByQuestionId(inReviewRows.map((r) => r.id));
    let inReviewVerifiedCount = 0;
    let inReviewVerifiedMissingDiagramCount = 0;
    let inReviewUnscopedGridCount = 0;
    let inReviewNeedsKeyCount = 0;
    let inReviewMissingDiagramCount = 0;

    for (const row of inReviewRows) {
      const opts = optsByQuestionId.get(row.id) ?? [];
      const verifiedKey = isQuestionAnswerKeyVerified(
        row.questionType as QuestionType,
        row.explanation,
        opts,
        row.modelAnswer
      );
      const missingDiagram = isQuestionMissingDiagram(
        row.explanation,
        row.stem,
        opts,
        row.imageUrl,
        row.sourcePageImageId,
        row.questionType
      );
      const src = (row.sourceQuestionRef ?? '').split('#')[0]?.trim() || 'Sans référence';
      const isMultiBlock = (blocksBySource.get(src)?.size ?? 0) >= 2;
      const unscopedCheck = isUnscopedOrMismatchedGridExplanation({
        explanation: row.explanation,
        sourceQuestionRef: row.sourceQuestionRef,
        isMultiBlockSource: isMultiBlock,
      });
      if (missingDiagram) {
        inReviewMissingDiagramCount += 1;
      }
      if (verifiedKey && !missingDiagram) {
        if (unscopedCheck.isFlagged) {
          inReviewUnscopedGridCount += 1;
        }
        inReviewVerifiedCount += 1;
      } else if (verifiedKey && missingDiagram) {
        inReviewVerifiedMissingDiagramCount += 1;
      } else {
        inReviewNeedsKeyCount += 1;
      }
    }

    return {
      reviewQueueCount: draftCount + inReviewCount + flaggedCount,
      draftCount,
      inReviewCount,
      inReviewVerifiedCount,
      inReviewVerifiedMissingDiagramCount,
      inReviewUnscopedGridCount,
      inReviewNeedsKeyCount,
      inReviewMissingDiagramCount,
      flaggedCount,
      publishedCount,
      publishedOfficialCount,
      publishedSansCorrigeCount,
    };
  }

  async createQuestion(actorId: string, input: unknown): Promise<StaffQuestionDto> {
    const parsed = questionCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new QuestionError(
        parsed.error.issues[0]?.message ?? 'Invalid question payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const imageCheck = validateSafeQuestionImageUrl(data.imageUrl);
    if (!imageCheck.valid) {
      throw new QuestionError(imageCheck.error, 400, 'INVALID_IMAGE_URL');
    }
    const cleanedInputOptions = data.options.map((opt) => ({
      ...opt,
      optionText: stripTrailingOptionAnswerCue(opt.optionText) || opt.optionText.trim(),
    }));

    try {
      validateQuestionOptions(data.questionType, cleanedInputOptions);
    } catch (err) {
      if (err instanceof ScoringError) {
        throw new QuestionError(err.message, err.statusCode, err.code);
      }
      throw err;
    }

    await this.assertModuleAndChapter(data.moduleId, data.chapterId ?? null);
    await this.assertSourceDocument(data.sourceDocumentId ?? null);

    const sortedOptions = data.questionType === 'QROC' ? [] : this.sortOptions(cleanedInputOptions);
    const normalizedModelAnswer = data.questionType === 'QROC' ? data.modelAnswer.trim() : '';
    const normalizedKeywords =
      data.questionType === 'QROC' ? normalizeQrocKeywords(data.keywords) : [];
    let normalizedExplanation =
      data.questionType === 'QROC' &&
      !normalizedModelAnswer &&
      !data.explanation.includes('[answer_key_needs_verification]')
        ? data.explanation
          ? `[answer_key_needs_verification] ${data.explanation}`
          : '[answer_key_needs_verification] Corrigé type QROC à vérifier.'
        : data.explanation;

    if (
      !imageCheck.value &&
      detectMissingVisualOrContext(
        data.stem,
        sortedOptions,
        { hasImage: false, questionType: data.questionType },
        data.questionType
      ).missing
    ) {
      normalizedExplanation = prependMissingDiagramMarker(normalizedExplanation);
    } else if (imageCheck.value) {
      normalizedExplanation = stripMissingDiagramMarker(normalizedExplanation);
    }

    const contentHash = computeQuestionContentHash({
      moduleId: data.moduleId,
      questionType: data.questionType,
      language: data.language,
      stem: data.stem,
      modelAnswer: normalizedModelAnswer,
      options: sortedOptions,
    });

    const questionId = `q-${crypto.randomUUID()}`;

    await this.conn.runWriteTransaction(async (tx) => {
      const duplicate = await tx
        .select({ id: questions.id })
        .from(questions)
        .where(eq(questions.contentHash, contentHash))
        .get();

      if (duplicate) {
        throw new QuestionError(
          'A duplicate question with identical content already exists',
          409,
          'DUPLICATE_QUESTION'
        );
      }

      // Never auto-publish on creation: always start as 'draft' or 'in_review'.
      // QCS and QROC default to strict scoring.
      const effectiveScoringMode: ScoringMode =
        data.questionType === 'QCS' || data.questionType === 'QROC' ? 'strict' : data.scoringMode;
      const hasOfficialCorrige =
        data.questionType !== 'QROC' ||
        (normalizedModelAnswer.length > 0 &&
          !normalizedExplanation.includes('[answer_key_needs_verification]'));
      await tx
        .insert(questions)
        .values({
          id: questionId,
          moduleId: data.moduleId,
          chapterId: data.chapterId || null,
          questionType: data.questionType,
          scoringMode: effectiveScoringMode,
          language: data.language,
          stem: data.stem,
          explanation: normalizedExplanation,
          modelAnswer: normalizedModelAnswer,
          keywordsJson: JSON.stringify(normalizedKeywords),
          difficulty: data.difficulty,
          sourceDocumentId: data.sourceDocumentId || null,
          sourcePage: data.sourcePage ?? null,
          sourceQuestionRef: data.sourceQuestionRef || null,
          imageUrl: imageCheck.value,
          hasOfficialCorrige,
          contentHash,
          status: data.initialStatus,
          version: 1,
          verifiedBy: null,
          verifiedAt: null,
          createdBy: actorId,
        })
        .run();

      for (const [idx, opt] of sortedOptions.entries()) {
        await tx
          .insert(questionOptions)
          .values({
            id: `qopt-${crypto.randomUUID()}`,
            questionId,
            label: opt.label,
            optionText: opt.optionText,
            isCorrect: opt.isCorrect,
            sortOrder: idx,
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question.created',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            moduleId: data.moduleId,
            questionType: data.questionType,
            status: data.initialStatus,
            hasImage: Boolean(imageCheck.value),
            contentHash,
          }),
        })
        .run();
    });

    return this.getStaffQuestionById(questionId);
  }

  async updateQuestion(actorId: string, questionId: string, input: unknown): Promise<StaffQuestionDto> {
    const parsed = questionUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new QuestionError(
        parsed.error.issues[0]?.message ?? 'Invalid question update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.getStaffQuestionById(questionId);
    const data = parsed.data;

    let nextImageUrl: string | null = existing.imageUrl ?? null;
    if (data.imageUrl !== undefined) {
      const imageCheck = validateSafeQuestionImageUrl(data.imageUrl);
      if (!imageCheck.valid) {
        throw new QuestionError(imageCheck.error, 400, 'INVALID_IMAGE_URL');
      }
      nextImageUrl = imageCheck.value;
    }

    const nextModuleId = data.moduleId ?? existing.moduleId;
    const nextChapterId =
      data.chapterId !== undefined ? data.chapterId || null : existing.chapterId;
    const nextQuestionType = (data.questionType ?? existing.questionType) as QuestionType;
    const nextScoringMode = (data.scoringMode ?? existing.scoringMode) as ScoringMode;
    const nextLanguage = (data.language ?? existing.language) as 'fr' | 'ar';
    const nextStem = data.stem ?? existing.stem;
    const nextModelAnswer =
      nextQuestionType === 'QROC'
        ? (data.modelAnswer !== undefined ? data.modelAnswer.trim() : existing.modelAnswer.trim())
        : '';
    const nextKeywords =
      nextQuestionType === 'QROC'
        ? normalizeQrocKeywords(data.keywords !== undefined ? data.keywords : existing.keywords)
        : [];
    let nextExplanation = data.explanation ?? existing.explanation;
    if (
      nextQuestionType === 'QROC' &&
      data.modelAnswer !== undefined &&
      nextModelAnswer.length > 0 &&
      (data.explanation === undefined ||
        data.explanation === existing.explanation ||
        !data.explanation.includes('[answer_key_needs_verification]'))
    ) {
      nextExplanation = stripNeedsVerificationMarker(nextExplanation);
    }
    if (
      data.explanation !== undefined &&
      hasMissingDiagramMarker(existing.explanation) &&
      !nextImageUrl
    ) {
      nextExplanation = prependMissingDiagramMarker(nextExplanation);
    }

    const nextDifficulty = data.difficulty ?? existing.difficulty;
    const nextSourceDocumentId =
      data.sourceDocumentId !== undefined
        ? data.sourceDocumentId || null
        : existing.sourceDocumentId;
    const nextSourcePage =
      data.sourcePage !== undefined ? data.sourcePage ?? null : existing.sourcePage;
    const nextSourceQuestionRef =
      data.sourceQuestionRef !== undefined
        ? data.sourceQuestionRef || null
        : existing.sourceQuestionRef;
    const nextOptions =
      nextQuestionType === 'QROC'
        ? []
        : this.sortOptions(
            (data.options ??
              existing.options.map((o) => ({
                label: o.label,
                optionText: o.optionText,
                isCorrect: o.isCorrect,
              }))
            ).map((opt) => ({
              ...opt,
              optionText: stripTrailingOptionAnswerCue(opt.optionText) || opt.optionText.trim(),
            }))
          );

    try {
      validateQuestionOptions(nextQuestionType, nextOptions);
    } catch (err) {
      if (err instanceof ScoringError) {
        throw new QuestionError(err.message, err.statusCode, err.code);
      }
      throw err;
    }

    const hasAnyImage = Boolean(
      (nextImageUrl && nextImageUrl.trim().length > 0) ||
        (existing.sourcePageImageId && existing.sourcePageImageId.trim().length > 0)
    );
    if (hasAnyImage) {
      nextExplanation = stripMissingDiagramMarker(nextExplanation);
    } else if (
      detectMissingVisualOrContext(
        nextStem,
        nextOptions,
        { hasImage: false, questionType: nextQuestionType },
        nextQuestionType
      ).missing ||
      hasMissingDiagramMarker(nextExplanation)
    ) {
      nextExplanation = prependMissingDiagramMarker(nextExplanation);
    }

    const stillMissingDiagram = isQuestionMissingDiagram(
      nextExplanation,
      nextStem,
      nextOptions,
      nextImageUrl,
      existing.sourcePageImageId,
      nextQuestionType
    );
    const shouldQuarantinePublished = existing.status === 'published' && stillMissingDiagram;
    const nextStatus: QuestionStatus = shouldQuarantinePublished ? 'in_review' : existing.status;
    const nextVerifiedBy: string | null = shouldQuarantinePublished ? null : existing.verifiedBy;
    const nextVerifiedAt: string | null = shouldQuarantinePublished ? null : existing.verifiedAt;

    const effectiveScoringMode: ScoringMode =
      nextQuestionType === 'QCS' || nextQuestionType === 'QROC' ? 'strict' : nextScoringMode;

    await this.assertModuleAndChapter(nextModuleId, nextChapterId);
    await this.assertSourceDocument(nextSourceDocumentId);

    const nextContentHash = computeQuestionContentHash({
      moduleId: nextModuleId,
      questionType: nextQuestionType,
      language: nextLanguage,
      stem: nextStem,
      modelAnswer: nextModelAnswer,
      options: nextOptions,
    });

    const nextHasOfficialCorrige =
      nextQuestionType !== 'QROC'
        ? true
        : nextModelAnswer.length > 0 &&
          !nextExplanation.includes('[answer_key_needs_verification]');
    const shouldClearAiCache =
      nextStem !== existing.stem ||
      nextModuleId !== existing.moduleId ||
      nextQuestionType !== existing.questionType;

    const contentChanged =
      nextContentHash !== existing.contentHash ||
      nextExplanation !== existing.explanation ||
      nextModelAnswer !== existing.modelAnswer ||
      nextImageUrl !== (existing.imageUrl ?? null) ||
      nextHasOfficialCorrige !== existing.hasOfficialCorrige ||
      JSON.stringify(nextKeywords) !== JSON.stringify(existing.keywords) ||
      Boolean(data.options);

    await this.conn.runWriteTransaction(async (tx) => {
      const duplicate = await tx
        .select({ id: questions.id })
        .from(questions)
        .where(and(eq(questions.contentHash, nextContentHash), ne(questions.id, questionId)))
        .get();

      if (duplicate) {
        throw new QuestionError(
          'Another question with identical content already exists',
          409,
          'DUPLICATE_QUESTION'
        );
      }

      await tx
        .update(questions)
        .set({
          moduleId: nextModuleId,
          chapterId: nextChapterId,
          questionType: nextQuestionType,
          scoringMode: effectiveScoringMode,
          language: nextLanguage,
          stem: nextStem,
          explanation: nextExplanation,
          modelAnswer: nextModelAnswer,
          keywordsJson: JSON.stringify(nextKeywords),
          difficulty: nextDifficulty,
          sourceDocumentId: nextSourceDocumentId,
          sourcePage: nextSourcePage,
          sourceQuestionRef: nextSourceQuestionRef,
          imageUrl: nextImageUrl,
          hasOfficialCorrige: nextHasOfficialCorrige,
          ...(shouldClearAiCache ? { aiSolution: null, aiSolutionUpdatedAt: null } : {}),
          contentHash: nextContentHash,
          status: nextStatus,
          verifiedBy: nextVerifiedBy,
          verifiedAt: nextVerifiedAt,
          version: contentChanged ? existing.version + 1 : existing.version,
          updatedAt: new Date().toISOString(),
        })
        .where(eq(questions.id, questionId))
        .run();

      if (nextQuestionType === 'QROC') {
        await tx.delete(questionOptions).where(eq(questionOptions.questionId, questionId)).run();
      } else if (data.options) {
        await tx.delete(questionOptions).where(eq(questionOptions.questionId, questionId)).run();
        for (const [idx, opt] of nextOptions.entries()) {
          await tx
            .insert(questionOptions)
            .values({
              id: `qopt-${crypto.randomUUID()}`,
              questionId,
              label: opt.label,
              optionText: opt.optionText,
              isCorrect: opt.isCorrect,
              sortOrder: idx,
            })
            .run();
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question.updated',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            version: contentChanged ? existing.version + 1 : existing.version,
            questionType: nextQuestionType,
            hasImage: Boolean(nextImageUrl),
            quarantinedMissingDiagram: shouldQuarantinePublished,
          }),
        })
        .run();
    });

    return this.getStaffQuestionById(questionId);
  }

  async reviewQuestion(actorId: string, questionId: string, input: unknown): Promise<StaffQuestionDto> {
    const parsed = questionReviewSchema.safeParse(input);
    if (!parsed.success) {
      throw new QuestionError(
        parsed.error.issues[0]?.message ?? 'Invalid review payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.getStaffQuestionById(questionId);
    const { decision, note } = parsed.data;

    const statusByDecision: Record<QuestionReviewDecision, QuestionStatus> = {
      approve: 'published',
      reject: 'retired',
      flag: 'flagged',
      send_to_review: 'in_review',
      unpublish: 'draft',
    };

    const nextStatus = statusByDecision[decision];

    if (nextStatus === 'published') {
      try {
        validateQuestionOptions(existing.questionType, existing.options);
      } catch (err) {
        if (err instanceof ScoringError) {
          throw new QuestionError(err.message, err.statusCode, err.code);
        }
        throw err;
      }

      if (
        isQuestionMissingDiagram(
          existing.explanation,
          existing.stem,
          existing.options,
          existing.imageUrl,
          existing.sourcePageImageId,
          existing.questionType
        )
      ) {
        throw new QuestionError(
          'Cannot publish a question missing required diagram/source page context without an attached image.',
          400,
          'MISSING_DIAGRAM'
        );
      }

      if (existing.questionType === 'QROC') {
        if (!existing.modelAnswer || existing.modelAnswer.trim().length === 0) {
          throw new QuestionError(
            'Cannot publish a QROC without an official model answer (corrigé type).',
            400,
            'EMPTY_MODEL_ANSWER'
          );
        }
        if (existing.explanation.includes('[answer_key_needs_verification]')) {
          throw new QuestionError(
            'Cannot publish an unverified QROC marked [answer_key_needs_verification]. Save the corrigé type first.',
            400,
            'ANSWER_KEY_NEEDS_VERIFICATION'
          );
        }
      }
    }

    const nowIso = new Date().toISOString();
    await this.conn.runWriteTransaction(async (tx) => {
      await tx
        .update(questions)
        .set({
          status: nextStatus,
          hasOfficialCorrige: nextStatus === 'published' ? true : existing.hasOfficialCorrige,
          verifiedBy: nextStatus === 'published' ? actorId : existing.verifiedBy,
          verifiedAt: nextStatus === 'published' ? nowIso : existing.verifiedAt,
          updatedAt: nowIso,
        })
        .where(eq(questions.id, questionId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: `question.review_${decision}`,
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            previousStatus: existing.status,
            nextStatus,
            note: note ?? null,
          }),
        })
        .run();
    });

    return this.getStaffQuestionById(questionId);
  }

  async bulkPublishVerifiedQuestions(
    actorId: string,
    input?: unknown
  ): Promise<{
    publishedCount: number;
    blockedNeedsVerificationCount: number;
    blockedMissingDiagramCount: number;
    blockedUnscopedGridCount: number;
    stats: {
      reviewQueueCount: number;
      draftCount: number;
      inReviewCount: number;
      inReviewVerifiedCount: number;
      inReviewNeedsKeyCount: number;
      inReviewMissingDiagramCount: number;
      flaggedCount: number;
      publishedCount: number;
      publishedOfficialCount: number;
      publishedSansCorrigeCount: number;
    };
  }> {
    const parsed = bulkPublishVerifiedSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new QuestionError(
        parsed.error.issues[0]?.message ?? 'Invalid bulk publish filter payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const filters = parsed.data;
    const nowIso = new Date().toISOString();
    let publishedCount = 0;
    let blockedNeedsVerificationCount = 0;
    let blockedMissingDiagramCount = 0;
    let blockedUnscopedGridCount = 0;

    await this.conn.runWriteTransaction(async (tx) => {
      // Load all QCM/QCS source refs to accurately detect multi-block PDFs
      const allRefRows = await tx
        .select({
          questionType: questions.questionType,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .all();
      const blocksBySource = new Map<string, Set<string>>();
      for (const rr of allRefRows) {
        if (rr.questionType !== 'QCM' && rr.questionType !== 'QCS') continue;
        const ref = rr.sourceQuestionRef ?? '';
        const src = ref.split('#')[0]?.trim() || 'Sans référence';
        const set = blocksBySource.get(src) ?? new Set<string>();
        set.add(extractQuestionBlockKey(ref));
        blocksBySource.set(src, set);
      }

      const candidateRows = await tx
        .select({
          id: questions.id,
          moduleId: questions.moduleId,
          questionType: questions.questionType,
          stem: questions.stem,
          explanation: questions.explanation,
          modelAnswer: questions.modelAnswer,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          sourceQuestionRef: questions.sourceQuestionRef,
          studyYear: modules.studyYear,
        })
        .from(questions)
        .innerJoin(modules, eq(questions.moduleId, modules.id))
        .where(eq(questions.status, 'in_review'))
        .all();

      const scopedRows = candidateRows.filter((row) => {
        if (filters.moduleId && row.moduleId !== filters.moduleId) return false;
        if (filters.studyYear && row.studyYear !== filters.studyYear) return false;
        if (filters.questionType && filters.questionType !== 'all') {
          if (filters.questionType === 'QCM_QCS') {
            if (row.questionType !== 'QCS' && row.questionType !== 'QCM') return false;
          } else if (row.questionType !== filters.questionType) {
            return false;
          }
        }
        return true;
      });

      const optsByQuestionId = await this.loadOptionsByQuestionId(
        scopedRows.map((r) => r.id),
        tx as unknown as AppDatabase
      );

      const eligibleIds: string[] = [];
      for (const row of scopedRows) {
        const opts = optsByQuestionId.get(row.id) ?? [];
        const verifiedKey = isQuestionAnswerKeyVerified(
          row.questionType as QuestionType,
          row.explanation,
          opts,
          row.modelAnswer
        );
        if (!verifiedKey) {
          blockedNeedsVerificationCount += 1;
          continue;
        }
        if (
          isQuestionMissingDiagram(
            row.explanation,
            row.stem,
            opts,
            row.imageUrl,
            row.sourcePageImageId,
            row.questionType
          )
        ) {
          blockedMissingDiagramCount += 1;
          continue;
        }
        // Phase 9.18 Hard Publish Safety Gate: NEVER publish unscoped or mismatched [pdf_grid] keys!
        const src = (row.sourceQuestionRef ?? '').split('#')[0]?.trim() || 'Sans référence';
        const isMultiBlock = (blocksBySource.get(src)?.size ?? 0) >= 2;
        const unscopedCheck = isUnscopedOrMismatchedGridExplanation({
          explanation: row.explanation,
          sourceQuestionRef: row.sourceQuestionRef,
          isMultiBlockSource: isMultiBlock,
        });
        if (unscopedCheck.isFlagged) {
          blockedUnscopedGridCount += 1;
          continue;
        }
        eligibleIds.push(row.id);
      }

      for (const chunk of chunkIds(eligibleIds)) {
        await tx
          .update(questions)
          .set({
            status: 'published',
            hasOfficialCorrige: true,
            verifiedBy: actorId,
            verifiedAt: nowIso,
            updatedAt: nowIso,
          })
          .where(and(inArray(questions.id, chunk), eq(questions.status, 'in_review')))
          .run();
      }

      publishedCount = eligibleIds.length;

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question.bulk_publish_verified',
          targetType: 'question_bank',
          targetId: filters.moduleId ?? 'all',
          metadataJson: JSON.stringify({
            publishedCount,
            blockedNeedsVerificationCount,
            blockedMissingDiagramCount,
            blockedUnscopedGridCount,
            filters: {
              moduleId: filters.moduleId ?? null,
              studyYear: filters.studyYear ?? null,
              questionType: filters.questionType ?? 'all',
            },
          }),
        })
        .run();
    });

    const stats = await this.getReviewQueueStats(
      filters.questionType && filters.questionType !== 'all'
        ? { questionType: filters.questionType }
        : undefined
    );
    return {
      publishedCount,
      blockedNeedsVerificationCount,
      blockedMissingDiagramCount,
      blockedUnscopedGridCount,
      stats,
    };
  }

  /**
   * Idempotent Phase 9.2 reconciliation:
   * 1. Strips stray trailing `R :` / `Rép :` answer cues from existing `question_options.option_text`
   *    and safely recomputes non-colliding `questions.content_hash` values.
   * 2. Quarantines any diagram-dependent question without an attached `image_url` (`published` -> `in_review`,
   *    or marks unflagged `in_review` items) with `[missing_diagram]` in `explanation` without deleting any row.
   */
  async reconcileMissingDiagramsAndTrailingOptionCues(actorId: string | null = null): Promise<{
    quarantinedFromPublished: number;
    quarantinedAlreadyInReview: number;
    totalMissingDiagramInReview: number;
    trailingOptionCuesCleaned: number;
    cleanedQuestionHashes: number;
  }> {
    const nowIso = new Date().toISOString();
    let quarantinedFromPublished = 0;
    let quarantinedAlreadyInReview = 0;
    let totalMissingDiagramInReview = 0;
    let trailingOptionCuesCleaned = 0;
    let cleanedQuestionHashes = 0;

    await this.conn.runWriteTransaction(async (tx) => {
      const allQuestions = await tx
        .select({
          id: questions.id,
          moduleId: questions.moduleId,
          questionType: questions.questionType,
          language: questions.language,
          stem: questions.stem,
          explanation: questions.explanation,
          modelAnswer: questions.modelAnswer,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          status: questions.status,
          verifiedBy: questions.verifiedBy,
          verifiedAt: questions.verifiedAt,
          contentHash: questions.contentHash,
        })
        .from(questions)
        .all();

      const allOptions = await tx
        .select({
          id: questionOptions.id,
          questionId: questionOptions.questionId,
          label: questionOptions.label,
          optionText: questionOptions.optionText,
          sortOrder: questionOptions.sortOrder,
        })
        .from(questionOptions)
        .orderBy(asc(questionOptions.sortOrder))
        .all();

      const optsByQ = new Map<
        string,
        Array<{ id: string; label: OptionLabel; optionText: string; sortOrder: number }>
      >();
      const affectedOptionQuestionIds = new Set<string>();

      for (const opt of allOptions) {
        const cleanedText = stripTrailingOptionAnswerCue(opt.optionText);
        let finalText = opt.optionText;
        if (cleanedText !== opt.optionText && cleanedText.length > 0) {
          await tx
            .update(questionOptions)
            .set({ optionText: cleanedText })
            .where(eq(questionOptions.id, opt.id))
            .run();
          finalText = cleanedText;
          trailingOptionCuesCleaned += 1;
          affectedOptionQuestionIds.add(opt.questionId);
        }
        const list = optsByQ.get(opt.questionId) ?? [];
        list.push({
          id: opt.id,
          label: opt.label as OptionLabel,
          optionText: finalText,
          sortOrder: opt.sortOrder,
        });
        optsByQ.set(opt.questionId, list);
      }

      const questionById = new Map(allQuestions.map((q) => [q.id, q]));
      for (const qId of affectedOptionQuestionIds) {
        const q = questionById.get(qId);
        if (!q || q.questionType === 'QROC') continue;
        const qOpts = optsByQ.get(q.id) ?? [];
        const newHash = computeQuestionContentHash({
          moduleId: q.moduleId,
          questionType: q.questionType as QuestionType,
          language: (q.language as 'fr' | 'ar') ?? 'fr',
          stem: q.stem,
          options: qOpts,
        });
        if (newHash !== q.contentHash) {
          const collision = await tx
            .select({ id: questions.id })
            .from(questions)
            .where(and(eq(questions.contentHash, newHash), ne(questions.id, q.id)))
            .get();
          if (!collision) {
            await tx
              .update(questions)
              .set({ contentHash: newHash, updatedAt: nowIso })
              .where(eq(questions.id, q.id))
              .run();
            cleanedQuestionHashes += 1;
          }
        }
      }

      for (const q of allQuestions) {
        const qOpts = optsByQ.get(q.id) ?? [];
        const hasImage = Boolean(
          (q.imageUrl && q.imageUrl.trim().length > 0) ||
            (q.sourcePageImageId && q.sourcePageImageId.trim().length > 0)
        );
        const needsDiagram =
          !hasImage &&
          (detectMissingVisualOrContext(
            q.stem,
            qOpts,
            { hasImage: false, questionType: q.questionType },
            q.questionType
          ).missing ||
            hasMissingDiagramMarker(q.explanation));

        if (!needsDiagram) continue;

        const nextExplanation = prependMissingDiagramMarker(q.explanation);
        const needsMutation =
          q.status !== 'in_review' ||
          q.verifiedBy !== null ||
          q.verifiedAt !== null ||
          nextExplanation !== q.explanation;

        if (needsMutation) {
          if (q.status === 'published') {
            quarantinedFromPublished += 1;
          } else {
            quarantinedAlreadyInReview += 1;
          }

          await tx
            .update(questions)
            .set({
              status: 'in_review',
              verifiedBy: null,
              verifiedAt: null,
              explanation: nextExplanation,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();
        }
        totalMissingDiagramInReview += 1;
      }

      if (
        trailingOptionCuesCleaned > 0 ||
        quarantinedFromPublished > 0 ||
        quarantinedAlreadyInReview > 0
      ) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question_bank.phase9_2_diagram_and_cue_cleanup',
            targetType: 'question_bank',
            targetId: 'all',
            metadataJson: JSON.stringify({
              quarantinedFromPublished,
              quarantinedAlreadyInReview,
              totalMissingDiagramInReview,
              trailingOptionCuesCleaned,
              cleanedQuestionHashes,
            }),
          })
          .run();
      }
    });

    return {
      quarantinedFromPublished,
      quarantinedAlreadyInReview,
      totalMissingDiagramInReview,
      trailingOptionCuesCleaned,
      cleanedQuestionHashes,
    };
  }

  /**
   * Idempotent Phase 9.3 startup/callable reconciliation:
   * Safely quarantines any `published` `TD 2 Glucides 2025` QROC whose `model_answer`
   * collided with Exercice 4 pentaholoside answers onto Exercice 1..3 polarimetry/structure stems.
   * Moves matching rows back to `status = 'in_review'` (`verified_by = null`, `verified_at = null`,
   * prepending `[answer_key_needs_verification]`), strictly WITHOUT deleting any row.
   */
  async reconcileMismatchedTdGlucidesQrocs(actorId: string | null = null): Promise<{
    scannedPublishedQrocs: number;
    quarantinedCount: number;
    quarantinedQuestionIds: string[];
  }> {
    const nowIso = new Date().toISOString();
    let scannedPublishedQrocs = 0;
    const quarantinedQuestionIds: string[] = [];

    await this.conn.runWriteTransaction(async (tx) => {
      const publishedQrocs = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          stem: questions.stem,
          modelAnswer: questions.modelAnswer,
          explanation: questions.explanation,
          sourceDocumentId: questions.sourceDocumentId,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .where(and(eq(questions.questionType, 'QROC'), eq(questions.status, 'published')))
        .all();

      scannedPublishedQrocs = publishedQrocs.length;
      if (publishedQrocs.length === 0) return;

      const docIds = Array.from(
        new Set(
          publishedQrocs
            .map((q) => q.sourceDocumentId)
            .filter((id): id is string => Boolean(id))
        )
      );
      const docTitleById = new Map<string, string>();
      if (docIds.length > 0) {
        const docsRows = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(inArray(documents.id, docIds))
          .all();
        for (const d of docsRows) {
          docTitleById.set(d.id, d.title);
        }
      }

      for (const q of publishedQrocs) {
        const sourceTitle = q.sourceDocumentId ? docTitleById.get(q.sourceDocumentId) ?? null : null;
        if (
          !isMismatchedTdGlucidesQroc({
            questionType: q.questionType,
            status: q.status,
            stem: q.stem,
            modelAnswer: q.modelAnswer,
            sourceTitle,
            sourceQuestionRef: q.sourceQuestionRef,
            explanation: q.explanation,
          })
        ) {
          continue;
        }

        const nextExplanation = prependNeedsVerificationMarker(q.explanation);
        await tx
          .update(questions)
          .set({
            status: 'in_review',
            verifiedBy: null,
            verifiedAt: null,
            explanation: nextExplanation,
            updatedAt: nowIso,
          })
          .where(eq(questions.id, q.id))
          .run();

        quarantinedQuestionIds.push(q.id);
      }

      if (quarantinedQuestionIds.length > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question_bank.phase9_3_quarantine_mismatched_td_glucides_qrocs',
            targetType: 'question_bank',
            targetId: 'TD 2 Glucides',
            metadataJson: JSON.stringify({
              quarantinedCount: quarantinedQuestionIds.length,
              quarantinedQuestionIds: quarantinedQuestionIds.slice(0, 50),
            }),
          })
          .run();
      }
    });

    return {
      scannedPublishedQrocs,
      quarantinedCount: quarantinedQuestionIds.length,
      quarantinedQuestionIds,
    };
  }

  /**
   * Phase 9.7:
   * 1. Non-destructively clears known misaligned QROC `model_answer` entries
   *    (`TD 02 pH#QROC-ex4-q1`, `TD LIPIDES#QROC-ex1-q3`), prepends `[answer_key_needs_verification]`
   *    to `explanation`, and marks `has_official_corrige = false`.
   * 2. Promotes diagram-complete `in_review` QROCs without verified official answer keys
   *    into `status = 'published'` with `has_official_corrige = false` and sentinel
   *    `verified_by = 'pool_sans_corrige'`.
   * 3. Strictly keeps `[missing_diagram]` items lacking `imageUrl` in `in_review`,
   *    and never modifies verified official QROCs, QCM/QCS, or curriculum tables.
   */
  async promoteUnverifiedQrocsToSansCorrigePool(
    actorId: string | null = null
  ): Promise<{
    misalignedClearedCount: number;
    promotedCount: number;
    skippedMissingDiagramCount: number;
    skippedVerifiedCount: number;
    stats: {
      reviewQueueCount: number;
      draftCount: number;
      inReviewCount: number;
      inReviewVerifiedCount: number;
      inReviewVerifiedMissingDiagramCount: number;
      inReviewNeedsKeyCount: number;
      inReviewMissingDiagramCount: number;
      flaggedCount: number;
      publishedCount: number;
      publishedOfficialCount: number;
      publishedSansCorrigeCount: number;
    };
  }> {
    const nowIso = new Date().toISOString();
    let misalignedClearedCount = 0;
    let promotedCount = 0;
    let skippedMissingDiagramCount = 0;
    let skippedVerifiedCount = 0;

    const MISALIGNED_REFS = new Set(['td 02 ph#qroc-ex4-q1', 'td lipides#qroc-ex1-q3']);

    await this.conn.runWriteTransaction(async (tx) => {
      await tx
        .insert(users)
        .values({
          id: SANS_CORRIGE_POOL_USER_ID,
          username: SANS_CORRIGE_POOL_USER_ID,
          email: null,
          passwordHash: '!locked-system-pool!',
          fullName: 'Pool Sans Corrigé Officiel',
          role: 'moderator',
          studyYear: 2,
          preferredLocale: 'fr',
          preferredTheme: 'light',
          isActive: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        })
        .onConflictDoNothing()
        .run();

      const allQrocs = await tx
        .select({
          id: questions.id,
          moduleId: questions.moduleId,
          language: questions.language,
          stem: questions.stem,
          modelAnswer: questions.modelAnswer,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          sourceQuestionRef: questions.sourceQuestionRef,
          contentHash: questions.contentHash,
          status: questions.status,
          hasOfficialCorrige: questions.hasOfficialCorrige,
          verifiedBy: questions.verifiedBy,
        })
        .from(questions)
        .where(eq(questions.questionType, 'QROC'))
        .all();

      for (const q of allQrocs) {
        const refNorm = (q.sourceQuestionRef ?? '').trim().toLowerCase();
        if (!refNorm || !MISALIGNED_REFS.has(refNorm)) continue;

        const nextExplanation = prependNeedsVerificationMarker(q.explanation);
        const alreadyClean =
          (q.modelAnswer ?? '').trim().length === 0 &&
          !q.hasOfficialCorrige &&
          nextExplanation === q.explanation;

        if (!alreadyClean) {
          const candidateHash = computeQuestionContentHash({
            moduleId: q.moduleId,
            questionType: 'QROC',
            language: (q.language as 'fr' | 'ar') ?? 'fr',
            stem: q.stem,
            modelAnswer: '',
            options: [],
          });
          let nextHash = q.contentHash;
          if (candidateHash !== q.contentHash) {
            const collision = await tx
              .select({ id: questions.id })
              .from(questions)
              .where(and(eq(questions.contentHash, candidateHash), ne(questions.id, q.id)))
              .get();
            if (!collision) {
              nextHash = candidateHash;
            }
          }

          const hasImg = Boolean(
            (q.imageUrl && q.imageUrl.trim().length > 0) ||
              (q.sourcePageImageId && q.sourcePageImageId.trim().length > 0)
          );
          const missingDiagram =
            !hasImg &&
            (hasMissingDiagramMarker(nextExplanation) ||
              detectMissingVisualOrContext(q.stem, []).missing);
          const nextStatus = missingDiagram ? 'in_review' : 'published';

          await tx
            .update(questions)
            .set({
              modelAnswer: '',
              explanation: nextExplanation,
              hasOfficialCorrige: false,
              contentHash: nextHash,
              status: nextStatus,
              verifiedBy: nextStatus === 'published' ? SANS_CORRIGE_POOL_USER_ID : null,
              verifiedAt: nextStatus === 'published' ? nowIso : null,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();

          misalignedClearedCount += 1;
        }
      }

      const inReviewQrocs = await tx
        .select({
          id: questions.id,
          stem: questions.stem,
          modelAnswer: questions.modelAnswer,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .where(and(eq(questions.questionType, 'QROC'), eq(questions.status, 'in_review')))
        .all();

      const eligibleIds: string[] = [];
      for (const q of inReviewQrocs) {
        if (isQuestionMissingDiagram(q.explanation, q.stem, [], q.imageUrl, q.sourcePageImageId)) {
          skippedMissingDiagramCount += 1;
          continue;
        }
        const verifiedKey = isQuestionAnswerKeyVerified('QROC', q.explanation, [], q.modelAnswer);
        if (verifiedKey) {
          skippedVerifiedCount += 1;
          continue;
        }
        eligibleIds.push(q.id);
      }

      for (const chunk of chunkIds(eligibleIds)) {
        await tx
          .update(questions)
          .set({
            status: 'published',
            hasOfficialCorrige: false,
            verifiedBy: SANS_CORRIGE_POOL_USER_ID,
            verifiedAt: nowIso,
            updatedAt: nowIso,
          })
          .where(and(inArray(questions.id, chunk), eq(questions.status, 'in_review')))
          .run();
      }

      promotedCount = eligibleIds.length;

      if (actorId || promotedCount > 0 || misalignedClearedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question.publish_sans_corrige_pool',
            targetType: 'question_bank',
            targetId: SANS_CORRIGE_POOL_USER_ID,
            metadataJson: JSON.stringify({
              misalignedClearedCount,
              promotedCount,
              skippedMissingDiagramCount,
              skippedVerifiedCount,
            }),
          })
          .run();
      }
    });

    const stats = await this.getReviewQueueStats({ questionType: 'QROC' });
    return {
      misalignedClearedCount,
      promotedCount,
      skippedMissingDiagramCount,
      skippedVerifiedCount,
      stats,
    };
  }

  /**
   * Idempotent Phase 9.7 startup pass: runs the initial sans-corrigé promotion once
   * using a persisted settings flag so future admin edits or new in_review QROCs remain manual.
   */
  async reconcilePhase97SansCorrigePromotionOnStartup(): Promise<{
    alreadyCompleted: boolean;
    misalignedClearedCount: number;
    promotedCount: number;
    skippedMissingDiagramCount: number;
  }> {
    const existingFlag = await this.db
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, PHASE9_7_INITIAL_PROMOTION_SETTING_KEY))
      .get();

    if (existingFlag) {
      return {
        alreadyCompleted: true,
        misalignedClearedCount: 0,
        promotedCount: 0,
        skippedMissingDiagramCount: 0,
      };
    }

    const result = await this.promoteUnverifiedQrocsToSansCorrigePool(null);
    const nowIso = new Date().toISOString();
    const payload = JSON.stringify({
      completedAt: nowIso,
      misalignedClearedCount: result.misalignedClearedCount,
      promotedCount: result.promotedCount,
      skippedMissingDiagramCount: result.skippedMissingDiagramCount,
      skippedVerifiedCount: result.skippedVerifiedCount,
    });

    await this.db
      .insert(settings)
      .values({
        key: PHASE9_7_INITIAL_PROMOTION_SETTING_KEY,
        valueJson: payload,
        updatedBy: null,
        updatedAt: nowIso,
      })
      .onConflictDoUpdate({
        target: settings.key,
        set: {
          valueJson: payload,
          updatedAt: nowIso,
        },
      })
      .run();

    return {
      alreadyCompleted: false,
      misalignedClearedCount: result.misalignedClearedCount,
      promotedCount: result.promotedCount,
      skippedMissingDiagramCount: result.skippedMissingDiagramCount,
    };
  }

  /**
   * Phase 9.12: Safely promotes self-contained, unkeyed `in_review` QCM/QCS items
   * (>= 3 non-empty options, zero verified correct options, NO missing diagram)
   * into the transparent `Sans corrigé officiel (Résolution IA)` pool
   * (`has_official_corrige = 0`, `verified_by = 'pool_sans_corrige'`).
   * Excluded from official `Examens` by default.
   * NEVER touches already-published questions or verified official keys.
   */
  async promoteUnverifiedMcqsToSansCorrigePool(
    actorId: string | null = null
  ): Promise<{
    misalignedClearedCount: number;
    promotedCount: number;
    skippedMissingDiagramCount: number;
    skippedVerifiedCount: number;
    skippedIncompleteOptionsCount: number;
    stats: {
      reviewQueueCount: number;
      draftCount: number;
      inReviewCount: number;
      inReviewVerifiedCount: number;
      inReviewVerifiedMissingDiagramCount: number;
      inReviewNeedsKeyCount: number;
      inReviewMissingDiagramCount: number;
      flaggedCount: number;
      publishedCount: number;
      publishedOfficialCount: number;
      publishedSansCorrigeCount: number;
    };
  }> {
    const nowIso = new Date().toISOString();
    let promotedCount = 0;
    let skippedMissingDiagramCount = 0;
    let skippedVerifiedCount = 0;
    let skippedIncompleteOptionsCount = 0;

    await this.conn.runWriteTransaction(async (tx) => {
      await tx
        .insert(users)
        .values({
          id: SANS_CORRIGE_POOL_USER_ID,
          username: SANS_CORRIGE_POOL_USER_ID,
          email: null,
          passwordHash: '!locked-system-pool!',
          fullName: 'Pool Sans Corrigé Officiel',
          role: 'moderator',
          studyYear: 2,
          preferredLocale: 'fr',
          preferredTheme: 'light',
          isActive: false,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        })
        .onConflictDoNothing()
        .run();

      const inReviewMcqs = await tx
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
            inArray(questions.questionType, ['QCM', 'QCS']),
            eq(questions.status, 'in_review')
          )
        )
        .all();

      const optsByQ = new Map<
        string,
        Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>
      >();
      for (const chunk of chunkIds(inReviewMcqs.map((q) => q.id))) {
        const optRows = await tx
          .select({
            questionId: questionOptions.questionId,
            label: questionOptions.label,
            optionText: questionOptions.optionText,
            isCorrect: questionOptions.isCorrect,
          })
          .from(questionOptions)
          .where(inArray(questionOptions.questionId, chunk))
          .all();
        for (const o of optRows) {
          const list = optsByQ.get(o.questionId) ?? [];
          list.push({
            label: o.label as OptionLabel,
            optionText: o.optionText,
            isCorrect: Boolean(o.isCorrect),
          });
          optsByQ.set(o.questionId, list);
        }
      }

      const eligibleIds: string[] = [];
      for (const q of inReviewMcqs) {
        const opts = optsByQ.get(q.id) ?? [];
        const nonEmptyCount = opts.filter((o) => o.optionText.trim().length > 0).length;
        if (nonEmptyCount < 3) {
          skippedIncompleteOptionsCount += 1;
          continue;
        }
        const verifiedKey = isQuestionAnswerKeyVerified(
          q.questionType as QuestionType,
          q.explanation,
          opts,
          ''
        );
        if (verifiedKey) {
          skippedVerifiedCount += 1;
          continue;
        }
        if (
          isQuestionMissingDiagram(
            q.explanation,
            q.stem,
            opts,
            q.imageUrl,
            q.sourcePageImageId,
            q.questionType
          )
        ) {
          skippedMissingDiagramCount += 1;
          continue;
        }
        eligibleIds.push(q.id);
      }

      for (const chunk of chunkIds(eligibleIds)) {
        await tx
          .update(questions)
          .set({
            status: 'published',
            hasOfficialCorrige: false,
            verifiedBy: SANS_CORRIGE_POOL_USER_ID,
            verifiedAt: nowIso,
            updatedAt: nowIso,
          })
          .where(and(inArray(questions.id, chunk), eq(questions.status, 'in_review')))
          .run();
      }

      promotedCount = eligibleIds.length;

      if (actorId || promotedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question.publish_mcq_sans_corrige_pool',
            targetType: 'question_bank',
            targetId: SANS_CORRIGE_POOL_USER_ID,
            metadataJson: JSON.stringify({
              promotedCount,
              skippedMissingDiagramCount,
              skippedVerifiedCount,
              skippedIncompleteOptionsCount,
            }),
          })
          .run();
      }
    });

    const stats = await this.getReviewQueueStats({ questionType: 'QCM_QCS' });
    return {
      misalignedClearedCount: 0,
      promotedCount,
      skippedMissingDiagramCount,
      skippedVerifiedCount,
      skippedIncompleteOptionsCount,
      stats,
    };
  }
}
