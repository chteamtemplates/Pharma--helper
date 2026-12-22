import crypto from 'node:crypto';
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  documents,
  driveDiscoveryItems,
  modules,
  questionOptions,
  questionSourcePages,
  questions,
} from '../db/schema';
import {
  hasMissingDiagramMarker,
  MAX_QUESTION_IMAGE_DATA_URL_LENGTH,
  prependMissingDiagramMarker,
  stripMissingDiagramMarker,
  validateSafeQuestionImageUrl,
} from '../../lib/questionDiagramHelpers';
import { detectMissingVisualOrContext } from '../../lib/questionSourceExtractor';
import { stripAccentsAndNormalize } from '../../lib/driveDiscoveryHelpers';
import {
  normalizeAndClampCropRect,
  parseSourcePageCropJson,
  serializeSourcePageCrop,
  type SourcePageCropRect,
} from '../../lib/questionCropAndAuditHelpers';
import { computeFilenameSimilarity } from '../../lib/sourcePageIntegrityHelpers';

export class SourcePageError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'SOURCE_PAGE_ERROR'
  ) {
    super(message);
  }
}

export interface ResolvedSourceImageFields {
  attachedImageUrl: string | null;
  secondaryImageUrl: string | null;
  sourcePageImageId: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  sourceSecondaryPageImageId: string | null;
  sourcePageCrop: SourcePageCropRect | null;
}

function chunkItems<T>(items: ReadonlyArray<T>, size = 180): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Parses `drive://<scanId>/<driveFileId>` storage keys stored on `documents`.
 */
