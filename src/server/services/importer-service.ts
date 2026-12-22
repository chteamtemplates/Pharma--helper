import crypto from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  chapters,
  documents,
  ingestionItems,
  ingestionJobs,
  modules,
  questionOptions,
  questions,
  sources,
} from '../db/schema';
import {
  computeQuestionContentHash,
  QuestionError,
} from './question-service';
import {
  normalizeQrocKeywords,
  ScoringError,
  VALID_OPTION_LABELS,
  validateQuestionOptions,
  type OptionLabel,
  type QuestionType,
  type ScoringMode,
} from './scoring-service';
import { extractQrocKeywords } from '../../lib/questionSourceExtractor';
import {
  prependMissingDiagramMarker,
  questionRequiresDiagram,
  stripTrailingOptionAnswerCue,
} from '../../lib/questionDiagramHelpers';

export type ImportFormat = 'csv' | 'json';

export const importRequestSchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z.string().min(1, 'Import content cannot be empty').max(2_000_000),
  sourceName: z.string().trim().max(160).optional(),
  sourceUrl: z.string().trim().max(500).optional(),
  licenseStatus: z
    .enum(['unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted'])
    .default('unknown'),
  defaultQuestionType: z
    .preprocess(
      (v) => (typeof v === 'string' && v.trim() ? v.trim().toUpperCase() : v),
      z.enum(['QCS', 'QCM', 'QROC'])
    )
    .optional(),
});

const rawImportRowSchema = z.object({
  moduleCode: z.string().trim().min(1, 'module_code is required'),
  chapterSlug: z.string().trim().optional().nullable(),
  questionType: z.enum(['QCS', 'QCM', 'QROC']),
  scoringMode: z.enum(['strict', 'partial']).default('strict'),
  language: z.enum(['fr', 'ar']).default('fr'),
  stem: z.string().trim().min(5, 'stem must be at least 5 characters').max(4000),
  explanation: z.string().trim().max(4000).default(''),
  modelAnswer: z.string().trim().max(4000).default(''),
  keywords: z.array(z.string().trim().min(1).max(160)).max(24).default([]),
  difficulty: z.coerce.number().int().min(1).max(5).default(3),
  sourceQuestionRef: z.string().trim().max(160).optional().nullable(),
  sourcePage: z.coerce.number().int().min(1).max(10000).optional().nullable(),
  options: z
    .array(
      z.object({
        label: z.enum(['A', 'B', 'C', 'D', 'E']),
        optionText: z.string().trim().min(1).max(1000),
        isCorrect: z.boolean(),
      })
    )
    .max(5)
    .default([]),
});

export interface ImportPreviewItem {
  rowIndex: number;
  status: 'valid' | 'duplicate' | 'invalid';
  duplicateReason?: 'existing_database' | 'duplicate_in_batch';
  errors: string[];
  moduleCode?: string;
  chapterSlug?: string | null;
  questionType?: QuestionType;
  scoringMode?: ScoringMode;
  language?: 'fr' | 'ar';
  stem?: string;
  modelAnswer?: string;
  keywords?: string[];
  difficulty?: number;
  sourceQuestionRef?: string | null;
  sourcePage?: number | null;
  contentHash?: string;
  options?: Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>;
}

export interface ImportPreviewResult {
  format: ImportFormat;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  items: ImportPreviewItem[];
}

export interface ImportCommitResult extends ImportPreviewResult {
  jobId: string;
  importedCount: number;
  importedQuestionIds: string[];
  publishedCount: 0;
}

interface InternalValidatedRow {
  rowIndex: number;
  moduleId: string;
  moduleCode: string;
  chapterId: string | null;
  chapterSlug: string | null;
  questionType: QuestionType;
  scoringMode: ScoringMode;
  language: 'fr' | 'ar';
  stem: string;
  explanation: string;
  modelAnswer: string;
  keywords: string[];
  difficulty: number;
  sourceQuestionRef: string | null;
  sourcePage: number | null;
  contentHash: string;
  options: Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>;
  raw: unknown;
}

