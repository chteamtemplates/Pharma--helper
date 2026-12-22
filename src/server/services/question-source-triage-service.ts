import crypto from 'node:crypto';
import { and, asc, eq, inArray, isNull, like, ne, or } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  type AppDatabase,
  type DatabaseConnection,
} from '../db/client';
import {
  auditLog,
  chapters,
  curriculumStagingDrafts,
  curriculumStagingModules,
  curriculumStagingResources,
  documents,
  driveDiscoveryItems,
  driveDiscoveryScans,
  ingestionItems,
  ingestionJobs,
  modules,
  questionOptions,
  questions,
  questionSourceTriage,
  settings,
  sources,
} from '../db/schema';
import { sanitizeMetadataJson } from './auth-service';
import type { DriveApiFetch } from './drive-discovery-service';
import {
  getGoogleWorkspaceExportTarget,
  MAX_INSPECTED_FILE_BYTES,
  parseDriveDocumentBuffer,
} from './drive-document-parser';
import { computeQuestionContentHash } from './question-service';
import {
  extractCompanionQrocAnswerEntries,
  extractQrocKeywords,
  extractQrocQuestionsFromText,
  extractQuestionsFromDocumentText,
  findBestCompanionAnswerSource,
  hasOpenEndedGeneticTdCue,
  hasUtf8Mojibake,
  isCompanionAnswerKeyFilename,
  isLegacyQrocLectureFalsePositive,
  isQuarantinedTdGlucidesDraftQroc,
  isSolutionTdSourceTitle,
  isValidCleanQcmQuestion,
  matchChapterForTopic,
  matchCompanionAnswerForQuestion,
  repairUtf8Mojibake,
  resolveTargetY2Module,
  type CompanionQrocAnswerMap,
} from '../../lib/questionSourceExtractor';
import {
  prependMissingDiagramMarker,
  questionRequiresDiagram,
  stripNeedsVerificationMarker,
  stripTrailingOptionAnswerCue,
} from '../../lib/questionDiagramHelpers';
import {
  buildQuestionSourceTriageSummary,
  decideAutoTriageOutcome,
  enrichQuestionSourceCandidate,
  filterQuestionSourceItems,
  isLikelyLocalCourseFalsePositivePaces,
  isRecoverableQrocTriageCandidate,
  shouldSkipUnextractableQrocSource,
  QUESTION_SOURCE_TRIAGE_STATUSES,
  type AutoTriageAndExtractResponseDto,
  type AutoTriageOutcomeDto,
  type ExtractedSourceFileResultDto,
  type QrocRescueAndExtractResponseDto,
  type QuestionSourceCueFilter,
  type QuestionSourceItemDto,
  type QuestionSourcesResponseDto,
  type QuestionSourceTriageStatus,
} from '../../lib/questionSourceTriageHelpers';

export class QuestionSourceTriageError extends Error {
  statusCode: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    statusCode = 400,
    code = 'TRIAGE_ERROR',
    details?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const updateQuestionSourceTriageSchema = z.object({
  triageStatus: z.enum(QUESTION_SOURCE_TRIAGE_STATUSES),
  targetModuleCode: z.string().trim().max(64).nullable().optional(),
  notes: z.string().trim().max(1000).optional().default(''),
});

export const autoTriageAndExtractSchema = z.object({
  autoTriageOnly: z.boolean().optional().default(false),
  forceReextract: z.boolean().optional().default(false),
  purgeAndReextract: z.boolean().optional().default(false),
  purgeOnly: z.boolean().optional().default(false),
});

export const qrocRescueAndExtractSchema = z.object({
  reclassifyOnly: z.boolean().optional().default(false),
  forceReextract: z.boolean().optional().default(false),
  pairCompanionsOnly: z.boolean().optional().default(false),
  batchSize: z.coerce.number().int().min(1).max(50).optional().default(30),
});

const CANDIDATE_RESOURCE_CATEGORIES = new Set(['exam', 'td', 'exercise', 'correction']);

function chunkArray<T>(items: ReadonlyArray<T>, size = 200): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function isLikelyNonQcmLectureOrOpenTdName(
  title: string,
  resourceCategory?: string | null
): boolean {
  const clean = repairUtf8Mojibake(title).trim();
  if (isSolutionTdSourceTitle(clean)) {
    return true;
  }
  const cat = (resourceCategory ?? '').trim().toLowerCase();
  const hasExplicitQcmCue = /\b(?:qcm|qcs|corrig[eé]|emd|rattrapage|synthese|synth[eè]se)\b/i.test(
    clean
  );
  if (cat === 'cours' || cat === 'lecture') {
    return !hasExplicitQcmCue;
  }
  if (/^(?:[\d\-_\s]*cours|lecture|polycopi[eé]|r[eé]sum[eé])\b/i.test(clean) && !hasExplicitQcmCue) {
    return true;
  }
  if (/^[\d\-_\s]*td\b/i.test(clean) && !hasExplicitQcmCue) {
    return true;
  }
  return false;
}

function sanitizeGoogleToken(rawToken: string | undefined | null): string | null {
  if (!rawToken) return null;
  const trimmed = rawToken.trim().replace(/^Bearer\s+/i, '').trim();
  if (trimmed.length < 16 || trimmed.length > 4096) return null;
  if (/[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function parseDriveErrorMessage(res: Response): Promise<string> {
  const raw = await res.text().catch(() => '');
  if (!raw) return `HTTP ${res.status}`;
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: string } };
    return parsed?.error?.message?.slice(0, 240) ?? `HTTP ${res.status}`;
  } catch {
    return raw.slice(0, 240);
  }
}

export interface QuestionSourceTriageServiceOptions {
  nowProvider?: () => Date;
  driveFetch?: DriveApiFetch;
  retryDelayMs?: number;
}

export class QuestionSourceTriageService {
  private readonly connection: DatabaseConnection | AppDatabase;
  private readonly db: AppDatabase;
  private readonly nowProvider: () => Date;
  private readonly driveFetch: DriveApiFetch;
  private readonly retryDelayMs: number;

  constructor(
    connection: DatabaseConnection | AppDatabase,
    nowProviderOrOptions?: (() => Date) | QuestionSourceTriageServiceOptions
  ) {
    this.connection = connection;
    this.db = resolveDb(connection);
    if (typeof nowProviderOrOptions === 'function') {
      this.nowProvider = nowProviderOrOptions;
      this.driveFetch = (input, init) => fetch(input, init);
      this.retryDelayMs = 250;
    } else {
      this.nowProvider = nowProviderOrOptions?.nowProvider ?? (() => new Date());
      this.driveFetch = nowProviderOrOptions?.driveFetch ?? ((input, init) => fetch(input, init));
      this.retryDelayMs = nowProviderOrOptions?.retryDelayMs ?? 250;
    }
  }

  private async downloadDriveFileBytes(
    driveFileId: string,
    mimeType: string,
    googleToken: string
  ): Promise<{ buffer: Buffer } | { error: string; statusCode?: number; authExpired?: boolean }> {
    const exportTarget = getGoogleWorkspaceExportTarget(mimeType);
    const url = exportTarget
      ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          driveFileId
        )}/export?mimeType=${encodeURIComponent(exportTarget.exportMime)}&supportsAllDrives=true`
      : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
          driveFileId
        )}?alt=media&supportsAllDrives=true`;

    const maxRetries = 2;
    let attempt = 0;

