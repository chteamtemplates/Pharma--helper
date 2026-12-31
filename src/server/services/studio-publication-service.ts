import crypto from 'node:crypto';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withDbRetry, type DatabaseConnection } from '../db/client';
import {
  attemptItems,
  chapterPublishedSummaries,
  mistakeEntries,
  modules,
  questionOptions,
  questions,
  revisionResources,
  studioChapterPublications,
  studioPublishedQuestions,
  studyArtifacts,
  studySources,
  userQuestionState,
} from '../db/schema';
import { slugifyModuleName } from './revision-hub-service';

export type PublicationKind = 'quiz' | 'summary';
export type PublicationLanguage = 'mix' | 'fr' | 'ar' | 'en';

export class StudioPublicationError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'STUDIO_PUBLICATION_ERROR'
  ) {
    super(message);
  }
}

export const editedQuizItemSchema = z.object({
  index: z.number().int().min(0).max(50),
  question: z.string().trim().min(1).max(2000),
  options: z.array(z.string().trim().min(1).max(1000)).length(4).optional(),
  correctIndex: z.number().int().min(0).max(3).optional(),
  explanation: z.string().trim().max(4000).optional(),
  sourceQuote: z.string().trim().max(2000).optional(),
});

export const publishArtifactBodySchema = z.object({
  resourceId: z.string().trim().min(1).max(160),
  selectedIndices: z.array(z.number().int().min(0).max(50)).max(50).optional(),
  editedItems: z.array(editedQuizItemSchema).max(50).optional(),
  replaceSummary: z.boolean().optional().default(true),
});

export const searchResourcesQuerySchema = z.object({
  q: z.string().trim().max(160).optional().default(''),
  module: z.string().trim().max(160).optional().default(''),
  limit: z.coerce.number().int().min(1).max(50).default(25),
});

interface QuizItem {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourceQuote?: string;
}

interface SummaryPayload {
  hookTitle: string;
  storyIntro: string;
  bigPicture: string;
  keyTakeaways: string[];
  whyItMatters: string;
}

const quizPayloadParseSchema = z.object({
  questions: z
    .array(
      z.object({
        question: z.string().trim().min(1),
        options: z.array(z.string().trim().min(1)).length(4),
        correctIndex: z.number().int().min(0).max(3),
        explanation: z.string().trim().min(1),
        sourceQuote: z.string().trim().optional(),
      })
    )
    .min(1),
});

const summaryPayloadParseSchema = z.object({
  hookTitle: z.string().trim().min(1),
  storyIntro: z.string().trim().min(1),
  bigPicture: z.string().trim().min(1),
  keyTakeaways: z.array(z.string().trim().min(1)).min(1),
  whyItMatters: z.string().trim().min(1),
});

const OPTION_LABELS = ['A', 'B', 'C', 'D'] as const;

const schemaReadyByConn = new WeakMap<DatabaseConnection, Promise<void>>();

/**
 * Idempotently ensures the Studio -> Révision Hub publication tables exist
 * on both local SQLite and remote Turso (including Vercel cold starts).
 * Strictly additive: never modifies or drops existing tables or rows.
 */