function detectCsvDelimiter(headerLine: string): ',' | ';' {
  let commaCount = 0;
  let semiCount = 0;
  let inQuotes = false;

  for (let i = 0; i < headerLine.length; i++) {
    const ch = headerLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ',') commaCount += 1;
      else if (ch === ';') semiCount += 1;
    }
  }
  return semiCount > commaCount ? ';' : ',';
}

export function parseCsvRecords(rawCsv: string): Array<Record<string, string>> {
  const cleaned = rawCsv.replace(/^\uFEFF/, '').trim();
  if (!cleaned) return [];

  const firstNewline = cleaned.search(/\r?\n/);
  const firstLine = firstNewline === -1 ? cleaned : cleaned.slice(0, firstNewline);
  const delimiter = detectCsvDelimiter(firstLine);

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    const next = cleaned[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (inQuotes) {
    throw new QuestionError('Malformed CSV: unterminated quoted field', 400, 'CSV_PARSE_ERROR');
  }

  currentRow.push(currentField);
  if (currentRow.some((cell) => cell.trim().length > 0)) {
    rows.push(currentRow);
  }

  if (rows.length < 2) {
    throw new QuestionError(
      'CSV must include a header row and at least one question row',
      400,
      'CSV_EMPTY'
    );
  }

  const headers = rows[0].map((h) => h.trim());
  const records: Array<Record<string, string>> = [];

  for (let r = 1; r < rows.length; r++) {
    const rowValues = rows[r];
    if (rowValues.every((v) => v.trim().length === 0)) continue;
    const record: Record<string, string> = {};
    headers.forEach((header, idx) => {
      if (header) {
        record[header] = (rowValues[idx] ?? '').trim();
      }
    });
    records.push(record);
  }

  return records;
}

function parseCorrectLabelsField(raw: unknown): Set<OptionLabel> {
  const result = new Set<OptionLabel>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const upper = String(item).trim().toUpperCase();
      if (VALID_OPTION_LABELS.includes(upper as OptionLabel)) {
        result.add(upper as OptionLabel);
      } else if (upper) {
        throw new Error(`Invalid correct option label: ${item}`);
      }
    }
    return result;
  }

  if (typeof raw === 'string') {
    const tokens = raw
      .split(/[,;|/\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);

    for (const token of tokens) {
      if (VALID_OPTION_LABELS.includes(token as OptionLabel)) {
        result.add(token as OptionLabel);
      } else {
        throw new Error(`Invalid correct option label: ${token}`);
      }
    }
    return result;
  }

  return result;
}

function parseKeywordsInput(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return normalizeQrocKeywords(raw.map((item) => String(item ?? '')));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return normalizeQrocKeywords(parsed.map((item) => String(item ?? '')));
        }
      } catch {
        // Fallback to delimiter split
      }
    }
    return normalizeQrocKeywords(trimmed.split(/[;,|]+/));
  }
  return [];
}