    while (true) {
      attempt += 1;
      try {
        const res = await this.driveFetch(url, {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${googleToken}`,
          },
          signal: AbortSignal.timeout(25_000),
        });

        if (res.status === 401) {
          return {
            error: 'Google Drive OAuth token expired or invalid.',
            statusCode: 401,
            authExpired: true,
          };
        }

        if (isRetryableHttpStatus(res.status) && attempt <= maxRetries) {
          if (this.retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
          }
          continue;
        }

        if (!res.ok) {
          const msg = await parseDriveErrorMessage(res);
          return {
            error: `Drive download failed (${res.status}): ${msg}`,
            statusCode: res.status,
          };
        }

        const arrayBuf = await res.arrayBuffer();
        if (arrayBuf.byteLength === 0) {
          return { error: 'Downloaded file is empty (0 bytes).' };
        }
        if (arrayBuf.byteLength > MAX_INSPECTED_FILE_BYTES) {
          return {
            error: `Downloaded file exceeds ${Math.round(MAX_INSPECTED_FILE_BYTES / (1024 * 1024))} MB safety cap.`,
          };
        }

        return { buffer: Buffer.from(arrayBuf) };
      } catch (err) {
        if (attempt <= maxRetries) {
          if (this.retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
          }
          continue;
        }
        return {
          error: `Drive network failure: ${err instanceof Error ? err.message : 'Unknown error'}`,
        };
      }
    }
  }

  async listQuestionSourcesForScan(
    scanId: string,
    filters?: {
      module?: string;
      promo?: string;
      cue?: QuestionSourceCueFilter;
      triageStatus?: QuestionSourceTriageStatus | 'all';
      search?: string;
    }
  ): Promise<QuestionSourcesResponseDto> {
    const scan = await this.db
      .select({
        id: driveDiscoveryScans.id,
        rootFolderName: driveDiscoveryScans.rootFolderName,
        studyYear: driveDiscoveryScans.studyYear,
      })
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();

    if (!scan) {
      throw new QuestionSourceTriageError('Drive discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    const allScanItems = await this.db
      .select()
      .from(driveDiscoveryItems)
      .where(and(eq(driveDiscoveryItems.scanId, scanId), eq(driveDiscoveryItems.itemKind, 'file')))
      .orderBy(asc(driveDiscoveryItems.moduleLabel), asc(driveDiscoveryItems.name))
      .all();

    const draftRows = await this.db
      .select({ id: curriculumStagingDrafts.id })
      .from(curriculumStagingDrafts)
      .where(eq(curriculumStagingDrafts.scanId, scanId))
      .all();

    const stagingExerciseByFileId = new Map<
      string,
      { titleFr: string; curationNote: string; moduleCode: string | null }
    >();
    if (draftRows.length > 0) {
      const draftIds = draftRows.map((d) => d.id);
      const stMods = await this.db
        .select({
          id: curriculumStagingModules.id,
          proposedCode: curriculumStagingModules.proposedCode,
        })
        .from(curriculumStagingModules)
        .where(inArray(curriculumStagingModules.draftId, draftIds))
        .all();
      const modCodeMap = new Map(stMods.map((m) => [m.id, m.proposedCode]));

      const exerciseResRows = await this.db
        .select()
        .from(curriculumStagingResources)
        .where(
          and(
            inArray(curriculumStagingResources.draftId, draftIds),
            eq(curriculumStagingResources.resourceKind, 'exercise')
          )
        )
        .all();

      for (const r of exerciseResRows) {
        if (!stagingExerciseByFileId.has(r.driveFileId)) {
          stagingExerciseByFileId.set(r.driveFileId, {
            titleFr: r.titleFr,
            curationNote: r.curationNote,
            moduleCode: modCodeMap.get(r.stagingModuleId) ?? null,
          });
        }
      }
    }

    const savedTriageRows = await this.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.scanId, scanId))
      .all();
    const triageByFileId = new Map(savedTriageRows.map((t) => [t.driveFileId, t]));

    let scanTotalDetectedQuestions = 0;
    const candidateItems: QuestionSourceItemDto[] = [];

    for (const row of allScanItems) {
      scanTotalDetectedQuestions += row.extractedQuestionsCount ?? 0;

      const stagingExercise = stagingExerciseByFileId.get(row.driveFileId);
      const matchesCriteria =
        (row.extractedQuestionsCount ?? 0) > 0 ||
        CANDIDATE_RESOURCE_CATEGORIES.has(String(row.resourceCategory).toLowerCase()) ||
        Boolean(stagingExercise);

      if (!matchesCriteria) {
        continue;
      }

      const saved = triageByFileId.get(row.driveFileId);
      candidateItems.push(
        enrichQuestionSourceCandidate({
          scanId,
          driveFileId: row.driveFileId,
          name: repairUtf8Mojibake(row.name),
          mimeType: row.mimeType,
          pathText: repairUtf8Mojibake(row.pathText),
          promoLabel: row.promoLabel ? repairUtf8Mojibake(row.promoLabel) : null,
          moduleLabel: row.moduleLabel ? repairUtf8Mojibake(row.moduleLabel) : null,
          resourceCategory: row.resourceCategory,
          detectedSemester: row.detectedSemester ?? null,
          fileSizeBytes: row.fileSizeBytes ?? null,
          webViewLink: row.webViewLink ?? null,
          inspectionStatus: row.inspectionStatus,
          inspectionNote: repairUtf8Mojibake(row.inspectionNote),
          extractedSummary: repairUtf8Mojibake(row.extractedSummary),
          extractedQuestionsCount: row.extractedQuestionsCount ?? 0,
          hasCorrectionCue: Boolean(row.hasCorrectionCue),
          isStagingExerciseResource: Boolean(stagingExercise),
          stagingExerciseTitleFr: stagingExercise?.titleFr
            ? repairUtf8Mojibake(stagingExercise.titleFr)
            : null,
          stagingExerciseNote: stagingExercise?.curationNote
            ? repairUtf8Mojibake(stagingExercise.curationNote)
            : null,
          stagingModuleCode: stagingExercise?.moduleCode ?? null,
          savedTriageStatus: (saved?.triageStatus as QuestionSourceTriageStatus | undefined) ?? null,
          savedTargetModuleCode: saved?.targetModuleCode ?? null,
          savedNotes: saved?.notes ?? null,
          triageUpdatedBy: saved?.updatedBy ?? null,
          triageUpdatedAt: saved?.updatedAt ?? null,
          lastExtractedAt: saved?.lastExtractedAt ?? null,
          lastExtractionJobId: saved?.lastExtractionJobId ?? null,
          extractedQuestionsInserted: saved?.extractedQuestionsInserted ?? 0,
          extractedDuplicatesSkipped: saved?.extractedDuplicatesSkipped ?? 0,
          extractedNeedsKeyCount: saved?.extractedNeedsKeyCount ?? 0,
          lastExtractionError: saved?.lastExtractionError ?? '',
        })
      );
    }

    candidateItems.sort((a, b) => {
      if (b.extractedQuestionsCount !== a.extractedQuestionsCount) {
        return b.extractedQuestionsCount - a.extractedQuestionsCount;
      }
      if (Number(b.isStagingExerciseResource) !== Number(a.isStagingExerciseResource)) {
        return Number(b.isStagingExerciseResource) - Number(a.isStagingExerciseResource);
      }
      const modCmp = (a.moduleLabel ?? '').localeCompare(b.moduleLabel ?? '', 'fr');
      if (modCmp !== 0) return modCmp;
      return a.name.localeCompare(b.name, 'fr');
    });

    const summary = buildQuestionSourceTriageSummary({
      scanId: scan.id,
      scanRootFolderName: scan.rootFolderName,
      studyYear: scan.studyYear,
      items: candidateItems,
      scanTotalDetectedQuestionsOverride: scanTotalDetectedQuestions,
    });

    const filteredItems = filters ? filterQuestionSourceItems(candidateItems, filters) : candidateItems;

    return {
      summary,
      items: filteredItems,
    };
  }

  async updateQuestionSourceTriage(
    actorId: string,
    scanId: string,
    driveFileId: string,
    input: unknown
  ): Promise<QuestionSourcesResponseDto & { updatedItem: QuestionSourceItemDto }> {
    const parsed = updateQuestionSourceTriageSchema.safeParse(input);
    if (!parsed.success) {
      throw new QuestionSourceTriageError(
        parsed.error.issues[0]?.message ?? 'Invalid triage payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const scan = await this.db
      .select({ id: driveDiscoveryScans.id })
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new QuestionSourceTriageError('Drive discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    const discoveryItem = await this.db
      .select({
        id: driveDiscoveryItems.id,
        driveFileId: driveDiscoveryItems.driveFileId,
        name: driveDiscoveryItems.name,
        moduleLabel: driveDiscoveryItems.moduleLabel,
      })
      .from(driveDiscoveryItems)
      .where(
        and(eq(driveDiscoveryItems.scanId, scanId), eq(driveDiscoveryItems.driveFileId, driveFileId))
      )
      .get();

    if (!discoveryItem) {
      throw new QuestionSourceTriageError(
        'Discovery file item not found in scan',
        404,
        'SOURCE_FILE_NOT_FOUND'
      );
    }

    const nowIso = this.nowProvider().toISOString();
    const targetModuleCode = parsed.data.targetModuleCode?.trim()
      ? parsed.data.targetModuleCode.trim()
      : null;

    await runWriteTransactionOn(this.connection, async (tx) => {
      const existing = await tx
        .select()
        .from(questionSourceTriage)
        .where(
          and(
            eq(questionSourceTriage.scanId, scanId),
            eq(questionSourceTriage.driveFileId, driveFileId)
          )
        )
        .get();

      const previousStatus = existing?.triageStatus ?? 'pending_triage';

      if (existing) {
        await tx
          .update(questionSourceTriage)
          .set({
            triageStatus: parsed.data.triageStatus,
            targetModuleCode,
            notes: parsed.data.notes,
            updatedBy: actorId,
            updatedAt: nowIso,
          })
          .where(eq(questionSourceTriage.id, existing.id))
          .run();
      } else {
        await tx
          .insert(questionSourceTriage)
          .values({
            id: `qtriage-${crypto.randomUUID().slice(0, 12)}`,
            scanId,
            driveFileId,
            triageStatus: parsed.data.triageStatus,
            targetModuleCode,
            notes: parsed.data.notes,
            updatedBy: actorId,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question_source_triage.updated',
          targetType: 'drive_discovery_item',
          targetId: `${scanId}:${driveFileId}`,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              scanId,
              driveFileId,
              filename: discoveryItem.name,
              previousTriageStatus: previousStatus,
              newTriageStatus: parsed.data.triageStatus,
              targetModuleCode,
              notes: parsed.data.notes,
            })
          ),
        })
        .run();
    });

    const fullResult = await this.listQuestionSourcesForScan(scanId);
    const updatedItem = fullResult.items.find((i) => i.driveFileId === driveFileId);
    if (!updatedItem) {
      throw new QuestionSourceTriageError(
        'Updated item missing from candidate question sources list',
        500,
        'TRIAGE_READBACK_ERROR'
      );
    }

    return {
      ...fullResult,
      updatedItem,
    };
  }

  async autoTriagePendingSources(actorId: string, scanId: string): Promise<AutoTriageOutcomeDto> {
    const initial = await this.listQuestionSourcesForScan(scanId);
    const nowIso = this.nowProvider().toISOString();

    const breakdownByStatus: Record<QuestionSourceTriageStatus, number> = {
      pending_triage: 0,
      approved_for_extraction: 0,
      approved_for_qroc: 0,
      excluded_external_paces: 0,
      excluded_lecture_false_positive: 0,
      excluded_no_answer_key: 0,
      needs_ocr: 0,
    };

    let autoCleanedCount = 0;
    let preservedExistingCount = 0;

    await runWriteTransactionOn(this.connection, async (tx) => {
      const existingRows = await tx
        .select()
        .from(questionSourceTriage)
        .where(eq(questionSourceTriage.scanId, scanId))
        .all();
      const existingByFileId = new Map(existingRows.map((r) => [r.driveFileId, r]));

      for (const item of initial.items) {
        const existingRow = existingByFileId.get(item.driveFileId);
        // Strictly preserve any row already triaged to a non-pending decision
        if (existingRow && existingRow.triageStatus !== 'pending_triage') {
          preservedExistingCount += 1;
          continue;
        }
        if (item.triageStatus !== 'pending_triage') {
          preservedExistingCount += 1;
          continue;
        }

        const outcome = decideAutoTriageOutcome({
          name: item.name,
          suspectedExternalPaces: item.suspectedExternalPaces,
          inspectionStatus: item.inspectionStatus,
          extractedQuestionsCount: item.extractedQuestionsCount,
          resourceCategory: item.resourceCategory,
          hasCorrectionCue: item.hasCorrectionCue,
        });

        if (existingRow) {
          await tx
            .update(questionSourceTriage)
            .set({
              triageStatus: outcome.triageStatus,
              targetModuleCode: existingRow.targetModuleCode ?? item.targetModuleCode ?? null,
              notes: existingRow.notes.trim() ? existingRow.notes : outcome.note,
              updatedBy: actorId,
              updatedAt: nowIso,
            })
            .where(eq(questionSourceTriage.id, existingRow.id))
            .run();
        } else {
          await tx
            .insert(questionSourceTriage)
            .values({
              id: `qtriage-${crypto.randomUUID().slice(0, 12)}`,
              scanId,
              driveFileId: item.driveFileId,
              triageStatus: outcome.triageStatus,
              targetModuleCode: item.targetModuleCode ?? null,
              notes: outcome.note,
              updatedBy: actorId,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }

        autoCleanedCount += 1;
        breakdownByStatus[outcome.triageStatus] += 1;
      }

      if (autoCleanedCount > 0) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question_source_triage.auto_cleaned',
            targetType: 'drive_discovery_scan',
            targetId: scanId,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                scanId,
                autoCleanedCount,
                preservedExistingCount,
                breakdownByStatus,
              })
            ),
          })
          .run();
      }
    });

    return {
      autoCleanedCount,
      preservedExistingCount,
      breakdownByStatus,
    };
  }

  /**
   * Phase 9.12: Reclassifies local Algerian course/lecture PDFs accidentally
   * tagged `excluded_external_paces` (e.g., `O.G.M.pdf`, `Pr K.OUNASSIA`,
   * `Botanique / cours`) into `excluded_lecture_false_positive`.
   * Supports `dryRun: true` to preview count & sample filenames before applying.
   * ZERO deletions!
   */
  async reclassifyFalsePacesLocalCourses(
    actorId: string,
    scanId: string,
    options?: { dryRun?: boolean }
  ): Promise<{
    dryRun: boolean;
    candidateCount: number;
    reclassifiedCount: number;
    sampleFiles: Array<{ driveFileId: string; name: string; moduleLabel: string | null; facultyProvenance: string | null }>;
    response?: QuestionSourcesResponseDto;
  }> {
    const dryRun = Boolean(options?.dryRun);
    const current = await this.listQuestionSourcesForScan(scanId);
    const matches = current.items.filter(
      (item) =>
        item.triageStatus === 'excluded_external_paces' &&
        isLikelyLocalCourseFalsePositivePaces({
          name: item.name,
          pathText: item.pathText,
          resourceCategory: item.resourceCategory,
          promoLabel: item.promoLabel,
          extractedSummary: item.extractedSummary,
          triageStatus: item.triageStatus,
          suspectedExternalPaces: item.suspectedExternalPaces,
        })
    );

    const sampleFiles = matches.slice(0, 25).map((item) => ({
      driveFileId: item.driveFileId,
      name: item.name,
      moduleLabel: item.moduleLabel,
      facultyProvenance: item.facultyProvenance,
    }));

    if (dryRun || matches.length === 0) {
      return {
        dryRun,
        candidateCount: matches.length,
        reclassifiedCount: 0,
        sampleFiles,
        ...(dryRun ? {} : { response: current }),
      };
    }

    const nowIso = this.nowProvider().toISOString();
    const targetIds = matches.map((m) => m.driveFileId);

    await runWriteTransactionOn(this.connection, async (tx) => {
      const existingRows = await tx
        .select()
        .from(questionSourceTriage)
        .where(
          and(
            eq(questionSourceTriage.scanId, scanId),
            inArray(questionSourceTriage.driveFileId, targetIds)
          )
        )
        .all();
      const existingByFileId = new Map(existingRows.map((r) => [r.driveFileId, r]));

      for (const item of matches) {
        const existingRow = existingByFileId.get(item.driveFileId);
        const note = existingRow?.notes?.trim()
          ? `${existingRow.notes.trim()} · reclassified_local_course_false_positive_paces`
          : 'reclassified_local_course_false_positive_paces';

        if (existingRow) {
          await tx
            .update(questionSourceTriage)
            .set({
              triageStatus: 'excluded_lecture_false_positive',
              notes: note.slice(0, 950),
              updatedBy: actorId,
              updatedAt: nowIso,
            })
            .where(eq(questionSourceTriage.id, existingRow.id))
            .run();
        } else {
          await tx
            .insert(questionSourceTriage)
            .values({
              id: `qtriage-${crypto.randomUUID().slice(0, 12)}`,
              scanId,
              driveFileId: item.driveFileId,
              triageStatus: 'excluded_lecture_false_positive',
              targetModuleCode: item.targetModuleCode ?? null,
              notes: note.slice(0, 950),
              updatedBy: actorId,
              createdAt: nowIso,
              updatedAt: nowIso,
            })
            .run();
        }
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question_source_triage.reclassify_false_paces_local_courses',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              scanId,
              reclassifiedCount: matches.length,
              sampleDriveFileIds: targetIds.slice(0, 30),
            })
          ),
        })
        .run();
    });

    const refreshed = await this.listQuestionSourcesForScan(scanId);
    return {
      dryRun: false,
      candidateCount: matches.length,
      reclassifiedCount: matches.length,
      sampleFiles,
      response: refreshed,
    };
  }

  private async getScanDocuments(scanId: string): Promise<
    Array<{
      id: string;
      title: string;
      storageKey: string | null;
      sha256Hash: string;
    }>
  > {
    const sourceId = `src-drive-${scanId}`;
    const storagePrefix = `drive://${scanId}/%`;
    return this.db
      .select({
        id: documents.id,
        title: documents.title,
        storageKey: documents.storageKey,
        sha256Hash: documents.sha256Hash,
      })
      .from(documents)
      .where(or(eq(documents.sourceId, sourceId), like(documents.storageKey, storagePrefix)))
      .all();
  }

  private async computeScanInReviewStats(scanId: string): Promise<{
    totalCleanInReviewQuestions: number;
    scanNeedsKeyCount: number;
    matchedAnswerKeyCount: number;
  }> {
    const scanDocs = await this.getScanDocuments(scanId);
    const scanDocIds = scanDocs.map((d) => d.id);
    if (scanDocIds.length === 0) {
      return {
        totalCleanInReviewQuestions: 0,
        scanNeedsKeyCount: 0,
        matchedAnswerKeyCount: 0,
      };
    }

    const inReviewRows: Array<{
      id: string;
      questionType: string;
      explanation: string;
      modelAnswer: string;
    }> = [];
    for (const chunk of chunkArray(scanDocIds)) {
      const rows = await this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          explanation: questions.explanation,
          modelAnswer: questions.modelAnswer,
        })
        .from(questions)
        .where(
          and(
            inArray(questions.sourceDocumentId, chunk),
            eq(questions.status, 'in_review'),
            isNull(questions.verifiedBy)
          )
        )
        .all();
      inReviewRows.push(...rows);
    }

    if (inReviewRows.length === 0) {
      return {
        totalCleanInReviewQuestions: 0,
        scanNeedsKeyCount: 0,
        matchedAnswerKeyCount: 0,
      };
    }

    const qIds = inReviewRows.map((r) => r.id);
    const correctCountByQId = new Map<string, number>();
    for (const chunk of chunkArray(qIds)) {
      const opts = await this.db
        .select({
          questionId: questionOptions.questionId,
          isCorrect: questionOptions.isCorrect,
        })
        .from(questionOptions)
        .where(inArray(questionOptions.questionId, chunk))
        .all();
      for (const opt of opts) {
        if (opt.isCorrect) {
          correctCountByQId.set(opt.questionId, (correctCountByQId.get(opt.questionId) ?? 0) + 1);
        }
      }
    }

    let scanNeedsKeyCount = 0;
    for (const q of inReviewRows) {
      if (q.questionType === 'QROC') {
        if (!q.modelAnswer.trim() || q.explanation.includes('[answer_key_needs_verification]')) {
          scanNeedsKeyCount += 1;
        }
      } else {
        const hasCorrectOption = (correctCountByQId.get(q.id) ?? 0) > 0;
        if (!hasCorrectOption || q.explanation.includes('[answer_key_needs_verification]')) {
          scanNeedsKeyCount += 1;
        }
      }
    }

    const totalCleanInReviewQuestions = inReviewRows.length;
    return {
      totalCleanInReviewQuestions,
      scanNeedsKeyCount,
      matchedAnswerKeyCount: Math.max(0, totalCleanInReviewQuestions - scanNeedsKeyCount),
    };
  }

  async purgeNoisyPhase82Questions(
    actorId: string,
    scanId: string,
    options?: { reclassifyEmptyApprovedNonQcm?: boolean }
  ): Promise<{
    purgedNoisyQuestionsCount: number;
    purgedOrphanedIngestionItemsCount: number;
    reclassifiedNonQcmFilesCount: number;
  }> {
    const scanDocs = await this.getScanDocuments(scanId);
    if (scanDocs.length === 0) {
      return {
        purgedNoisyQuestionsCount: 0,
        purgedOrphanedIngestionItemsCount: 0,
        reclassifiedNonQcmFilesCount: 0,
      };
    }

    const docById = new Map(scanDocs.map((d) => [d.id, d]));
    const scanDocIds = scanDocs.map((d) => d.id);
    const storagePrefix = `drive://${scanId}/`;

    const discoveryItems = await this.db
      .select({
        driveFileId: driveDiscoveryItems.driveFileId,
        name: driveDiscoveryItems.name,
        resourceCategory: driveDiscoveryItems.resourceCategory,
      })
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.scanId, scanId))
      .all();
    const discoveryByFileId = new Map(discoveryItems.map((i) => [i.driveFileId, i]));