export function ensurePublicationSchema(conn: DatabaseConnection): Promise<void> {
  const existing = schemaReadyByConn.get(conn);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "studio_chapter_publications" (
        "id" text PRIMARY KEY NOT NULL,
        "artifact_id" text,
        "resource_id" text NOT NULL REFERENCES "revision_resources"("id") ON UPDATE no action ON DELETE cascade,
        "kind" text NOT NULL CHECK ("kind" IN ('quiz', 'summary')),
        "language" text NOT NULL CHECK ("language" IN ('mix', 'fr', 'ar', 'en')),
        "published_count" integer NOT NULL DEFAULT 0,
        "summary_markdown" text,
        "published_by" text REFERENCES "users"("id") ON UPDATE no action ON DELETE set null,
        "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        "updated_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )
    `);
    await conn.execute(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_studio_chapter_pub_artifact_resource"
      ON "studio_chapter_publications" ("artifact_id", "resource_id")
      WHERE "artifact_id" IS NOT NULL
    `);
    await conn.execute(`
      CREATE INDEX IF NOT EXISTS "idx_studio_chapter_pub_resource"
      ON "studio_chapter_publications" ("resource_id")
    `);
    await conn.execute(`
      CREATE INDEX IF NOT EXISTS "idx_studio_chapter_pub_artifact"
      ON "studio_chapter_publications" ("artifact_id")
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "chapter_published_summaries" (
        "resource_id" text PRIMARY KEY NOT NULL REFERENCES "revision_resources"("id") ON UPDATE no action ON DELETE cascade,
        "publication_id" text REFERENCES "studio_chapter_publications"("id") ON UPDATE no action ON DELETE set null,
        "artifact_id" text,
        "language" text NOT NULL CHECK ("language" IN ('mix', 'fr', 'ar', 'en')),
        "title" text NOT NULL,
        "summary_markdown" text NOT NULL,
        "payload_json" text,
        "published_by" text REFERENCES "users"("id") ON UPDATE no action ON DELETE set null,
        "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
        "updated_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )
    `);

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "studio_published_questions" (
        "id" text PRIMARY KEY NOT NULL,
        "publication_id" text NOT NULL REFERENCES "studio_chapter_publications"("id") ON UPDATE no action ON DELETE cascade,
        "question_id" text NOT NULL REFERENCES "questions"("id") ON UPDATE no action ON DELETE cascade,
        "resource_id" text NOT NULL REFERENCES "revision_resources"("id") ON UPDATE no action ON DELETE cascade,
        "item_index" integer NOT NULL,
        "item_hash" text NOT NULL,
        "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      )
    `);
    await conn.execute(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_studio_pub_q_resource_hash"
      ON "studio_published_questions" ("resource_id", "item_hash")
    `);
    await conn.execute(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_studio_pub_q_question"
      ON "studio_published_questions" ("question_id")
    `);
    await conn.execute(`
      CREATE INDEX IF NOT EXISTS "idx_studio_pub_q_publication"
      ON "studio_published_questions" ("publication_id")
    `);
  })().catch((err) => {
    schemaReadyByConn.delete(conn);
    throw err;
  });

  schemaReadyByConn.set(conn, initPromise);
  return initPromise;
}

function normalizeForHash(input: string): string {
  return input
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function computePublishedQuestionHash(
  resourceId: string,
  stem: string,
  options: string[],
  correctIndex: number
): string {
  const normalizedOptions = options.map((opt) => normalizeForHash(opt));
  const correctText = normalizedOptions[correctIndex] ?? '';
  const payload = `${normalizeForHash(resourceId)}|${normalizeForHash(stem)}|${[...normalizedOptions].sort().join('||')}|${correctText}`;
  return crypto.createHash('sha256').update(payload, 'utf8').digest('hex');
}

export function buildSummaryMarkdown(summary: SummaryPayload): string {
  const lines: string[] = [
    `## ${summary.hookTitle.trim()}`,
    '',
    summary.storyIntro.trim(),
    '',
    '### Big Picture',
    summary.bigPicture.trim(),
    '',
    '### Key Takeaways',
    ...summary.keyTakeaways.map((item, idx) => `${idx + 1}. ${item.trim()}`),
    '',
    '### Exam Relevance',
    summary.whyItMatters.trim(),
  ];
  return lines.join('\n');
}

function toQuestionLanguage(lang: PublicationLanguage): 'fr' | 'ar' {
  return lang === 'ar' ? 'ar' : 'fr';
}

function buildQuestionExplanation(explanation: string, sourceQuote?: string): string {
  const cleanExp = explanation.trim();
  const cleanQuote = sourceQuote?.trim() ?? '';
  if (!cleanQuote) return cleanExp;
  return `${cleanExp}\n\n« ${cleanQuote} »`;
}

export class StudioPublicationService {
  constructor(private readonly conn: DatabaseConnection) {}