function normalizeRawRowObject(
  rawObj: Record<string, unknown>,
  defaultQuestionType?: QuestionType
) {
  const pick = (...keys: string[]): unknown => {
    for (const key of keys) {
      if (rawObj[key] !== undefined && rawObj[key] !== null && rawObj[key] !== '') {
        return rawObj[key];
      }
    }
    return undefined;
  };

  const moduleCode = String(pick('moduleCode', 'module_code', 'module') ?? '').trim().toUpperCase();
  const chapterSlugRaw = pick('chapterSlug', 'chapter_slug', 'chapter');
  const chapterSlug = chapterSlugRaw ? String(chapterSlugRaw).trim().toLowerCase() : null;
  const modelAnswerRaw = pick(
    'modelAnswer',
    'model_answer',
    'expected_answer',
    'expectedAnswer',
    'corrigé_type',
    'corrige_type',
    'corrigé',
    'corrige',
    'reponse_attendue',
    'réponse_attendue'
  );
  const modelAnswer = modelAnswerRaw !== undefined ? String(modelAnswerRaw).trim() : '';
  const keywords = parseKeywordsInput(
    pick('keywords', 'mots_clés', 'mots_cles', 'key_points', 'keyPoints')
  );

  let questionTypeRaw = String(pick('questionType', 'question_type', 'type') ?? '')
    .trim()
    .toUpperCase();
  if (!questionTypeRaw) {
    if (defaultQuestionType) {
      questionTypeRaw = defaultQuestionType;
    } else if (
      modelAnswerRaw !== undefined &&
      !rawObj.options &&
      !pick('option_a', 'optionA', 'opt_a')
    ) {
      questionTypeRaw = 'QROC';
    }
  }

  const scoringModeRaw = String(pick('scoringMode', 'scoring_mode') ?? 'strict')
    .trim()
    .toLowerCase();
  const languageRaw = String(pick('language', 'lang') ?? 'fr')
    .trim()
    .toLowerCase();
  const stem = String(pick('stem', 'question', 'prompt') ?? '').trim();
  const explanation = String(pick('explanation', 'rationale', 'correction') ?? '').trim();
  const difficultyRaw = pick('difficulty', 'level') ?? 3;
  const sourceQuestionRefRaw = pick('sourceQuestionRef', 'source_question_ref', 'source_ref', 'sourceRef');
  const sourcePageRaw = pick('sourcePage', 'source_page', 'page');

  let options: Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }> = [];

  if (questionTypeRaw !== 'QROC') {
    if (Array.isArray(rawObj.options)) {
      options = rawObj.options.map((opt) => {
        const o = (opt ?? {}) as Record<string, unknown>;
        return {
          label: String(o.label ?? '').trim().toUpperCase() as OptionLabel,
          optionText: String(o.optionText ?? o.option_text ?? o.text ?? '').trim(),
          isCorrect: Boolean(o.isCorrect ?? o.is_correct ?? false),
        };
      });
    } else if (rawObj.options && typeof rawObj.options === 'object') {
      const optMap = rawObj.options as Record<string, unknown>;
      const correctSet = parseCorrectLabelsField(
        pick('correctOptions', 'correct_options', 'correct', 'answer')
      );

      for (const label of VALID_OPTION_LABELS) {
        const textVal = optMap[label] ?? optMap[label.toLowerCase()];
        if (typeof textVal === 'string' && textVal.trim().length > 0) {
          options.push({
            label,
            optionText: textVal.trim(),
            isCorrect: correctSet.has(label),
          });
        }
      }
    } else {
      const correctSet = parseCorrectLabelsField(
        pick('correctOptions', 'correct_options', 'correct', 'answer')
      );

      for (const label of VALID_OPTION_LABELS) {
        const lower = label.toLowerCase();
        const textVal = pick(`option_${lower}`, `option${label}`, `opt_${lower}`);
        if (typeof textVal === 'string' && textVal.trim().length > 0) {
          options.push({
            label,
            optionText: textVal.trim(),
            isCorrect: correctSet.has(label),
          });
        }
      }
    }
  }

  return {
    moduleCode,
    chapterSlug,
    questionType: questionTypeRaw,
    scoringMode: scoringModeRaw,
    language: languageRaw,
    stem,
    explanation,
    modelAnswer,
    keywords,
    difficulty: difficultyRaw,
    sourceQuestionRef: sourceQuestionRefRaw ? String(sourceQuestionRefRaw).trim() : null,
    sourcePage: sourcePageRaw ? Number(sourcePageRaw) : null,
    options,
  };
}

export class ImporterService {
  private readonly db: AppDatabase;

  constructor(private readonly dbOrConn: DatabaseOrConnection) {
    this.db = resolveDb(dbOrConn);
  }

