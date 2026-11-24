import crypto from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import { auditLog, chapters, modules, universities } from '../db/schema';

export const moduleCreateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .regex(/^[A-Z0-9-]+$/, 'Code must be uppercase alphanumeric with hyphens'),
  studyYear: z.coerce.number().int().min(1).max(6),
  semester: z.coerce.number().int().min(1).max(2).default(1),
  titleFr: z.string().trim().min(2).max(160),
  titleAr: z.string().trim().min(2).max(160),
  descriptionFr: z.string().trim().max(500).default(''),
  descriptionAr: z.string().trim().max(500).default(''),
  coefficient: z.coerce.number().min(0.5).max(10).default(1),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
});

export const moduleUpdateSchema = moduleCreateSchema.partial().extend({
  isActive: z.boolean().optional(),
});

export const chapterCreateSchema = z.object({
  moduleId: z.string().trim().min(1),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(64)
    .regex(/^[a-z0-9-]+$/, 'Slug must be lowercase alphanumeric with hyphens'),
  titleFr: z.string().trim().min(2).max(180),
  titleAr: z.string().trim().min(2).max(180),
  summaryFr: z.string().trim().max(500).default(''),
  summaryAr: z.string().trim().max(500).default(''),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
});

export const chapterUpdateSchema = chapterCreateSchema.omit({ moduleId: true }).partial().extend({
  isActive: z.boolean().optional(),
});

export interface ChapterDto {
  id: string;
  moduleId: string;
  slug: string;
  titleFr: string;
  titleAr: string;
  summaryFr: string;
  summaryAr: string;
  sortOrder: number;
  isDemoSeed: boolean;
  isActive: boolean;
}

export interface ModuleWithChaptersDto {
  id: string;
  code: string;
  studyYear: number;
  semester: number;
  titleFr: string;
  titleAr: string;
  descriptionFr: string;
  descriptionAr: string;
  coefficient: number;
  sortOrder: number;
  isDemoSeed: boolean;
  isActive: boolean;
  chapters: ChapterDto[];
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

export class CurriculumService {
  private readonly db: AppDatabase;

  constructor(private readonly conn: DatabaseConnection) {
    this.db = conn.db;
  }

  listUniversities() {
    return this.db
      .select()
      .from(universities)
      .where(eq(universities.isActive, true))
      .orderBy(asc(universities.city))
      .all();
  }

  listCurriculum(studyYear?: number, includeInactive = false): ModuleWithChaptersDto[] {
    const allModules = this.db
      .select()
      .from(modules)
      .orderBy(asc(modules.studyYear), asc(modules.semester), asc(modules.sortOrder))
      .all()
      .filter((mod) => (studyYear ? mod.studyYear === studyYear : true))
      .filter((mod) => (includeInactive ? true : Boolean(mod.isActive)));

    const allChapters = this.db
      .select()
      .from(chapters)
      .orderBy(asc(chapters.sortOrder))
      .all()
      .filter((chap) => (includeInactive ? true : Boolean(chap.isActive)));

    const chaptersByModule = new Map<string, ChapterDto[]>();
    for (const chap of allChapters) {
      const list = chaptersByModule.get(chap.moduleId) ?? [];
      list.push({
        id: chap.id,
        moduleId: chap.moduleId,
        slug: chap.slug,
        titleFr: chap.titleFr,
        titleAr: chap.titleAr,
        summaryFr: chap.summaryFr,
        summaryAr: chap.summaryAr,
        sortOrder: chap.sortOrder,
        isDemoSeed: Boolean(chap.isDemoSeed),
        isActive: Boolean(chap.isActive),
      });
      chaptersByModule.set(chap.moduleId, list);
    }

    return allModules.map((mod) => ({
      id: mod.id,
      code: mod.code,
      studyYear: mod.studyYear,
      semester: mod.semester,
      titleFr: mod.titleFr,
      titleAr: mod.titleAr,
      descriptionFr: mod.descriptionFr,
      descriptionAr: mod.descriptionAr,
      coefficient: mod.coefficient,
      sortOrder: mod.sortOrder,
      isDemoSeed: Boolean(mod.isDemoSeed),
      isActive: Boolean(mod.isActive),
      chapters: chaptersByModule.get(mod.id) ?? [],
    }));
  }

