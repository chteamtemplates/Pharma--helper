import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { parseGoogleDriveUrl } from '../../lib/googleDriveUrl';
import type { DatabaseConnection } from '../db/client';
import {
  chapterPublishedSummaries,
  modules,
  questionOptions,
  questions,
  revisionResources,
  userQuestionState,
  userResourceProgress,
} from '../db/schema';
import { ensurePublicationSchema } from './studio-publication-service';
import { sortRevisionResourcesByTab } from '../../lib/revisionSort';
import {
  syncExistingContentToRevisionHub,
  reclassifyAndDeduplicateRevisionHub,
  type RevisionSyncResult,
  type RevisionReclassifyResult,
} from './revision-hub-sync';

export {
  syncExistingContentToRevisionHub,
  reclassifyAndDeduplicateRevisionHub,
  type RevisionSyncResult,
  type RevisionReclassifyResult,
};

export class RevisionHubError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'REVISION_HUB_ERROR'
  ) {
    super(message);
  }
}

export const revisionResourceTypeSchema = z.enum(['cours', 'td', 'tp', 'exam', 'qcm_bank']);
export const revisionSessionTypeSchema = z.enum(['normale', 'rattrapage']);
export const revisionFileFormatSchema = z.enum(['pdf', 'pptx', 'docx', 'html', 'other']);
export const revisionSemesterSchema = z.enum(['S1', 'S2', 'annual']);
export const revisionProgressStatusSchema = z.enum(['todo', 'done']);
export const revisionQuestionModeSchema = z.enum(['all', 'errors', 'bookmarks']);

export const progressUpsertSchema = z.object({
  resourceId: z.string().trim().min(1).max(160),
  status: revisionProgressStatusSchema,
});

export const adminCreateModuleSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9-]+$/, 'Slug may only contain lowercase letters, numbers, and hyphens'),
  name: z.string().trim().min(2).max(160),
  nameAr: z.string().trim().max(160).optional(),
  code: z.string().trim().min(2).max(40).optional(),
  yearLevel: z.coerce.number().int().min(1).max(6),
  semester: revisionSemesterSchema.default('S1'),
  coefficient: z.coerce.number().min(0).max(50).nullable().optional(),
  hoursCours: z.coerce.number().int().min(0).max(1000).nullable().optional(),
  hoursTd: z.coerce.number().int().min(0).max(1000).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(10000).default(0),
});

export const adminUpdateModuleSchema = adminCreateModuleSchema.partial().refine(
  (data) => Object.keys(data).length > 0,
  'At least one field must be provided'
);

export const adminCreateResourceSchema = z.object({
  moduleId: z.string().trim().min(1).max(160),
  type: revisionResourceTypeSchema,
  title: z.string().trim().min(2).max(240),
  chapterOrder: z.coerce.number().int().min(0).max(10000).default(0),
  examYear: z.coerce.number().int().min(1980).max(2100).nullable().optional(),
  sessionType: revisionSessionTypeSchema.nullable().optional(),
  fileUrl: z.string().trim().min(1).max(2048),
  correctionUrl: z.string().trim().max(2048).nullable().optional().or(z.literal('')),
  fileFormat: revisionFileFormatSchema.default('pdf'),
  fileSizeMb: z.coerce.number().min(0).max(5000).nullable().optional(),
  isScanned: z.boolean().default(false),
  isExternalShared: z.boolean().default(false),
  summaryMd: z.string().max(100000).nullable().optional(),
  isPublished: z.boolean().default(true),
});

export const adminUpdateResourceSchema = adminCreateResourceSchema
  .omit({ moduleId: true })
  .partial()
  .extend({ moduleId: z.string().trim().min(1).max(160).optional() })
  .refine((data) => Object.keys(data).length > 0, 'At least one field must be provided');