    // Strictly target unverified 'in_review' questions scoped to this scan's Drive documents ONLY.
    // Never touch 'published' questions or questions with verifiedBy !== null.
    const candidateQuestions: Array<{
      id: string;
      stem: string;
      explanation: string;
      sourceDocumentId: string | null;
      sourceQuestionRef: string | null;
    }> = [];
    for (const chunk of chunkArray(scanDocIds)) {
      const rows = await this.db
        .select({
          id: questions.id,
          stem: questions.stem,
          explanation: questions.explanation,
          sourceDocumentId: questions.sourceDocumentId,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .where(
          and(
            inArray(questions.sourceDocumentId, chunk),
            eq(questions.status, 'in_review'),
            isNull(questions.verifiedBy)
          )
        )
        .all();
      candidateQuestions.push(...rows);
    }

    const optionsByQuestionId = new Map<
      string,
      Array<{ label: string; optionText: string; isCorrect: boolean }>
    >();
    for (const chunk of chunkArray(candidateQuestions.map((q) => q.id))) {
      const opts = await this.db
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
        const list = optionsByQuestionId.get(opt.questionId) ?? [];
        list.push({
          label: opt.label,
          optionText: opt.optionText,
          isCorrect: Boolean(opt.isCorrect),
        });
        optionsByQuestionId.set(opt.questionId, list);
      }
    }

    const purgedQuestionIdSet = new Set<string>();
    const purgedCountByDocId = new Map<string, number>();
    const survivingCountByDocId = new Map<string, number>();

    for (const q of candidateQuestions) {
      const doc = q.sourceDocumentId ? docById.get(q.sourceDocumentId) : undefined;
      const driveFileId =
        doc?.storageKey && doc.storageKey.startsWith(storagePrefix)
          ? doc.storageKey.slice(storagePrefix.length)
          : null;
      const disc = driveFileId ? discoveryByFileId.get(driveFileId) : undefined;
      const opts = optionsByQuestionId.get(q.id) ?? [];

      const validation = isValidCleanQcmQuestion({
        stem: q.stem,
        options: opts,
        sourceQuestionRef: q.sourceQuestionRef,
        sourceTitle: disc?.name ?? doc?.title ?? null,
        explanation: q.explanation,
      });

      const isNonQcmDoc = doc
        ? isLikelyNonQcmLectureOrOpenTdName(
            disc?.name ?? doc.title,
            disc?.resourceCategory ?? null
          )
        : false;
      const isUnverifiedLectureOrTdItem =
        isNonQcmDoc &&
        (q.explanation.includes('[answer_key_needs_verification]') ||
          opts.every((o) => !o.isCorrect));

      if (!validation.valid || isUnverifiedLectureOrTdItem) {
        purgedQuestionIdSet.add(q.id);
        if (q.sourceDocumentId) {
          purgedCountByDocId.set(
            q.sourceDocumentId,
            (purgedCountByDocId.get(q.sourceDocumentId) ?? 0) + 1
          );
        }
      } else if (q.sourceDocumentId) {
        survivingCountByDocId.set(
          q.sourceDocumentId,
          (survivingCountByDocId.get(q.sourceDocumentId) ?? 0) + 1
        );
      }
    }

    // Also include any published/verified questions when counting whether a document has remaining questions
    for (const chunk of chunkArray(scanDocIds)) {
      const protectedRows = await this.db
        .select({
          id: questions.id,
          sourceDocumentId: questions.sourceDocumentId,
        })
        .from(questions)
        .where(inArray(questions.sourceDocumentId, chunk))
        .all();
      for (const r of protectedRows) {
        if (!purgedQuestionIdSet.has(r.id) && r.sourceDocumentId) {
          survivingCountByDocId.set(
            r.sourceDocumentId,
            (survivingCountByDocId.get(r.sourceDocumentId) ?? 0) + 1
          );
        }
      }
    }

    const ingestionItemRows: Array<{
      id: string;
      documentId: string | null;
      rawPayloadJson: string;
    }> = [];
    for (const chunk of chunkArray(scanDocIds)) {
      const rows = await this.db
        .select({
          id: ingestionItems.id,
          documentId: ingestionItems.documentId,
          rawPayloadJson: ingestionItems.rawPayloadJson,
        })
        .from(ingestionItems)
        .where(inArray(ingestionItems.documentId, chunk))
        .all();
      ingestionItemRows.push(...rows);
    }

    const orphanedIngestionIds: string[] = [];
    for (const ing of ingestionItemRows) {
      let payloadQuestionId: string | null = null;
      try {
        const parsed = JSON.parse(ing.rawPayloadJson) as { questionId?: string };
        payloadQuestionId = parsed.questionId ?? null;
      } catch {
        payloadQuestionId = null;
      }
      if (
        (payloadQuestionId && purgedQuestionIdSet.has(payloadQuestionId)) ||
        (ing.documentId ? (survivingCountByDocId.get(ing.documentId) ?? 0) === 0 : false)
      ) {
        orphanedIngestionIds.push(ing.id);
      }
    }

    const nowIso = this.nowProvider().toISOString();
    const docsWithMojibake = scanDocs.filter((d) => hasUtf8Mojibake(d.title));
    let reclassifiedNonQcmFilesCount = 0;

    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const d of docsWithMojibake) {
        const cleanedTitle = repairUtf8Mojibake(d.title);
        if (cleanedTitle !== d.title) {
          await tx
            .update(documents)
            .set({ title: cleanedTitle })
            .where(eq(documents.id, d.id))
            .run();
        }
      }

      for (const chunk of chunkArray(Array.from(purgedQuestionIdSet))) {
        await tx
          .delete(questions)
          .where(
            and(
              inArray(questions.id, chunk),
              eq(questions.status, 'in_review'),
              isNull(questions.verifiedBy)
            )
          )
          .run();
      }

      for (const chunk of chunkArray(orphanedIngestionIds)) {
        await tx.delete(ingestionItems).where(inArray(ingestionItems.id, chunk)).run();
      }

      if (options?.reclassifyEmptyApprovedNonQcm) {
        const approvedTriageRows = await tx
          .select()
          .from(questionSourceTriage)
          .where(
            and(
              eq(questionSourceTriage.scanId, scanId),
              eq(questionSourceTriage.triageStatus, 'approved_for_extraction')
            )
          )
          .all();

        for (const tr of approvedTriageRows) {
          const matchingDocs = scanDocs.filter(
            (d) => d.storageKey === `${storagePrefix}${tr.driveFileId}`
          );
          if (matchingDocs.length === 0) continue;

          const totalPurgedForFile = matchingDocs.reduce(
            (acc, d) => acc + (purgedCountByDocId.get(d.id) ?? 0),
            0
          );
          const totalSurvivingForFile = matchingDocs.reduce(
            (acc, d) => acc + (survivingCountByDocId.get(d.id) ?? 0),
            0
          );
          const disc = discoveryByFileId.get(tr.driveFileId);
          const isNonQcmDoc = isLikelyNonQcmLectureOrOpenTdName(
            disc?.name ?? matchingDocs[0].title,
            disc?.resourceCategory ?? null
          );

          if (totalPurgedForFile > 0 && totalSurvivingForFile === 0 && isNonQcmDoc) {
            await tx
              .update(questionSourceTriage)
              .set({
                triageStatus: 'excluded_lecture_false_positive',
                notes: 'auto_reclassified_non_qcm_td_or_lecture',
                extractedQuestionsInserted: 0,
                extractedDuplicatesSkipped: 0,
                extractedNeedsKeyCount: 0,
                lastExtractionError: '',
                updatedBy: actorId,
                updatedAt: nowIso,
              })
              .where(eq(questionSourceTriage.id, tr.id))
              .run();
            reclassifiedNonQcmFilesCount += 1;
          }
        }
      }