  searchCurriculumFts(queryText: string, studyYear?: number): {
    modules: Array<{ id: string; code: string; studyYear: number; titleFr: string; titleAr: string }>;
    chapters: Array<{ id: string; moduleId: string; titleFr: string; titleAr: string; summaryFr: string; summaryAr: string }>;
  } {
    const ftsQuery = sanitizeFtsQuery(queryText);
    if (!ftsQuery) {
      return { modules: [], chapters: [] };
    }

    const matchedModules = this.conn.sqlite
      .prepare(
        `SELECT m.id, m.code, m.study_year as studyYear, m.title_fr as titleFr, m.title_ar as titleAr
         FROM modules_fts f
         JOIN modules m ON m.id = f.module_id
         WHERE modules_fts MATCH ?
           AND m.is_active = 1
           ${studyYear ? 'AND m.study_year = ?' : ''}
         ORDER BY bm25(modules_fts)
         LIMIT 20`
      )
      .all(...(studyYear ? [ftsQuery, studyYear] : [ftsQuery])) as Array<{
      id: string;
      code: string;
      studyYear: number;
      titleFr: string;
      titleAr: string;
    }>;

    const matchedChapters = this.conn.sqlite
      .prepare(
        `SELECT c.id, c.module_id as moduleId, c.title_fr as titleFr, c.title_ar as titleAr,
                c.summary_fr as summaryFr, c.summary_ar as summaryAr
         FROM chapters_fts f
         JOIN chapters c ON c.id = f.chapter_id
         JOIN modules m ON m.id = c.module_id
         WHERE chapters_fts MATCH ?
           AND c.is_active = 1
           AND m.is_active = 1
           ${studyYear ? 'AND m.study_year = ?' : ''}
         ORDER BY bm25(chapters_fts)
         LIMIT 30`
      )
      .all(...(studyYear ? [ftsQuery, studyYear] : [ftsQuery])) as Array<{
      id: string;
      moduleId: string;
      titleFr: string;
      titleAr: string;
      summaryFr: string;
      summaryAr: string;
    }>;

    return { modules: matchedModules, chapters: matchedChapters };
  }

  createModule(actorId: string, input: unknown): ModuleWithChaptersDto {
    const parsed = moduleCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid module data', 400);
    }

    const existing = this.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.code, parsed.data.code))
      .get();

    if (existing) {
      throw new CurriculumError(`Module code ${parsed.data.code} already exists`, 409);
    }

    const id = `mod-${crypto.randomUUID().slice(0, 8)}`;
    this.db
      .insert(modules)
      .values({
        id,
        ...parsed.data,
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    this.recordAudit(actorId, 'curriculum.module_created', 'module', id, {
      code: parsed.data.code,
      studyYear: parsed.data.studyYear,
    });

    const created = this.db.select().from(modules).where(eq(modules.id, id)).get()!;
    return {
      ...created,
      isDemoSeed: Boolean(created.isDemoSeed),
      isActive: Boolean(created.isActive),
      chapters: [],
    };
  }

  updateModule(actorId: string, moduleId: string, input: unknown): ModuleWithChaptersDto {
    const parsed = moduleUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid module update', 400);
    }

    const existing = this.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    if (!existing) {
      throw new CurriculumError('Module not found', 404);
    }

    this.db
      .update(modules)
      .set({
        ...parsed.data,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(modules.id, moduleId))
      .run();

    this.recordAudit(actorId, 'curriculum.module_updated', 'module', moduleId, parsed.data);

    const refreshed = this.listCurriculum(undefined, true).find((m) => m.id === moduleId);
    if (!refreshed) {
      throw new CurriculumError('Module not found after update', 404);
    }
    return refreshed;
  }

  deleteModule(actorId: string, moduleId: string): void {
    const existing = this.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    if (!existing) {
      throw new CurriculumError('Module not found', 404);
    }
    this.db.delete(modules).where(eq(modules.id, moduleId)).run();
    this.recordAudit(actorId, 'curriculum.module_deleted', 'module', moduleId, { code: existing.code });
  }

  createChapter(actorId: string, input: unknown): ChapterDto {
    const parsed = chapterCreateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid chapter data', 400);
    }

    const parentModule = this.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.id, parsed.data.moduleId))
      .get();
    if (!parentModule) {
      throw new CurriculumError('Parent module not found', 404);
    }

    const id = `chap-${crypto.randomUUID().slice(0, 8)}`;
    this.db
      .insert(chapters)
      .values({
        id,
        ...parsed.data,
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    this.recordAudit(actorId, 'curriculum.chapter_created', 'chapter', id, {
      moduleId: parsed.data.moduleId,
      slug: parsed.data.slug,
    });

    const created = this.db.select().from(chapters).where(eq(chapters.id, id)).get()!;
    return {
      ...created,
      isDemoSeed: Boolean(created.isDemoSeed),
      isActive: Boolean(created.isActive),
    };
  }

  updateChapter(actorId: string, chapterId: string, input: unknown): ChapterDto {
    const parsed = chapterUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new CurriculumError(parsed.error.issues[0]?.message ?? 'Invalid chapter update', 400);
    }

    const existing = this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get();
    if (!existing) {
      throw new CurriculumError('Chapter not found', 404);
    }

    this.db
      .update(chapters)
      .set({
        ...parsed.data,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(chapters.id, chapterId))
      .run();

    this.recordAudit(actorId, 'curriculum.chapter_updated', 'chapter', chapterId, parsed.data);

    const updated = this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get()!;
    return {
      ...updated,
      isDemoSeed: Boolean(updated.isDemoSeed),
      isActive: Boolean(updated.isActive),
    };
  }

  deleteChapter(actorId: string, chapterId: string): void {
    const existing = this.db.select().from(chapters).where(eq(chapters.id, chapterId)).get();
    if (!existing) {
      throw new CurriculumError('Chapter not found', 404);
    }
    this.db.delete(chapters).where(eq(chapters.id, chapterId)).run();
    this.recordAudit(actorId, 'curriculum.chapter_deleted', 'chapter', chapterId, {
      slug: existing.slug,
    });
  }

  private recordAudit(
    actorUserId: string,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown>
  ): void {
    this.db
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
