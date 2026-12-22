import crypto from 'node:crypto';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import {
  auditLog,
  chapters,
  documents,
  documentPages,
  ingestionItems,
  ingestionJobs,
  modules,
  questionOptions,
  questions,
  sources,
  workflowJobCheckpoints,
  workflowJobs,
} from '../db/schema';
import { sanitizeMetadataJson } from './auth-service';
import { getAIProvider, type AIProvider } from './ai-provider';
import { ImporterService } from './importer-service';

export type WorkflowJobType =
  | 'drive_discovery'
  | 'document_extraction'
  | 'curriculum_analysis'
  | 'bulk_import'
  | 'ai_processing';

export type WorkflowJobStatus =
  | 'queued'
  | 'running'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed';

export type WorkflowPauseReason =
  | 'manual_pause'
  | 'oauth_expired'
  | 'server_restart'
  | 'network_error'
  | 'rate_limited'
  | 'client_interrupted'
  | 'ai_provider_disabled';

export interface WorkflowErrorRetryRecord {
  at: string;
  phase: string;
  targetId: string | null;
  targetPath: string | null;
  httpStatus: number | null;
  code: string;
  attempt: number;
  message: string;
  willRetry: boolean;
}

export interface WorkflowJobSummaryDto {
  id: string;
  jobType: WorkflowJobType;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  status: WorkflowJobStatus;
  currentPhase: string;
  pauseReason: string | null;
  requiresGoogleOauth: boolean;
  currentFolderPath: string;
  currentFilePath: string;
  completedFoldersCount: number;
  completedFilesCount: number;
  pendingFilesCount: number;
  processedDocumentsCount: number;
  retryCount: number;
  progressCounters: Record<string, number>;
  manualReviewDecisions: Record<string, unknown>;
  lastCheckpointSeq: number;
  lastSuccessfulCheckpointAt: string | null;
  maxDurationMs: number | null;
  perRequestTimeoutMs: number;
  errorMessage: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkflowCheckpointDto {
  id: string;
  jobId: string;
  checkpointSeq: number;
  phase: string;
  status: string;
  currentFolderPath: string;
  currentFilePath: string;
  progressCounters: Record<string, number>;
  cursorSnapshot: Record<string, unknown>;
  createdAt: string;
}

export interface WorkflowJobDetailDto {
  job: WorkflowJobSummaryDto;
  completedFolderIds: string[];
  completedFileIds: string[];
  pendingFileQueue: string[];
  paginationCursors: Record<string, unknown>;
  processedDocumentIds: string[];
  extractionResults: Record<string, unknown>;
  classificationResults: Record<string, unknown>;
  errorRetryRecords: WorkflowErrorRetryRecord[];
  manualReviewDecisions: Record<string, unknown>;
  checkpoints: WorkflowCheckpointDto[];
}

export class DurableJobError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'DURABLE_JOB_ERROR'
  ) {
    super(message);
  }
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const bulkImportJobStartSchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z.string().min(1, 'Import content cannot be empty').max(2_000_000),
  sourceName: z.string().trim().max(160).optional(),
  sourceUrl: z.string().trim().max(500).optional(),
  licenseStatus: z
    .enum(['unknown', 'public_domain', 'cc_by', 'university_authorized', 'restricted'])
    .default('unknown'),
  batchSize: z.coerce.number().int().min(1).max(250).default(50),
});

export class DurableJobService {
  private readonly db: AppDatabase;
  private readonly nowProvider: () => Date;
  private readonly aiProvider: AIProvider;
  private readonly importerService: ImporterService;

  constructor(
    private readonly conn: DatabaseConnection,
    options?: {
      nowProvider?: () => Date;
      aiProvider?: AIProvider;
    }
  ) {
    this.db = conn.db;
    this.nowProvider = options?.nowProvider ?? (() => new Date());
    this.aiProvider = options?.aiProvider ?? getAIProvider();
    this.importerService = new ImporterService(conn);
  }

  toSummaryDto(row: typeof workflowJobs.$inferSelect): WorkflowJobSummaryDto {
    const completedFolders = safeParseJson<string[]>(row.completedFolderIdsJson, []);
    const completedFiles = safeParseJson<string[]>(row.completedFileIdsJson, []);
    const pendingFiles = safeParseJson<string[]>(row.pendingFileQueueJson, []);
    const processedDocs = safeParseJson<string[]>(row.processedDocumentIdsJson, []);
    const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(row.errorRetryRecordsJson, []);
    const progressCounters = safeParseJson<Record<string, number>>(row.progressCountersJson, {});
    const manualReviewDecisions = safeParseJson<Record<string, unknown>>(
      row.manualReviewDecisionsJson,
      {}
    );

    return {
      id: row.id,
      jobType: row.jobType as WorkflowJobType,
      linkedEntityType: row.linkedEntityType ?? null,
      linkedEntityId: row.linkedEntityId ?? null,
      status: row.status as WorkflowJobStatus,
      currentPhase: row.currentPhase,
      pauseReason: row.pauseReason ?? null,
      requiresGoogleOauth: Boolean(row.requiresGoogleOauth),
      currentFolderPath: row.currentFolderPath,
      currentFilePath: row.currentFilePath,
      completedFoldersCount: completedFolders.length,
      completedFilesCount: completedFiles.length,
      pendingFilesCount: pendingFiles.length,
      processedDocumentsCount: processedDocs.length,
      retryCount: retryRecords.length,
      progressCounters,
      manualReviewDecisions,
      lastCheckpointSeq: row.lastCheckpointSeq,
      lastSuccessfulCheckpointAt: row.lastSuccessfulCheckpointAt ?? null,
      maxDurationMs: row.maxDurationMs ?? null,
      perRequestTimeoutMs: row.perRequestTimeoutMs,
      errorMessage: row.errorMessage ?? null,
      createdBy: row.createdBy ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      completedAt: row.completedAt ?? null,
    };
  }