  private async parseAndValidate(
    input: unknown,
    options?: { defaultQuestionType?: QuestionType }
  ): Promise<{
    format: ImportFormat;
    sourceName?: string;
    sourceUrl?: string;
    licenseStatus: 'unknown' | 'public_domain' | 'cc_by' | 'university_authorized' | 'restricted';
    preview: ImportPreviewResult;
    validRows: InternalValidatedRow[];
  }> {
    const parsedReq = importRequestSchema.safeParse(input);
    if (!parsedReq.success) {
      throw new QuestionError(
        parsedReq.error.issues[0]?.message ?? 'Invalid import payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { format, content, sourceName, sourceUrl, licenseStatus } = parsedReq.data;
    const effectiveDefaultType = options?.defaultQuestionType ?? parsedReq.data.defaultQuestionType;
    let rawRecords: Array<Record<string, unknown>> = [];

    if (format === 'csv') {
      rawRecords = parseCsvRecords(content);
    } else {
      let jsonVal: unknown;
      try {
        jsonVal = JSON.parse(content);
      } catch {
        throw new QuestionError('Malformed JSON import content', 400, 'JSON_PARSE_ERROR');
      }
      const arr = Array.isArray(jsonVal)
        ? jsonVal
        : jsonVal && typeof jsonVal === 'object' && Array.isArray((jsonVal as { questions?: unknown }).questions)
          ? (jsonVal as { questions: unknown[] }).questions
          : null;

      if (!arr || arr.length === 0) {
        throw new QuestionError(
          'JSON must be a non-empty array of questions or { "questions": [...] }',
          400,
          'JSON_EMPTY'
        );
      }
      rawRecords = arr.map((item) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
      );
    }

    const allModules = await this.db.select().from(modules).all();
    const moduleByCode = new Map(allModules.map((m) => [m.code.toUpperCase(), m]));

    const allChapters = await this.db.select().from(chapters).all();
    const chapterByModuleAndSlug = new Map(
      allChapters.map((c) => [`${c.moduleId}:${c.slug.toLowerCase()}`, c])
    );

    const existingHashes = new Set(
      (
        await this.db
          .select({ contentHash: questions.contentHash })
          .from(questions)
          .all()
      )
        .map((q) => q.contentHash)
        .filter((h): h is string => Boolean(h))
    );

    const seenInBatch = new Set<string>();
    const items: ImportPreviewItem[] = [];
    const validRows: InternalValidatedRow[] = [];

    let validCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;

    rawRecords.forEach((rawObj, idx) => {
      const rowIndex = idx + 1;
      try {
        const normalized = normalizeRawRowObject(rawObj, effectiveDefaultType);
        const rowCheck = rawImportRowSchema.safeParse(normalized);
        if (!rowCheck.success) {
          invalidCount += 1;
          items.push({
            rowIndex,
            status: 'invalid',
            errors: rowCheck.error.issues.map((issue) => `${issue.path.join('.') || 'row'}: ${issue.message}`),
            moduleCode: normalized.moduleCode || undefined,
            stem: normalized.stem || undefined,
          });
          return;
        }

        const data = rowCheck.data;
        const errors: string[] = [];

        const mod = moduleByCode.get(data.moduleCode.toUpperCase());
        if (!mod) {
          errors.push(`Unknown module_code "${data.moduleCode}"`);
        }

        let chapterId: string | null = null;
        if (data.chapterSlug && mod) {
          const chap = chapterByModuleAndSlug.get(`${mod.id}:${data.chapterSlug.toLowerCase()}`);
          if (!chap) {
            errors.push(
              `Unknown chapter_slug "${data.chapterSlug}" for module "${data.moduleCode}"`
            );
          } else {
            chapterId = chap.id;
          }
        }

        const cleanedOptions = data.options.map((opt) => ({
          ...opt,
          optionText: stripTrailingOptionAnswerCue(opt.optionText) || opt.optionText.trim(),
        }));

        try {
          validateQuestionOptions(data.questionType, cleanedOptions);
        } catch (err) {
          if (err instanceof ScoringError) {
            errors.push(err.message);
          } else {
            throw err;
          }
        }

        const effectiveModelAnswer = data.questionType === 'QROC' ? data.modelAnswer.trim() : '';
        const effectiveKeywords =
          data.questionType === 'QROC'
            ? data.keywords.length > 0
              ? data.keywords
              : effectiveModelAnswer
                ? extractQrocKeywords(effectiveModelAnswer, data.stem)
                : []
            : [];
        let effectiveExplanation =
          data.questionType === 'QROC' &&
          !effectiveModelAnswer &&
          !data.explanation.includes('[answer_key_needs_verification]')
            ? data.explanation
              ? `[answer_key_needs_verification] ${data.explanation}`
              : '[answer_key_needs_verification] Corrigé type QROC à vérifier.'
            : data.explanation;

        if (questionRequiresDiagram(data.stem, cleanedOptions)) {
          effectiveExplanation = prependMissingDiagramMarker(effectiveExplanation);
        }

        if (errors.length > 0 || !mod) {
          invalidCount += 1;
          items.push({
            rowIndex,
            status: 'invalid',
            errors,
            moduleCode: data.moduleCode,
            chapterSlug: data.chapterSlug ?? null,
            questionType: data.questionType,
            scoringMode: data.scoringMode,
            language: data.language,
            stem: data.stem,
            modelAnswer: effectiveModelAnswer || undefined,
            keywords: effectiveKeywords.length > 0 ? effectiveKeywords : undefined,
            difficulty: data.difficulty,
          });
          return;
        }

        const contentHash = computeQuestionContentHash({
          moduleId: mod.id,
          questionType: data.questionType,
          language: data.language,
          stem: data.stem,
          modelAnswer: effectiveModelAnswer,
          options: cleanedOptions,
        });

        if (existingHashes.has(contentHash) || seenInBatch.has(contentHash)) {
          duplicateCount += 1;
          items.push({
            rowIndex,
            status: 'duplicate',
            duplicateReason: existingHashes.has(contentHash)
              ? 'existing_database'
              : 'duplicate_in_batch',
            errors: [
              existingHashes.has(contentHash)
                ? 'Duplicate of an existing question in the bank'
                : 'Duplicate of an earlier row in this import',
            ],
            moduleCode: mod.code,
            chapterSlug: data.chapterSlug ?? null,
            questionType: data.questionType,
            scoringMode: data.scoringMode,
            language: data.language,
            stem: data.stem,
            modelAnswer: effectiveModelAnswer || undefined,
            keywords: effectiveKeywords.length > 0 ? effectiveKeywords : undefined,
            difficulty: data.difficulty,
            contentHash,
            options: data.options,
          });
          return;
        }

        seenInBatch.add(contentHash);
        validCount += 1;

        items.push({
          rowIndex,
          status: 'valid',
          errors: [],
          moduleCode: mod.code,
          chapterSlug: data.chapterSlug ?? null,
          questionType: data.questionType,
          scoringMode: data.scoringMode,
          language: data.language,
          stem: data.stem,
          modelAnswer: effectiveModelAnswer || undefined,
          keywords: effectiveKeywords.length > 0 ? effectiveKeywords : undefined,
          difficulty: data.difficulty,
          sourceQuestionRef: data.sourceQuestionRef ?? null,
          sourcePage: data.sourcePage ?? null,
          contentHash,
          options: data.options,
        });

        validRows.push({
          rowIndex,
          moduleId: mod.id,
          moduleCode: mod.code,
          chapterId,
          chapterSlug: data.chapterSlug ?? null,
          questionType: data.questionType,
          scoringMode:
            data.questionType === 'QCS' || data.questionType === 'QROC' ? 'strict' : data.scoringMode,
          language: data.language,
          stem: data.stem,
          explanation: effectiveExplanation,
          modelAnswer: effectiveModelAnswer,
          keywords: effectiveKeywords,
          difficulty: data.difficulty,
          sourceQuestionRef: data.sourceQuestionRef ?? null,
          sourcePage: data.sourcePage ?? null,
          contentHash,
          options: cleanedOptions,
          raw: rawObj,
        });
      } catch (err) {
        invalidCount += 1;
        items.push({
          rowIndex,
          status: 'invalid',
          errors: [err instanceof Error ? err.message : 'Row validation error'],
        });
      }
    });

    return {
      format,
      sourceName,
      sourceUrl,
      licenseStatus,
      preview: {
        format,
        totalRows: rawRecords.length,
        validCount,
        duplicateCount,
        invalidCount,
        items,
      },
      validRows,
    };
  }

  async previewImport(
    input: unknown,
    options?: { defaultQuestionType?: QuestionType }
  ): Promise<ImportPreviewResult> {
    return (await this.parseAndValidate(input, options)).preview;
  }

  async commitImport(
    actorId: string,
    input: unknown,
    options?: { defaultQuestionType?: QuestionType }
  ): Promise<ImportCommitResult> {
    const { format, sourceName, sourceUrl, licenseStatus, preview, validRows } =
      await this.parseAndValidate(input, options);

    const jobId = `job-${crypto.randomUUID()}`;
    const importedQuestionIds: string[] = [];
    const nowIso = new Date().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      let sourceId: string | null = null;
      let documentId: string | null = null;

      if (sourceName?.trim() || sourceUrl?.trim()) {
        sourceId = `src-${crypto.randomUUID()}`;
        const label = sourceName?.trim() || `${format.toUpperCase()} Import ${nowIso.slice(0, 10)}`;
        await tx
          .insert(sources)
          .values({
            id: sourceId,
            name: label,
            sourceType: 'admin_upload',
            baseUrl: sourceUrl?.trim() || null,
            licenseStatus,
            isApproved: false,
          })
          .run();

        const payloadHash = crypto
          .createHash('sha256')
          .update(`${jobId}:${JSON.stringify(validRows.map((r) => r.contentHash))}`)
          .digest('hex');

        documentId = `doc-${crypto.randomUUID()}`;
        await tx
          .insert(documents)
          .values({
            id: documentId,
            sourceId,
            moduleId: validRows[0]?.moduleId ?? null,
            chapterId: validRows[0]?.chapterId ?? null,
            title: label,
            language: validRows[0]?.language ?? 'fr',
            sha256Hash: payloadHash,
            storageKey: `imports/${jobId}.${format}`,
            sourceUrl: sourceUrl?.trim() || null,
            pageCount: 0,
            licenseStatus,
            status: 'pending',
            uploadedBy: actorId,
          })
          .run();
      }

      await tx
        .insert(ingestionJobs)
        .values({
          id: jobId,
          sourceId,
          stage: 'stage',
          status: 'completed',
          summaryJson: JSON.stringify({
            format,
            totalRows: preview.totalRows,
            validCount: preview.validCount,
            duplicateCount: preview.duplicateCount,
            invalidCount: preview.invalidCount,
          }),
          createdBy: actorId,
          completedAt: nowIso,
        })
        .run();

      for (const row of validRows) {
        // Re-check DB duplicate inside write transaction before inserting
        const existsInDb = await tx
          .select({ id: questions.id })
          .from(questions)
          .where(eq(questions.contentHash, row.contentHash))
          .get();

        if (existsInDb) {
          continue;
        }

        const questionId = `q-${crypto.randomUUID()}`;

        // Enforce non-negotiable rule: imported questions NEVER auto-publish.
        await tx
          .insert(questions)
          .values({
            id: questionId,
            moduleId: row.moduleId,
            chapterId: row.chapterId,
            questionType: row.questionType,
            scoringMode:
              row.questionType === 'QCS' || row.questionType === 'QROC' ? 'strict' : row.scoringMode,
            language: row.language,
            stem: row.stem,
            explanation: row.explanation,
            modelAnswer: row.modelAnswer,
            keywordsJson: JSON.stringify(row.keywords),
            difficulty: row.difficulty,
            sourceDocumentId: documentId,
            sourcePage: row.sourcePage,
            sourceQuestionRef: row.sourceQuestionRef ?? `import:${format}:row-${row.rowIndex}`,
            contentHash: row.contentHash,
            status: 'in_review',
            version: 1,
            verifiedBy: null,
            verifiedAt: null,
            createdBy: actorId,
          })
          .run();

        for (const [idx, opt] of row.options.entries()) {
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
          .insert(ingestionItems)
          .values({
            id: `ingi-${crypto.randomUUID()}`,
            jobId,
            documentId,
            rawPayloadJson: JSON.stringify({
              rowIndex: row.rowIndex,
              questionId,
              contentHash: row.contentHash,
              raw: row.raw,
            }),
            reviewStatus: 'pending',
          })
          .run();

        importedQuestionIds.push(questionId);
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question.bulk_imported',
          targetType: 'ingestion_job',
          targetId: jobId,
          metadataJson: JSON.stringify({
            format,
            importedCount: importedQuestionIds.length,
            duplicateCount: preview.duplicateCount,
            invalidCount: preview.invalidCount,
            statusAssigned: 'in_review',
          }),
        })
        .run();
    });

    return {
      ...preview,
      jobId,
      importedCount: importedQuestionIds.length,
      importedQuestionIds,
      publishedCount: 0,
    };
  }
}
