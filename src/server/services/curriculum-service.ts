import crypto from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import { auditLog, chapters, curriculumResources, modules, universities } from '../db/schema';

export type VerificationStatus = 'draft' | 'in_review' | 'verified' | 'rejected';
export type CurriculumOriginFilter = 'all' | 'official' | 'demo';
export type SemesterStatus = 's1' | 's2' | 'annual' | 'unconfirmed';
export type ChapterKind = 'parent' | 'lecture' | 'subsection';

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function resolveEffectiveSemesterStatus(
  rawStatus: string | null | undefined,
  rawSemester: number | null | undefined
): SemesterStatus {
  if (
    rawStatus === 's1' ||
    rawStatus === 's2' ||
    rawStatus === 'annual' ||
    rawStatus === 'unconfirmed'
  ) {
    return rawStatus;
  }
  return rawSemester === 2 ? 's2' : 's1';
}

export function semesterStatusToDisplayNumber(status: SemesterStatus): number | null {
  if (status === 's1') return 1;
  if (status === 's2') return 2;
  return null;
}

export function matchesModuleSemesterFilter(
  status: SemesterStatus,
  semester?: number,
  semesterStatusFilter?: SemesterStatus | 'all'
): boolean {
  if (semesterStatusFilter && semesterStatusFilter !== 'all') {
    if (status !== semesterStatusFilter) return false;
  }
  if (semester === 1) return status === 's1' || status === 'annual';
  if (semester === 2) return status === 's2' || status === 'annual';
  return true;
}

export function isValidHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

const optionalUrlSchema = z
  .string()
  .trim()
  .max(500)
  .nullable()
  .optional()
  .refine((val) => !val || isValidHttpUrl(val), 'Source URL must start with http:// or https://');

export const moduleCreateSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(2)
      .max(48)
      .regex(/^[A-Z0-9-]+$/, 'Code must be uppercase alphanumeric with hyphens'),
    officialName: z.string().trim().max(200).default(''),
    officialCode: z.string().trim().max(48).nullable().optional(),
    studyYear: z.coerce.number().int().min(1).max(6),
    semester: z.coerce.number().int().min(1).max(2).nullable().optional(),
    semesterStatus: z.enum(['s1', 's2', 'annual', 'unconfirmed']).optional(),
    semesterEvidenceNote: z.string().trim().max(500).default(''),
    universityId: z.string().trim().min(1).nullable().optional(),
    titleFr: z.string().trim().max(180).default(''),
    titleAr: z.string().trim().max(180).default(''),
    descriptionFr: z.string().trim().max(600).default(''),
    descriptionAr: z.string().trim().max(600).default(''),
    coefficient: z.coerce.number().min(0.5).max(10).nullable().optional(),
    sortOrder: z.coerce.number().int().min(0).max(999).default(0),
    sourceReference: z.string().trim().max(500).default(''),
    sourceUrl: optionalUrlSchema,
    sourceDocumentId: z.string().trim().min(1).nullable().optional(),
    verificationStatus: z.enum(['draft', 'in_review', 'verified', 'rejected']).optional(),
  })
  .refine(
    (data) =>
      data.titleFr.length >= 2 || data.titleAr.length >= 2 || data.officialName.length >= 2,
    {
      message: 'At least one verified title (French, Arabic, or official name) is required',
      path: ['titleFr'],
    }
  );

export const moduleUpdateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(/^[A-Z0-9-]+$/, 'Code must be uppercase alphanumeric with hyphens')
    .optional(),
  officialName: z.string().trim().max(200).optional(),
  officialCode: z.string().trim().max(48).nullable().optional(),
  studyYear: z.coerce.number().int().min(1).max(6).optional(),
  semester: z.coerce.number().int().min(1).max(2).nullable().optional(),
  semesterStatus: z.enum(['s1', 's2', 'annual', 'unconfirmed']).optional(),
  semesterEvidenceNote: z.string().trim().max(500).optional(),
  universityId: z.string().trim().min(1).nullable().optional(),
  titleFr: z.string().trim().max(180).optional(),
  titleAr: z.string().trim().max(180).optional(),
  descriptionFr: z.string().trim().max(600).optional(),
  descriptionAr: z.string().trim().max(600).optional(),
  coefficient: z.coerce.number().min(0.5).max(10).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
  sourceReference: z.string().trim().max(500).optional(),
  sourceUrl: optionalUrlSchema,
  sourceDocumentId: z.string().trim().min(1).nullable().optional(),
  verificationStatus: z.enum(['draft', 'in_review', 'verified', 'rejected']).optional(),
  verificationNote: z.string().trim().max(500).optional(),
  isActive: z.boolean().optional(),
});

export const chapterCreateSchema = z
  .object({
    moduleId: z.string().trim().min(1),
    parentChapterId: z.string().trim().min(1).nullable().optional(),
    slug: z
      .string()
      .trim()
      .min(2)
      .max(64)
      .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric with hyphens'),
    officialCode: z.string().trim().max(48).nullable().optional(),
    titleFr: z.string().trim().max(200).default(''),
    titleAr: z.string().trim().max(200).default(''),
    summaryFr: z.string().trim().max(600).default(''),
    summaryAr: z.string().trim().max(600).default(''),
    sortOrder: z.coerce.number().int().min(0).max(999).default(0),
    sourceReference: z.string().trim().max(500).default(''),
    sourceDocumentId: z.string().trim().min(1).nullable().optional(),
    verificationStatus: z.enum(['draft', 'in_review', 'verified', 'rejected']).optional(),
  })
  .refine((data) => data.titleFr.length >= 2 || data.titleAr.length >= 2, {
    message: 'At least one verified chapter title (French or Arabic) is required',
    path: ['titleFr'],
  });

