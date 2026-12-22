import {
  ApiClientError,
  apiFetchWithGoogleToken,
  type DriveDiscoveryClientDiagnostics,
  type DriveDiscoveryPreflightResult,
  type DriveDiscoveryServerDiagnostics,
  type GoogleTokenFetchOptions,
} from './api';
import {
  adminDriveTokenManager,
  type AdminDriveTokenManager,
  type AdminDriveTokenSnapshot,
} from './adminDriveTokenManager';

export type PreflightRequestExecutor = <T>(
  url: string,
  googleToken: string | null | undefined,
  init?: GoogleTokenFetchOptions
) => Promise<T>;

export interface AdminDrivePreflightDiagnosticsBundle {
  correlationId: string;
  client: DriveDiscoveryClientDiagnostics;
  server: DriveDiscoveryServerDiagnostics | null;
}

export type AdminDrivePreflightOutcome =
  | {
      status: 'no_token';
      reason: 'disconnected' | 'expired';
      snapshot: AdminDriveTokenSnapshot;
      preflight: null;
      diagnostics: AdminDrivePreflightDiagnosticsBundle;
    }
  | {
      status: 'checked';
      snapshot: AdminDriveTokenSnapshot;
      preflight: DriveDiscoveryPreflightResult;
      diagnostics: AdminDrivePreflightDiagnosticsBundle;
    }
  | {
      status: 'transport_error';
      snapshot: AdminDriveTokenSnapshot;
      preflight: null;
      errorMessage: string;
      diagnostics: AdminDrivePreflightDiagnosticsBundle;
    };

function generateCorrelationId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `drv-${crypto.randomUUID()}`;
  }
  return `drv-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export async function executeAdminDrivePreflight(options: {
  folderUrl: string;
  tokenManager?: AdminDriveTokenManager;
  requestExecutor?: PreflightRequestExecutor;
}): Promise<AdminDrivePreflightOutcome> {
  const tokenManager = options.tokenManager ?? adminDriveTokenManager;
  const requestExecutor = options.requestExecutor ?? apiFetchWithGoogleToken;
  const correlationId = generateCorrelationId();
  const timestampIso = new Date().toISOString();

  const checkedSnapshot = tokenManager.checkExpiry();
  const validToken = tokenManager.getValidAccessToken();
  const snapshotAfterCheck = tokenManager.getSnapshot();

  if (!validToken) {
    const isExpired = snapshotAfterCheck.isExpired || checkedSnapshot.isExpired;
    return {
      status: 'no_token',
      reason: isExpired ? 'expired' : 'disconnected',
      snapshot: snapshotAfterCheck,
      preflight: null,
      diagnostics: {
        correlationId,
        client: {
          correlationId,
          timestampIso,
          tokenManagerStatus: snapshotAfterCheck.status,
          tokenPresent: false,
          tokenExpired: isExpired,
          contentTypeSent: 'not_sent',
          requestBodyIncludesToken: false,
          httpStatus: null,
          failedStage: isExpired ? 'client_token_expired' : 'client_token_missing',
          clientErrorMessage: isExpired
            ? 'Google OAuth access token expired in memory.'
            : 'No Google OAuth access token held in memory.',
        },
        server: null,
      },
    };
  }

  let contentTypeSent = 'application/json';
  let requestBodyIncludesToken = false;

  try {
    const res = await requestExecutor<{ preflight: DriveDiscoveryPreflightResult }>(
      '/api/admin/drive-discovery/preflight',
      validToken,
      {
        method: 'POST',
        body: JSON.stringify({ folderUrl: options.folderUrl }),
        correlationId,
        onPreparedRequest: (meta) => {
          contentTypeSent = meta.contentTypeSent;
          requestBodyIncludesToken = meta.requestBodyIncludesToken;
        },
      }
    );

    const preflight = res.preflight;
    const serverDiag = preflight.diagnostics ?? null;

    if (preflight.ok) {
      if (preflight.connectedGoogleEmail) {
        tokenManager.updateAccountEmail(preflight.connectedGoogleEmail);
      }
    } else if (
      preflight.blockerCode === 'TOKEN_MISSING_OR_EXPIRED' &&
      preflight.googleHttpStatus === 401
    ) {
      // Only transition to expired when Google's Drive API itself rejected the credential with HTTP 401.
      // Never clear a valid in-memory token on 403/404/network/API-disabled/folder-access errors.
      tokenManager.markExpired();
    }

    return {
      status: 'checked',
      snapshot: tokenManager.getSnapshot(),
      preflight,
      diagnostics: {
        correlationId,
        client: {
          correlationId,
          timestampIso,
          tokenManagerStatus: snapshotAfterCheck.status,
          tokenPresent: true,
          tokenExpired: false,
          contentTypeSent,
          requestBodyIncludesToken,
          httpStatus: 200,
          failedStage: serverDiag?.failedStage ?? 'none',
          clientErrorMessage: null,
        },
        server: serverDiag,
      },
    };
  } catch (err) {
    const isApiErr = err instanceof ApiClientError;
    const msg = err instanceof Error ? err.message : 'Preflight request failed';
    return {
      status: 'transport_error',
      snapshot: tokenManager.getSnapshot(),
      preflight: null,
      errorMessage: msg,
      diagnostics: {
        correlationId,
        client: {
          correlationId,
          timestampIso,
          tokenManagerStatus: snapshotAfterCheck.status,
          tokenPresent: true,
          tokenExpired: false,
          contentTypeSent,
          requestBodyIncludesToken,
          httpStatus: isApiErr ? err.status : null,
          failedStage: isApiErr ? 'client_http_error' : 'client_network_error',
          clientErrorMessage: msg,
        },
        server: null,
      },
    };
  }
}
