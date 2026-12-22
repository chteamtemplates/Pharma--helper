import crypto from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  analyzeExtractedDocumentText,
  buildCurriculumInventoryComparison,
  DEFAULT_YEAR2_DRIVE_FOLDER_URL,
  extractDriveFolderId,
  inferHierarchyFromPath,
  slugifyIdentifier,
  type CurriculumDiscoveryInventory,
  type DiscoveredFileEvidence,
  type DriveInspectionStatus,
  type DriveResourceCategory,
  type ExistingDbModuleSnapshot,
} from '../../lib/driveDiscoveryHelpers';
import type { AppDatabase, DatabaseConnection } from '../db/client';
import {
  auditLog,
  chapters,
  driveDiscoveryItems,
  driveDiscoveryScans,
  modules,
  workflowJobCheckpoints,
  workflowJobs,
} from '../db/schema';
import {
  CurriculumImportService,
  type CurriculumImportApplyResult,
  type CurriculumImportPreviewResult,
} from './curriculum-import-service';
import {
  DurableJobService,
  type WorkflowCheckpointDto,
  type WorkflowErrorRetryRecord,
} from './durable-job-service';
import {
  getGoogleWorkspaceExportTarget,
  isInspectableDriveMimeType,
  MAX_INSPECTED_FILE_BYTES,
  parseDriveDocumentBuffer,
} from './drive-document-parser';

export type DriveApiFetch = (
  input: string | URL,
  init?: RequestInit
) => Promise<Response>;

export type DriveScanStatus = 'running' | 'paused' | 'cancelled' | 'completed' | 'failed';

export interface DrivePreflightDiagnostics {
  correlationId: string;
  expressJsonExecuted: boolean;
  jsonBodyParsed: boolean;
  contentTypeReceived: string | null;
  tokenReceived: boolean;
  tokenSource: 'body' | 'header_neutral' | 'header_legacy' | 'none';
  tokenAcceptedByValidation: boolean;
  driveReadonlyScopeChecked: boolean;
  hasDriveReadonlyScope: boolean | null;
  googleApiAttempted: 'none' | 'tokeninfo' | 'drive_about' | 'drive_folder';
  googleApiHttpStatus: number | null;
  googleErrorReason: string | null;
  googleErrorMessage: string | null;
  failedStage:
    | 'none'
    | 'server_body_not_parsed'
    | 'server_token_missing'
    | 'server_token_invalid_format'
    | 'server_invalid_folder_url'
    | 'google_token_insufficient_scope'
    | 'google_drive_api_about'
    | 'google_drive_api_folder'
    | 'server_network_error';
}

export interface DrivePreflightRequestMeta {
  correlationId?: string;
  expressJsonExecuted?: boolean;
  jsonBodyParsed?: boolean;
  contentTypeReceived?: string | null;
  tokenSource?: 'body' | 'header_neutral' | 'header_legacy' | 'none';
}

export interface DrivePreflightResult {
  ok: boolean;
  folderId: string | null;
  folderUrl: string;
  folderName: string | null;
  connectedGoogleEmail: string | null;
  apiEnabled: boolean;
  folderAccessible: boolean;
  blockerCode:
    | 'NONE'
    | 'TOKEN_MISSING_OR_EXPIRED'
    | 'INVALID_FOLDER_URL'
    | 'DRIVE_API_DISABLED'
    | 'INSUFFICIENT_SCOPE'
    | 'FOLDER_NOT_FOUND_OR_NO_ACCESS'
    | 'NOT_A_FOLDER'
    | 'GOOGLE_API_ERROR'
    | 'NETWORK_ERROR';
  message: string;
  googleHttpStatus?: number | null;
  googleErrorReason?: string | null;
  googleErrorMessage?: string | null;
  diagnostics?: DrivePreflightDiagnostics;
}

export interface DriveItemReviewDecision {
  status: 'unreviewed' | 'confirmed' | 'ignored' | 'needs_ocr';
  note?: string;
}

export interface DriveManualReviewDecisions {
  universityId?: string | null;
  sourceReference?: string;
  semesterOverrides?: Record<string, 1 | 2>;
  itemReviews?: Record<string, DriveItemReviewDecision>;
}

export interface DriveDiscoveryScanSummaryDto {
  id: string;
  jobId: string | null;
  rootFolderId: string;
  rootFolderUrl: string;
  rootFolderName: string;
  studyYear: number;
  connectedGoogleEmail: string | null;
  status: DriveScanStatus;
  currentPhase: string;
  pauseReason: string | null;
  currentPath: string;
  foldersScannedCount: number;
  pendingFoldersCount: number;
  completedFoldersCount: number;
  completedFilesCount: number;
  pendingFilesCount: number;
  filesDiscoveredCount: number;
  filesInspectedCount: number;
  filesUnreadableCount: number;
  retryCount: number;
  lastCheckpointSeq: number;
  lastSuccessfulCheckpointAt: string | null;
  maxDurationMs: null;
  manualReviewDecisions: DriveManualReviewDecisions;
  apiStatusNote: string;
  errorMessage: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface DriveDiscoveryScanDetailDto {
  scan: DriveDiscoveryScanSummaryDto;
  inventory: CurriculumDiscoveryInventory | null;
  errorRetryRecords?: WorkflowErrorRetryRecord[];
  checkpoints?: WorkflowCheckpointDto[];
}

export interface StagedImportBuildResult {
  preview: CurriculumImportPreviewResult;
  payloadJson: string;
  sourceReference: string;
  sourceUrl: string;
  includedModulesCount: number;
  skippedNeedsSemesterModules: Array<{
    normalizedKey: string;
    moduleName: string;
    promos: string[];
    chaptersCount: number;
  }>;
  skippedDuplicateOfficialModules: string[];
}

interface PendingFolderNode {
  folderId: string;
  pathSegments: string[];
  depth: number;
  pageToken: string | null;
}

interface GoogleDriveFileNode {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  capabilities?: {
    canListChildren?: boolean;
    canDownload?: boolean;
  };
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
}

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const MAX_TRAVERSAL_DEPTH = 12;

export class DriveDiscoveryError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'DRIVE_DISCOVERY_ERROR'
  ) {
    super(message);
  }
}

const startScanSchema = z.object({
  folderUrl: z.string().trim().min(1).max(600).default(DEFAULT_YEAR2_DRIVE_FOLDER_URL),
  studyYear: z.coerce.number().int().min(1).max(6).default(2),
});

const stepScanSchema = z.object({
  maxFolderPages: z.coerce.number().int().min(1).max(20).default(6),
  maxFileInspections: z.coerce.number().int().min(0).max(20).default(8),
});

const manualReviewDecisionsSchema = z.object({
  universityId: z.string().trim().min(1).nullable().optional(),
  sourceReference: z.string().trim().max(500).optional(),
  semesterOverrides: z.record(z.string(), z.union([z.literal(1), z.literal(2)])).optional(),
  itemReviews: z
    .record(
      z.string(),
      z.object({
        status: z.enum(['unreviewed', 'confirmed', 'ignored', 'needs_ocr']),
        note: z.string().trim().max(500).optional(),
      })
    )
    .optional(),
});

const stageImportOptionsSchema = z.object({
  universityId: z.string().trim().min(1).nullable().optional(),
  semesterOverrides: z.record(z.string(), z.union([z.literal(1), z.literal(2)])).optional(),
  selectedModuleKeys: z.array(z.string().trim().min(1)).optional(),
  sourceReference: z.string().trim().max(500).optional(),
});

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function sanitizeGoogleToken(rawToken: string | undefined | null): string | null {
  if (!rawToken) return null;
  const trimmed = rawToken.trim().replace(/^Bearer\s+/i, '').trim();
  if (trimmed.length < 16 || trimmed.length > 4096) return null;
  if (/[\r\n]/.test(trimmed)) return null;
  return trimmed;
}

async function parseGoogleErrorPayload(res: Response): Promise<{
  reason: string;
  statusText: string;
  message: string;
}> {
  const rawText = await res.text().catch(() => '');
  if (!rawText) {
    return { reason: '', statusText: '', message: `HTTP ${res.status}` };
  }
  try {
    const data = JSON.parse(rawText) as {
      error?: {
        status?: string;
        message?: string;
        errors?: Array<{ reason?: string; message?: string }>;
        details?: Array<{ reason?: string; '@type'?: string }>;
      };
    };
    const detailReason = data?.error?.details?.find((d) => typeof d.reason === 'string')?.reason ?? '';
    const errReason = data?.error?.errors?.[0]?.reason ?? '';
    const reason = detailReason || errReason || data?.error?.status || '';
    const statusText = data?.error?.status ?? '';
    const message =
      data?.error?.message ?? data?.error?.errors?.[0]?.message ?? `HTTP ${res.status}`;
    return { reason, statusText, message };
  } catch {
    return {
      reason: '',
      statusText: '',
      message: rawText.slice(0, 300),
    };
  }
}

function formatGoogleErrorDetail(status: number, reason: string, message: string): string {
  const meta = reason ? `${status} ${reason}` : `${status}`;
  return `Google Drive API (${meta}): ${message}`;
}

function classifyGoogleApiError(
  status: number,
  reason: string,
  message: string,
  statusText = ''
): {
  blockerCode: DrivePreflightResult['blockerCode'];
  friendlyMessage: string;
} {
  const detail = formatGoogleErrorDetail(status, reason, message);

  if (
    reason === 'accessNotConfigured' ||
    reason === 'SERVICE_DISABLED' ||
    /drive\.googleapis\.com|API has not been used|not enabled/i.test(message)
  ) {
    return {
      blockerCode: 'DRIVE_API_DISABLED',
      friendlyMessage: `${detail}. Enable Google Drive API (drive.googleapis.com) in Google Cloud Console and retry.`,
    };
  }
  if (
    reason === 'insufficientPermissions' ||
    reason === 'insufficientScopes' ||
    reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' ||
    /insufficient.*(permission|scope)/i.test(message)
  ) {
    return {
      blockerCode: 'INSUFFICIENT_SCOPE',
      friendlyMessage: `${detail}. Connected Google token lacks read-only Google Drive permission (drive.readonly). Reconnect and approve read-only Drive access.`,
    };
  }
  if (status === 401) {
    const isCredentialExpiryOrAuth =
      reason === 'authError' ||
      statusText === 'UNAUTHENTICATED' ||
      /invalid authentication credentials|invalid credentials|expired|unauthenticated|revoked/i.test(
        message
      );
    if (isCredentialExpiryOrAuth) {
      return {
        blockerCode: 'TOKEN_MISSING_OR_EXPIRED',
        friendlyMessage: `${detail}. Reconnect Google Drive to acquire a fresh OAuth access token.`,
      };
    }
    return {
      blockerCode: 'GOOGLE_API_ERROR',
      friendlyMessage: detail,
    };
  }
  if (status === 403 || status === 404) {
    return {
      blockerCode: 'FOLDER_NOT_FOUND_OR_NO_ACCESS',
      friendlyMessage: `${detail}. Ensure the connected Google account has Viewer access to the target folder.`,
    };
  }
  return {
    blockerCode: 'GOOGLE_API_ERROR',
    friendlyMessage: detail,
  };
}