export const chapterUpdateSchema = z.object({
  parentChapterId: z.string().trim().min(1).nullable().optional(),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric with hyphens')
    .optional(),
  officialCode: z.string().trim().max(48).nullable().optional(),
  titleFr: z.string().trim().max(200).optional(),
  titleAr: z.string().trim().max(200).optional(),
  summaryFr: z.string().trim().max(600).optional(),
  summaryAr: z.string().trim().max(600).optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).optional(),
  sourceReference: z.string().trim().max(500).optional(),
  sourceDocumentId: z.string().trim().min(1).nullable().optional(),
  verificationStatus: z.enum(['draft', 'in_review', 'verified', 'rejected']).optional(),
  verificationNote: z.string().trim().max(500).optional(),
  isActive: z.boolean().optional(),
});

export const reviewCurriculumEntrySchema = z.object({
  entityType: z.enum(['module', 'chapter']),
  entityId: z.string().trim().min(1),
  decision: z.enum(['approve', 'send_to_review', 'reject']),
  sourceReference: z.string().trim().max(500).optional(),
  sourceUrl: optionalUrlSchema,
  verificationNote: z.string().trim().max(500).optional(),
});

export interface CurriculumResourceDto {
  id: string;
  moduleId: string;
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  resourceKind: 'reference' | 'exercise';
  title: string;
  titleAr: string;
  driveFileId: string;
  originalFilename: string;
  promoLabel: string | null;
  webViewLink: string | null;
  curationNote: string;
  sortOrder: number;
  isActive: boolean;
}

export interface ChapterDto {
  id: string;
  moduleId: string;
  parentChapterId: string | null;
  slug: string;
  officialCode: string | null;
  titleFr: string;
  titleAr: string;
  summaryFr: string;
  summaryAr: string;
  sortOrder: number;
  sourceReference: string;
  sourceDocumentId: string | null;
  verificationStatus: VerificationStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string;
  importBatchId: string | null;
  chapterKind: ChapterKind;
  qualityFlags: string[];
  provenance: Record<string, unknown>;
  sourceStagingChapterId: string | null;
  isDemoSeed: boolean;
  isActive: boolean;
  subchapters?: ChapterDto[];
}

export type UniversityFilterScope = 'all' | 'compatible' | 'specific';

export interface CurriculumFilterOptions {
  semester?: number;
  semesterStatus?: SemesterStatus | 'all';
  universityId?: string;
  universityScope?: UniversityFilterScope;
  verificationStatus?: VerificationStatus | 'all';
  origin?: CurriculumOriginFilter;
}

export interface ModuleWithChaptersDto {
  id: string;
  code: string;
  officialName: string;
  officialCode: string | null;
  studyYear: number;
  semester: number | null;
  semesterStatus: SemesterStatus;
  semesterEvidenceNote: string;
  universityId: string | null;
  universityCode: string | null;
  universityNameFr: string | null;
  universityNameAr: string | null;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number | null;
  sortOrder: number;
  sourceReference: string;
  sourceUrl: string | null;
  sourceDocumentId: string | null;
  verificationStatus: VerificationStatus;
  verifiedBy: string | null;
  verifiedAt: string | null;
  verificationNote: string;
  importBatchId: string | null;
  sourceDraftId: string | null;
  sourceManifestNote: string;
  promoOrigins: string[];
  isDemoSeed: boolean;
  isActive: boolean;
  chapters: ChapterDto[];
  resources: CurriculumResourceDto[];
  subchaptersCount: number;
}

export class CurriculumError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400
  ) {
    super(message);
  }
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

function toChapterDto(chap: typeof chapters.$inferSelect): ChapterDto {
  return {
    id: chap.id,
    moduleId: chap.moduleId,
    parentChapterId: chap.parentChapterId ?? null,
    slug: chap.slug,
    officialCode: chap.officialCode ?? null,
    titleFr: chap.titleFr,
    titleAr: chap.titleAr,
    summaryFr: chap.summaryFr,
    summaryAr: chap.summaryAr,
    sortOrder: chap.sortOrder,
    sourceReference: chap.sourceReference ?? '',
    sourceDocumentId: chap.sourceDocumentId ?? null,
    verificationStatus: (chap.verificationStatus as VerificationStatus) ?? 'draft',
    verifiedBy: chap.verifiedBy ?? null,
    verifiedAt: chap.verifiedAt ?? null,
    verificationNote: chap.verificationNote ?? '',
    importBatchId: chap.importBatchId ?? null,
    chapterKind: ((chap.chapterKind as ChapterKind | undefined) ?? 'lecture'),
    qualityFlags: safeJsonParse<string[]>(chap.qualityFlagsJson, []),
    provenance: safeJsonParse<Record<string, unknown>>(chap.provenanceJson, {}),
    sourceStagingChapterId: chap.sourceStagingChapterId ?? null,
    isDemoSeed: Boolean(chap.isDemoSeed),
    isActive: Boolean(chap.isActive),
  };
}

export class CurriculumService {
  private readonly db: AppDatabase;

  constructor(private readonly conn: DatabaseConnection) {
    this.db = conn.db;
  }

