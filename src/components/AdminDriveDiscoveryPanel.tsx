import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FolderSearch,
  Pause,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Square,
  Unplug,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  apiFetchWithGoogleToken,
  ApiClientError,
  type CurriculumImportBatchItem,
  type DriveDiscoveryPreflightResult,
  type DriveDiscoveryScanDetail,
  type DriveDiscoveryScanSummary,
  type DriveDiscoveryStagedApplyResult,
  type DriveDiscoveryStagedPreview,
  type DriveItemReviewDecision,
  type DriveItemReviewStatus,
  type DriveManualReviewDecisions,
  type UniversityItem,
} from '../lib/api';
import {
  AdminDriveAuthError,
  checkAdminDriveTokenExpiry,
  clearAdminDriveTokenOnExpiry,
  connectAdminGoogleDrive,
  disconnectAdminGoogleDrive,
  getAdminDriveToken,
  getAdminDriveTokenSnapshot,
  subscribeAdminDriveAuth,
} from '../lib/adminDriveDiscoveryAuth';
import { TOKEN_EXPIRY_SKEW_MS } from '../lib/adminDriveTokenManager';
import {
  executeAdminDrivePreflight,
  type AdminDrivePreflightDiagnosticsBundle,
} from '../lib/adminDriveDiscoveryPreflight';
import { DEFAULT_YEAR2_DRIVE_FOLDER_URL } from '../lib/driveDiscoveryHelpers';

interface AdminDriveDiscoveryPanelProps {
  universities: UniversityItem[];
  onCurriculumChanged: () => Promise<void>;
}

type DiscoverySubtab = 'inventory' | 'diff' | 'unreadable' | 'staging';
type ModuleFilterMode = 'all' | 'new_or_demo' | 'corrections' | 'unconfirmed_sem';