  async listJobs(filters?: {
    jobType?: WorkflowJobType;
    status?: WorkflowJobStatus;
    limit?: number;
  }): Promise<WorkflowJobSummaryDto[]> {
    const limit = Math.min(Math.max(filters?.limit ?? 30, 1), 100);
    const rows = await this.db
      .select()
      .from(workflowJobs)
      .orderBy(desc(workflowJobs.updatedAt))
      .limit(limit * 2)
      .all();

    return rows
      .filter((row) => {
        if (filters?.jobType && row.jobType !== filters.jobType) return false;
        if (filters?.status && row.status !== filters.status) return false;
        return true;
      })
      .slice(0, limit)
      .map((row) => this.toSummaryDto(row));
  }

  async getJobDetail(jobId: string): Promise<WorkflowJobDetailDto> {
    const row = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!row) {
      throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
    }

    const checkpointRows = await this.db
      .select()
      .from(workflowJobCheckpoints)
      .where(eq(workflowJobCheckpoints.jobId, jobId))
      .orderBy(desc(workflowJobCheckpoints.checkpointSeq))
      .limit(50)
      .all();

    return {
      job: this.toSummaryDto(row),
      completedFolderIds: safeParseJson<string[]>(row.completedFolderIdsJson, []),
      completedFileIds: safeParseJson<string[]>(row.completedFileIdsJson, []),
      pendingFileQueue: safeParseJson<string[]>(row.pendingFileQueueJson, []),
      paginationCursors: safeParseJson<Record<string, unknown>>(row.paginationCursorsJson, {}),
      processedDocumentIds: safeParseJson<string[]>(row.processedDocumentIdsJson, []),
      extractionResults: safeParseJson<Record<string, unknown>>(row.extractionResultsJson, {}),
      classificationResults: safeParseJson<Record<string, unknown>>(row.classificationResultsJson, {}),
      errorRetryRecords: safeParseJson<WorkflowErrorRetryRecord[]>(row.errorRetryRecordsJson, []),
      manualReviewDecisions: safeParseJson<Record<string, unknown>>(row.manualReviewDecisionsJson, {}),
      checkpoints: checkpointRows.map((c) => ({
        id: c.id,
        jobId: c.jobId,
        checkpointSeq: c.checkpointSeq,
        phase: c.phase,
        status: c.status,
        currentFolderPath: c.currentFolderPath,
        currentFilePath: c.currentFilePath,
        progressCounters: safeParseJson<Record<string, number>>(c.progressCountersJson, {}),
        cursorSnapshot: safeParseJson<Record<string, unknown>>(c.cursorSnapshotJson, {}),
        createdAt: c.createdAt,
      })),
    };
  }

  async createJob(params: {
    id?: string;
    jobType: WorkflowJobType;
    linkedEntityType?: string | null;
    linkedEntityId?: string | null;
    status?: WorkflowJobStatus;
    currentPhase?: string;
    requiresGoogleOauth?: boolean;
    currentFolderPath?: string;
    currentFilePath?: string;
    paginationCursors?: Record<string, unknown>;
    progressCounters?: Record<string, number>;
    payload?: Record<string, unknown>;
    perRequestTimeoutMs?: number;
    createdBy: string | null;
  }): Promise<WorkflowJobDetailDto> {
    const id = params.id ?? `wjob-${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = this.nowProvider().toISOString();
    const initialStatus = params.status ?? 'queued';
    const initialPhase = params.currentPhase ?? initialStatus;

    await this.conn.runWriteTransaction(async (tx) => {
      await tx
        .insert(workflowJobs)
        .values({
          id,
          jobType: params.jobType,
          linkedEntityType: params.linkedEntityType ?? null,
          linkedEntityId: params.linkedEntityId ?? null,
          status: initialStatus,
          currentPhase: initialPhase,
          pauseReason: null,
          requiresGoogleOauth: Boolean(params.requiresGoogleOauth),
          currentFolderPath: params.currentFolderPath ?? '',
          currentFilePath: params.currentFilePath ?? '',
          completedFolderIdsJson: '[]',
          completedFileIdsJson: '[]',
          pendingFileQueueJson: '[]',
          paginationCursorsJson: JSON.stringify(params.paginationCursors ?? {}),
          processedDocumentIdsJson: '[]',
          extractionResultsJson: '{}',
          classificationResultsJson: '{}',
          errorRetryRecordsJson: '[]',
          progressCountersJson: JSON.stringify(params.progressCounters ?? {}),
          manualReviewDecisionsJson: '{}',
          payloadJson: JSON.stringify(params.payload ?? {}),
          lastCheckpointSeq: 1,
          lastSuccessfulCheckpointAt: nowIso,
          // Explicitly null: unlimited total workflow duration across long operations
          maxDurationMs: null,
          perRequestTimeoutMs: params.perRequestTimeoutMs ?? 15_000,
          errorMessage: null,
          createdBy: params.createdBy,
          createdAt: nowIso,
          updatedAt: nowIso,
          completedAt: initialStatus === 'completed' ? nowIso : null,
        })
        .run();

      await tx
        .insert(workflowJobCheckpoints)
        .values({
          id: `wchk-${crypto.randomUUID().slice(0, 12)}`,
          jobId: id,
          checkpointSeq: 1,
          phase: initialPhase,
          status: initialStatus,
          currentFolderPath: params.currentFolderPath ?? '',
          currentFilePath: params.currentFilePath ?? '',
          progressCountersJson: JSON.stringify(params.progressCounters ?? {}),
          cursorSnapshotJson: JSON.stringify(params.paginationCursors ?? {}),
          createdAt: nowIso,
        })
        .run();
    });

    return this.getJobDetail(id);
  }

  async saveCheckpoint(
    jobId: string,
    patch: {
      status?: WorkflowJobStatus;
      currentPhase?: string;
      pauseReason?: string | null;
      currentFolderPath?: string;
      currentFilePath?: string;
      completedFolderIds?: string[];
      completedFileIds?: string[];
      pendingFileQueue?: string[];
      paginationCursors?: Record<string, unknown>;
      processedDocumentIds?: string[];
      extractionResults?: Record<string, unknown>;
      classificationResults?: Record<string, unknown>;
      errorRetryRecords?: WorkflowErrorRetryRecord[];
      progressCounters?: Record<string, number>;
      manualReviewDecisions?: Record<string, unknown>;
      errorMessage?: string | null;
      completedAt?: string | null;
      cursorSnapshot?: Record<string, unknown>;
    }
  ): Promise<WorkflowJobSummaryDto> {
    const nowIso = this.nowProvider().toISOString();

    const updated = await this.conn.runWriteTransaction(async (tx) => {
      const existing = await tx.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
      if (!existing) {
        throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
      }

      const nextSeq = existing.lastCheckpointSeq + 1;
      const nextStatus = (patch.status ?? existing.status) as WorkflowJobStatus;
      const nextPhase = patch.currentPhase ?? existing.currentPhase;
      const nextFolderPath = patch.currentFolderPath ?? existing.currentFolderPath;
      const nextFilePath = patch.currentFilePath ?? existing.currentFilePath;
      const nextProgressJson =
        patch.progressCounters !== undefined
          ? JSON.stringify(patch.progressCounters)
          : existing.progressCountersJson;
      const nextCursorsJson =
        patch.paginationCursors !== undefined
          ? JSON.stringify(patch.paginationCursors)
          : existing.paginationCursorsJson;

      await tx
        .update(workflowJobs)
        .set({
          status: nextStatus,
          currentPhase: nextPhase,
          pauseReason:
            patch.pauseReason !== undefined ? patch.pauseReason : existing.pauseReason,
          currentFolderPath: nextFolderPath,
          currentFilePath: nextFilePath,
          completedFolderIdsJson:
            patch.completedFolderIds !== undefined
              ? JSON.stringify(patch.completedFolderIds)
              : existing.completedFolderIdsJson,
          completedFileIdsJson:
            patch.completedFileIds !== undefined
              ? JSON.stringify(patch.completedFileIds)
              : existing.completedFileIdsJson,
          pendingFileQueueJson:
            patch.pendingFileQueue !== undefined
              ? JSON.stringify(patch.pendingFileQueue)
              : existing.pendingFileQueueJson,
          paginationCursorsJson: nextCursorsJson,
          processedDocumentIdsJson:
            patch.processedDocumentIds !== undefined
              ? JSON.stringify(patch.processedDocumentIds)
              : existing.processedDocumentIdsJson,
          extractionResultsJson:
            patch.extractionResults !== undefined
              ? JSON.stringify(patch.extractionResults)
              : existing.extractionResultsJson,
          classificationResultsJson:
            patch.classificationResults !== undefined
              ? JSON.stringify(patch.classificationResults)
              : existing.classificationResultsJson,
          errorRetryRecordsJson:
            patch.errorRetryRecords !== undefined
              ? JSON.stringify(patch.errorRetryRecords)
              : existing.errorRetryRecordsJson,
          progressCountersJson: nextProgressJson,
          manualReviewDecisionsJson:
            patch.manualReviewDecisions !== undefined
              ? JSON.stringify(patch.manualReviewDecisions)
              : existing.manualReviewDecisionsJson,
          errorMessage:
            patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
          lastCheckpointSeq: nextSeq,
          lastSuccessfulCheckpointAt: nowIso,
          updatedAt: nowIso,
          completedAt:
            patch.completedAt !== undefined
              ? patch.completedAt
              : nextStatus === 'completed'
                ? existing.completedAt ?? nowIso
                : existing.completedAt,
        })
        .where(eq(workflowJobs.id, jobId))
        .run();

      await tx
        .insert(workflowJobCheckpoints)
        .values({
          id: `wchk-${crypto.randomUUID().slice(0, 12)}`,
          jobId,
          checkpointSeq: nextSeq,
          phase: nextPhase,
          status: nextStatus,
          currentFolderPath: nextFolderPath,
          currentFilePath: nextFilePath,
          progressCountersJson: nextProgressJson,
          cursorSnapshotJson: JSON.stringify(
            patch.cursorSnapshot ??
              safeParseJson<Record<string, unknown>>(nextCursorsJson, {})
          ),
          createdAt: nowIso,
        })
        .run();

      return (await tx.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get())!;
    });

    return this.toSummaryDto(updated);
  }

  async pauseJob(
    actorId: string,
    jobId: string,
    pauseReason: WorkflowPauseReason = 'manual_pause',
    errorMessage?: string | null
  ): Promise<WorkflowJobDetailDto> {
    const existing = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!existing) {
      throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
    }
    if (existing.status === 'completed' || existing.status === 'cancelled') {
      return this.getJobDetail(jobId);
    }

    await this.saveCheckpoint(jobId, {
      status: 'paused',
      pauseReason,
      errorMessage: errorMessage !== undefined ? errorMessage : existing.errorMessage,
    });

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'workflow_job.paused',
        targetType: 'workflow_job',
        targetId: jobId,
        metadataJson: sanitizeMetadataJson(
          JSON.stringify({ jobType: existing.jobType, pauseReason })
        ),
      })
      .run();

    return this.getJobDetail(jobId);
  }

  async resumeJob(
    actorId: string,
    jobId: string
  ): Promise<WorkflowJobDetailDto & { alreadyCompleted: boolean }> {
    const existing = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!existing) {
      throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
    }

    if (existing.status === 'completed') {
      return { ...(await this.getJobDetail(jobId)), alreadyCompleted: true };
    }
    if (existing.status === 'cancelled') {
      throw new DurableJobError(
        'Cannot resume a cancelled job.',
        409,
        'JOB_CANCELLED'
      );
    }

    const nextPhase =
      existing.currentPhase.startsWith('paused')
        ? existing.jobType === 'drive_discovery'
          ? 'folder_discovery'
          : 'processing'
        : existing.currentPhase;

    await this.saveCheckpoint(jobId, {
      status: 'running',
      currentPhase: nextPhase,
      pauseReason: null,
      errorMessage: null,
    });

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'workflow_job.resumed',
        targetType: 'workflow_job',
        targetId: jobId,
        metadataJson: sanitizeMetadataJson(
          JSON.stringify({
            jobType: existing.jobType,
            resumedFromCheckpointSeq: existing.lastCheckpointSeq,
            previousPauseReason: existing.pauseReason,
          })
        ),
      })
      .run();

    return { ...(await this.getJobDetail(jobId)), alreadyCompleted: false };
  }

  async cancelJob(actorId: string, jobId: string): Promise<WorkflowJobDetailDto> {
    const existing = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!existing) {
      throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
    }
    if (existing.status !== 'completed' && existing.status !== 'cancelled') {
      await this.saveCheckpoint(jobId, {
        status: 'cancelled',
        currentPhase: 'cancelled',
      });
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'workflow_job.cancelled',
          targetType: 'workflow_job',
          targetId: jobId,
          metadataJson: sanitizeMetadataJson(JSON.stringify({ jobType: existing.jobType })),
        })
        .run();
    }
    return this.getJobDetail(jobId);
  }

  /**
   * Called on server startup so any workflow interrupted by server crash, reload, or sleep
   * transitions safely to 'paused' (server_restart) while preserving 100% of completed IDs and cursors.
   */
  async reconcileInterruptedJobsOnStartup(): Promise<number> {
    const runningJobs = await this.db
      .select()
      .from(workflowJobs)
      .where(inArray(workflowJobs.status, ['running']))
      .all();

    if (runningJobs.length === 0) return 0;

    let reconciled = 0;
    for (const job of runningJobs) {
      await this.saveCheckpoint(job.id, {
        status: 'paused',
        pauseReason: 'server_restart',
      });
      reconciled += 1;
    }
    return reconciled;
  }

  async saveManualReviewDecisions(
    actorId: string,
    jobId: string,
    decisionsPatch: Record<string, unknown>
  ): Promise<WorkflowJobDetailDto> {
    const existing = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!existing) {
      throw new DurableJobError('Workflow job not found', 404, 'JOB_NOT_FOUND');
    }

    const currentDecisions = safeParseJson<Record<string, unknown>>(
      existing.manualReviewDecisionsJson,
      {}
    );
    const merged = {
      ...currentDecisions,
      ...decisionsPatch,
      updatedBy: actorId,
      updatedAt: this.nowProvider().toISOString(),
    };

    await this.saveCheckpoint(jobId, {
      manualReviewDecisions: merged,
    });

    return this.getJobDetail(jobId);
  }

  // ==========================================================================
  // CHUNKED & CHECKPOINTED BULK IMPORT WORKFLOW (UNLIMITED DURATION)
  // ==========================================================================

  async startBulkImportJob(
    actorId: string,
    input: unknown
  ): Promise<{
    job: WorkflowJobSummaryDto;
    ingestionJobId: string;
    totalRows: number;
    validCount: number;
    duplicateCount: number;
    invalidCount: number;
  }> {
    const parsed = bulkImportJobStartSchema.safeParse(input);
    if (!parsed.success) {
      throw new DurableJobError(
        parsed.error.issues[0]?.message ?? 'Invalid bulk import job payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const preview = await this.importerService.previewImport({
      format: parsed.data.format,
      content: parsed.data.content,
      sourceName: parsed.data.sourceName,
      sourceUrl: parsed.data.sourceUrl,
      licenseStatus: parsed.data.licenseStatus,
    });

    const workflowJobId = `wjob-${crypto.randomUUID().slice(0, 12)}`;
    const ingestionJobId = `job-${crypto.randomUUID()}`;
    const nowIso = this.nowProvider().toISOString();

    await this.conn.runWriteTransaction(async (tx) => {
      let sourceId: string | null = null;
      let documentId: string | null = null;

      if (parsed.data.sourceName?.trim() || parsed.data.sourceUrl?.trim()) {
        sourceId = `src-${crypto.randomUUID()}`;
        const label =
          parsed.data.sourceName?.trim() ||
          `${parsed.data.format.toUpperCase()} Import ${nowIso.slice(0, 10)}`;
        await tx
          .insert(sources)
          .values({
            id: sourceId,
            name: label,
            sourceType: 'admin_upload',
            baseUrl: parsed.data.sourceUrl?.trim() || null,
            licenseStatus: parsed.data.licenseStatus,
            isApproved: false,
          })
          .run();

        const payloadHash = crypto
          .createHash('sha256')
          .update(`${ingestionJobId}:${parsed.data.content}`)
          .digest('hex');

        documentId = `doc-${crypto.randomUUID()}`;
        await tx
          .insert(documents)
          .values({
            id: documentId,
            sourceId,
            moduleId: null,
            chapterId: null,
            title: label,
            language: 'fr',
            sha256Hash: payloadHash,
            storageKey: `imports/${ingestionJobId}.${parsed.data.format}`,
            sourceUrl: parsed.data.sourceUrl?.trim() || null,
            pageCount: 0,
            licenseStatus: parsed.data.licenseStatus,
            status: 'pending',
            uploadedBy: actorId,
          })
          .run();
      }

      await tx
        .insert(ingestionJobs)
        .values({
          id: ingestionJobId,
          sourceId,
          workflowJobId,
          stage: 'stage',
          status: 'queued',
          currentPhase: 'queued',
          processedCount: 0,
          totalCount: preview.totalRows,
          cursorIndex: 0,
          lastCheckpointAt: nowIso,
          summaryJson: JSON.stringify({
            format: parsed.data.format,
            totalRows: preview.totalRows,
            validCount: preview.validCount,
            duplicateCount: preview.duplicateCount,
            invalidCount: preview.invalidCount,
            documentId,
          }),
          createdBy: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx
        .insert(workflowJobs)
        .values({
          id: workflowJobId,
          jobType: 'bulk_import',
          linkedEntityType: 'ingestion_job',
          linkedEntityId: ingestionJobId,
          status: 'running',
          currentPhase: 'bulk_import_chunk',
          pauseReason: null,
          requiresGoogleOauth: false,
          paginationCursorsJson: JSON.stringify({
            cursorIndex: 0,
            batchSize: parsed.data.batchSize,
            ingestionJobId,
            documentId,
          }),
          progressCountersJson: JSON.stringify({
            totalRows: preview.totalRows,
            processedRows: 0,
            importedCount: 0,
            skippedDuplicates: 0,
            invalidSkipped: 0,
          }),
          payloadJson: JSON.stringify({
            format: parsed.data.format,
            content: parsed.data.content,
            sourceName: parsed.data.sourceName ?? null,
            sourceUrl: parsed.data.sourceUrl ?? null,
            licenseStatus: parsed.data.licenseStatus,
            documentId,
          }),
          lastCheckpointSeq: 1,
          lastSuccessfulCheckpointAt: nowIso,
          maxDurationMs: null,
          perRequestTimeoutMs: 15_000,
          createdBy: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx
        .insert(workflowJobCheckpoints)
        .values({
          id: `wchk-${crypto.randomUUID().slice(0, 12)}`,
          jobId: workflowJobId,
          checkpointSeq: 1,
          phase: 'bulk_import_chunk',
          status: 'running',
          progressCountersJson: JSON.stringify({ totalRows: preview.totalRows, processedRows: 0 }),
          cursorSnapshotJson: JSON.stringify({ cursorIndex: 0 }),
          createdAt: nowIso,
        })
        .run();
    });

    const detail = await this.getJobDetail(workflowJobId);
    return {
      job: detail.job,
      ingestionJobId,
      totalRows: preview.totalRows,
      validCount: preview.validCount,
      duplicateCount: preview.duplicateCount,
      invalidCount: preview.invalidCount,
    };
  }

  async stepBulkImportJob(
    actorId: string,
    jobId: string,
    options?: { batchSize?: number }
  ): Promise<WorkflowJobDetailDto> {
    const jobRow = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!jobRow || jobRow.jobType !== 'bulk_import') {
      throw new DurableJobError('Bulk import workflow job not found', 404, 'JOB_NOT_FOUND');
    }
    if (jobRow.status === 'completed' || jobRow.status === 'cancelled') {
      return this.getJobDetail(jobId);
    }

    const payload = safeParseJson<{
      format: 'csv' | 'json';
      content: string;
      sourceName?: string | null;
      sourceUrl?: string | null;
      licenseStatus?: 'unknown' | 'public_domain' | 'cc_by' | 'university_authorized' | 'restricted';
      documentId?: string | null;
    }>(jobRow.payloadJson, { format: 'json', content: '[]' });
    const cursors = safeParseJson<{
      cursorIndex?: number;
      batchSize?: number;
      ingestionJobId?: string;
      documentId?: string | null;
    }>(jobRow.paginationCursorsJson, {});
    const counters = safeParseJson<Record<string, number>>(jobRow.progressCountersJson, {});
    const completedFileIds = new Set(safeParseJson<string[]>(jobRow.completedFileIdsJson, []));
    const processedDocs = new Set(safeParseJson<string[]>(jobRow.processedDocumentIdsJson, []));

    const parsedPreview = await this.importerService.previewImport({
      format: payload.format,
      content: payload.content,
      sourceName: payload.sourceName ?? undefined,
      sourceUrl: payload.sourceUrl ?? undefined,
      licenseStatus: payload.licenseStatus ?? 'unknown',
    });

    const startIdx = Math.max(0, Number(cursors.cursorIndex ?? 0));
    const chunkSize = Math.min(Math.max(options?.batchSize ?? cursors.batchSize ?? 50, 1), 250);
    const endIdx = Math.min(parsedPreview.items.length, startIdx + chunkSize);
    const slice = parsedPreview.items.slice(startIdx, endIdx);

    const modRows = await this.db.select().from(modules).all();
    const moduleByCode = new Map(modRows.map((m) => [m.code.toUpperCase(), m]));
    const chapRows = await this.db.select().from(chapters).all();
    const chapterMap = new Map(chapRows.map((c) => [`${c.moduleId}:${c.slug.toLowerCase()}`, c]));
    const nowIso = this.nowProvider().toISOString();

    let importedInChunk = 0;
    let duplicatesInChunk = 0;
    let invalidInChunk = 0;

    await this.conn.runWriteTransaction(async (tx) => {
      for (const item of slice) {
        const rowKey = `row-${item.rowIndex}`;
        if (completedFileIds.has(rowKey)) {
          continue;
        }

        if (item.status === 'invalid' || !item.moduleCode || !item.contentHash || !item.options || !item.stem || !item.questionType) {
          invalidInChunk += 1;
          completedFileIds.add(rowKey);
          continue;
        }

        const mod = moduleByCode.get(item.moduleCode.toUpperCase());
        if (!mod) {
          invalidInChunk += 1;
          completedFileIds.add(rowKey);
          continue;
        }

        const existingQ = await tx
          .select({ id: questions.id })
          .from(questions)
          .where(eq(questions.contentHash, item.contentHash))
          .get();

        if (item.status === 'duplicate' || existingQ) {
          duplicatesInChunk += 1;
          completedFileIds.add(rowKey);
          continue;
        }

        const chapterId = item.chapterSlug
          ? chapterMap.get(`${mod.id}:${item.chapterSlug.toLowerCase()}`)?.id ?? null
          : null;
        const questionId = `q-${crypto.randomUUID()}`;

        // Never auto-publish imported questions
        await tx
          .insert(questions)
          .values({
            id: questionId,
            moduleId: mod.id,
            chapterId,
            questionType: item.questionType,
            scoringMode: item.questionType === 'QCS' ? 'strict' : item.scoringMode ?? 'strict',
            language: item.language ?? 'fr',
            stem: item.stem,
            explanation: '',
            difficulty: item.difficulty ?? 3,
            sourceDocumentId: cursors.documentId ?? payload.documentId ?? null,
            sourcePage: item.sourcePage ?? null,
            sourceQuestionRef:
              item.sourceQuestionRef ?? `import:${payload.format}:row-${item.rowIndex}`,
            contentHash: item.contentHash,
            status: 'in_review',
            version: 1,
            verifiedBy: null,
            verifiedAt: null,
            createdBy: actorId,
          })
          .run();

        for (const [idx, opt] of item.options.entries()) {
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

        if (cursors.ingestionJobId) {
          await tx
            .insert(ingestionItems)
            .values({
              id: `ingi-${crypto.randomUUID()}`,
              jobId: cursors.ingestionJobId,
              documentId: cursors.documentId ?? payload.documentId ?? null,
              rawPayloadJson: JSON.stringify({
                rowIndex: item.rowIndex,
                questionId,
                contentHash: item.contentHash,
              }),
              reviewStatus: 'pending',
            })
            .run();
        }

        completedFileIds.add(rowKey);
        processedDocs.add(questionId);
        importedInChunk += 1;
      }

      const isCompleted = endIdx >= parsedPreview.items.length;
      const nextImported = (counters.importedCount ?? 0) + importedInChunk;
      const nextDuplicates = (counters.skippedDuplicates ?? 0) + duplicatesInChunk;
      const nextInvalid = (counters.invalidSkipped ?? 0) + invalidInChunk;

      if (cursors.ingestionJobId) {
        await tx
          .update(ingestionJobs)
          .set({
            status: isCompleted ? 'completed' : 'running',
            currentPhase: isCompleted ? 'completed' : 'bulk_import_chunk',
            processedCount: endIdx,
            totalCount: parsedPreview.items.length,
            cursorIndex: endIdx,
            lastCheckpointAt: nowIso,
            updatedAt: nowIso,
            completedAt: isCompleted ? nowIso : null,
          })
          .where(eq(ingestionJobs.id, cursors.ingestionJobId))
          .run();
      }

      if (isCompleted) {
        await tx
          .insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'workflow_job.bulk_import_completed',
            targetType: 'workflow_job',
            targetId: jobId,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                importedCount: nextImported,
                skippedDuplicates: nextDuplicates,
                invalidSkipped: nextInvalid,
              })
            ),
          })
          .run();
      }
    });

    const isCompleted = endIdx >= parsedPreview.items.length;
    await this.saveCheckpoint(jobId, {
      status: isCompleted ? 'completed' : 'running',
      currentPhase: isCompleted ? 'completed' : 'bulk_import_chunk',
      currentFilePath: `Row ${endIdx}/${parsedPreview.items.length}`,
      completedFileIds: Array.from(completedFileIds),
      processedDocumentIds: Array.from(processedDocs),
      paginationCursors: {
        ...cursors,
        cursorIndex: endIdx,
        batchSize: chunkSize,
      },
      progressCounters: {
        totalRows: parsedPreview.items.length,
        processedRows: endIdx,
        importedCount: (counters.importedCount ?? 0) + importedInChunk,
        skippedDuplicates: (counters.skippedDuplicates ?? 0) + duplicatesInChunk,
        invalidSkipped: (counters.invalidSkipped ?? 0) + invalidInChunk,
      },
      completedAt: isCompleted ? nowIso : null,
    });

    return this.getJobDetail(jobId);
  }

  // ==========================================================================
  // CHUNKED DOCUMENT EXTRACTION & FUTURE AI PROCESSING WORKFLOWS
  // ==========================================================================

  async startDocumentExtractionJob(
    actorId: string,
    documentIds: string[]
  ): Promise<WorkflowJobDetailDto> {
    const uniqueDocIds = Array.from(new Set(documentIds.filter(Boolean)));
    const detail = await this.createJob({
      jobType: 'document_extraction',
      linkedEntityType: 'documents',
      linkedEntityId: uniqueDocIds[0] ?? null,
      status: 'running',
      currentPhase: 'document_extraction',
      progressCounters: {
        totalDocuments: uniqueDocIds.length,
        processedDocuments: 0,
        extractedPages: 0,
      },
      paginationCursors: { cursorIndex: 0 },
      payload: { documentIds: uniqueDocIds },
      createdBy: actorId,
    });

    await this.saveCheckpoint(detail.job.id, {
      pendingFileQueue: uniqueDocIds,
      currentPhase: 'document_extraction',
    });

    return this.getJobDetail(detail.job.id);
  }

  async stepDocumentExtractionJob(
    actorId: string,
    jobId: string,
    options?: { batchSize?: number }
  ): Promise<WorkflowJobDetailDto> {
    const jobRow = await this.db.select().from(workflowJobs).where(eq(workflowJobs.id, jobId)).get();
    if (!jobRow || jobRow.jobType !== 'document_extraction') {
      throw new DurableJobError('Document extraction job not found', 404, 'JOB_NOT_FOUND');
    }
    if (jobRow.status === 'completed' || jobRow.status === 'cancelled') {
      return this.getJobDetail(jobId);
    }

    const pendingQueue = safeParseJson<string[]>(jobRow.pendingFileQueueJson, []);
    const processedSet = new Set(safeParseJson<string[]>(jobRow.processedDocumentIdsJson, []));
    const extractionResults = safeParseJson<Record<string, unknown>>(
      jobRow.extractionResultsJson,
      {}
    );
    const counters = safeParseJson<Record<string, number>>(jobRow.progressCountersJson, {});
    const batchSize = Math.min(Math.max(options?.batchSize ?? 10, 1), 50);

    const remaining: string[] = [];
    const batchIds: string[] = [];
    for (const docId of pendingQueue) {
      if (processedSet.has(docId)) continue;
      if (batchIds.length < batchSize) {
        batchIds.push(docId);
      } else {
        remaining.push(docId);
      }
    }

    let pagesCountIncrement = 0;
    let lastTitle = jobRow.currentFilePath;
    for (const docId of batchIds) {
      const doc = await this.db.select().from(documents).where(eq(documents.id, docId)).get();
      if (doc) {
        const pages = await this.db
          .select({ pageNumber: documentPages.pageNumber, textLen: documentPages.extractedText })
          .from(documentPages)
          .where(eq(documentPages.documentId, docId))
          .all();
        const totalChars = pages.reduce((acc, p) => acc + p.textLen.length, 0);
        extractionResults[docId] = {
          title: doc.title,
          pagesCount: pages.length,
          extractedCharacters: totalChars,
          status: pages.length > 0 ? 'extracted' : 'metadata_only',
        };
        pagesCountIncrement += pages.length;
        lastTitle = doc.title;
      }
      processedSet.add(docId);
    }

    const isCompleted = remaining.length === 0;
    const nowIso = this.nowProvider().toISOString();
    await this.saveCheckpoint(jobId, {
      status: isCompleted ? 'completed' : 'running',
      currentPhase: isCompleted ? 'completed' : 'document_extraction',
      currentFilePath: lastTitle,
      pendingFileQueue: remaining,
      processedDocumentIds: Array.from(processedSet),
      extractionResults,
      progressCounters: {
        ...counters,
        processedDocuments: processedSet.size,
        extractedPages: (counters.extractedPages ?? 0) + pagesCountIncrement,
      },
      completedAt: isCompleted ? nowIso : null,
    });

    if (isCompleted) {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'workflow_job.document_extraction_completed',
          targetType: 'workflow_job',
          targetId: jobId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({ processedDocuments: processedSet.size })
          ),
        })
        .run();
    }

    return this.getJobDetail(jobId);
  }

  async startAiProcessingJob(
    actorId: string,
    itemIds: string[]
  ): Promise<WorkflowJobDetailDto> {
    const uniqueItems = Array.from(new Set(itemIds.filter(Boolean)));
    const detail = await this.createJob({
      jobType: 'ai_processing',
      linkedEntityType: 'ai_batch',
      linkedEntityId: uniqueItems[0] ?? null,
      status: this.aiProvider.enabled ? 'running' : 'paused',
      currentPhase: this.aiProvider.enabled ? 'ai_processing' : 'paused_ai_disabled',
      progressCounters: {
        totalItems: uniqueItems.length,
        processedItems: 0,
      },
      payload: { itemIds: uniqueItems },
      createdBy: actorId,
    });

    await this.saveCheckpoint(detail.job.id, {
      pendingFileQueue: uniqueItems,
      pauseReason: this.aiProvider.enabled ? null : 'ai_provider_disabled',
      errorMessage: this.aiProvider.enabled
        ? null
        : 'AIProvider is disabled in current platform phase; queued safely for future execution.',
    });

    return this.getJobDetail(detail.job.id);
  }

  async getJobsHealthSummary() {
    const all = await this.db.select().from(workflowJobs).all();
    const counts = {
      total: all.length,
      queued: 0,
      running: 0,
      paused: 0,
      completed: 0,
      cancelled: 0,
      failed: 0,
    };
    let pausedForRestartCount = 0;
    let pausedForOauthCount = 0;

    for (const j of all) {
      if (j.status in counts) {
        counts[j.status as keyof typeof counts] += 1;
      }
      if (j.status === 'paused' && j.pauseReason === 'server_restart') {
        pausedForRestartCount += 1;
      }
      if (j.status === 'paused' && j.pauseReason === 'oauth_expired') {
        pausedForOauthCount += 1;
      }
    }

    return {
      unboundedDurationEnabled: true,
      maxDurationMsDefault: null as number | null,
      counts,
      pausedForRestartCount,
      pausedForOauthCount,
    };
  }
}
