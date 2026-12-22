import crypto from 'node:crypto';
import { eq, inArray, isNotNull } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  auditLog,
  driveDiscoveryItems,
  modules,
  questionOptions,
  questionSourcePages,
  questions,
} from '../db/schema';
import {
  hasMissingDiagramMarker,
  prependMissingDiagramMarker,
  stripMissingDiagramMarker,
} from '../../lib/questionDiagramHelpers';
import { detectMissingVisualOrContext } from '../../lib/questionSourceExtractor';
import {
  classifySourcePageMatch,
  type SourcePageIntegrityVerdict,
} from '../../lib/sourcePageIntegrityHelpers';
import { findHighConfidenceRemapPage } from '../../lib/officialKeyRecoveryHelpers';
import { MAX_INSPECTED_FILE_BYTES } from './drive-document-parser';

export class SourcePageIntegrityError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'SOURCE_PAGE_INTEGRITY_ERROR'
  ) {
    super(message);
  }
}

export interface AuditedAttachedQuestionItem {
  questionId: string;
  questionType: 'QCM' | 'QCS' | 'QROC';
  status: string;
  moduleCode: string;
  moduleTitleFr: string;
  stem: string;
  sourceQuestionRef: string | null;
  sourcePageImageId: string;
  sourceDriveFileId: string | null;
  driveFileName: string | null;
  driveModuleLabel: string | null;
  sourcePageNumber: number | null;
  verdict: SourcePageIntegrityVerdict;
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  questionDomains: string[];
  pageDomains: string[];
  crossDomainConflict: boolean;
  reason: string;
  suggestedPageNumber: number | null;
  suggestedPageOverlapRatio: number | null;
  wouldRequireDiagramIfDetached: boolean;
}

export interface SourcePageAuditReport {
  scannedAttachedCount: number;
  scannedWithDriveTextCount: number;
  driveConnected: boolean;
  uniqueFilesCount: number;
  countsByVerdict: Record<SourcePageIntegrityVerdict, number>;
  countsByScope: {
    qcmPublished: number;
    qcmInReview: number;
    qrocPublished: number;
    qrocInReview: number;
  };
  pdfFetchErrors: Array<{ driveFileId: string; fileName: string | null; error: string }>;
  items: AuditedAttachedQuestionItem[];
  mismatches: AuditedAttachedQuestionItem[];
  suspicious: AuditedAttachedQuestionItem[];
}

export const auditSourcePagesSchema = z.object({
  googleAccessToken: z.string().trim().optional(),
  scope: z.enum(['all', 'QCM_QCS', 'QROC']).optional().default('all'),
  status: z.enum(['all', 'published', 'in_review']).optional().default('all'),
  /** Optional pre-extracted page texts by driveFileId (used by tests / client-cached scans). */
  pageTextsByDriveFileId: z.record(z.string(), z.array(z.string())).optional(),
  maxDriveFiles: z.coerce.number().int().min(1).max(60).optional().default(30),
});

export const remediateSourcePagesSchema = z.object({
  mode: z.enum(['detach_mismatches', 'reattach_verified_only']).default('detach_mismatches'),
  confirmedMismatchIds: z.array(z.string().trim().min(1)).min(1).max(500),
  reattachTargets: z
    .array(
      z.object({
        questionId: z.string().trim().min(1),
        driveFileId: z.string().trim().min(1),
        pageNumber: z.coerce.number().int().min(1).max(2000),
      })
    )
    .optional(),
});

function chunkArray<T>(arr: ReadonlyArray<T>, size = 180): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

async function extractPdfPageTextsFromBuffer(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({ data: bytes, verbosity: 0 });
  const doc = await loadingTask.promise;
  try {
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i += 1) {
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const text = (tc.items as Array<{ str?: string; hasEOL?: boolean }>)
        .map((it) => `${it.str ?? ''}${it.hasEOL ? '\n' : ' '}`)
        .join('')
        .replace(/[ \t]+/g, ' ')
        .trim();
      pages.push(text);
    }
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}