function GoogleMarkIcon() {
  return (
    <svg
      version="1.1"
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      className="block w-5 h-5"
      aria-hidden="true"
    >
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

export function AdminDriveDiscoveryPanel({
  universities,
  onCurriculumChanged,
}: AdminDriveDiscoveryPanelProps) {
  const { locale, t } = useI18n();

  // Shared in-memory Google Drive OAuth state (never stored in localStorage/sessionStorage/DB)
  const tokenSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );
  const hasValidToken = tokenSnapshot.status === 'connected' && tokenSnapshot.hasToken;
  const isTokenExpired = tokenSnapshot.status === 'expired';
  const googleAccount = tokenSnapshot.account;
  const [connectingGoogle, setConnectingGoogle] = useState(false);

  // Target folder & preflight diagnostics
  const [folderUrl, setFolderUrl] = useState(DEFAULT_YEAR2_DRIVE_FOLDER_URL);
  const [studyYear, setStudyYear] = useState<number>(2);
  const [preflightLoading, setPreflightLoading] = useState(false);
  const [preflightResult, setPreflightResult] = useState<DriveDiscoveryPreflightResult | null>(
    null
  );
  const [diagnosticsBundle, setDiagnosticsBundle] =
    useState<AdminDrivePreflightDiagnosticsBundle | null>(null);

  // Scan state & history
  const [scansList, setScansList] = useState<DriveDiscoveryScanSummary[]>([]);
  const [activeScanDetail, setActiveScanDetail] = useState<DriveDiscoveryScanDetail | null>(null);
  const [startingScan, setStartingScan] = useState(false);
  const [isSteppingLoop, setIsSteppingLoop] = useState(false);

  // UI feedback
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Subtabs & filters
  const [subtab, setSubtab] = useState<DiscoverySubtab>('inventory');
  const [moduleSearch, setModuleSearch] = useState('');
  const [moduleFilter, setModuleFilter] = useState<ModuleFilterMode>('all');
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
  const [showExcludedContainers, setShowExcludedContainers] = useState(false);

  // Staging & approval state
  const [stagingUniversityId, setStagingUniversityId] = useState('');
  const [stagingSourceRef, setStagingSourceRef] = useState('');
  const [semesterOverrides, setSemesterOverrides] = useState<Record<string, 1 | 2>>({});
  const [itemReviews, setItemReviews] = useState<Record<string, DriveItemReviewDecision>>({});
  const [reviewSaveStatus, setReviewSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [stagePreview, setStagePreview] = useState<DriveDiscoveryStagedPreview | null>(null);
  const [stagedBatchResult, setStagedBatchResult] =
    useState<DriveDiscoveryStagedApplyResult | null>(null);
  const [recentBatches, setRecentBatches] = useState<CurriculumImportBatchItem[]>([]);
  const [stagingBusy, setStagingBusy] = useState(false);

  const mountedRef = useRef(true);
  const loopStopRequestedRef = useRef(false);
  const hydratedScanIdRef = useRef<string | null>(null);

  const hydrateReviewDecisionsFromDetail = useCallback(
    (detail: DriveDiscoveryScanDetail, force = false) => {
      if (!force && hydratedScanIdRef.current === detail.scan.id) {
        return;
      }
      hydratedScanIdRef.current = detail.scan.id;
      const saved = detail.scan.manualReviewDecisions ?? {};
      setStagingUniversityId(saved.universityId ?? '');
      setStagingSourceRef(saved.sourceReference ?? '');
      setSemesterOverrides(saved.semesterOverrides ? { ...saved.semesterOverrides } : {});
      setItemReviews(saved.itemReviews ? { ...saved.itemReviews } : {});
      setReviewSaveStatus('idle');
    },
    []
  );

  const persistManualReviewPatch = useCallback(
    async (scanId: string, patch: Partial<DriveManualReviewDecisions>) => {
      setReviewSaveStatus('saving');
      try {
        const updated = await apiFetch<DriveDiscoveryScanDetail>(
          `/api/admin/drive-discovery/scans/${encodeURIComponent(scanId)}/review-decisions`,
          {
            method: 'PATCH',
            body: JSON.stringify(patch),
          }
        );
        if (!mountedRef.current) return;
        setActiveScanDetail(updated);
        setScansList((prev) => prev.map((s) => (s.id === updated.scan.id ? updated.scan : s)));
        setReviewSaveStatus('saved');
      } catch (err) {
        if (!mountedRef.current) return;
        setReviewSaveStatus('idle');
        setErrorMsg(
          err instanceof ApiClientError ? err.message : 'Failed to save manual review decisions'
        );
      }
    },
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    checkAdminDriveTokenExpiry();
    return () => {
      mountedRef.current = false;
      loopStopRequestedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (tokenSnapshot.status !== 'connected' || tokenSnapshot.expiresAt === null) {
      return;
    }
    const msUntilExpiry = Math.max(
      50,
      tokenSnapshot.expiresAt - TOKEN_EXPIRY_SKEW_MS - Date.now()
    );
    const delay = Math.min(msUntilExpiry, 2_147_483_647);
    const timer = window.setTimeout(() => {
      checkAdminDriveTokenExpiry();
    }, delay);
    return () => {
      window.clearTimeout(timer);
    };
  }, [tokenSnapshot.status, tokenSnapshot.expiresAt]);

  const loadScansAndBatches = useCallback(
    async (selectScanId?: string) => {
      try {
        const [scansRes, batchesRes] = await Promise.all([
          apiFetch<{ scans: DriveDiscoveryScanSummary[] }>('/api/admin/drive-discovery/scans'),
          apiFetch<{ batches: CurriculumImportBatchItem[] }>('/api/admin/curriculum/import/batches'),
        ]);
        if (!mountedRef.current) return;
        setScansList(scansRes.scans);
        setRecentBatches(batchesRes.batches.slice(0, 8));

        const targetId = selectScanId ?? scansRes.scans[0]?.id;
        if (targetId) {
          const detail = await apiFetch<DriveDiscoveryScanDetail>(
            `/api/admin/drive-discovery/scans/${encodeURIComponent(targetId)}`
          );
          if (!mountedRef.current) return;
          setActiveScanDetail(detail);
          hydrateReviewDecisionsFromDetail(detail, Boolean(selectScanId));
        }
      } catch (err) {
        if (!mountedRef.current) return;
        setErrorMsg(
          err instanceof ApiClientError ? err.message : 'Failed to load Drive discovery scans'
        );
      }
    },
    [hydrateReviewDecisionsFromDetail]
  );

  useEffect(() => {
    void loadScansAndBatches();
  }, [loadScansAndBatches]);

  const runSteppingLoop = useCallback(async (scanId: string) => {
    loopStopRequestedRef.current = false;
    setIsSteppingLoop(true);

    try {
      while (mountedRef.current && !loopStopRequestedRef.current) {
        const currentToken = getAdminDriveToken();
        if (!currentToken) {
          break;
        }

        const detail = await apiFetchWithGoogleToken<DriveDiscoveryScanDetail>(
          `/api/admin/drive-discovery/scans/${encodeURIComponent(scanId)}/step`,
          currentToken,
          {
            method: 'POST',
            body: JSON.stringify({ maxFolderPages: 5, maxFileInspections: 6 }),
          }
        );

        if (!mountedRef.current) break;
        setActiveScanDetail(detail);
        setScansList((prev) => {
          const exists = prev.some((s) => s.id === detail.scan.id);
          return exists
            ? prev.map((s) => (s.id === detail.scan.id ? detail.scan : s))
            : [detail.scan, ...prev];
        });

        if (
          detail.scan.pauseReason === 'oauth_expired' ||
          detail.scan.errorMessage === 'GOOGLE_TOKEN_EXPIRED'
        ) {
          clearAdminDriveTokenOnExpiry();
          setErrorMsg(t('adminDiscovery.tokenExpiredBanner'));
          break;
        }

        if (detail.scan.status !== 'running') {
          break;
        }

        await new Promise((resolve) => window.setTimeout(resolve, 90));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.status === 401) {
        clearAdminDriveTokenOnExpiry();
        setErrorMsg(t('adminDiscovery.tokenExpiredBanner'));
      } else {
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Scan step failed');
      }
    } finally {
      if (mountedRef.current) {
        setIsSteppingLoop(false);
      }
    }
  }, [t]);

  async function handleConnectGoogleDrive() {
    setConnectingGoogle(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await connectAdminGoogleDrive();
      if (!mountedRef.current) return;

      // Immediately verify Drive API & folder readiness using the shared token manager
      const outcome = await executeAdminDrivePreflight({ folderUrl });
      if (!mountedRef.current) return;
      setDiagnosticsBundle(outcome.diagnostics);
      if (outcome.status === 'checked') {
        setPreflightResult(outcome.preflight);
        // Automatically resume an active scan that paused specifically due to OAuth expiration
        if (
          outcome.preflight.ok &&
          activeScanDetail &&
          (activeScanDetail.scan.status === 'paused' || activeScanDetail.scan.status === 'running') &&
          (activeScanDetail.scan.pauseReason === 'oauth_expired' ||
            activeScanDetail.scan.errorMessage === 'GOOGLE_TOKEN_EXPIRED') &&
          !isSteppingLoop
        ) {
          const resumed = await apiFetch<DriveDiscoveryScanDetail>(
            `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/resume`,
            { method: 'POST', body: JSON.stringify({}) }
          );
          if (!mountedRef.current) return;
          setActiveScanDetail(resumed);
          setScansList((prev) => prev.map((s) => (s.id === resumed.scan.id ? resumed.scan : s)));
          setNoticeMsg(
            t('adminDiscovery.oauthAutoResumedNotice', { seq: resumed.scan.lastCheckpointSeq })
          );
          void runSteppingLoop(resumed.scan.id);
        }
      } else if (outcome.status === 'transport_error') {
        setPreflightResult(null);
        setErrorMsg(outcome.errorMessage);
      } else if (outcome.reason === 'expired') {
        setPreflightResult(null);
        setErrorMsg(t('adminDiscovery.tokenExpiredBanner'));
      }
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof AdminDriveAuthError || err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('Failed to authorize Google Drive');
      }
    } finally {
      if (mountedRef.current) {
        setConnectingGoogle(false);
      }
    }
  }

  async function handleDisconnectGoogleDrive() {
    loopStopRequestedRef.current = true;
    await disconnectAdminGoogleDrive();
    if (!mountedRef.current) return;
    setPreflightResult(null);
    setDiagnosticsBundle(null);
    setErrorMsg(null);
    setNoticeMsg(null);
  }

  async function handleRunPreflight() {
    if (connectingGoogle) return;
    setPreflightLoading(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const outcome = await executeAdminDrivePreflight({ folderUrl });
      if (!mountedRef.current) return;

      setDiagnosticsBundle(outcome.diagnostics);

      if (outcome.status === 'no_token') {
        setPreflightResult(null);
        setErrorMsg(
          outcome.reason === 'expired'
            ? t('adminDiscovery.tokenExpiredBanner')
            : t('adminDiscovery.connectBeforeVerifyHint')
        );
        return;
      }

      if (outcome.status === 'transport_error') {
        setPreflightResult(null);
        setErrorMsg(outcome.errorMessage);
        return;
      }

      setPreflightResult(outcome.preflight);
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Preflight check failed');
    } finally {
      if (mountedRef.current) {
        setPreflightLoading(false);
      }
    }
  }

  async function handleStartScan() {
    setStartingScan(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    setStagePreview(null);
    setStagedBatchResult(null);

    try {
      const token = getAdminDriveToken();
      if (!token) {
        const snapshot = checkAdminDriveTokenExpiry();
        setErrorMsg(
          snapshot.isExpired
            ? t('adminDiscovery.tokenExpiredBanner')
            : t('adminDiscovery.connectBeforeVerifyHint')
        );
        return;
      }

      const detail = await apiFetchWithGoogleToken<DriveDiscoveryScanDetail>(
        '/api/admin/drive-discovery/scans',
        token,
        {
          method: 'POST',
          body: JSON.stringify({ folderUrl, studyYear }),
        }
      );
      if (!mountedRef.current) return;
      setActiveScanDetail(detail);
      setScansList((prev) => [detail.scan, ...prev.filter((s) => s.id !== detail.scan.id)]);
      setSubtab('inventory');
      void runSteppingLoop(detail.scan.id);
    } catch (err) {
      if (!mountedRef.current) return;
      if (err instanceof ApiClientError && err.status === 401) {
        clearAdminDriveTokenOnExpiry();
      }
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to start scan');
    } finally {
      if (mountedRef.current) {
        setStartingScan(false);
      }
    }
  }

  async function handlePauseScan() {
    if (!activeScanDetail) return;
    loopStopRequestedRef.current = true;
    try {
      const detail = await apiFetch<DriveDiscoveryScanDetail>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/pause`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (!mountedRef.current) return;
      setActiveScanDetail(detail);
      setScansList((prev) => prev.map((s) => (s.id === detail.scan.id ? detail.scan : s)));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Pause failed');
    }
  }

  async function handleCancelScan() {
    if (!activeScanDetail) return;
    loopStopRequestedRef.current = true;
    try {
      const detail = await apiFetch<DriveDiscoveryScanDetail>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/cancel`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (!mountedRef.current) return;
      setActiveScanDetail(detail);
      setScansList((prev) => prev.map((s) => (s.id === detail.scan.id ? detail.scan : s)));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Cancel failed');
    }
  }

  async function handleResumeScan() {
    if (!activeScanDetail) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    const token = getAdminDriveToken();
    if (!token) {
      setErrorMsg(t('adminDiscovery.tokenExpiredBanner'));
      return;
    }
    try {
      const detail = await apiFetch<DriveDiscoveryScanDetail>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/resume`,
        { method: 'POST', body: JSON.stringify({}) }
      );
      if (!mountedRef.current) return;
      setActiveScanDetail(detail);
      setScansList((prev) => prev.map((s) => (s.id === detail.scan.id ? detail.scan : s)));
      if (detail.scan.status !== 'completed' && detail.scan.status !== 'cancelled') {
        void runSteppingLoop(detail.scan.id);
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Resume failed');
    }
  }

  async function handleSelectScan(scanId: string) {
    loopStopRequestedRef.current = true;
    setStagePreview(null);
    setStagedBatchResult(null);
    setErrorMsg(null);
    try {
      const detail = await apiFetch<DriveDiscoveryScanDetail>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(scanId)}`
      );
      if (!mountedRef.current) return;
      setActiveScanDetail(detail);
      hydrateReviewDecisionsFromDetail(detail, true);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load scan details');
    }
  }

  async function handleStagePreview() {
    if (!activeScanDetail) return;
    setStagingBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<DriveDiscoveryStagedPreview>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/stage-preview`,
        {
          method: 'POST',
          body: JSON.stringify({
            universityId: stagingUniversityId || null,
            semesterOverrides,
            sourceReference: stagingSourceRef.trim() || undefined,
          }),
        }
      );
      if (!mountedRef.current) return;
      setStagePreview(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Staging preview failed');
    } finally {
      if (mountedRef.current) {
        setStagingBusy(false);
      }
    }
  }

  async function handleStageApply() {
    if (!activeScanDetail) return;
    setStagingBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<DriveDiscoveryStagedApplyResult>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(activeScanDetail.scan.id)}/stage-apply`,
        {
          method: 'POST',
          body: JSON.stringify({
            universityId: stagingUniversityId || null,
            semesterOverrides,
            sourceReference: stagingSourceRef.trim() || undefined,
          }),
        }
      );
      if (!mountedRef.current) return;
      setStagedBatchResult(res);
      await loadScansAndBatches(activeScanDetail.scan.id);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Staging import failed');
    } finally {
      if (mountedRef.current) {
        setStagingBusy(false);
      }
    }
  }

  async function handleApproveBatch(batchId: string) {
    setStagingBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await apiFetch(`/api/admin/curriculum/import/batches/${encodeURIComponent(batchId)}/approve`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      if (!mountedRef.current) return;
      setNoticeMsg(t('adminDiscovery.stagingApprovedNotice', { batchId }));
      await loadScansAndBatches(activeScanDetail?.scan.id);
      await onCurriculumChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Batch approval failed');
    } finally {
      if (mountedRef.current) {
        setStagingBusy(false);
      }
    }
  }

  const scan = activeScanDetail?.scan ?? null;
  const inventory = activeScanDetail?.inventory ?? null;

  const filteredModules = useMemo(() => {
    if (!inventory) return [];
    const q = moduleSearch.trim().toLowerCase();
    return inventory.modules.filter((m) => {
      if (moduleFilter === 'new_or_demo') {
        if (
          m.dbComparison.status !== 'new_addition' &&
          m.dbComparison.status !== 'replaces_demo_only'
        ) {
          return false;
        }
      } else if (moduleFilter === 'corrections') {
        if (m.dbComparison.status !== 'correction_needed') return false;
      } else if (moduleFilter === 'unconfirmed_sem') {
        if (m.detectedSemester !== null) return false;
      }

      if (!q) return true;
      return (
        m.moduleName.toLowerCase().includes(q) ||
        m.promos.some((p) => p.toLowerCase().includes(q)) ||
        m.chapters.some((c) => c.title.toLowerCase().includes(q))
      );
    });
  }, [inventory, moduleFilter, moduleSearch]);

  function formatScanStatus(status: DriveDiscoveryScanSummary['status']): string {
    switch (status) {
      case 'running':
        return t('adminDiscovery.statusRunning');
      case 'paused':
        return t('adminDiscovery.statusPaused');
      case 'cancelled':
        return t('adminDiscovery.statusCancelled');
      case 'completed':
        return t('adminDiscovery.statusCompleted');
      default:
        return t('adminDiscovery.statusFailed');
    }
  }

  const showGcpSetupHint =
    preflightResult &&
    !preflightResult.ok &&
    (preflightResult.blockerCode === 'DRIVE_API_DISABLED' ||
      preflightResult.blockerCode === 'INSUFFICIENT_SCOPE' ||
      preflightResult.blockerCode === 'FOLDER_NOT_FOUND_OR_NO_ACCESS');

  return (
    <div className="space-y-6">
      {/* Header & Interactive Read-Only Google OAuth Connection */}
      <section className="w-full min-w-0 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        {/* Row 1: Full-width Title & Description Block */}
        <div className="w-full min-w-0 space-y-1.5" data-testid="admin-drive-header-copy">
          <div className="flex items-start gap-2.5">
            <FolderSearch className="w-5 h-5 text-[var(--ph-primary)] shrink-0 mt-0.5" />
            <h2 className="text-base font-semibold text-[var(--ph-text)]">
              {t('adminDiscovery.title')}
            </h2>
          </div>
          <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
            {t('adminDiscovery.subtitle')}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] leading-relaxed">
            {t('adminDiscovery.readonlyNotice')}
          </p>
        </div>

        {/* Row 2: Separate OAuth Action Buttons Row */}
        <div
          className="w-full flex flex-wrap items-center gap-2.5"
          data-testid="admin-drive-oauth-actions"
        >
          {hasValidToken || isTokenExpired ? (
            <>
              <Button
                type="button"
                variant={isTokenExpired ? 'primary' : 'outline'}
                size="sm"
                disabled={connectingGoogle}
                onClick={() => void handleConnectGoogleDrive()}
                data-testid="admin-drive-reconnect-btn"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${connectingGoogle ? 'animate-spin' : ''}`} />
                <span>{t('adminDiscovery.reconnectBtn')}</span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleDisconnectGoogleDrive()}
                data-testid="admin-drive-disconnect-btn"
              >
                <Unplug className="w-3.5 h-3.5" />
                <span>{t('adminDiscovery.disconnectBtn')}</span>
              </Button>
            </>
          ) : (
            <button
              type="button"
              className="gsi-material-button"
              disabled={connectingGoogle}
              onClick={() => void handleConnectGoogleDrive()}
              data-testid="admin-drive-connect-btn"
            >
              <div className="gsi-material-button-state" />
              <div className="gsi-material-button-content-wrapper">
                <div className="gsi-material-button-icon">
                  <GoogleMarkIcon />
                </div>
                <span className="gsi-material-button-contents">
                  {connectingGoogle
                    ? t('adminDiscovery.connectingBtn')
                    : t('adminDiscovery.connectBtn')}
                </span>
              </div>
            </button>
          )}
        </div>

        {/* Row 3: Full-width Connection & Token Status Row */}
        <div
          data-testid="admin-drive-connection-status"
          className="w-full min-w-0 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-[var(--ph-text-muted)]"
        >
          {hasValidToken ? (
            <>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--ph-success)] shrink-0" />
                <span>
                  {t('adminDiscovery.connectedAsLabel')}:{' '}
                  <strong className="text-[var(--ph-text)] break-all">
                    {googleAccount?.email || googleAccount?.displayName || 'Google Account'}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span className="text-[var(--ph-success)] font-medium">
                  {t('adminDiscovery.tokenValidMinutes', {
                    minutes: Math.max(1, Math.ceil(tokenSnapshot.remainingSeconds / 60)),
                  })}
                </span>
              </div>
              <span className="text-[var(--ph-text-subtle)]">
                {t('adminDiscovery.tokenVolatileNote')}
              </span>
            </>
          ) : isTokenExpired ? (
            <>
              <span className="text-[var(--ph-accent)] font-medium min-w-0">
                {t('adminDiscovery.tokenExpiredState', {
                  account:
                    googleAccount?.email || googleAccount?.displayName || 'Google Account',
                })}
              </span>
              <span className="text-[var(--ph-text-subtle)]">
                {t('adminDiscovery.tokenVolatileNote')}
              </span>
            </>
          ) : (
            <>
              <span>{t('adminDiscovery.disconnectedState')}</span>
              <span className="text-[var(--ph-text-subtle)]">
                {t('adminDiscovery.tokenVolatileNote')}
              </span>
            </>
          )}
        </div>

        {/* Target Folder & Launch Controls */}
        <div className="border-t border-[var(--ph-border)] pt-4 space-y-3">
          <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-end">
            <div className="flex-1 min-w-0">
              <label
                htmlFor="discovery-folder-url"
                className="block text-xs font-medium text-[var(--ph-text)] mb-1"
              >
                {t('adminDiscovery.folderUrlLabel')}
              </label>
              <Input
                id="discovery-folder-url"
                type="url"
                dir="ltr"
                value={folderUrl}
                onChange={(e) => setFolderUrl(e.target.value)}
                className="font-mono-tabular text-xs w-full"
              />
            </div>

            <div className="w-full md:w-48 shrink-0">
              <label
                htmlFor="discovery-study-year"
                className="block text-xs font-medium text-[var(--ph-text)] mb-1"
              >
                {t('adminDiscovery.studyYearLabel')}
              </label>
              <SelectField
                id="discovery-study-year"
                value={String(studyYear)}
                onChange={(e) => setStudyYear(Number(e.target.value))}
              >
                {[1, 2, 3, 4, 5, 6].map((y) => (
                  <option key={y} value={y}>
                    {t('adminDiscovery.studyYearOption', { year: y })}
                  </option>
                ))}
              </SelectField>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="md"
              disabled={preflightLoading || connectingGoogle || !hasValidToken}
              onClick={() => void handleRunPreflight()}
              data-testid="admin-drive-verify-btn"
            >
              <ShieldAlert className="w-4 h-4" />
              <span>
                {preflightLoading
                  ? t('adminDiscovery.preflightChecking')
                  : t('adminDiscovery.preflightBtn')}
              </span>
            </Button>

            <Button
              type="button"
              variant="primary"
              size="md"
              disabled={!hasValidToken || connectingGoogle || startingScan || isSteppingLoop}
              onClick={() => void handleStartScan()}
              data-testid="admin-drive-start-scan-btn"
            >
              <Play className="w-4 h-4" />
              <span>
                {startingScan ? t('adminDiscovery.startingScanBtn') : t('adminDiscovery.startScanBtn')}
              </span>
            </Button>
          </div>
        </div>

        {/* Explicit Expired Token Prompt */}
        {isTokenExpired ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-accent)] bg-[var(--ph-accent-soft)] px-4 py-3 text-xs text-[var(--ph-text)] flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)] shrink-0 mt-0.5" />
              <span>{t('adminDiscovery.tokenExpiredBanner')}</span>
            </div>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={connectingGoogle}
              onClick={() => void handleConnectGoogleDrive()}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${connectingGoogle ? 'animate-spin' : ''}`} />
              <span>{t('adminDiscovery.reconnectBtn')}</span>
            </Button>
          </div>
        ) : null}

        {/* Preflight Result & Actionable GCP Setup Notice */}
        {preflightResult ? (
          <div
            role={preflightResult.ok ? 'status' : 'alert'}
            className={`rounded-lg border px-4 py-3 text-xs space-y-1.5 ${
              preflightResult.ok
                ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)] text-[var(--ph-text)]'
                : 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)] text-[var(--ph-text)]'
            }`}
          >
            <div className="flex flex-wrap items-center gap-2 font-semibold">
              {preflightResult.ok ? (
                <CheckCircle2 className="w-4 h-4 text-[var(--ph-success)] shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />
              )}
              <span>
                {preflightResult.ok
                  ? t('adminDiscovery.preflightReadyLabel')
                  : t('adminDiscovery.preflightBlockedLabel')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">{preflightResult.blockerCode}</span>
              {preflightResult.folderName ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{preflightResult.folderName}</span>
                </>
              ) : null}
            </div>
            <p className="text-[var(--ph-text-muted)] leading-relaxed">{preflightResult.message}</p>
            {!preflightResult.ok &&
            (preflightResult.googleHttpStatus || preflightResult.googleErrorMessage) ? (
              <p className="text-[var(--ph-text-subtle)] font-mono-tabular leading-relaxed">
                <strong className="text-[var(--ph-text)]">
                  {t('adminDiscovery.googleApiDetailLabel')}:{' '}
                </strong>
                {preflightResult.googleHttpStatus ? `HTTP ${preflightResult.googleHttpStatus}` : ''}
                {preflightResult.googleErrorReason ? ` · ${preflightResult.googleErrorReason}` : ''}
                {preflightResult.googleErrorMessage ? ` — ${preflightResult.googleErrorMessage}` : ''}
              </p>
            ) : null}
            {showGcpSetupHint ? (
              <p className="text-[var(--ph-text-muted)] leading-relaxed pt-1 border-t border-[var(--ph-border)]">
                <strong className="text-[var(--ph-text)]">
                  {t('adminDiscovery.gcpSetupHintTitle')}:{' '}
                </strong>
                {t('adminDiscovery.gcpSetupHintBody')}
              </p>
            ) : null}
          </div>
        ) : null}

        {/* Admin-Only Safe Preflight Diagnostics (Client + Server stages, zero raw token) */}
        {diagnosticsBundle ? (
          <div
            data-testid="admin-drive-diagnostics-panel"
            className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 text-xs space-y-3"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ph-border)] pb-2">
              <span className="font-semibold text-[var(--ph-text)]">
                {t('adminDiscovery.diagTitle')}
              </span>
              <div className="flex flex-wrap items-center gap-3 font-mono-tabular text-[11px] text-[var(--ph-text-muted)]">
                <span>
                  {t('adminDiscovery.diagCorrelationLabel')}:{' '}
                  <strong className="text-[var(--ph-text)]">
                    {diagnosticsBundle.correlationId}
                  </strong>
                </span>
                <span>
                  {t('adminDiscovery.diagFailedStageLabel')}:{' '}
                  <strong
                    className={
                      diagnosticsBundle.client.failedStage === 'none'
                        ? 'text-[var(--ph-success)]'
                        : 'text-[var(--ph-danger)]'
                    }
                  >
                    {diagnosticsBundle.client.failedStage}
                  </strong>
                </span>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {/* CLIENT STAGES */}
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 space-y-1.5">
                <p className="font-semibold text-[var(--ph-text)]">
                  {t('adminDiscovery.diagClientHeading')}
                </p>
                <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[11px]">
                  <dt className="text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagTokenStatusLabel')}
                  </dt>
                  <dd className="font-mono-tabular text-[var(--ph-text)]">
                    {diagnosticsBundle.client.tokenManagerStatus}
                  </dd>
                  <dt className="text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagTokenPresentLabel')}
                  </dt>
                  <dd className="font-mono-tabular text-[var(--ph-text)]">
                    {String(diagnosticsBundle.client.tokenPresent)}
                  </dd>
                  <dt className="text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagTokenExpiredLabel')}
                  </dt>
                  <dd className="font-mono-tabular text-[var(--ph-text)]">
                    {String(diagnosticsBundle.client.tokenExpired)}
                  </dd>
                  <dt className="text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagContentTypeSentLabel')}
                  </dt>
                  <dd className="font-mono-tabular text-[var(--ph-text)]">
                    {diagnosticsBundle.client.contentTypeSent}
                  </dd>
                  <dt className="text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagBodyIncludesTokenLabel')}
                  </dt>
                  <dd className="font-mono-tabular text-[var(--ph-text)]">
                    {String(diagnosticsBundle.client.requestBodyIncludesToken)}
                  </dd>
                </dl>
                {diagnosticsBundle.client.clientErrorMessage ? (
                  <p className="text-[11px] text-[var(--ph-danger)] pt-1 border-t border-[var(--ph-border)] break-words">
                    {diagnosticsBundle.client.clientErrorMessage}
                  </p>
                ) : null}
              </div>

              {/* SERVER STAGES */}
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 space-y-1.5">
                <p className="font-semibold text-[var(--ph-text)]">
                  {t('adminDiscovery.diagServerHeading')}
                </p>
                {diagnosticsBundle.server ? (
                  <>
                    <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-[11px]">
                      <dt className="text-[var(--ph-text-muted)]">
                        {t('adminDiscovery.diagJsonParsedLabel')}
                      </dt>
                      <dd className="font-mono-tabular text-[var(--ph-text)]">
                        {String(diagnosticsBundle.server.jsonBodyParsed)}
                      </dd>
                      <dt className="text-[var(--ph-text-muted)]">
                        {t('adminDiscovery.diagTokenReceivedLabel')}
                      </dt>
                      <dd className="font-mono-tabular text-[var(--ph-text)]">
                        {String(diagnosticsBundle.server.tokenReceived)} (
                        {diagnosticsBundle.server.tokenSource})
                      </dd>
                      <dt className="text-[var(--ph-text-muted)]">
                        {t('adminDiscovery.diagTokenAcceptedLabel')}
                      </dt>
                      <dd className="font-mono-tabular text-[var(--ph-text)]">
                        {String(diagnosticsBundle.server.tokenAcceptedByValidation)}
                      </dd>
                      <dt className="text-[var(--ph-text-muted)]">
                        {t('adminDiscovery.diagScopeConfirmedLabel')}
                      </dt>
                      <dd className="font-mono-tabular text-[var(--ph-text)]">
                        {diagnosticsBundle.server.hasDriveReadonlyScope === null
                          ? 'n/a'
                          : String(diagnosticsBundle.server.hasDriveReadonlyScope)}
                      </dd>
                      <dt className="text-[var(--ph-text-muted)]">
                        {t('adminDiscovery.diagGoogleHttpStatusLabel')}
                      </dt>
                      <dd className="font-mono-tabular text-[var(--ph-text)]">
                        {diagnosticsBundle.server.googleApiHttpStatus ?? 'null'}
                      </dd>
                    </dl>
                    {(diagnosticsBundle.server.googleErrorReason ||
                      diagnosticsBundle.server.googleErrorMessage) ? (
                      <p className="text-[11px] text-[var(--ph-text-muted)] pt-1 border-t border-[var(--ph-border)] break-words">
                        <strong className="text-[var(--ph-text)]">
                          {t('adminDiscovery.diagGoogleErrorLabel')}:{' '}
                        </strong>
                        {diagnosticsBundle.server.googleErrorReason || '—'} —{' '}
                        {diagnosticsBundle.server.googleErrorMessage || '—'}
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-[11px] text-[var(--ph-text-muted)]">
                    {t('adminDiscovery.diagNoServerResponse')}
                  </p>
                )}
              </div>
            </div>
          </div>
        ) : null}
      </section>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)] flex items-start gap-2"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorMsg}</span>
        </div>
      ) : null}

      {noticeMsg ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] px-4 py-3 text-sm text-[var(--ph-text)] flex items-start gap-2"
        >
          <CheckCircle2 className="w-4 h-4 text-[var(--ph-success)] shrink-0 mt-0.5" />
          <span>{noticeMsg}</span>
        </div>
      ) : null}

      {/* Active Scan Progress & History Switcher */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ph-text-muted)]">
            <label htmlFor="discovery-scan-history" className="font-medium text-[var(--ph-text)]">
              {t('adminDiscovery.recentScansLabel')}:
            </label>
            {scansList.length > 0 ? (
              <SelectField
                id="discovery-scan-history"
                value={scan?.id ?? ''}
                onChange={(e) => void handleSelectScan(e.target.value)}
                className="w-full sm:w-auto sm:min-w-[260px] text-xs"
              >
                {scansList.map((s) => (
                  <option key={s.id} value={s.id}>
                    {`${s.rootFolderName} · Y${s.studyYear} · ${formatScanStatus(s.status)} (${t('adminDiscovery.filesCountShort', { count: s.filesDiscoveredCount })})`}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </div>

          {scan ? (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {scan.status === 'running' && isSteppingLoop ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handlePauseScan()}
                  data-testid="admin-drive-pause-btn"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>{t('adminDiscovery.pauseScanBtn')}</span>
                </Button>
              ) : null}

              {(scan.status === 'paused' ||
                scan.status === 'failed' ||
                (scan.status === 'running' && !isSteppingLoop)) ? (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  disabled={!hasValidToken || connectingGoogle || isSteppingLoop}
                  onClick={() => void handleResumeScan()}
                  data-testid="admin-drive-resume-btn"
                >
                  <Play className="w-3.5 h-3.5" />
                  <span>{t('adminDiscovery.resumeScanBtn')}</span>
                </Button>
              ) : null}

              {scan.status === 'running' || scan.status === 'paused' ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void handleCancelScan()}
                  data-testid="admin-drive-cancel-btn"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>{t('adminDiscovery.cancelScanBtn')}</span>
                </Button>
              ) : null}

              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void loadScansAndBatches(scan.id)}
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>{t('adminDiscovery.refreshScanBtn')}</span>
              </Button>
            </div>
          ) : null}
        </div>

        {!scan ? (
          <p className="text-sm text-[var(--ph-text-muted)] py-3">{t('adminDiscovery.noScansYet')}</p>
        ) : (
          <div className="space-y-4">
            {/* Scan Status Line & Durable Checkpoint Metadata */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ph-text-muted)]">
              <div className="flex flex-wrap items-center gap-2">
                <strong
                  className={
                    scan.status === 'completed'
                      ? 'text-[var(--ph-success)]'
                      : scan.status === 'paused' || scan.status === 'failed'
                        ? 'text-[var(--ph-accent)]'
                        : 'text-[var(--ph-primary)]'
                  }
                >
                  {formatScanStatus(scan.status)}
                </strong>
                <span aria-hidden="true">·</span>
                <span>{scan.rootFolderName}</span>
                {scan.connectedGoogleEmail ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{scan.connectedGoogleEmail}</span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span className="font-mono-tabular">
                  {scan.updatedAt.slice(0, 19).replace('T', ' ')} UTC
                </span>
              </div>

              <div
                data-testid="admin-drive-checkpoint-meta"
                className="flex flex-wrap items-center gap-2 text-[11px] font-mono-tabular text-[var(--ph-text-subtle)]"
              >
                <span>{t('adminDiscovery.unlimitedDurationBadge')}</span>
                <span aria-hidden="true">·</span>
                <span>
                  {t('adminDiscovery.phaseLabel')}: <strong className="text-[var(--ph-text)]">{scan.currentPhase}</strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  {t('adminDiscovery.checkpointSeqLabel', { seq: scan.lastCheckpointSeq })}
                </span>
                {scan.pendingFilesCount > 0 ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('adminDiscovery.pendingFilesQueueLabel')}: {scan.pendingFilesCount}
                    </span>
                  </>
                ) : null}
                {scan.retryCount > 0 ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('adminDiscovery.retriesCountLabel')}: {scan.retryCount}
                    </span>
                  </>
                ) : null}
              </div>
            </div>

            {scan.pauseReason === 'oauth_expired' || scan.errorMessage === 'GOOGLE_TOKEN_EXPIRED' ? (
              <div
                role="alert"
                className="rounded-lg border border-[var(--ph-accent)] bg-[var(--ph-accent-soft)] px-4 py-2.5 text-xs text-[var(--ph-text)]"
              >
                {t('adminDiscovery.tokenExpiredBanner')}
              </div>
            ) : scan.pauseReason === 'server_restart' ? (
              <div
                role="status"
                className="rounded-lg border border-[var(--ph-accent)] bg-[var(--ph-accent-soft)] px-4 py-2.5 text-xs text-[var(--ph-text)]"
              >
                <strong>{t('adminDiscovery.pauseReasonLabel')}:</strong>{' '}
                {t('adminDiscovery.pauseReasonRestart')}
              </div>
            ) : scan.errorMessage ? (
              <div
                role="alert"
                className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-2.5 text-xs text-[var(--ph-danger)]"
              >
                {scan.errorMessage}
              </div>
            ) : null}

            {/* Tabular Progress Metrics */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 border-t border-[var(--ph-border)] pt-3">
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricFolders')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {scan.foldersScannedCount}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricPending')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {scan.pendingFoldersCount}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricFilesDiscovered')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {scan.filesDiscoveredCount}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricFilesInspected')}
                </p>
                <p className="text-base font-semibold font-mono-tabular text-[var(--ph-success)]">
                  {scan.filesInspectedCount}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricUnreadable')}
                </p>
                <p className="text-base font-semibold font-mono-tabular text-[var(--ph-accent)]">
                  {scan.filesUnreadableCount}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricPromos')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {inventory?.totals.promosCount ?? 0}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricModules')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {inventory?.totals.modulesCount ?? 0}
                </p>
              </div>
              <div className="flex flex-col justify-between">
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('adminDiscovery.metricChapters')}
                </p>
                <p className="text-base font-semibold font-mono-tabular">
                  {inventory?.totals.chaptersDiscoveredCount ?? 0}
                </p>
              </div>
            </div>

            {scan.currentPath ? (
              <p className="text-xs text-[var(--ph-text-subtle)] truncate">
                <span>{t('adminDiscovery.currentPathLabel')}:</span>{' '}
                <span dir="ltr" className="font-mono-tabular inline-block">
                  {scan.currentPath}
                </span>
              </p>
            ) : null}
          </div>
        )}
      </section>

      {/* Evidence Views (4 Subtabs) */}
      {inventory ? (
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-5">
          {/* Subtab Navigation */}
          <div
            role="tablist"
            aria-label={t('adminDiscovery.title')}
            className="flex flex-wrap items-center gap-1.5 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]"
          >
            {(
              [
                {
                  id: 'inventory',
                  label: `${t('adminDiscovery.tabInventory')} (${inventory.modules.length})`,
                },
                {
                  id: 'diff',
                  label: `${t('adminDiscovery.tabDiff')} (${
                    inventory.diffSummary.proposedAdditions.length +
                    inventory.diffSummary.proposedCorrections.length
                  })`,
                },
                {
                  id: 'unreadable',
                  label: `${t('adminDiscovery.tabUnreadable')} (${inventory.unreadableFiles.length})`,
                },
                {
                  id: 'staging',
                  label: t('adminDiscovery.tabStaging'),
                },
              ] as const
            ).map((tab) => {
              const active = subtab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSubtab(tab.id)}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs border border-[var(--ph-border)]'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* SUBTAB 1: DISCOVERED INVENTORY */}
          {subtab === 'inventory' ? (
            <div className="space-y-6">
              {/* Promos table + Promo Differences */}
              <div className="space-y-3">
                <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                  {t('adminDiscovery.promosSectionTitle')}
                </h3>
                <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                      <tr>
                        <th className="px-3 py-2 font-medium text-start">
                          {t('adminDiscovery.colPromo')}
                        </th>
                        <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                          {t('adminDiscovery.colModules')}
                        </th>
                        <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                          {t('adminDiscovery.colFiles')}
                        </th>
                        <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                          {t('adminDiscovery.colInspected')}
                        </th>
                        <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                          {t('adminDiscovery.colUnreadable')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ph-border)]">
                      {inventory.promos.map((p) => (
                        <tr key={p.promoLabel} className="hover:bg-[var(--ph-surface-subtle)]">
                          <td className="px-3 py-2 font-medium text-[var(--ph-text)]">
                            {p.promoLabel}
                          </td>
                          <td className="px-3 py-2 text-end font-mono-tabular">
                            {p.moduleNames.length}
                          </td>
                          <td className="px-3 py-2 text-end font-mono-tabular">{p.totalFiles}</td>
                          <td className="px-3 py-2 text-end font-mono-tabular text-[var(--ph-success)]">
                            {p.inspectedFiles}
                          </td>
                          <td className="px-3 py-2 text-end font-mono-tabular text-[var(--ph-accent)]">
                            {p.unreadableFiles}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {inventory.promoDifferences.length > 0 ? (
                  <div className="space-y-1.5 pt-1">
                    <p className="text-xs font-medium text-[var(--ph-text)]">
                      {t('adminDiscovery.promoDiffTitle')}
                    </p>
                    <ul className="space-y-1 text-xs text-[var(--ph-text-muted)]">
                      {inventory.promoDifferences.map((diff) => (
                        <li key={diff.moduleName} className="flex flex-wrap items-center gap-1.5">
                          <strong className="text-[var(--ph-text)]">{diff.moduleName}</strong>
                          {diff.missingFromPromos.length > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {t('adminDiscovery.promoPresentIn')}: {diff.presentInPromos.join(', ')}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="text-[var(--ph-accent)]">
                                {t('adminDiscovery.promoMissingFrom')}:{' '}
                                {diff.missingFromPromos.join(', ')}
                              </span>
                            </>
                          ) : null}
                          {diff.variantNotes && diff.variantNotes.length > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-[var(--ph-text-subtle)]">
                                {diff.variantNotes.join(' | ')}
                              </span>
                            </>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {/* Excluded structural/organizational containers */}
                {inventory.excludedContainers && inventory.excludedContainers.length > 0 ? (
                  <div className="pt-2 border-t border-[var(--ph-border)] space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs text-[var(--ph-text-muted)]">
                        <strong className="text-[var(--ph-text)]">
                          {t('adminDiscovery.excludedContainersTitle', {
                            count: inventory.excludedContainers.length,
                          })}
                        </strong>{' '}
                        — {t('adminDiscovery.excludedContainersDesc')}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        aria-expanded={showExcludedContainers}
                        onClick={() => setShowExcludedContainers((v) => !v)}
                        data-testid="admin-drive-toggle-excluded-btn"
                      >
                        {showExcludedContainers
                          ? t('adminDiscovery.hideDetailsBtn')
                          : t('adminDiscovery.showDetailsBtn')}
                      </Button>
                    </div>
                    {showExcludedContainers ? (
                      <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                        <table className="w-full text-xs text-start">
                          <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                            <tr>
                              <th className="px-3 py-2 font-medium text-start">
                                {t('adminDiscovery.colContainer')}
                              </th>
                              <th className="px-3 py-2 font-medium text-start">
                                {t('adminDiscovery.colCategory')}
                              </th>
                              <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                                {t('adminDiscovery.colFiles')}
                              </th>
                              <th className="px-3 py-2 font-medium text-start">
                                {t('adminDiscovery.colExclusionReason')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--ph-border)]">
                            {inventory.excludedContainers.map((ec) => (
                              <tr key={ec.pathText} className="hover:bg-[var(--ph-surface-subtle)]">
                                <td className="px-3 py-2 text-[var(--ph-text)]">
                                  <div className="font-medium">{ec.folderName}</div>
                                  <div className="text-[11px] text-[var(--ph-text-subtle)] break-all" dir="ltr">
                                    {ec.pathText}
                                  </div>
                                </td>
                                <td className="px-3 py-2 font-mono-tabular text-[var(--ph-text-muted)]">
                                  {ec.category}
                                </td>
                                <td className="px-3 py-2 text-end font-mono-tabular">
                                  {ec.filesCount}
                                </td>
                                <td className="px-3 py-2 text-[var(--ph-text-muted)]">
                                  {ec.reason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {/* Filter Bar */}
              <div className="border-t border-[var(--ph-border)] pt-4 flex flex-col sm:flex-row gap-3 justify-between">
                <div className="relative flex-1 max-w-sm">
                  <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                  <Input
                    type="search"
                    value={moduleSearch}
                    onChange={(e) => setModuleSearch(e.target.value)}
                    placeholder={t('adminDiscovery.searchModulesPlaceholder')}
                    className="ps-9 text-xs"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                  {(
                    [
                      { id: 'all', label: t('adminDiscovery.filterAllModules') },
                      { id: 'new_or_demo', label: t('adminDiscovery.filterNewOrDemo') },
                      { id: 'corrections', label: t('adminDiscovery.filterCorrections') },
                      { id: 'unconfirmed_sem', label: t('adminDiscovery.filterUnconfirmedSem') },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setModuleFilter(opt.id)}
                      className={`px-2.5 py-1 rounded text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        moduleFilter === opt.id
                          ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] border border-[var(--ph-border)]'
                          : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Discovered Modules List */}
              <div className="divide-y divide-[var(--ph-border)] border-t border-[var(--ph-border)]">
                {filteredModules.map((mod) => {
                  const expanded = Boolean(expandedModules[mod.normalizedKey]);
                  return (
                    <div key={mod.normalizedKey} className="py-4 space-y-2.5">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                        <div className="flex-1 space-y-1 min-w-0">
                          <h4 className="text-sm font-semibold text-[var(--ph-text)]">
                            {mod.moduleName}
                          </h4>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--ph-text-muted)]">
                            <span>
                              {mod.detectedSemester
                                ? t('adminDiscovery.semesterConfirmed', {
                                    sem: mod.detectedSemester,
                                  })
                                : t('adminDiscovery.semesterUnconfirmed')}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{t('adminDiscovery.evidenceStatusLabel')}</span>
                            {mod.promos.length > 0 ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>{mod.promos.join(', ')}</span>
                              </>
                            ) : null}
                            {mod.detectedQuestionsCount > 0 ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono-tabular">
                                  {t('adminDiscovery.questionsDetectedLabel', {
                                    count: mod.detectedQuestionsCount,
                                  })}
                                </span>
                              </>
                            ) : null}
                          </div>
                          {mod.observedAliases && mod.observedAliases.length > 1 ? (
                            <p className="text-xs text-[var(--ph-text-subtle)]">
                              <strong className="text-[var(--ph-text-muted)]">
                                {t('adminDiscovery.observedAliasesLabel')}:{' '}
                              </strong>
                              {mod.observedAliases.join(' · ')}
                            </p>
                          ) : null}
                          {mod.classificationReason ? (
                            <p className="text-[11px] text-[var(--ph-text-subtle)]">
                              {mod.classificationReason}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-xs font-mono-tabular text-[var(--ph-text-muted)] shrink-0">
                          <span>
                            {t('adminDiscovery.resourceCours')}: {mod.resourceCounts.cours}
                          </span>
                          <span>
                            {t('adminDiscovery.resourceTd')}: {mod.resourceCounts.td}
                          </span>
                          <span>
                            {t('adminDiscovery.resourceTp')}: {mod.resourceCounts.tp}
                          </span>
                          <span>
                            {t('adminDiscovery.resourceExam')}: {mod.resourceCounts.exam}
                          </span>
                          <span>
                            {t('adminDiscovery.resourceCorrection')}: {mod.resourceCounts.correction}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            aria-expanded={expanded}
                            onClick={() =>
                              setExpandedModules((prev) => ({
                                ...prev,
                                [mod.normalizedKey]: !expanded,
                              }))
                            }
                          >
                            {expanded ? '−' : '+'} {mod.totalFiles}
                          </Button>
                        </div>
                      </div>

                      {mod.missingResourceTypes.length > 0 ? (
                        <p className="text-xs text-[var(--ph-accent)]">
                          {t('adminDiscovery.missingResourcesLabel')}:{' '}
                          {mod.missingResourceTypes.join(', ')}
                        </p>
                      ) : null}

                      {mod.chapters.length > 0 ? (
                        <div className="text-xs text-[var(--ph-text-muted)]">
                          <span className="font-medium text-[var(--ph-text)]">
                            {t('adminDiscovery.chaptersExtractedLabel')} ({mod.chapters.length}):{' '}
                          </span>
                          <span>{mod.chapters.map((c) => c.title).join(' · ')}</span>
                        </div>
                      ) : null}

                      {expanded ? (
                        <div className="pt-2 space-y-4 text-xs">
                          {mod.promoBreakdown && mod.promoBreakdown.length > 0 ? (
                            <div className="space-y-1.5">
                              <p className="font-medium text-[var(--ph-text)]">
                                {t('adminDiscovery.promoBreakdownLabel')}:
                              </p>
                              <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                                <table className="w-full text-xs text-start">
                                  <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                                    <tr>
                                      <th className="px-2.5 py-1.5 font-medium text-start">
                                        {t('adminDiscovery.colPromo')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-start">
                                        {t('adminDiscovery.colObservedNames')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-end font-mono-tabular">
                                        {t('adminDiscovery.resourceCours')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-end font-mono-tabular">
                                        {t('adminDiscovery.resourceTd')}/{t('adminDiscovery.resourceTp')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-end font-mono-tabular">
                                        {t('adminDiscovery.resourceExam')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-end font-mono-tabular">
                                        {t('adminDiscovery.colChapters')}
                                      </th>
                                      <th className="px-2.5 py-1.5 font-medium text-end font-mono-tabular">
                                        {t('adminDiscovery.colFiles')}
                                      </th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-[var(--ph-border)]">
                                    {mod.promoBreakdown.map((pb) => (
                                      <tr key={pb.promoLabel}>
                                        <td className="px-2.5 py-1.5 font-medium text-[var(--ph-text)]">
                                          {pb.promoLabel}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-[var(--ph-text-muted)]">
                                          {pb.observedFolderNames.join(', ') || '—'}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-end font-mono-tabular">
                                          {pb.resourceCounts.cours}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-end font-mono-tabular">
                                          {pb.resourceCounts.td + pb.resourceCounts.tp}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-end font-mono-tabular">
                                          {pb.resourceCounts.exam + pb.resourceCounts.correction}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-end font-mono-tabular">
                                          {pb.chaptersCount}
                                        </td>
                                        <td className="px-2.5 py-1.5 text-end font-mono-tabular">
                                          {pb.totalFiles}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </div>
                          ) : null}

                          <div className="space-y-1.5">
                            <p className="font-medium text-[var(--ph-text)]">
                              {t('adminDiscovery.sourceFilesLabel')}:
                            </p>
                            <ul className="space-y-1">
                              {mod.sourceFiles.map((f) => (
                                <li
                                  key={f.driveFileId}
                                  className="flex flex-wrap items-center justify-between gap-2 py-1 border-b border-[var(--ph-border)] last:border-b-0"
                                >
                                  <span className="text-[var(--ph-text)] break-all" dir="ltr">
                                    {f.pathText}
                                  </span>
                                  <span className="flex items-center gap-2 text-[var(--ph-text-subtle)] shrink-0">
                                    <span>{f.category}</span>
                                    <span aria-hidden="true">·</span>
                                    <span>{f.inspectionStatus}</span>
                                    {f.webViewLink ? (
                                      <a
                                        href={f.webViewLink}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="inline-flex items-center gap-1 text-[var(--ph-primary)] hover:underline"
                                      >
                                        <span>Drive</span>
                                        <ExternalLink className="w-3 h-3" />
                                      </a>
                                    ) : null}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>

              {/* Uncertain classifications flagged for human review */}
              {inventory.uncertainItems && inventory.uncertainItems.length > 0 ? (
                <div
                  data-testid="admin-drive-uncertain-items"
                  className="border-t border-[var(--ph-border)] pt-4 space-y-2.5"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />
                    <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                      {t('adminDiscovery.uncertainItemsTitle', {
                        count: inventory.uncertainItems.length,
                      })}
                    </h3>
                  </div>
                  <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                    <table className="w-full text-xs text-start">
                      <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                        <tr>
                          <th className="px-3 py-2 font-medium text-start">
                            {t('adminDiscovery.colFile')}
                          </th>
                          <th className="px-3 py-2 font-medium text-start">
                            {t('adminDiscovery.colModule')}
                          </th>
                          <th className="px-3 py-2 font-medium text-start">
                            {t('adminDiscovery.colNote')}
                          </th>
                          <th className="px-3 py-2 font-medium text-start">
                            {t('adminDiscovery.colManualReview')}
                          </th>
                          <th className="px-3 py-2 font-medium text-end">
                            {t('adminDiscovery.colLink')}
                          </th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--ph-border)]">
                        {inventory.uncertainItems.map((u) => {
                          const currentReview = itemReviews[u.driveFileId]?.status ?? 'unreviewed';
                          return (
                            <tr key={u.driveFileId} className="hover:bg-[var(--ph-surface-subtle)]">
                              <td className="px-3 py-2 text-[var(--ph-text)]">
                                <div className="font-medium inline-block" dir="ltr">
                                  {u.name}
                                </div>
                                <div className="text-[11px] text-[var(--ph-text-subtle)] break-all" dir="ltr">
                                  {u.pathText}
                                </div>
                              </td>
                              <td className="px-3 py-2 text-[var(--ph-text)]">
                                {u.tentativeModuleName || '—'}
                              </td>
                              <td className="px-3 py-2 text-[var(--ph-text-muted)]">
                                {u.uncertainReason}
                              </td>
                              <td className="px-3 py-2">
                                <SelectField
                                  aria-label={`${t('adminDiscovery.colManualReview')} — ${u.name}`}
                                  value={currentReview}
                                  onChange={(e) => {
                                    const nextStatus = e.target.value as DriveItemReviewStatus;
                                    setItemReviews((prev) => ({
                                      ...prev,
                                      [u.driveFileId]: { status: nextStatus },
                                    }));
                                    if (scan) {
                                      void persistManualReviewPatch(scan.id, {
                                        itemReviews: { [u.driveFileId]: { status: nextStatus } },
                                      });
                                    }
                                  }}
                                  className="text-xs min-w-[130px]"
                                >
                                  <option value="unreviewed">{t('adminDiscovery.reviewStatusUnreviewed')}</option>
                                  <option value="confirmed">{t('adminDiscovery.reviewStatusConfirmed')}</option>
                                  <option value="ignored">{t('adminDiscovery.reviewStatusIgnored')}</option>
                                  <option value="needs_ocr">{t('adminDiscovery.reviewStatusNeedsOcr')}</option>
                                </SelectField>
                              </td>
                              <td className="px-3 py-2 text-end">
                                {u.webViewLink ? (
                                  <a
                                    href={u.webViewLink}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[var(--ph-primary)] hover:underline"
                                  >
                                    <span>Drive</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                ) : (
                                  '—'
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* SUBTAB 2: DB COMPARISON & DIFF */}
          {subtab === 'diff' ? (
            <div className="space-y-6">
              <div className="space-y-2">
                <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                  {t('adminDiscovery.dbStateTitle', { year: inventory.studyYear })}
                </h3>
                <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                  <span>
                    {t('adminDiscovery.dbOfficialVerified')}:{' '}
                    <strong className="text-[var(--ph-success)]">
                      {inventory.currentDbSummary.verifiedOfficialCount}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('adminDiscovery.dbOfficialUnconfirmed')}:{' '}
                    <strong className="text-[var(--ph-text)]">
                      {inventory.currentDbSummary.unconfirmedOfficialCount}
                    </strong>
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('adminDiscovery.dbDemoSeed')}:{' '}
                    <strong className="text-[var(--ph-accent)]">
                      {inventory.currentDbSummary.demoSeedCount}
                    </strong>
                  </span>
                </div>

                {inventory.currentDbSummary.otherYearSameNameMatches.length > 0 ? (
                  <div className="pt-2 space-y-1 text-xs text-[var(--ph-text-muted)]">
                    <p className="font-semibold text-[var(--ph-text)]">
                      {t('adminDiscovery.dbOtherYearIsolatedTitle')}:
                    </p>
                    <ul className="space-y-0.5">
                      {inventory.currentDbSummary.otherYearSameNameMatches.map((m) => (
                        <li key={m.dbModuleId}>
                          {m.discoveredModuleName} — DB: {m.dbTitle} ({m.dbCode}, Y{m.dbStudyYear})
                          {m.isolatedNote ? ` · ${m.isolatedNote}` : ''}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 border-t border-[var(--ph-border)] pt-4">
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.diffAdditionsTitle')} (
                    {inventory.diffSummary.proposedAdditions.length})
                  </h4>
                  {inventory.diffSummary.proposedAdditions.length === 0 ? (
                    <p className="text-xs text-[var(--ph-text-subtle)]">
                      {t('adminDiscovery.diffEmpty')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--ph-border)] text-xs">
                      {inventory.diffSummary.proposedAdditions.map((a) => (
                        <li key={a.moduleName} className="py-2 space-y-0.5">
                          <div className="font-medium text-[var(--ph-text)]">
                            {a.moduleName}
                            {a.observedAliases && a.observedAliases.length > 1 ? (
                              <span className="font-normal text-[var(--ph-text-subtle)]">
                                {' '}
                                ({a.observedAliases.join(', ')})
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[var(--ph-text-muted)]">
                            {a.detectedSemester
                              ? `S${a.detectedSemester}`
                              : t('adminDiscovery.semesterUnconfirmed')}{' '}
                            · {a.chaptersCount} chap. · {a.evidenceFilesCount} files ·{' '}
                            {a.promos.join(', ')}
                          </div>
                          {a.classificationReason ? (
                            <div className="text-[11px] text-[var(--ph-text-subtle)]">
                              {a.classificationReason}
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.diffCorrectionsTitle')} (
                    {inventory.diffSummary.proposedCorrections.length})
                  </h4>
                  {inventory.diffSummary.proposedCorrections.length === 0 ? (
                    <p className="text-xs text-[var(--ph-text-subtle)]">
                      {t('adminDiscovery.diffEmpty')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--ph-border)] text-xs">
                      {inventory.diffSummary.proposedCorrections.map((c) => (
                        <li key={c.dbModuleId} className="py-2 space-y-0.5">
                          <div className="font-medium text-[var(--ph-text)]">
                            {c.moduleName} ({c.dbCode})
                          </div>
                          <div className="text-[var(--ph-text-muted)]">{c.reason}</div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.diffDuplicatesTitle')} (
                    {inventory.diffSummary.duplicates.length})
                  </h4>
                  {inventory.diffSummary.duplicates.length === 0 ? (
                    <p className="text-xs text-[var(--ph-text-subtle)]">
                      {t('adminDiscovery.diffEmpty')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--ph-border)] text-xs">
                      {inventory.diffSummary.duplicates.map((d, idx) => (
                        <li key={`${d.moduleName}-${idx}`} className="py-2 space-y-0.5">
                          <div className="font-medium text-[var(--ph-text)]">{d.moduleName}</div>
                          <div className="text-[var(--ph-text-muted)]">
                            {d.reason} · {d.promos.join(', ')}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.diffMissingDriveTitle')} (
                    {inventory.diffSummary.missingFromDriveButInDb.length})
                  </h4>
                  {inventory.diffSummary.missingFromDriveButInDb.length === 0 ? (
                    <p className="text-xs text-[var(--ph-text-subtle)]">
                      {t('adminDiscovery.diffEmpty')}
                    </p>
                  ) : (
                    <ul className="divide-y divide-[var(--ph-border)] text-xs">
                      {inventory.diffSummary.missingFromDriveButInDb.map((m) => (
                        <li key={m.dbModuleId} className="py-2 flex items-center justify-between gap-2">
                          <span className="font-medium text-[var(--ph-text)]">
                            {m.dbTitle} ({m.dbCode})
                          </span>
                          <span className="text-[var(--ph-text-subtle)]">
                            {m.isDemoSeed ? 'DEMO' : m.verificationStatus}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>
          ) : null}

          {/* SUBTAB 3: UNREADABLE / MANUAL REVIEW */}
          {subtab === 'unreadable' ? (
            <div className="space-y-3">
              <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                {t('adminDiscovery.unreadableTitle')}
              </h3>
              {inventory.unreadableFiles.length === 0 ? (
                <p className="text-xs text-[var(--ph-text-muted)]">
                  {t('adminDiscovery.unreadableEmpty')}
                </p>
              ) : (
                <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                  <table className="w-full text-xs text-start">
                    <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                      <tr>
                        <th className="px-3 py-2 font-medium text-start">
                          {t('adminDiscovery.colFile')}
                        </th>
                        <th className="px-3 py-2 font-medium text-start">
                          {t('adminDiscovery.colStatus')}
                        </th>
                        <th className="px-3 py-2 font-medium text-start">
                          {t('adminDiscovery.colNote')}
                        </th>
                        <th className="px-3 py-2 font-medium text-start">
                          {t('adminDiscovery.colManualReview')}
                        </th>
                        <th className="px-3 py-2 font-medium text-end">
                          {t('adminDiscovery.colLink')}
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ph-border)]">
                      {inventory.unreadableFiles.map((f) => {
                        const currentReview = itemReviews[f.driveFileId]?.status ?? 'unreviewed';
                        return (
                          <tr key={f.driveFileId} className="hover:bg-[var(--ph-surface-subtle)]">
                            <td className="px-3 py-2 text-[var(--ph-text)]">
                              <div className="font-medium inline-block" dir="ltr">
                                {f.name}
                              </div>
                              <div className="text-[var(--ph-text-subtle)]" dir="ltr">
                                {f.pathText}
                              </div>
                            </td>
                            <td className="px-3 py-2 font-mono-tabular text-[var(--ph-accent)]">
                              {f.inspectionStatus}
                            </td>
                            <td className="px-3 py-2 text-[var(--ph-text-muted)]">
                              {f.inspectionNote}
                            </td>
                            <td className="px-3 py-2">
                              <SelectField
                                aria-label={`${t('adminDiscovery.colManualReview')} — ${f.name}`}
                                value={currentReview}
                                onChange={(e) => {
                                  const nextStatus = e.target.value as DriveItemReviewStatus;
                                  setItemReviews((prev) => ({
                                    ...prev,
                                    [f.driveFileId]: { status: nextStatus },
                                  }));
                                  if (scan) {
                                    void persistManualReviewPatch(scan.id, {
                                      itemReviews: { [f.driveFileId]: { status: nextStatus } },
                                    });
                                  }
                                }}
                                className="text-xs min-w-[130px]"
                              >
                                <option value="unreviewed">{t('adminDiscovery.reviewStatusUnreviewed')}</option>
                                <option value="confirmed">{t('adminDiscovery.reviewStatusConfirmed')}</option>
                                <option value="ignored">{t('adminDiscovery.reviewStatusIgnored')}</option>
                                <option value="needs_ocr">{t('adminDiscovery.reviewStatusNeedsOcr')}</option>
                              </SelectField>
                            </td>
                            <td className="px-3 py-2 text-end">
                              {f.webViewLink ? (
                                <a
                                  href={f.webViewLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="inline-flex items-center gap-1 text-[var(--ph-primary)] hover:underline"
                                >
                                  <span>Drive</span>
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}

          {/* SUBTAB 4: STAGING & EXPLICIT APPROVAL WORKFLOW */}
          {subtab === 'staging' ? (
            <div className="space-y-6">
              <div className="space-y-1 flex flex-wrap items-start justify-between gap-2">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.stagingIntroTitle')}
                  </h3>
                  <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                    {t('adminDiscovery.stagingIntroDesc')}
                  </p>
                </div>
                {reviewSaveStatus !== 'idle' ? (
                  <span
                    data-testid="admin-drive-review-save-status"
                    className="text-[11px] font-medium text-[var(--ph-success)] shrink-0"
                  >
                    {reviewSaveStatus === 'saving'
                      ? t('adminDiscovery.manualReviewSaving')
                      : t('adminDiscovery.manualReviewSavedNotice')}
                  </span>
                ) : null}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="staging-university"
                    className="block text-xs font-medium text-[var(--ph-text)] mb-1"
                  >
                    {t('adminDiscovery.stagingUniversityLabel')}
                  </label>
                  <SelectField
                    id="staging-university"
                    value={stagingUniversityId}
                    onChange={(e) => {
                      const nextUniv = e.target.value;
                      setStagingUniversityId(nextUniv);
                      if (scan) {
                        void persistManualReviewPatch(scan.id, {
                          universityId: nextUniv || null,
                        });
                      }
                    }}
                  >
                    <option value="">{t('adminDiscovery.stagingCommonCoreOption')}</option>
                    {universities.map((u) => (
                      <option key={u.id} value={u.id}>
                        {locale === 'ar' ? u.nameAr : u.nameFr}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <label
                    htmlFor="staging-source-ref"
                    className="block text-xs font-medium text-[var(--ph-text)] mb-1"
                  >
                    {t('adminDiscovery.stagingSourceRefLabel')}
                  </label>
                  <Input
                    id="staging-source-ref"
                    value={stagingSourceRef}
                    onChange={(e) => setStagingSourceRef(e.target.value)}
                    onBlur={(e) => {
                      if (scan) {
                        void persistManualReviewPatch(scan.id, {
                          sourceReference: e.target.value.trim(),
                        });
                      }
                    }}
                    placeholder={`Google Drive Year ${inventory.studyYear} Discovery (${inventory.rootFolderName})`}
                  />
                </div>
              </div>

              {/* Per-module semester confirmation table */}
              <div className="overflow-x-auto border border-[var(--ph-border)] rounded-lg">
                <table className="w-full text-xs text-start">
                  <thead className="bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] border-b border-[var(--ph-border)]">
                    <tr>
                      <th className="px-3 py-2 font-medium text-start">
                        {t('adminDiscovery.colModule')}
                      </th>
                      <th className="px-3 py-2 font-medium text-start">
                        {t('adminDiscovery.colEvidence')}
                      </th>
                      <th className="px-3 py-2 font-medium text-end font-mono-tabular">
                        {t('adminDiscovery.colChapters')}
                      </th>
                      <th className="px-3 py-2 font-medium text-start">
                        {t('adminDiscovery.stagingConfirmSemesterLabel')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--ph-border)]">
                    {inventory.modules
                      .filter((m) => m.dbComparison.status !== 'matches_official')
                      .map((mod) => {
                        const effectiveSem =
                          semesterOverrides[mod.normalizedKey] ?? mod.detectedSemester ?? '';
                        return (
                          <tr key={mod.normalizedKey}>
                            <td className="px-3 py-2 font-medium text-[var(--ph-text)]">
                              {mod.moduleName}
                            </td>
                            <td className="px-3 py-2 text-[var(--ph-text-muted)]">
                              {mod.detectedSemester
                                ? t('adminDiscovery.semesterAuto', { sem: mod.detectedSemester })
                                : t('adminDiscovery.semesterUnconfirmed')}
                            </td>
                            <td className="px-3 py-2 text-end font-mono-tabular">
                              {mod.chapters.length}
                            </td>
                            <td className="px-3 py-2">
                              <SelectField
                                aria-label={`${t('adminDiscovery.stagingConfirmSemesterLabel')} — ${mod.moduleName}`}
                                value={String(effectiveSem)}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setSemesterOverrides((prev) => {
                                    const next = { ...prev };
                                    if (val === '1' || val === '2') {
                                      next[mod.normalizedKey] = Number(val) as 1 | 2;
                                    } else {
                                      delete next[mod.normalizedKey];
                                    }
                                    if (scan) {
                                      void persistManualReviewPatch(scan.id, {
                                        semesterOverrides: next,
                                      });
                                    }
                                    return next;
                                  });
                                }}
                                className="text-xs min-w-[190px]"
                              >
                                <option value="">
                                  {t('adminDiscovery.stagingSemesterSelectUnset')}
                                </option>
                                <option value="1">Semestre 1 (S1)</option>
                                <option value="2">Semestre 2 (S2)</option>
                              </SelectField>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  disabled={stagingBusy}
                  onClick={() => void handleStagePreview()}
                  data-testid="admin-drive-stage-preview-btn"
                >
                  {t('adminDiscovery.stagingPreviewBtn')}
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="md"
                  disabled={stagingBusy}
                  onClick={() => void handleStageApply()}
                  data-testid="admin-drive-stage-apply-btn"
                >
                  {t('adminDiscovery.stagingApplyBtn')}
                </Button>
              </div>

              {stagePreview ? (
                <div className="rounded-lg border border-[var(--ph-border)] p-4 space-y-2 text-xs">
                  <div className="flex flex-wrap items-center gap-3 font-mono-tabular">
                    <span>
                      Modules: <strong>{stagePreview.preview.summary.newModulesCount}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Chapters: <strong>{stagePreview.preview.summary.newChaptersCount}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Duplicates: <strong>{stagePreview.preview.duplicateCount}</strong>
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      Invalid: <strong>{stagePreview.preview.invalidCount}</strong>
                    </span>
                  </div>
                  {stagePreview.skippedNeedsSemesterModules.length > 0 ? (
                    <p className="text-[var(--ph-accent)]">
                      {t('adminDiscovery.stagingSkippedNoSemNotice', {
                        count: stagePreview.skippedNeedsSemesterModules.length,
                      })}
                    </p>
                  ) : null}
                </div>
              ) : null}

              {stagedBatchResult ? (
                <div className="rounded-lg border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-xs space-y-1">
                    <p className="font-semibold text-[var(--ph-text)]">
                      {t('adminDiscovery.stagingBatchCreatedTitle', {
                        batchId: stagedBatchResult.batch.id,
                      })}
                    </p>
                    <p className="text-[var(--ph-text-muted)] font-mono-tabular">
                      +{stagedBatchResult.batch.createdModulesCount} modules · +
                      {stagedBatchResult.batch.createdChaptersCount} chapters
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={stagingBusy}
                    onClick={() => void handleApproveBatch(stagedBatchResult.batch.id)}
                    data-testid="admin-drive-approve-batch-btn"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{t('adminDiscovery.stagingApproveBatchBtn')}</span>
                  </Button>
                </div>
              ) : null}

              {recentBatches.length > 0 ? (
                <div className="border-t border-[var(--ph-border)] pt-4 space-y-2">
                  <h4 className="text-xs font-semibold text-[var(--ph-text)]">
                    {t('adminDiscovery.stagingRecentBatchesTitle')}
                  </h4>
                  <ul className="divide-y divide-[var(--ph-border)] text-xs">
                    {recentBatches.map((b) => (
                      <li
                        key={b.id}
                        className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                      >
                        <div className="space-y-0.5 min-w-0">
                          <div className="font-medium text-[var(--ph-text)] truncate">
                            {b.sourceReference}
                          </div>
                          <div className="text-[var(--ph-text-muted)] font-mono-tabular">
                            {b.id} · {b.status} · +{b.createdModulesCount} mod · +
                            {b.createdChaptersCount} chap
                          </div>
                        </div>
                        {b.status === 'applied' ? (
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={stagingBusy}
                            onClick={() => void handleApproveBatch(b.id)}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{t('adminDiscovery.stagingApproveBatchBtn')}</span>
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