  private async assertValidUniversityId(
    universityId: string | null | undefined
  ): Promise<string | null> {
    if (!universityId) return null;
    const found = await this.db
      .select({ id: universities.id })
      .from(universities)
      .where(eq(universities.id, universityId))
      .get();
    if (!found) {
      throw new CurriculumError('University not found', 404);
    }
    return found.id;
  }

  private async assertValidParentChapter(
    moduleId: string,
    parentChapterId: string | null | undefined,
    selfChapterId?: string
  ): Promise<string | null> {
    if (!parentChapterId) return null;
    if (selfChapterId && parentChapterId === selfChapterId) {
      throw new CurriculumError('A chapter cannot be its own parent', 400);
    }
    const parent = await this.db
      .select()
      .from(chapters)
      .where(eq(chapters.id, parentChapterId))
      .get();
    if (!parent) {
      throw new CurriculumError('Parent chapter not found', 404);
    }
    if (parent.moduleId !== moduleId) {
      throw new CurriculumError('Parent chapter must belong to the same module', 400);
    }
    if (parent.parentChapterId) {
      throw new CurriculumError(
        'Curriculum taxonomy supports Chapter -> Subchapter (max 2 levels)',
        400
      );
    }
    return parent.id;
  }

  async listUniversities() {
    return this.db
      .select()
      .from(universities)
      .where(eq(universities.isActive, true))
      .orderBy(asc(universities.city))
      .all();
  }

  async listCurriculum(
    studyYear?: number,
    includeInactive = false,
    filters?: CurriculumFilterOptions
  ): Promise<ModuleWithChaptersDto[]> {
    const scope = filters?.universityScope ?? 'compatible';
    const verificationStatusFilter = filters?.verificationStatus ?? 'all';
    const originFilter = filters?.origin ?? 'all';

    const univRows = await this.db.select().from(universities).all();
    const univMap = new Map(univRows.map((u) => [u.id, u]));

    const rawModules = await this.db
      .select()
      .from(modules)
      .orderBy(asc(modules.studyYear), asc(modules.semester), asc(modules.sortOrder))
      .all();

    const allModules = rawModules
      .filter((mod) => (studyYear ? mod.studyYear === studyYear : true))
      .filter((mod) =>
        matchesModuleSemesterFilter(
          resolveEffectiveSemesterStatus(mod.semesterStatus, mod.semester),
          filters?.semester,
          filters?.semesterStatus
        )
      )
      .filter((mod) => {
        if (!filters?.universityId || scope === 'all') return true;
        if (scope === 'specific') {
          return mod.universityId === filters.universityId;
        }
        return mod.universityId === filters.universityId || mod.universityId === null;
      })
      .filter((mod) =>
        verificationStatusFilter !== 'all'
          ? mod.verificationStatus === verificationStatusFilter
          : true
      )
      .filter((mod) => {
        if (originFilter === 'demo') return Boolean(mod.isDemoSeed);
        if (originFilter === 'official') return !mod.isDemoSeed;
        return true;
      })
      .filter((mod) => (includeInactive ? true : Boolean(mod.isActive)));

    const rawChapters = await this.db
      .select()
      .from(chapters)
      .orderBy(asc(chapters.sortOrder))
      .all();
    const allChapters = rawChapters.filter((chap) =>
      includeInactive ? true : Boolean(chap.isActive)
    );

    // Organize chapters into recursive tree (top-level -> subsections/children -> deeper children)
    const subchaptersByParent = new Map<string, ChapterDto[]>();
    const topChaptersByModule = new Map<string, ChapterDto[]>();
    const subCountByModule = new Map<string, number>();
    const chapterDtoById = new Map<string, ChapterDto>();

    for (const row of allChapters) {
      const dto = toChapterDto(row);
      chapterDtoById.set(dto.id, dto);
      if (row.parentChapterId) {
        const subList = subchaptersByParent.get(row.parentChapterId) ?? [];
        subList.push(dto);
        subchaptersByParent.set(row.parentChapterId, subList);
        subCountByModule.set(row.moduleId, (subCountByModule.get(row.moduleId) ?? 0) + 1);
      } else {
        const topList = topChaptersByModule.get(row.moduleId) ?? [];
        topList.push(dto);
        topChaptersByModule.set(row.moduleId, topList);
      }
    }

    const attachChildren = (chap: ChapterDto, visited: Set<string>): ChapterDto => {
      if (visited.has(chap.id)) return chap;
      visited.add(chap.id);
      const children = (subchaptersByParent.get(chap.id) ?? []).map((child) =>
        attachChildren(child, visited)
      );
      chap.subchapters = children;
      return chap;
    };

    for (const [moduleId, topList] of topChaptersByModule.entries()) {
      const visited = new Set<string>();
      for (const chap of topList) {
        attachChildren(chap, visited);
      }
      topChaptersByModule.set(moduleId, topList);
    }

    const rawResources = await this.db
      .select()
      .from(curriculumResources)
      .orderBy(asc(curriculumResources.resourceKind), asc(curriculumResources.sortOrder))
      .all();

    const resourcesByModule = new Map<string, CurriculumResourceDto[]>();
    for (const res of rawResources) {
      if (!includeInactive && !Boolean(res.isActive)) continue;
      const linkedChap = res.chapterId ? chapterDtoById.get(res.chapterId) : undefined;
      const list = resourcesByModule.get(res.moduleId) ?? [];
      list.push({
        id: res.id,
        moduleId: res.moduleId,
        chapterId: res.chapterId ?? null,
        chapterTitleFr: linkedChap?.titleFr ?? null,
        chapterTitleAr: linkedChap?.titleAr ?? null,
        resourceKind: res.resourceKind as 'reference' | 'exercise',
        title: res.title,
        titleAr: res.titleAr ?? '',
        driveFileId: res.driveFileId,
        originalFilename: res.originalFilename,
        promoLabel: res.promoLabel ?? null,
        webViewLink: res.webViewLink ?? null,
        curationNote: res.curationNote ?? '',
        sortOrder: res.sortOrder,
        isActive: Boolean(res.isActive),
      });
      resourcesByModule.set(res.moduleId, list);
    }

    return allModules.map((mod) => {
      const univ = mod.universityId ? univMap.get(mod.universityId) : undefined;
      const semStatus = resolveEffectiveSemesterStatus(mod.semesterStatus, mod.semester);
      return {
        id: mod.id,
        code: mod.code,
        officialName: mod.officialName ?? '',
        officialCode: mod.officialCode ?? null,
        studyYear: mod.studyYear,
        semester: semesterStatusToDisplayNumber(semStatus),
        semesterStatus: semStatus,
        semesterEvidenceNote: mod.semesterEvidenceNote ?? '',
        universityId: mod.universityId ?? null,
        universityCode: univ?.code ?? null,
        universityNameFr: univ?.nameFr ?? null,
        universityNameAr: univ?.nameAr ?? null,
        titleFr: mod.titleFr,
        titleAr: mod.titleAr,
        descriptionFr: mod.descriptionFr,
        descriptionAr: mod.descriptionAr,
        coefficient: mod.documentedCoefficient ?? null,
        sortOrder: mod.sortOrder,
        sourceReference: mod.sourceReference ?? '',
        sourceUrl: mod.sourceUrl ?? null,
        sourceDocumentId: mod.sourceDocumentId ?? null,
        verificationStatus: (mod.verificationStatus as VerificationStatus) ?? 'draft',
        verifiedBy: mod.verifiedBy ?? null,
        verifiedAt: mod.verifiedAt ?? null,
        verificationNote: mod.verificationNote ?? '',
        importBatchId: mod.importBatchId ?? null,
        sourceDraftId: mod.sourceDraftId ?? null,
        sourceManifestNote: mod.sourceManifestNote ?? '',
        promoOrigins: safeJsonParse<string[]>(mod.promoOriginsJson, []),
        isDemoSeed: Boolean(mod.isDemoSeed),
        isActive: Boolean(mod.isActive),
        chapters: topChaptersByModule.get(mod.id) ?? [],
        resources: resourcesByModule.get(mod.id) ?? [],
        subchaptersCount: subCountByModule.get(mod.id) ?? 0,
      };
    });
  }

