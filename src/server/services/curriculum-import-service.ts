import crypto from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import {
  auditLog,
  chapters,
  curriculumImportBatches,
  decks,
  documents,
  examSets,
  examTemplates,
  goals,
  modules,
  questions,
  topicMastery,
  universities,
} from '../db/schema';
import {
  CurriculumError,
  isValidHttpUrl,
  resolveEffectiveSemesterStatus,
  semesterStatusToDisplayNumber,
  type SemesterStatus,
} from './curriculum-service';
import { parseCsvRecords } from './importer-service';
import { QuestionError } from './question-service';

export type CurriculumImportFormat = 'csv' | 'json';

export const curriculumImportRequestSchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z.string().min(1, 'Import content cannot be empty').max(2_000_000),
  sourceReference: z.string().trim().max(500).optional(),
  sourceUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .nullable()
    .refine((val) => !val || isValidHttpUrl(val), 'Source URL must start with http:// or https://'),
  universityId: z.string().trim().min(1).nullable().optional(),
});

export interface CurriculumImportPreviewItem {
  rowIndex: number;
  status: 'valid' | 'duplicate' | 'invalid';
  duplicateReason?: 'existing_database' | 'duplicate_in_batch';
  errors: string[];
  universityCode: string | null;
  studyYear: number | null;
  semester: number | null;
  semesterStatus?: SemesterStatus;
  moduleCode: string;
  officialCode: string | null;
  officialName: string;
  titleFr: string;
  titleAr: string;
  coefficient: number | null;
  chapterSlug: string | null;
  chapterTitle: string | null;
  subchapterSlug: string | null;
  subchapterTitle: string | null;
  sourceReference: string;
}

export interface CurriculumImportPreviewResult {
  format: CurriculumImportFormat;
  totalRows: number;
  validCount: number;
  duplicateCount: number;
  invalidCount: number;
  summary: {
    newModulesCount: number;
    newChaptersCount: number;
    newSubchaptersCount: number;
  };
  items: CurriculumImportPreviewItem[];
}

export interface CurriculumImportBatchDto {
  id: string;
  format: CurriculumImportFormat;
  sourceReference: string;
  sourceUrl: string | null;
  universityId: string | null;
  status: 'applied' | 'rolled_back';
  totalRows: number;
  createdModulesCount: number;
  createdChaptersCount: number;
  createdSubchaptersCount: number;
  createdBy: string | null;
  rolledBackBy: string | null;
  rolledBackAt: string | null;
  rollbackReason: string;
  createdAt: string;
}

export interface CurriculumImportApplyResult extends CurriculumImportPreviewResult {
  batch: CurriculumImportBatchDto;
}

interface NormalizedCurriculumRow {
  rowIndex: number;
  universityRaw: string;
  studyYearRaw: unknown;
  semesterRaw: unknown;
  semesterStatusRaw: string;
  semesterEvidenceNote: string;
  explicitModuleCode: string;
  officialCode: string | null;
  officialName: string;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficientRaw: unknown;
  sortOrderRaw: unknown;
  sourceReference: string;
  sourceUrl: string | null;
  chapterSlug: string | null;
  chapterOfficialCode: string | null;
  chapterTitleFr: string;
  chapterTitleAr: string;
  chapterSummaryFr: string;
  chapterSummaryAr: string;
  chapterSortOrderRaw: unknown;
  subchapterSlug: string | null;
  subchapterOfficialCode: string | null;
  subchapterTitleFr: string;
  subchapterTitleAr: string;
  subchapterSummaryFr: string;
  subchapterSummaryAr: string;
  subchapterSortOrderRaw: unknown;
}

interface ValidatedCurriculumRow {
  rowIndex: number;
  universityId: string | null;
  universityCode: string | null;
  studyYear: number;
  semester: number;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  moduleCode: string;
  moduleNaturalKey: string;
  officialCode: string | null;
  officialName: string;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number | null;
  sortOrder: number;
  sourceReference: string;
  sourceUrl: string | null;
  existingModuleId: string | null;
  chapter: {
    slug: string;
    officialCode: string | null;
    titleFr: string;
    titleAr: string;
    summaryFr: string;
    summaryAr: string;
    sortOrder: number;
    existingChapterId: string | null;
  } | null;
  subchapter: {
    slug: string;
    officialCode: string | null;
    titleFr: string;
    titleAr: string;
    summaryFr: string;
    summaryAr: string;
    sortOrder: number;
  } | null;
}

interface BatchManifest {
  createdModuleIds: string[];
  createdChapterIds: string[];
  createdSubchapterIds: string[];
}

function pickField(obj: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null && String(obj[key]).trim() !== '') {
      return obj[key];
    }
  }
  return undefined;
}

function slugifyAscii(raw: string, maxLen = 56): string {
  const normalized = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (normalized.length >= 2) {
    return normalized.slice(0, maxLen).replace(/-+$/g, '');
  }
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 8);
  return `item-${hash}`;
}

function makeDeterministicModuleCode(params: {
  universityCode: string | null;
  studyYear: number;
  semester: number;
  officialCode: string | null;
  titleSeed: string;
}): string {
  const uPart = (params.universityCode ?? 'NAT').replace(/[^A-Z0-9]+/gi, '').toUpperCase().slice(0, 10) || 'NAT';
  const baseSlug = params.officialCode
    ? params.officialCode.replace(/[^A-Z0-9]+/gi, '').toUpperCase().slice(0, 14)
    : slugifyAscii(params.titleSeed, 14).toUpperCase().replace(/[^A-Z0-9]/g, '');
  const hash = crypto
    .createHash('sha256')
    .update(
      `${uPart}|${params.studyYear}|${params.semester}|${params.officialCode ?? ''}|${params.titleSeed}`
    )
    .digest('hex')
    .slice(0, 5)
    .toUpperCase();
  return `${uPart}-Y${params.studyYear}S${params.semester}-${baseSlug || 'MOD'}-${hash}`.slice(0, 48);
}