export class DriveDiscoveryService {
  private readonly db: AppDatabase;
  private readonly driveFetch: DriveApiFetch;
  private readonly nowProvider: () => Date;
  private readonly retryDelayMs: number;
  private readonly curriculumImportService: CurriculumImportService;
  private readonly durableJobService: DurableJobService;

  constructor(
    private readonly conn: DatabaseConnection,
    options?: {
      driveFetch?: DriveApiFetch;
      nowProvider?: () => Date;
      retryDelayMs?: number;
    }
  ) {
    this.db = conn.db;
    this.driveFetch = options?.driveFetch ?? ((input, init) => fetch(input, init));
    this.nowProvider = options?.nowProvider ?? (() => new Date());
    this.retryDelayMs = options?.retryDelayMs ?? 250;
    this.curriculumImportService = new CurriculumImportService(conn);
    this.durableJobService = new DurableJobService(conn, {
      nowProvider: this.nowProvider,
    });
  }

  private async fetchDriveJson(url: string, googleToken: string): Promise<Response> {
    return this.driveFetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${googleToken}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
  }

  private async fetchDriveBinary(url: string, googleToken: string): Promise<Response> {
    return this.driveFetch(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${googleToken}`,
      },
      signal: AbortSignal.timeout(20_000),
    });
  }

  private async fetchDriveWithBoundedRetry(params: {
    url: string;
    token: string;
    mode: 'json' | 'binary';
    phase: string;
    targetId: string | null;
    targetPath: string;
    retryRecords: WorkflowErrorRetryRecord[];
    maxRetries?: number;
  }): Promise<{ response: Response | null; networkError: Error | null }> {
    const maxRetries = params.maxRetries ?? 2;
    let attempt = 0;

    while (true) {
      attempt += 1;
      try {
        const res =
          params.mode === 'json'
            ? await this.fetchDriveJson(params.url, params.token)
            : await this.fetchDriveBinary(params.url, params.token);

        if (isRetryableHttpStatus(res.status) && attempt <= maxRetries) {
          params.retryRecords.push({
            at: this.nowProvider().toISOString(),
            phase: params.phase,
            targetId: params.targetId,
            targetPath: params.targetPath,
            httpStatus: res.status,
            code: res.status === 429 ? 'RATE_LIMITED' : 'TRANSIENT_HTTP_ERROR',
            attempt,
            message: `Google API returned transient HTTP ${res.status}; retrying (attempt ${attempt}/${maxRetries}).`,
            willRetry: true,
          });
          if (this.retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
          }
          continue;
        }

        if (isRetryableHttpStatus(res.status)) {
          params.retryRecords.push({
            at: this.nowProvider().toISOString(),
            phase: params.phase,
            targetId: params.targetId,
            targetPath: params.targetPath,
            httpStatus: res.status,
            code: res.status === 429 ? 'RATE_LIMITED' : 'TRANSIENT_HTTP_ERROR',
            attempt,
            message: `Google API returned HTTP ${res.status} after ${attempt} attempt(s).`,
            willRetry: false,
          });
        }
        return { response: res, networkError: null };
      } catch (err) {
        const errorObj = err instanceof Error ? err : new Error('Network error');
        const willRetry = attempt <= maxRetries;
        params.retryRecords.push({
          at: this.nowProvider().toISOString(),
          phase: params.phase,
          targetId: params.targetId,
          targetPath: params.targetPath,
          httpStatus: null,
          code: 'NETWORK_OR_TIMEOUT_ERROR',
          attempt,
          message: errorObj.message,
          willRetry,
        });
        if (willRetry) {
          if (this.retryDelayMs > 0) {
            await new Promise((r) => setTimeout(r, this.retryDelayMs * attempt));
          }
          continue;
        }
        return { response: null, networkError: errorObj };
      }
    }
  }

  private async inspectTokenReadonlyScopeSafely(
    googleToken: string
  ): Promise<{ checked: boolean; hasDriveReadonlyScope: boolean | null }> {
    try {
      const res = await this.driveFetch('https://oauth2.googleapis.com/tokeninfo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: new URLSearchParams({ access_token: googleToken }).toString(),
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        return { checked: false, hasDriveReadonlyScope: null };
      }
      const data = (await res.json()) as { scope?: unknown };
      if (typeof data.scope === 'string') {
        const scopes = data.scope.split(/\s+/).filter(Boolean);
        return {
          checked: true,
          hasDriveReadonlyScope:
            scopes.includes('https://www.googleapis.com/auth/drive.readonly') ||
            scopes.includes('https://www.googleapis.com/auth/drive'),
        };
      }
      return { checked: false, hasDriveReadonlyScope: null };
    } catch {
      return { checked: false, hasDriveReadonlyScope: null };
    }
  }

  async checkPreflight(
    rawToken: string | undefined,
    folderUrlInput?: string,
    requestMeta?: DrivePreflightRequestMeta
  ): Promise<DrivePreflightResult> {
    const tokenReceived = Boolean(rawToken && rawToken.trim().length > 0);
    const baseDiagnostics: DrivePreflightDiagnostics = {
      correlationId: requestMeta?.correlationId || `srv-${crypto.randomUUID().slice(0, 12)}`,
      expressJsonExecuted: requestMeta?.expressJsonExecuted ?? true,
      jsonBodyParsed: requestMeta?.jsonBodyParsed ?? true,
      contentTypeReceived: requestMeta?.contentTypeReceived ?? null,
      tokenReceived,
      tokenSource:
        requestMeta?.tokenSource ?? (tokenReceived ? 'header_legacy' : 'none'),
      tokenAcceptedByValidation: false,
      driveReadonlyScopeChecked: false,
      hasDriveReadonlyScope: null,
      googleApiAttempted: 'none',
      googleApiHttpStatus: null,
      googleErrorReason: null,
      googleErrorMessage: null,
      failedStage: 'none',
    };

    const folderUrl = (folderUrlInput || DEFAULT_YEAR2_DRIVE_FOLDER_URL).trim();
    const folderId = extractDriveFolderId(folderUrl);
    if (!folderId) {
      return {
        ok: false,
        folderId: null,
        folderUrl,
        folderName: null,
        connectedGoogleEmail: null,
        apiEnabled: true,
        folderAccessible: false,
        blockerCode: 'INVALID_FOLDER_URL',
        message: 'Invalid Google Drive folder URL. Use https://drive.google.com/drive/folders/<FOLDER_ID>.',
        diagnostics: {
          ...baseDiagnostics,
          failedStage: 'server_invalid_folder_url',
        },
      };
    }

    if (requestMeta && !requestMeta.jsonBodyParsed && !tokenReceived) {
      return {
        ok: false,
        folderId,
        folderUrl,
        folderName: null,
        connectedGoogleEmail: null,
        apiEnabled: false,
        folderAccessible: false,
        blockerCode: 'TOKEN_MISSING_OR_EXPIRED',
        message: 'Server failed to parse JSON request body and no Google Drive OAuth token was received.',
        googleHttpStatus: null,
        googleErrorReason: null,
        googleErrorMessage: null,
        diagnostics: {
          ...baseDiagnostics,
          failedStage: 'server_body_not_parsed',
        },
      };
    }

    const token = sanitizeGoogleToken(rawToken);
    if (!token) {
      return {
        ok: false,
        folderId,
        folderUrl,
        folderName: null,
        connectedGoogleEmail: null,
        apiEnabled: false,
        folderAccessible: false,
        blockerCode: 'TOKEN_MISSING_OR_EXPIRED',
        message: rawToken
          ? 'Provided Google Drive OAuth token has an invalid format. Reconnect Google Drive.'
          : 'No Google Drive OAuth access token was received by the preflight handler. Connect Google Drive and wait for authorization to complete.',
        googleHttpStatus: null,
        googleErrorReason: null,
        googleErrorMessage: null,
        diagnostics: {
          ...baseDiagnostics,
          tokenAcceptedByValidation: false,
          failedStage: tokenReceived ? 'server_token_invalid_format' : 'server_token_missing',
        },
      };
    }

    baseDiagnostics.tokenAcceptedByValidation = true;

    let connectedGoogleEmail: string | null = null;
    try {
      baseDiagnostics.googleApiAttempted = 'drive_about';
      const aboutRes = await this.fetchDriveJson(
        'https://www.googleapis.com/drive/v3/about?fields=user(displayName,emailAddress)',
        token
      );
      if (!aboutRes.ok) {
        const parsedErr = await parseGoogleErrorPayload(aboutRes);
        const classified = classifyGoogleApiError(
          aboutRes.status,
          parsedErr.reason,
          parsedErr.message,
          parsedErr.statusText
        );
        const scopeInfo =
          aboutRes.status === 401 || aboutRes.status === 403
            ? await this.inspectTokenReadonlyScopeSafely(token)
            : { checked: false, hasDriveReadonlyScope: null };

        const finalBlocker =
          scopeInfo.checked && scopeInfo.hasDriveReadonlyScope === false
            ? 'INSUFFICIENT_SCOPE'
            : classified.blockerCode;
        const failedStage: DrivePreflightDiagnostics['failedStage'] =
          finalBlocker === 'INSUFFICIENT_SCOPE'
            ? 'google_token_insufficient_scope'
            : 'google_drive_api_about';

        return {
          ok: false,
          folderId,
          folderUrl,
          folderName: null,
          connectedGoogleEmail: null,
          apiEnabled: finalBlocker !== 'DRIVE_API_DISABLED',
          folderAccessible: false,
          blockerCode: finalBlocker,
          message:
            finalBlocker === 'INSUFFICIENT_SCOPE' && classified.blockerCode !== 'INSUFFICIENT_SCOPE'
              ? `${classified.friendlyMessage} Token does not include the required drive.readonly scope.`
              : classified.friendlyMessage,
          googleHttpStatus: aboutRes.status,
          googleErrorReason: parsedErr.reason || null,
          googleErrorMessage: parsedErr.message,
          diagnostics: {
            ...baseDiagnostics,
            driveReadonlyScopeChecked: scopeInfo.checked,
            hasDriveReadonlyScope: scopeInfo.hasDriveReadonlyScope,
            googleApiAttempted: 'drive_about',
            googleApiHttpStatus: aboutRes.status,
            googleErrorReason: parsedErr.reason || null,
            googleErrorMessage: parsedErr.message,
            failedStage,
          },
        };
      }
      const aboutJson = (await aboutRes.json()) as {
        user?: { displayName?: string; emailAddress?: string };
      };
      connectedGoogleEmail = aboutJson.user?.emailAddress ?? aboutJson.user?.displayName ?? null;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error';
      return {
        ok: false,
        folderId,
        folderUrl,
        folderName: null,
        connectedGoogleEmail: null,
        apiEnabled: false,
        folderAccessible: false,
        blockerCode: 'NETWORK_ERROR',
        message: `Unable to reach Google Drive API: ${errMsg}`,
        googleHttpStatus: null,
        googleErrorReason: null,
        googleErrorMessage: errMsg,
        diagnostics: {
          ...baseDiagnostics,
          googleApiAttempted: 'drive_about',
          googleErrorMessage: errMsg,
          failedStage: 'server_network_error',
        },
      };
    }

    try {
      baseDiagnostics.googleApiAttempted = 'drive_folder';
      const folderMetaUrl =
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(folderId)}` +
        '?fields=id,name,mimeType,capabilities(canListChildren,canDownload),shortcutDetails(targetId,targetMimeType),driveId&supportsAllDrives=true';
      const folderRes = await this.fetchDriveJson(folderMetaUrl, token);
      if (!folderRes.ok) {
        const parsedErr = await parseGoogleErrorPayload(folderRes);
        const classified = classifyGoogleApiError(
          folderRes.status,
          parsedErr.reason,
          parsedErr.message,
          parsedErr.statusText
        );
        const scopeInfo =
          folderRes.status === 401 || folderRes.status === 403
            ? await this.inspectTokenReadonlyScopeSafely(token)
            : { checked: true, hasDriveReadonlyScope: true };

        const finalBlocker =
          scopeInfo.checked && scopeInfo.hasDriveReadonlyScope === false
            ? 'INSUFFICIENT_SCOPE'
            : classified.blockerCode;

        return {
          ok: false,
          folderId,
          folderUrl,
          folderName: null,
          connectedGoogleEmail,
          apiEnabled: finalBlocker !== 'DRIVE_API_DISABLED',
          folderAccessible: false,
          blockerCode: finalBlocker,
          message: classified.friendlyMessage,
          googleHttpStatus: folderRes.status,
          googleErrorReason: parsedErr.reason || null,
          googleErrorMessage: parsedErr.message,
          diagnostics: {
            ...baseDiagnostics,
            driveReadonlyScopeChecked: scopeInfo.checked,
            hasDriveReadonlyScope: scopeInfo.hasDriveReadonlyScope,
            googleApiAttempted: 'drive_folder',
            googleApiHttpStatus: folderRes.status,
            googleErrorReason: parsedErr.reason || null,
            googleErrorMessage: parsedErr.message,
            failedStage:
              finalBlocker === 'INSUFFICIENT_SCOPE'
                ? 'google_token_insufficient_scope'
                : 'google_drive_api_folder',
          },
        };
      }

      const meta = (await folderRes.json()) as GoogleDriveFileNode;
      const effectiveMime =
        meta.mimeType === DRIVE_SHORTCUT_MIME && meta.shortcutDetails?.targetMimeType
          ? meta.shortcutDetails.targetMimeType
          : meta.mimeType;
      const effectiveId =
        meta.mimeType === DRIVE_SHORTCUT_MIME && meta.shortcutDetails?.targetId
          ? meta.shortcutDetails.targetId
          : meta.id;

      if (effectiveMime !== DRIVE_FOLDER_MIME) {
        return {
          ok: false,
          folderId: effectiveId,
          folderUrl,
          folderName: meta.name ?? null,
          connectedGoogleEmail,
          apiEnabled: true,
          folderAccessible: false,
          blockerCode: 'NOT_A_FOLDER',
          message: `"${meta.name}" is not a Google Drive folder (${effectiveMime}).`,
          googleHttpStatus: folderRes.status,
          diagnostics: {
            ...baseDiagnostics,
            driveReadonlyScopeChecked: true,
            hasDriveReadonlyScope: true,
            googleApiAttempted: 'drive_folder',
            googleApiHttpStatus: folderRes.status,
            failedStage: 'google_drive_api_folder',
          },
        };
      }

      return {
        ok: true,
        folderId: effectiveId,
        folderUrl: `https://drive.google.com/drive/folders/${effectiveId}`,
        folderName: meta.name || `Year Folder`,
        connectedGoogleEmail,
        apiEnabled: true,
        folderAccessible: true,
        blockerCode: 'NONE',
        message: `Google Drive API ready. Connected account has read access to "${meta.name}".`,
        googleHttpStatus: folderRes.status,
        diagnostics: {
          ...baseDiagnostics,
          driveReadonlyScopeChecked: true,
          hasDriveReadonlyScope: true,
          googleApiAttempted: 'drive_folder',
          googleApiHttpStatus: folderRes.status,
          failedStage: 'none',
        },
      };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Network error';
      return {
        ok: false,
        folderId,
        folderUrl,
        folderName: null,
        connectedGoogleEmail,
        apiEnabled: true,
        folderAccessible: false,
        blockerCode: 'NETWORK_ERROR',
        message: `Failed to verify target folder: ${errMsg}`,
        googleHttpStatus: null,
        googleErrorMessage: errMsg,
        diagnostics: {
          ...baseDiagnostics,
          googleApiAttempted: 'drive_folder',
          googleErrorMessage: errMsg,
          failedStage: 'server_network_error',
        },
      };
    }
  }