async function downloadDrivePdfBytes(
  driveFileId: string,
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<Uint8Array> {
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(driveFileId)}?alt=media`;
  const res = await fetchImpl(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) {
    throw new SourcePageIntegrityError(
      `Drive download failed (${res.status}) for ${driveFileId}`,
      res.status === 401 ? 401 : 502,
      res.status === 401 ? 'DRIVE_TOKEN_EXPIRED' : 'DRIVE_DOWNLOAD_FAILED'
    );
  }
  const lenHeader = Number(res.headers.get('content-length') ?? '0');
  if (lenHeader > MAX_INSPECTED_FILE_BYTES) {
    throw new SourcePageIntegrityError('PDF exceeds 20 MB inspection limit', 413, 'FILE_TOO_LARGE');
  }
  const ab = await res.arrayBuffer();
  if (ab.byteLength > MAX_INSPECTED_FILE_BYTES) {
    throw new SourcePageIntegrityError('PDF exceeds 20 MB inspection limit', 413, 'FILE_TOO_LARGE');
  }
  return new Uint8Array(ab);
}

export class SourcePageIntegrityService {
  private readonly db: AppDatabase;

  constructor(
    private readonly dbOrConn: DatabaseOrConnection,
    private readonly fetchImpl: typeof fetch = fetch
  ) {
    this.db = resolveDb(dbOrConn);
  }

  /**
   * Read-only forensic dry-run audit across ALL questions attached to a `source_page_image_id`
   * (both QROC and QCM/QCS, both `published` and `in_review`).
   * Never mutates DB rows, never calls Gemini.
   */
  async auditSourcePages(
    rawInput: unknown,
    sharedPageTextsCache?: Map<string, string[]>
  ): Promise<SourcePageAuditReport> {
    const parsed = auditSourcePagesSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new SourcePageIntegrityError(
        parsed.error.issues[0]?.message ?? 'Invalid source-page audit parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { googleAccessToken, scope, status, pageTextsByDriveFileId, maxDriveFiles } = parsed.data;

    const rawRows = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        moduleId: questions.moduleId,
        moduleCode: modules.code,
        moduleTitleFr: modules.titleFr,
        stem: questions.stem,
        explanation: questions.explanation,
        sourceQuestionRef: questions.sourceQuestionRef,
        sourcePageImageId: questions.sourcePageImageId,
        sourcePageNumber: questions.sourcePageNumber,
        sourceDriveFileId: questions.sourceDriveFileId,
        imageUrl: questions.imageUrl,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(isNotNull(questions.sourcePageImageId))
      .all();

    const scoped = rawRows.filter((r) => {
      if (!r.sourcePageImageId) return false;
      if (r.status === 'retired') return false;
      if (status !== 'all' && r.status !== status) return false;
      if (scope === 'QCM_QCS' && r.questionType !== 'QCM' && r.questionType !== 'QCS') return false;
      if (scope === 'QROC' && r.questionType !== 'QROC') return false;
      return true;
    });

    const pageIds = Array.from(new Set(scoped.map((r) => r.sourcePageImageId!)));
    const pageMetaById = new Map<string, { driveFileId: string; pageNumber: number }>();
    for (const chunk of chunkArray(pageIds)) {
      const pRows = await this.db
        .select({
          id: questionSourcePages.id,
          driveFileId: questionSourcePages.driveFileId,
          pageNumber: questionSourcePages.pageNumber,
        })
        .from(questionSourcePages)
        .where(inArray(questionSourcePages.id, chunk))
        .all();
      for (const p of pRows) {
        pageMetaById.set(p.id, { driveFileId: p.driveFileId, pageNumber: p.pageNumber });
      }
    }

    const optsByQ = new Map<string, Array<{ optionText: string }>>();
    const mcqIds = scoped.filter((r) => r.questionType !== 'QROC').map((r) => r.id);
    for (const chunk of chunkArray(mcqIds)) {
      const oRows = await this.db
        .select({
          questionId: questionOptions.questionId,
          optionText: questionOptions.optionText,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const o of oRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ optionText: o.optionText });
        optsByQ.set(o.questionId, list);
      }
    }

    const allDriveFileIds = Array.from(
      new Set(
        scoped
          .map((r) => r.sourceDriveFileId ?? pageMetaById.get(r.sourcePageImageId!)?.driveFileId ?? null)
          .filter((id): id is string => Boolean(id))
      )
    );

    const driveMetaById = new Map<string, { name: string; moduleLabel: string | null; mimeType: string }>();
    for (const chunk of chunkArray(allDriveFileIds)) {
      const dRows = await this.db
        .select({
          driveFileId: driveDiscoveryItems.driveFileId,
          name: driveDiscoveryItems.name,
          moduleLabel: driveDiscoveryItems.moduleLabel,
          mimeType: driveDiscoveryItems.mimeType,
        })
        .from(driveDiscoveryItems)
        .where(inArray(driveDiscoveryItems.driveFileId, chunk))
        .all();
      for (const d of dRows) {
        if (!driveMetaById.has(d.driveFileId)) {
          driveMetaById.set(d.driveFileId, {
            name: d.name,
            moduleLabel: d.moduleLabel,
            mimeType: d.mimeType,
          });
        }
      }
    }

    const pageTextsMap = sharedPageTextsCache ?? new Map<string, string[]>();
    if (pageTextsByDriveFileId) {
      for (const [k, v] of Object.entries(pageTextsByDriveFileId)) {
        pageTextsMap.set(k, v);
      }
    }

    const pdfFetchErrors: Array<{ driveFileId: string; fileName: string | null; error: string }> = [];
    const hasToken = Boolean(googleAccessToken && googleAccessToken.trim().length > 0);
    if (hasToken && googleAccessToken) {
      let downloaded = 0;
      for (const fid of allDriveFileIds) {
        if (pageTextsMap.has(fid)) continue;
        if (downloaded >= maxDriveFiles) break;
        const meta = driveMetaById.get(fid);
        if (meta?.mimeType && meta.mimeType.startsWith('image/')) continue;
        try {
          const bytes = await downloadDrivePdfBytes(fid, googleAccessToken, this.fetchImpl);
          const texts = await extractPdfPageTextsFromBuffer(bytes);
          pageTextsMap.set(fid, texts);
          downloaded += 1;
        } catch (err) {
          if (err instanceof SourcePageIntegrityError && err.code === 'DRIVE_TOKEN_EXPIRED') {
            throw err;
          }
          pdfFetchErrors.push({
            driveFileId: fid,
            fileName: meta?.name ?? null,
            error: err instanceof Error ? err.message : 'PDF fetch failed',
          });
        }
      }
    }

    const countsByVerdict: Record<SourcePageIntegrityVerdict, number> = {
      verified_match: 0,
      suspicious_low_overlap: 0,
      confirmed_mismatch: 0,
      no_text_layer_unverified: 0,
    };
    const countsByScope = {
      qcmPublished: 0,
      qcmInReview: 0,
      qrocPublished: 0,
      qrocInReview: 0,
    };

    const items: AuditedAttachedQuestionItem[] = [];
    let scannedWithDriveTextCount = 0;

    for (const q of scoped) {
      const pageMeta = pageMetaById.get(q.sourcePageImageId!);
      const driveFileId = q.sourceDriveFileId ?? pageMeta?.driveFileId ?? null;
      const pageNumber = q.sourcePageNumber ?? pageMeta?.pageNumber ?? null;
      const driveMeta = driveFileId ? driveMetaById.get(driveFileId) : undefined;
      const allPageTexts = driveFileId ? pageTextsMap.get(driveFileId) : undefined;
      const attachedPageText =
        allPageTexts && pageNumber && pageNumber >= 1 && pageNumber <= allPageTexts.length
          ? allPageTexts[pageNumber - 1]
          : null;

      if (attachedPageText && attachedPageText.trim().length >= 40) {
        scannedWithDriveTextCount += 1;
      }

      const qOpts = optsByQ.get(q.id) ?? [];
      const verdictInfo = classifySourcePageMatch({
        stem: q.stem,
        options: qOpts,
        moduleCode: q.moduleCode,
        moduleTitleFr: q.moduleTitleFr,
        sourceQuestionRef: q.sourceQuestionRef,
        attachedPageNumber: pageNumber,
        attachedPageText,
        attachedFileName: driveMeta?.name ?? null,
        allPageTexts,
      });

      const wouldRequire = detectMissingVisualOrContext(
        q.stem,
        qOpts,
        { hasImage: false, questionType: q.questionType },
        q.questionType
      ).missing;

      countsByVerdict[verdictInfo.verdict] += 1;
      if (q.questionType === 'QROC') {
        if (q.status === 'published') countsByScope.qrocPublished += 1;
        else countsByScope.qrocInReview += 1;
      } else {
        if (q.status === 'published') countsByScope.qcmPublished += 1;
        else countsByScope.qcmInReview += 1;
      }

      items.push({
        questionId: q.id,
        questionType: q.questionType as 'QCM' | 'QCS' | 'QROC',
        status: q.status,
        moduleCode: q.moduleCode,
        moduleTitleFr: q.moduleTitleFr,
        stem: q.stem,
        sourceQuestionRef: q.sourceQuestionRef ?? null,
        sourcePageImageId: q.sourcePageImageId!,
        sourceDriveFileId: driveFileId,
        driveFileName: driveMeta?.name ?? null,
        driveModuleLabel: driveMeta?.moduleLabel ?? null,
        sourcePageNumber: pageNumber,
        verdict: verdictInfo.verdict,
        overlapRatio: verdictInfo.overlapRatio,
        matchedTokenCount: verdictInfo.matchedTokenCount,
        totalQuestionTokens: verdictInfo.totalQuestionTokens,
        questionDomains: verdictInfo.questionDomains,
        pageDomains: verdictInfo.pageDomains,
        crossDomainConflict: verdictInfo.crossDomainConflict,
        reason: verdictInfo.reason,
        suggestedPageNumber: verdictInfo.suggestedPageNumber,
        suggestedPageOverlapRatio: verdictInfo.suggestedPageOverlapRatio,
        wouldRequireDiagramIfDetached: wouldRequire,
      });
    }

    const mismatches = items.filter((it) => it.verdict === 'confirmed_mismatch');
    const suspicious = items.filter((it) => it.verdict === 'suspicious_low_overlap');

    return {
      scannedAttachedCount: items.length,
      scannedWithDriveTextCount,
      driveConnected: hasToken || pageTextsMap.size > 0,
      uniqueFilesCount: allDriveFileIds.length,
      countsByVerdict,
      countsByScope,
      pdfFetchErrors,
      items,
      mismatches,
      suspicious,
    };
  }

  /**
   * Safely detaches `source_page_image_id` + clears `source_page_crop_json` ONLY from
   * admin-confirmed mismatched question IDs (zero question deletions; preserves shared
   * `question_source_pages` rows). Re-runs `detectMissingVisualOrContext`:
   * - Self-contained text QCM/QCS -> stays clean WITHOUT `[missing_diagram]`.
   * - Visual/context-dependent question -> safely re-quarantined to `in_review` + `[missing_diagram]`.
   */
  async remediateSourcePages(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    mode: string;
    detachedCount: number;
    reQuarantinedCount: number;
    keptCleanSelfContainedCount: number;
    reattachedCount: number;
    details: Array<{
      questionId: string;
      action: 'detached_kept_clean' | 'detached_quarantined' | 'reattached' | 'skipped';
      oldSourcePageImageId: string | null;
      oldDriveFileId: string | null;
      oldPageNumber: number | null;
      reason: string;
    }>;
  }> {
    const parsed = remediateSourcePagesSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new SourcePageIntegrityError(
        parsed.error.issues[0]?.message ?? 'Invalid source-page remediation payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { mode, confirmedMismatchIds, reattachTargets } = parsed.data;
    const nowIso = new Date().toISOString();
    let detachedCount = 0;
    let reQuarantinedCount = 0;
    let keptCleanSelfContainedCount = 0;
    let reattachedCount = 0;
    const details: Array<{
      questionId: string;
      action: 'detached_kept_clean' | 'detached_quarantined' | 'reattached' | 'skipped';
      oldSourcePageImageId: string | null;
      oldDriveFileId: string | null;
      oldPageNumber: number | null;
      reason: string;
    }> = [];

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const targetRows = await tx
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          stem: questions.stem,
          explanation: questions.explanation,
          imageUrl: questions.imageUrl,
          sourcePageImageId: questions.sourcePageImageId,
          sourceDriveFileId: questions.sourceDriveFileId,
          sourcePageNumber: questions.sourcePageNumber,
        })
        .from(questions)
        .where(inArray(questions.id, confirmedMismatchIds))
        .all();

      const optsByQ = new Map<string, Array<{ optionText: string }>>();
      const mcqIds = targetRows.filter((r) => r.questionType !== 'QROC').map((r) => r.id);
      if (mcqIds.length > 0) {
        const optRows = await tx
          .select({
            questionId: questionOptions.questionId,
            optionText: questionOptions.optionText,
          })
          .from(questionOptions)
          .where(inArray(questionOptions.questionId, mcqIds))
          .all();
        for (const o of optRows) {
          const list = optsByQ.get(o.questionId) ?? [];
          list.push({ optionText: o.optionText });
          optsByQ.set(o.questionId, list);
        }
      }

      if (mode === 'detach_mismatches') {
        for (const q of targetRows) {
          if (!q.sourcePageImageId) {
            details.push({
              questionId: q.id,
              action: 'skipped',
              oldSourcePageImageId: null,
              oldDriveFileId: q.sourceDriveFileId,
              oldPageNumber: q.sourcePageNumber,
              reason: 'Aucune page source attachée.',
            });
            continue;
          }

          const hasManualImage = Boolean(q.imageUrl && q.imageUrl.trim().length > 0);
          const qOpts = optsByQ.get(q.id) ?? [];
          const gate = detectMissingVisualOrContext(
            q.stem,
            qOpts,
            { hasImage: hasManualImage, questionType: q.questionType },
            q.questionType
          );

          const needsQuarantine = !hasManualImage && gate.missing;
          const nextExplanation = needsQuarantine
            ? prependMissingDiagramMarker(q.explanation)
            : hasMissingDiagramMarker(q.explanation)
              ? stripMissingDiagramMarker(q.explanation)
              : q.explanation;

          await tx
            .update(questions)
            .set({
              sourcePageImageId: null,
              sourcePageCropJson: null,
              sourcePageNumber: null,
              explanation: nextExplanation,
              ...(needsQuarantine && q.status === 'published'
                ? { status: 'in_review', verifiedBy: null, verifiedAt: null }
                : {}),
              updatedAt: nowIso,
            })
            .where(eq(questions.id, q.id))
            .run();

          detachedCount += 1;
          if (needsQuarantine) {
            reQuarantinedCount += 1;
            details.push({
              questionId: q.id,
              action: 'detached_quarantined',
              oldSourcePageImageId: q.sourcePageImageId,
              oldDriveFileId: q.sourceDriveFileId,
              oldPageNumber: q.sourcePageNumber,
              reason: `Page erronée détachée et question remise en revue (${gate.matchedCue ?? 'support visuel requis'}).`,
            });
          } else {
            keptCleanSelfContainedCount += 1;
            details.push({
              questionId: q.id,
              action: 'detached_kept_clean',
              oldSourcePageImageId: q.sourcePageImageId,
              oldDriveFileId: q.sourceDriveFileId,
              oldPageNumber: q.sourcePageNumber,
              reason: 'Page erronée détachée ; question autonome conservée propre sans drapeau [missing_diagram].',
            });
          }
        }
      } else if (mode === 'reattach_verified_only' && reattachTargets && reattachTargets.length > 0) {
        for (const rt of reattachTargets) {
          const matchedPage = await tx
            .select({
              id: questionSourcePages.id,
              pageNumber: questionSourcePages.pageNumber,
              driveFileId: questionSourcePages.driveFileId,
            })
            .from(questionSourcePages)
            .where(eq(questionSourcePages.driveFileId, rt.driveFileId))
            .all();
          const hit = matchedPage.find((p) => p.pageNumber === rt.pageNumber);
          if (!hit) {
            details.push({
              questionId: rt.questionId,
              action: 'skipped',
              oldSourcePageImageId: null,
              oldDriveFileId: rt.driveFileId,
              oldPageNumber: rt.pageNumber,
              reason: 'Page vérifiée absente du cache question_source_pages.',
            });
            continue;
          }
          await tx
            .update(questions)
            .set({
              sourcePageImageId: hit.id,
              sourceDriveFileId: hit.driveFileId,
              sourcePageNumber: hit.pageNumber,
              sourcePageCropJson: null,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, rt.questionId))
            .run();
          reattachedCount += 1;
          details.push({
            questionId: rt.questionId,
            action: 'reattached',
            oldSourcePageImageId: null,
            oldDriveFileId: hit.driveFileId,
            oldPageNumber: hit.pageNumber,
            reason: `Ré-attaché à la page vérifiée #${hit.pageNumber}.`,
          });
        }
      }

      if (detachedCount > 0 || reattachedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_13_remediate_source_pages',
            targetType: 'question_bank',
            targetId: mode,
            metadataJson: JSON.stringify({
              mode,
              detachedCount,
              reQuarantinedCount,
              keptCleanSelfContainedCount,
              reattachedCount,
              questionIds: confirmedMismatchIds.slice(0, 100),
            }),
          })
          .run();
      }
    });

    return {
      mode,
      detachedCount,
      reQuarantinedCount,
      keptCleanSelfContainedCount,
      reattachedCount,
      details,
    };
  }

  /**
   * Phase 9.14: Preview-first safe auto-remap for mismatched (15), suspect (68),
   * and detached questions using strict stem+option overlap (>= 0.45) and zero
   * cross-module contamination. Also surfaces exact `no_text_layer_unverified` items.
   */
  async previewSafePageRemap(rawInput: unknown): Promise<{
    driveConnected: boolean;
    scannedCount: number;
    candidateMoves: Array<{
      questionId: string;
      questionType: 'QCM' | 'QCS' | 'QROC';
      status: string;
      moduleCode: string;
      stem: string;
      sourceQuestionRef: string | null;
      driveFileId: string;
      driveFileName: string | null;
      currentPageNumber: number | null;
      suggestedPageNumber: number;
      overlapRatio: number;
      matchedTokenCount: number;
      totalQuestionTokens: number;
      hasCachedImage: boolean;
      sourceVerdict: SourcePageIntegrityVerdict | 'unattached';
      reason: string;
    }>;
    noTextLayerItems: Array<{
      questionId: string;
      questionType: 'QCM' | 'QCS' | 'QROC';
      status: string;
      moduleCode: string;
      stem: string;
      sourceQuestionRef: string | null;
      driveFileId: string | null;
      driveFileName: string | null;
      sourcePageNumber: number | null;
      reason: string;
    }>;
    unmatchedCount: number;
  }> {
    const remapPreviewSchema = z.object({
      googleAccessToken: z.string().trim().optional(),
      scope: z.enum(['all', 'QCM_QCS', 'QROC']).optional().default('all'),
      status: z.enum(['all', 'published', 'in_review']).optional().default('all'),
      minOverlapRatio: z.coerce.number().min(0.45).max(0.95).optional().default(0.45),
      pageTextsByDriveFileId: z.record(z.string(), z.array(z.string())).optional(),
    });
    const parsed = remapPreviewSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new SourcePageIntegrityError(
        parsed.error.issues[0]?.message ?? 'Invalid remap preview parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { googleAccessToken, scope, status, minOverlapRatio, pageTextsByDriveFileId } =
      parsed.data;

    // Shared cache so each Drive PDF is downloaded & parsed AT MOST ONCE per preview request
    const sharedPageTextsCache = new Map<string, string[]>();
    if (pageTextsByDriveFileId) {
      for (const [k, v] of Object.entries(pageTextsByDriveFileId)) {
        sharedPageTextsCache.set(k, v);
      }
    }

    // 1. Run standard read-only integrity audit on attached rows (populates sharedPageTextsCache)
    const auditReport = await this.auditSourcePages(
      {
        googleAccessToken,
        scope,
        status,
        pageTextsByDriveFileId,
      },
      sharedPageTextsCache
    );

    // 2. Also include detached questions that still have sourceDriveFileId (without sourcePageImageId)
    const allRows = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        status: questions.status,
        moduleCode: modules.code,
        moduleTitleFr: modules.titleFr,
        stem: questions.stem,
        sourceQuestionRef: questions.sourceQuestionRef,
        sourcePageImageId: questions.sourcePageImageId,
        sourceDriveFileId: questions.sourceDriveFileId,
        sourcePageNumber: questions.sourcePageNumber,
      })
      .from(questions)
      .innerJoin(modules, eq(questions.moduleId, modules.id))
      .where(isNotNull(questions.sourceDriveFileId))
      .all();

    const detachedRows = allRows.filter((r) => {
      if (r.sourcePageImageId) return false;
      if (r.status === 'retired') return false;
      if (status !== 'all' && r.status !== status) return false;
      if (scope === 'QCM_QCS' && r.questionType !== 'QCM' && r.questionType !== 'QCS') return false;
      if (scope === 'QROC' && r.questionType !== 'QROC') return false;
      return true;
    });

    const targetIds = Array.from(
      new Set([
        ...auditReport.mismatches.map((m) => m.questionId),
        ...auditReport.suspicious.map((s) => s.questionId),
        ...detachedRows.map((d) => d.id),
      ])
    );

    const driveIds = Array.from(
      new Set(
        [
          ...auditReport.items.map((i) => i.sourceDriveFileId),
          ...detachedRows.map((d) => d.sourceDriveFileId),
        ].filter((id): id is string => Boolean(id))
      )
    );

    const optsByQ = new Map<string, Array<{ optionText: string }>>();
    for (const chunk of chunkArray(targetIds)) {
      const oRows = await this.db
        .select({ questionId: questionOptions.questionId, optionText: questionOptions.optionText })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const o of oRows) {
        const list = optsByQ.get(o.questionId) ?? [];
        list.push({ optionText: o.optionText });
        optsByQ.set(o.questionId, list);
      }
    }

    const driveMetaById = new Map<string, { name: string; mimeType: string }>();
    for (const chunk of chunkArray(driveIds)) {
      const dRows = await this.db
        .select({
          driveFileId: driveDiscoveryItems.driveFileId,
          name: driveDiscoveryItems.name,
          mimeType: driveDiscoveryItems.mimeType,
        })
        .from(driveDiscoveryItems)
        .where(inArray(driveDiscoveryItems.driveFileId, chunk))
        .all();
      for (const d of dRows) {
        if (!driveMetaById.has(d.driveFileId)) {
          driveMetaById.set(d.driveFileId, { name: d.name, mimeType: d.mimeType });
        }
      }
    }

    // Load cached pages to indicate whether target WebP already exists
    const cachedPageKeys = new Set<string>();
    for (const chunk of chunkArray(driveIds)) {
      const pRows = await this.db
        .select({
          driveFileId: questionSourcePages.driveFileId,
          pageNumber: questionSourcePages.pageNumber,
        })
        .from(questionSourcePages)
        .where(inArray(questionSourcePages.driveFileId, chunk))
        .all();
      for (const p of pRows) cachedPageKeys.add(`${p.driveFileId}:${p.pageNumber}`);
    }

    // Reuse cached pageTexts from step 1; skip files that already failed in step 1
    const pageTextsMap = sharedPageTextsCache;
    const failedDriveIds = new Set(auditReport.pdfFetchErrors.map((e) => e.driveFileId));
    const hasToken = Boolean(googleAccessToken && googleAccessToken.trim().length > 0);
    if (hasToken && googleAccessToken) {
      for (const fid of driveIds) {
        if (pageTextsMap.has(fid) || failedDriveIds.has(fid)) continue;
        const meta = driveMetaById.get(fid);
        if (meta?.mimeType && meta.mimeType.startsWith('image/')) continue;
        try {
          const bytes = await downloadDrivePdfBytes(fid, googleAccessToken, this.fetchImpl);
          const texts = await extractPdfPageTextsFromBuffer(bytes);
          pageTextsMap.set(fid, texts);
        } catch (err) {
          if (err instanceof SourcePageIntegrityError && err.code === 'DRIVE_TOKEN_EXPIRED') {
            throw err;
          }
          // Non-fatal: continue evaluating remaining PDFs instead of failing the whole step
        }
      }
    }

    const candidateMoves: Array<{
      questionId: string;
      questionType: 'QCM' | 'QCS' | 'QROC';
      status: string;
      moduleCode: string;
      stem: string;
      sourceQuestionRef: string | null;
      driveFileId: string;
      driveFileName: string | null;
      currentPageNumber: number | null;
      suggestedPageNumber: number;
      overlapRatio: number;
      matchedTokenCount: number;
      totalQuestionTokens: number;
      hasCachedImage: boolean;
      sourceVerdict: SourcePageIntegrityVerdict | 'unattached';
      reason: string;
    }> = [];

    const checkList: Array<{
      id: string;
      questionType: 'QCM' | 'QCS' | 'QROC';
      status: string;
      moduleCode: string;
      moduleTitleFr: string;
      stem: string;
      sourceQuestionRef: string | null;
      driveFileId: string | null;
      currentPageNumber: number | null;
      sourceVerdict: SourcePageIntegrityVerdict | 'unattached';
    }> = [
      ...auditReport.mismatches.map((m) => ({
        id: m.questionId,
        questionType: m.questionType,
        status: m.status,
        moduleCode: m.moduleCode,
        moduleTitleFr: m.moduleTitleFr,
        stem: m.stem,
        sourceQuestionRef: m.sourceQuestionRef,
        driveFileId: m.sourceDriveFileId,
        currentPageNumber: m.sourcePageNumber,
        sourceVerdict: m.verdict,
      })),
      ...auditReport.suspicious.map((s) => ({
        id: s.questionId,
        questionType: s.questionType,
        status: s.status,
        moduleCode: s.moduleCode,
        moduleTitleFr: s.moduleTitleFr,
        stem: s.stem,
        sourceQuestionRef: s.sourceQuestionRef,
        driveFileId: s.sourceDriveFileId,
        currentPageNumber: s.sourcePageNumber,
        sourceVerdict: s.verdict,
      })),
      ...detachedRows.map((d) => ({
        id: d.id,
        questionType: d.questionType as 'QCM' | 'QCS' | 'QROC',
        status: d.status,
        moduleCode: d.moduleCode,
        moduleTitleFr: d.moduleTitleFr,
        stem: d.stem,
        sourceQuestionRef: d.sourceQuestionRef,
        driveFileId: d.sourceDriveFileId,
        currentPageNumber: d.sourcePageNumber,
        sourceVerdict: 'unattached' as const,
      })),
    ];

    let unmatchedCount = 0;
    for (const item of checkList) {
      if (!item.driveFileId) {
        unmatchedCount += 1;
        continue;
      }
      const pTexts = pageTextsMap.get(item.driveFileId);
      if (!pTexts || pTexts.length === 0) {
        unmatchedCount += 1;
        continue;
      }
      const meta = driveMetaById.get(item.driveFileId);
      const qOpts = optsByQ.get(item.id) ?? [];
      const hit = findHighConfidenceRemapPage({
        stem: item.stem,
        options: qOpts,
        moduleCode: item.moduleCode,
        moduleTitleFr: item.moduleTitleFr,
        sourceQuestionRef: item.sourceQuestionRef,
        currentPageNumber: item.currentPageNumber,
        fileName: meta?.name ?? null,
        pageTexts: pTexts,
        minOverlapRatio,
      });
      if (hit.allowed && hit.suggestedPageNumber !== null) {
        candidateMoves.push({
          questionId: item.id,
          questionType: item.questionType,
          status: item.status,
          moduleCode: item.moduleCode,
          stem: item.stem,
          sourceQuestionRef: item.sourceQuestionRef,
          driveFileId: item.driveFileId,
          driveFileName: meta?.name ?? null,
          currentPageNumber: item.currentPageNumber,
          suggestedPageNumber: hit.suggestedPageNumber,
          overlapRatio: hit.overlapRatio,
          matchedTokenCount: hit.matchedTokenCount,
          totalQuestionTokens: hit.totalQuestionTokens,
          hasCachedImage: cachedPageKeys.has(`${item.driveFileId}:${hit.suggestedPageNumber}`),
          sourceVerdict: item.sourceVerdict,
          reason: hit.reason,
        });
      } else {
        unmatchedCount += 1;
      }
    }

    const noTextLayerItems = auditReport.items
      .filter((i) => i.verdict === 'no_text_layer_unverified')
      .map((i) => ({
        questionId: i.questionId,
        questionType: i.questionType,
        status: i.status,
        moduleCode: i.moduleCode,
        stem: i.stem,
        sourceQuestionRef: i.sourceQuestionRef,
        driveFileId: i.sourceDriveFileId,
        driveFileName: i.driveFileName,
        sourcePageNumber: i.sourcePageNumber,
        reason: i.reason,
      }));

    return {
      driveConnected: hasToken || pageTextsMap.size > 0,
      scannedCount: checkList.length,
      candidateMoves,
      noTextLayerItems,
      unmatchedCount,
    };
  }

  /**
   * Phase 9.14: Applies admin-confirmed high-confidence page remaps.
   * Updates cached `sourcePageImageId` immediately when present; returns `needsClientRenderTargets`
   * for any target PDF page not yet stored in `question_source_pages`.
   */
  async applySafePageRemap(
    actorUserId: string,
    rawInput: unknown
  ): Promise<{
    remappedCount: number;
    updatedWithCachedImageCount: number;
    needsClientRenderTargets: Array<{
      questionId: string;
      driveFileId: string;
      pageNumber: number;
    }>;
  }> {
    const applyRemapSchema = z.object({
      moves: z
        .array(
          z.object({
            questionId: z.string().trim().min(1),
            driveFileId: z.string().trim().min(1),
            targetPageNumber: z.coerce.number().int().min(1).max(2000),
          })
        )
        .min(1)
        .max(500),
    });

    const parsed = applyRemapSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new SourcePageIntegrityError(
        parsed.error.issues[0]?.message ?? 'Invalid remap apply payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { moves } = parsed.data;
    const nowIso = new Date().toISOString();
    let remappedCount = 0;
    let updatedWithCachedImageCount = 0;
    const needsClientRenderTargets: Array<{
      questionId: string;
      driveFileId: string;
      pageNumber: number;
    }> = [];

    // Load cached target pages in safe chunks outside long write transaction
    const driveIds = Array.from(new Set(moves.map((m) => m.driveFileId)));
    const cachedMap = new Map<string, string>();
    for (const chunk of chunkArray(driveIds)) {
      const cachedRows = await this.db
        .select({
          id: questionSourcePages.id,
          driveFileId: questionSourcePages.driveFileId,
          pageNumber: questionSourcePages.pageNumber,
        })
        .from(questionSourcePages)
        .where(inArray(questionSourcePages.driveFileId, chunk))
        .all();
      for (const p of cachedRows) {
        cachedMap.set(`${p.driveFileId}:${p.pageNumber}`, p.id);
      }
    }

    // Apply moves in bounded transaction batches (50 per batch) so Turso stays fast and avoids timeouts
    const BATCH_SIZE = 50;
    for (let i = 0; i < moves.length; i += BATCH_SIZE) {
      const batch = moves.slice(i, i + BATCH_SIZE);
      await runWriteTransactionOn(this.dbOrConn, async (tx) => {
        for (const m of batch) {
          const cachedId = cachedMap.get(`${m.driveFileId}:${m.targetPageNumber}`) ?? null;
          await tx
            .update(questions)
            .set({
              sourceDriveFileId: m.driveFileId,
              sourcePageNumber: m.targetPageNumber,
              sourcePageImageId: cachedId,
              sourcePageCropJson: null,
              updatedAt: nowIso,
            })
            .where(eq(questions.id, m.questionId))
            .run();

          remappedCount += 1;
          if (cachedId) {
            updatedWithCachedImageCount += 1;
          } else {
            needsClientRenderTargets.push({
              questionId: m.questionId,
              driveFileId: m.driveFileId,
              pageNumber: m.targetPageNumber,
            });
          }
        }
      });
    }

    if (remappedCount > 0) {
      await runWriteTransactionOn(this.dbOrConn, async (tx) => {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId,
            action: 'question_bank.phase9_14_remap_source_pages',
            targetType: 'question_bank',
            targetId: 'safe_remap',
            metadataJson: JSON.stringify({
              remappedCount,
              updatedWithCachedImageCount,
              needsClientRenderCount: needsClientRenderTargets.length,
              questionIds: moves.map((m) => m.questionId).slice(0, 100),
            }),
          })
          .run();
      });
    }

    return {
      remappedCount,
      updatedWithCachedImageCount,
      needsClientRenderTargets,
    };
  }
}