      if (
        purgedQuestionIdSet.size > 0 ||
        orphanedIngestionIds.length > 0 ||
        reclassifiedNonQcmFilesCount > 0
      ) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question_source_triage.purged_noise',
            targetType: 'drive_discovery_scan',
            targetId: scanId,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                scanId,
                purgedNoisyQuestionsCount: purgedQuestionIdSet.size,
                purgedOrphanedIngestionItemsCount: orphanedIngestionIds.length,
                reclassifiedNonQcmFilesCount,
              })
            ),
          })
          .run();
      }
    });

    return {
      purgedNoisyQuestionsCount: purgedQuestionIdSet.size,
      purgedOrphanedIngestionItemsCount: orphanedIngestionIds.length,
      reclassifiedNonQcmFilesCount,
    };
  }

  async autoTriageAndExtractApproved(
    actorId: string,
    scanId: string,
    rawGoogleToken: string | undefined,
    input?: unknown
  ): Promise<AutoTriageAndExtractResponseDto> {
    const parsed = autoTriageAndExtractSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new QuestionSourceTriageError(
        parsed.error.issues[0]?.message ?? 'Invalid extraction request options',
        400,
        'VALIDATION_ERROR'
      );
    }

    const isPurgeAndReextract = parsed.data.purgeAndReextract;
    const isPurgeOnly = parsed.data.purgeOnly;
    const effectiveForceReextract = parsed.data.forceReextract || isPurgeAndReextract;

    let purgedNoisyQuestionsCount = 0;
    let purgedOrphanedIngestionItemsCount = 0;
    let reclassifiedNonQcmFilesCount = 0;
    let cleanQuestionsUpdatedInPlace = 0;

    if (isPurgeAndReextract || isPurgeOnly) {
      const purgeRes = await this.purgeNoisyPhase82Questions(actorId, scanId, {
        reclassifyEmptyApprovedNonQcm: isPurgeOnly,
      });
      purgedNoisyQuestionsCount += purgeRes.purgedNoisyQuestionsCount;
      purgedOrphanedIngestionItemsCount += purgeRes.purgedOrphanedIngestionItemsCount;
      reclassifiedNonQcmFilesCount += purgeRes.reclassifiedNonQcmFilesCount;
    }

    const autoTriage = await this.autoTriagePendingSources(actorId, scanId);
    let refreshed = await this.listQuestionSourcesForScan(scanId);

    const approvedItems = refreshed.items.filter(
      (i) => i.triageStatus === 'approved_for_extraction'
    );

    if (parsed.data.autoTriageOnly || isPurgeOnly) {
      const scanStats = await this.computeScanInReviewStats(scanId);
      return {
        ...refreshed,
        autoTriage,
        extraction: {
          jobId: null,
          autoTriageOnly: parsed.data.autoTriageOnly,
          purgeAndReextract: isPurgeAndReextract,
          purgeOnly: isPurgeOnly,
          purgedNoisyQuestionsCount,
          purgedOrphanedIngestionItemsCount,
          reclassifiedNonQcmFilesCount,
          cleanQuestionsUpdatedInPlace: 0,
          totalCleanInReviewQuestions: scanStats.totalCleanInReviewQuestions,
          matchedAnswerKeyCount: scanStats.matchedAnswerKeyCount,
          approvedFilesTotal: approvedItems.length,
          approvedFilesProcessed: 0,
          filesSkippedAlreadyExtracted: 0,
          filesFailedOrSkipped: 0,
          newQuestionsInReview: 0,
          duplicatesSkipped: 0,
          needsAnswerKeyCount: scanStats.scanNeedsKeyCount,
          perFileResults: [],
        },
      };
    }

    const toProcess = approvedItems.filter(
      (item) => effectiveForceReextract || !item.lastExtractedAt
    );
    const filesSkippedAlreadyExtracted = approvedItems.length - toProcess.length;

    if (toProcess.length === 0) {
      const scanStats = await this.computeScanInReviewStats(scanId);
      return {
        ...refreshed,
        autoTriage,
        extraction: {
          jobId: null,
          autoTriageOnly: false,
          purgeAndReextract: isPurgeAndReextract,
          purgeOnly: false,
          purgedNoisyQuestionsCount,
          purgedOrphanedIngestionItemsCount,
          reclassifiedNonQcmFilesCount,
          cleanQuestionsUpdatedInPlace: 0,
          totalCleanInReviewQuestions: scanStats.totalCleanInReviewQuestions,
          matchedAnswerKeyCount: scanStats.matchedAnswerKeyCount,
          approvedFilesTotal: approvedItems.length,
          approvedFilesProcessed: 0,
          filesSkippedAlreadyExtracted,
          filesFailedOrSkipped: 0,
          newQuestionsInReview: 0,
          duplicatesSkipped: 0,
          needsAnswerKeyCount: isPurgeAndReextract ? scanStats.scanNeedsKeyCount : 0,
          perFileResults: approvedItems.map((item) => ({
            driveFileId: item.driveFileId,
            filename: item.name,
            moduleCode: item.targetModuleCode,
            status: 'skipped_already_extracted',
            insertedCount: item.extractedQuestionsInserted,
            duplicatesSkippedCount: item.extractedDuplicatesSkipped,
            needsAnswerKeyCount: item.extractedNeedsKeyCount,
          })),
        },
      };
    }

    const googleToken = sanitizeGoogleToken(rawGoogleToken);
    if (!googleToken) {
      throw new QuestionSourceTriageError(
        'Google Drive OAuth token required to download approved exam/TD files for question extraction. Auto-triage cleanup has been saved.',
        401,
        'DRIVE_TOKEN_REQUIRED',
        {
          autoTriage,
          purgedNoisyQuestionsCount,
          purgedOrphanedIngestionItemsCount,
          reclassifiedNonQcmFilesCount,
          summary: refreshed.summary,
          items: refreshed.items,
        }
      );
    }

    // Load active curriculum targets and existing content hashes
    const activeModules = await this.db
      .select({
        id: modules.id,
        code: modules.code,
        officialCode: modules.officialCode,
        titleFr: modules.titleFr,
        titleAr: modules.titleAr,
        studyYear: modules.studyYear,
        isActive: modules.isActive,
        isDemoSeed: modules.isDemoSeed,
      })
      .from(modules)
      .where(eq(modules.isActive, true))
      .all();

    const activeChapters = await this.db
      .select({
        id: chapters.id,
        moduleId: chapters.moduleId,
        slug: chapters.slug,
        titleFr: chapters.titleFr,
        titleAr: chapters.titleAr,
        summaryFr: chapters.summaryFr,
        chapterKind: chapters.chapterKind,
        sortOrder: chapters.sortOrder,
        isActive: chapters.isActive,
      })
      .from(chapters)
      .where(eq(chapters.isActive, true))
      .all();

    const chaptersByModuleId = new Map<string, typeof activeChapters>();
    for (const ch of activeChapters) {
      const bucket = chaptersByModuleId.get(ch.moduleId) ?? [];
      bucket.push(ch);
      chaptersByModuleId.set(ch.moduleId, bucket);
    }

    const existingHashRows = await this.db
      .select({ contentHash: questions.contentHash })
      .from(questions)
      .all();
    const existingHashes = new Set<string>(
      existingHashRows.map((r) => r.contentHash).filter((h): h is string => Boolean(h))
    );

    const sourceId = `src-drive-${scanId}`;
    const jobId = `ing-qsrc-${crypto.randomUUID().slice(0, 12)}`;
    const jobStartedIso = this.nowProvider().toISOString();

    await runWriteTransactionOn(this.connection, async (tx) => {
      const existingSource = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(eq(sources.id, sourceId))
        .get();

      if (!existingSource) {
        await tx
          .insert(sources)
          .values({
            id: sourceId,
            name: `Google Drive Discovery (${scanId})`,
            sourceType: 'approved_web',
            baseUrl: null,
            licenseStatus: 'university_authorized',
            isApproved: true,
          })
          .run();
      }

      await tx
        .insert(ingestionJobs)
        .values({
          id: jobId,
          sourceId,
          workflowJobId: null,
          stage: 'extract',
          status: 'running',
          currentPhase: isPurgeAndReextract
            ? 'purging_noise_and_reextracting'
            : 'extracting_approved_sources',
          processedCount: 0,
          totalCount: toProcess.length,
          cursorIndex: 0,
          lastCheckpointAt: jobStartedIso,
          summaryJson: JSON.stringify({
            scanId,
            approvedToProcess: toProcess.length,
            purgeAndReextract: isPurgeAndReextract,
          }),
          createdBy: actorId,
          createdAt: jobStartedIso,
          updatedAt: jobStartedIso,
        })
        .run();
    });

    const perFileResults: ExtractedSourceFileResultDto[] = approvedItems
      .filter((item) => !effectiveForceReextract && Boolean(item.lastExtractedAt))
      .map((item) => ({
        driveFileId: item.driveFileId,
        filename: item.name,
        moduleCode: item.targetModuleCode,
        status: 'skipped_already_extracted',
        insertedCount: item.extractedQuestionsInserted,
        duplicatesSkippedCount: item.extractedDuplicatesSkipped,
        needsAnswerKeyCount: item.extractedNeedsKeyCount,
      }));

    let approvedFilesProcessed = 0;
    let filesFailedOrSkipped = 0;
    let newQuestionsInReview = 0;
    let duplicatesSkipped = 0;
    let needsAnswerKeyCount = 0;

    for (let idx = 0; idx < toProcess.length; idx += 1) {
      const item = toProcess[idx];
      const cleanFilename = repairUtf8Mojibake(item.name);
      const targetModule = resolveTargetY2Module({
        targetModuleCode: item.targetModuleCode,
        stagingModuleCode: item.stagingModuleCode,
        moduleLabel: item.moduleLabel,
        filename: cleanFilename,
        availableModules: activeModules,
      });

      if (!targetModule) {
        filesFailedOrSkipped += 1;
        const msg = `No active target module found for "${item.moduleLabel ?? cleanFilename}". Set Target Module before extracting.`;
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractionError: msg,
              updatedBy: actorId,
              updatedAt: this.nowProvider().toISOString(),
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: null,
          status: 'skipped_unmapped_module',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: msg,
        });
        continue;
      }

      const downloaded = await this.downloadDriveFileBytes(
        item.driveFileId,
        item.mimeType,
        googleToken
      );

      if ('error' in downloaded) {
        if (downloaded.authExpired) {
          await runWriteTransactionOn(this.connection, async (tx) => {
            await tx
              .update(ingestionJobs)
              .set({
                status: 'failed',
                currentPhase: 'paused_oauth',
                processedCount: approvedFilesProcessed,
                summaryJson: JSON.stringify({
                  scanId,
                  error: 'DRIVE_TOKEN_EXPIRED',
                  purgedNoisyQuestionsCount,
                  reclassifiedNonQcmFilesCount,
                  newQuestionsInReview,
                  cleanQuestionsUpdatedInPlace,
                  duplicatesSkipped,
                  needsAnswerKeyCount,
                }),
                updatedAt: this.nowProvider().toISOString(),
              })
              .where(eq(ingestionJobs.id, jobId))
              .run();
          });
          refreshed = await this.listQuestionSourcesForScan(scanId);
          throw new QuestionSourceTriageError(
            'Google Drive access token expired mid-extraction. Reconnect Google Drive and re-run to finish remaining approved files.',
            401,
            'DRIVE_TOKEN_EXPIRED',
            {
              autoTriage,
              purgedNoisyQuestionsCount,
              purgedOrphanedIngestionItemsCount,
              reclassifiedNonQcmFilesCount,
              summary: refreshed.summary,
              items: refreshed.items,
            }
          );
        }

        filesFailedOrSkipped += 1;
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractionError: downloaded.error.slice(0, 500),
              updatedBy: actorId,
              updatedAt: this.nowProvider().toISOString(),
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'failed',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: downloaded.error,
        });
        continue;
      }

      const parsedDoc = await parseDriveDocumentBuffer({
        buffer: downloaded.buffer,
        mimeType: item.mimeType,
        fileName: cleanFilename,
      });

      if (parsedDoc.inspectionStatus !== 'inspected' || !parsedDoc.text.trim()) {
        filesFailedOrSkipped += 1;
        const errText =
          parsedDoc.inspectionNote || 'Document text could not be extracted (OCR may be required).';
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractionError: errText.slice(0, 500),
              updatedBy: actorId,
              updatedAt: this.nowProvider().toISOString(),
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'failed',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: errText,
        });
        continue;
      }

      const extracted = extractQuestionsFromDocumentText({
        text: parsedDoc.text,
        filename: cleanFilename,
      });

      const docSha256 = crypto.createHash('sha256').update(downloaded.buffer).digest('hex');
      const moduleChapters = chaptersByModuleId.get(targetModule.id) ?? [];
      const fileNowIso = this.nowProvider().toISOString();
      const fileStorageKey = `drive://${scanId}/${item.driveFileId}`;

      let fileInserted = 0;
      let fileUpdatedInPlace = 0;
      let fileDuplicates = 0;
      let fileNeedsKey = 0;
      let filePurgedStale = 0;
      let filePurgedIngestion = 0;
      let reclassifiedAsNonQcm = false;

      await runWriteTransactionOn(this.connection, async (tx) => {
        const matchingDocs = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(or(eq(documents.sha256Hash, docSha256), eq(documents.storageKey, fileStorageKey)))
          .all();
        const fileDocIds = matchingDocs.map((d) => d.id);

        if (isPurgeAndReextract && extracted.questions.length === 0) {
          if (fileDocIds.length > 0) {
            const existingFileInReview = await tx
              .select({
                id: questions.id,
                contentHash: questions.contentHash,
              })
              .from(questions)
              .where(
                and(
                  inArray(questions.sourceDocumentId, fileDocIds),
                  eq(questions.status, 'in_review'),
                  isNull(questions.verifiedBy)
                )
              )
              .all();

            if (existingFileInReview.length > 0) {
              const idsToDelete = existingFileInReview.map((q) => q.id);
              for (const q of existingFileInReview) {
                if (q.contentHash) existingHashes.delete(q.contentHash);
              }
              for (const chunk of chunkArray(idsToDelete)) {
                await tx
                  .delete(questions)
                  .where(
                    and(
                      inArray(questions.id, chunk),
                      eq(questions.status, 'in_review'),
                      isNull(questions.verifiedBy)
                    )
                  )
                  .run();
              }
              filePurgedStale = existingFileInReview.length;
            }

            const existingIngRows = await tx
              .select({ id: ingestionItems.id })
              .from(ingestionItems)
              .where(inArray(ingestionItems.documentId, fileDocIds))
              .all();
            if (existingIngRows.length > 0) {
              for (const chunk of chunkArray(existingIngRows.map((r) => r.id))) {
                await tx.delete(ingestionItems).where(inArray(ingestionItems.id, chunk)).run();
              }
              filePurgedIngestion = existingIngRows.length;
            }
          }

          await tx
            .update(questionSourceTriage)
            .set({
              triageStatus: 'excluded_lecture_false_positive',
              notes: 'auto_reclassified_non_qcm_td_or_lecture',
              targetModuleCode: targetModule.code,
              lastExtractedAt: fileNowIso,
              lastExtractionJobId: jobId,
              extractedQuestionsInserted: 0,
              extractedDuplicatesSkipped: 0,
              extractedNeedsKeyCount: 0,
              lastExtractionError: '',
              updatedBy: actorId,
              updatedAt: fileNowIso,
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();

          await tx
            .update(ingestionJobs)
            .set({
              processedCount: approvedFilesProcessed + 1,
              cursorIndex: idx + 1,
              lastCheckpointAt: fileNowIso,
              updatedAt: fileNowIso,
            })
            .where(eq(ingestionJobs.id, jobId))
            .run();

          reclassifiedAsNonQcm = true;
          return;
        }

        let docRow = matchingDocs[0] ? { id: matchingDocs[0].id } : undefined;
        if (!docRow) {
          const newDocId = `doc-${crypto.randomUUID().slice(0, 12)}`;
          await tx
            .insert(documents)
            .values({
              id: newDocId,
              sourceId,
              moduleId: targetModule.id,
              chapterId: moduleChapters[0]?.id ?? null,
              title: cleanFilename,
              language: extracted.questions[0]?.language ?? 'fr',
              sha256Hash: docSha256,
              storageKey: fileStorageKey,
              sourceUrl: item.webViewLink ?? null,
              pageCount: parsedDoc.pageCount ?? 0,
              licenseStatus: 'university_authorized',
              status: 'reviewed',
              uploadedBy: actorId,
            })
            .run();
          docRow = { id: newDocId };
          fileDocIds.push(newDocId);
        } else if (matchingDocs[0] && matchingDocs[0].title !== cleanFilename) {
          await tx
            .update(documents)
            .set({ title: cleanFilename })
            .where(eq(documents.id, docRow.id))
            .run();
        }

        const existingFileInReviewByHash = new Map<
          string,
          { id: string; contentHash: string | null }
        >();
        const existingFileInReviewIds: string[] = [];
        if (isPurgeAndReextract && fileDocIds.length > 0) {
          const existingRows = await tx
            .select({
              id: questions.id,
              contentHash: questions.contentHash,
            })
            .from(questions)
            .where(
              and(
                inArray(questions.sourceDocumentId, fileDocIds),
                eq(questions.status, 'in_review'),
                isNull(questions.verifiedBy)
              )
            )
            .all();
          for (const row of existingRows) {
            existingFileInReviewIds.push(row.id);
            if (row.contentHash && !existingFileInReviewByHash.has(row.contentHash)) {
              existingFileInReviewByHash.set(row.contentHash, row);
            }
          }
        }

        const retainedQuestionIds = new Set<string>();

        for (const q of extracted.questions) {
          const cleanedQOptions = q.options.map((opt) => ({
            ...opt,
            optionText: stripTrailingOptionAnswerCue(opt.optionText) || opt.optionText.trim(),
          }));
          const qExplanation = questionRequiresDiagram(q.stem, cleanedQOptions)
            ? prependMissingDiagramMarker(q.explanation)
            : q.explanation;

          const matchedChapter = matchChapterForTopic({
            sectionHeading: q.sectionHeading,
            stemText: q.stem,
            filename: cleanFilename,
            moduleChapters,
          });

          const contentHash = computeQuestionContentHash({
            moduleId: targetModule.id,
            questionType: q.questionType,
            language: q.language,
            stem: q.stem,
            options: cleanedQOptions,
          });

          if (isPurgeAndReextract && existingFileInReviewByHash.has(contentHash)) {
            const existingQ = existingFileInReviewByHash.get(contentHash)!;
            retainedQuestionIds.add(existingQ.id);

            await tx
              .update(questions)
              .set({
                chapterId: matchedChapter?.id ?? null,
                questionType: q.questionType,
                scoringMode: q.scoringMode,
                stem: q.stem,
                explanation: qExplanation,
                sourceQuestionRef: q.sourceQuestionRef,
                updatedAt: fileNowIso,
              })
              .where(
                and(
                  eq(questions.id, existingQ.id),
                  eq(questions.status, 'in_review'),
                  isNull(questions.verifiedBy)
                )
              )
              .run();

            await tx.delete(questionOptions).where(eq(questionOptions.questionId, existingQ.id)).run();
            for (const [optIdx, opt] of cleanedQOptions.entries()) {
              await tx
                .insert(questionOptions)
                .values({
                  id: `qopt-${crypto.randomUUID()}`,
                  questionId: existingQ.id,
                  label: opt.label,
                  optionText: opt.optionText,
                  isCorrect: opt.isCorrect,
                  sortOrder: optIdx,
                })
                .run();
            }

            const existingIngRows = await tx
              .select({ id: ingestionItems.id, rawPayloadJson: ingestionItems.rawPayloadJson })
              .from(ingestionItems)
              .where(inArray(ingestionItems.documentId, fileDocIds))
              .all();
            for (const ing of existingIngRows) {
              try {
                const payload = JSON.parse(ing.rawPayloadJson) as {
                  questionId?: string;
                };
                if (payload.questionId === existingQ.id) {
                  await tx
                    .update(ingestionItems)
                    .set({
                      rawPayloadJson: JSON.stringify({
                        ...payload,
                        filename: cleanFilename,
                        sectionHeading: q.sectionHeading,
                        chapterId: matchedChapter?.id ?? null,
                        chapterSlug: matchedChapter?.slug ?? null,
                        questionType: q.questionType,
                        answerKeyNeedsVerification: q.answerKeyNeedsVerification,
                        sourceQuestionRef: q.sourceQuestionRef,
                      }),
                    })
                    .where(eq(ingestionItems.id, ing.id))
                    .run();
                }
              } catch {
                // Ignore malformed payload JSON
              }
            }

            fileUpdatedInPlace += 1;
            if (q.answerKeyNeedsVerification) {
              fileNeedsKey += 1;
            }
            continue;
          }

          if (existingHashes.has(contentHash)) {
            fileDuplicates += 1;
            await tx
              .insert(ingestionItems)
              .values({
                id: `ingi-${crypto.randomUUID().slice(0, 12)}`,
                jobId,
                documentId: docRow.id,
                rawPayloadJson: JSON.stringify({
                  duplicate: true,
                  contentHash,
                  driveFileId: item.driveFileId,
                  filename: cleanFilename,
                  promoLabel: item.promoLabel,
                  sectionHeading: q.sectionHeading,
                  moduleCode: targetModule.code,
                  stem: q.stem,
                }),
                reviewStatus: 'rejected',
              })
              .run();
            continue;
          }

          const dupInTx = await tx
            .select({ id: questions.id })
            .from(questions)
            .where(eq(questions.contentHash, contentHash))
            .get();
          if (dupInTx) {
            existingHashes.add(contentHash);
            fileDuplicates += 1;
            continue;
          }

          const questionId = `q-${crypto.randomUUID()}`;
          retainedQuestionIds.add(questionId);
          // Strictly insert into 'in_review' with verifiedBy: null (NEVER auto-publish)
          await tx
            .insert(questions)
            .values({
              id: questionId,
              moduleId: targetModule.id,
              chapterId: matchedChapter?.id ?? null,
              questionType: q.questionType,
              scoringMode: q.scoringMode,
              language: q.language,
              stem: q.stem,
              explanation: qExplanation,
              difficulty: 3,
              sourceDocumentId: docRow.id,
              sourcePage: null,
              sourceQuestionRef: q.sourceQuestionRef,
              contentHash,
              status: 'in_review',
              version: 1,
              verifiedBy: null,
              verifiedAt: null,
              createdBy: actorId,
            })
            .run();

          for (const [optIdx, opt] of cleanedQOptions.entries()) {
            await tx
              .insert(questionOptions)
              .values({
                id: `qopt-${crypto.randomUUID()}`,
                questionId,
                label: opt.label,
                optionText: opt.optionText,
                isCorrect: opt.isCorrect,
                sortOrder: optIdx,
              })
              .run();
          }

          await tx
            .insert(ingestionItems)
            .values({
              id: `ingi-${crypto.randomUUID().slice(0, 12)}`,
              jobId,
              documentId: docRow.id,
              rawPayloadJson: JSON.stringify({
                questionId,
                contentHash,
                driveFileId: item.driveFileId,
                filename: cleanFilename,
                promoLabel: item.promoLabel,
                sectionHeading: q.sectionHeading,
                moduleCode: targetModule.code,
                chapterId: matchedChapter?.id ?? null,
                chapterSlug: matchedChapter?.slug ?? null,
                questionType: q.questionType,
                answerKeyNeedsVerification: q.answerKeyNeedsVerification,
                sourceQuestionRef: q.sourceQuestionRef,
              }),
              reviewStatus: 'pending',
            })
            .run();

          existingHashes.add(contentHash);
          fileInserted += 1;
          if (q.answerKeyNeedsVerification) {
            fileNeedsKey += 1;
          }
        }

        // Purge stale unverified 'in_review' questions from this file that are no longer produced by strict parser
        if (isPurgeAndReextract && existingFileInReviewIds.length > 0) {
          const staleIds = existingFileInReviewIds.filter((id) => !retainedQuestionIds.has(id));
          if (staleIds.length > 0) {
            const staleSet = new Set(staleIds);
            for (const chunk of chunkArray(staleIds)) {
              await tx
                .delete(questions)
                .where(
                  and(
                    inArray(questions.id, chunk),
                    eq(questions.status, 'in_review'),
                    isNull(questions.verifiedBy)
                  )
                )
                .run();
            }
            filePurgedStale += staleIds.length;

            const fileIngRows = await tx
              .select({ id: ingestionItems.id, rawPayloadJson: ingestionItems.rawPayloadJson })
              .from(ingestionItems)
              .where(inArray(ingestionItems.documentId, fileDocIds))
              .all();
            const ingToDelete: string[] = [];
            for (const ing of fileIngRows) {
              try {
                const payload = JSON.parse(ing.rawPayloadJson) as { questionId?: string };
                if (payload.questionId && staleSet.has(payload.questionId)) {
                  ingToDelete.push(ing.id);
                }
              } catch {
                // Ignore malformed JSON
              }
            }
            for (const chunk of chunkArray(ingToDelete)) {
              await tx.delete(ingestionItems).where(inArray(ingestionItems.id, chunk)).run();
            }
            filePurgedIngestion += ingToDelete.length;
          }
        }

        await tx
          .update(questionSourceTriage)
          .set({
            targetModuleCode: targetModule.code,
            lastExtractedAt: fileNowIso,
            lastExtractionJobId: jobId,
            extractedQuestionsInserted: isPurgeAndReextract
              ? fileInserted + fileUpdatedInPlace
              : fileInserted,
            extractedDuplicatesSkipped: fileDuplicates,
            extractedNeedsKeyCount: fileNeedsKey,
            lastExtractionError: '',
            updatedBy: actorId,
            updatedAt: fileNowIso,
          })
          .where(
            and(
              eq(questionSourceTriage.scanId, scanId),
              eq(questionSourceTriage.driveFileId, item.driveFileId)
            )
          )
          .run();

        await tx
          .update(ingestionJobs)
          .set({
            processedCount: approvedFilesProcessed + 1,
            cursorIndex: idx + 1,
            lastCheckpointAt: fileNowIso,
            updatedAt: fileNowIso,
          })
          .where(eq(ingestionJobs.id, jobId))
          .run();
      });

      purgedNoisyQuestionsCount += filePurgedStale;
      purgedOrphanedIngestionItemsCount += filePurgedIngestion;
      approvedFilesProcessed += 1;

      if (reclassifiedAsNonQcm) {
        reclassifiedNonQcmFilesCount += 1;
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'skipped_reclassified_non_qcm',
          insertedCount: 0,
          updatedInPlaceCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          reclassifiedAsNonQcm: true,
        });
      } else {
        newQuestionsInReview += fileInserted;
        cleanQuestionsUpdatedInPlace += fileUpdatedInPlace;
        duplicatesSkipped += fileDuplicates;
        needsAnswerKeyCount += fileNeedsKey;

        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'extracted',
          insertedCount: fileInserted,
          updatedInPlaceCount: fileUpdatedInPlace,
          duplicatesSkippedCount: fileDuplicates,
          needsAnswerKeyCount: fileNeedsKey,
        });
      }
    }

    const scanStats = await this.computeScanInReviewStats(scanId);
    const effectiveNeedsKey = isPurgeAndReextract
      ? scanStats.scanNeedsKeyCount
      : needsAnswerKeyCount;
    const completedIso = this.nowProvider().toISOString();

    await runWriteTransactionOn(this.connection, async (tx) => {
      await tx
        .update(ingestionJobs)
        .set({
          status: 'completed',
          currentPhase: 'completed',
          processedCount: approvedFilesProcessed,
          cursorIndex: toProcess.length,
          lastCheckpointAt: completedIso,
          updatedAt: completedIso,
          completedAt: completedIso,
          summaryJson: JSON.stringify({
            scanId,
            purgeAndReextract: isPurgeAndReextract,
            purgedNoisyQuestionsCount,
            purgedOrphanedIngestionItemsCount,
            reclassifiedNonQcmFilesCount,
            cleanQuestionsUpdatedInPlace,
            totalCleanInReviewQuestions: scanStats.totalCleanInReviewQuestions,
            matchedAnswerKeyCount: scanStats.matchedAnswerKeyCount,
            approvedFilesTotal: approvedItems.length,
            approvedFilesProcessed,
            filesSkippedAlreadyExtracted,
            filesFailedOrSkipped,
            newQuestionsInReview,
            duplicatesSkipped,
            needsAnswerKeyCount: effectiveNeedsKey,
          }),
        })
        .where(eq(ingestionJobs.id, jobId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: isPurgeAndReextract
            ? 'question_source_triage.purged_and_reextracted'
            : 'question_source_triage.batch_extracted',
          targetType: 'ingestion_job',
          targetId: jobId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              scanId,
              jobId,
              autoCleanedCount: autoTriage.autoCleanedCount,
              purgedNoisyQuestionsCount,
              purgedOrphanedIngestionItemsCount,
              reclassifiedNonQcmFilesCount,
              cleanQuestionsUpdatedInPlace,
              totalCleanInReviewQuestions: scanStats.totalCleanInReviewQuestions,
              matchedAnswerKeyCount: scanStats.matchedAnswerKeyCount,
              approvedFilesProcessed,
              filesSkippedAlreadyExtracted,
              filesFailedOrSkipped,
              newQuestionsInReview,
              duplicatesSkipped,
              needsAnswerKeyCount: effectiveNeedsKey,
              statusInserted: 'in_review',
            })
          ),
        })
        .run();
    });

    refreshed = await this.listQuestionSourcesForScan(scanId);

    return {
      ...refreshed,
      autoTriage,
      extraction: {
        jobId,
        autoTriageOnly: false,
        purgeAndReextract: isPurgeAndReextract,
        purgeOnly: false,
        purgedNoisyQuestionsCount,
        purgedOrphanedIngestionItemsCount,
        reclassifiedNonQcmFilesCount,
        cleanQuestionsUpdatedInPlace,
        totalCleanInReviewQuestions: scanStats.totalCleanInReviewQuestions,
        matchedAnswerKeyCount: scanStats.matchedAnswerKeyCount,
        approvedFilesTotal: approvedItems.length,
        approvedFilesProcessed,
        filesSkippedAlreadyExtracted,
        filesFailedOrSkipped,
        newQuestionsInReview,
        duplicatesSkipped,
        needsAnswerKeyCount: effectiveNeedsKey,
        perFileResults,
      },
    };
  }

  /**
   * Idempotent Phase 8.5 cleanup of open-ended Genetic TD false positives (`Solution td génétique moléculaire`,
   * and any unverified `status = 'in_review'`, `verifiedBy = null` questions whose source title starts with
   * `Solution td` or whose options/stem contain `Question n°` / `À l'aide du code génétique` /
   * `Justifier cette affirmation` without verified answer keys).
   *
   * Strictly NEVER touches `status = 'published'` questions or any verified-key `in_review` questions.
   */
  async reconcileGeneticTdFalsePositivesOnStartup(
    scanId = 'dscan-80f2cb58-827',
    actorId: string | null = null
  ): Promise<{
    executed: boolean;
    reason: string;
    deletedQuestionsCount: number;
    deletedIngestionItemsCount: number;
    reclassifiedFilesCount: number;
  }> {
    const inReviewUnverified = await this.db
      .select({
        id: questions.id,
        questionType: questions.questionType,
        stem: questions.stem,
        explanation: questions.explanation,
        sourceDocumentId: questions.sourceDocumentId,
        sourceQuestionRef: questions.sourceQuestionRef,
      })
      .from(questions)
      .where(
        and(
          eq(questions.status, 'in_review'),
          isNull(questions.verifiedBy),
          ne(questions.questionType, 'QROC')
        )
      )
      .all();

    const docIds = Array.from(
      new Set(
        inReviewUnverified
          .map((q) => q.sourceDocumentId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const docById = new Map<string, { id: string; title: string; storageKey: string }>();
    for (const chunk of chunkArray(docIds)) {
      const docsRows = await this.db
        .select({
          id: documents.id,
          title: documents.title,
          storageKey: documents.storageKey,
        })
        .from(documents)
        .where(inArray(documents.id, chunk))
        .all();
      for (const d of docsRows) docById.set(d.id, d);
    }

    const optsByQuestionId = new Map<
      string,
      Array<{ label: string; optionText: string; isCorrect: boolean }>
    >();
    for (const chunk of chunkArray(inReviewUnverified.map((q) => q.id))) {
      const opts = await this.db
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
        const arr = optsByQuestionId.get(opt.questionId) ?? [];
        arr.push({
          label: opt.label,
          optionText: opt.optionText,
          isCorrect: Boolean(opt.isCorrect),
        });
        optsByQuestionId.set(opt.questionId, arr);
      }
    }

    const purgedQuestionIds: string[] = [];
    const purgedQuestionIdSet = new Set<string>();
    const touchedDocIds = new Set<string>();

    for (const q of inReviewUnverified) {
      if (q.questionType === 'QROC') continue;
      const opts = optsByQuestionId.get(q.id) ?? [];
      const doc = q.sourceDocumentId ? docById.get(q.sourceDocumentId) : undefined;
      if (
        hasOpenEndedGeneticTdCue({
          stem: q.stem,
          options: opts,
          sourceQuestionRef: q.sourceQuestionRef,
          sourceTitle: doc?.title ?? null,
          explanation: q.explanation,
        })
      ) {
        purgedQuestionIds.push(q.id);
        purgedQuestionIdSet.add(q.id);
        if (q.sourceDocumentId) touchedDocIds.add(q.sourceDocumentId);
      }
    }

    // Determine remaining questions on touched documents (including published or verified questions)
    const survivingCountByDocId = new Map<string, number>();
    for (const chunk of chunkArray(Array.from(touchedDocIds))) {
      const rows = await this.db
        .select({ id: questions.id, sourceDocumentId: questions.sourceDocumentId })
        .from(questions)
        .where(inArray(questions.sourceDocumentId, chunk))
        .all();
      for (const r of rows) {
        if (!purgedQuestionIdSet.has(r.id) && r.sourceDocumentId) {
          survivingCountByDocId.set(
            r.sourceDocumentId,
            (survivingCountByDocId.get(r.sourceDocumentId) ?? 0) + 1
          );
        }
      }
    }

    // Collect matching orphaned ingestion items
    const orphanedIngestionIds: string[] = [];
    if (touchedDocIds.size > 0 || purgedQuestionIds.length > 0) {
      const candidateIngRows: Array<{
        id: string;
        documentId: string | null;
        rawPayloadJson: string;
      }> = [];
      if (touchedDocIds.size > 0) {
        for (const chunk of chunkArray(Array.from(touchedDocIds))) {
          const rows = await this.db
            .select({
              id: ingestionItems.id,
              documentId: ingestionItems.documentId,
              rawPayloadJson: ingestionItems.rawPayloadJson,
            })
            .from(ingestionItems)
            .where(inArray(ingestionItems.documentId, chunk))
            .all();
          candidateIngRows.push(...rows);
        }
      } else {
        const rows = await this.db
          .select({
            id: ingestionItems.id,
            documentId: ingestionItems.documentId,
            rawPayloadJson: ingestionItems.rawPayloadJson,
          })
          .from(ingestionItems)
          .all();
        candidateIngRows.push(...rows);
      }

      for (const ing of candidateIngRows) {
        let payloadQuestionId: string | null = null;
        try {
          const parsed = JSON.parse(ing.rawPayloadJson) as { questionId?: string };
          payloadQuestionId = parsed.questionId ?? null;
        } catch {
          payloadQuestionId = null;
        }
        if (
          (payloadQuestionId && purgedQuestionIdSet.has(payloadQuestionId)) ||
          (ing.documentId &&
            touchedDocIds.has(ing.documentId) &&
            (survivingCountByDocId.get(ing.documentId) ?? 0) === 0)
        ) {
          orphanedIngestionIds.push(ing.id);
        }
      }
    }

    // Check question_source_triage / drive_discovery_items for `Solution td*` or touched empty files
    const scanRow = await this.db
      .select({ id: driveDiscoveryScans.id })
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();

    const triageUpdates: Array<{ id: string; driveFileId: string }> = [];
    const triageInserts: Array<{ driveFileId: string }> = [];

    if (scanRow) {
      const storagePrefix = `drive://${scanId}/`;
      const touchedEmptyDriveFileIds = new Set<string>();
      for (const docId of touchedDocIds) {
        if ((survivingCountByDocId.get(docId) ?? 0) === 0) {
          const doc = docById.get(docId);
          if (doc?.storageKey?.startsWith(storagePrefix)) {
            touchedEmptyDriveFileIds.add(doc.storageKey.slice(storagePrefix.length));
          }
        }
      }

      const discItems = await this.db
        .select({
          driveFileId: driveDiscoveryItems.driveFileId,
          name: driveDiscoveryItems.name,
          extractedQuestionsCount: driveDiscoveryItems.extractedQuestionsCount,
        })
        .from(driveDiscoveryItems)
        .where(eq(driveDiscoveryItems.scanId, scanId))
        .all();

      const triageRows = await this.db
        .select()
        .from(questionSourceTriage)
        .where(eq(questionSourceTriage.scanId, scanId))
        .all();
      const triageByFileId = new Map(triageRows.map((r) => [r.driveFileId, r]));

      for (const disc of discItems) {
        const isSolutionTd = isSolutionTdSourceTitle(disc.name);
        const wasPurgedToZero = touchedEmptyDriveFileIds.has(disc.driveFileId);
        if (!isSolutionTd && !wasPurgedToZero) continue;

        const existingTriage = triageByFileId.get(disc.driveFileId);
        if (existingTriage) {
          // Protect files already rescued into QROC pipeline!
          if (existingTriage.triageStatus === 'approved_for_qroc') {
            continue;
          }
          if (
            existingTriage.triageStatus === 'approved_for_extraction' ||
            existingTriage.triageStatus === 'pending_triage' ||
            (wasPurgedToZero && existingTriage.triageStatus !== 'excluded_lecture_false_positive')
          ) {
            triageUpdates.push({ id: existingTriage.id, driveFileId: disc.driveFileId });
          }
        } else if (isSolutionTd && (disc.extractedQuestionsCount > 0 || wasPurgedToZero)) {
          triageInserts.push({ driveFileId: disc.driveFileId });
        }
      }
    }

    if (
      purgedQuestionIds.length === 0 &&
      orphanedIngestionIds.length === 0 &&
      triageUpdates.length === 0 &&
      triageInserts.length === 0
    ) {
      return {
        executed: false,
        reason: scanRow ? 'already_clean' : 'scan_not_present',
        deletedQuestionsCount: 0,
        deletedIngestionItemsCount: 0,
        reclassifiedFilesCount: 0,
      };
    }

    const nowIso = this.nowProvider().toISOString();
    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const chunk of chunkArray(purgedQuestionIds)) {
        await tx
          .delete(questions)
          .where(
            and(
              inArray(questions.id, chunk),
              eq(questions.status, 'in_review'),
              isNull(questions.verifiedBy)
            )
          )
          .run();
      }

      for (const chunk of chunkArray(orphanedIngestionIds)) {
        await tx.delete(ingestionItems).where(inArray(ingestionItems.id, chunk)).run();
      }

      for (const upd of triageUpdates) {
        await tx
          .update(questionSourceTriage)
          .set({
            triageStatus: 'excluded_lecture_false_positive',
            notes: 'auto_reclassified_open_td_solution',
            extractedQuestionsInserted: 0,
            extractedDuplicatesSkipped: 0,
            extractedNeedsKeyCount: 0,
            lastExtractionError: '',
            updatedBy: actorId,
            updatedAt: nowIso,
          })
          .where(eq(questionSourceTriage.id, upd.id))
          .run();
      }

      for (const ins of triageInserts) {
        await tx
          .insert(questionSourceTriage)
          .values({
            id: `qtriage-${crypto.randomUUID().slice(0, 12)}`,
            scanId,
            driveFileId: ins.driveFileId,
            triageStatus: 'excluded_lecture_false_positive',
            notes: 'auto_reclassified_open_td_solution',
            extractedQuestionsInserted: 0,
            extractedDuplicatesSkipped: 0,
            extractedNeedsKeyCount: 0,
            lastExtractionError: '',
            updatedBy: actorId,
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question_source_triage.purged_open_td_false_positives',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              scanId,
              deletedQuestionsCount: purgedQuestionIds.length,
              deletedIngestionItemsCount: orphanedIngestionIds.length,
              reclassifiedFilesCount: triageUpdates.length + triageInserts.length,
            })
          ),
        })
        .run();
    });

    return {
      executed: true,
      reason: 'purged',
      deletedQuestionsCount: purgedQuestionIds.length,
      deletedIngestionItemsCount: orphanedIngestionIds.length,
      reclassifiedFilesCount: triageUpdates.length + triageInserts.length,
    };
  }

  /**
   * Idempotent Phase 9.5 / 9.6 cleanup of legacy lecture paragraphs & non-question declarative
   * slides stored in `question_type = 'QROC'` (`status = 'in_review'`, `verifiedBy = null`)
   * without a verified model answer or TD/EMD/Examen/Rattrapage/Série/Exercice source cue,
   * plus legacy quarantined `draft` (`Brouillon`) QROC rows and orphaned `ingestion_items`.
   *
   * Strictly NEVER touches `status = 'published'` questions, any `verifiedBy != null` `in_review`
   * rows, or items extracted from `TD`, `EMD`, `Examen`, `Rattrapage`, `Série`, or `Exercice` files.
   */
  async reconcileLegacyQrocFalsePositivesOnStartup(
    actorId: string | null = null
  ): Promise<{
    executed: boolean;
    reason: string;
    purgedLegacyInReviewCount: number;
    purgedQuarantinedDraftCount: number;
    deletedQuestionsCount: number;
    deletedIngestionItemsCount: number;
  }> {
    const PHASE9_6_DRAFT_CLEANUP_KEY = 'phase9_6_legacy_qroc_draft_cleanup_done';

    const [inReviewCandidates, draftCandidates, draftCleanupSetting] = await Promise.all([
      this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          verifiedBy: questions.verifiedBy,
          stem: questions.stem,
          modelAnswer: questions.modelAnswer,
          explanation: questions.explanation,
          sourceDocumentId: questions.sourceDocumentId,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .where(
          and(
            eq(questions.questionType, 'QROC'),
            eq(questions.status, 'in_review'),
            isNull(questions.verifiedBy)
          )
        )
        .all(),
      this.db
        .select({
          id: questions.id,
          questionType: questions.questionType,
          status: questions.status,
          verifiedBy: questions.verifiedBy,
          stem: questions.stem,
          modelAnswer: questions.modelAnswer,
          explanation: questions.explanation,
          sourceDocumentId: questions.sourceDocumentId,
          sourceQuestionRef: questions.sourceQuestionRef,
        })
        .from(questions)
        .where(and(eq(questions.questionType, 'QROC'), eq(questions.status, 'draft')))
        .all(),
      this.db
        .select({ valueJson: settings.valueJson })
        .from(settings)
        .where(eq(settings.key, PHASE9_6_DRAFT_CLEANUP_KEY))
        .get(),
    ]);

    const draftCleanupAlreadyDone = draftCleanupSetting?.valueJson === JSON.stringify('true');
    const candidateQrocs = [...inReviewCandidates, ...draftCandidates];

    if (candidateQrocs.length === 0) {
      return {
        executed: false,
        reason: 'already_clean',
        purgedLegacyInReviewCount: 0,
        purgedQuarantinedDraftCount: 0,
        deletedQuestionsCount: 0,
        deletedIngestionItemsCount: 0,
      };
    }

    const docIds = Array.from(
      new Set(
        candidateQrocs
          .map((q) => q.sourceDocumentId)
          .filter((id): id is string => Boolean(id))
      )
    );
    const docById = new Map<string, { id: string; title: string }>();
    for (const chunk of chunkArray(docIds)) {
      const docRows = await this.db
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(inArray(documents.id, chunk))
        .all();
      for (const d of docRows) {
        docById.set(d.id, d);
      }
    }

    const purgedLegacyInReviewIds: string[] = [];
    const purgedQuarantinedDraftIds: string[] = [];
    const purgedQuestionIdSet = new Set<string>();
    const touchedDocIds = new Set<string>();
    const reasonCounts: Record<string, number> = {};

    for (const q of inReviewCandidates) {
      if (q.questionType !== 'QROC' || q.status !== 'in_review' || q.verifiedBy !== null) continue;
      const docTitle = q.sourceDocumentId ? (docById.get(q.sourceDocumentId)?.title ?? null) : null;
      const res = isLegacyQrocLectureFalsePositive({
        questionType: q.questionType,
        status: q.status,
        verifiedBy: q.verifiedBy,
        stem: q.stem,
        modelAnswer: q.modelAnswer,
        explanation: q.explanation,
        sourceTitle: docTitle,
        sourceQuestionRef: q.sourceQuestionRef,
      });
      if (res.isFalsePositive) {
        purgedLegacyInReviewIds.push(q.id);
        purgedQuestionIdSet.add(q.id);
        if (q.sourceDocumentId) touchedDocIds.add(q.sourceDocumentId);
        const reasonKey = res.reason ?? 'legacy_false_positive';
        reasonCounts[reasonKey] = (reasonCounts[reasonKey] ?? 0) + 1;
      }
    }

    for (const q of draftCandidates) {
      if (q.questionType !== 'QROC' || q.status !== 'draft') continue;
      const docTitle = q.sourceDocumentId ? (docById.get(q.sourceDocumentId)?.title ?? null) : null;
      const isLegacyDraftTarget =
        !draftCleanupAlreadyDone ||
        isQuarantinedTdGlucidesDraftQroc({
          questionType: q.questionType,
          status: q.status,
          verifiedBy: q.verifiedBy,
          sourceTitle: docTitle,
          sourceQuestionRef: q.sourceQuestionRef,
          explanation: q.explanation,
        });
      if (isLegacyDraftTarget) {
        purgedQuarantinedDraftIds.push(q.id);
        purgedQuestionIdSet.add(q.id);
        if (q.sourceDocumentId) touchedDocIds.add(q.sourceDocumentId);
        reasonCounts.legacy_quarantined_draft =
          (reasonCounts.legacy_quarantined_draft ?? 0) + 1;
      }
    }

    const totalPurgedQuestions = purgedLegacyInReviewIds.length + purgedQuarantinedDraftIds.length;
    if (totalPurgedQuestions === 0) {
      return {
        executed: false,
        reason: 'already_clean',
        purgedLegacyInReviewCount: 0,
        purgedQuarantinedDraftCount: 0,
        deletedQuestionsCount: 0,
        deletedIngestionItemsCount: 0,
      };
    }

    const survivingCountByDocId = new Map<string, number>();
    for (const chunk of chunkArray(Array.from(touchedDocIds))) {
      const rows = await this.db
        .select({ id: questions.id, sourceDocumentId: questions.sourceDocumentId })
        .from(questions)
        .where(inArray(questions.sourceDocumentId, chunk))
        .all();
      for (const r of rows) {
        if (!purgedQuestionIdSet.has(r.id) && r.sourceDocumentId) {
          survivingCountByDocId.set(
            r.sourceDocumentId,
            (survivingCountByDocId.get(r.sourceDocumentId) ?? 0) + 1
          );
        }
      }
    }

    const orphanedIngestionIds: string[] = [];
    const candidateIngRows: Array<{
      id: string;
      documentId: string | null;
      rawPayloadJson: string;
    }> = [];
    if (touchedDocIds.size > 0) {
      for (const chunk of chunkArray(Array.from(touchedDocIds))) {
        const rows = await this.db
          .select({
            id: ingestionItems.id,
            documentId: ingestionItems.documentId,
            rawPayloadJson: ingestionItems.rawPayloadJson,
          })
          .from(ingestionItems)
          .where(inArray(ingestionItems.documentId, chunk))
          .all();
        candidateIngRows.push(...rows);
      }
    } else {
      const rows = await this.db
        .select({
          id: ingestionItems.id,
          documentId: ingestionItems.documentId,
          rawPayloadJson: ingestionItems.rawPayloadJson,
        })
        .from(ingestionItems)
        .all();
      candidateIngRows.push(...rows);
    }

    for (const ing of candidateIngRows) {
      let payloadQuestionId: string | null = null;
      try {
        const parsedPayload = JSON.parse(ing.rawPayloadJson) as { questionId?: string };
        payloadQuestionId = parsedPayload.questionId ?? null;
      } catch {
        payloadQuestionId = null;
      }
      if (
        (payloadQuestionId && purgedQuestionIdSet.has(payloadQuestionId)) ||
        (ing.documentId &&
          touchedDocIds.has(ing.documentId) &&
          (survivingCountByDocId.get(ing.documentId) ?? 0) === 0)
      ) {
        orphanedIngestionIds.push(ing.id);
      }
    }

    const nowIso = this.nowProvider().toISOString();
    await runWriteTransactionOn(this.connection, async (tx) => {
      for (const chunk of chunkArray(purgedLegacyInReviewIds)) {
        await tx
          .delete(questions)
          .where(
            and(
              inArray(questions.id, chunk),
              eq(questions.questionType, 'QROC'),
              eq(questions.status, 'in_review'),
              isNull(questions.verifiedBy)
            )
          )
          .run();
      }

      for (const chunk of chunkArray(purgedQuarantinedDraftIds)) {
        await tx
          .delete(questions)
          .where(
            and(
              inArray(questions.id, chunk),
              eq(questions.questionType, 'QROC'),
              eq(questions.status, 'draft')
            )
          )
          .run();
      }

      for (const chunk of chunkArray(orphanedIngestionIds)) {
        await tx.delete(ingestionItems).where(inArray(ingestionItems.id, chunk)).run();
      }

      if (!draftCleanupAlreadyDone && purgedQuarantinedDraftIds.length > 0) {
        await tx
          .insert(settings)
          .values({
            key: PHASE9_6_DRAFT_CLEANUP_KEY,
            valueJson: JSON.stringify('true'),
            updatedBy: actorId,
            updatedAt: nowIso,
          })
          .onConflictDoUpdate({
            target: settings.key,
            set: {
              valueJson: JSON.stringify('true'),
              updatedBy: actorId,
              updatedAt: nowIso,
            },
          })
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question_source_triage.purged_legacy_qroc_noise',
          targetType: 'question_bank',
          targetId: 'qroc',
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              purgedLegacyInReviewCount: purgedLegacyInReviewIds.length,
              purgedQuarantinedDraftCount: purgedQuarantinedDraftIds.length,
              deletedQuestionsCount: totalPurgedQuestions,
              deletedIngestionItemsCount: orphanedIngestionIds.length,
              reasonCounts,
            })
          ),
        })
        .run();
    });

    return {
      executed: true,
      reason: 'purged',
      purgedLegacyInReviewCount: purgedLegacyInReviewIds.length,
      purgedQuarantinedDraftCount: purgedQuarantinedDraftIds.length,
      deletedQuestionsCount: totalPurgedQuestions,
      deletedIngestionItemsCount: orphanedIngestionIds.length,
    };
  }

  /**
   * Phase 9.1 / 9.5: Rescues excluded open-ended TD/EMD files (e.g., `Solution td génétique moléculaire`)
   * from `excluded_lecture_false_positive` / `excluded_no_answer_key` into `approved_for_qroc`,
   * pairs companion corrigé-type files across the scan when available, and when a Google Drive OAuth
   * token is provided (unless `reclassifyOnly: true`), downloads and extracts QROC questions strictly
   * into `status = 'in_review'` (`verifiedBy = null`).
   */
  async rescueAndExtractQrocSources(
    actorId: string,
    scanId: string,
    rawGoogleToken: string | undefined,
    input?: unknown
  ): Promise<QrocRescueAndExtractResponseDto> {
    const parsed = qrocRescueAndExtractSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new QuestionSourceTriageError(
        parsed.error.issues[0]?.message ?? 'Invalid QROC rescue options',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { reclassifyOnly, forceReextract, pairCompanionsOnly, batchSize } = parsed.data;
    const initial = await this.listQuestionSourcesForScan(scanId);
    const alreadyApprovedQrocCount = initial.items.filter(
      (item) => item.triageStatus === 'approved_for_qroc'
    ).length;
    const recoverableItems = initial.items.filter((item) =>
      isRecoverableQrocTriageCandidate({
        name: item.name,
        mimeType: item.mimeType,
        pathText: item.pathText,
        resourceCategory: item.resourceCategory,
        inspectionStatus: item.inspectionStatus,
        triageStatus: item.triageStatus,
        suspectedExternalPaces: item.suspectedExternalPaces,
        needsOcr: item.needsOcr,
      })
    );
    const reclassifiedDriveFileIds = recoverableItems.map((item) => item.driveFileId);

    const existingTriageRows = await this.db
      .select()
      .from(questionSourceTriage)
      .where(eq(questionSourceTriage.scanId, scanId))
      .all();
    const existingByFileId = new Map(existingTriageRows.map((r) => [r.driveFileId, r]));

    const rescuedFilenames: string[] = [];
    const nowIso = this.nowProvider().toISOString();

    if (recoverableItems.length > 0) {
      await runWriteTransactionOn(this.connection, async (tx) => {
        for (const item of recoverableItems) {
          const cleanName = repairUtf8Mojibake(item.name);
          rescuedFilenames.push(cleanName);
          const existing = existingByFileId.get(item.driveFileId);
          if (existing) {
            await tx
              .update(questionSourceTriage)
              .set({
                triageStatus: 'approved_for_qroc',
                notes: existing.notes?.trim()
                  ? existing.notes
                  : 'phase9_1_qroc_rescued_td_or_emd',
                lastExtractedAt: null,
                lastExtractionError: '',
                updatedBy: actorId,
                updatedAt: nowIso,
              })
              .where(eq(questionSourceTriage.id, existing.id))
              .run();
          } else {
            await tx
              .insert(questionSourceTriage)
              .values({
                id: `qtriage-${crypto.randomUUID().slice(0, 12)}`,
                scanId,
                driveFileId: item.driveFileId,
                triageStatus: 'approved_for_qroc',
                targetModuleCode: item.targetModuleCode ?? null,
                notes: 'phase9_1_qroc_rescued_td_or_emd',
                extractedQuestionsInserted: 0,
                extractedDuplicatesSkipped: 0,
                extractedNeedsKeyCount: 0,
                lastExtractionError: '',
                updatedBy: actorId,
                createdAt: nowIso,
                updatedAt: nowIso,
              })
              .run();
          }
        }

        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'question_source_triage.qroc_rescued',
            targetType: 'drive_discovery_scan',
            targetId: scanId,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                scanId,
                rescuedFilesCount: rescuedFilenames.length,
                rescuedFilenames: rescuedFilenames.slice(0, 30),
              })
            ),
          })
          .run();
      });
    }

    let refreshed = await this.listQuestionSourcesForScan(scanId);
    const approvedQrocItems = refreshed.items.filter(
      (item) => item.triageStatus === 'approved_for_qroc'
    );
    const allScanCompanionPool = refreshed.items.map((cand) => ({
      ...cand,
      name: repairUtf8Mojibake(cand.name),
    }));
    const unextractedPool = approvedQrocItems.filter((item) => {
      if (forceReextract) return true;
      if (pairCompanionsOnly) {
        const cleanName = repairUtf8Mojibake(item.name);
        if (isCompanionAnswerKeyFilename(cleanName)) return false;
        const hasCompanion =
          findBestCompanionAnswerSource(
            {
              driveFileId: item.driveFileId,
              name: cleanName,
              pathText: item.pathText,
              targetModuleCode: item.targetModuleCode,
              moduleLabel: item.moduleLabel,
            },
            allScanCompanionPool
          ) !== null;
        if (!hasCompanion) return false;
        return (
          !item.lastExtractedAt ||
          item.extractedNeedsKeyCount > 0 ||
          item.extractedQuestionsInserted === 0
        );
      }
      return !item.lastExtractedAt;
    });
    const batchItems = unextractedPool.slice(0, batchSize);
    const filesSkippedAlreadyExtracted = approvedQrocItems.filter((item) => Boolean(item.lastExtractedAt)).length;

    if (reclassifyOnly || batchItems.length === 0) {
      const remainingToExtractCount = approvedQrocItems.filter((item) => !item.lastExtractedAt).length;
      const totalExtractedCount = approvedQrocItems.length - remainingToExtractCount;
      return {
        ...refreshed,
        rescue: {
          reclassifiedCount: rescuedFilenames.length,
          alreadyApprovedQrocCount,
          reclassifiedDriveFileIds,
          reclassifyOnly,
        },
        extraction: {
          jobId: null,
          requiresDriveOauth: false,
          approvedQrocFilesTotal: approvedQrocItems.length,
          approvedQrocFilesProcessed: 0,
          batchSize,
          batchProcessedCount: 0,
          totalExtractedCount,
          remainingToExtractCount,
          filesSkippedAlreadyExtracted,
          filesFailedOrSkipped: 0,
          newQrocInReview: 0,
          duplicatesSkipped: 0,
          needsModelAnswerCount: 0,
          companionMatchedCount: 0,
          upgradedExistingQrocsCount: 0,
          perFileResults: approvedQrocItems
            .filter((item) => Boolean(item.lastExtractedAt))
            .slice(0, 50)
            .map((item) => ({
              driveFileId: item.driveFileId,
              filename: item.name,
              moduleCode: item.targetModuleCode,
              status: 'skipped_already_extracted' as const,
              insertedCount: item.extractedQuestionsInserted,
              duplicatesSkippedCount: item.extractedDuplicatesSkipped,
              needsAnswerKeyCount: item.extractedNeedsKeyCount,
            })),
        },
      };
    }

    const googleToken = sanitizeGoogleToken(rawGoogleToken);
    if (!googleToken) {
      const remainingToExtractCount = approvedQrocItems.filter((item) => !item.lastExtractedAt).length;
      const totalExtractedCount = approvedQrocItems.length - remainingToExtractCount;
      return {
        ...refreshed,
        rescue: {
          reclassifiedCount: rescuedFilenames.length,
          alreadyApprovedQrocCount,
          reclassifiedDriveFileIds,
          reclassifyOnly,
        },
        extraction: {
          jobId: null,
          requiresDriveOauth: true,
          approvedQrocFilesTotal: approvedQrocItems.length,
          approvedQrocFilesProcessed: 0,
          batchSize,
          batchProcessedCount: 0,
          totalExtractedCount,
          remainingToExtractCount,
          filesSkippedAlreadyExtracted,
          filesFailedOrSkipped: 0,
          newQrocInReview: 0,
          duplicatesSkipped: 0,
          needsModelAnswerCount: 0,
          companionMatchedCount: 0,
          upgradedExistingQrocsCount: 0,
          perFileResults: [],
        },
      };
    }

    const activeModules = await this.db
      .select({
        id: modules.id,
        code: modules.code,
        officialCode: modules.officialCode,
        titleFr: modules.titleFr,
        titleAr: modules.titleAr,
        studyYear: modules.studyYear,
        isActive: modules.isActive,
        isDemoSeed: modules.isDemoSeed,
      })
      .from(modules)
      .where(eq(modules.isActive, true))
      .all();

    const activeChapters = await this.db
      .select({
        id: chapters.id,
        moduleId: chapters.moduleId,
        slug: chapters.slug,
        titleFr: chapters.titleFr,
        titleAr: chapters.titleAr,
        summaryFr: chapters.summaryFr,
        chapterKind: chapters.chapterKind,
        sortOrder: chapters.sortOrder,
        isActive: chapters.isActive,
      })
      .from(chapters)
      .where(eq(chapters.isActive, true))
      .all();

    const chaptersByModuleId = new Map<string, typeof activeChapters>();
    for (const ch of activeChapters) {
      const bucket = chaptersByModuleId.get(ch.moduleId) ?? [];
      bucket.push(ch);
      chaptersByModuleId.set(ch.moduleId, bucket);
    }

    const existingHashRows = await this.db
      .select({ contentHash: questions.contentHash })
      .from(questions)
      .all();
    const existingHashes = new Set<string>(
      existingHashRows.map((r) => r.contentHash).filter((h): h is string => Boolean(h))
    );

    const sourceId = `src-drive-${scanId}`;
    const jobId = `ing-qroc-${crypto.randomUUID().slice(0, 12)}`;
    const jobStartedIso = this.nowProvider().toISOString();

    await runWriteTransactionOn(this.connection, async (tx) => {
      const existingSource = await tx
        .select({ id: sources.id })
        .from(sources)
        .where(eq(sources.id, sourceId))
        .get();
      if (!existingSource) {
        await tx
          .insert(sources)
          .values({
            id: sourceId,
            name: `Google Drive Discovery (${scanId})`,
            sourceType: 'approved_web',
            baseUrl: null,
            licenseStatus: 'university_authorized',
            isApproved: true,
          })
          .run();
      }

      await tx
        .insert(ingestionJobs)
        .values({
          id: jobId,
          sourceId,
          workflowJobId: null,
          stage: 'extract',
          status: 'running',
          currentPhase: 'extracting_qroc_sources',
          processedCount: 0,
          totalCount: batchItems.length,
          cursorIndex: 0,
          lastCheckpointAt: jobStartedIso,
          summaryJson: JSON.stringify({
            scanId,
            questionType: 'QROC',
            batchSize,
            approvedQrocBatchCount: batchItems.length,
            approvedQrocPendingBeforeBatch: unextractedPool.length,
            rescuedFilesCount: rescuedFilenames.length,
          }),
          createdBy: actorId,
          createdAt: jobStartedIso,
          updatedAt: jobStartedIso,
        })
        .run();
    });

    const perFileResults: ExtractedSourceFileResultDto[] = [];

    let filesProcessed = 0;
    let filesFailedOrSkipped = 0;
    let newQrocsInReview = 0;
    let duplicatesSkipped = 0;
    let needsModelAnswerCount = 0;
    let companionMatchedCount = 0;
    let upgradedExistingQrocsCount = 0;

    const companionCache = new Map<
      string,
      { map: CompanionQrocAnswerMap | null; filename: string }
    >();

    const pendingSkipUpdates: Array<{
      driveFileId: string;
      attemptIso: string;
      reason: string;
    }> = [];

    const flushPendingSkipUpdates = async () => {
      if (pendingSkipUpdates.length === 0) return;
      const toFlush = pendingSkipUpdates.splice(0, pendingSkipUpdates.length);
      await runWriteTransactionOn(this.connection, async (tx) => {
        for (const skipItem of toFlush) {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractedAt: skipItem.attemptIso,
              lastExtractionJobId: jobId,
              lastExtractionError: skipItem.reason.slice(0, 500),
              updatedBy: actorId,
              updatedAt: skipItem.attemptIso,
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, skipItem.driveFileId)
              )
            )
            .run();
        }
      });
    };

    for (let idx = 0; idx < batchItems.length; idx += 1) {
      const item = batchItems[idx]!;
      const cleanFilename = repairUtf8Mojibake(item.name);
      const attemptIso = this.nowProvider().toISOString();

      // Skip lecture slide / PPT decks and known OCR / zero-text files BEFORE downloading from Drive
      const preSkip = shouldSkipUnextractableQrocSource({
        name: cleanFilename,
        mimeType: item.mimeType,
        pathText: item.pathText,
        triageStatus: item.triageStatus,
        needsOcr: item.needsOcr,
        inspectionStatus: item.inspectionStatus,
        inspectionNote: item.inspectionNote,
      });
      if (preSkip.skip) {
        filesFailedOrSkipped += 1;
        pendingSkipUpdates.push({
          driveFileId: item.driveFileId,
          attemptIso,
          reason: preSkip.reason,
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: item.targetModuleCode,
          status: 'failed',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: preSkip.reason,
        });
        continue;
      }

      const targetModule = resolveTargetY2Module({
        targetModuleCode: item.targetModuleCode,
        stagingModuleCode: item.stagingModuleCode,
        moduleLabel: item.moduleLabel,
        filename: cleanFilename,
        availableModules: activeModules,
      });

      if (!targetModule) {
        filesFailedOrSkipped += 1;
        const msg = `No active target module found for "${item.moduleLabel ?? cleanFilename}". Set Target Module before extracting.`;
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractedAt: attemptIso,
              lastExtractionJobId: jobId,
              lastExtractionError: msg,
              updatedBy: actorId,
              updatedAt: attemptIso,
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: null,
          status: 'skipped_unmapped_module',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: msg,
        });
        continue;
      }

      const downloaded = await this.downloadDriveFileBytes(
        item.driveFileId,
        item.mimeType,
        googleToken
      );

      if ('error' in downloaded) {
        if (downloaded.authExpired) {
          await flushPendingSkipUpdates();
          await runWriteTransactionOn(this.connection, async (tx) => {
            await tx
              .update(ingestionJobs)
              .set({
                status: 'failed',
                currentPhase: 'paused_oauth',
                processedCount: filesProcessed,
                summaryJson: JSON.stringify({
                  scanId,
                  questionType: 'QROC',
                  error: 'DRIVE_TOKEN_EXPIRED',
                  newQrocsInReview,
                  duplicatesSkipped,
                  needsModelAnswerCount,
                }),
                updatedAt: this.nowProvider().toISOString(),
              })
              .where(eq(ingestionJobs.id, jobId))
              .run();
          });
          refreshed = await this.listQuestionSourcesForScan(scanId);
          throw new QuestionSourceTriageError(
            'Google Drive access token expired mid-extraction. Reconnect Google Drive and re-run to finish remaining QROC files.',
            401,
            'DRIVE_TOKEN_EXPIRED',
            {
              summary: refreshed.summary,
              items: refreshed.items,
            }
          );
        }

        filesFailedOrSkipped += 1;
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractedAt: attemptIso,
              lastExtractionJobId: jobId,
              lastExtractionError: downloaded.error.slice(0, 500),
              updatedBy: actorId,
              updatedAt: attemptIso,
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'failed',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: downloaded.error,
        });
        continue;
      }

      const parsedDoc = await parseDriveDocumentBuffer({
        buffer: downloaded.buffer,
        mimeType: item.mimeType,
        fileName: cleanFilename,
      });

      if (parsedDoc.inspectionStatus !== 'inspected' || !parsedDoc.text.trim()) {
        filesFailedOrSkipped += 1;
        const errText =
          parsedDoc.inspectionNote || 'Document text could not be extracted (OCR may be required).';
        await runWriteTransactionOn(this.connection, async (tx) => {
          await tx
            .update(questionSourceTriage)
            .set({
              lastExtractedAt: attemptIso,
              lastExtractionJobId: jobId,
              lastExtractionError: errText.slice(0, 500),
              updatedBy: actorId,
              updatedAt: attemptIso,
            })
            .where(
              and(
                eq(questionSourceTriage.scanId, scanId),
                eq(questionSourceTriage.driveFileId, item.driveFileId)
              )
            )
            .run();
        });
        perFileResults.push({
          driveFileId: item.driveFileId,
          filename: cleanFilename,
          moduleCode: targetModule.code,
          status: 'failed',
          insertedCount: 0,
          duplicatesSkippedCount: 0,
          needsAnswerKeyCount: 0,
          error: errText,
        });
        continue;
      }

      const extracted = extractQrocQuestionsFromText({
        text: parsedDoc.text,
        filename: cleanFilename,
      });

      // Phase 9.5: Companion corrigé-type pairing when subject QROCs lack inline/end model answers
      let matchedCompanion: { map: CompanionQrocAnswerMap; filename: string } | null = null;
      if (
        !isCompanionAnswerKeyFilename(cleanFilename) &&
        extracted.questions.some((q) => q.answerKeyNeedsVerification)
      ) {
        const companionCandidate = findBestCompanionAnswerSource(
          {
            driveFileId: item.driveFileId,
            name: cleanFilename,
            pathText: item.pathText,
            targetModuleCode: item.targetModuleCode ?? targetModule.code,
            moduleLabel: item.moduleLabel,
          },
          allScanCompanionPool
        );

        if (companionCandidate) {
          const companionPreSkip = shouldSkipUnextractableQrocSource(companionCandidate);
          if (!companionPreSkip.skip) {
            const cachedCompanion = companionCache.get(companionCandidate.driveFileId);
            if (cachedCompanion) {
              if (cachedCompanion.map) {
                matchedCompanion = {
                  map: cachedCompanion.map,
                  filename: cachedCompanion.filename,
                };
              }
            } else {
              const compDownloaded = await this.downloadDriveFileBytes(
                companionCandidate.driveFileId,
                companionCandidate.mimeType,
                googleToken
              );
              if ('error' in compDownloaded) {
                if (compDownloaded.authExpired) {
                  await flushPendingSkipUpdates();
                  await runWriteTransactionOn(this.connection, async (tx) => {
                    await tx
                      .update(ingestionJobs)
                      .set({
                        status: 'failed',
                        currentPhase: 'paused_oauth',
                        processedCount: filesProcessed,
                        summaryJson: JSON.stringify({
                          scanId,
                          questionType: 'QROC',
                          error: 'DRIVE_TOKEN_EXPIRED',
                          newQrocsInReview,
                          duplicatesSkipped,
                          needsModelAnswerCount,
                          companionMatchedCount,
                          upgradedExistingQrocsCount,
                        }),
                        updatedAt: this.nowProvider().toISOString(),
                      })
                      .where(eq(ingestionJobs.id, jobId))
                      .run();
                  });
                  refreshed = await this.listQuestionSourcesForScan(scanId);
                  throw new QuestionSourceTriageError(
                    'Google Drive access token expired mid-extraction. Reconnect Google Drive and re-run to finish remaining QROC files.',
                    401,
                    'DRIVE_TOKEN_EXPIRED',
                    {
                      summary: refreshed.summary,
                      items: refreshed.items,
                    }
                  );
                }
                companionCache.set(companionCandidate.driveFileId, {
                  map: null,
                  filename: companionCandidate.name,
                });
              } else {
                const compParsed = await parseDriveDocumentBuffer({
                  buffer: compDownloaded.buffer,
                  mimeType: companionCandidate.mimeType,
                  fileName: companionCandidate.name,
                });
                if (compParsed.inspectionStatus === 'inspected' && compParsed.text.trim()) {
                  const companionMap = extractCompanionQrocAnswerEntries({
                    text: compParsed.text,
                    filename: companionCandidate.name,
                  });
                  companionCache.set(companionCandidate.driveFileId, {
                    map: companionMap,
                    filename: companionCandidate.name,
                  });
                  matchedCompanion = {
                    map: companionMap,
                    filename: companionCandidate.name,
                  };
                } else {
                  companionCache.set(companionCandidate.driveFileId, {
                    map: null,
                    filename: companionCandidate.name,
                  });
                }
              }
            }
          }
        }
      }

      const docSha256 = crypto.createHash('sha256').update(downloaded.buffer).digest('hex');
      const moduleChapters = chaptersByModuleId.get(targetModule.id) ?? [];
      const fileNowIso = this.nowProvider().toISOString();
      const fileStorageKey = `drive://${scanId}/${item.driveFileId}`;

      let fileInserted = 0;
      let fileUpgraded = 0;
      let fileDuplicates = 0;
      let fileNeedsKey = 0;
      let fileCompanionMatched = 0;

      await runWriteTransactionOn(this.connection, async (tx) => {
        const matchingDocs = await tx
          .select({ id: documents.id, title: documents.title })
          .from(documents)
          .where(or(eq(documents.sha256Hash, docSha256), eq(documents.storageKey, fileStorageKey)))
          .all();

        const fileDocIds = matchingDocs.map((d) => d.id);
        let docRow = matchingDocs[0] ? { id: matchingDocs[0].id } : undefined;
        if (!docRow) {
          const newDocId = `doc-${crypto.randomUUID().slice(0, 12)}`;
          await tx
            .insert(documents)
            .values({
              id: newDocId,
              sourceId,
              moduleId: targetModule.id,
              chapterId: moduleChapters[0]?.id ?? null,
              title: cleanFilename,
              language: extracted.questions[0]?.language ?? 'fr',
              sha256Hash: docSha256,
              storageKey: fileStorageKey,
              sourceUrl: item.webViewLink ?? null,
              pageCount: parsedDoc.pageCount ?? 0,
              licenseStatus: 'university_authorized',
              status: 'reviewed',
              uploadedBy: actorId,
            })
            .run();
          docRow = { id: newDocId };
          fileDocIds.push(newDocId);
        }

        const existingFileInReviewByStem = new Map<
          string,
          {
            id: string;
            stem: string;
            modelAnswer: string;
            explanation: string;
            contentHash: string | null;
          }
        >();
        if (fileDocIds.length > 0) {
          const existingRows = await tx
            .select({
              id: questions.id,
              stem: questions.stem,
              modelAnswer: questions.modelAnswer,
              explanation: questions.explanation,
              contentHash: questions.contentHash,
            })
            .from(questions)
            .where(
              and(
                inArray(questions.sourceDocumentId, fileDocIds),
                eq(questions.questionType, 'QROC'),
                eq(questions.status, 'in_review'),
                isNull(questions.verifiedBy)
              )
            )
            .all();
          for (const row of existingRows) {
            const normStem = row.stem.trim().replace(/\s+/g, ' ').toLowerCase();
            if (normStem && !existingFileInReviewByStem.has(normStem)) {
              existingFileInReviewByStem.set(normStem, row);
            }
          }
        }

        for (const q of extracted.questions) {
          let effectiveModelAnswer = q.modelAnswer;
          let effectiveKeywords = q.keywords;
          let effectiveAnswerKeyNeedsVerification = q.answerKeyNeedsVerification;
          let effectiveExplanation = q.explanation;
          let pairedFromCompanion = false;

          if (effectiveAnswerKeyNeedsVerification && matchedCompanion) {
            const companionMatch = matchCompanionAnswerForQuestion({
              stem: q.stem,
              sourceQuestionRef: q.sourceQuestionRef,
              companion: matchedCompanion.map,
            });
            if (companionMatch && companionMatch.answer.trim().length > 0) {
              effectiveModelAnswer = companionMatch.answer.trim();
              effectiveKeywords =
                companionMatch.keywords.length > 0
                  ? companionMatch.keywords
                  : extractQrocKeywords(effectiveModelAnswer, q.stem);
              effectiveAnswerKeyNeedsVerification = false;
              effectiveExplanation = stripNeedsVerificationMarker(effectiveExplanation);
              pairedFromCompanion = true;
            }
          }

          const qExplanation = questionRequiresDiagram(q.stem)
            ? prependMissingDiagramMarker(effectiveExplanation)
            : effectiveExplanation;

          const matchedChapter = matchChapterForTopic({
            sectionHeading: q.sectionHeading,
            stemText: q.stem,
            filename: cleanFilename,
            moduleChapters,
          });

          const contentHash = computeQuestionContentHash({
            moduleId: targetModule.id,
            questionType: 'QROC',
            language: q.language,
            stem: q.stem,
            modelAnswer: effectiveModelAnswer,
            options: [],
          });

          const normStem = q.stem.trim().replace(/\s+/g, ' ').toLowerCase();
          const existingUnverifiedForStem = existingFileInReviewByStem.get(normStem);
          if (existingUnverifiedForStem) {
            const existingLackedAnswer =
              existingUnverifiedForStem.modelAnswer.trim().length === 0 ||
              existingUnverifiedForStem.explanation.includes('[answer_key_needs_verification]');

            if (existingLackedAnswer && effectiveModelAnswer.trim().length > 0) {
              const dupInTx = await tx
                .select({ id: questions.id })
                .from(questions)
                .where(eq(questions.contentHash, contentHash))
                .get();
              const hasHashConflict = Boolean(dupInTx && dupInTx.id !== existingUnverifiedForStem.id);

              if (!hasHashConflict) {
                // Upgrade strictly inside 'in_review' with verifiedBy: null (NEVER auto-publish)
                await tx
                  .update(questions)
                  .set({
                    chapterId: matchedChapter?.id ?? null,
                    modelAnswer: effectiveModelAnswer,
                    keywordsJson: JSON.stringify(effectiveKeywords),
                    explanation: qExplanation,
                    sourceQuestionRef: q.sourceQuestionRef,
                    contentHash,
                    updatedAt: fileNowIso,
                  })
                  .where(
                    and(
                      eq(questions.id, existingUnverifiedForStem.id),
                      eq(questions.questionType, 'QROC'),
                      eq(questions.status, 'in_review'),
                      isNull(questions.verifiedBy)
                    )
                  )
                  .run();

                if (fileDocIds.length > 0) {
                  const existingIngRows = await tx
                    .select({ id: ingestionItems.id, rawPayloadJson: ingestionItems.rawPayloadJson })
                    .from(ingestionItems)
                    .where(inArray(ingestionItems.documentId, fileDocIds))
                    .all();
                  for (const ing of existingIngRows) {
                    try {
                      const payload = JSON.parse(ing.rawPayloadJson) as { questionId?: string };
                      if (payload.questionId === existingUnverifiedForStem.id) {
                        await tx
                          .update(ingestionItems)
                          .set({
                            rawPayloadJson: JSON.stringify({
                              ...payload,
                              contentHash,
                              chapterId: matchedChapter?.id ?? null,
                              chapterSlug: matchedChapter?.slug ?? null,
                              answerKeyNeedsVerification: effectiveAnswerKeyNeedsVerification,
                              sourceQuestionRef: q.sourceQuestionRef,
                              companionFilename: pairedFromCompanion
                                ? matchedCompanion?.filename ?? null
                                : null,
                            }),
                          })
                          .where(eq(ingestionItems.id, ing.id))
                          .run();
                      }
                    } catch {
                      // Ignore malformed payload JSON
                    }
                  }
                }

                existingHashes.add(contentHash);
                fileUpgraded += 1;
                if (pairedFromCompanion) {
                  fileCompanionMatched += 1;
                }
                if (effectiveAnswerKeyNeedsVerification) {
                  fileNeedsKey += 1;
                }
                continue;
              }
            }

            if (
              existingUnverifiedForStem.contentHash === contentHash ||
              existingHashes.has(contentHash)
            ) {
              fileDuplicates += 1;
              continue;
            }
          }

          if (existingHashes.has(contentHash)) {
            fileDuplicates += 1;
            continue;
          }

          const dupInTx = await tx
            .select({ id: questions.id })
            .from(questions)
            .where(eq(questions.contentHash, contentHash))
            .get();
          if (dupInTx) {
            existingHashes.add(contentHash);
            fileDuplicates += 1;
            continue;
          }

          const questionId = `q-${crypto.randomUUID()}`;
          // Strictly insert into 'in_review' with verifiedBy: null (NEVER auto-publish)
          await tx
            .insert(questions)
            .values({
              id: questionId,
              moduleId: targetModule.id,
              chapterId: matchedChapter?.id ?? null,
              questionType: 'QROC',
              scoringMode: 'strict',
              language: q.language,
              stem: q.stem,
              explanation: qExplanation,
              modelAnswer: effectiveModelAnswer,
              keywordsJson: JSON.stringify(effectiveKeywords),
              difficulty: 3,
              sourceDocumentId: docRow.id,
              sourcePage: null,
              sourceQuestionRef: q.sourceQuestionRef,
              contentHash,
              status: 'in_review',
              version: 1,
              verifiedBy: null,
              verifiedAt: null,
              createdBy: actorId,
            })
            .run();

          await tx
            .insert(ingestionItems)
            .values({
              id: `ingi-${crypto.randomUUID().slice(0, 12)}`,
              jobId,
              documentId: docRow.id,
              rawPayloadJson: JSON.stringify({
                questionId,
                contentHash,
                driveFileId: item.driveFileId,
                filename: cleanFilename,
                promoLabel: item.promoLabel,
                sectionHeading: q.sectionHeading,
                moduleCode: targetModule.code,
                chapterId: matchedChapter?.id ?? null,
                chapterSlug: matchedChapter?.slug ?? null,
                questionType: 'QROC',
                answerKeyNeedsVerification: effectiveAnswerKeyNeedsVerification,
                sourceQuestionRef: q.sourceQuestionRef,
                companionFilename: pairedFromCompanion
                  ? matchedCompanion?.filename ?? null
                  : null,
              }),
              reviewStatus: 'pending',
            })
            .run();

          existingHashes.add(contentHash);
          fileInserted += 1;
          if (pairedFromCompanion) {
            fileCompanionMatched += 1;
          }
          if (effectiveAnswerKeyNeedsVerification) {
            fileNeedsKey += 1;
          }
        }

        await tx
          .update(questionSourceTriage)
          .set({
            targetModuleCode: targetModule.code,
            lastExtractedAt: fileNowIso,
            lastExtractionJobId: jobId,
            extractedQuestionsInserted:
              fileInserted > 0
                ? fileInserted
                : fileUpgraded > 0
                  ? Math.max(fileUpgraded, item.extractedQuestionsInserted)
                  : 0,
            extractedDuplicatesSkipped: fileDuplicates,
            extractedNeedsKeyCount: fileNeedsKey,
            lastExtractionError: '',
            updatedBy: actorId,
            updatedAt: fileNowIso,
          })
          .where(
            and(
              eq(questionSourceTriage.scanId, scanId),
              eq(questionSourceTriage.driveFileId, item.driveFileId)
            )
          )
          .run();

        await tx
          .update(ingestionJobs)
          .set({
            processedCount: filesProcessed + 1,
            cursorIndex: idx + 1,
            lastCheckpointAt: fileNowIso,
            updatedAt: fileNowIso,
          })
          .where(eq(ingestionJobs.id, jobId))
          .run();
      });

      filesProcessed += 1;
      newQrocsInReview += fileInserted;
      duplicatesSkipped += fileDuplicates;
      needsModelAnswerCount += fileNeedsKey;
      companionMatchedCount += fileCompanionMatched;
      upgradedExistingQrocsCount += fileUpgraded;

      perFileResults.push({
        driveFileId: item.driveFileId,
        filename: cleanFilename,
        moduleCode: targetModule.code,
        status: 'extracted',
        insertedCount: fileInserted,
        updatedInPlaceCount: fileUpgraded,
        duplicatesSkippedCount: fileDuplicates,
        needsAnswerKeyCount: fileNeedsKey,
      });
    }

    await flushPendingSkipUpdates();

    const completedIso = this.nowProvider().toISOString();
    refreshed = await this.listQuestionSourcesForScan(scanId);
    const refreshedApproved = refreshed.items.filter(
      (item) => item.triageStatus === 'approved_for_qroc'
    );
    const remainingToExtractCount = refreshedApproved.filter((item) => !item.lastExtractedAt).length;
    const totalExtractedCount = refreshedApproved.length - remainingToExtractCount;
    const batchProcessedCount = filesProcessed + filesFailedOrSkipped;

    await runWriteTransactionOn(this.connection, async (tx) => {
      await tx
        .update(ingestionJobs)
        .set({
          status: 'completed',
          currentPhase: 'completed',
          processedCount: batchProcessedCount,
          cursorIndex: batchItems.length,
          lastCheckpointAt: completedIso,
          updatedAt: completedIso,
          completedAt: completedIso,
          summaryJson: JSON.stringify({
            scanId,
            questionType: 'QROC',
            batchSize,
            pairCompanionsOnly,
            batchProcessedCount,
            totalExtractedCount,
            remainingToExtractCount,
            rescuedFilesCount: rescuedFilenames.length,
            filesProcessed,
            filesSkippedAlreadyExtracted,
            filesFailedOrSkipped,
            newQrocsInReview,
            duplicatesSkipped,
            needsModelAnswerCount,
            companionMatchedCount,
            upgradedExistingQrocsCount,
          }),
        })
        .where(eq(ingestionJobs.id, jobId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'question_source_triage.qroc_extracted',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              scanId,
              jobId,
              batchSize,
              pairCompanionsOnly,
              batchProcessedCount,
              totalExtractedCount,
              remainingToExtractCount,
              rescuedFilesCount: rescuedFilenames.length,
              filesProcessed,
              newQrocsInReview,
              duplicatesSkipped,
              needsModelAnswerCount,
              companionMatchedCount,
              upgradedExistingQrocsCount,
            })
          ),
        })
        .run();
    });

    return {
      ...refreshed,
      rescue: {
        reclassifiedCount: rescuedFilenames.length,
        alreadyApprovedQrocCount,
        reclassifiedDriveFileIds,
        reclassifyOnly,
      },
      extraction: {
        jobId,
        requiresDriveOauth: false,
        approvedQrocFilesTotal: refreshedApproved.length,
        approvedQrocFilesProcessed: filesProcessed,
        batchSize,
        batchProcessedCount,
        totalExtractedCount,
        remainingToExtractCount,
        filesSkippedAlreadyExtracted,
        filesFailedOrSkipped,
        newQrocInReview: newQrocsInReview,
        duplicatesSkipped,
        needsModelAnswerCount,
        companionMatchedCount,
        upgradedExistingQrocsCount,
        perFileResults,
      },
    };
  }
}