export function extractDriveFileIdFromStorageKey(
  storageKey: string | null | undefined
): string | null {
  if (!storageKey) return null;
  const m = storageKey.match(/^drive:\/\/[^/]+\/([^/?#]+)$/);
  return m?.[1]?.trim() || null;
}

/**
 * Batch-resolves `question_source_pages` image data URLs for a list of question rows
 * with zero N+1 queries. Manual `imageUrl` always takes precedence over `sourcePageImageId`.
 */
export async function resolveSourcePagesForQuestions(
  db: AppDatabase,
  rows: ReadonlyArray<{
    id: string;
    imageUrl?: string | null;
    sourcePageImageId?: string | null;
    sourcePageNumber?: number | null;
    sourceDriveFileId?: string | null;
    sourceSecondaryPageImageId?: string | null;
    sourcePageCropJson?: string | null;
  }>
): Promise<Map<string, ResolvedSourceImageFields>> {
  const result = new Map<string, ResolvedSourceImageFields>();
  if (rows.length === 0) return result;

  const pageIdsToLoad = Array.from(
    new Set(
      rows
        .flatMap((r) => [r.sourcePageImageId, r.sourceSecondaryPageImageId])
        .filter((id): id is string => Boolean(id && id.trim().length > 0))
    )
  );

  const pageById = new Map<string, { id: string; imageDataUrl: string; pageNumber: number; driveFileId: string }>();
  for (const chunk of chunkItems(pageIdsToLoad)) {
    const pageRows = await db
      .select({
        id: questionSourcePages.id,
        imageDataUrl: questionSourcePages.imageDataUrl,
        pageNumber: questionSourcePages.pageNumber,
        driveFileId: questionSourcePages.driveFileId,
      })
      .from(questionSourcePages)
      .where(inArray(questionSourcePages.id, chunk))
      .all();
    for (const p of pageRows) {
      pageById.set(p.id, p);
    }
  }

  for (const r of rows) {
    const manualUrl = r.imageUrl && r.imageUrl.trim().length > 0 ? r.imageUrl.trim() : null;
    const primaryPage = r.sourcePageImageId ? pageById.get(r.sourcePageImageId) ?? null : null;
    const secondaryPage = r.sourceSecondaryPageImageId
      ? pageById.get(r.sourceSecondaryPageImageId) ?? null
      : null;

    result.set(r.id, {
      attachedImageUrl: manualUrl ?? primaryPage?.imageDataUrl ?? null,
      secondaryImageUrl: secondaryPage?.imageDataUrl ?? null,
      sourcePageImageId: r.sourcePageImageId ?? null,
      sourcePageNumber: r.sourcePageNumber ?? primaryPage?.pageNumber ?? null,
      sourceDriveFileId: r.sourceDriveFileId ?? primaryPage?.driveFileId ?? null,
      sourceSecondaryPageImageId: r.sourceSecondaryPageImageId ?? null,
      sourcePageCrop: parseSourcePageCropJson(r.sourcePageCropJson),
    });
  }

  return result;
}

/**
 * Single shared Hard Student API Gate check.
 * Excludes any question flagged `[missing_diagram]` OR triggering `detectMissingVisualOrContext`
 * when no resolved image (`imageUrl` or `sourcePageImageId`) is attached.
 */
export function isQuestionBlockedForStudents(input: {
  stem: string;
  explanation: string | null | undefined;
  options?: ReadonlyArray<{ optionText?: string } | string>;
  attachedImageUrl: string | null | undefined;
  sourcePageImageId?: string | null | undefined;
  questionType?: string;
}): boolean {
  const hasImage = Boolean(
    (input.attachedImageUrl && input.attachedImageUrl.trim().length > 0) ||
      (input.sourcePageImageId && input.sourcePageImageId.trim().length > 0)
  );
  if (hasImage) {
    return false;
  }
  if (hasMissingDiagramMarker(input.explanation)) {
    return true;
  }
  return detectMissingVisualOrContext(
    input.stem,
    input.options ?? [],
    { hasImage: false, questionType: input.questionType },
    input.questionType
  ).missing;
}

export const attachSourcePageSchema = z.object({
  driveFileId: z.string().trim().min(1, 'driveFileId is required').max(256),
  pageNumber: z.coerce.number().int().min(1).max(2000).default(1),
  imageDataUrl: z.string().min(16, 'imageDataUrl is required').max(MAX_QUESTION_IMAGE_DATA_URL_LENGTH),
  mimeType: z.enum(['image/webp', 'image/jpeg', 'image/png']).default('image/webp'),
  width: z.coerce.number().int().min(0).max(8000).default(0),
  height: z.coerce.number().int().min(0).max(8000).default(0),
  questionId: z.string().trim().min(1).optional(),
  questionIds: z.array(z.string().trim().min(1)).max(500).optional(),
  attachAsSecondary: z.boolean().optional().default(false),
});

export const updateSourcePageSchema = z.object({
  action: z.enum(['detach', 'detach_secondary', 'link_existing_page', 'set_drive_file_id']),
  sourceDriveFileId: z.string().trim().min(1).max(256).optional(),
  pageNumber: z.coerce.number().int().min(1).max(2000).optional(),
  asSecondary: z.boolean().optional().default(false),
});

export interface UnattachedQuestionSourceItem {
  id: string;
  questionType: 'QCS' | 'QCM' | 'QROC';
  status: string;
  moduleId: string;
  moduleCode: string;
  moduleTitleFr: string;
  stem: string;
  sourceDocumentId: string | null;
  sourceDocumentTitle: string | null;
  sourcePage: number | null;
  sourceQuestionRef: string | null;
  sourcePageNumber: number | null;
  hasMissingDiagramFlag: boolean;
  needsVisualOrContext: boolean;
  missingReason: string | null;
  driveFileId: string | null;
  driveFileName: string | null;
  driveMimeType: string | null;
  resolutionMethod: 'explicit' | 'document_storage_key' | 'filename_match' | 'unresolved';
}

function normalizeMatchToken(raw: string | null | undefined): string {
  if (!raw) return '';
  return stripAccentsAndNormalize(raw)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractRefFilenameHint(sourceQuestionRef: string | null | undefined): string {
  if (!sourceQuestionRef) return '';
  const beforeHash = sourceQuestionRef.split('#')[0] ?? sourceQuestionRef;
  return normalizeMatchToken(beforeHash);
}

export class SourcePageService {
  private readonly db: AppDatabase;

  constructor(private readonly dbOrConn: DatabaseOrConnection) {
    this.db = resolveDb(dbOrConn);
  }

  /**
   * Lists unattached questions (no manual `imageUrl` and no linked `sourcePageImageId`)
   * with best-effort Drive file ID resolution via:
   * 1. Explicit `questions.sourceDriveFileId`
   * 2. Linked `documents.storageKey` (`drive://<scanId>/<driveFileId>`)
   * 3. Normalized filename match against `drive_discovery_items` inside the same module
   */
  async listUnattachedQuestionSources(options?: {
    questionType?: 'all' | 'QCM_QCS' | 'QCS' | 'QCM' | 'QROC';
    status?: 'all' | 'published' | 'in_review' | 'draft' | 'flagged';
    moduleId?: string;
    onlyNeedsSupport?: boolean;
    limit?: number;
    offset?: number;
    excludeQuestionIds?: string[];
  }): Promise<{
    totalUnattached: number;
    totalResolved: number;
    totalUnresolved: number;
    batch: UnattachedQuestionSourceItem[];
  }> {
    const rawQuestions = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        moduleId: questions.moduleId,
        moduleCode: modules.code,
        moduleTitleFr: modules.titleFr,
        stem: questions.stem,
        explanation: questions.explanation,
        imageUrl: questions.imageUrl,
        sourceDocumentId: questions.sourceDocumentId,
        sourcePage: questions.sourcePage,
        sourceQuestionRef: questions.sourceQuestionRef,
        sourcePageImageId: questions.sourcePageImageId,
        sourcePageNumber: questions.sourcePageNumber,
        sourceDriveFileId: questions.sourceDriveFileId,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(
        and(
          or(isNull(questions.imageUrl), eq(questions.imageUrl, '')),
          isNull(questions.sourcePageImageId)
        )
      )
      .orderBy(desc(questions.updatedAt))
      .all();

    const excludeSet = new Set(options?.excludeQuestionIds ?? []);

    const scoped = rawQuestions.filter((q) => {
      if (q.status === 'retired') return false;
      if (options?.status && options.status !== 'all' && q.status !== options.status) return false;
      if (options?.moduleId && q.moduleId !== options.moduleId) return false;
      if (options?.questionType && options.questionType !== 'all') {
        if (options.questionType === 'QCM_QCS') {
          if (q.questionType !== 'QCS' && q.questionType !== 'QCM') return false;
        } else if (q.questionType !== options.questionType) {
          return false;
        }
      }
      return true;
    });

    // Load options for zero-naked-question evaluation
    const optsByQ = new Map<string, Array<{ optionText: string }>>();
    const qIdsForOpts = scoped.filter((q) => q.questionType !== 'QROC').map((q) => q.id);
    for (const chunk of chunkItems(qIdsForOpts)) {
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

    // Load referenced source documents
    const docIds = Array.from(
      new Set(scoped.map((q) => q.sourceDocumentId).filter((id): id is string => Boolean(id)))
    );
    const docById = new Map<string, { id: string; title: string; storageKey: string | null }>();
    for (const chunk of chunkItems(docIds)) {
      const docRows = await this.db
        .select({
          id: documents.id,
          title: documents.title,
          storageKey: documents.storageKey,
        })
        .from(documents)
        .where(inArray(documents.id, chunk))
        .all();
      for (const d of docRows) {
        docById.set(d.id, d);
      }
    }

    // Load Drive discovery file items for lookup & normalized filename fallback
    const driveItems = await this.db
      .select({
        driveFileId: driveDiscoveryItems.driveFileId,
        name: driveDiscoveryItems.name,
        mimeType: driveDiscoveryItems.mimeType,
        moduleLabel: driveDiscoveryItems.moduleLabel,
      })
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.itemKind, 'file'))
      .all();

    const driveByFileId = new Map<
      string,
      { driveFileId: string; name: string; mimeType: string; moduleNorm: string; nameNorm: string }
    >();
    const driveIndexList: Array<{
      driveFileId: string;
      name: string;
      mimeType: string;
      moduleNorm: string;
      nameNorm: string;
    }> = [];
    for (const d of driveItems) {
      const entry = {
        driveFileId: d.driveFileId,
        name: d.name,
        mimeType: d.mimeType,
        moduleNorm: normalizeMatchToken(d.moduleLabel),
        nameNorm: normalizeMatchToken(d.name),
      };
      if (!driveByFileId.has(d.driveFileId)) {
        driveByFileId.set(d.driveFileId, entry);
        driveIndexList.push(entry);
      }
    }

    const allResolvedItems: UnattachedQuestionSourceItem[] = [];
    let totalResolved = 0;
    let totalUnresolved = 0;

    for (const q of scoped) {
      const hasMissingFlag = hasMissingDiagramMarker(q.explanation);
      const qOpts = optsByQ.get(q.id) ?? [];
      const gate = detectMissingVisualOrContext(
        q.stem,
        qOpts,
        { hasImage: false, questionType: q.questionType },
        q.questionType
      );

      if (options?.onlyNeedsSupport && !hasMissingFlag && !gate.missing) {
        continue;
      }

      const doc = q.sourceDocumentId ? docById.get(q.sourceDocumentId) : undefined;
      let driveFileId: string | null = null;
      let driveFileName: string | null = doc?.title ?? null;
      let driveMimeType: string | null = null;
      let resolutionMethod: UnattachedQuestionSourceItem['resolutionMethod'] = 'unresolved';

      if (q.sourceDriveFileId && q.sourceDriveFileId.trim().length > 0) {
        driveFileId = q.sourceDriveFileId.trim();
        const found = driveByFileId.get(driveFileId);
        if (found) {
          driveFileName = found.name;
          driveMimeType = found.mimeType;
        }
        resolutionMethod = 'explicit';
      } else if (doc?.storageKey) {
        const extracted = extractDriveFileIdFromStorageKey(doc.storageKey);
        if (extracted) {
          driveFileId = extracted;
          const found = driveByFileId.get(extracted);
          if (found) {
            driveFileName = found.name;
            driveMimeType = found.mimeType;
          }
          resolutionMethod = 'document_storage_key';
        }
      }

      // Fallback: strict normalized filename match inside same module ONLY
      if (!driveFileId) {
        const docTitleNorm = normalizeMatchToken(doc?.title);
        const refHintNorm = extractRefFilenameHint(q.sourceQuestionRef);
        const modTitleNorm = normalizeMatchToken(q.moduleTitleFr);
        const candidates = [docTitleNorm, refHintNorm].filter((s) => s.length >= 4);

        let matched: (typeof driveIndexList)[number] | null = null;
        for (const hint of candidates) {
          // 1. Exact match in same module (module MUST match when both are present)
          matched =
            driveIndexList.find(
              (d) =>
                d.nameNorm === hint &&
                (!modTitleNorm ||
                  (d.moduleNorm.length > 0 &&
                    (d.moduleNorm.includes(modTitleNorm) || modTitleNorm.includes(d.moduleNorm))))
            ) ?? null;
          if (!matched) {
            // 2. High Jaccard token similarity (>= 0.72) inside same module (never loose substring!)
            let bestSim = 0;
            for (const d of driveIndexList) {
              if (
                modTitleNorm &&
                (!d.moduleNorm ||
                  (!d.moduleNorm.includes(modTitleNorm) && !modTitleNorm.includes(d.moduleNorm)))
              ) {
                continue;
              }
              const sim = computeFilenameSimilarity(hint, d.nameNorm);
              if (sim >= 0.72 && sim > bestSim) {
                bestSim = sim;
                matched = d;
              }
            }
          }
          if (!matched) {
            // 3. Exact match globally ONLY when Drive item has no conflicting module label
            matched =
              driveIndexList.find(
                (d) => d.nameNorm === hint && (!modTitleNorm || !d.moduleNorm)
              ) ?? null;
          }
          if (matched) break;
        }

        if (matched) {
          driveFileId = matched.driveFileId;
          driveFileName = matched.name;
          driveMimeType = matched.mimeType;
          resolutionMethod = 'filename_match';
        }
      }

      if (driveFileId) totalResolved += 1;
      else totalUnresolved += 1;

      if (excludeSet.has(q.id)) continue;

      allResolvedItems.push({
        id: q.id,
        questionType: q.questionType as 'QCS' | 'QCM' | 'QROC',
        status: q.status,
        moduleId: q.moduleId,
        moduleCode: q.moduleCode,
        moduleTitleFr: q.moduleTitleFr,
        stem: q.stem,
        sourceDocumentId: q.sourceDocumentId ?? null,
        sourceDocumentTitle: doc?.title ?? null,
        sourcePage: q.sourcePage ?? null,
        sourceQuestionRef: q.sourceQuestionRef ?? null,
        sourcePageNumber: q.sourcePageNumber ?? q.sourcePage ?? null,
        hasMissingDiagramFlag: hasMissingFlag,
        needsVisualOrContext: gate.missing,
        missingReason: gate.reason,
        driveFileId,
        driveFileName,
        driveMimeType,
        resolutionMethod,
      });
    }

    // Prioritize items with missing support & resolved driveFileId, grouped by driveFileId
    allResolvedItems.sort((a, b) => {
      const aUrgent = a.hasMissingDiagramFlag || a.needsVisualOrContext ? 0 : 1;
      const bUrgent = b.hasMissingDiagramFlag || b.needsVisualOrContext ? 0 : 1;
      if (aUrgent !== bUrgent) return aUrgent - bUrgent;
      const aRes = a.driveFileId ? 0 : 1;
      const bRes = b.driveFileId ? 0 : 1;
      if (aRes !== bRes) return aRes - bRes;
      return (a.driveFileId ?? '').localeCompare(b.driveFileId ?? '');
    });

    const limit = Math.min(Math.max(options?.limit ?? 10, 1), 100);
    const offset = Math.max(options?.offset ?? 0, 0);

    return {
      totalUnattached: totalResolved + totalUnresolved,
      totalResolved,
      totalUnresolved,
      batch: allResolvedItems.slice(offset, offset + limit),
    };
  }

  /**
   * Upserts a shared `question_source_pages` row on `(drive_file_id, page_number)` and links
   * one or more questions to it. Clears `[missing_diagram]` from `explanation` cleanly.
   */
  async attachSourcePage(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    sourcePageId: string;
    driveFileId: string;
    pageNumber: number;
    linkedQuestionCount: number;
    linkedQuestionIds: string[];
    imageDataUrl: string;
    deduplicated: boolean;
  }> {
    const parsed = attachSourcePageSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SourcePageError(
        parsed.error.issues[0]?.message ?? 'Invalid source page attachment payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const data = parsed.data;
    const urlCheck = validateSafeQuestionImageUrl(data.imageDataUrl);
    if (!urlCheck.valid || !urlCheck.value) {
      throw new SourcePageError(
        urlCheck.valid ? 'Invalid empty image data URL.' : urlCheck.error,
        400,
        'INVALID_IMAGE_URL'
      );
    }

    const targetIds = Array.from(
      new Set([...(data.questionIds ?? []), ...(data.questionId ? [data.questionId] : [])])
    );
    if (targetIds.length === 0) {
      throw new SourcePageError('At least one questionId is required.', 400, 'VALIDATION_ERROR');
    }

    const nowIso = new Date().toISOString();
    let sourcePageId = '';
    let deduplicated = false;
    const linkedQuestionIds: string[] = [];

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const existingPage = await tx
        .select()
        .from(questionSourcePages)
        .where(
          and(
            eq(questionSourcePages.driveFileId, data.driveFileId),
            eq(questionSourcePages.pageNumber, data.pageNumber)
          )
        )
        .get();

      if (existingPage) {
        sourcePageId = existingPage.id;
        deduplicated = true;
        await tx
          .update(questionSourcePages)
          .set({
            imageDataUrl: urlCheck.value!,
            mimeType: data.mimeType,
            width: data.width,
            height: data.height,
          })
          .where(eq(questionSourcePages.id, existingPage.id))
          .run();
      } else {
        sourcePageId = `qsp-${crypto.randomUUID()}`;
        await tx
          .insert(questionSourcePages)
          .values({
            id: sourcePageId,
            driveFileId: data.driveFileId,
            pageNumber: data.pageNumber,
            imageDataUrl: urlCheck.value!,
            mimeType: data.mimeType,
            width: data.width,
            height: data.height,
            createdAt: nowIso,
          })
          .run();
      }

      const targetRows = await tx
        .select({
          id: questions.id,
          explanation: questions.explanation,
          sourcePageImageId: questions.sourcePageImageId,
        })
        .from(questions)
        .where(inArray(questions.id, targetIds))
        .all();

      for (const q of targetRows) {
        const cleanedExplanation = stripMissingDiagramMarker(q.explanation);
        if (data.attachAsSecondary) {
          await tx
            .update(questions)
            .set({
              sourceSecondaryPageImageId: sourcePageId,
              sourceDriveFileId: data.driveFileId,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();
        } else {
          await tx
            .update(questions)
            .set({
              sourcePageImageId: sourcePageId,
              sourcePageNumber: data.pageNumber,
              sourceDriveFileId: data.driveFileId,
              explanation: cleanedExplanation,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();
        }
        linkedQuestionIds.push(q.id);
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: data.attachAsSecondary
            ? 'question.source_secondary_page_attached'
            : 'question.source_page_attached',
          targetType: 'question_source_page',
          targetId: sourcePageId,
          metadataJson: JSON.stringify({
            driveFileId: data.driveFileId,
            pageNumber: data.pageNumber,
            linkedQuestionCount: linkedQuestionIds.length,
            deduplicated,
          }),
        })
        .run();
    });

    return {
      sourcePageId,
      driveFileId: data.driveFileId,
      pageNumber: data.pageNumber,
      linkedQuestionCount: linkedQuestionIds.length,
      linkedQuestionIds,
      imageDataUrl: urlCheck.value,
      deduplicated,
    };
  }

  /**
   * Detaches primary or secondary source page image (auto-quarantining if removing the image
   * leaves a `published` question naked), or switches to an already-stored page number.
   */
  async updateQuestionSourcePage(
    actorUserId: string,
    questionId: string,
    rawInput: unknown
  ): Promise<{
    questionId: string;
    sourcePageImageId: string | null;
    sourcePageNumber: number | null;
    sourceDriveFileId: string | null;
    sourceSecondaryPageImageId: string | null;
    quarantinedToInReview: boolean;
  }> {
    const parsed = updateSourcePageSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SourcePageError(
        parsed.error.issues[0]?.message ?? 'Invalid source page update payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const existing = await this.db
      .select()
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();

    if (!existing) {
      throw new SourcePageError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();
    let quarantinedToInReview = false;
    let nextPrimaryId = existing.sourcePageImageId ?? null;
    let nextPageNum = existing.sourcePageNumber ?? null;
    let nextDriveFileId = existing.sourceDriveFileId ?? null;
    let nextSecondaryId = existing.sourceSecondaryPageImageId ?? null;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      if (data.action === 'detach_secondary') {
        nextSecondaryId = null;
        await tx
          .update(questions)
          .set({ sourceSecondaryPageImageId: null, updatedAt: nowIso })
          .where(eq(questions.id, questionId))
          .run();
      } else if (data.action === 'detach') {
        nextPrimaryId = null;
        nextPageNum = null;
        const hasManualImg = Boolean(existing.imageUrl && existing.imageUrl.trim().length > 0);
        const optRows =
          existing.questionType === 'QROC'
            ? []
            : await tx
                .select({ optionText: questionOptions.optionText })
                .from(questionOptions)
                .where(eq(questionOptions.questionId, questionId))
                .all();
        const needsSupport =
          !hasManualImg &&
          detectMissingVisualOrContext(
            existing.stem,
            optRows,
            { hasImage: false, questionType: existing.questionType },
            existing.questionType
          ).missing;
        const nextExplanation = needsSupport
          ? prependMissingDiagramMarker(existing.explanation)
          : existing.explanation;
        quarantinedToInReview = existing.status === 'published' && needsSupport;

        await tx
          .update(questions)
          .set({
            sourcePageImageId: null,
            sourcePageNumber: null,
            explanation: nextExplanation,
            ...(quarantinedToInReview
              ? { status: 'in_review', verifiedBy: null, verifiedAt: null }
              : {}),
            updatedAt: nowIso,
          })
          .where(eq(questions.id, questionId))
          .run();
      } else if (data.action === 'set_drive_file_id' && data.sourceDriveFileId) {
        nextDriveFileId = data.sourceDriveFileId;
        await tx
          .update(questions)
          .set({ sourceDriveFileId: nextDriveFileId, updatedAt: nowIso })
          .where(eq(questions.id, questionId))
          .run();
      } else if (data.action === 'link_existing_page') {
        const targetDriveId = data.sourceDriveFileId ?? existing.sourceDriveFileId;
        if (!targetDriveId || !data.pageNumber) {
          throw new SourcePageError(
            'sourceDriveFileId and pageNumber are required.',
            400,
            'VALIDATION_ERROR'
          );
        }
        const pageRow = await tx
          .select()
          .from(questionSourcePages)
          .where(
            and(
              eq(questionSourcePages.driveFileId, targetDriveId),
              eq(questionSourcePages.pageNumber, data.pageNumber)
            )
          )
          .get();
        if (!pageRow) {
          throw new SourcePageError(
            'Rendered page not found in cache; render from Drive first.',
            404,
            'PAGE_NOT_CACHED'
          );
        }
        nextDriveFileId = targetDriveId;
        if (data.asSecondary) {
          nextSecondaryId = pageRow.id;
          await tx
            .update(questions)
            .set({
              sourceSecondaryPageImageId: pageRow.id,
              sourceDriveFileId: targetDriveId,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, questionId))
            .run();
        } else {
          nextPrimaryId = pageRow.id;
          nextPageNum = pageRow.pageNumber;
          await tx
            .update(questions)
            .set({
              sourcePageImageId: pageRow.id,
              sourcePageNumber: pageRow.pageNumber,
              sourceDriveFileId: targetDriveId,
              explanation: stripMissingDiagramMarker(existing.explanation),
              updatedAt: nowIso,
            })
            .where(eq(questions.id, questionId))
            .run();
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: `question.source_page_${data.action}`,
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({
            pageNumber: nextPageNum,
            driveFileId: nextDriveFileId,
            quarantinedToInReview,
          }),
        })
        .run();
    });

    return {
      questionId,
      sourcePageImageId: nextPrimaryId,
      sourcePageNumber: nextPageNum,
      sourceDriveFileId: nextDriveFileId,
      sourceSecondaryPageImageId: nextSecondaryId,
      quarantinedToInReview,
    };
  }

  /**
   * Phase 9.10 Zero-Naked-Question Retroactive Audit & Quarantine (zero deletion!).
   * Scans ALL `status = 'published'` questions (both `has_official_corrige = 0` and `1`)
   * with NO attached image (`image_url` or `source_page_image_id`). Moves any triggering
   * `detectMissingVisualOrContext` safely to `status = 'in_review'` tagged `[missing_diagram]`,
   * preserving `model_answer`, `ai_solution`, and `has_official_corrige`.
   */
  async auditAndQuarantineNakedPublishedQuestions(
    actorUserId: string | null = null
  ): Promise<{
    scannedPublishedCount: number;
    quarantinedCount: number;
    officialQuarantinedCount: number;
    sansCorrigeQuarantinedCount: number;
    quarantinedQuestionIds: string[];
    reasonBreakdown: Record<string, number>;
  }> {
    const nowIso = new Date().toISOString();
    let scannedPublishedCount = 0;
    let officialQuarantinedCount = 0;
    let sansCorrigeQuarantinedCount = 0;
    const quarantinedQuestionIds: string[] = [];
    const reasonBreakdown: Record<string, number> = {};

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const publishedRows = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          stem: questions.stem,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          hasOfficialCorrige: questions.hasOfficialCorrige,
        })
        .from(questions)
        .where(eq(questions.status, 'published'))
        .all();

      scannedPublishedCount = publishedRows.length;
      if (publishedRows.length === 0) return;

      const qcmIds = publishedRows.filter((q) => q.questionType !== 'QROC').map((q) => q.id);
      const optsByQ = new Map<string, Array<{ optionText: string }>>();
      for (const chunk of chunkItems(qcmIds)) {
        const optRows = await tx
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

      for (const q of publishedRows) {
        const hasImage = Boolean(
          (q.imageUrl && q.imageUrl.trim().length > 0) ||
            (q.sourcePageImageId && q.sourcePageImageId.trim().length > 0)
        );
        if (hasImage) continue;

        const qOpts = optsByQ.get(q.id) ?? [];
        const hasFlag = hasMissingDiagramMarker(q.explanation);
        const detection = detectMissingVisualOrContext(
          q.stem,
          qOpts,
          { hasImage: false, questionType: q.questionType },
          q.questionType
        );

        if (!hasFlag && !detection.missing) continue;

        const reasonKey = detection.reason ?? 'missing_diagram_marker';
        reasonBreakdown[reasonKey] = (reasonBreakdown[reasonKey] ?? 0) + 1;

        const nextExplanation = prependMissingDiagramMarker(q.explanation);
        // Zero deletion and preserve model_answer / ai_solution / has_official_corrige!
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
        if (q.hasOfficialCorrige) officialQuarantinedCount += 1;
        else sansCorrigeQuarantinedCount += 1;
      }

      if (quarantinedQuestionIds.length > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_10_quarantine_naked_questions',
            targetType: 'question_bank',
            targetId: 'published',
            metadataJson: JSON.stringify({
              scannedPublishedCount,
              quarantinedCount: quarantinedQuestionIds.length,
              officialQuarantinedCount,
              sansCorrigeQuarantinedCount,
              reasonBreakdown,
              sampleQuestionIds: quarantinedQuestionIds.slice(0, 50),
            }),
          })
          .run();
      }
    });

    return {
      scannedPublishedCount,
      quarantinedCount: quarantinedQuestionIds.length,
      officialQuarantinedCount,
      sansCorrigeQuarantinedCount,
      quarantinedQuestionIds,
      reasonBreakdown,
    };
  }

  /**
   * Phase 9.11: Idempotently clears stale `[missing_diagram]` markers from ANY question
   * that already has `image_url` or `source_page_image_id` attached. NEVER touches
   * `model_answer`, `ai_solution`, or `has_official_corrige`.
   */
  async clearStaleMissingDiagramMarkersOnAttached(
    actorUserId: string | null = null
  ): Promise<{ clearedCount: number }> {
    const nowIso = new Date().toISOString();
    let clearedCount = 0;

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const candidates = await tx
        .select({
          id: questions.id,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
        })
        .from(questions)
        .all();

      for (const q of candidates) {
        const hasImage = Boolean(
          (q.imageUrl && q.imageUrl.trim().length > 0) ||
            (q.sourcePageImageId && q.sourcePageImageId.trim().length > 0)
        );
        if (!hasImage) continue;
        if (!hasMissingDiagramMarker(q.explanation)) continue;
        const cleaned = stripMissingDiagramMarker(q.explanation);
        await tx
          .update(questions)
          .set({ explanation: cleaned, updatedAt: nowIso })
          .where(eq(questions.id, q.id))
          .run();
        clearedCount += 1;
      }

      if (clearedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.clear_stale_missing_diagram_markers',
            targetType: 'question_bank',
            targetId: 'attached_images',
            metadataJson: JSON.stringify({ clearedCount }),
          })
          .run();
      }
    });

    return { clearedCount };
  }

  /**
   * Phase 9.12: Idempotently clears stale `[missing_diagram]` markers on `in_review`
   * QCM/QCS questions that are self-contained (>= 3 non-empty non-placeholder options
   * and NO explicit visual reference) under the updated `detectMissingVisualOrContext` rule.
   * ZERO deletions, ZERO auto-publishing, never touches published questions or QROCs.
   */
  async clearFalsePositiveMcqMissingDiagramMarkers(
    actorUserId: string | null = null
  ): Promise<{ clearedCount: number; clearedQuestionIds: string[] }> {
    const nowIso = new Date().toISOString();
    const clearedQuestionIds: string[] = [];

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const candidates = await tx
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

      const flagged = candidates.filter((q) => hasMissingDiagramMarker(q.explanation));
      if (flagged.length === 0) return;

      const optsByQ = new Map<string, Array<{ optionText: string }>>();
      for (const chunk of chunkItems(flagged.map((q) => q.id))) {
        const optRows = await tx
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

      for (const q of flagged) {
        const qOpts = optsByQ.get(q.id) ?? [];
        const hasImage = Boolean(
          (q.imageUrl && q.imageUrl.trim().length > 0) ||
            (q.sourcePageImageId && q.sourcePageImageId.trim().length > 0)
        );
        if (
          !hasImage &&
          detectMissingVisualOrContext(
            q.stem,
            qOpts,
            { hasImage: false, questionType: q.questionType },
            q.questionType
          ).missing
        ) {
          continue;
        }
        const cleaned = stripMissingDiagramMarker(q.explanation);
        await tx
          .update(questions)
          .set({ explanation: cleaned, updatedAt: nowIso })
          .where(eq(questions.id, q.id))
          .run();
        clearedQuestionIds.push(q.id);
      }

      if (clearedQuestionIds.length > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_12_clear_false_positive_mcq_missing_diagram',
            targetType: 'question_bank',
            targetId: 'in_review_mcq',
            metadataJson: JSON.stringify({
              clearedCount: clearedQuestionIds.length,
              sampleQuestionIds: clearedQuestionIds.slice(0, 50),
            }),
          })
          .run();
      }
    });

    return { clearedCount: clearedQuestionIds.length, clearedQuestionIds };
  }

  /**
   * Phase 9.11: Saves a non-destructive per-question crop rectangle (`0..1` normalized)
   * on `questions.source_page_crop_json`. Passing `crop: null` resets to full page.
   */
  async updateSourcePageCrop(
    actorUserId: string,
    questionId: string,
    rawCrop: unknown
  ): Promise<{ questionId: string; sourcePageCrop: SourcePageCropRect | null }> {
    const existing = await this.db
      .select({ id: questions.id })
      .from(questions)
      .where(eq(questions.id, questionId))
      .get();
    if (!existing) {
      throw new SourcePageError('Question not found', 404, 'QUESTION_NOT_FOUND');
    }

    let nextCrop: SourcePageCropRect | null = null;
    if (rawCrop !== null && rawCrop !== undefined) {
      const normalized = normalizeAndClampCropRect(rawCrop);
      if (!normalized) {
        throw new SourcePageError(
          'Invalid crop rectangle; expected normalized { x, y, w, h } numbers.',
          400,
          'INVALID_CROP_RECT'
        );
      }
      const serialized = serializeSourcePageCrop(normalized);
      nextCrop = serialized ? normalized : null;
    }

    const serialized = serializeSourcePageCrop(nextCrop);
    const nowIso = new Date().toISOString();

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      await tx
        .update(questions)
        .set({
          sourcePageCropJson: serialized,
          updatedAt: nowIso,
        })
        .where(eq(questions.id, questionId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'question.source_page_crop_updated',
          targetType: 'question',
          targetId: questionId,
          metadataJson: JSON.stringify({ crop: nextCrop }),
        })
        .run();
    });

    return { questionId, sourcePageCrop: nextCrop };
  }
}