  async startScan(
    actorId: string,
    rawToken: string | undefined,
    input: unknown
  ): Promise<DriveDiscoveryScanDetailDto> {
    const parsed = startScanSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new DriveDiscoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid scan parameters',
        400,
        'VALIDATION_ERROR'
      );
    }

    const preflight = await this.checkPreflight(rawToken, parsed.data.folderUrl);
    if (!preflight.ok || !preflight.folderId) {
      const status =
        preflight.blockerCode === 'TOKEN_MISSING_OR_EXPIRED'
          ? 401
          : preflight.blockerCode === 'DRIVE_API_DISABLED' ||
              preflight.blockerCode === 'INSUFFICIENT_SCOPE' ||
              preflight.blockerCode === 'FOLDER_NOT_FOUND_OR_NO_ACCESS'
            ? 403
            : 400;
      throw new DriveDiscoveryError(preflight.message, status, preflight.blockerCode);
    }

    const scanId = `dscan-${crypto.randomUUID().slice(0, 12)}`;
    const jobId = `wjob-${scanId}`;
    const nowIso = this.nowProvider().toISOString();
    const rootName = preflight.folderName || `Année ${parsed.data.studyYear}`;
    const initialQueue: PendingFolderNode[] = [
      {
        folderId: preflight.folderId,
        pathSegments: [rootName],
        depth: 0,
        pageToken: null,
      },
    ];
    const paginationCursors = {
      activeFolderId: preflight.folderId,
      activePageToken: null as string | null,
      pendingFoldersCount: 1,
    };

    await this.conn.runWriteTransaction(async (tx) => {
      await tx.insert(driveDiscoveryScans)
        .values({
          id: scanId,
          jobId,
          rootFolderId: preflight.folderId!,
          rootFolderUrl: preflight.folderUrl,
          rootFolderName: rootName,
          studyYear: parsed.data.studyYear,
          connectedGoogleEmail: preflight.connectedGoogleEmail,
          status: 'running',
          currentPhase: 'folder_discovery',
          pauseReason: null,
          pendingFoldersJson: JSON.stringify(initialQueue),
          seenFolderIdsJson: JSON.stringify([preflight.folderId!]),
          completedFolderIdsJson: '[]',
          completedFileIdsJson: '[]',
          pendingFileQueueJson: '[]',
          paginationCursorsJson: JSON.stringify(paginationCursors),
          processedDocumentIdsJson: '[]',
          errorRetryRecordsJson: '[]',
          manualReviewDecisionsJson: '{}',
          lastCheckpointSeq: 1,
          lastSuccessfulCheckpointAt: nowIso,
          currentPath: rootName,
          foldersScannedCount: 0,
          filesDiscoveredCount: 0,
          filesInspectedCount: 0,
          filesUnreadableCount: 0,
          apiStatusNote: preflight.message,
          errorMessage: null,
          inventoryJson: '{}',
          createdBy: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx.insert(workflowJobs)
        .values({
          id: jobId,
          jobType: 'drive_discovery',
          linkedEntityType: 'drive_discovery_scan',
          linkedEntityId: scanId,
          status: 'running',
          currentPhase: 'folder_discovery',
          pauseReason: null,
          requiresGoogleOauth: true,
          currentFolderPath: rootName,
          currentFilePath: '',
          completedFolderIdsJson: '[]',
          completedFileIdsJson: '[]',
          pendingFileQueueJson: '[]',
          paginationCursorsJson: JSON.stringify(paginationCursors),
          processedDocumentIdsJson: '[]',
          extractionResultsJson: '{}',
          classificationResultsJson: '{}',
          errorRetryRecordsJson: '[]',
          progressCountersJson: JSON.stringify({
            foldersScannedCount: 0,
            filesDiscoveredCount: 0,
            filesInspectedCount: 0,
            filesUnreadableCount: 0,
          }),
          manualReviewDecisionsJson: '{}',
          payloadJson: JSON.stringify({
            scanId,
            studyYear: parsed.data.studyYear,
            rootFolderId: preflight.folderId!,
            rootFolderUrl: preflight.folderUrl,
            rootFolderName: rootName,
          }),
          lastCheckpointSeq: 1,
          lastSuccessfulCheckpointAt: nowIso,
          // Explicitly null: unlimited overall discovery runtime
          maxDurationMs: null,
          perRequestTimeoutMs: 15_000,
          errorMessage: null,
          createdBy: actorId,
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx.insert(workflowJobCheckpoints)
        .values({
          id: `wchk-${crypto.randomUUID().slice(0, 12)}`,
          jobId,
          checkpointSeq: 1,
          phase: 'folder_discovery',
          status: 'running',
          currentFolderPath: rootName,
          currentFilePath: '',
          progressCountersJson: JSON.stringify({
            foldersScannedCount: 0,
            filesDiscoveredCount: 0,
            filesInspectedCount: 0,
            filesUnreadableCount: 0,
          }),
          cursorSnapshotJson: JSON.stringify(paginationCursors),
          createdAt: nowIso,
        })
        .run();

      await tx.insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'drive_discovery.scan_started',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: JSON.stringify({
            jobId,
            studyYear: parsed.data.studyYear,
            rootFolderId: preflight.folderId,
            connectedGoogleEmail: preflight.connectedGoogleEmail,
            maxDurationMs: null,
          }),
        })
        .run();
    });

    return this.getScanDetail(scanId);
  }

  private async ensureLinkedWorkflowJobId(
    scan: typeof driveDiscoveryScans.$inferSelect
  ): Promise<string> {
    if (scan.jobId) {
      const existing = await this.db
        .select({ id: workflowJobs.id })
        .from(workflowJobs)
        .where(eq(workflowJobs.id, scan.jobId))
        .get();
      if (existing) return existing.id;
    }

    const fallbackId = scan.jobId || `wjob-${scan.id}`;
    await this.conn.runWriteTransaction(async (tx) => {
      await tx.insert(workflowJobs)
        .values({
          id: fallbackId,
          jobType: 'drive_discovery',
          linkedEntityType: 'drive_discovery_scan',
          linkedEntityId: scan.id,
          status: scan.status,
          currentPhase: scan.currentPhase || scan.status,
          pauseReason: scan.pauseReason ?? null,
          requiresGoogleOauth: true,
          currentFolderPath: scan.currentPath,
          currentFilePath: '',
          completedFolderIdsJson: scan.completedFolderIdsJson || '[]',
          completedFileIdsJson: scan.completedFileIdsJson || '[]',
          pendingFileQueueJson: scan.pendingFileQueueJson || '[]',
          paginationCursorsJson: scan.paginationCursorsJson || '{}',
          processedDocumentIdsJson: scan.processedDocumentIdsJson || '[]',
          errorRetryRecordsJson: scan.errorRetryRecordsJson || '[]',
          progressCountersJson: JSON.stringify({
            foldersScannedCount: scan.foldersScannedCount,
            filesDiscoveredCount: scan.filesDiscoveredCount,
            filesInspectedCount: scan.filesInspectedCount,
            filesUnreadableCount: scan.filesUnreadableCount,
          }),
          manualReviewDecisionsJson: scan.manualReviewDecisionsJson || '{}',
          payloadJson: JSON.stringify({
            scanId: scan.id,
            studyYear: scan.studyYear,
            rootFolderId: scan.rootFolderId,
            rootFolderUrl: scan.rootFolderUrl,
            rootFolderName: scan.rootFolderName,
          }),
          lastCheckpointSeq: scan.lastCheckpointSeq || 1,
          lastSuccessfulCheckpointAt:
            scan.lastSuccessfulCheckpointAt ?? scan.completedAt ?? scan.updatedAt,
          maxDurationMs: null,
          perRequestTimeoutMs: 15_000,
          errorMessage: scan.errorMessage ?? null,
          createdBy: scan.createdBy ?? null,
          createdAt: scan.createdAt,
          updatedAt: scan.updatedAt,
          completedAt: scan.completedAt ?? null,
        })
        .onConflictDoNothing()
        .run();

      await tx.update(driveDiscoveryScans)
        .set({ jobId: fallbackId })
        .where(eq(driveDiscoveryScans.id, scan.id))
        .run();
    });
    return fallbackId;
  }

  private async persistScanCheckpoint(params: {
    scanId: string;
    jobId: string;
    status: DriveScanStatus;
    currentPhase: string;
    pauseReason: string | null;
    queue: PendingFolderNode[];
    seenFolderIds: Set<string>;
    completedFolderIds: Set<string>;
    currentPath: string;
    currentFilePath: string;
    foldersScannedCount: number;
    retryRecords: WorkflowErrorRetryRecord[];
    errorMessage: string | null;
    completedAt?: string | null;
    inventoryJson?: string;
    recordHistoryEntry?: boolean;
  }): Promise<{
    checkpointSeq: number;
    checkpointAt: string;
    filesDiscoveredCount: number;
    filesInspectedCount: number;
    filesUnreadableCount: number;
    pendingFilesRemaining: number;
  }> {
    const nowIso = this.nowProvider().toISOString();

    return this.conn.runWriteTransaction(async (tx) => {
      const scanRow = await tx
        .select()
        .from(driveDiscoveryScans)
        .where(eq(driveDiscoveryScans.id, params.scanId))
        .get();
      if (!scanRow) {
        throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
      }

      const itemStats = await tx
        .select({
          driveFileId: driveDiscoveryItems.driveFileId,
          itemKind: driveDiscoveryItems.itemKind,
          inspectionStatus: driveDiscoveryItems.inspectionStatus,
        })
        .from(driveDiscoveryItems)
        .where(eq(driveDiscoveryItems.scanId, params.scanId))
        .all();

      const completedFileIds: string[] = [];
      const pendingFileQueue: string[] = [];
      const processedDocumentIds: string[] = [];
      let filesDiscoveredCount = 0;
      let filesInspectedCount = 0;
      let filesUnreadableCount = 0;

      for (const item of itemStats) {
        if (item.itemKind === 'folder') {
          if (
            item.inspectionStatus !== 'pending' &&
            !params.queue.some((q) => q.folderId === item.driveFileId)
          ) {
            params.completedFolderIds.add(item.driveFileId);
          }
          continue;
        }

        filesDiscoveredCount += 1;
        if (item.inspectionStatus === 'pending') {
          pendingFileQueue.push(item.driveFileId);
        } else if (item.inspectionStatus === 'inspected') {
          filesInspectedCount += 1;
          completedFileIds.push(item.driveFileId);
          processedDocumentIds.push(item.driveFileId);
        } else {
          filesUnreadableCount += 1;
          completedFileIds.push(item.driveFileId);
        }
      }

      const nextSeq = Math.max(0, scanRow.lastCheckpointSeq) + 1;
      const paginationCursors = {
        activeFolderId: params.queue[0]?.folderId ?? null,
        activePageToken: params.queue[0]?.pageToken ?? null,
        pendingFoldersCount: params.queue.length,
        pendingFilesCount: pendingFileQueue.length,
      };
      const progressCounters = {
        foldersScannedCount: params.foldersScannedCount,
        filesDiscoveredCount,
        filesInspectedCount,
        filesUnreadableCount,
        completedFoldersCount: params.completedFolderIds.size,
        completedFilesCount: completedFileIds.length,
        pendingFilesCount: pendingFileQueue.length,
      };

      await tx.update(driveDiscoveryScans)
        .set({
          jobId: params.jobId,
          status: params.status,
          currentPhase: params.currentPhase,
          pauseReason: params.pauseReason,
          pendingFoldersJson: JSON.stringify(params.queue),
          seenFolderIdsJson: JSON.stringify(Array.from(params.seenFolderIds)),
          completedFolderIdsJson: JSON.stringify(Array.from(params.completedFolderIds)),
          completedFileIdsJson: JSON.stringify(completedFileIds),
          pendingFileQueueJson: JSON.stringify(pendingFileQueue),
          paginationCursorsJson: JSON.stringify(paginationCursors),
          processedDocumentIdsJson: JSON.stringify(processedDocumentIds),
          errorRetryRecordsJson: JSON.stringify(params.retryRecords.slice(-100)),
          lastCheckpointSeq: nextSeq,
          lastSuccessfulCheckpointAt: nowIso,
          currentPath: params.currentPath,
          foldersScannedCount: params.foldersScannedCount,
          filesDiscoveredCount,
          filesInspectedCount,
          filesUnreadableCount,
          errorMessage: params.errorMessage,
          inventoryJson: params.inventoryJson ?? scanRow.inventoryJson ?? '{}',
          updatedAt: nowIso,
          completedAt:
            params.completedAt !== undefined ? params.completedAt : scanRow.completedAt,
        })
        .where(eq(driveDiscoveryScans.id, params.scanId))
        .run();

      await tx.update(workflowJobs)
        .set({
          status: params.status,
          currentPhase: params.currentPhase,
          pauseReason: params.pauseReason,
          currentFolderPath: params.currentPath,
          currentFilePath: params.currentFilePath,
          completedFolderIdsJson: JSON.stringify(Array.from(params.completedFolderIds)),
          completedFileIdsJson: JSON.stringify(completedFileIds),
          pendingFileQueueJson: JSON.stringify(pendingFileQueue),
          paginationCursorsJson: JSON.stringify(paginationCursors),
          processedDocumentIdsJson: JSON.stringify(processedDocumentIds),
          errorRetryRecordsJson: JSON.stringify(params.retryRecords.slice(-100)),
          progressCountersJson: JSON.stringify(progressCounters),
          lastCheckpointSeq: nextSeq,
          lastSuccessfulCheckpointAt: nowIso,
          errorMessage: params.errorMessage,
          updatedAt: nowIso,
          completedAt:
            params.completedAt !== undefined ? params.completedAt : scanRow.completedAt,
        })
        .where(eq(workflowJobs.id, params.jobId))
        .run();

      if (params.recordHistoryEntry !== false) {
        await tx.insert(workflowJobCheckpoints)
          .values({
            id: `wchk-${crypto.randomUUID().slice(0, 12)}`,
            jobId: params.jobId,
            checkpointSeq: nextSeq,
            phase: params.currentPhase,
            status: params.status,
            currentFolderPath: params.currentPath,
            currentFilePath: params.currentFilePath,
            progressCountersJson: JSON.stringify(progressCounters),
            cursorSnapshotJson: JSON.stringify(paginationCursors),
            createdAt: nowIso,
          })
          .run();
      }

      return {
        checkpointSeq: nextSeq,
        checkpointAt: nowIso,
        filesDiscoveredCount,
        filesInspectedCount,
        filesUnreadableCount,
        pendingFilesRemaining: pendingFileQueue.length,
      };
    });
  }

  async stepScan(
    actorId: string,
    scanId: string,
    rawToken: string | undefined,
    input?: unknown
  ): Promise<DriveDiscoveryScanDetailDto> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    if (scan.status === 'cancelled' || scan.status === 'completed') {
      return this.getScanDetail(scanId);
    }

    const jobId = await this.ensureLinkedWorkflowJobId(scan);
    let queue: PendingFolderNode[] = safeParseJson(scan.pendingFoldersJson, []);
    const seenFolderIds = new Set<string>(safeParseJson(scan.seenFolderIdsJson, []));
    const completedFolderIds = new Set<string>(safeParseJson(scan.completedFolderIdsJson, []));
    const completedFileIds = new Set<string>(safeParseJson(scan.completedFileIdsJson, []));
    const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
      scan.errorRetryRecordsJson,
      []
    );
    let foldersScannedCount = scan.foldersScannedCount;
    let currentPath = scan.currentPath;
    let currentFilePath = '';

    const token = sanitizeGoogleToken(rawToken);
    if (!token) {
      await this.persistScanCheckpoint({
        scanId,
        jobId,
        status: 'paused',
        currentPhase: 'paused_oauth',
        pauseReason: 'oauth_expired',
        queue,
        seenFolderIds,
        completedFolderIds,
        currentPath,
        currentFilePath: '',
        foldersScannedCount,
        retryRecords,
        errorMessage: 'GOOGLE_TOKEN_EXPIRED',
      });
      throw new DriveDiscoveryError(
        'Google Drive access token is missing or expired. Reconnect Google Drive and click Resume.',
        401,
        'TOKEN_MISSING_OR_EXPIRED'
      );
    }

    const opts = stepScanSchema.parse(input ?? {});
    let status: DriveScanStatus = 'running';
    let currentPhase = queue.length > 0 ? 'folder_discovery' : 'file_inspection';
    let pauseReason: string | null = null;
    let errorMessage: string | null = null;
    let folderPagesProcessed = 0;

    // 1. Traverse bounded folder pages (BFS with pagination + shortcut resolution + per-page checkpoint)
    while (queue.length > 0 && folderPagesProcessed < opts.maxFolderPages) {
      const latestStatus = await this.db
        .select({ status: driveDiscoveryScans.status })
        .from(driveDiscoveryScans)
        .where(eq(driveDiscoveryScans.id, scanId))
        .get();
      if (latestStatus?.status === 'cancelled') {
        return this.getScanDetail(scanId);
      }

      const currentNode = queue[0];
      currentPath = currentNode.pathSegments.join(' / ');
      currentPhase = 'folder_discovery';
      folderPagesProcessed += 1;

      const listParams = new URLSearchParams({
        q: `'${currentNode.folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
        pageSize: '100',
        orderBy: 'folder,name',
        includeItemsFromAllDrives: 'true',
        supportsAllDrives: 'true',
        fields:
          'nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,shortcutDetails(targetId,targetMimeType),capabilities(canListChildren,canDownload))',
      });
      if (currentNode.pageToken) {
        listParams.set('pageToken', currentNode.pageToken);
      }

      const fetchOutcome = await this.fetchDriveWithBoundedRetry({
        url: `https://www.googleapis.com/drive/v3/files?${listParams.toString()}`,
        token,
        mode: 'json',
        phase: 'folder_discovery',
        targetId: currentNode.folderId,
        targetPath: currentPath,
        retryRecords,
      });

      if (fetchOutcome.networkError || !fetchOutcome.response) {
        status = 'paused';
        currentPhase = 'paused_retryable';
        pauseReason = 'network_error';
        errorMessage = `Network interruption while listing "${currentPath}": ${
          fetchOutcome.networkError?.message ?? 'Unknown error'
        }`;
        await this.persistScanCheckpoint({
          scanId,
          jobId,
          status,
          currentPhase,
          pauseReason,
          queue,
          seenFolderIds,
          completedFolderIds,
          currentPath,
          currentFilePath: '',
          foldersScannedCount,
          retryRecords,
          errorMessage,
        });
        break;
      }

      const res = fetchOutcome.response;

      if (res.status === 401) {
        status = 'paused';
        currentPhase = 'paused_oauth';
        pauseReason = 'oauth_expired';
        errorMessage = 'GOOGLE_TOKEN_EXPIRED';
        await this.persistScanCheckpoint({
          scanId,
          jobId,
          status,
          currentPhase,
          pauseReason,
          queue,
          seenFolderIds,
          completedFolderIds,
          currentPath,
          currentFilePath: '',
          foldersScannedCount,
          retryRecords,
          errorMessage,
        });
        break;
      }

      if (!res.ok) {
        const parsedErr = await parseGoogleErrorPayload(res);
        // If a specific subfolder returns 403/404, mark it and move on rather than halting the whole scan
        if ((res.status === 403 || res.status === 404) && currentNode.depth > 0) {
          await this.upsertDiscoveryItem(scanId, {
            driveFileId: currentNode.folderId,
            parentDriveId: null,
            name: currentNode.pathSegments[currentNode.pathSegments.length - 1] || currentNode.folderId,
            mimeType: DRIVE_FOLDER_MIME,
            itemKind: 'folder',
            depth: currentNode.depth,
            pathText: currentPath,
            pathSegments: currentNode.pathSegments.slice(0, -1),
            inspectionStatus: 'access_denied',
            inspectionNote: `Folder inaccessible (${res.status}: ${parsedErr.message})`,
          });
          completedFolderIds.add(currentNode.folderId);
          queue.shift();
          foldersScannedCount += 1;
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'folder_discovery',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath: '',
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        const classified = classifyGoogleApiError(res.status, parsedErr.reason, parsedErr.message);
        status = 'paused';
        currentPhase = res.status === 429 ? 'paused_retryable' : 'paused_api_error';
        pauseReason = res.status === 429 ? 'rate_limited' : 'network_error';
        errorMessage = classified.friendlyMessage;
        await this.persistScanCheckpoint({
          scanId,
          jobId,
          status,
          currentPhase,
          pauseReason,
          queue,
          seenFolderIds,
          completedFolderIds,
          currentPath,
          currentFilePath: '',
          foldersScannedCount,
          retryRecords,
          errorMessage,
        });
        break;
      }

      const data = (await res.json()) as {
        nextPageToken?: string;
        files?: GoogleDriveFileNode[];
      };

      // Persist all discovered page entries + updated folder cursor inside an atomic write transaction
      await this.conn.runWriteTransaction(async (tx) => {
        for (const rawItem of data.files ?? []) {
          const resolvedMime =
            rawItem.mimeType === DRIVE_SHORTCUT_MIME && rawItem.shortcutDetails?.targetMimeType
              ? rawItem.shortcutDetails.targetMimeType
              : rawItem.mimeType;
          const resolvedId =
            rawItem.mimeType === DRIVE_SHORTCUT_MIME && rawItem.shortcutDetails?.targetId
              ? rawItem.shortcutDetails.targetId
              : rawItem.id;
          const isFolder = resolvedMime === DRIVE_FOLDER_MIME;
          const itemPathText = `${currentPath} / ${rawItem.name}`;
          const parsedSize =
            rawItem.size && Number.isFinite(Number(rawItem.size)) ? Number(rawItem.size) : null;

          await this.upsertDiscoveryItemWithDb(tx, scanId, {
            driveFileId: resolvedId,
            parentDriveId: currentNode.folderId,
            name: rawItem.name,
            mimeType: resolvedMime,
            itemKind: isFolder ? 'folder' : 'file',
            depth: currentNode.depth + 1,
            pathText: itemPathText,
            pathSegments: currentNode.pathSegments,
            fileSizeBytes: parsedSize,
            modifiedTime: rawItem.modifiedTime ?? null,
            webViewLink: rawItem.webViewLink ?? null,
            inspectionStatus: isFolder ? 'skipped_folder' : 'pending',
            inspectionNote: isFolder ? 'Folder traversed' : '',
          });

          if (isFolder) {
            if (currentNode.depth + 1 > MAX_TRAVERSAL_DEPTH) {
              await tx.update(driveDiscoveryItems)
                .set({
                  inspectionStatus: 'error',
                  inspectionNote: `Exceeded max folder depth (${MAX_TRAVERSAL_DEPTH})`,
                  updatedAt: this.nowProvider().toISOString(),
                })
                .where(
                  and(
                    eq(driveDiscoveryItems.scanId, scanId),
                    eq(driveDiscoveryItems.driveFileId, resolvedId)
                  )
                )
                .run();
            } else if (!seenFolderIds.has(resolvedId)) {
              seenFolderIds.add(resolvedId);
              queue.push({
                folderId: resolvedId,
                pathSegments: [...currentNode.pathSegments, rawItem.name],
                depth: currentNode.depth + 1,
                pageToken: null,
              });
            }
          }
        }
      });

      if (data.nextPageToken) {
        currentNode.pageToken = data.nextPageToken;
      } else {
        completedFolderIds.add(currentNode.folderId);
        queue.shift();
        foldersScannedCount += 1;
      }

      // Checkpoint immediately after every completed folder page
      await this.persistScanCheckpoint({
        scanId,
        jobId,
        status: 'running',
        currentPhase: queue.length > 0 ? 'folder_discovery' : 'file_inspection',
        pauseReason: null,
        queue,
        seenFolderIds,
        completedFolderIds,
        currentPath,
        currentFilePath: '',
        foldersScannedCount,
        retryRecords,
        errorMessage: null,
      });
    }

    // 2. Inspect a bounded batch of discovered pending files (skipping already-completed files)
    if (status === 'running' && opts.maxFileInspections > 0) {
      currentPhase = 'file_inspection';
      const pendingFiles = await this.db
        .select()
        .from(driveDiscoveryItems)
        .where(
          and(
            eq(driveDiscoveryItems.scanId, scanId),
            eq(driveDiscoveryItems.itemKind, 'file'),
            eq(driveDiscoveryItems.inspectionStatus, 'pending')
          )
        )
        .limit(opts.maxFileInspections)
        .all();

      for (const fileRow of pendingFiles) {
        if (completedFileIds.has(fileRow.driveFileId)) {
          continue;
        }

        const latestStatus = await this.db
          .select({ status: driveDiscoveryScans.status })
          .from(driveDiscoveryScans)
          .where(eq(driveDiscoveryScans.id, scanId))
          .get();
        if (latestStatus?.status === 'cancelled') {
          return this.getScanDetail(scanId);
        }

        currentPath = fileRow.pathText;
        currentFilePath = fileRow.pathText;
        const nowIso = this.nowProvider().toISOString();

        if (!isInspectableDriveMimeType(fileRow.mimeType, fileRow.name)) {
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: 'unsupported_format',
              inspectionNote: `Unsupported file format (${fileRow.mimeType}) — flagged for manual review.`,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
          completedFileIds.add(fileRow.driveFileId);
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'file_inspection',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        if (fileRow.fileSizeBytes && fileRow.fileSizeBytes > MAX_INSPECTED_FILE_BYTES) {
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: 'unsupported_format',
              inspectionNote: `File exceeds ${Math.round(MAX_INSPECTED_FILE_BYTES / (1024 * 1024))} MB inspection limit — manual review needed.`,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
          completedFileIds.add(fileRow.driveFileId);
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'file_inspection',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        const exportTarget = getGoogleWorkspaceExportTarget(fileRow.mimeType);
        const downloadUrl = exportTarget
          ? `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              fileRow.driveFileId
            )}/export?mimeType=${encodeURIComponent(exportTarget.exportMime)}&supportsAllDrives=true`
          : `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
              fileRow.driveFileId
            )}?alt=media&supportsAllDrives=true`;

        const fileFetch = await this.fetchDriveWithBoundedRetry({
          url: downloadUrl,
          token,
          mode: 'binary',
          phase: 'file_inspection',
          targetId: fileRow.driveFileId,
          targetPath: fileRow.pathText,
          retryRecords,
        });

        if (fileFetch.networkError || !fileFetch.response) {
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: 'error',
              inspectionNote: `Download failed after retries: ${
                fileFetch.networkError?.message ?? 'Network error'
              }`,
              retryCount: (fileRow.retryCount ?? 0) + 1,
              lastErrorAt: nowIso,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
          completedFileIds.add(fileRow.driveFileId);
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'file_inspection',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        const fileRes = fileFetch.response;

        if (fileRes.status === 401) {
          status = 'paused';
          currentPhase = 'paused_oauth';
          pauseReason = 'oauth_expired';
          errorMessage = 'GOOGLE_TOKEN_EXPIRED';
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status,
            currentPhase,
            pauseReason,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage,
          });
          break;
        }

        if (!fileRes.ok) {
          const errInfo = await parseGoogleErrorPayload(fileRes);
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus:
                fileRes.status === 403 || fileRes.status === 404 ? 'access_denied' : 'error',
              inspectionNote: `Unable to read file (${fileRes.status}: ${errInfo.message})`,
              retryCount: (fileRow.retryCount ?? 0) + (isRetryableHttpStatus(fileRes.status) ? 1 : 0),
              lastErrorAt: isRetryableHttpStatus(fileRes.status) ? nowIso : fileRow.lastErrorAt,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
          completedFileIds.add(fileRow.driveFileId);
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'file_inspection',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        const arrayBuf = await fileRes.arrayBuffer();
        if (arrayBuf.byteLength > MAX_INSPECTED_FILE_BYTES) {
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: 'unsupported_format',
              inspectionNote: 'Downloaded document exceeded 20 MB inspection limit.',
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
          completedFileIds.add(fileRow.driveFileId);
          await this.persistScanCheckpoint({
            scanId,
            jobId,
            status: 'running',
            currentPhase: 'file_inspection',
            pauseReason: null,
            queue,
            seenFolderIds,
            completedFolderIds,
            currentPath,
            currentFilePath,
            foldersScannedCount,
            retryRecords,
            errorMessage: null,
          });
          continue;
        }

        const parsedDoc = await parseDriveDocumentBuffer({
          buffer: Buffer.from(arrayBuf),
          mimeType: fileRow.mimeType,
          fileName: fileRow.name,
        });

        if (parsedDoc.inspectionStatus === 'inspected' && parsedDoc.text) {
          const outline = analyzeExtractedDocumentText(parsedDoc.text, fileRow.name);
          const nextSemester = fileRow.detectedSemester ?? outline.detectedSemester;
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: 'inspected',
              inspectionNote: exportTarget ? `${exportTarget.label}.` : parsedDoc.inspectionNote,
              detectedSemester: nextSemester,
              extractedSummary: outline.summary,
              extractedChaptersJson: JSON.stringify(outline.chapters),
              extractedTopicsJson: JSON.stringify(outline.topics),
              extractedQuestionsCount: outline.questionsCount,
              hasCorrectionCue: outline.hasCorrectionCue,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
        } else {
          await this.db
            .update(driveDiscoveryItems)
            .set({
              inspectionStatus: parsedDoc.inspectionStatus,
              inspectionNote: parsedDoc.inspectionNote,
              updatedAt: nowIso,
            })
            .where(eq(driveDiscoveryItems.id, fileRow.id))
            .run();
        }

        completedFileIds.add(fileRow.driveFileId);
        // Checkpoint after each inspected file
        await this.persistScanCheckpoint({
          scanId,
          jobId,
          status: 'running',
          currentPhase: 'file_inspection',
          pauseReason: null,
          queue,
          seenFolderIds,
          completedFolderIds,
          currentPath,
          currentFilePath,
          foldersScannedCount,
          retryRecords,
          errorMessage: null,
        });
      }
    }

    // 3. Recompute inventory snapshot & completion state at end of step
    const allItems = await this.db
      .select()
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.scanId, scanId))
      .all();

    const fileRows = allItems.filter((i) => i.itemKind === 'file');
    const pendingFilesRemaining = fileRows.filter((i) => i.inspectionStatus === 'pending').length;

    const nowIso = this.nowProvider().toISOString();
    let completedAt: string | null = scan.completedAt ?? null;

    if (status === 'running' && queue.length === 0 && pendingFilesRemaining === 0) {
      status = 'completed';
      currentPhase = 'completed';
      pauseReason = null;
      completedAt = nowIso;
    }

    const inventory = await this.computeInventoryForScanRow(
      {
        studyYear: scan.studyYear,
        rootFolderId: scan.rootFolderId,
        rootFolderName: scan.rootFolderName,
      },
      allItems
    );

    const checkpointResult = await this.persistScanCheckpoint({
      scanId,
      jobId,
      status,
      currentPhase,
      pauseReason,
      queue,
      seenFolderIds,
      completedFolderIds,
      currentPath,
      currentFilePath,
      foldersScannedCount,
      retryRecords,
      errorMessage,
      completedAt,
      inventoryJson: JSON.stringify(inventory),
    });

    if (status === 'completed') {
      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'drive_discovery.scan_completed',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: JSON.stringify({
            jobId,
            foldersScannedCount,
            filesDiscoveredCount: checkpointResult.filesDiscoveredCount,
            filesInspectedCount: checkpointResult.filesInspectedCount,
            filesUnreadableCount: checkpointResult.filesUnreadableCount,
            modulesDiscovered: inventory.totals.modulesCount,
            promosDiscovered: inventory.totals.promosCount,
            lastCheckpointSeq: checkpointResult.checkpointSeq,
          }),
        })
        .run();
    }

    return this.getScanDetail(scanId);
  }

  private async upsertDiscoveryItem(
    scanId: string,
    params: {
      driveFileId: string;
      parentDriveId: string | null;
      name: string;
      mimeType: string;
      itemKind: 'folder' | 'file';
      depth: number;
      pathText: string;
      pathSegments: string[];
      fileSizeBytes?: number | null;
      modifiedTime?: string | null;
      webViewLink?: string | null;
      inspectionStatus: DriveInspectionStatus;
      inspectionNote: string;
    }
  ): Promise<void> {
    return this.upsertDiscoveryItemWithDb(this.db, scanId, params);
  }

  private async upsertDiscoveryItemWithDb(
    executor: Pick<AppDatabase, 'select' | 'insert' | 'update'>,
    scanId: string,
    params: {
      driveFileId: string;
      parentDriveId: string | null;
      name: string;
      mimeType: string;
      itemKind: 'folder' | 'file';
      depth: number;
      pathText: string;
      pathSegments: string[];
      fileSizeBytes?: number | null;
      modifiedTime?: string | null;
      webViewLink?: string | null;
      inspectionStatus: DriveInspectionStatus;
      inspectionNote: string;
    }
  ): Promise<void> {
    const inferred = inferHierarchyFromPath(
      params.itemKind === 'folder' ? [...params.pathSegments, params.name] : params.pathSegments,
      params.name
    );
    const nowIso = this.nowProvider().toISOString();

    const existing = await executor
      .select({ id: driveDiscoveryItems.id, inspectionStatus: driveDiscoveryItems.inspectionStatus })
      .from(driveDiscoveryItems)
      .where(
        and(
          eq(driveDiscoveryItems.scanId, scanId),
          eq(driveDiscoveryItems.driveFileId, params.driveFileId)
        )
      )
      .get();

    if (existing) {
      // Preserve any already-finalized inspection result so resume/re-pagination never overwrites or duplicates work
      if (existing.inspectionStatus !== 'pending' && params.inspectionStatus === 'pending') {
        return;
      }
      if (existing.inspectionStatus === 'inspected' || existing.inspectionStatus === 'scanned_pdf_review' || existing.inspectionStatus === 'unsupported_format') {
        return;
      }
      await executor
        .update(driveDiscoveryItems)
        .set({
          name: params.name,
          mimeType: params.mimeType,
          pathText: params.pathText,
          promoLabel: inferred.promoLabel,
          moduleLabel: inferred.moduleLabel,
          resourceCategory: inferred.resourceCategory,
          detectedSemester: inferred.detectedSemester,
          fileSizeBytes: params.fileSizeBytes ?? null,
          modifiedTime: params.modifiedTime ?? null,
          webViewLink: params.webViewLink ?? null,
          updatedAt: nowIso,
        })
        .where(eq(driveDiscoveryItems.id, existing.id))
        .run();
      return;
    }

    await executor
      .insert(driveDiscoveryItems)
      .values({
        id: `ditem-${crypto.randomUUID().slice(0, 12)}`,
        scanId,
        driveFileId: params.driveFileId,
        parentDriveId: params.parentDriveId,
        name: params.name,
        mimeType: params.mimeType,
        itemKind: params.itemKind,
        depth: params.depth,
        pathText: params.pathText,
        promoLabel: inferred.promoLabel,
        moduleLabel: inferred.moduleLabel,
        resourceCategory: inferred.resourceCategory,
        detectedSemester: inferred.detectedSemester,
        fileSizeBytes: params.fileSizeBytes ?? null,
        modifiedTime: params.modifiedTime ?? null,
        webViewLink: params.webViewLink ?? null,
        inspectionStatus: params.inspectionStatus,
        inspectionNote: params.inspectionNote,
        retryCount: 0,
        lastErrorAt: null,
        manualReviewStatus: 'unreviewed',
        manualReviewNote: '',
        extractedSummary: '',
        extractedChaptersJson: '[]',
        extractedTopicsJson: '[]',
        extractedQuestionsCount: 0,
        hasCorrectionCue: false,
        createdAt: nowIso,
        updatedAt: nowIso,
      })
      .run();
  }

  private async computeInventoryForScanRow(
    scan: { studyYear: number; rootFolderId: string; rootFolderName: string },
    rows: Array<typeof driveDiscoveryItems.$inferSelect>
  ): Promise<CurriculumDiscoveryInventory> {
    const evidenceItems: DiscoveredFileEvidence[] = rows.map((row) => ({
      driveFileId: row.driveFileId,
      name: row.name,
      mimeType: row.mimeType,
      itemKind: row.itemKind as 'folder' | 'file',
      pathText: row.pathText,
      promoLabel: row.promoLabel ?? null,
      moduleLabel: row.moduleLabel ?? null,
      resourceCategory: row.resourceCategory as DriveResourceCategory,
      detectedSemester:
        row.detectedSemester === 1 || row.detectedSemester === 2 ? row.detectedSemester : null,
      inspectionStatus: row.inspectionStatus as DriveInspectionStatus,
      inspectionNote: row.inspectionNote,
      extractedSummary: row.extractedSummary,
      extractedChapters: JSON.parse(row.extractedChaptersJson || '[]'),
      extractedTopics: JSON.parse(row.extractedTopicsJson || '[]'),
      extractedQuestionsCount: row.extractedQuestionsCount,
      hasCorrectionCue: Boolean(row.hasCorrectionCue),
      webViewLink: row.webViewLink ?? null,
      fileSizeBytes: row.fileSizeBytes ?? null,
    }));

    const allDbMods = await this.db.select().from(modules).all();
    const allDbChapters = await this.db.select().from(chapters).all();
    const chapsByMod = new Map<string, ExistingDbModuleSnapshot['chapters']>();
    for (const c of allDbChapters) {
      const list = chapsByMod.get(c.moduleId) ?? [];
      list.push({ id: c.id, slug: c.slug, titleFr: c.titleFr, titleAr: c.titleAr });
      chapsByMod.set(c.moduleId, list);
    }

    const dbSnapshots: ExistingDbModuleSnapshot[] = allDbMods.map((m) => ({
      id: m.id,
      code: m.code,
      officialName: m.officialName,
      titleFr: m.titleFr,
      titleAr: m.titleAr,
      studyYear: m.studyYear,
      semester: m.semester,
      universityId: m.universityId ?? null,
      verificationStatus: m.verificationStatus,
      isDemoSeed: Boolean(m.isDemoSeed),
      isActive: Boolean(m.isActive),
      chapters: chapsByMod.get(m.id) ?? [],
    }));

    return buildCurriculumInventoryComparison({
      studyYear: scan.studyYear,
      rootFolderId: scan.rootFolderId,
      rootFolderName: scan.rootFolderName,
      items: evidenceItems,
      dbModules: dbSnapshots,
      generatedAt: this.nowProvider().toISOString(),
    });
  }

  async pauseScan(actorId: string, scanId: string): Promise<DriveDiscoveryScanDetailDto> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }
    if (scan.status === 'running') {
      const jobId = await this.ensureLinkedWorkflowJobId(scan);
      const queue = safeParseJson<PendingFolderNode[]>(scan.pendingFoldersJson, []);
      const seenFolderIds = new Set<string>(safeParseJson<string[]>(scan.seenFolderIdsJson, []));
      const completedFolderIds = new Set<string>(
        safeParseJson<string[]>(scan.completedFolderIdsJson, [])
      );
      const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
        scan.errorRetryRecordsJson,
        []
      );

      await this.persistScanCheckpoint({
        scanId,
        jobId,
        status: 'paused',
        currentPhase: queue.length > 0 ? 'paused_folder_discovery' : 'paused_file_inspection',
        pauseReason: 'manual_pause',
        queue,
        seenFolderIds,
        completedFolderIds,
        currentPath: scan.currentPath,
        currentFilePath: '',
        foldersScannedCount: scan.foldersScannedCount,
        retryRecords,
        errorMessage: scan.errorMessage ?? null,
      });

      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'drive_discovery.scan_paused',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: JSON.stringify({
            jobId,
            lastCheckpointSeq: scan.lastCheckpointSeq + 1,
          }),
        })
        .run();
    }
    return this.getScanDetail(scanId);
  }

  async resumeScan(actorId: string, scanId: string): Promise<DriveDiscoveryScanDetailDto> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    const jobId = await this.ensureLinkedWorkflowJobId(scan);

    // Preserve completed work — never restart or overwrite a completed scan!
    if (scan.status === 'completed') {
      return this.getScanDetail(scanId);
    }

    if (scan.status === 'cancelled') {
      throw new DriveDiscoveryError(
        'Cancelled discovery scans cannot be resumed.',
        409,
        'SCAN_CANCELLED'
      );
    }

    const queue = safeParseJson<PendingFolderNode[]>(scan.pendingFoldersJson, []);
    const seenFolderIds = new Set<string>(safeParseJson<string[]>(scan.seenFolderIdsJson, []));
    const completedFolderIds = new Set<string>(
      safeParseJson<string[]>(scan.completedFolderIdsJson, [])
    );
    const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
      scan.errorRetryRecordsJson,
      []
    );
    const nextPhase = queue.length > 0 ? 'folder_discovery' : 'file_inspection';

    const checkpoint = await this.persistScanCheckpoint({
      scanId,
      jobId,
      status: 'running',
      currentPhase: nextPhase,
      pauseReason: null,
      queue,
      seenFolderIds,
      completedFolderIds,
      currentPath: scan.currentPath,
      currentFilePath: '',
      foldersScannedCount: scan.foldersScannedCount,
      retryRecords,
      errorMessage: null,
    });

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'drive_discovery.scan_resumed',
        targetType: 'drive_discovery_scan',
        targetId: scanId,
        metadataJson: JSON.stringify({
          jobId,
          resumedFromPauseReason: scan.pauseReason,
          checkpointSeq: checkpoint.checkpointSeq,
          pendingFoldersCount: queue.length,
          pendingFilesRemaining: checkpoint.pendingFilesRemaining,
        }),
      })
      .run();

    return this.getScanDetail(scanId);
  }

  async saveManualReviewDecisions(
    actorId: string,
    scanId: string,
    rawInput: unknown
  ): Promise<DriveDiscoveryScanDetailDto> {
    const parsed = manualReviewDecisionsSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      throw new DriveDiscoveryError(
        parsed.error.issues[0]?.message ?? 'Invalid manual review decisions payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    const jobId = await this.ensureLinkedWorkflowJobId(scan);
    const existingDecisions = safeParseJson<DriveManualReviewDecisions>(
      scan.manualReviewDecisionsJson,
      {}
    );
    const mergedSemesterOverrides: Record<string, 1 | 2> = {
      ...(existingDecisions.semesterOverrides ?? {}),
      ...(parsed.data.semesterOverrides ?? {}),
    };
    const mergedItemReviews: Record<string, DriveItemReviewDecision> = {
      ...(existingDecisions.itemReviews ?? {}),
      ...(parsed.data.itemReviews ?? {}),
    };
    const merged: DriveManualReviewDecisions = {
      ...existingDecisions,
      ...(parsed.data.universityId !== undefined
        ? { universityId: parsed.data.universityId }
        : {}),
      ...(parsed.data.sourceReference !== undefined
        ? { sourceReference: parsed.data.sourceReference }
        : {}),
      ...(parsed.data.semesterOverrides !== undefined
        ? { semesterOverrides: mergedSemesterOverrides }
        : {}),
      ...(parsed.data.itemReviews !== undefined
        ? { itemReviews: mergedItemReviews }
        : {}),
    };

    const nowIso = this.nowProvider().toISOString();
    const nextDecisionsJson = JSON.stringify(merged);

    await this.conn.runWriteTransaction(async (tx) => {
      await tx.update(driveDiscoveryScans)
        .set({
          manualReviewDecisionsJson: nextDecisionsJson,
          updatedAt: nowIso,
        })
        .where(eq(driveDiscoveryScans.id, scanId))
        .run();

      await tx.update(workflowJobs)
        .set({
          manualReviewDecisionsJson: nextDecisionsJson,
          updatedAt: nowIso,
        })
        .where(eq(workflowJobs.id, jobId))
        .run();

      if (parsed.data.itemReviews) {
        for (const [driveFileId, decision] of Object.entries(parsed.data.itemReviews)) {
          await tx.update(driveDiscoveryItems)
            .set({
              manualReviewStatus: decision.status,
              manualReviewNote: decision.note ?? '',
              updatedAt: nowIso,
            })
            .where(
              and(
                eq(driveDiscoveryItems.scanId, scanId),
                eq(driveDiscoveryItems.driveFileId, driveFileId)
              )
            )
            .run();
        }
      }

      await tx.insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'drive_discovery.manual_review_saved',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: JSON.stringify({
            jobId,
            semesterOverridesCount: Object.keys(merged.semesterOverrides ?? {}).length,
            itemReviewsCount: Object.keys(merged.itemReviews ?? {}).length,
          }),
        })
        .run();
    });

    return this.getScanDetail(scanId);
  }

  async reconcileInterruptedScansOnStartup(): Promise<number> {
    const runningScans = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.status, 'running'))
      .all();

    let count = 0;
    for (const scan of runningScans) {
      const jobId = await this.ensureLinkedWorkflowJobId(scan);
      const queue = safeParseJson<PendingFolderNode[]>(scan.pendingFoldersJson, []);
      const seenFolderIds = new Set<string>(safeParseJson<string[]>(scan.seenFolderIdsJson, []));
      const completedFolderIds = new Set<string>(
        safeParseJson<string[]>(scan.completedFolderIdsJson, [])
      );
      const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
        scan.errorRetryRecordsJson,
        []
      );

      await this.persistScanCheckpoint({
        scanId: scan.id,
        jobId,
        status: 'paused',
        currentPhase: 'paused_restart',
        pauseReason: 'server_restart',
        queue,
        seenFolderIds,
        completedFolderIds,
        currentPath: scan.currentPath,
        currentFilePath: '',
        foldersScannedCount: scan.foldersScannedCount,
        retryRecords,
        errorMessage:
          scan.errorMessage ||
          'Paused safely during server restart. Connect Google Drive if needed and click Resume to continue from the last checkpoint.',
      });
      count += 1;
    }
    return count;
  }

  async cancelScan(actorId: string, scanId: string): Promise<DriveDiscoveryScanDetailDto> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }
    if (scan.status !== 'completed' && scan.status !== 'cancelled') {
      const jobId = await this.ensureLinkedWorkflowJobId(scan);
      const items = await this.db
        .select()
        .from(driveDiscoveryItems)
        .where(eq(driveDiscoveryItems.scanId, scanId))
        .all();
      const inventory = await this.computeInventoryForScanRow(
        {
          studyYear: scan.studyYear,
          rootFolderId: scan.rootFolderId,
          rootFolderName: scan.rootFolderName,
        },
        items
      );
      const queue = safeParseJson<PendingFolderNode[]>(scan.pendingFoldersJson, []);
      const seenFolderIds = new Set<string>(safeParseJson<string[]>(scan.seenFolderIdsJson, []));
      const completedFolderIds = new Set<string>(
        safeParseJson<string[]>(scan.completedFolderIdsJson, [])
      );
      const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
        scan.errorRetryRecordsJson,
        []
      );

      await this.persistScanCheckpoint({
        scanId,
        jobId,
        status: 'cancelled',
        currentPhase: 'cancelled',
        pauseReason: null,
        queue,
        seenFolderIds,
        completedFolderIds,
        currentPath: scan.currentPath,
        currentFilePath: '',
        foldersScannedCount: scan.foldersScannedCount,
        retryRecords,
        errorMessage: scan.errorMessage ?? null,
        inventoryJson: JSON.stringify(inventory),
      });

      await this.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'drive_discovery.scan_cancelled',
          targetType: 'drive_discovery_scan',
          targetId: scanId,
          metadataJson: JSON.stringify({ jobId }),
        })
        .run();
    }
    return this.getScanDetail(scanId);
  }

  async listScans(): Promise<DriveDiscoveryScanSummaryDto[]> {
    const rows = await this.db
      .select()
      .from(driveDiscoveryScans)
      .orderBy(desc(driveDiscoveryScans.createdAt))
      .limit(20)
      .all();
    return rows.map((s) => this.toSummaryDto(s));
  }

  async getScanDetail(scanId: string): Promise<DriveDiscoveryScanDetailDto> {
    const scan = await this.db
      .select()
      .from(driveDiscoveryScans)
      .where(eq(driveDiscoveryScans.id, scanId))
      .get();
    if (!scan) {
      throw new DriveDiscoveryError('Discovery scan not found', 404, 'SCAN_NOT_FOUND');
    }

    const items = await this.db
      .select()
      .from(driveDiscoveryItems)
      .where(eq(driveDiscoveryItems.scanId, scanId))
      .all();

    // Recompute live DB comparison so Diff stays accurate even after staging/approval
    const inventory =
      items.length > 0
        ? await this.computeInventoryForScanRow(
            {
              studyYear: scan.studyYear,
              rootFolderId: scan.rootFolderId,
              rootFolderName: scan.rootFolderName,
            },
            items
          )
        : null;

    const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(
      scan.errorRetryRecordsJson,
      []
    );
    const checkpointRows = scan.jobId
      ? (
          await this.db
            .select()
            .from(workflowJobCheckpoints)
            .where(eq(workflowJobCheckpoints.jobId, scan.jobId))
            .orderBy(desc(workflowJobCheckpoints.checkpointSeq))
            .limit(25)
            .all()
        ).map((c) => ({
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
        }))
      : [];

    return {
      scan: this.toSummaryDto(scan),
      inventory,
      errorRetryRecords: retryRecords,
      checkpoints: checkpointRows,
    };
  }

  private toSummaryDto(s: typeof driveDiscoveryScans.$inferSelect): DriveDiscoveryScanSummaryDto {
    const pendingFolders = safeParseJson<PendingFolderNode[]>(s.pendingFoldersJson, []);
    const completedFolders = safeParseJson<string[]>(s.completedFolderIdsJson, []);
    const completedFiles = safeParseJson<string[]>(s.completedFileIdsJson, []);
    const pendingFileQueue = safeParseJson<string[]>(s.pendingFileQueueJson, []);
    const retryRecords = safeParseJson<WorkflowErrorRetryRecord[]>(s.errorRetryRecordsJson, []);
    const manualReviewDecisions = safeParseJson<DriveManualReviewDecisions>(
      s.manualReviewDecisionsJson,
      {}
    );

    return {
      id: s.id,
      jobId: s.jobId ?? null,
      rootFolderId: s.rootFolderId,
      rootFolderUrl: s.rootFolderUrl,
      rootFolderName: s.rootFolderName,
      studyYear: s.studyYear,
      connectedGoogleEmail: s.connectedGoogleEmail ?? null,
      status: s.status as DriveScanStatus,
      currentPhase: s.currentPhase || s.status,
      pauseReason: s.pauseReason ?? null,
      currentPath: s.currentPath,
      foldersScannedCount: s.foldersScannedCount,
      pendingFoldersCount: pendingFolders.length,
      completedFoldersCount: completedFolders.length,
      completedFilesCount: completedFiles.length,
      pendingFilesCount: pendingFileQueue.length,
      filesDiscoveredCount: s.filesDiscoveredCount,
      filesInspectedCount: s.filesInspectedCount,
      filesUnreadableCount: s.filesUnreadableCount,
      retryCount: retryRecords.length,
      lastCheckpointSeq: s.lastCheckpointSeq ?? 0,
      lastSuccessfulCheckpointAt: s.lastSuccessfulCheckpointAt ?? s.updatedAt,
      maxDurationMs: null,
      manualReviewDecisions,
      apiStatusNote: s.apiStatusNote,
      errorMessage: s.errorMessage ?? null,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      completedAt: s.completedAt ?? null,
    };
  }

  async buildStagedImportPreview(
    scanId: string,
    rawOptions?: unknown
  ): Promise<StagedImportBuildResult> {
    const parsedOpts = stageImportOptionsSchema.safeParse(rawOptions ?? {});
    if (!parsedOpts.success) {
      throw new DriveDiscoveryError(
        parsedOpts.error.issues[0]?.message ?? 'Invalid staging options',
        400,
        'VALIDATION_ERROR'
      );
    }

    const detail = await this.getScanDetail(scanId);
    if (!detail.inventory) {
      throw new DriveDiscoveryError(
        'This scan has no discovered items yet.',
        400,
        'EMPTY_SCAN'
      );
    }

    const savedDecisions = detail.scan.manualReviewDecisions ?? {};
    const selectedKeys = parsedOpts.data.selectedModuleKeys
      ? new Set(parsedOpts.data.selectedModuleKeys)
      : null;
    const semesterOverrides: Record<string, 1 | 2> = {
      ...(savedDecisions.semesterOverrides ?? {}),
      ...(parsedOpts.data.semesterOverrides ?? {}),
    };
    const effectiveUniversityId =
      parsedOpts.data.universityId !== undefined
        ? parsedOpts.data.universityId
        : (savedDecisions.universityId ?? null);
    const skippedNeedsSemesterModules: StagedImportBuildResult['skippedNeedsSemesterModules'] = [];
    const skippedDuplicateOfficialModules: string[] = [];

    const sourceReference =
      parsedOpts.data.sourceReference?.trim() ||
      savedDecisions.sourceReference?.trim() ||
      `Google Drive Year ${detail.scan.studyYear} Discovery (${detail.scan.rootFolderName})`;
    const sourceUrl = detail.scan.rootFolderUrl;

    const payloadModules: Array<Record<string, unknown>> = [];

    for (const mod of detail.inventory.modules) {
      if (selectedKeys && !selectedKeys.has(mod.normalizedKey)) {
        continue;
      }

      const resolvedSemester = semesterOverrides[mod.normalizedKey] ?? mod.detectedSemester;
      if (resolvedSemester !== 1 && resolvedSemester !== 2) {
        skippedNeedsSemesterModules.push({
          normalizedKey: mod.normalizedKey,
          moduleName: mod.moduleName,
          promos: mod.promos,
          chaptersCount: mod.chapters.length,
        });
        continue;
      }

      // If official module already matches completely with no missing chapters, note duplicate cleanly
      if (mod.dbComparison.status === 'matches_official') {
        skippedDuplicateOfficialModules.push(mod.moduleName);
      }

      const evidenceRefs = mod.sourceFiles
        .slice(0, 4)
        .map((f) => f.pathText)
        .join(' | ');
      const modSourceRef = evidenceRefs
        ? `${sourceReference} — ${evidenceRefs}`.slice(0, 480)
        : sourceReference;

      const aliasesNote =
        mod.observedAliases.length > 1 ? ` · Variantes: ${mod.observedAliases.join(', ')}` : '';
      payloadModules.push({
        studyYear: detail.scan.studyYear,
        semester: resolvedSemester,
        moduleCode:
          mod.dbComparison.status === 'correction_needed' && mod.dbComparison.matchedDbModuleCode
            ? mod.dbComparison.matchedDbModuleCode
            : undefined,
        officialName: mod.moduleName,
        titleFr: mod.moduleName,
        titleAr: '',
        descriptionFr: `Promos: ${mod.promos.join(', ') || 'Racine'} (${mod.totalFiles} fichiers, ${mod.inspectedFiles} inspectés${aliasesNote})`,
        coefficient: null,
        sourceReference: modSourceRef,
        sourceUrl,
        chapters: mod.chapters.map((chap, idx) => ({
          slug: chap.slug || slugifyIdentifier(chap.title, 48),
          titleFr: chap.title,
          titleAr: '',
          sortOrder: idx,
          sourceReference: `${sourceReference} — ${chap.sourceFiles.join(', ')}`.slice(0, 480),
        })),
      });
    }

    if (payloadModules.length === 0) {
      return {
        preview: {
          format: 'json',
          totalRows: 0,
          validCount: 0,
          duplicateCount: 0,
          invalidCount: 0,
          summary: {
            newModulesCount: 0,
            newChaptersCount: 0,
            newSubchaptersCount: 0,
          },
          items: [],
        },
        payloadJson: JSON.stringify({ sourceReference, sourceUrl, modules: [] }, null, 2),
        sourceReference,
        sourceUrl,
        includedModulesCount: 0,
        skippedNeedsSemesterModules,
        skippedDuplicateOfficialModules,
      };
    }

    const payloadObj = {
      universityId: effectiveUniversityId ?? undefined,
      sourceReference,
      sourceUrl,
      modules: payloadModules,
    };
    const payloadJson = JSON.stringify(payloadObj, null, 2);

    const preview = await this.curriculumImportService.previewImport({
      format: 'json',
      content: payloadJson,
      sourceReference,
      sourceUrl,
      universityId: effectiveUniversityId ?? null,
    });

    return {
      preview,
      payloadJson,
      sourceReference,
      sourceUrl,
      includedModulesCount: payloadModules.length,
      skippedNeedsSemesterModules,
      skippedDuplicateOfficialModules,
    };
  }

  async stageImportFromScan(
    actorId: string,
    scanId: string,
    rawOptions?: unknown
  ): Promise<
    CurriculumImportApplyResult & {
      skippedNeedsSemesterModules: StagedImportBuildResult['skippedNeedsSemesterModules'];
    }
  > {
    const staged = await this.buildStagedImportPreview(scanId, rawOptions);
    if (staged.includedModulesCount === 0 || staged.preview.validCount === 0) {
      throw new DriveDiscoveryError(
        staged.skippedNeedsSemesterModules.length > 0
          ? 'Confirm Semester (S1 or S2) for at least one discovered module before staging an import.'
          : 'No new modules or chapters remain to stage (check duplicates or selection).',
        400,
        'NOTHING_TO_STAGE'
      );
    }

    const parsedOpts = stageImportOptionsSchema.parse(rawOptions ?? {});
    const savedDecisions = (await this.getScanDetail(scanId)).scan.manualReviewDecisions ?? {};
    const effectiveUniversityId =
      parsedOpts.universityId !== undefined
        ? parsedOpts.universityId
        : (savedDecisions.universityId ?? null);

    const applied = await this.curriculumImportService.applyImport(actorId, {
      format: 'json',
      content: staged.payloadJson,
      sourceReference: staged.sourceReference,
      sourceUrl: staged.sourceUrl,
      universityId: effectiveUniversityId ?? null,
    });

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'drive_discovery.import_staged',
        targetType: 'curriculum_import_batch',
        targetId: applied.batch.id,
        metadataJson: JSON.stringify({
          scanId,
          createdModulesCount: applied.batch.createdModulesCount,
          createdChaptersCount: applied.batch.createdChaptersCount,
        }),
      })
      .run();

    return {
      ...applied,
      skippedNeedsSemesterModules: staged.skippedNeedsSemesterModules,
    };
  }
}