export const revisionQuestionsQuerySchema = z.object({
  moduleId: z.string().trim().min(1).max(160).optional(),
  resourceId: z.string().trim().min(1).max(160).optional(),
  mode: revisionQuestionModeSchema.default('all'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function slugifyModuleName(raw: string): string {
  const normalized = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return normalized.length >= 2 ? normalized : 'module';
}

/**
 * Safely backfills NULL or empty `modules.slug` values using normalized module names
 * and numeric suffixes (-2, -3, ...) to preserve `uq_modules_slug`.
 */
export async function backfillMissingModuleSlugs(conn: DatabaseConnection): Promise<number> {
  const allModulesForSlug = await conn.queryAll<{
    id: string;
    slug: string | null;
    title_fr: string | null;
    official_name: string | null;
    code: string | null;
  }>(
    'SELECT "id", "slug", "title_fr", "official_name", "code" FROM "modules" ORDER BY "sort_order" ASC, "id" ASC'
  );

  const usedSlugs = new Set<string>();
  const missingSlugRows: typeof allModulesForSlug = [];
  for (const row of allModulesForSlug) {
    const existingSlug = row.slug?.trim().toLowerCase();
    if (existingSlug) {
      usedSlugs.add(existingSlug);
    } else {
      missingSlugRows.push(row);
    }
  }

  let updated = 0;
  for (const row of missingSlugRows) {
    const base = slugifyModuleName(row.title_fr || row.official_name || row.code || row.id);
    let candidate = base;
    let suffix = 2;
    while (usedSlugs.has(candidate)) {
      candidate = `${base.slice(0, 56)}-${suffix}`;
      suffix += 1;
    }
    try {
      await conn.execute(
        'UPDATE "modules" SET "slug" = ? WHERE "id" = ? AND ("slug" IS NULL OR trim("slug") = \'\')',
        [candidate, row.id]
      );
      usedSlugs.add(candidate);
      updated += 1;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (!/unique constraint/i.test(msg)) {
        throw err;
      }
    }
  }
  return updated;
}

const schemaReadyByConn = new WeakMap<DatabaseConnection, Promise<void>>();

/**
 * Ensures Phase 1 Révision Hub schema exists on both local SQLite and remote Turso
 * (including Vercel serverless cold starts where migration CLI may not have run yet),
 * and safely backfills any NULL/empty `modules.slug` values without collisions.
 */
export function ensureRevisionHubSchema(conn: DatabaseConnection): Promise<void> {
  const existing = schemaReadyByConn.get(conn);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    const moduleCols = await conn.queryAll<{ name?: string }>('PRAGMA table_info("modules")');
    const existingModuleColNames = new Set(moduleCols.map((c) => String(c.name ?? '').toLowerCase()));

    for (const [colName, ddl] of [
      ['slug', 'ALTER TABLE "modules" ADD COLUMN "slug" text'],
      ['hours_cours', 'ALTER TABLE "modules" ADD COLUMN "hours_cours" integer'],
      ['hours_td', 'ALTER TABLE "modules" ADD COLUMN "hours_td" integer'],
    ] as const) {
      if (!existingModuleColNames.has(colName)) {
        try {
          await conn.execute(ddl);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err ?? '');
          if (!/duplicate column name/i.test(msg)) throw err;
        }
      }
    }
    await conn.execute(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_modules_slug" ON "modules" ("slug") WHERE "slug" IS NOT NULL'
    );

    await backfillMissingModuleSlugs(conn);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "revision_resources" (
        "id" text PRIMARY KEY NOT NULL,
        "module_id" text NOT NULL,
        "type" text NOT NULL CHECK ("type" IN ('cours', 'td', 'tp', 'exam', 'qcm_bank')),
        "title" text NOT NULL,
        "chapter_order" integer NOT NULL DEFAULT 0,
        "exam_year" integer,
        "session_type" text CHECK ("session_type" IS NULL OR "session_type" IN ('normale', 'rattrapage')),
        "file_url" text NOT NULL,
        "preview_url" text,
        "download_url" text,
        "correction_url" text,
        "file_format" text NOT NULL DEFAULT 'pdf' CHECK ("file_format" IN ('pdf', 'pptx', 'docx', 'html', 'other')),
        "file_size_mb" real,
        "is_scanned" integer NOT NULL DEFAULT 0,
        "is_external_shared" integer NOT NULL DEFAULT 0,
        "summary_md" text,
        "is_published" integer NOT NULL DEFAULT 1,
        "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        "updated_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        FOREIGN KEY ("module_id") REFERENCES "modules"("id") ON UPDATE no action ON DELETE cascade
      )
    `);
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_revision_resources_module_type_order" ON "revision_resources" ("module_id", "type", "chapter_order")'
    );
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_revision_resources_module_published" ON "revision_resources" ("module_id", "is_published")'
    );

    const questionCols = await conn.queryAll<{ name?: string }>('PRAGMA table_info("questions")');
    const hasResourceId = questionCols.some(
      (c) => String(c.name ?? '').toLowerCase() === 'resource_id'
    );
    if (!hasResourceId) {
      try {
        await conn.execute(
          'ALTER TABLE "questions" ADD COLUMN "resource_id" text REFERENCES "revision_resources"("id") ON DELETE set null'
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (!/duplicate column name/i.test(msg)) throw err;
      }
    }
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_questions_resource_id" ON "questions" ("resource_id")'
    );

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "user_resource_progress" (
        "user_id" text NOT NULL,
        "resource_id" text NOT NULL,
        "status" text NOT NULL DEFAULT 'todo' CHECK ("status" IN ('todo', 'done')),
        "last_opened_at" text,
        "completed_at" text,
        PRIMARY KEY ("user_id", "resource_id"),
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY ("resource_id") REFERENCES "revision_resources"("id") ON UPDATE no action ON DELETE cascade
      )
    `);
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_user_resource_progress_resource" ON "user_resource_progress" ("resource_id")'
    );

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "user_question_state" (
        "user_id" text NOT NULL,
        "question_id" text NOT NULL,
        "wrong_count" integer NOT NULL DEFAULT 0,
        "correct_count" integer NOT NULL DEFAULT 0,
        "is_bookmarked" integer NOT NULL DEFAULT 0,
        "last_attempt_at" text,
        PRIMARY KEY ("user_id", "question_id"),
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON UPDATE no action ON DELETE cascade,
        FOREIGN KEY ("question_id") REFERENCES "questions"("id") ON UPDATE no action ON DELETE cascade
      )
    `);
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_user_question_state_user_wrong" ON "user_question_state" ("user_id", "wrong_count")'
    );
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_user_question_state_user_bookmarked" ON "user_question_state" ("user_id", "is_bookmarked")'
    );

    // Run idempotent auto-sync + strict reclassification/deduplication once per cold start
    try {
      const syncResult = await syncExistingContentToRevisionHub(conn);
      const reclassResult = await reclassifyAndDeduplicateRevisionHub(conn);
      if (
        syncResult.insertedTotal > 0 ||
        reclassResult.reclassifiedCount > 0 ||
        reclassResult.deduplicatedCount > 0
      ) {
        console.info(
          `[revision-hub-sync] Auto-sync: +${syncResult.insertedTotal} inserted, ${reclassResult.reclassifiedCount} reclassified, ${reclassResult.deduplicatedCount} duplicates merged (total=${reclassResult.totalAfter})`
        );
      }
    } catch (syncErr) {
      console.error('[revision-hub-sync] Auto-sync failed during schema initialization:', syncErr);
    }
  })().catch((err) => {
    schemaReadyByConn.delete(conn);
    throw err;
  });

  schemaReadyByConn.set(conn, initPromise);
  return initPromise;
}

function mapSemesterStatus(row: typeof modules.$inferSelect): 'S1' | 'S2' | 'annual' {
  if (row.semesterStatus === 'annual') return 'annual';
  if (row.semesterStatus === 's2' || row.semester === 2) return 'S2';
  return 'S1';
}

function semesterToColumns(sem: 'S1' | 'S2' | 'annual'): {
  semester: number;
  semesterStatus: 's1' | 's2' | 'annual';
} {
  if (sem === 'annual') return { semester: 1, semesterStatus: 'annual' };
  if (sem === 'S2') return { semester: 2, semesterStatus: 's2' };
  return { semester: 1, semesterStatus: 's1' };
}

function formatModuleDto(row: typeof modules.$inferSelect) {
  const fallbackSlug =
    row.slug?.trim() ||
    slugifyModuleName(row.titleFr || row.officialName || row.code || row.id) ||
    row.id;
  return {
    id: row.id,
    slug: fallbackSlug,
    code: row.code,
    name: row.titleFr || row.officialName || row.code,
    nameAr: row.titleAr || row.titleFr || row.code,
    yearLevel: row.studyYear,
    semester: mapSemesterStatus(row),
    coefficient: row.coefficient ?? null,
    hoursCours: row.hoursCours ?? null,
    hoursTd: row.hoursTd ?? null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt,
  };
}

function safeParseDrive(url: string, fieldName: string) {
  try {
    return parseGoogleDriveUrl(url);
  } catch (err) {
    throw new RevisionHubError(
      `Invalid ${fieldName}: ${err instanceof Error ? err.message : 'invalid URL'}`,
      400,
      'INVALID_URL'
    );
  }
}

export class RevisionHubService {
  constructor(private readonly conn: DatabaseConnection) {}

  async listModulesWithStats(userId: string, yearLevel: number) {
    await ensureRevisionHubSchema(this.conn);

    const moduleRows = await this.conn.db
      .select()
      .from(modules)
      .where(and(eq(modules.studyYear, yearLevel), eq(modules.isActive, true)))
      .orderBy(asc(modules.sortOrder), asc(modules.titleFr))
      .all();

    if (moduleRows.length === 0) {
      return { year: yearLevel, modules: [] };
    }

    const moduleIds = moduleRows.map((m) => m.id);

    const resourceCounts = await this.conn.db
      .select({
        moduleId: revisionResources.moduleId,
        type: revisionResources.type,
        count: sql<number>`count(*)`,
      })
      .from(revisionResources)
      .where(
        and(inArray(revisionResources.moduleId, moduleIds), eq(revisionResources.isPublished, true))
      )
      .groupBy(revisionResources.moduleId, revisionResources.type)
      .all();

    const completedCounts = await this.conn.db
      .select({
        moduleId: revisionResources.moduleId,
        count: sql<number>`count(*)`,
      })
      .from(userResourceProgress)
      .innerJoin(revisionResources, eq(userResourceProgress.resourceId, revisionResources.id))
      .where(
        and(
          eq(userResourceProgress.userId, userId),
          eq(userResourceProgress.status, 'done'),
          eq(revisionResources.isPublished, true),
          inArray(revisionResources.moduleId, moduleIds)
        )
      )
      .groupBy(revisionResources.moduleId)
      .all();

    const questionCounts = await this.conn.db
      .select({
        moduleId: questions.moduleId,
        count: sql<number>`count(*)`,
      })
      .from(questions)
      .where(and(inArray(questions.moduleId, moduleIds), eq(questions.status, 'published')))
      .groupBy(questions.moduleId)
      .all();

    const userQuestionAgg = await this.conn.db
      .select({
        moduleId: questions.moduleId,
        totalCorrect: sql<number>`coalesce(sum(${userQuestionState.correctCount}), 0)`,
        totalWrong: sql<number>`coalesce(sum(${userQuestionState.wrongCount}), 0)`,
        wrongQuestionsCount: sql<number>`sum(case when ${userQuestionState.wrongCount} > 0 then 1 else 0 end)`,
        bookmarkedCount: sql<number>`sum(case when ${userQuestionState.isBookmarked} = 1 then 1 else 0 end)`,
      })
      .from(userQuestionState)
      .innerJoin(questions, eq(userQuestionState.questionId, questions.id))
      .where(
        and(eq(userQuestionState.userId, userId), inArray(questions.moduleId, moduleIds))
      )
      .groupBy(questions.moduleId)
      .all();

    const resourceCountMap = new Map<
      string,
      { cours: number; td: number; tp: number; exam: number; qcm_bank: number }
    >();
    for (const row of resourceCounts) {
      const entry = resourceCountMap.get(row.moduleId) ?? {
        cours: 0,
        td: 0,
        tp: 0,
        exam: 0,
        qcm_bank: 0,
      };
      entry[row.type] = Number(row.count);
      resourceCountMap.set(row.moduleId, entry);
    }

    const completedMap = new Map<string, number>();
    for (const row of completedCounts) {
      completedMap.set(row.moduleId, Number(row.count));
    }

    const questionCountMap = new Map<string, number>();
    for (const row of questionCounts) {
      questionCountMap.set(row.moduleId, Number(row.count));
    }

    const userStateMap = new Map<
      string,
      {
        totalCorrect: number;
        totalWrong: number;
        wrongQuestionsCount: number;
        bookmarkedCount: number;
      }
    >();
    for (const row of userQuestionAgg) {
      userStateMap.set(row.moduleId, {
        totalCorrect: Number(row.totalCorrect ?? 0),
        totalWrong: Number(row.totalWrong ?? 0),
        wrongQuestionsCount: Number(row.wrongQuestionsCount ?? 0),
        bookmarkedCount: Number(row.bookmarkedCount ?? 0),
      });
    }

    return {
      year: yearLevel,
      modules: moduleRows.map((m) => {
        const rc = resourceCountMap.get(m.id) ?? {
          cours: 0,
          td: 0,
          tp: 0,
          exam: 0,
          qcm_bank: 0,
        };
        const totalPublishedResources = rc.cours + rc.td + rc.tp + rc.exam + rc.qcm_bank;
        const completedCount = completedMap.get(m.id) ?? 0;
        const qs = userStateMap.get(m.id) ?? {
          totalCorrect: 0,
          totalWrong: 0,
          wrongQuestionsCount: 0,
          bookmarkedCount: 0,
        };
        const totalAttempts = qs.totalCorrect + qs.totalWrong;
        const accuracyPct =
          totalAttempts > 0 ? Math.round((qs.totalCorrect / totalAttempts) * 100) : null;

        return {
          ...formatModuleDto(m),
          stats: {
            totalCours: rc.cours,
            totalTd: rc.td,
            totalTp: rc.tp,
            totalExam: rc.exam,
            totalQcmBank: rc.qcm_bank,
            totalPublishedResources,
            completedCount,
            totalQuestions: questionCountMap.get(m.id) ?? 0,
            accuracyPct,
            wrongCount: qs.wrongQuestionsCount,
            bookmarkedCount: qs.bookmarkedCount,
          },
        };
      }),
    };
  }

  async getModuleDetailBySlug(userId: string, slugOrCode: string, includeUnpublished = false) {
    await ensureRevisionHubSchema(this.conn);

    const normalized = slugOrCode.trim();
    const lowered = normalized.toLowerCase();
    const mod = await this.conn.db
      .select()
      .from(modules)
      .where(
        or(
          eq(modules.slug, lowered),
          eq(modules.slug, normalized),
          eq(modules.code, normalized.toUpperCase()),
          eq(modules.code, normalized),
          eq(modules.id, normalized)
        )
      )
      .get();

    if (!mod) {
      throw new RevisionHubError('Module not found', 404, 'MODULE_NOT_FOUND');
    }

    const resourceFilter = includeUnpublished
      ? eq(revisionResources.moduleId, mod.id)
      : and(eq(revisionResources.moduleId, mod.id), eq(revisionResources.isPublished, true));

    const resourceRows = await this.conn.db
      .select()
      .from(revisionResources)
      .where(resourceFilter)
      .orderBy(asc(revisionResources.chapterOrder), desc(revisionResources.examYear), asc(revisionResources.title))
      .all();

    const resourceIds = resourceRows.map((r) => r.id);

    const progressMap = new Map<
      string,
      { status: 'todo' | 'done'; lastOpenedAt: string | null; completedAt: string | null }
    >();
    const linkedQuestionCountMap = new Map<string, number>();
    const publishedSummaryMap = new Map<string, 'mix' | 'fr' | 'ar' | 'en'>();

    if (resourceIds.length > 0) {
      await ensurePublicationSchema(this.conn);

      const [progressRows, qCounts, summaryRows] = await Promise.all([
        this.conn.db
          .select()
          .from(userResourceProgress)
          .where(
            and(
              eq(userResourceProgress.userId, userId),
              inArray(userResourceProgress.resourceId, resourceIds)
            )
          )
          .all(),
        this.conn.db
          .select({
            resourceId: questions.resourceId,
            count: sql<number>`count(*)`,
          })
          .from(questions)
          .where(
            and(
              inArray(questions.resourceId, resourceIds),
              eq(questions.status, 'published')
            )
          )
          .groupBy(questions.resourceId)
          .all(),
        this.conn.db
          .select({
            resourceId: chapterPublishedSummaries.resourceId,
            language: chapterPublishedSummaries.language,
          })
          .from(chapterPublishedSummaries)
          .where(inArray(chapterPublishedSummaries.resourceId, resourceIds))
          .all(),
      ]);

      for (const row of progressRows) {
        progressMap.set(row.resourceId, {
          status: row.status === 'done' ? 'done' : 'todo',
          lastOpenedAt: row.lastOpenedAt ?? null,
          completedAt: row.completedAt ?? null,
        });
      }
      for (const row of qCounts) {
        if (row.resourceId) {
          linkedQuestionCountMap.set(row.resourceId, Number(row.count));
        }
      }
      for (const row of summaryRows) {
        publishedSummaryMap.set(row.resourceId, row.language);
      }
    }

    type RevisionResourceDetailItem = {
      id: string;
      moduleId: string;
      type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
      title: string;
      chapterOrder: number;
      examYear: number | null;
      sessionType: 'normale' | 'rattrapage' | null;
      fileUrl: string;
      previewUrl: string | null;
      downloadUrl: string | null;
      correctionUrl: string | null;
      fileFormat: 'pdf' | 'pptx' | 'docx' | 'html' | 'other';
      fileSizeMb: number | null;
      isScanned: boolean;
      isExternalShared: boolean;
      summaryMd: string | null;
      isPublished: boolean;
      createdAt: string;
      updatedAt: string;
      progress: {
        status: 'todo' | 'done';
        lastOpenedAt: string | null;
        completedAt: string | null;
      };
      linkedQuestionCount: number;
      hasPublishedSummary: boolean;
      summaryLanguage: 'mix' | 'fr' | 'ar' | 'en' | null;
    };

    const grouped: Record<
      'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank',
      RevisionResourceDetailItem[]
    > = {
      cours: [],
      td: [],
      tp: [],
      exam: [],
      qcm_bank: [],
    };

    let completedCount = 0;
    for (const r of resourceRows) {
      const prog = progressMap.get(r.id) ?? {
        status: 'todo' as const,
        lastOpenedAt: null,
        completedAt: null,
      };
      if (prog.status === 'done') completedCount += 1;

      grouped[r.type].push({
        id: r.id,
        moduleId: r.moduleId,
        type: r.type,
        title: r.title,
        chapterOrder: r.chapterOrder,
        examYear: r.examYear ?? null,
        sessionType: r.sessionType ?? null,
        fileUrl: r.fileUrl,
        previewUrl: r.previewUrl ?? null,
        downloadUrl: r.downloadUrl ?? null,
        correctionUrl: r.correctionUrl ?? null,
        fileFormat: r.fileFormat,
        fileSizeMb: r.fileSizeMb ?? null,
        isScanned: Boolean(r.isScanned),
        isExternalShared: Boolean(r.isExternalShared),
        summaryMd: r.summaryMd ?? null,
        isPublished: Boolean(r.isPublished),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
        progress: prog,
        linkedQuestionCount: linkedQuestionCountMap.get(r.id) ?? 0,
        hasPublishedSummary: publishedSummaryMap.has(r.id),
        summaryLanguage: publishedSummaryMap.get(r.id) ?? null,
      });
    }

    const sortedGrouped = {
      cours: sortRevisionResourcesByTab(grouped.cours, 'cours'),
      td: sortRevisionResourcesByTab(grouped.td, 'td'),
      tp: sortRevisionResourcesByTab(grouped.tp, 'tp'),
      exam: sortRevisionResourcesByTab(grouped.exam, 'exam'),
      qcm_bank: sortRevisionResourcesByTab(grouped.qcm_bank, 'qcm_bank'),
    };

    return {
      module: formatModuleDto(mod),
      resources: sortedGrouped,
      stats: {
        totalPublishedResources: resourceRows.filter((r) => r.isPublished).length,
        completedCount,
      },
    };
  }

  async getResourceById(resourceId: string, includeUnpublished = false) {
    await ensureRevisionHubSchema(this.conn);
    const trimmed = resourceId.trim();
    if (!trimmed) {
      throw new RevisionHubError('Resource ID is required', 400, 'INVALID_RESOURCE_ID');
    }

    const conditions = [eq(revisionResources.id, trimmed)];
    if (!includeUnpublished) {
      conditions.push(eq(revisionResources.isPublished, true));
    }

    const row = await this.conn.db
      .select({
        id: revisionResources.id,
        moduleId: revisionResources.moduleId,
        moduleName: modules.titleFr,
        moduleNameAr: modules.titleAr,
        moduleCode: modules.code,
        moduleSlug: modules.slug,
        yearLevel: modules.studyYear,
        type: revisionResources.type,
        title: revisionResources.title,
        summaryMd: revisionResources.summaryMd,
        fileFormat: revisionResources.fileFormat,
        fileSizeMb: revisionResources.fileSizeMb,
        isScanned: revisionResources.isScanned,
        previewUrl: revisionResources.previewUrl,
        fileUrl: revisionResources.fileUrl,
        downloadUrl: revisionResources.downloadUrl,
        correctionUrl: revisionResources.correctionUrl,
        chapterOrder: revisionResources.chapterOrder,
        examYear: revisionResources.examYear,
        sessionType: revisionResources.sessionType,
        isPublished: revisionResources.isPublished,
      })
      .from(revisionResources)
      .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
      .where(and(...conditions))
      .get();

    if (!row) {
      throw new RevisionHubError('Resource not found', 404, 'RESOURCE_NOT_FOUND');
    }

    const moduleName = row.moduleName || row.moduleCode;
    return {
      id: row.id,
      module_id: row.moduleId,
      module_name: moduleName,
      module_name_ar: row.moduleNameAr || moduleName,
      module_slug:
        row.moduleSlug?.trim() || slugifyModuleName(row.moduleName || row.moduleCode || row.moduleId),
      year_level: row.yearLevel,
      type: row.type,
      title: row.title,
      summary_md: row.summaryMd ?? null,
      file_format: row.fileFormat,
      file_size_mb: row.fileSizeMb ?? null,
      is_scanned: Boolean(row.isScanned),
      preview_url: row.previewUrl ?? null,
      view_url: row.fileUrl,
      download_url: row.downloadUrl ?? null,
      correction_url: row.correctionUrl ?? null,
      chapter_order: row.chapterOrder,
      exam_year: row.examYear ?? null,
      session_type: row.sessionType ?? null,
      is_published: Boolean(row.isPublished),
    };
  }

  async searchResources(query: string, yearLevel?: number, includeUnpublished = false) {
    await ensureRevisionHubSchema(this.conn);
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      return { results: [] };
    }
    const pattern = `%${trimmed.replace(/[%_]/g, '')}%`;
    const conditions = [
      eq(modules.isActive, true),
      sql`lower(${revisionResources.title}) like lower(${pattern})`,
    ];
    if (yearLevel !== undefined) {
      conditions.push(eq(modules.studyYear, yearLevel));
    }
    if (!includeUnpublished) {
      conditions.push(eq(revisionResources.isPublished, true));
    }

    const rows = await this.conn.db
      .select({
        id: revisionResources.id,
        title: revisionResources.title,
        type: revisionResources.type,
        fileFormat: revisionResources.fileFormat,
        examYear: revisionResources.examYear,
        moduleId: modules.id,
        moduleSlug: modules.slug,
        moduleCode: modules.code,
        moduleName: modules.titleFr,
        yearLevel: modules.studyYear,
      })
      .from(revisionResources)
      .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
      .where(and(...conditions))
      .orderBy(asc(revisionResources.chapterOrder), asc(revisionResources.title))
      .limit(12)
      .all();

    return {
      results: rows.map((r) => ({
        id: r.id,
        title: r.title,
        type: r.type,
        fileFormat: r.fileFormat,
        examYear: r.examYear ?? null,
        moduleId: r.moduleId,
        moduleSlug: r.moduleSlug?.trim() || slugifyModuleName(r.moduleName || r.moduleCode || r.moduleId),
        moduleName: r.moduleName || r.moduleCode,
        yearLevel: r.yearLevel,
      })),
    };
  }

  async upsertProgress(userId: string, input: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = progressUpsertSchema.safeParse(input);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid progress payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const resource = await this.conn.db
      .select({ id: revisionResources.id })
      .from(revisionResources)
      .where(eq(revisionResources.id, parsed.data.resourceId))
      .get();
    if (!resource) {
      throw new RevisionHubError('Revision resource not found', 404, 'RESOURCE_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const completedAt = parsed.data.status === 'done' ? nowIso : null;

    await this.conn.db
      .insert(userResourceProgress)
      .values({
        userId,
        resourceId: parsed.data.resourceId,
        status: parsed.data.status,
        lastOpenedAt: nowIso,
        completedAt,
      })
      .onConflictDoUpdate({
        target: [userResourceProgress.userId, userResourceProgress.resourceId],
        set: {
          status: parsed.data.status,
          lastOpenedAt: nowIso,
          completedAt,
        },
      })
      .run();

    return {
      resourceId: parsed.data.resourceId,
      status: parsed.data.status,
      lastOpenedAt: nowIso,
      completedAt,
    };
  }

  async listQuestions(userId: string, rawQuery: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = revisionQuestionsQuerySchema.safeParse(rawQuery);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid query parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { moduleId, resourceId, mode, limit } = parsed.data;
    const baseConditions = [eq(questions.status, 'published')];
    if (moduleId) baseConditions.push(eq(questions.moduleId, moduleId));
    if (resourceId) baseConditions.push(eq(questions.resourceId, resourceId));

    let rows: Array<{
      question: typeof questions.$inferSelect;
      state: typeof userQuestionState.$inferSelect | null;
    }>;

    if (mode === 'errors') {
      rows = await this.conn.db
        .select({ question: questions, state: userQuestionState })
        .from(questions)
        .innerJoin(
          userQuestionState,
          and(
            eq(userQuestionState.questionId, questions.id),
            eq(userQuestionState.userId, userId)
          )
        )
        .where(and(...baseConditions, sql`${userQuestionState.wrongCount} > 0`))
        .orderBy(desc(userQuestionState.wrongCount), desc(userQuestionState.lastAttemptAt))
        .limit(limit)
        .all();
    } else if (mode === 'bookmarks') {
      rows = await this.conn.db
        .select({ question: questions, state: userQuestionState })
        .from(questions)
        .innerJoin(
          userQuestionState,
          and(
            eq(userQuestionState.questionId, questions.id),
            eq(userQuestionState.userId, userId)
          )
        )
        .where(and(...baseConditions, eq(userQuestionState.isBookmarked, true)))
        .orderBy(desc(userQuestionState.lastAttemptAt), desc(questions.updatedAt))
        .limit(limit)
        .all();
    } else {
      rows = await this.conn.db
        .select({ question: questions, state: userQuestionState })
        .from(questions)
        .leftJoin(
          userQuestionState,
          and(
            eq(userQuestionState.questionId, questions.id),
            eq(userQuestionState.userId, userId)
          )
        )
        .where(and(...baseConditions))
        .orderBy(asc(questions.createdAt))
        .limit(limit)
        .all();
    }

    const qIds = rows.map((r) => r.question.id);
    const optionsByQuestion = new Map<string, Array<typeof questionOptions.$inferSelect>>();
    if (qIds.length > 0) {
      const optionRows = await this.conn.db
        .select()
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, qIds))
        .orderBy(asc(questionOptions.sortOrder), asc(questionOptions.label))
        .all();
      for (const opt of optionRows) {
        const list = optionsByQuestion.get(opt.questionId) ?? [];
        list.push(opt);
        optionsByQuestion.set(opt.questionId, list);
      }
    }

    return {
      mode,
      count: rows.length,
      questions: rows.map(({ question, state }) => ({
        id: question.id,
        moduleId: question.moduleId,
        chapterId: question.chapterId ?? null,
        resourceId: question.resourceId ?? null,
        questionType: question.questionType,
        scoringMode: question.scoringMode,
        language: question.language,
        stem: question.stem,
        explanation: question.explanation,
        hasOfficialCorrige: Boolean(question.hasOfficialCorrige),
        difficulty: question.difficulty,
        imageUrl: question.imageUrl ?? null,
        options: (optionsByQuestion.get(question.id) ?? []).map((o) => ({
          label: o.label,
          optionText: o.optionText,
          isCorrect: Boolean(o.isCorrect),
        })),
        userState: {
          wrongCount: state?.wrongCount ?? 0,
          correctCount: state?.correctCount ?? 0,
          isBookmarked: Boolean(state?.isBookmarked),
          lastAttemptAt: state?.lastAttemptAt ?? null,
        },
      })),
    };
  }

  async toggleBookmark(userId: string, questionId: string) {
    await ensureRevisionHubSchema(this.conn);

    const question = await this.conn.db
      .select({ id: questions.id })
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();
    if (!question) {
      throw new RevisionHubError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }

    const existing = await this.conn.db
      .select()
      .from(userQuestionState)
      .where(
        and(eq(userQuestionState.userId, userId), eq(userQuestionState.questionId, questionId))
      )
      .get();

    const nextBookmarked = !Boolean(existing?.isBookmarked);

    await this.conn.db
      .insert(userQuestionState)
      .values({
        userId,
        questionId,
        wrongCount: 0,
        correctCount: 0,
        isBookmarked: nextBookmarked,
        lastAttemptAt: null,
      })
      .onConflictDoUpdate({
        target: [userQuestionState.userId, userQuestionState.questionId],
        set: { isBookmarked: nextBookmarked },
      })
      .run();

    return {
      questionId,
      isBookmarked: nextBookmarked,
    };
  }

  // --------------------------------------------------------------------------
  // Admin-only CRUD
  // --------------------------------------------------------------------------

  async adminCreateModule(input: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = adminCreateModuleSchema.safeParse(input);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid module data',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const code = (data.code ?? data.slug).toUpperCase();
    const id = `mod-${crypto.randomUUID()}`;
    const semCols = semesterToColumns(data.semester);

    try {
      await this.conn.db
        .insert(modules)
        .values({
          id,
          code,
          slug: data.slug,
          officialName: data.name,
          studyYear: data.yearLevel,
          semester: semCols.semester,
          semesterStatus: semCols.semesterStatus,
          titleFr: data.name,
          titleAr: data.nameAr ?? data.name,
          coefficient: data.coefficient ?? 1,
          hoursCours: data.hoursCours ?? null,
          hoursTd: data.hoursTd ?? null,
          sortOrder: data.sortOrder,
          isActive: true,
        })
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/unique constraint|sqlite_constraint_unique/i.test(msg)) {
        throw new RevisionHubError(
          'A module with this slug or code already exists',
          409,
          'MODULE_CONFLICT'
        );
      }
      throw err;
    }

    const created = await this.conn.db.select().from(modules).where(eq(modules.id, id)).get();
    return formatModuleDto(created!);
  }

  async adminUpdateModule(moduleId: string, input: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = adminUpdateModuleSchema.safeParse(input);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid module update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.conn.db
      .select()
      .from(modules)
      .where(eq(modules.id, moduleId))
      .get();
    if (!existing) {
      throw new RevisionHubError('Module not found', 404, 'MODULE_NOT_FOUND');
    }

    const data = parsed.data;
    const updates: Partial<typeof modules.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };
    if (data.slug !== undefined) updates.slug = data.slug;
    if (data.code !== undefined) updates.code = data.code.toUpperCase();
    if (data.name !== undefined) {
      updates.titleFr = data.name;
      updates.officialName = data.name;
    }
    if (data.nameAr !== undefined) updates.titleAr = data.nameAr;
    if (data.yearLevel !== undefined) updates.studyYear = data.yearLevel;
    if (data.semester !== undefined) {
      const semCols = semesterToColumns(data.semester);
      updates.semester = semCols.semester;
      updates.semesterStatus = semCols.semesterStatus;
    }
    if (data.coefficient !== undefined && data.coefficient !== null) {
      updates.coefficient = data.coefficient;
    }
    if (data.hoursCours !== undefined) updates.hoursCours = data.hoursCours;
    if (data.hoursTd !== undefined) updates.hoursTd = data.hoursTd;
    if (data.sortOrder !== undefined) updates.sortOrder = data.sortOrder;

    try {
      await this.conn.db.update(modules).set(updates).where(eq(modules.id, moduleId)).run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/unique constraint|sqlite_constraint_unique/i.test(msg)) {
        throw new RevisionHubError(
          'A module with this slug or code already exists',
          409,
          'MODULE_CONFLICT'
        );
      }
      throw err;
    }

    const updated = await this.conn.db.select().from(modules).where(eq(modules.id, moduleId)).get();
    return formatModuleDto(updated!);
  }

  async adminDeleteModule(moduleId: string) {
    await ensureRevisionHubSchema(this.conn);

    const existing = await this.conn.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.id, moduleId))
      .get();
    if (!existing) {
      throw new RevisionHubError('Module not found', 404, 'MODULE_NOT_FOUND');
    }
    await this.conn.db.delete(modules).where(eq(modules.id, moduleId)).run();
    return { deleted: true, id: moduleId };
  }

  async adminCreateResource(input: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = adminCreateResourceSchema.safeParse(input);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid resource data',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const mod = await this.conn.db
      .select({ id: modules.id })
      .from(modules)
      .where(eq(modules.id, data.moduleId))
      .get();
    if (!mod) {
      throw new RevisionHubError('Target module not found', 404, 'MODULE_NOT_FOUND');
    }

    const parsedFile = safeParseDrive(data.fileUrl, 'fileUrl');
    const parsedCorrection =
      data.correctionUrl && data.correctionUrl.trim().length > 0
        ? safeParseDrive(data.correctionUrl, 'correctionUrl')
        : null;

    const id = `rres-${crypto.randomUUID()}`;
    const nowIso = new Date().toISOString();

    await this.conn.db
      .insert(revisionResources)
      .values({
        id,
        moduleId: data.moduleId,
        type: data.type,
        title: data.title,
        chapterOrder: data.chapterOrder,
        examYear: data.examYear ?? null,
        sessionType: data.sessionType ?? null,
        fileUrl: parsedFile.viewUrl,
        previewUrl: parsedFile.previewUrl,
        downloadUrl: parsedFile.downloadUrl,
        correctionUrl: parsedCorrection ? parsedCorrection.viewUrl : null,
        fileFormat: data.fileFormat,
        fileSizeMb: data.fileSizeMb ?? null,
        isScanned: data.isScanned,
        isExternalShared: data.isExternalShared,
        summaryMd: data.summaryMd ?? null,
        isPublished: data.isPublished,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();

    const created = await this.conn.db
      .select()
      .from(revisionResources)
      .where(eq(revisionResources.id, id))
      .get();
    return created;
  }

  async adminUpdateResource(resourceId: string, input: unknown) {
    await ensureRevisionHubSchema(this.conn);

    const parsed = adminUpdateResourceSchema.safeParse(input);
    if (!parsed.success) {
      throw new RevisionHubError(
        parsed.error.issues[0]?.message ?? 'Invalid resource update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.conn.db
      .select()
      .from(revisionResources)
      .where(eq(revisionResources.id, resourceId))
      .get();
    if (!existing) {
      throw new RevisionHubError('Revision resource not found', 404, 'RESOURCE_NOT_FOUND');
    }

    const data = parsed.data;
    if (data.moduleId !== undefined) {
      const mod = await this.conn.db
        .select({ id: modules.id })
        .from(modules)
        .where(eq(modules.id, data.moduleId))
        .get();
      if (!mod) {
        throw new RevisionHubError('Target module not found', 404, 'MODULE_NOT_FOUND');
      }
    }

    const updates: Partial<typeof revisionResources.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };
    if (data.moduleId !== undefined) updates.moduleId = data.moduleId;
    if (data.type !== undefined) updates.type = data.type;
    if (data.title !== undefined) updates.title = data.title;
    if (data.chapterOrder !== undefined) updates.chapterOrder = data.chapterOrder;
    if (data.examYear !== undefined) updates.examYear = data.examYear;
    if (data.sessionType !== undefined) updates.sessionType = data.sessionType;
    if (data.fileUrl !== undefined) {
      const parsedFile = safeParseDrive(data.fileUrl, 'fileUrl');
      updates.fileUrl = parsedFile.viewUrl;
      updates.previewUrl = parsedFile.previewUrl;
      updates.downloadUrl = parsedFile.downloadUrl;
    }
    if (data.correctionUrl !== undefined) {
      if (data.correctionUrl && data.correctionUrl.trim().length > 0) {
        const parsedCorrection = safeParseDrive(data.correctionUrl, 'correctionUrl');
        updates.correctionUrl = parsedCorrection.viewUrl;
      } else {
        updates.correctionUrl = null;
      }
    }
    if (data.fileFormat !== undefined) updates.fileFormat = data.fileFormat;
    if (data.fileSizeMb !== undefined) updates.fileSizeMb = data.fileSizeMb;
    if (data.isScanned !== undefined) updates.isScanned = data.isScanned;
    if (data.isExternalShared !== undefined) updates.isExternalShared = data.isExternalShared;
    if (data.summaryMd !== undefined) updates.summaryMd = data.summaryMd;
    if (data.isPublished !== undefined) updates.isPublished = data.isPublished;

    await this.conn.db
      .update(revisionResources)
      .set(updates)
      .where(eq(revisionResources.id, resourceId))
      .run();

    const updated = await this.conn.db
      .select()
      .from(revisionResources)
      .where(eq(revisionResources.id, resourceId))
      .get();
    return updated;
  }

  async adminDeleteResource(resourceId: string) {
    await ensureRevisionHubSchema(this.conn);

    const existing = await this.conn.db
      .select({ id: revisionResources.id })
      .from(revisionResources)
      .where(eq(revisionResources.id, resourceId))
      .get();
    if (!existing) {
      throw new RevisionHubError('Revision resource not found', 404, 'RESOURCE_NOT_FOUND');
    }
    await this.conn.db.delete(revisionResources).where(eq(revisionResources.id, resourceId)).run();
    return { deleted: true, id: resourceId };
  }

  async adminSyncExistingContent(): Promise<
    RevisionSyncResult & { reclassification: RevisionReclassifyResult }
  > {
    await ensureRevisionHubSchema(this.conn);
    const syncResult = await syncExistingContentToRevisionHub(this.conn);
    const reclassification = await reclassifyAndDeduplicateRevisionHub(this.conn);
    return {
      ...syncResult,
      reclassification,
    };
  }
}