function normalizeNaturalText(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

function normalizeRowObject(
  rawObj: Record<string, unknown>,
  rowIndex: number,
  defaults: { sourceReference?: string; sourceUrl?: string | null; universityRaw?: string }
): NormalizedCurriculumRow {
  const universityRaw = String(
    pickField(
      rawObj,
      'universityCode',
      'university_code',
      'universityId',
      'university_id',
      'university',
      'faculty'
    ) ??
      defaults.universityRaw ??
      ''
  ).trim();

  const studyYearRaw = pickField(rawObj, 'studyYear', 'study_year', 'year');
  const semesterRaw = pickField(rawObj, 'semester', 'sem');
  const semesterStatusRaw = String(
    pickField(rawObj, 'semesterStatus', 'semester_status') ?? ''
  )
    .trim()
    .toLowerCase();
  const semesterEvidenceNote = String(
    pickField(rawObj, 'semesterEvidenceNote', 'semester_evidence_note') ?? ''
  ).trim();
  const explicitModuleCode = String(
    pickField(rawObj, 'moduleCode', 'module_code', 'code') ?? ''
  )
    .trim()
    .toUpperCase();
  const officialCodeVal = pickField(rawObj, 'officialCode', 'official_code');
  const officialCode = officialCodeVal ? String(officialCodeVal).trim() : null;
  const officialName = String(
    pickField(rawObj, 'officialName', 'official_name', 'moduleName', 'module_name') ?? ''
  ).trim();
  const titleFr = String(pickField(rawObj, 'titleFr', 'title_fr') ?? '').trim();
  const titleAr = String(pickField(rawObj, 'titleAr', 'title_ar') ?? '').trim();
  const descriptionFr = String(
    pickField(rawObj, 'descriptionFr', 'description_fr') ?? ''
  ).trim();
  const descriptionAr = String(
    pickField(rawObj, 'descriptionAr', 'description_ar') ?? ''
  ).trim();
  const coefficientRaw = pickField(
    rawObj,
    'coefficient',
    'documentedCoefficient',
    'documented_coefficient',
    'coef'
  );
  const sortOrderRaw = pickField(rawObj, 'sortOrder', 'sort_order') ?? 0;

  const sourceReference = String(
    pickField(rawObj, 'sourceReference', 'source_reference', 'sourceDocument', 'source_document') ??
      defaults.sourceReference ??
      ''
  ).trim();
  const sourceUrlVal = pickField(rawObj, 'sourceUrl', 'source_url') ?? defaults.sourceUrl ?? null;
  const sourceUrl = sourceUrlVal ? String(sourceUrlVal).trim() : null;

  const chapterSlugVal = pickField(rawObj, 'chapterSlug', 'chapter_slug');
  const chapterOfficialCodeVal = pickField(
    rawObj,
    'chapterOfficialCode',
    'chapter_official_code'
  );
  const chapterTitleFr = String(
    pickField(rawObj, 'chapterTitleFr', 'chapter_title_fr', 'chapterName', 'chapter_name') ?? ''
  ).trim();
  const chapterTitleAr = String(
    pickField(rawObj, 'chapterTitleAr', 'chapter_title_ar') ?? ''
  ).trim();
  const chapterSummaryFr = String(
    pickField(rawObj, 'chapterSummaryFr', 'chapter_summary_fr') ?? ''
  ).trim();
  const chapterSummaryAr = String(
    pickField(rawObj, 'chapterSummaryAr', 'chapter_summary_ar') ?? ''
  ).trim();
  const chapterSortOrderRaw =
    pickField(rawObj, 'chapterSortOrder', 'chapter_sort_order') ?? 0;

  const chapterSlug = chapterSlugVal
    ? String(chapterSlugVal).trim().toLowerCase()
    : chapterTitleFr || chapterTitleAr
      ? slugifyAscii(chapterTitleFr || chapterTitleAr)
      : null;

  const subchapterSlugVal = pickField(rawObj, 'subchapterSlug', 'subchapter_slug');
  const subchapterOfficialCodeVal = pickField(
    rawObj,
    'subchapterOfficialCode',
    'subchapter_official_code'
  );
  const subchapterTitleFr = String(
    pickField(
      rawObj,
      'subchapterTitleFr',
      'subchapter_title_fr',
      'subchapterName',
      'subchapter_name'
    ) ?? ''
  ).trim();
  const subchapterTitleAr = String(
    pickField(rawObj, 'subchapterTitleAr', 'subchapter_title_ar') ?? ''
  ).trim();
  const subchapterSummaryFr = String(
    pickField(rawObj, 'subchapterSummaryFr', 'subchapter_summary_fr') ?? ''
  ).trim();
  const subchapterSummaryAr = String(
    pickField(rawObj, 'subchapterSummaryAr', 'subchapter_summary_ar') ?? ''
  ).trim();
  const subchapterSortOrderRaw =
    pickField(rawObj, 'subchapterSortOrder', 'subchapter_sort_order') ?? 0;

  const rawSubSlug = subchapterSlugVal
    ? String(subchapterSlugVal).trim().toLowerCase()
    : subchapterTitleFr || subchapterTitleAr
      ? slugifyAscii(subchapterTitleFr || subchapterTitleAr, 36)
      : null;

  const subchapterSlug = rawSubSlug
    ? chapterSlug && !subchapterSlugVal
      ? `${chapterSlug.slice(0, 24)}-${rawSubSlug}`.slice(0, 64).replace(/-+$/g, '')
      : rawSubSlug
    : null;

  return {
    rowIndex,
    universityRaw,
    studyYearRaw,
    semesterRaw,
    semesterStatusRaw,
    semesterEvidenceNote,
    explicitModuleCode,
    officialCode,
    officialName,
    titleFr,
    titleAr,
    descriptionFr,
    descriptionAr,
    coefficientRaw,
    sortOrderRaw,
    sourceReference,
    sourceUrl,
    chapterSlug,
    chapterOfficialCode: chapterOfficialCodeVal ? String(chapterOfficialCodeVal).trim() : null,
    chapterTitleFr,
    chapterTitleAr,
    chapterSummaryFr,
    chapterSummaryAr,
    chapterSortOrderRaw,
    subchapterSlug,
    subchapterOfficialCode: subchapterOfficialCodeVal
      ? String(subchapterOfficialCodeVal).trim()
      : null,
    subchapterTitleFr,
    subchapterTitleAr,
    subchapterSummaryFr,
    subchapterSummaryAr,
    subchapterSortOrderRaw,
  };
}

function flattenJsonPayload(
  rawJson: unknown,
  defaults: { sourceReference?: string; sourceUrl?: string | null; universityRaw?: string }
): NormalizedCurriculumRow[] {
  const rows: NormalizedCurriculumRow[] = [];
  let rowIndex = 1;

  if (Array.isArray(rawJson)) {
    for (const item of rawJson) {
      const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      rows.push(normalizeRowObject(obj, rowIndex++, defaults));
    }
    return rows;
  }

  if (!rawJson || typeof rawJson !== 'object') {
    throw new CurriculumError(
      'JSON curriculum payload must be an array of rows or an object with "modules" or "rows"',
      400
    );
  }

  const root = rawJson as Record<string, unknown>;
  const rootDefaults = {
    sourceReference:
      typeof root.sourceReference === 'string' && root.sourceReference.trim()
        ? root.sourceReference.trim()
        : defaults.sourceReference,
    sourceUrl:
      typeof root.sourceUrl === 'string' && root.sourceUrl.trim()
        ? root.sourceUrl.trim()
        : defaults.sourceUrl,
    universityRaw:
      typeof root.universityCode === 'string' && root.universityCode.trim()
        ? root.universityCode.trim()
        : typeof root.universityId === 'string' && root.universityId.trim()
          ? root.universityId.trim()
          : defaults.universityRaw,
  };

  if (Array.isArray(root.rows)) {
    for (const item of root.rows) {
      const obj = item && typeof item === 'object' ? (item as Record<string, unknown>) : {};
      rows.push(normalizeRowObject(obj, rowIndex++, rootDefaults));
    }
    return rows;
  }

  if (!Array.isArray(root.modules)) {
    throw new CurriculumError(
      'JSON curriculum object must contain a non-empty "modules" or "rows" array',
      400
    );
  }

  for (const rawMod of root.modules) {
    if (!rawMod || typeof rawMod !== 'object') {
      rows.push(normalizeRowObject({}, rowIndex++, rootDefaults));
      continue;
    }
    const mod = rawMod as Record<string, unknown>;
    const modChapters = Array.isArray(mod.chapters) ? mod.chapters : [];

    const modBase: Record<string, unknown> = {
      universityCode: pickField(
        mod,
        'universityCode',
        'university_code',
        'universityId',
        'university_id'
      ),
      studyYear: pickField(mod, 'studyYear', 'study_year', 'year'),
      semester: pickField(mod, 'semester', 'sem'),
      semesterStatus: pickField(mod, 'semesterStatus', 'semester_status'),
      semesterEvidenceNote: pickField(mod, 'semesterEvidenceNote', 'semester_evidence_note'),
      moduleCode: pickField(mod, 'moduleCode', 'module_code', 'code'),
      officialCode: pickField(mod, 'officialCode', 'official_code'),
      officialName: pickField(mod, 'officialName', 'official_name'),
      titleFr: pickField(mod, 'titleFr', 'title_fr'),
      titleAr: pickField(mod, 'titleAr', 'title_ar'),
      descriptionFr: pickField(mod, 'descriptionFr', 'description_fr'),
      descriptionAr: pickField(mod, 'descriptionAr', 'description_ar'),
      coefficient: pickField(
        mod,
        'coefficient',
        'documentedCoefficient',
        'documented_coefficient'
      ),
      sortOrder: pickField(mod, 'sortOrder', 'sort_order'),
      sourceReference: pickField(mod, 'sourceReference', 'source_reference'),
      sourceUrl: pickField(mod, 'sourceUrl', 'source_url'),
    };

    if (modChapters.length === 0) {
      rows.push(normalizeRowObject(modBase, rowIndex++, rootDefaults));
      continue;
    }

    for (const rawChap of modChapters) {
      if (!rawChap || typeof rawChap !== 'object') {
        rows.push(normalizeRowObject(modBase, rowIndex++, rootDefaults));
        continue;
      }
      const chap = rawChap as Record<string, unknown>;
      const subchapters = Array.isArray(chap.subchapters) ? chap.subchapters : [];
      const chapBase: Record<string, unknown> = {
        ...modBase,
        chapterSlug: pickField(chap, 'slug', 'chapterSlug', 'chapter_slug'),
        chapterOfficialCode: pickField(chap, 'officialCode', 'official_code'),
        chapterTitleFr: pickField(chap, 'titleFr', 'title_fr'),
        chapterTitleAr: pickField(chap, 'titleAr', 'title_ar'),
        chapterSummaryFr: pickField(chap, 'summaryFr', 'summary_fr'),
        chapterSummaryAr: pickField(chap, 'summaryAr', 'summary_ar'),
        chapterSortOrder: pickField(chap, 'sortOrder', 'sort_order') ?? 0,
        sourceReference:
          pickField(chap, 'sourceReference', 'source_reference') ?? modBase.sourceReference,
      };

      if (subchapters.length === 0) {
        rows.push(normalizeRowObject(chapBase, rowIndex++, rootDefaults));
        continue;
      }

      for (const rawSub of subchapters) {
        const sub =
          rawSub && typeof rawSub === 'object' ? (rawSub as Record<string, unknown>) : {};
        rows.push(
          normalizeRowObject(
            {
              ...chapBase,
              subchapterSlug: pickField(sub, 'slug', 'subchapterSlug', 'subchapter_slug'),
              subchapterOfficialCode: pickField(sub, 'officialCode', 'official_code'),
              subchapterTitleFr: pickField(sub, 'titleFr', 'title_fr'),
              subchapterTitleAr: pickField(sub, 'titleAr', 'title_ar'),
              subchapterSummaryFr: pickField(sub, 'summaryFr', 'summary_fr'),
              subchapterSummaryAr: pickField(sub, 'summaryAr', 'summary_ar'),
              subchapterSortOrder: pickField(sub, 'sortOrder', 'sort_order') ?? 0,
              sourceReference:
                pickField(sub, 'sourceReference', 'source_reference') ?? chapBase.sourceReference,
            },
            rowIndex++,
            rootDefaults
          )
        );
      }
    }
  }

  return rows;
}

export class CurriculumImportService {
  private readonly db: AppDatabase;

  constructor(private readonly conn: DatabaseConnection) {
    this.db = conn.db;
  }

  private async parseAndValidate(input: unknown): Promise<{
    format: CurriculumImportFormat;
    batchSourceReference: string;
    batchSourceUrl: string | null;
    batchUniversityId: string | null;
    preview: CurriculumImportPreviewResult;
    validRows: ValidatedCurriculumRow[];
  }> {
    const parsedReq = curriculumImportRequestSchema.safeParse(input);
    if (!parsedReq.success) {
      throw new CurriculumError(
        parsedReq.error.issues[0]?.message ?? 'Invalid curriculum import request',
        400
      );
    }

    const { format, content, sourceReference, sourceUrl, universityId } = parsedReq.data;

    const univList = await this.db.select().from(universities).all();
    const univById = new Map(univList.map((u) => [u.id, u]));
    const univByCode = new Map(univList.map((u) => [u.code.toUpperCase(), u]));

    let defaultUniversityCode: string | undefined;
    if (universityId) {
      const foundUniv = univById.get(universityId);
      if (!foundUniv) {
        throw new CurriculumError('Selected default university not found', 404);
      }
      defaultUniversityCode = foundUniv.code;
    }

    let normalizedRows: NormalizedCurriculumRow[] = [];
    if (format === 'csv') {
      let csvRows: Array<Record<string, string>>;
      try {
        csvRows = parseCsvRecords(content);
      } catch (err) {
        if (err instanceof QuestionError) {
          throw new CurriculumError(err.message, err.statusCode);
        }
        throw err;
      }
      normalizedRows = csvRows.map((rec, i) =>
        normalizeRowObject(rec, i + 1, {
          sourceReference,
          sourceUrl: sourceUrl ?? null,
          universityRaw: defaultUniversityCode,
        })
      );
    } else {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(content);
      } catch {
        throw new CurriculumError('Malformed JSON curriculum import content', 400);
      }
      normalizedRows = flattenJsonPayload(parsedJson, {
        sourceReference,
        sourceUrl: sourceUrl ?? null,
        universityRaw: defaultUniversityCode,
      });
    }

    if (normalizedRows.length === 0) {
      throw new CurriculumError('Curriculum import contains zero rows', 400);
    }

    // Load existing non-demo modules & chapters to prevent collisions and enable additive chapter/subchapter imports
    const dbModules = await this.db.select().from(modules).all();
    const nonDemoModules = dbModules.filter((m) => !m.isDemoSeed);
    const dbModuleByCode = new Map(dbModules.map((m) => [m.code.toUpperCase(), m]));
    const nonDemoModuleByNaturalKey = new Map<string, typeof modules.$inferSelect>();
    for (const m of nonDemoModules) {
      const titleBasis = m.officialName || m.titleFr || m.titleAr;
      const semStatus = resolveEffectiveSemesterStatus(m.semesterStatus, m.semester);
      const natKey = `${m.universityId ?? 'COMMON'}:${m.studyYear}:${semStatus}:${normalizeNaturalText(
        m.officialCode || titleBasis
      )}`;
      nonDemoModuleByNaturalKey.set(natKey, m);
    }

    const dbChapters = await this.db.select().from(chapters).all();
    const dbChapterByModuleAndSlug = new Map(
      dbChapters.map((c) => [`${c.moduleId}:${c.slug.toLowerCase()}`, c])
    );

    const seenModulesInBatch = new Map<
      string,
      { studyYear: number; semester: number; semesterStatus: SemesterStatus; universityId: string | null; coefficient: number | null; officialName: string }
    >();
    const seenModuleOnlyRowsInBatch = new Set<string>();
    const seenChaptersInBatch = new Set<string>();
    const seenSubchaptersInBatch = new Set<string>();

    const newModuleCodes = new Set<string>();
    const newChapterKeys = new Set<string>();
    const newSubchapterKeys = new Set<string>();

    const items: CurriculumImportPreviewItem[] = [];
    const validRows: ValidatedCurriculumRow[] = [];

    let validCount = 0;
    let duplicateCount = 0;
    let invalidCount = 0;

    for (const row of normalizedRows) {
      const errors: string[] = [];

      // University resolution
      let resolvedUnivId: string | null = null;
      let resolvedUnivCode: string | null = null;
      const uRaw = row.universityRaw.trim();
      if (
        uRaw &&
        !['COMMON_CORE', 'COMMON', 'NATIONAL', 'TRONC_COMMUN', 'NONE'].includes(
          uRaw.toUpperCase()
        )
      ) {
        const match = univById.get(uRaw) ?? univByCode.get(uRaw.toUpperCase());
        if (!match) {
          errors.push(`Unknown university "${uRaw}"`);
        } else {
          resolvedUnivId = match.id;
          resolvedUnivCode = match.code;
        }
      }

      // Academic year & semester
      const studyYear = Number(row.studyYearRaw);
      if (!Number.isInteger(studyYear) || studyYear < 1 || studyYear > 6) {
        errors.push('studyYear must be an integer between 1 and 6');
      }
      let semester = Number(row.semesterRaw);
      let semesterStatus: SemesterStatus = 'unconfirmed';
      if (row.semesterStatusRaw) {
        if (!['s1', 's2', 'annual', 'unconfirmed'].includes(row.semesterStatusRaw)) {
          errors.push('semesterStatus must be s1, s2, annual, or unconfirmed');
        } else {
          semesterStatus = row.semesterStatusRaw as SemesterStatus;
          if (semesterStatus === 's1') semester = 1;
          else if (semesterStatus === 's2') semester = 2;
          else semester = 1;
          if (
            semesterStatus === 'annual' &&
            !row.semesterEvidenceNote.trim() &&
            !row.sourceReference.trim()
          ) {
            errors.push('Authoritative evidence is required before marking semesterStatus as annual');
          }
        }
      } else {
        if (semester !== 1 && semester !== 2) {
          errors.push('semester must be 1 or 2');
        } else {
          semesterStatus = semester === 2 ? 's2' : 's1';
        }
      }

      // Module naming
      const hasModuleTitle =
        row.officialName.length >= 2 || row.titleFr.length >= 2 || row.titleAr.length >= 2;
      if (!hasModuleTitle) {
        errors.push(
          'At least one verified module name (officialName, titleFr, or titleAr) is required'
        );
      }

      // Source reference & URL
      if (!row.sourceReference.trim()) {
        errors.push('sourceReference is required for official curriculum provenance');
      }
      if (row.sourceUrl && !isValidHttpUrl(row.sourceUrl)) {
        errors.push('sourceUrl must start with http:// or https://');
      }

      // Nullable coefficient
      let parsedCoefficient: number | null = null;
      if (
        row.coefficientRaw !== undefined &&
        row.coefficientRaw !== null &&
        String(row.coefficientRaw).trim() !== ''
      ) {
        const num = Number(row.coefficientRaw);
        if (!Number.isFinite(num) || num < 0.5 || num > 10) {
          errors.push('coefficient must be between 0.5 and 10 when provided');
        } else {
          parsedCoefficient = num;
        }
      }

      const sortOrder = Number.isInteger(Number(row.sortOrderRaw))
        ? Math.max(0, Math.min(999, Number(row.sortOrderRaw)))
        : 0;

      // Module code validation/generation
      const titleSeed = row.officialName || row.titleFr || row.titleAr || 'MODULE';
      let moduleCode = row.explicitModuleCode;
      if (moduleCode) {
        if (!/^[A-Z0-9-]+$/.test(moduleCode) || moduleCode.length < 2 || moduleCode.length > 48) {
          errors.push('moduleCode must be 2–48 uppercase alphanumeric characters or hyphens');
        }
      } else if (Number.isInteger(studyYear) && (semester === 1 || semester === 2)) {
        moduleCode = makeDeterministicModuleCode({
          universityCode: resolvedUnivCode,
          studyYear,
          semester,
          officialCode: row.officialCode,
          titleSeed,
        });
      }

      // Chapter & Subchapter validation
      const hasChapterInput = Boolean(
        row.chapterSlug || row.chapterTitleFr || row.chapterTitleAr
      );
      const hasSubchapterInput = Boolean(
        row.subchapterSlug || row.subchapterTitleFr || row.subchapterTitleAr
      );

      if (hasSubchapterInput && !hasChapterInput) {
        errors.push('Subchapter cannot be imported without a parent chapter on the same row');
      }
      if (hasChapterInput && row.chapterTitleFr.length < 2 && row.chapterTitleAr.length < 2) {
        errors.push('Chapter requires at least one verified title (titleFr or titleAr)');
      }
      if (
        row.chapterSlug &&
        (!/^[a-z0-9-]+$/.test(row.chapterSlug) || row.chapterSlug.length < 2)
      ) {
        errors.push('chapterSlug must be lowercase alphanumeric with hyphens');
      }
      if (
        hasSubchapterInput &&
        row.subchapterTitleFr.length < 2 &&
        row.subchapterTitleAr.length < 2
      ) {
        errors.push('Subchapter requires at least one verified title (titleFr or titleAr)');
      }
      if (
        row.subchapterSlug &&
        (!/^[a-z0-9-]+$/.test(row.subchapterSlug) || row.subchapterSlug.length < 2)
      ) {
        errors.push('subchapterSlug must be lowercase alphanumeric with hyphens');
      }

      // Ensure explicit moduleCode never points to a demo seed module
      const codeMatch = moduleCode ? dbModuleByCode.get(moduleCode.toUpperCase()) : undefined;
      if (codeMatch && codeMatch.isDemoSeed) {
        errors.push(
          `Module code "${moduleCode}" is reserved by a synthetic DEMO module and cannot be overwritten`
        );
      }

      if (errors.length > 0) {
        invalidCount += 1;
        items.push({
          rowIndex: row.rowIndex,
          status: 'invalid',
          errors,
          universityCode: resolvedUnivCode,
          studyYear: Number.isInteger(studyYear) ? studyYear : null,
          semester: semester === 1 || semester === 2 ? semester : null,
          moduleCode: moduleCode || '',
          officialCode: row.officialCode,
          officialName: row.officialName,
          titleFr: row.titleFr,
          titleAr: row.titleAr,
          coefficient: parsedCoefficient,
          chapterSlug: row.chapterSlug,
          chapterTitle: row.chapterTitleFr || row.chapterTitleAr || null,
          subchapterSlug: row.subchapterSlug,
          subchapterTitle: row.subchapterTitleFr || row.subchapterTitleAr || null,
          sourceReference: row.sourceReference,
        });
        continue;
      }

      const naturalKey = `${resolvedUnivId ?? 'COMMON'}:${studyYear}:${semesterStatus}:${normalizeNaturalText(
        row.officialCode || titleSeed
      )}`;

      const existingModule =
        (codeMatch && !codeMatch.isDemoSeed ? codeMatch : undefined) ??
        nonDemoModuleByNaturalKey.get(naturalKey) ??
        null;

      // Consistency check against earlier batch entries for the same moduleCode
      const priorBatchMod = seenModulesInBatch.get(moduleCode);
      if (priorBatchMod) {
        const conflictMsgs: string[] = [];
        if (priorBatchMod.studyYear !== studyYear) conflictMsgs.push('studyYear conflicts with earlier row for this module');
        if (priorBatchMod.semesterStatus !== semesterStatus) conflictMsgs.push('semester conflicts with earlier row for this module');
        if (priorBatchMod.universityId !== resolvedUnivId) conflictMsgs.push('university conflicts with earlier row for this module');
        if (priorBatchMod.coefficient !== parsedCoefficient) conflictMsgs.push('coefficient conflicts with earlier row for this module');
        if (conflictMsgs.length > 0) {
          invalidCount += 1;
          items.push({
            rowIndex: row.rowIndex,
            status: 'invalid',
            errors: conflictMsgs,
            universityCode: resolvedUnivCode,
            studyYear,
            semester,
            moduleCode,
            officialCode: row.officialCode,
            officialName: row.officialName,
            titleFr: row.titleFr,
            titleAr: row.titleAr,
            coefficient: parsedCoefficient,
            chapterSlug: row.chapterSlug,
            chapterTitle: row.chapterTitleFr || row.chapterTitleAr || null,
            subchapterSlug: row.subchapterSlug,
            subchapterTitle: row.subchapterTitleFr || row.subchapterTitleAr || null,
            sourceReference: row.sourceReference,
          });
          continue;
        }
      }

      // Check duplicates at target entity granularity
      let duplicateReason: 'existing_database' | 'duplicate_in_batch' | undefined;
      let duplicateMessage = '';

      if (!hasChapterInput) {
        if (existingModule) {
          duplicateReason = 'existing_database';
          duplicateMessage = `Module "${moduleCode}" already exists in database`;
        } else if (seenModuleOnlyRowsInBatch.has(moduleCode) || priorBatchMod) {
          duplicateReason = 'duplicate_in_batch';
          duplicateMessage = `Module "${moduleCode}" already declared in an earlier row`;
        }
      } else if (hasChapterInput && !hasSubchapterInput) {
        const existingChap = existingModule
          ? dbChapterByModuleAndSlug.get(`${existingModule.id}:${row.chapterSlug!}`)
          : undefined;
        const batchChapKey = `${moduleCode}:${row.chapterSlug!}`;
        if (existingChap) {
          duplicateReason = 'existing_database';
          duplicateMessage = `Chapter "${row.chapterSlug}" already exists in module "${moduleCode}"`;
        } else if (seenChaptersInBatch.has(batchChapKey)) {
          duplicateReason = 'duplicate_in_batch';
          duplicateMessage = `Chapter "${row.chapterSlug}" is duplicated in this batch`;
        }
      } else if (hasChapterInput && hasSubchapterInput) {
        const existingSub = existingModule
          ? dbChapterByModuleAndSlug.get(`${existingModule.id}:${row.subchapterSlug!}`)
          : undefined;
        const batchSubKey = `${moduleCode}:${row.chapterSlug!}:${row.subchapterSlug!}`;
        if (existingSub) {
          duplicateReason = 'existing_database';
          duplicateMessage = `Subchapter "${row.subchapterSlug}" already exists in module "${moduleCode}"`;
        } else if (seenSubchaptersInBatch.has(batchSubKey)) {
          duplicateReason = 'duplicate_in_batch';
          duplicateMessage = `Subchapter "${row.subchapterSlug}" is duplicated in this batch`;
        }
      }

      if (duplicateReason) {
        duplicateCount += 1;
        items.push({
          rowIndex: row.rowIndex,
          status: 'duplicate',
          duplicateReason,
          errors: [duplicateMessage],
          universityCode: resolvedUnivCode,
          studyYear,
          semester,
          moduleCode,
          officialCode: row.officialCode,
          officialName: row.officialName,
          titleFr: row.titleFr,
          titleAr: row.titleAr,
          coefficient: parsedCoefficient,
          chapterSlug: row.chapterSlug,
          chapterTitle: row.chapterTitleFr || row.chapterTitleAr || null,
          subchapterSlug: row.subchapterSlug,
          subchapterTitle: row.subchapterTitleFr || row.subchapterTitleAr || null,
          sourceReference: row.sourceReference,
        });
        continue;
      }

      // Record valid entry & update batch tracking
      seenModulesInBatch.set(moduleCode, {
        studyYear,
        semester,
        semesterStatus,
        universityId: resolvedUnivId,
        coefficient: parsedCoefficient,
        officialName: row.officialName,
      });
      if (!existingModule) {
        newModuleCodes.add(moduleCode);
      }
      if (!hasChapterInput) {
        seenModuleOnlyRowsInBatch.add(moduleCode);
      }

      const existingChapForRow =
        hasChapterInput && existingModule
          ? dbChapterByModuleAndSlug.get(`${existingModule.id}:${row.chapterSlug!}`) ?? null
          : null;

      if (hasChapterInput && row.chapterSlug) {
        const chapKey = `${moduleCode}:${row.chapterSlug}`;
        if (!existingChapForRow && !seenChaptersInBatch.has(chapKey)) {
          newChapterKeys.add(chapKey);
        }
        if (!hasSubchapterInput) {
          seenChaptersInBatch.add(chapKey);
        } else {
          // Parent chapter becomes known if created alongside a subchapter
          seenChaptersInBatch.add(chapKey);
        }
      }

      if (hasChapterInput && hasSubchapterInput && row.chapterSlug && row.subchapterSlug) {
        const subKey = `${moduleCode}:${row.chapterSlug}:${row.subchapterSlug}`;
        seenSubchaptersInBatch.add(subKey);
        newSubchapterKeys.add(subKey);
      }

      validCount += 1;
      items.push({
        rowIndex: row.rowIndex,
        status: 'valid',
        errors: [],
        universityCode: resolvedUnivCode,
        studyYear,
        semester: semesterStatusToDisplayNumber(semesterStatus),
        semesterStatus,
        moduleCode,
        officialCode: row.officialCode,
        officialName: row.officialName,
        titleFr: row.titleFr,
        titleAr: row.titleAr,
        coefficient: parsedCoefficient,
        chapterSlug: row.chapterSlug,
        chapterTitle: row.chapterTitleFr || row.chapterTitleAr || null,
        subchapterSlug: row.subchapterSlug,
        subchapterTitle: row.subchapterTitleFr || row.subchapterTitleAr || null,
        sourceReference: row.sourceReference,
      });

      const chapSort = Number.isInteger(Number(row.chapterSortOrderRaw))
        ? Math.max(0, Math.min(999, Number(row.chapterSortOrderRaw)))
        : 0;
      const subSort = Number.isInteger(Number(row.subchapterSortOrderRaw))
        ? Math.max(0, Math.min(999, Number(row.subchapterSortOrderRaw)))
        : 0;

      validRows.push({
        rowIndex: row.rowIndex,
        universityId: resolvedUnivId,
        universityCode: resolvedUnivCode,
        studyYear,
        semester,
        semesterStatus,
        semesterEvidenceNote: row.semesterEvidenceNote,
        moduleCode,
        moduleNaturalKey: naturalKey,
        officialCode: row.officialCode,
        officialName: row.officialName,
        titleFr: row.titleFr,
        titleAr: row.titleAr,
        descriptionFr: row.descriptionFr,
        descriptionAr: row.descriptionAr,
        coefficient: parsedCoefficient,
        sortOrder,
        sourceReference: row.sourceReference,
        sourceUrl: row.sourceUrl,
        existingModuleId: existingModule?.id ?? null,
        chapter:
          hasChapterInput && row.chapterSlug
            ? {
                slug: row.chapterSlug,
                officialCode: row.chapterOfficialCode,
                titleFr: row.chapterTitleFr,
                titleAr: row.chapterTitleAr,
                summaryFr: row.chapterSummaryFr,
                summaryAr: row.chapterSummaryAr,
                sortOrder: chapSort,
                existingChapterId: existingChapForRow?.id ?? null,
              }
            : null,
        subchapter:
          hasChapterInput && hasSubchapterInput && row.subchapterSlug
            ? {
                slug: row.subchapterSlug,
                officialCode: row.subchapterOfficialCode,
                titleFr: row.subchapterTitleFr,
                titleAr: row.subchapterTitleAr,
                summaryFr: row.subchapterSummaryFr,
                summaryAr: row.subchapterSummaryAr,
                sortOrder: subSort,
              }
            : null,
      });
    }

    return {
      format,
      batchSourceReference:
        sourceReference?.trim() || validRows[0]?.sourceReference || '',
      batchSourceUrl: sourceUrl ?? validRows[0]?.sourceUrl ?? null,
      batchUniversityId: universityId ?? null,
      preview: {
        format,
        totalRows: normalizedRows.length,
        validCount,
        duplicateCount,
        invalidCount,
        summary: {
          newModulesCount: newModuleCodes.size,
          newChaptersCount: newChapterKeys.size,
          newSubchaptersCount: newSubchapterKeys.size,
        },
        items,
      },
      validRows,
    };
  }

  async previewImport(input: unknown): Promise<CurriculumImportPreviewResult> {
    return (await this.parseAndValidate(input)).preview;
  }

  async applyImport(actorId: string, input: unknown): Promise<CurriculumImportApplyResult> {
    const {
      format,
      batchSourceReference,
      batchSourceUrl,
      batchUniversityId,
      preview,
      validRows,
    } = await this.parseAndValidate(input);

    if (validRows.length === 0) {
      throw new CurriculumError(
        'No valid new curriculum rows to apply (check validation errors or duplicates)',
        400
      );
    }

    const batchId = `cimp-${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const manifest: BatchManifest = {
      createdModuleIds: [],
      createdChapterIds: [],
      createdSubchapterIds: [],
    };

    const resolvedModuleIds = new Map<string, string>();
    const resolvedChapterIds = new Map<string, string>();

    await this.conn.runWriteTransaction(async (tx) => {
      await tx
        .insert(curriculumImportBatches)
        .values({
          id: batchId,
          format,
          sourceReference: batchSourceReference,
          sourceUrl: batchSourceUrl,
          universityId: batchUniversityId,
          status: 'applied',
          totalRows: preview.totalRows,
          createdModulesCount: 0,
          createdChaptersCount: 0,
          createdSubchaptersCount: 0,
          manifestJson: '{}',
          createdBy: actorId,
          createdAt: nowIso,
        })
        .run();

      for (const row of validRows) {
        let moduleId = resolvedModuleIds.get(row.moduleCode) ?? row.existingModuleId;
        if (!moduleId) {
          const dbCheck = await tx
            .select({ id: modules.id })
            .from(modules)
            .where(eq(modules.code, row.moduleCode))
            .get();
          if (dbCheck) {
            moduleId = dbCheck.id;
          } else {
            moduleId = `mod-${crypto.randomUUID().slice(0, 8)}`;
            // Imported curriculum entries ALWAYS start in_review + inactive until verified/approved by admin
            await tx
              .insert(modules)
              .values({
                id: moduleId,
                code: row.moduleCode,
                officialName: row.officialName,
                officialCode: row.officialCode,
                studyYear: row.studyYear,
                semester: row.semester,
                semesterStatus: row.semesterStatus,
                semesterEvidenceNote: row.semesterEvidenceNote,
                universityId: row.universityId,
                titleFr: row.titleFr,
                titleAr: row.titleAr,
                descriptionFr: row.descriptionFr,
                descriptionAr: row.descriptionAr,
                coefficient: row.coefficient ?? 0,
                documentedCoefficient: row.coefficient,
                sortOrder: row.sortOrder,
                sourceReference: row.sourceReference,
                sourceUrl: row.sourceUrl,
                verificationStatus: 'in_review',
                importBatchId: batchId,
                isDemoSeed: false,
                isActive: false,
                createdAt: nowIso,
                updatedAt: nowIso,
              })
              .run();
            manifest.createdModuleIds.push(moduleId);
          }
          resolvedModuleIds.set(row.moduleCode, moduleId);
        }

        if (row.chapter) {
          const chapMapKey = `${moduleId}:${row.chapter.slug}`;
          let chapterId =
            resolvedChapterIds.get(chapMapKey) ?? row.chapter.existingChapterId;

          if (!chapterId) {
            chapterId = `chap-${crypto.randomUUID().slice(0, 8)}`;
            await tx
              .insert(chapters)
              .values({
                id: chapterId,
                moduleId,
                parentChapterId: null,
                slug: row.chapter.slug,
                officialCode: row.chapter.officialCode,
                titleFr: row.chapter.titleFr,
                titleAr: row.chapter.titleAr,
                summaryFr: row.chapter.summaryFr,
                summaryAr: row.chapter.summaryAr,
                sortOrder: row.chapter.sortOrder,
                sourceReference: row.sourceReference,
                verificationStatus: 'in_review',
                importBatchId: batchId,
                isDemoSeed: false,
                isActive: false,
                createdAt: nowIso,
                updatedAt: nowIso,
              })
              .run();
            manifest.createdChapterIds.push(chapterId);
            resolvedChapterIds.set(chapMapKey, chapterId);
          }

          if (row.subchapter) {
            const subId = `chap-${crypto.randomUUID().slice(0, 8)}`;
            let finalSubSlug = row.subchapter.slug;
            const takenSlugs = new Set(
              (
                await tx
                  .select({ slug: chapters.slug })
                  .from(chapters)
                  .where(eq(chapters.moduleId, moduleId))
                  .all()
              ).map((c) => c.slug)
            );
            if (takenSlugs.has(finalSubSlug)) {
              finalSubSlug = `${row.chapter.slug.slice(0, 20)}-${row.subchapter.slug}`.slice(0, 64);
              let suffix = 2;
              while (takenSlugs.has(finalSubSlug)) {
                finalSubSlug = `${row.chapter.slug.slice(0, 16)}-${row.subchapter.slug.slice(0, 38)}-${suffix}`.slice(0, 64);
                suffix += 1;
              }
            }
            await tx
              .insert(chapters)
              .values({
                id: subId,
                moduleId,
                parentChapterId: chapterId,
                slug: finalSubSlug,
                officialCode: row.subchapter.officialCode,
                titleFr: row.subchapter.titleFr,
                titleAr: row.subchapter.titleAr,
                summaryFr: row.subchapter.summaryFr,
                summaryAr: row.subchapter.summaryAr,
                sortOrder: row.subchapter.sortOrder,
                sourceReference: row.sourceReference,
                verificationStatus: 'in_review',
                importBatchId: batchId,
                isDemoSeed: false,
                isActive: false,
                createdAt: nowIso,
                updatedAt: nowIso,
              })
              .run();
            manifest.createdSubchapterIds.push(subId);
          }
        }
      }

      await tx
        .update(curriculumImportBatches)
        .set({
          createdModulesCount: manifest.createdModuleIds.length,
          createdChaptersCount: manifest.createdChapterIds.length,
          createdSubchaptersCount: manifest.createdSubchapterIds.length,
          manifestJson: JSON.stringify(manifest),
        })
        .where(eq(curriculumImportBatches.id, batchId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum.import_applied',
          targetType: 'curriculum_import_batch',
          targetId: batchId,
          metadataJson: JSON.stringify({
            format,
            sourceReference: batchSourceReference,
            createdModulesCount: manifest.createdModuleIds.length,
            createdChaptersCount: manifest.createdChapterIds.length,
            createdSubchaptersCount: manifest.createdSubchapterIds.length,
          }),
        })
        .run();
    });

    const batch = (await this.listImportBatches()).find((b) => b.id === batchId)!;
    return {
      ...preview,
      batch,
    };
  }

  async listImportBatches(): Promise<CurriculumImportBatchDto[]> {
    const rows = await this.db
      .select()
      .from(curriculumImportBatches)
      .orderBy(desc(curriculumImportBatches.createdAt))
      .all();

    return rows.map((b) => ({
      id: b.id,
      format: b.format as CurriculumImportFormat,
      sourceReference: b.sourceReference,
      sourceUrl: b.sourceUrl ?? null,
      universityId: b.universityId ?? null,
      status: b.status as 'applied' | 'rolled_back',
      totalRows: b.totalRows,
      createdModulesCount: b.createdModulesCount,
      createdChaptersCount: b.createdChaptersCount,
      createdSubchaptersCount: b.createdSubchaptersCount,
      createdBy: b.createdBy ?? null,
      rolledBackBy: b.rolledBackBy ?? null,
      rolledBackAt: b.rolledBackAt ?? null,
      rollbackReason: b.rollbackReason,
      createdAt: b.createdAt,
    }));
  }

  async approveImportBatch(
    actorId: string,
    batchId: string,
    note?: string
  ): Promise<{
    batch: CurriculumImportBatchDto;
    approvedModulesCount: number;
    approvedChaptersCount: number;
  }> {
    const batch = await this.db
      .select()
      .from(curriculumImportBatches)
      .where(eq(curriculumImportBatches.id, batchId))
      .get();
    if (!batch) {
      throw new CurriculumError('Curriculum import batch not found', 404);
    }
    if (batch.status === 'rolled_back') {
      throw new CurriculumError('Cannot approve a rolled-back import batch', 409);
    }

    const nowIso = new Date().toISOString();
    let approvedModulesCount = 0;
    let approvedChaptersCount = 0;

    await this.conn.runWriteTransaction(async (tx) => {
      const batchMods = (
        await tx
          .select()
          .from(modules)
          .where(eq(modules.importBatchId, batchId))
          .all()
      ).filter((m) => !m.isDemoSeed);

      for (const m of batchMods) {
        if (!m.sourceReference.trim() && !m.sourceDocumentId) {
          throw new CurriculumError(
            `Module "${m.code}" lacks a documented source reference`,
            400
          );
        }
        await tx
          .update(modules)
          .set({
            verificationStatus: 'verified',
            isActive: true,
            verifiedBy: actorId,
            verifiedAt: nowIso,
            verificationNote: note ?? m.verificationNote,
            updatedAt: nowIso,
          })
          .where(eq(modules.id, m.id))
          .run();
        approvedModulesCount += 1;
      }

      const batchChaps = (
        await tx
          .select()
          .from(chapters)
          .where(eq(chapters.importBatchId, batchId))
          .all()
      ).filter((c) => !c.isDemoSeed);

      for (const c of batchChaps) {
        await tx
          .update(chapters)
          .set({
            verificationStatus: 'verified',
            isActive: true,
            verifiedBy: actorId,
            verifiedAt: nowIso,
            verificationNote: note ?? c.verificationNote,
            updatedAt: nowIso,
          })
          .where(eq(chapters.id, c.id))
          .run();
        approvedChaptersCount += 1;
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum.import_batch_approved',
          targetType: 'curriculum_import_batch',
          targetId: batchId,
          metadataJson: JSON.stringify({
            approvedModulesCount,
            approvedChaptersCount,
            note: note ?? '',
          }),
        })
        .run();
    });

    const refreshed = (await this.listImportBatches()).find((b) => b.id === batchId)!;
    return { batch: refreshed, approvedModulesCount, approvedChaptersCount };
  }

  async rollbackImportBatch(
    actorId: string,
    batchId: string,
    reason = ''
  ): Promise<CurriculumImportBatchDto> {
    const batch = await this.db
      .select()
      .from(curriculumImportBatches)
      .where(eq(curriculumImportBatches.id, batchId))
      .get();
    if (!batch) {
      throw new CurriculumError('Curriculum import batch not found', 404);
    }
    if (batch.status === 'rolled_back') {
      throw new CurriculumError('This curriculum import batch has already been rolled back', 409);
    }

    let manifest: BatchManifest = {
      createdModuleIds: [],
      createdChapterIds: [],
      createdSubchapterIds: [],
    };
    try {
      const parsed = JSON.parse(batch.manifestJson) as Partial<BatchManifest>;
      manifest = {
        createdModuleIds: Array.isArray(parsed.createdModuleIds) ? parsed.createdModuleIds : [],
        createdChapterIds: Array.isArray(parsed.createdChapterIds) ? parsed.createdChapterIds : [],
        createdSubchapterIds: Array.isArray(parsed.createdSubchapterIds)
          ? parsed.createdSubchapterIds
          : [],
      };
    } catch {
      manifest = { createdModuleIds: [], createdChapterIds: [], createdSubchapterIds: [] };
    }

    const allModIds = manifest.createdModuleIds;
    const allChapIds = [...manifest.createdChapterIds, ...manifest.createdSubchapterIds];

    // Safety guard: never wipe modules/chapters that already have linked questions, exams, decks, docs, goals, or mastery
    if (allModIds.length > 0) {
      const depQ = await this.db
        .select({ id: questions.id })
        .from(questions)
        .where(inArray(questions.moduleId, allModIds))
        .get();
      const depExamSet = await this.db
        .select({ id: examSets.id })
        .from(examSets)
        .where(inArray(examSets.moduleId, allModIds))
        .get();
      const depExamTpl = await this.db
        .select({ id: examTemplates.id })
        .from(examTemplates)
        .where(inArray(examTemplates.moduleId, allModIds))
        .get();
      const depDoc = await this.db
        .select({ id: documents.id })
        .from(documents)
        .where(inArray(documents.moduleId, allModIds))
        .get();
      const depDeck = await this.db
        .select({ id: decks.id })
        .from(decks)
        .where(inArray(decks.moduleId, allModIds))
        .get();
      const depGoal = await this.db
        .select({ id: goals.id })
        .from(goals)
        .where(inArray(goals.moduleId, allModIds))
        .get();

      if (depQ || depExamSet || depExamTpl || depDoc || depDeck || depGoal) {
        throw new CurriculumError(
          'Cannot roll back batch because questions, exams, documents, decks, or study goals already reference imported modules',
          409
        );
      }
    }

    if (allChapIds.length > 0) {
      const depQChap = await this.db
        .select({ id: questions.id })
        .from(questions)
        .where(inArray(questions.chapterId, allChapIds))
        .get();
      const depMastery = await this.db
        .select({ id: topicMastery.id })
        .from(topicMastery)
        .where(inArray(topicMastery.chapterId, allChapIds))
        .get();
      const depDeckChap = await this.db
        .select({ id: decks.id })
        .from(decks)
        .where(inArray(decks.chapterId, allChapIds))
        .get();

      if (depQChap || depMastery || depDeckChap) {
        throw new CurriculumError(
          'Cannot roll back batch because questions, mastery records, or decks reference imported chapters/subchapters',
          409
        );
      }
    }

    const nowIso = new Date().toISOString();

    await this.conn.runWriteTransaction(async (tx) => {
      if (manifest.createdSubchapterIds.length > 0) {
        await tx
          .delete(chapters)
          .where(inArray(chapters.id, manifest.createdSubchapterIds))
          .run();
      }
      if (manifest.createdChapterIds.length > 0) {
        await tx
          .delete(chapters)
          .where(inArray(chapters.id, manifest.createdChapterIds))
          .run();
      }
      if (manifest.createdModuleIds.length > 0) {
        await tx
          .delete(modules)
          .where(inArray(modules.id, manifest.createdModuleIds))
          .run();
      }

      await tx
        .update(curriculumImportBatches)
        .set({
          status: 'rolled_back',
          rolledBackBy: actorId,
          rolledBackAt: nowIso,
          rollbackReason: reason.trim(),
        })
        .where(eq(curriculumImportBatches.id, batchId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'curriculum.import_rolled_back',
          targetType: 'curriculum_import_batch',
          targetId: batchId,
          metadataJson: JSON.stringify({
            deletedModules: manifest.createdModuleIds.length,
            deletedChapters: manifest.createdChapterIds.length,
            deletedSubchapters: manifest.createdSubchapterIds.length,
            reason: reason.trim(),
          }),
        })
        .run();
    });

    return (await this.listImportBatches()).find((b) => b.id === batchId)!;
  }
}