  async searchCurriculumFts(
    queryText: string,
    studyYear?: number,
    filters?: CurriculumFilterOptions
  ): Promise<{
    modules: Array<{
      id: string;
      code: string;
      officialName: string;
      officialCode: string | null;
      studyYear: number;
      titleFr: string;
      titleAr: string;
    }>;
    chapters: Array<{
      id: string;
      moduleId: string;
      parentChapterId: string | null;
      titleFr: string;
      titleAr: string;
      summaryFr: string;
      summaryAr: string;
    }>;
  }> {
    const ftsQuery = sanitizeFtsQuery(queryText);
    const trimmed = queryText.trim();
    if (!ftsQuery && !trimmed) {
      return { modules: [], chapters: [] };
    }

    const extraClauses: string[] = [];
    const extraParams: Array<string | number> = [];

    if (studyYear) {
      extraClauses.push('AND m.study_year = ?');
      extraParams.push(studyYear);
    }
    if (filters?.semester === 1) {
      extraClauses.push('AND m.semester_status IN (?, ?)');
      extraParams.push('s1', 'annual');
    } else if (filters?.semester === 2) {
      extraClauses.push('AND m.semester_status IN (?, ?)');
      extraParams.push('s2', 'annual');
    }
    if (filters?.semesterStatus && filters.semesterStatus !== 'all') {
      extraClauses.push('AND m.semester_status = ?');
      extraParams.push(filters.semesterStatus);
    }
    const scope = filters?.universityScope ?? 'compatible';
    if (filters?.universityId && scope !== 'all') {
      if (scope === 'specific') {
        extraClauses.push('AND m.university_id = ?');
        extraParams.push(filters.universityId);
      } else {
        extraClauses.push('AND (m.university_id = ? OR m.university_id IS NULL)');
        extraParams.push(filters.universityId);
      }
    }

    const extraSql = extraClauses.join(' ');

    type ModuleMatch = {
      id: string;
      code: string;
      officialName: string;
      officialCode: string | null;
      studyYear: number;
      titleFr: string;
      titleAr: string;
    };

    const ftsModules = ftsQuery
      ? await this.conn.queryAll<ModuleMatch>(
          `SELECT m.id, m.code, m.official_name as officialName, m.official_code as officialCode,
                  m.study_year as studyYear, m.title_fr as titleFr, m.title_ar as titleAr
           FROM modules_fts f
           JOIN modules m ON m.id = f.module_id
           WHERE modules_fts MATCH ?
             AND m.is_active = 1
             ${extraSql}
           ORDER BY bm25(modules_fts)
           LIMIT 20`,
          [ftsQuery, ...extraParams]
        )
      : [];

    const likePattern = `%${trimmed.replace(/[%_]/g, '')}%`;
    const officialNameMatches =
      likePattern.length > 2
        ? await this.conn.queryAll<ModuleMatch>(
            `SELECT m.id, m.code, m.official_name as officialName, m.official_code as officialCode,
                    m.study_year as studyYear, m.title_fr as titleFr, m.title_ar as titleAr
             FROM modules m
             WHERE (m.official_name LIKE ? OR m.official_code LIKE ?)
               AND m.is_active = 1
               ${extraSql}
             LIMIT 20`,
            [likePattern, likePattern, ...extraParams]
          )
        : [];

    const seenModules = new Set<string>();
    const matchedModules: ModuleMatch[] = [];
    for (const m of [...ftsModules, ...officialNameMatches]) {
      if (!seenModules.has(m.id)) {
        seenModules.add(m.id);
        matchedModules.push(m);
      }
    }

    const matchedChapters = ftsQuery
      ? await this.conn.queryAll<{
          id: string;
          moduleId: string;
          parentChapterId: string | null;
          titleFr: string;
          titleAr: string;
          summaryFr: string;
          summaryAr: string;
        }>(
          `SELECT c.id, c.module_id as moduleId, c.parent_chapter_id as parentChapterId,
                  c.title_fr as titleFr, c.title_ar as titleAr,
                  c.summary_fr as summaryFr, c.summary_ar as summaryAr
           FROM chapters_fts f
           JOIN chapters c ON c.id = f.chapter_id
           JOIN modules m ON m.id = c.module_id
           WHERE chapters_fts MATCH ?
             AND c.is_active = 1
             AND m.is_active = 1
             ${extraSql}
           ORDER BY bm25(chapters_fts)
           LIMIT 30`,
          [ftsQuery, ...extraParams]
        )
      : [];

    return { modules: matchedModules.slice(0, 20), chapters: matchedChapters };
  }