  async searchResources(rawQuery: unknown) {
    await ensurePublicationSchema(this.conn);

    const parsed = searchResourcesQuerySchema.safeParse(rawQuery ?? {});
    if (!parsed.success) {
      throw new StudioPublicationError(
        parsed.error.issues[0]?.message ?? 'Invalid search parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { q, module: moduleFilter, limit } = parsed.data;
    const conditions = [eq(modules.isActive, true)];

    if (q.length > 0) {
      const pattern = `%${q.replace(/[%_]/g, '')}%`;
      conditions.push(
        or(
          sql`lower(${revisionResources.title}) like lower(${pattern})`,
          sql`lower(${modules.titleFr}) like lower(${pattern})`,
          sql`lower(${modules.code}) like lower(${pattern})`
        )!
      );
    }

    if (moduleFilter.length > 0) {
      const modPattern = `%${moduleFilter.replace(/[%_]/g, '')}%`;
      conditions.push(
        or(
          eq(modules.id, moduleFilter),
          eq(modules.slug, moduleFilter.toLowerCase()),
          eq(modules.code, moduleFilter.toUpperCase()),
          sql`lower(${modules.titleFr}) like lower(${modPattern})`
        )!
      );
    }

    const rows = await withDbRetry(() =>
      this.conn.db
        .select({
          id: revisionResources.id,
          title: revisionResources.title,
          type: revisionResources.type,
          chapterOrder: revisionResources.chapterOrder,
          examYear: revisionResources.examYear,
          isPublished: revisionResources.isPublished,
          moduleId: modules.id,
          moduleName: modules.titleFr,
          moduleNameAr: modules.titleAr,
          moduleCode: modules.code,
          moduleSlug: modules.slug,
          yearLevel: modules.studyYear,
        })
        .from(revisionResources)
        .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
        .where(and(...conditions))
        .orderBy(
          asc(sql`CASE WHEN ${revisionResources.type} = 'cours' THEN 0 ELSE 1 END`),
          asc(modules.studyYear),
          asc(modules.titleFr),
          asc(revisionResources.chapterOrder),
          asc(revisionResources.title)
        )
        .limit(limit)
        .all()
    );

    if (rows.length === 0) {
      return { resources: [] };
    }

    const resourceIds = rows.map((r) => r.id);

    const [qCounts, summaries] = await Promise.all([
      withDbRetry(() =>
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
          .all()
      ),
      withDbRetry(() =>
        this.conn.db
          .select({
            resourceId: chapterPublishedSummaries.resourceId,
            language: chapterPublishedSummaries.language,
            updatedAt: chapterPublishedSummaries.updatedAt,
          })
          .from(chapterPublishedSummaries)
          .where(inArray(chapterPublishedSummaries.resourceId, resourceIds))
          .all()
      ),
    ]);

    const qCountMap = new Map<string, number>();
    for (const row of qCounts) {
      if (row.resourceId) qCountMap.set(row.resourceId, Number(row.count));
    }
    const summaryMap = new Map<string, { language: PublicationLanguage; updatedAt: string }>();
    for (const row of summaries) {
      summaryMap.set(row.resourceId, {
        language: row.language,
        updatedAt: row.updatedAt,
      });
    }

    return {
      resources: rows.map((r) => {
        const sum = summaryMap.get(r.id);
        return {
          id: r.id,
          title: r.title,
          type: r.type,
          chapterOrder: r.chapterOrder,
          examYear: r.examYear ?? null,
          isPublished: Boolean(r.isPublished),
          moduleId: r.moduleId,
          moduleName: r.moduleName || r.moduleCode,
          moduleNameAr: r.moduleNameAr || r.moduleName || r.moduleCode,
          moduleCode: r.moduleCode,
          moduleSlug:
            r.moduleSlug?.trim() || slugifyModuleName(r.moduleName || r.moduleCode || r.moduleId),
          yearLevel: r.yearLevel,
          linkedQcmCount: qCountMap.get(r.id) ?? 0,
          hasPublishedSummary: Boolean(sum),
          summaryLanguage: sum?.language ?? null,
        };
      }),
    };
  }

  async getArtifactPublications(artifactId: string, adminUserId: string) {
    await ensurePublicationSchema(this.conn);

    const trimmedId = artifactId.trim();
    if (!trimmedId) {
      throw new StudioPublicationError('Invalid artifact ID', 400, 'VALIDATION_ERROR');
    }

    // Ensure artifact exists and belongs to the requesting admin (prevents exposing another user's private artifact)
    const artifact = await this.conn.db
      .select({
        id: studyArtifacts.id,
        type: studyArtifacts.type,
        userId: studySources.userId,
      })
      .from(studyArtifacts)
      .innerJoin(studySources, eq(studyArtifacts.sourceId, studySources.id))
      .where(and(eq(studyArtifacts.id, trimmedId), eq(studySources.userId, adminUserId)))
      .get();

    if (!artifact) {
      throw new StudioPublicationError('Study artifact not found', 404, 'ARTIFACT_NOT_FOUND');
    }

    const rows = await this.conn.db
      .select({
        id: studioChapterPublications.id,
        artifactId: studioChapterPublications.artifactId,
        resourceId: studioChapterPublications.resourceId,
        kind: studioChapterPublications.kind,
        language: studioChapterPublications.language,
        publishedCount: studioChapterPublications.publishedCount,
        publishedBy: studioChapterPublications.publishedBy,
        createdAt: studioChapterPublications.createdAt,
        updatedAt: studioChapterPublications.updatedAt,
        resourceTitle: revisionResources.title,
        resourceType: revisionResources.type,
        moduleId: modules.id,
        moduleName: modules.titleFr,
        moduleNameAr: modules.titleAr,
        moduleSlug: modules.slug,
        yearLevel: modules.studyYear,
      })
      .from(studioChapterPublications)
      .innerJoin(revisionResources, eq(studioChapterPublications.resourceId, revisionResources.id))
      .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
      .where(eq(studioChapterPublications.artifactId, trimmedId))
      .orderBy(desc(studioChapterPublications.updatedAt))
      .all();

    return {
      publications: rows.map((row) => ({
        id: row.id,
        artifactId: row.artifactId,
        resourceId: row.resourceId,
        kind: row.kind,
        language: row.language,
        publishedCount: Number(row.publishedCount ?? 0),
        publishedBy: row.publishedBy,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        resourceTitle: row.resourceTitle,
        resourceType: row.resourceType,
        moduleId: row.moduleId,
        moduleName: row.moduleName,
        moduleNameAr: row.moduleNameAr || row.moduleName,
        moduleSlug:
          row.moduleSlug?.trim() || slugifyModuleName(row.moduleName || row.moduleId),
        yearLevel: row.yearLevel,
      })),
    };
  }

  async publishArtifact(artifactId: string, adminUserId: string, rawBody: unknown) {
    await ensurePublicationSchema(this.conn);

    const trimmedArtifactId = artifactId.trim();
    if (!trimmedArtifactId) {
      throw new StudioPublicationError('Invalid artifact ID', 400, 'VALIDATION_ERROR');
    }

    const parsedBody = publishArtifactBodySchema.safeParse(rawBody ?? {});
    if (!parsedBody.success) {
      throw new StudioPublicationError(
        parsedBody.error.issues[0]?.message ?? 'Invalid publish payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { resourceId, selectedIndices, editedItems, replaceSummary } = parsedBody.data;

    // Fetch artifact strictly scoped to the authenticated admin's own Studio source
    const artifact = await this.conn.db
      .select({
        id: studyArtifacts.id,
        sourceId: studyArtifacts.sourceId,
        type: studyArtifacts.type,
        language: studyArtifacts.language,
        payloadJson: studyArtifacts.payloadJson,
        sourceTitle: studySources.title,
      })
      .from(studyArtifacts)
      .innerJoin(studySources, eq(studyArtifacts.sourceId, studySources.id))
      .where(
        and(eq(studyArtifacts.id, trimmedArtifactId), eq(studySources.userId, adminUserId))
      )
      .get();

    if (!artifact) {
      throw new StudioPublicationError('Study artifact not found', 404, 'ARTIFACT_NOT_FOUND');
    }

    if (artifact.type !== 'quiz' && artifact.type !== 'summary') {
      throw new StudioPublicationError(
        'Only quiz and summary artifacts can be published to a chapter',
        400,
        'UNSUPPORTED_ARTIFACT_TYPE'
      );
    }

    const resource = await this.conn.db
      .select({
        id: revisionResources.id,
        moduleId: revisionResources.moduleId,
        title: revisionResources.title,
        yearLevel: modules.studyYear,
      })
      .from(revisionResources)
      .innerJoin(modules, eq(revisionResources.moduleId, modules.id))
      .where(eq(revisionResources.id, resourceId))
      .get();

    if (!resource) {
      throw new StudioPublicationError('Target chapter not found', 404, 'RESOURCE_NOT_FOUND');
    }

    let rawPayload: unknown;
    try {
      rawPayload = JSON.parse(artifact.payloadJson);
    } catch {
      throw new StudioPublicationError(
        'Stored artifact payload is corrupted',
        500,
        'INVALID_ARTIFACT_PAYLOAD'
      );
    }

    const nowIso = new Date().toISOString();

    if (artifact.type === 'summary') {
      const parsedSummary = summaryPayloadParseSchema.safeParse(rawPayload);
      if (!parsedSummary.success) {
        throw new StudioPublicationError(
          'Artifact summary payload is invalid',
          400,
          'INVALID_SUMMARY_PAYLOAD'
        );
      }

      const summary = parsedSummary.data;
      const summaryMarkdown = buildSummaryMarkdown(summary);
      const summaryJson = JSON.stringify(summary);

      const txResult = await this.conn.runWriteTransaction(async (txDb) => {
        const existingSummary = await txDb
          .select({ resourceId: chapterPublishedSummaries.resourceId })
          .from(chapterPublishedSummaries)
          .where(eq(chapterPublishedSummaries.resourceId, resourceId))
          .get();

        if (existingSummary && !replaceSummary) {
          throw new StudioPublicationError(
            'A published summary already exists for this chapter',
            409,
            'SUMMARY_ALREADY_EXISTS'
          );
        }

        const existingPub = await txDb
          .select({ id: studioChapterPublications.id })
          .from(studioChapterPublications)
          .where(
            and(
              eq(studioChapterPublications.artifactId, artifact.id),
              eq(studioChapterPublications.resourceId, resourceId)
            )
          )
          .get();

        const publicationId = existingPub?.id ?? `spub-${crypto.randomUUID()}`;
        if (existingPub) {
          await txDb
            .update(studioChapterPublications)
            .set({
              language: artifact.language,
              publishedCount: 1,
              summaryMarkdown,
              publishedBy: adminUserId,
              updatedAt: nowIso,
            })
            .where(eq(studioChapterPublications.id, publicationId))
            .run();
        } else {
          await txDb
            .insert(studioChapterPublications)
            .values({
              id: publicationId,
              artifactId: artifact.id,
              resourceId,
              kind: 'summary',
              language: artifact.language,
              publishedCount: 1,
              summaryMarkdown,
              publishedBy: adminUserId,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }

        await txDb
          .insert(chapterPublishedSummaries)
          .values({
            resourceId,
            publicationId,
            artifactId: artifact.id,
            language: artifact.language,
            title: summary.hookTitle,
            summaryMarkdown,
            payloadJson: summaryJson,
            publishedBy: adminUserId,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: chapterPublishedSummaries.resourceId,
            set: {
              publicationId,
              artifactId: artifact.id,
              language: artifact.language,
              title: summary.hookTitle,
              summaryMarkdown,
              payloadJson: summaryJson,
              publishedBy: adminUserId,
              updatedAt: nowIso,
            },
          })
          .run();

        const linkedRow = await txDb
          .select({ count: sql<number>`count(*)` })
          .from(questions)
          .where(and(eq(questions.resourceId, resourceId), eq(questions.status, 'published')))
          .get();

        return {
          publicationId,
          replacedExisting: Boolean(existingSummary),
          linkedQcmCount: Number(linkedRow?.count ?? 0),
        };
      });

      return {
        publication: {
          id: txResult.publicationId,
          artifactId: artifact.id,
          resourceId,
          kind: 'summary' as const,
          language: artifact.language,
          publishedCount: 1,
          updatedAt: nowIso,
        },
        publishedCount: 1,
        skippedDuplicates: 0,
        replacedExisting: txResult.replacedExisting,
        linkedQcmCount: txResult.linkedQcmCount,
        hasPublishedSummary: true,
        summaryLanguage: artifact.language,
      };
    }

    // Quiz publication
    const parsedQuiz = quizPayloadParseSchema.safeParse(rawPayload);
    if (!parsedQuiz.success) {
      throw new StudioPublicationError(
        'Artifact quiz payload is invalid',
        400,
        'INVALID_QUIZ_PAYLOAD'
      );
    }

    const baseQuestions = parsedQuiz.data.questions;
    const indices =
      selectedIndices && selectedIndices.length > 0
        ? Array.from(new Set(selectedIndices)).sort((a, b) => a - b)
        : baseQuestions.map((_q, idx) => idx);

    for (const idx of indices) {
      if (idx < 0 || idx >= baseQuestions.length) {
        throw new StudioPublicationError(
          `Selected question index ${idx} is out of range`,
          400,
          'INDEX_OUT_OF_RANGE'
        );
      }
    }

    if (indices.length === 0) {
      throw new StudioPublicationError(
        'Select at least one question to publish',
        400,
        'NO_QUESTIONS_SELECTED'
      );
    }

    const editsByIndex = new Map<number, z.infer<typeof editedQuizItemSchema>>();
    for (const edit of editedItems ?? []) {
      editsByIndex.set(edit.index, edit);
    }

    const itemsToPublish: Array<{ index: number; item: QuizItem; hash: string }> = indices.map(
      (idx) => {
        const base = baseQuestions[idx];
        const edit = editsByIndex.get(idx);
        const merged: QuizItem = {
          question: edit?.question ?? base.question,
          options: edit?.options ?? base.options,
          correctIndex: edit?.correctIndex ?? base.correctIndex,
          explanation: edit?.explanation ?? base.explanation,
          sourceQuote: edit?.sourceQuote ?? base.sourceQuote,
        };
        return {
          index: idx,
          item: merged,
          hash: computePublishedQuestionHash(
            resourceId,
            merged.question,
            merged.options,
            merged.correctIndex
          ),
        };
      }
    );

    const qLang = toQuestionLanguage(artifact.language);

    const txResult = await this.conn.runWriteTransaction(async (txDb) => {
      const existingPub = await txDb
        .select({
          id: studioChapterPublications.id,
          publishedCount: studioChapterPublications.publishedCount,
        })
        .from(studioChapterPublications)
        .where(
          and(
            eq(studioChapterPublications.artifactId, artifact.id),
            eq(studioChapterPublications.resourceId, resourceId)
          )
        )
        .get();

      const publicationId = existingPub?.id ?? `spub-${crypto.randomUUID()}`;
      if (!existingPub) {
        await txDb
          .insert(studioChapterPublications)
          .values({
            id: publicationId,
            artifactId: artifact.id,
            resourceId,
            kind: 'quiz',
            language: artifact.language,
            publishedCount: 0,
            publishedBy: adminUserId,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }

      const existingTrackedHashes = await txDb
        .select({ itemHash: studioPublishedQuestions.itemHash })
        .from(studioPublishedQuestions)
        .where(eq(studioPublishedQuestions.resourceId, resourceId))
        .all();
      const seenHashes = new Set(existingTrackedHashes.map((r) => r.itemHash));

      const existingQuestionHashes = await txDb
        .select({ contentHash: questions.contentHash })
        .from(questions)
        .where(
          and(
            eq(questions.resourceId, resourceId),
            sql`${questions.contentHash} IS NOT NULL`,
            eq(questions.status, 'published')
          )
        )
        .all();
      for (const row of existingQuestionHashes) {
        if (row.contentHash) seenHashes.add(row.contentHash);
      }

      let publishedCount = 0;
      let skippedDuplicates = 0;

      for (const entry of itemsToPublish) {
        if (seenHashes.has(entry.hash)) {
          skippedDuplicates += 1;
          continue;
        }
        seenHashes.add(entry.hash);

        const questionId = `q-st-${crypto.randomUUID()}`;
        const explanation = buildQuestionExplanation(
          entry.item.explanation,
          entry.item.sourceQuote
        );

        await txDb
          .insert(questions)
          .values({
            id: questionId,
            moduleId: resource.moduleId,
            resourceId,
            questionType: 'QCS',
            scoringMode: 'strict',
            language: qLang,
            stem: entry.item.question,
            explanation,
            hasOfficialCorrige: true,
            difficulty: 3,
            sourceQuestionRef: `studio_pub:${publicationId}:${entry.index}`,
            contentHash: entry.hash,
            status: 'published',
            version: 1,
            verifiedBy: adminUserId,
            verifiedAt: nowIso,
            createdBy: adminUserId,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();

        for (let optIdx = 0; optIdx < 4; optIdx += 1) {
          await txDb
            .insert(questionOptions)
            .values({
              id: `opt-${crypto.randomUUID()}`,
              questionId,
              label: OPTION_LABELS[optIdx],
              optionText: entry.item.options[optIdx],
              isCorrect: optIdx === entry.item.correctIndex,
              sortOrder: optIdx,
            })
            .run();
        }

        await txDb
          .insert(studioPublishedQuestions)
          .values({
            id: `spq-${crypto.randomUUID()}`,
            publicationId,
            questionId,
            resourceId,
            itemIndex: entry.index,
            itemHash: entry.hash,
            createdAt: nowIso,
          })
          .run();

        publishedCount += 1;
      }

      const totalForPubRow = await txDb
        .select({ count: sql<number>`count(*)` })
        .from(studioPublishedQuestions)
        .where(eq(studioPublishedQuestions.publicationId, publicationId))
        .get();
      const totalForPub = Number(totalForPubRow?.count ?? 0);

      await txDb
        .update(studioChapterPublications)
        .set({
          language: artifact.language,
          publishedCount: totalForPub,
          publishedBy: adminUserId,
          updatedAt: nowIso,
        })
        .where(eq(studioChapterPublications.id, publicationId))
        .run();

      const linkedRow = await txDb
        .select({ count: sql<number>`count(*)` })
        .from(questions)
        .where(and(eq(questions.resourceId, resourceId), eq(questions.status, 'published')))
        .get();

      return {
        publicationId,
        publishedCount,
        skippedDuplicates,
        totalForPub,
        linkedQcmCount: Number(linkedRow?.count ?? 0),
      };
    });

    return {
      publication: {
        id: txResult.publicationId,
        artifactId: artifact.id,
        resourceId,
        kind: 'quiz' as const,
        language: artifact.language,
        publishedCount: txResult.totalForPub,
        updatedAt: nowIso,
      },
      publishedCount: txResult.publishedCount,
      skippedDuplicates: txResult.skippedDuplicates,
      linkedQcmCount: txResult.linkedQcmCount,
    };
  }

  async unpublish(publicationId: string) {
    await ensurePublicationSchema(this.conn);

    const trimmedId = publicationId.trim();
    if (!trimmedId) {
      throw new StudioPublicationError('Invalid publication ID', 400, 'VALIDATION_ERROR');
    }

    const existing = await this.conn.db
      .select()
      .from(studioChapterPublications)
      .where(eq(studioChapterPublications.id, trimmedId))
      .get();

    if (!existing) {
      throw new StudioPublicationError('Publication not found', 404, 'PUBLICATION_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();

    const result = await this.conn.runWriteTransaction(async (txDb) => {
      let deletedQuestionsCount = 0;
      let retiredQuestionsCount = 0;
      let removedSummary = false;

      if (existing.kind === 'summary') {
        const sumRow = await txDb
          .select({ resourceId: chapterPublishedSummaries.resourceId, publicationId: chapterPublishedSummaries.publicationId })
          .from(chapterPublishedSummaries)
          .where(eq(chapterPublishedSummaries.resourceId, existing.resourceId))
          .get();

        if (sumRow && sumRow.publicationId === existing.id) {
          await txDb
            .delete(chapterPublishedSummaries)
            .where(eq(chapterPublishedSummaries.resourceId, existing.resourceId))
            .run();
          removedSummary = true;
        }
      } else {
        const tracked = await txDb
          .select({ questionId: studioPublishedQuestions.questionId })
          .from(studioPublishedQuestions)
          .where(eq(studioPublishedQuestions.publicationId, existing.id))
          .all();

        for (const row of tracked) {
          const qId = row.questionId;
          const [attRow, stateRow, mistakeRow] = await Promise.all([
            txDb
              .select({ id: attemptItems.id })
              .from(attemptItems)
              .where(eq(attemptItems.questionId, qId))
              .limit(1)
              .get(),
            txDb
              .select({ questionId: userQuestionState.questionId })
              .from(userQuestionState)
              .where(eq(userQuestionState.questionId, qId))
              .limit(1)
              .get(),
            txDb
              .select({ id: mistakeEntries.id })
              .from(mistakeEntries)
              .where(eq(mistakeEntries.questionId, qId))
              .limit(1)
              .get(),
          ]);

          if (attRow || stateRow || mistakeRow) {
            // Preserve student attempt history safely by retiring instead of deleting
            await txDb
              .update(questions)
              .set({ status: 'retired', updatedAt: nowIso })
              .where(eq(questions.id, qId))
              .run();
            retiredQuestionsCount += 1;
          } else {
            await txDb.delete(questions).where(eq(questions.id, qId)).run();
            deletedQuestionsCount += 1;
          }
        }
      }

      await txDb
        .delete(studioChapterPublications)
        .where(eq(studioChapterPublications.id, existing.id))
        .run();

      const linkedRow = await txDb
        .select({ count: sql<number>`count(*)` })
        .from(questions)
        .where(and(eq(questions.resourceId, existing.resourceId), eq(questions.status, 'published')))
        .get();

      return {
        deletedQuestionsCount,
        retiredQuestionsCount,
        removedSummary,
        linkedQcmCount: Number(linkedRow?.count ?? 0),
      };
    });

    return {
      ok: true,
      id: existing.id,
      resourceId: existing.resourceId,
      kind: existing.kind,
      ...result,
    };
  }

  async getPublishedSummaryForResource(resourceId: string, includeUnpublished = false) {
    await ensurePublicationSchema(this.conn);

    const trimmedId = resourceId.trim();
    if (!trimmedId) {
      throw new StudioPublicationError('Invalid resource ID', 400, 'VALIDATION_ERROR');
    }

    const resConditions = [eq(revisionResources.id, trimmedId)];
    if (!includeUnpublished) {
      resConditions.push(eq(revisionResources.isPublished, true));
    }

    const resource = await this.conn.db
      .select({ id: revisionResources.id, title: revisionResources.title })
      .from(revisionResources)
      .where(and(...resConditions))
      .get();

    if (!resource) {
      throw new StudioPublicationError('Resource not found', 404, 'RESOURCE_NOT_FOUND');
    }

    const row = await this.conn.db
      .select({
        resourceId: chapterPublishedSummaries.resourceId,
        language: chapterPublishedSummaries.language,
        title: chapterPublishedSummaries.title,
        summaryMarkdown: chapterPublishedSummaries.summaryMarkdown,
        payloadJson: chapterPublishedSummaries.payloadJson,
        updatedAt: chapterPublishedSummaries.updatedAt,
      })
      .from(chapterPublishedSummaries)
      .where(eq(chapterPublishedSummaries.resourceId, trimmedId))
      .get();

    if (!row) {
      return { summary: null };
    }

    let payload: SummaryPayload | null = null;
    if (row.payloadJson) {
      try {
        const parsed = summaryPayloadParseSchema.safeParse(JSON.parse(row.payloadJson));
        if (parsed.success) payload = parsed.data;
      } catch {
        payload = null;
      }
    }

    return {
      summary: {
        resourceId: row.resourceId,
        resourceTitle: resource.title,
        language: row.language,
        title: row.title,
        summaryMarkdown: row.summaryMarkdown,
        payload,
        updatedAt: row.updatedAt,
      },
    };
  }
}