  async createModule(actorId: string, input: unknown): Promise<ModuleWithChaptersDto> {
    const parsed = moduleCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid module data', 400);
    }

    const existing = await this.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.code, parsed.data.code))
      .get();

    if (existing) {
      throw new CurriculumError(`Module code ${parsed.data.code} already exists`, 409);
    }

    const validUniversityId = await this.assertValidUniversityId(parsed.data.universityId);
    const verificationStatus: VerificationStatus = parsed.data.verificationStatus ?? 'draft';
    if (
      verificationStatus === 'verified' &&
      !parsed.data.sourceReference.trim() &&
      !parsed.data.sourceDocumentId
    ) {
      throw new CurriculumError(
        'Cannot mark a curriculum module as verified without a documented source reference',
        400
      );
    }

    const resolvedSemesterStatus: SemesterStatus =
      parsed.data.semesterStatus ?? (parsed.data.semester === 2 ? 's2' : 's1');
    const dbSemesterValue = resolvedSemesterStatus === 's2' ? 2 : 1;
    const semesterEvidenceNote = parsed.data.semesterEvidenceNote ?? '';

    if (
      resolvedSemesterStatus === 'annual' &&
      !semesterEvidenceNote.trim() &&
      !parsed.data.sourceReference.trim() &&
      !parsed.data.sourceDocumentId
    ) {
      throw new CurriculumError(
        'Authoritative evidence (semesterEvidenceNote or sourceReference) is required to mark a module as annual',
        400
      );
    }

    const nowIso = new Date().toISOString();
    const id = `mod-${crypto.randomUUID().slice(0, 8)}`;
    const documentedCoefficient =
      parsed.data.coefficient !== undefined ? parsed.data.coefficient : null;

    await this.db
      .insert(modules)
      .values({
        id,
        code: parsed.data.code,
        officialName: parsed.data.officialName,
        officialCode: parsed.data.officialCode || null,
        studyYear: parsed.data.studyYear,
        semester: dbSemesterValue,
        semesterStatus: resolvedSemesterStatus,
        semesterEvidenceNote,
        universityId: validUniversityId,
        titleFr: parsed.data.titleFr,
        titleAr: parsed.data.titleAr,
        descriptionFr: parsed.data.descriptionFr,
        descriptionAr: parsed.data.descriptionAr,
        coefficient: documentedCoefficient ?? 0,
        documentedCoefficient,
        sortOrder: parsed.data.sortOrder,
        sourceReference: parsed.data.sourceReference,
        sourceUrl: parsed.data.sourceUrl || null,
        sourceDocumentId: parsed.data.sourceDocumentId ?? null,
        verificationStatus,
        verifiedBy: verificationStatus === 'verified' ? actorId : null,
        verifiedAt: verificationStatus === 'verified' ? nowIso : null,
        verificationNote: '',
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await this.recordAudit(actorId, 'curriculum.module_created', 'module', id, {
      code: parsed.data.code,
      officialName: parsed.data.officialName,
      officialCode: parsed.data.officialCode ?? null,
      studyYear: parsed.data.studyYear,
      semester: semesterStatusToDisplayNumber(resolvedSemesterStatus),
      semesterStatus: resolvedSemesterStatus,
      universityId: validUniversityId,
      verificationStatus,
    });

    const created = (await this.listCurriculum(undefined, true)).find((m) => m.id === id);
    if (!created) {
      throw new CurriculumError('Module not found after creation', 404);
    }
    return created;
  }

  async updateModule(actorId: string, moduleId: string, input: unknown): Promise<ModuleWithChaptersDto> {
    const parsed = moduleUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid module update', 400);
    }

    const existing = await this.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    if (!existing) {
      throw new CurriculumError('Module not found', 404);
    }

    if (parsed.data.code && parsed.data.code !== existing.code) {
      const conflict = await this.db
        .select({ id: modules.id })
        .from(modules)
        .where(eq(modules.code, parsed.data.code))
        .get();
      if (conflict) {
        throw new CurriculumError(`Module code ${parsed.data.code} already exists`, 409);
      }
    }

    const nextTitleFr = parsed.data.titleFr ?? existing.titleFr;
    const nextTitleAr = parsed.data.titleAr ?? existing.titleAr;
    const nextOfficialName = parsed.data.officialName ?? existing.officialName;
    if (
      nextTitleFr.trim().length < 2 &&
      nextTitleAr.trim().length < 2 &&
      nextOfficialName.trim().length < 2
    ) {
      throw new CurriculumError(
        'At least one verified title (French, Arabic, or official name) is required',
        400
      );
    }

    const nextData: Record<string, unknown> = { ...parsed.data };
    if (
      parsed.data.semesterStatus !== undefined ||
      parsed.data.semester !== undefined ||
      parsed.data.semesterEvidenceNote !== undefined
    ) {
      const currentSemStatus = resolveEffectiveSemesterStatus(
        existing.semesterStatus,
        existing.semester
      );
      const nextSemStatus: SemesterStatus =
        parsed.data.semesterStatus ??
        (parsed.data.semester === 2
          ? 's2'
          : parsed.data.semester === 1
            ? 's1'
            : currentSemStatus);
      const effectiveSemEvidence =
        parsed.data.semesterEvidenceNote !== undefined
          ? parsed.data.semesterEvidenceNote
          : existing.semesterEvidenceNote;
      const effectiveSourceRef =
        parsed.data.sourceReference !== undefined
          ? parsed.data.sourceReference
          : existing.sourceReference;
      const effectiveSourceDoc =
        parsed.data.sourceDocumentId !== undefined
          ? parsed.data.sourceDocumentId
          : existing.sourceDocumentId;

      if (
        nextSemStatus === 'annual' &&
        !effectiveSemEvidence.trim() &&
        !effectiveSourceRef.trim() &&
        !effectiveSourceDoc
      ) {
        throw new CurriculumError(
          'Authoritative evidence (semesterEvidenceNote or sourceReference) is required to mark a module as annual',
          400
        );
      }

      nextData.semesterStatus = nextSemStatus;
      nextData.semester = nextSemStatus === 's2' ? 2 : 1;
      if (parsed.data.semesterEvidenceNote !== undefined) {
        nextData.semesterEvidenceNote = parsed.data.semesterEvidenceNote;
      }
    }

    if (parsed.data.universityId !== undefined) {
      if (existing.isDemoSeed && parsed.data.universityId !== null) {
        throw new CurriculumError(
          'Synthetic demo modules cannot be assigned to a real university',
          400
        );
      }
      nextData.universityId = await this.assertValidUniversityId(parsed.data.universityId);
    }

    if (parsed.data.coefficient !== undefined) {
      nextData.documentedCoefficient = parsed.data.coefficient;
      nextData.coefficient = parsed.data.coefficient ?? 0;
    }

    if (parsed.data.verificationStatus !== undefined) {
      if (existing.isDemoSeed && parsed.data.verificationStatus === 'verified') {
        throw new CurriculumError(
          'Synthetic demo modules cannot be marked as verified official curriculum',
          400
        );
      }
      const effectiveSourceRef =
        parsed.data.sourceReference !== undefined
          ? parsed.data.sourceReference
          : existing.sourceReference;
      const effectiveSourceDocId =
        parsed.data.sourceDocumentId !== undefined
          ? parsed.data.sourceDocumentId
          : existing.sourceDocumentId;
      if (
        parsed.data.verificationStatus === 'verified' &&
        !effectiveSourceRef.trim() &&
        !effectiveSourceDocId
      ) {
        throw new CurriculumError(
          'A documented source reference is required before marking a module as verified',
          400
        );
      }
      if (parsed.data.verificationStatus === 'verified') {
        nextData.verifiedBy = actorId;
        nextData.verifiedAt = new Date().toISOString();
      } else if (parsed.data.verificationStatus === 'draft' || parsed.data.verificationStatus === 'in_review') {
        nextData.verifiedBy = null;
        nextData.verifiedAt = null;
      }
    }

    await this.db
      .update(modules)
      .set({
        ...nextData,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(modules.id, moduleId))
      .run();

    await this.recordAudit(actorId, 'curriculum.module_updated', 'module', moduleId, nextData);

    const refreshed = (await this.listCurriculum(undefined, true)).find((m) => m.id === moduleId);
    if (!refreshed) {
      throw new CurriculumError('Module not found after update', 404);
    }
    return refreshed;
  }

  async deleteModule(actorId: string, moduleId: string): Promise<void> {
    const existing = await this.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    if (!existing) {
      throw new CurriculumError('Module not found', 404);
    }
    await this.db.delete(modules).where(eq(modules.id, moduleId)).run();
    await this.recordAudit(actorId, 'curriculum.module_deleted', 'module', moduleId, {
      code: existing.code,
    });
  }

  async createChapter(actorId: string, input: unknown): Promise<ChapterDto> {
    const parsed = chapterCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid chapter data', 400);
    }

    const parentModule = await this.db
      .select({ id: modules.id, sourceReference: modules.sourceReference, sourceDocumentId: modules.sourceDocumentId })
      .from(modules)
      .where(eq(modules.id, parsed.data.moduleId))
      .get();
    if (!parentModule) {
      throw new CurriculumError('Parent module not found', 404);
    }

    const validParentChapterId = await this.assertValidParentChapter(
      parsed.data.moduleId,
      parsed.data.parentChapterId
    );

    const verificationStatus: VerificationStatus = parsed.data.verificationStatus ?? 'draft';
    if (
      verificationStatus === 'verified' &&
      !parsed.data.sourceReference.trim() &&
      !parsed.data.sourceDocumentId &&
      !parentModule.sourceReference.trim() &&
      !parentModule.sourceDocumentId
    ) {
      throw new CurriculumError(
        'Cannot verify chapter without a documented source reference',
        400
      );
    }

    const sameModuleChapters = await this.db
      .select({ id: chapters.id, slug: chapters.slug })
      .from(chapters)
      .where(eq(chapters.moduleId, parsed.data.moduleId))
      .all();
    if (sameModuleChapters.some((c) => c.slug === parsed.data.slug)) {
      throw new CurriculumError(
        `Chapter slug "${parsed.data.slug}" already exists in this module`,
        409
      );
    }

    const nowIso = new Date().toISOString();
    const id = `chap-${crypto.randomUUID().slice(0, 8)}`;
    await this.db
      .insert(chapters)
      .values({
        id,
        moduleId: parsed.data.moduleId,
        parentChapterId: validParentChapterId,
        slug: parsed.data.slug,
        officialCode: parsed.data.officialCode || null,
        titleFr: parsed.data.titleFr,
        titleAr: parsed.data.titleAr,
        summaryFr: parsed.data.summaryFr,
        summaryAr: parsed.data.summaryAr,
        sortOrder: parsed.data.sortOrder,
        sourceReference: parsed.data.sourceReference,
        sourceDocumentId: parsed.data.sourceDocumentId ?? null,
        verificationStatus,
        verifiedBy: verificationStatus === 'verified' ? actorId : null,
        verifiedAt: verificationStatus === 'verified' ? nowIso : null,
        verificationNote: '',
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await this.recordAudit(actorId, 'curriculum.chapter_created', 'chapter', id, {
      moduleId: parsed.data.moduleId,
      parentChapterId: validParentChapterId,
      slug: parsed.data.slug,
      verificationStatus,
    });

    const created = (await this.db.select().from(chapters).where(eq(chapters.id, id)).get())!;
    return toChapterDto(created);
  }

  async updateChapter(actorId: string, chapterId: string, input: unknown): Promise<ChapterDto> {
    const parsed = chapterUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid chapter update', 400);
    }

    const existing = await this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get();
    if (!existing) {
      throw new CurriculumError('Chapter not found', 404);
    }

    const nextTitleFr = parsed.data.titleFr ?? existing.titleFr;
    const nextTitleAr = parsed.data.titleAr ?? existing.titleAr;
    if (nextTitleFr.trim().length < 2 && nextTitleAr.trim().length < 2) {
      throw new CurriculumError(
        'At least one verified chapter title (French or Arabic) is required',
        400
      );
    }

    if (parsed.data.slug && parsed.data.slug !== existing.slug) {
      const sameModuleRows = await this.db
        .select({ id: chapters.id, slug: chapters.slug })
        .from(chapters)
        .where(eq(chapters.moduleId, existing.moduleId))
        .all();
      const conflict = sameModuleRows.find(
        (c) => c.slug === parsed.data.slug && c.id !== chapterId
      );
      if (conflict) {
        throw new CurriculumError(
          `Chapter slug "${parsed.data.slug}" already exists in this module`,
          409
        );
      }
    }

    const nextData: Record<string, unknown> = { ...parsed.data };
    if (parsed.data.parentChapterId !== undefined) {
      const validParentId = await this.assertValidParentChapter(
        existing.moduleId,
        parsed.data.parentChapterId,
        chapterId
      );
      if (validParentId) {
        const hasChildren = await this.db
          .select({ id: chapters.id })
          .from(chapters)
          .where(eq(chapters.parentChapterId, chapterId))
          .get();
        if (hasChildren) {
          throw new CurriculumError(
            'Cannot nest a chapter that already contains subchapters',
            400
          );
        }
      }
      nextData.parentChapterId = validParentId;
    }

    if (parsed.data.verificationStatus !== undefined) {
      if (existing.isDemoSeed && parsed.data.verificationStatus === 'verified') {
        throw new CurriculumError(
          'Synthetic demo chapters cannot be marked as verified official curriculum',
          400
        );
      }
      if (parsed.data.verificationStatus === 'verified') {
        nextData.verifiedBy = actorId;
        nextData.verifiedAt = new Date().toISOString();
      } else if (parsed.data.verificationStatus === 'draft' || parsed.data.verificationStatus === 'in_review') {
        nextData.verifiedBy = null;
        nextData.verifiedAt = null;
      }
    }

    await this.db
      .update(chapters)
      .set({
        ...nextData,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(chapters.id, chapterId))
      .run();

    await this.recordAudit(actorId, 'curriculum.chapter_updated', 'chapter', chapterId, nextData);

    const updated = (await this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get())!;
    return toChapterDto(updated);
  }

  async deleteChapter(actorId: string, chapterId: string): Promise<void> {
    const existing = await this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get();
    if (!existing) {
      throw new CurriculumError('Chapter not found', 404);
    }
    await this.db.delete(chapters).where(eq(chapters.id, chapterId)).run();
    await this.recordAudit(actorId, 'curriculum.chapter_deleted', 'chapter', chapterId, {
      slug: existing.slug,
      parentChapterId: existing.parentChapterId ?? null,
    });
  }

  async reviewCurriculumEntry(
    actorId: string,
    input: unknown
  ): Promise<{ entityType: 'module'; module: ModuleWithChaptersDto } | { entityType: 'chapter'; chapter: ChapterDto }> {
    const parsed = reviewCurriculumEntrySchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid review payload', 400);
    }

    const { entityType, entityId, decision, sourceReference, sourceUrl, verificationNote } =
      parsed.data;
    const nowIso = new Date().toISOString();

    if (entityType === 'module') {
      const existing = await this.db.select().from(modules).where(eq(modules.id, entityId)).get();
      if (!existing) {
        throw new CurriculumError('Module not found', 404);
      }
      if (existing.isDemoSeed) {
        throw new CurriculumError(
          'Synthetic demo modules cannot undergo official curriculum verification',
          400
        );
      }

      const effectiveSourceRef =
        sourceReference !== undefined ? sourceReference.trim() : existing.sourceReference.trim();
      const effectiveSourceUrl =
        sourceUrl !== undefined ? sourceUrl : existing.sourceUrl;

      if (decision === 'approve' && !effectiveSourceRef && !existing.sourceDocumentId) {
        throw new CurriculumError(
          'A documented official source reference is required before approving this module',
          400
        );
      }

      const nextStatus: VerificationStatus =
        decision === 'approve'
          ? 'verified'
          : decision === 'reject'
            ? 'rejected'
            : 'in_review';
      const nextIsActive = decision === 'approve' ? true : decision === 'reject' ? false : existing.isActive;

      await this.db
        .update(modules)
        .set({
          verificationStatus: nextStatus,
          isActive: nextIsActive,
          sourceReference: effectiveSourceRef,
          sourceUrl: effectiveSourceUrl ?? null,
          verificationNote: verificationNote ?? existing.verificationNote,
          verifiedBy: decision === 'approve' || decision === 'reject' ? actorId : null,
          verifiedAt: decision === 'approve' || decision === 'reject' ? nowIso : null,
          updatedAt: nowIso,
        })
        .where(eq(modules.id, entityId))
        .run();

      await this.recordAudit(actorId, `curriculum.module_${decision}`, 'module', entityId, {
        previousStatus: existing.verificationStatus,
        newStatus: nextStatus,
        sourceReference: effectiveSourceRef,
        verificationNote: verificationNote ?? '',
      });

      const refreshed = (await this.listCurriculum(undefined, true)).find((m) => m.id === entityId)!;
      return { entityType: 'module', module: refreshed };
    }

    // Chapter or Subchapter review
    const existingChap = await this.db.select().from(chapters).where(eq(chapters.id, entityId)).get();
    if (!existingChap) {
      throw new CurriculumError('Chapter not found', 404);
    }
    if (existingChap.isDemoSeed) {
      throw new CurriculumError(
        'Synthetic demo chapters cannot undergo official curriculum verification',
        400
      );
    }

    const parentMod = await this.db
      .select()
      .from(modules)
      .where(eq(modules.id, existingChap.moduleId))
      .get();

    const effectiveSourceRef =
      sourceReference !== undefined ? sourceReference.trim() : existingChap.sourceReference.trim();
    const hasBackedSource = Boolean(
      effectiveSourceRef ||
        existingChap.sourceDocumentId ||
        parentMod?.sourceReference?.trim() ||
        parentMod?.sourceDocumentId
    );

    if (decision === 'approve' && !hasBackedSource) {
      throw new CurriculumError(
        'A documented official source reference (on the chapter or parent module) is required before approval',
        400
      );
    }

    const nextStatus: VerificationStatus =
      decision === 'approve'
        ? 'verified'
        : decision === 'reject'
          ? 'rejected'
          : 'in_review';
    const nextIsActive =
      decision === 'approve' ? true : decision === 'reject' ? false : existingChap.isActive;

    await this.db
      .update(chapters)
      .set({
        verificationStatus: nextStatus,
        isActive: nextIsActive,
        sourceReference: effectiveSourceRef,
        verificationNote: verificationNote ?? existingChap.verificationNote,
        verifiedBy: decision === 'approve' || decision === 'reject' ? actorId : null,
        verifiedAt: decision === 'approve' || decision === 'reject' ? nowIso : null,
        updatedAt: nowIso,
      })
      .where(eq(chapters.id, entityId))
      .run();

    await this.recordAudit(actorId, `curriculum.chapter_${decision}`, 'chapter', entityId, {
      moduleId: existingChap.moduleId,
      parentChapterId: existingChap.parentChapterId ?? null,
      previousStatus: existingChap.verificationStatus,
      newStatus: nextStatus,
      sourceReference: effectiveSourceRef,
      verificationNote: verificationNote ?? '',
    });

    const refreshedChap = (await this.db.select().from(chapters).where(eq(chapters.id, entityId)).get())!;
    return { entityType: 'chapter', chapter: toChapterDto(refreshedChap) };
  }

  private async recordAudit(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>
  ): Promise<void> {
    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId,
        action,
        targetType,
        targetId,
        metadataJson: JSON.stringify(metadata),
      })
      .run();
  }
}
