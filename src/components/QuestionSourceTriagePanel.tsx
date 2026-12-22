import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  FileSearch,
  Filter,
  Loader2,
  Play,
  RotateCcw,
  Save,
  ScanText,
  Search,
  ShieldAlert,
  Sparkles,
  Unplug,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  apiFetchWithGoogleToken,
  ApiClientError,
  reclassifyFalsePacesLocalCourses,
  type AutoTriageAndExtractResponseDto,
  type DriveDiscoveryScanSummary,
  type ModuleItem,
  QUESTION_SOURCE_TRIAGE_STATUSES,
  type QuestionSourceCueFilter,
  type QuestionSourceItemDto,
  type QuestionSourcesResponseDto,
  type QuestionSourceTriageStatus,
  type ReclassifyFalsePacesResult,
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
import { filterQuestionSourceItems } from '../lib/questionSourceTriageHelpers';

interface QuestionSourceTriagePanelProps {
  modules: ModuleItem[];
  defaultScanId?: string;
  onNavigateToReviewQueue?: () => void;
  onQuestionsExtracted?: () => Promise<void> | void;
}

const DEFAULT_Y2_SCAN_ID = 'dscan-80f2cb58-827';

const CANONICAL_Y2_MODULE_CODES = [
  'Y2-ANGLAIS',
  'Y2-BIOCHIMIE',
  'Y2-BIOPHYSIQUE',
  'Y2-BOTANIQUE',
  'Y2-CHIMIE-ANALYTIQUE',
  'Y2-CHIMIE-MINERALE',
  'Y2-CULTURE-GENERALE',
  'Y2-GENETIQUE',
  'Y2-PHYSIOPATHOLOGIE',
];

export function QuestionSourceTriagePanel({
  modules,
  defaultScanId = DEFAULT_Y2_SCAN_ID,
  onNavigateToReviewQueue,
  onQuestionsExtracted,
}: QuestionSourceTriagePanelProps) {
  const { locale, t } = useI18n();

  const tokenSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );
  const hasValidToken = tokenSnapshot.status === 'connected' && tokenSnapshot.hasToken;
  const isTokenExpired = tokenSnapshot.status === 'expired';
  const googleAccount = tokenSnapshot.account;
  const [connectingGoogle, setConnectingGoogle] = useState(false);

  const [scans, setScans] = useState<DriveDiscoveryScanSummary[]>([]);
  const [selectedScanId, setSelectedScanId] = useState<string>(defaultScanId);
  const [data, setData] = useState<QuestionSourcesResponseDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [busyFileId, setBusyFileId] = useState<string | null>(null);
  const [extractBusy, setExtractBusy] = useState(false);
  const [lastRunResult, setLastRunResult] = useState<AutoTriageAndExtractResponseDto | null>(null);

  // Filters
  const [moduleFilter, setModuleFilter] = useState<string>('all');
  const [promoFilter, setPromoFilter] = useState<string>('all');
  const [cueFilter, setCueFilter] = useState<QuestionSourceCueFilter>('all');
  const [statusFilter, setStatusFilter] = useState<QuestionSourceTriageStatus | 'all'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Per-item draft notes & target module edits before saving
  const [draftTargetModules, setDraftTargetModules] = useState<Record<string, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [expandedSummaries, setExpandedSummaries] = useState<Record<string, boolean>>({});
  const [falsePacesPreview, setFalsePacesPreview] = useState<ReclassifyFalsePacesResult | null>(
    null
  );
  const [falsePacesModalOpen, setFalsePacesModalOpen] = useState(false);
  const [reclassifyingPaces, setReclassifyingPaces] = useState(false);

  useEffect(() => {
    checkAdminDriveTokenExpiry();
  }, []);

  const targetModuleOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const code of CANONICAL_Y2_MODULE_CODES) {
      map.set(code, code);
    }
    for (const m of modules) {
      if (m.studyYear === 2 || m.code.startsWith('Y2-')) {
        const label = locale === 'ar' ? m.titleAr : m.titleFr;
        map.set(m.code, `${m.code} — ${label}`);
      }
    }
    return Array.from(map.entries())
      .map(([code, label]) => ({ code, label }))
      .sort((a, b) => a.code.localeCompare(b.code));
  }, [modules, locale]);

  const loadScansAndSources = useCallback(
    async (preferredScanId: string) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const scanRes = await apiFetch<{ scans: DriveDiscoveryScanSummary[] }>(
          '/api/admin/drive-discovery/scans'
        );
        setScans(scanRes.scans);

        const resolvedScan =
          scanRes.scans.find((s) => s.id === preferredScanId) ??
          scanRes.scans.find((s) => s.id === DEFAULT_Y2_SCAN_ID) ??
          scanRes.scans.find((s) => s.status === 'completed') ??
          scanRes.scans[0];

        if (!resolvedScan) {
          setData(null);
          return;
        }

        if (resolvedScan.id !== selectedScanId) {
          setSelectedScanId(resolvedScan.id);
        }

        const sourcesRes = await apiFetch<QuestionSourcesResponseDto>(
          `/api/admin/drive-discovery/scans/${encodeURIComponent(resolvedScan.id)}/question-sources`
        );
        setData(sourcesRes);
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
      } finally {
        setLoading(false);
      }
    },
    [selectedScanId, t]
  );

  useEffect(() => {
    void loadScansAndSources(selectedScanId);
    // Load initial scan sources when selectedScanId changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedScanId]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    return filterQuestionSourceItems(data.items, {
      module: moduleFilter,
      promo: promoFilter,
      cue: cueFilter,
      triageStatus: statusFilter,
      search: searchQuery,
    });
  }, [data, moduleFilter, promoFilter, cueFilter, statusFilter, searchQuery]);

  async function handleConnectGoogleDrive() {
    setConnectingGoogle(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await connectAdminGoogleDrive();
      setNoticeMsg(t('admin.qsourceDriveConnectedNotice'));
    } catch (err) {
      if (err instanceof AdminDriveAuthError || err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setConnectingGoogle(false);
    }
  }

  async function handleDisconnectGoogleDrive() {
    await disconnectAdminGoogleDrive();
  }

  async function handleAutoTriageAndExtract(options?: {
    autoTriageOnly?: boolean;
    purgeAndReextract?: boolean;
    purgeOnly?: boolean;
  }) {
    if (!selectedScanId) return;
    const autoTriageOnly = Boolean(options?.autoTriageOnly);
    const purgeAndReextract = Boolean(options?.purgeAndReextract);
    const purgeOnly = Boolean(options?.purgeOnly);
    setExtractBusy(true);
    setErrorMsg(null);
    setNoticeMsg(null);

    try {
      const currentToken = autoTriageOnly || purgeOnly ? null : getAdminDriveToken();
      const result = await apiFetchWithGoogleToken<AutoTriageAndExtractResponseDto>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/auto-triage-and-extract`,
        currentToken,
        {
          method: 'POST',
          body: JSON.stringify({
            autoTriageOnly,
            purgeAndReextract,
            purgeOnly,
            forceReextract: purgeAndReextract,
          }),
        }
      );
      setData({ summary: result.summary, items: result.items });
      setLastRunResult(result);

      if (
        result.extraction.newQuestionsInReview > 0 ||
        result.extraction.purgedNoisyQuestionsCount > 0 ||
        result.extraction.cleanQuestionsUpdatedInPlace > 0
      ) {
        await onQuestionsExtracted?.();
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'DRIVE_TOKEN_EXPIRED') {
          clearAdminDriveTokenOnExpiry();
        }
        if (
          err.data &&
          typeof err.data === 'object' &&
          'summary' in err.data &&
          Array.isArray(err.data.items)
        ) {
          setData({
            summary: err.data.summary as QuestionSourcesResponseDto['summary'],
            items: err.data.items as QuestionSourceItemDto[],
          });
        }
        setErrorMsg(
          err.code === 'DRIVE_TOKEN_REQUIRED' || err.code === 'DRIVE_TOKEN_EXPIRED'
            ? t('admin.qsourceDriveTokenNeededError')
            : err.message
        );
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setExtractBusy(false);
    }
  }

  async function handleUpdateTriage(
    item: QuestionSourceItemDto,
    nextStatus: QuestionSourceTriageStatus
  ) {
    if (!selectedScanId) return;
    setBusyFileId(item.driveFileId);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const targetModuleCode =
        draftTargetModules[item.driveFileId] !== undefined
          ? draftTargetModules[item.driveFileId] || null
          : item.targetModuleCode ?? null;
      const notes =
        draftNotes[item.driveFileId] !== undefined ? draftNotes[item.driveFileId] : item.notes;

      const updated = await apiFetch<
        QuestionSourcesResponseDto & { updatedItem: QuestionSourceItemDto }
      >(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/question-sources/${encodeURIComponent(item.driveFileId)}/triage`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            triageStatus: nextStatus,
            targetModuleCode,
            notes,
          }),
        }
      );
      setData({ summary: updated.summary, items: updated.items });
      setNoticeMsg(
        t('admin.qsourceSavedNotice', {
          filename: item.name,
          status: getTriageStatusLabel(nextStatus),
        })
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyFileId(null);
    }
  }

  function getTriageStatusLabel(status: QuestionSourceTriageStatus): string {
    switch (status) {
      case 'pending_triage':
        return t('admin.qsourceStatusPending');
      case 'approved_for_extraction':
        return t('admin.qsourceStatusApproved');
      case 'approved_for_qroc':
        return t('admin.qsourceStatusApprovedQroc');
      case 'excluded_external_paces':
        return t('admin.qsourceStatusExcludedPaces');
      case 'excluded_lecture_false_positive':
        return t('admin.qsourceStatusExcludedLecture');
      case 'excluded_no_answer_key':
        return t('admin.qsourceStatusExcludedNoKey');
      case 'needs_ocr':
        return t('admin.qsourceStatusNeedsOcr');
    }
  }

  function getTriageStatusTone(status: QuestionSourceTriageStatus): string {
    switch (status) {
      case 'approved_for_extraction':
      case 'approved_for_qroc':
        return 'text-[var(--ph-primary)] bg-[var(--ph-primary-soft)] border-[var(--ph-primary)]';
      case 'excluded_external_paces':
      case 'excluded_lecture_false_positive':
      case 'excluded_no_answer_key':
        return 'text-[var(--ph-danger)] bg-[var(--ph-danger-soft)] border-[var(--ph-danger)]';
      case 'needs_ocr':
        return 'text-[var(--ph-accent)] bg-[var(--ph-accent-soft)] border-[var(--ph-accent)]';
      case 'pending_triage':
      default:
        return 'text-[var(--ph-text-muted)] bg-[var(--ph-surface-subtle)] border-[var(--ph-border)]';
    }
  }

  async function handlePreviewReclassifyFalsePaces() {
    if (!selectedScanId || reclassifyingPaces) return;
    setReclassifyingPaces(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const preview = await reclassifyFalsePacesLocalCourses(selectedScanId, true);
      setFalsePacesPreview(preview);
      setFalsePacesModalOpen(true);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setReclassifyingPaces(false);
    }
  }

  async function handleConfirmReclassifyFalsePaces() {
    if (!selectedScanId || reclassifyingPaces) return;
    setReclassifyingPaces(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const result = await reclassifyFalsePacesLocalCourses(selectedScanId, false);
      if (result.response) {
        setData(result.response);
      }
      setFalsePacesModalOpen(false);
      setFalsePacesPreview(null);
      setNoticeMsg(
        t('admin.qsourceReclassifyFalsePacesDone', { count: result.reclassifiedCount })
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setReclassifyingPaces(false);
    }
  }

  const summary = data?.summary ?? null;

  return (
    <div className="space-y-5" data-testid="question-source-triage-panel">
      {/* Header Banner & Phase 8.2 Auto-Clean + Extract Action Bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <FileSearch className="w-5 h-5 text-[var(--ph-primary)] shrink-0" />
              <h3 className="text-base font-semibold">
                {t('admin.qsourceHeading', {
                  count: summary?.totalDetectedQuestions ?? 576,
                })}
              </h3>
            </div>
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.qsourceSubtitle')}</p>
          </div>

          {scans.length > 0 ? (
            <div className="w-full lg:w-80 shrink-0">
              <SelectField
                aria-label={t('admin.qsourceSelectScan')}
                value={selectedScanId}
                onChange={(e) => setSelectedScanId(e.target.value)}
                className="h-9 text-xs"
              >
                {scans.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} · Y{s.studyYear} · {s.rootFolderName}
                  </option>
                ))}
              </SelectField>
            </div>
          ) : null}
        </div>

        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] px-3.5 py-2.5 text-xs text-[var(--ph-text-muted)]">
          {t('admin.qsourceSafetyBanner')}
        </div>

        {summary ? (
          <div className="pt-2 border-t border-[var(--ph-border)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            {/* Google Drive Connection Indicator */}
            <div className="flex flex-wrap items-center gap-2 text-xs">
              {hasValidToken ? (
                <>
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] font-medium">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>
                      {t('admin.qsourceDriveConnected', {
                        email: googleAccount?.email ?? 'Google Drive',
                      })}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={extractBusy}
                    onClick={() => void handleDisconnectGoogleDrive()}
                  >
                    <Unplug className="w-3.5 h-3.5" />
                    <span>{t('admin.qsourceDriveDisconnectBtn')}</span>
                  </Button>
                </>
              ) : (
                <>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs ${
                      isTokenExpired
                        ? 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                        : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {isTokenExpired
                      ? t('admin.qsourceDriveExpiredLabel')
                      : t('admin.qsourceDriveRequiredLabel')}
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={connectingGoogle || extractBusy}
                    onClick={() => void handleConnectGoogleDrive()}
                    data-testid="qsource-connect-drive-btn"
                  >
                    <span>
                      {connectingGoogle
                        ? t('common.loading')
                        : t('admin.qsourceDriveConnectBtn')}
                    </span>
                  </Button>
                </>
              )}
            </div>

            {/* Phase 8.2 / 8.3 Auto-Clean, Purge & Extract Actions */}
            <div className="flex flex-wrap items-center gap-2">
              {summary.triageCounts.pending_triage > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={extractBusy}
                  onClick={() => void handleAutoTriageAndExtract({ autoTriageOnly: true })}
                  data-testid="qsource-auto-triage-only-btn"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>{t('admin.qsourceAutoCleanOnlyBtn')}</span>
                </Button>
              ) : null}

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={extractBusy}
                onClick={() => void handleAutoTriageAndExtract({ purgeAndReextract: true })}
                data-testid="qsource-purge-reextract-btn"
              >
                {extractBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>{t('admin.qsourcePurgeReextractBtn')}</span>
              </Button>

              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={extractBusy || reclassifyingPaces}
                onClick={() => void handlePreviewReclassifyFalsePaces()}
                data-testid="qsource-reclassify-false-paces-btn"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>
                  {t('admin.qsourceReclassifyFalsePacesBtn')}
                  {(summary.falsePositivePacesCount ?? 0) > 0
                    ? ` (${summary.falsePositivePacesCount})`
                    : ''}
                </span>
              </Button>

              <Button
                type="button"
                size="sm"
                variant="primary"
                disabled={extractBusy}
                onClick={() => void handleAutoTriageAndExtract()}
                data-testid="qsource-auto-triage-extract-btn"
              >
                {extractBusy ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                <span>
                  {extractBusy
                    ? t('admin.qsourceExtractRunningBtn')
                    : t('admin.qsourceAutoCleanExtractBtn')}
                </span>
              </Button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Post-Run Summary Banner */}
      {lastRunResult ? (
        <div
          role="status"
          data-testid="qsource-extract-summary-banner"
          className="rounded-xl border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] p-4 space-y-3"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ph-primary)]">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>
                {lastRunResult.extraction.autoTriageOnly
                  ? t('admin.qsourceAutoCleanOnlyDoneTitle')
                  : lastRunResult.extraction.purgeAndReextract
                    ? t('admin.qsourcePurgeReextractDoneTitle')
                    : t('admin.qsourceExtractDoneTitle')}
              </span>
            </div>

            {onNavigateToReviewQueue ? (
              <Button
                type="button"
                size="sm"
                variant="primary"
                onClick={onNavigateToReviewQueue}
                data-testid="qsource-open-review-queue-btn"
              >
                <span>{t('admin.qsourceOpenReviewQueueBtn')}</span>
                <ArrowRight className="w-3.5 h-3.5 rtl:rotate-180" />
              </Button>
            ) : null}
          </div>

          {lastRunResult.extraction.purgeAndReextract || lastRunResult.extraction.purgeOnly ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultPurgedNoisy')}
                </span>
                <strong
                  className="text-base font-mono-tabular text-[var(--ph-danger)]"
                  data-testid="qsource-stat-purged-noisy"
                >
                  {lastRunResult.extraction.purgedNoisyQuestionsCount}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultReclassifiedNonQcm')}
                </span>
                <strong
                  className="text-base font-mono-tabular text-[var(--ph-accent)]"
                  data-testid="qsource-stat-reclassified-files"
                >
                  {lastRunResult.extraction.reclassifiedNonQcmFilesCount}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultCleanInReview')}
                </span>
                <strong
                  className="text-base font-mono-tabular text-[var(--ph-primary)]"
                  data-testid="qsource-stat-clean-in-review"
                >
                  {lastRunResult.extraction.totalCleanInReviewQuestions}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultMatchedKeys')}
                </span>
                <strong
                  className="text-base font-mono-tabular text-[var(--ph-primary)]"
                  data-testid="qsource-stat-matched-keys"
                >
                  {lastRunResult.extraction.matchedAnswerKeyCount}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultNeedsKeyVerification')}
                </span>
                <strong
                  className="text-base font-mono-tabular text-[var(--ph-accent)]"
                  data-testid="qsource-stat-needs-key"
                >
                  {lastRunResult.extraction.needsAnswerKeyCount}
                </strong>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5 text-xs">
              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultAutoCleaned')}
                </span>
                <strong className="text-base font-mono-tabular text-[var(--ph-text)]">
                  {lastRunResult.autoTriage.autoCleanedCount}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultFilesProcessed')}
                </span>
                <strong className="text-base font-mono-tabular text-[var(--ph-text)]">
                  {lastRunResult.extraction.approvedFilesProcessed}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultNewInReview')}
                </span>
                <strong className="text-base font-mono-tabular text-[var(--ph-primary)]">
                  {lastRunResult.extraction.newQuestionsInReview}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultDuplicatesSkipped')}
                </span>
                <strong className="text-base font-mono-tabular text-[var(--ph-text-muted)]">
                  {lastRunResult.extraction.duplicatesSkipped}
                </strong>
              </div>

              <div className="rounded-lg bg-[var(--ph-surface)] border border-[var(--ph-border)] px-3 py-2">
                <span className="text-[var(--ph-text-muted)] block">
                  {t('admin.qsourceResultNeedsKeyVerification')}
                </span>
                <strong className="text-base font-mono-tabular text-[var(--ph-accent)]">
                  {lastRunResult.extraction.needsAnswerKeyCount}
                </strong>
              </div>
            </div>
          )}

          {lastRunResult.extraction.filesFailedOrSkipped > 0 ? (
            <p className="text-xs text-[var(--ph-danger)]">
              {t('admin.qsourceResultFailedFilesNote', {
                count: lastRunResult.extraction.filesFailedOrSkipped,
              })}
            </p>
          ) : null}
        </div>
      ) : null}

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {noticeMsg ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] px-4 py-3 text-sm text-[var(--ph-primary)]"
        >
          {noticeMsg}
        </div>
      ) : null}

      {loading ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
          {t('common.loading')}
        </div>
      ) : !summary ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
          {t('admin.qsourceNoScanFound')}
        </div>
      ) : (
        <>
          {/* 6 KPI Summary Cards */}
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiCandidateFiles')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular">
                {summary.totalCandidateFiles}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiStagingExercisesSub', {
                  count: summary.stagingExerciseResourcesCount,
                })}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiRawDetections')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                {summary.totalDetectedQuestions}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiApprovedDetectionsSub', {
                  count: summary.approvedDetectedQuestionsCount,
                })}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiWithCorrection')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                {summary.filesWithCorrectionCue}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiWithCorrectionHint')}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiNeedsOcr')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                {summary.scannedNeedsOcrCount}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiNeedsOcrHint')}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiSuspectedPaces')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-danger)]">
                {summary.suspectedExternalPacesCount}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiSuspectedPacesHint')}
              </p>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3.5">
              <p className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                {t('admin.qsourceKpiLectureFalsePositives')}
              </p>
              <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                {summary.likelyLectureFalsePositiveCount}
              </p>
              <p className="mt-1 text-[11px] text-[var(--ph-text-subtle)]">
                {t('admin.qsourceKpiLectureFalsePositivesHint')}
              </p>
            </div>
          </div>

          {/* Triage Decision Progress Strip (Reconciled: all 7 statuses sum strictly to totalCandidateFiles) */}
          <div
            data-testid="qsource-triage-progress-strip"
            className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 py-3 space-y-2 text-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <span className="font-medium text-[var(--ph-text)] shrink-0">
                {t('admin.qsourceTriageProgressLabel')}
              </span>
              <span className="font-mono-tabular text-[11px] font-semibold text-[var(--ph-primary)]">
                {t('admin.qsourceTriageSumLabel', {
                  sum:
                    summary.triageProgressTotal ??
                    Object.values(summary.triageCounts).reduce((a, b) => a + b, 0),
                  total: summary.totalCandidateFiles,
                })}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono-tabular text-[var(--ph-text-muted)]">
              <span>
                {t('admin.qsourceStatusPending')}:{' '}
                <strong className="text-[var(--ph-text)]">
                  {summary.triageCounts.pending_triage}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusApproved')}:{' '}
                <strong className="text-[var(--ph-primary)]">
                  {summary.triageCounts.approved_for_extraction}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusApprovedQroc')}:{' '}
                <strong className="text-[var(--ph-primary)]">
                  {summary.triageCounts.approved_for_qroc}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusNeedsOcr')}:{' '}
                <strong className="text-[var(--ph-accent)]">
                  {summary.triageCounts.needs_ocr}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusExcludedPaces')}:{' '}
                <strong className="text-[var(--ph-danger)]">
                  {summary.triageCounts.excluded_external_paces}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusExcludedLecture')}:{' '}
                <strong className="text-[var(--ph-danger)]">
                  {summary.triageCounts.excluded_lecture_false_positive}
                </strong>
              </span>
              <span>
                {t('admin.qsourceStatusExcludedNoKey')}:{' '}
                <strong className="text-[var(--ph-danger)]">
                  {summary.triageCounts.excluded_no_answer_key}
                </strong>
              </span>
            </div>
          </div>

          {/* Read-only Scanned / OCR Queue Isolated by Module (NO auto-OCR) */}
          {summary.ocrByModule && summary.ocrByModule.length > 0 ? (
            <div
              data-testid="qsource-ocr-module-strip"
              className="rounded-lg border border-[var(--ph-accent)]/30 bg-[var(--ph-accent-soft)]/40 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <span className="font-semibold text-[var(--ph-accent)] inline-flex items-center gap-1.5">
                <ScanText className="w-3.5 h-3.5 shrink-0" />
                {t('admin.qsourceOcrQueueTitle')} ·{' '}
                {t('admin.qsourceOcrQueueTotal', { count: summary.scannedNeedsOcrCount })}
              </span>
              <div className="flex flex-wrap items-center gap-1.5 font-mono-tabular">
                {summary.ocrByModule.map((entry) => (
                  <button
                    key={entry.moduleLabel}
                    type="button"
                    onClick={() => {
                      setCueFilter('needs_ocr');
                      setModuleFilter(entry.moduleLabel === 'Non classé' ? 'all' : entry.moduleLabel);
                    }}
                    className="px-2 py-0.5 rounded bg-[var(--ph-surface)] border border-[var(--ph-border)] text-[11px] hover:border-[var(--ph-accent)] cursor-pointer"
                  >
                    {entry.moduleLabel}: <strong>{entry.count}</strong>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Filters */}
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                {(
                  [
                    { id: 'all', label: t('admin.qsourceCueAll') },
                    { id: 'has_correction_cue', label: t('admin.qsourceCueWithCorrection') },
                    { id: 'suspected_paces', label: t('admin.qsourceCueSuspectedPaces') },
                    { id: 'needs_ocr', label: t('admin.qsourceCueNeedsOcr') },
                    { id: 'lecture_false_positive', label: t('admin.qsourceCueLectureFp') },
                  ] as Array<{ id: QuestionSourceCueFilter; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setCueFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                      cueFilter === tab.id
                        ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                        : 'text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <span className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                {t('admin.qsourceShownCount', {
                  shown: filteredItems.length,
                  total: data?.items.length ?? 0,
                })}
              </span>
            </div>

            {/* Phase 9.12: Sub-breakdown chips separating real QCM/QCS exams from QROC TDs & lecture noise */}
            {summary.withCorrectionBreakdown ? (
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                {(
                  [
                    {
                      id: 'qcm_with_key_extracted',
                      label: t('admin.qsourceCueQcmExtracted', {
                        count: summary.withCorrectionBreakdown.qcmExtracted,
                      }),
                    },
                    {
                      id: 'qcm_with_key_pending',
                      label: t('admin.qsourceCueQcmPending', {
                        count: summary.withCorrectionBreakdown.qcmPending,
                      }),
                    },
                    {
                      id: 'qroc_reclassified_cue',
                      label: t('admin.qsourceCueQrocReclassified', {
                        count: summary.withCorrectionBreakdown.qrocReclassified,
                      }),
                    },
                    {
                      id: 'lecture_cue',
                      label: t('admin.qsourceCueLectureNoise', {
                        count: summary.withCorrectionBreakdown.lectureNoise,
                      }),
                    },
                  ] as Array<{ id: QuestionSourceCueFilter; label: string }>
                ).map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setCueFilter(cueFilter === chip.id ? 'all' : chip.id)}
                    className={`px-2.5 py-1 rounded border font-medium cursor-pointer ${
                      cueFilter === chip.id
                        ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]'
                        : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {chip.label}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="relative">
                <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
                <Input
                  type="search"
                  aria-label={t('admin.qsourceSearchPlaceholder')}
                  placeholder={t('admin.qsourceSearchPlaceholder')}
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="ps-9"
                />
              </div>

              <SelectField
                aria-label={t('admin.qsourceFilterModule')}
                value={moduleFilter}
                onChange={(e) => setModuleFilter(e.target.value)}
              >
                <option value="all">{t('admin.qsourceAllModules')}</option>
                {summary.availableModules.map((mod) => (
                  <option key={mod} value={mod}>
                    {mod}
                  </option>
                ))}
              </SelectField>

              <SelectField
                aria-label={t('admin.qsourceFilterPromo')}
                value={promoFilter}
                onChange={(e) => setPromoFilter(e.target.value)}
              >
                <option value="all">{t('admin.qsourceAllPromos')}</option>
                {summary.availablePromos.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </SelectField>

              <SelectField
                aria-label={t('admin.qsourceFilterStatus')}
                value={statusFilter}
                onChange={(e) =>
                  setStatusFilter(e.target.value as QuestionSourceTriageStatus | 'all')
                }
              >
                <option value="all">{t('admin.qsourceAllStatuses')}</option>
                {QUESTION_SOURCE_TRIAGE_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {getTriageStatusLabel(st)}
                  </option>
                ))}
              </SelectField>
            </div>
          </div>

          {/* Candidate Files List */}
          {filteredItems.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              <Filter className="w-5 h-5 mx-auto mb-2 opacity-60" />
              {t('admin.qsourceNoMatchingFiles')}
            </div>
          ) : (
            <div className="space-y-3">
              {filteredItems.map((item) => {
                const isBusy = busyFileId === item.driveFileId || extractBusy;
                const currentTargetMod =
                  draftTargetModules[item.driveFileId] ?? item.targetModuleCode ?? '';
                const currentNote = draftNotes[item.driveFileId] ?? item.notes ?? '';
                const isExpanded = Boolean(expandedSummaries[item.driveFileId]);

                return (
                  <article
                    key={item.driveFileId}
                    data-testid={`qsource-card-${item.driveFileId}`}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 sm:p-5 space-y-3"
                  >
                    <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <h4 className="text-sm font-semibold break-words">{item.name}</h4>
                          <span
                            className={`inline-flex items-center px-2 py-0.5 text-[11px] font-medium rounded-md border ${getTriageStatusTone(item.triageStatus)}`}
                          >
                            {getTriageStatusLabel(item.triageStatus)}
                          </span>
                          {!item.hasSavedTriageDecision &&
                          item.suggestedTriageStatus !== 'pending_triage' ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ph-accent)]">
                              <Sparkles className="w-3 h-3" />
                              {t('admin.qsourceSuggestedLabel', {
                                status: getTriageStatusLabel(item.suggestedTriageStatus),
                              })}
                            </span>
                          ) : null}
                        </div>

                        <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular break-all">
                          {item.pathText}
                        </p>

                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--ph-text-muted)]">
                          <span>
                            {t('admin.qsourceModuleLabel')}:{' '}
                            <strong className="text-[var(--ph-text)]">
                              {item.moduleLabel ?? '—'}
                            </strong>
                          </span>
                          <span>
                            {t('admin.qsourcePromoLabel')}:{' '}
                            <strong className="text-[var(--ph-text)]">
                              {item.promoLabel ?? '—'}
                            </strong>
                          </span>
                          <span>
                            {t('admin.qsourceCategoryLabel')}:{' '}
                            <strong className="text-[var(--ph-text)] font-mono-tabular">
                              {item.resourceCategory}
                            </strong>
                          </span>
                          <span>
                            {t('admin.qsourceDetectionsLabel')}:{' '}
                            <strong className="text-[var(--ph-primary)] font-mono-tabular">
                              {item.extractedQuestionsCount}
                            </strong>
                          </span>
                          {item.isStagingExerciseResource ? (
                            <span className="text-[var(--ph-primary)] font-medium">
                              {t('admin.qsourceStagingExerciseTag')}
                            </span>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {item.webViewLink ? (
                          <a
                            href={item.webViewLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] hover:bg-[var(--ph-surface-muted)] text-xs font-medium text-[var(--ph-text)]"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>{t('admin.qsourceOpenDriveBtn')}</span>
                          </a>
                        ) : null}
                      </div>
                    </div>

                    {/* Extraction Outcome Strip (if already extracted or errored) */}
                    {item.lastExtractedAt || item.lastExtractionError ? (
                      <div
                        className={`rounded-lg border px-3 py-2 text-xs ${
                          item.lastExtractionError
                            ? 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                            : 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]'
                        }`}
                      >
                        {item.lastExtractionError ? (
                          <span>{item.lastExtractionError}</span>
                        ) : (
                          <span>
                            {t('admin.qsourceCardExtractedSummary', {
                              inserted: item.extractedQuestionsInserted,
                              duplicates: item.extractedDuplicatesSkipped,
                              needsKey: item.extractedNeedsKeyCount,
                            })}
                          </span>
                        )}
                      </div>
                    ) : null}

                    {/* Heuristic Flags & Provenance Row */}
                    {item.hasCorrectionCue ||
                    item.suspectedExternalPaces ||
                    item.needsOcr ||
                    item.likelyLectureFalsePositive ||
                    item.facultyProvenance ||
                    item.promoYear ||
                    item.needsMultimodalKeyReview ? (
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {item.facultyProvenance ? (
                          <span
                            data-testid="qsource-faculty-badge"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text)] font-medium"
                          >
                            {item.facultyProvenance}
                            {item.promoYear ? ` · ${item.promoYear}` : ''}
                          </span>
                        ) : item.promoYear ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] font-mono-tabular">
                            {item.promoYear}
                          </span>
                        ) : null}
                        {item.hasCorrectionCue ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] font-medium">
                            <CheckCircle2 className="w-3 h-3" />
                            {t('admin.qsourceFlagCorrectionCue')}
                          </span>
                        ) : null}
                        {item.needsMultimodalKeyReview ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-medium">
                            <Sparkles className="w-3 h-3" />
                            {t('admin.qsourceFlagMultimodalKeyReview')}
                          </span>
                        ) : null}
                        {item.suspectedExternalPaces ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--ph-danger-soft)] text-[var(--ph-danger)] font-medium">
                            <ShieldAlert className="w-3 h-3" />
                            {t('admin.qsourceFlagPaces', {
                              matches: item.externalPacesMatches.join(', '),
                            })}
                          </span>
                        ) : null}
                        {item.needsOcr ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-medium">
                            <ScanText className="w-3 h-3" />
                            {t('admin.qsourceFlagNeedsOcr')}
                          </span>
                        ) : null}
                        {item.likelyLectureFalsePositive ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-medium">
                            <AlertTriangle className="w-3 h-3" />
                            {t('admin.qsourceFlagLectureFalsePositive')}
                          </span>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Extracted Summary / Inspection Note */}
                    {item.extractedSummary || item.inspectionNote ? (
                      <div className="rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)] px-3 py-2 text-xs text-[var(--ph-text-muted)] space-y-1">
                        {item.extractedSummary ? (
                          <p className={isExpanded ? 'whitespace-pre-wrap' : 'line-clamp-2'}>
                            {item.extractedSummary}
                          </p>
                        ) : null}
                        {item.inspectionNote ? (
                          <p className="text-[11px] text-[var(--ph-text-subtle)]">
                            {item.inspectionNote}
                          </p>
                        ) : null}
                        {item.extractedSummary.length > 180 ? (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedSummaries((prev) => ({
                                ...prev,
                                [item.driveFileId]: !isExpanded,
                              }))
                            }
                            className="text-[11px] font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
                          >
                            {isExpanded ? t('common.showLess') : t('common.showMore')}
                          </button>
                        ) : null}
                      </div>
                    ) : null}

                    {/* Target Module + Note + Action Buttons */}
                    <div className="pt-2 border-t border-[var(--ph-border)] space-y-2.5">
                      <div className="flex flex-col md:flex-row items-stretch md:items-center gap-2.5">
                        <div className="w-full md:w-64 shrink-0">
                          <SelectField
                            aria-label={`${t('admin.qsourceTargetModuleLabel')} (${item.name})`}
                            value={currentTargetMod}
                            disabled={isBusy}
                            onChange={(e) =>
                              setDraftTargetModules((prev) => ({
                                ...prev,
                                [item.driveFileId]: e.target.value,
                              }))
                            }
                            className="h-8 text-xs"
                          >
                            <option value="">{t('admin.qsourceTargetModuleAuto')}</option>
                            {currentTargetMod &&
                            !targetModuleOptions.some((o) => o.code === currentTargetMod) ? (
                              <option value={currentTargetMod}>{currentTargetMod}</option>
                            ) : null}
                            {targetModuleOptions.map((opt) => (
                              <option key={opt.code} value={opt.code}>
                                {opt.label}
                              </option>
                            ))}
                          </SelectField>
                        </div>

                        <div className="flex-1 min-w-0">
                          <Input
                            aria-label={`${t('admin.qsourceNotesLabel')} (${item.name})`}
                            value={currentNote}
                            disabled={isBusy}
                            placeholder={t('admin.qsourceNotesPlaceholder')}
                            onChange={(e) =>
                              setDraftNotes((prev) => ({
                                ...prev,
                                [item.driveFileId]: e.target.value,
                              }))
                            }
                            className="h-8 text-xs"
                          />
                        </div>

                        <div className="flex justify-end shrink-0">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={isBusy}
                            onClick={() => void handleUpdateTriage(item, item.triageStatus)}
                            className="w-full md:w-auto h-8 whitespace-nowrap"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>{t('admin.qsourceSaveMetaBtn')}</span>
                          </Button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant={
                            item.triageStatus === 'approved_for_extraction' ? 'primary' : 'outline'
                          }
                          disabled={isBusy}
                          onClick={() => void handleUpdateTriage(item, 'approved_for_extraction')}
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{t('admin.qsourceActionApprove')}</span>
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant={
                            item.triageStatus === 'excluded_external_paces' ? 'danger' : 'outline'
                          }
                          disabled={isBusy}
                          onClick={() => void handleUpdateTriage(item, 'excluded_external_paces')}
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t('admin.qsourceActionExcludePaces')}</span>
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant={
                            item.triageStatus === 'excluded_lecture_false_positive'
                              ? 'danger'
                              : 'outline'
                          }
                          disabled={isBusy}
                          onClick={() =>
                            void handleUpdateTriage(item, 'excluded_lecture_false_positive')
                          }
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>{t('admin.qsourceActionExcludeLecture')}</span>
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant={
                            item.triageStatus === 'excluded_no_answer_key' ? 'danger' : 'outline'
                          }
                          disabled={isBusy}
                          onClick={() => void handleUpdateTriage(item, 'excluded_no_answer_key')}
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t('admin.qsourceActionExcludeNoKey')}</span>
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant={item.triageStatus === 'needs_ocr' ? 'primary' : 'outline'}
                          disabled={isBusy}
                          onClick={() => void handleUpdateTriage(item, 'needs_ocr')}
                        >
                          <ScanText className="w-3.5 h-3.5" />
                          <span>{t('admin.qsourceActionNeedsOcr')}</span>
                        </Button>

                        {item.triageStatus !== 'pending_triage' ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isBusy}
                            onClick={() => void handleUpdateTriage(item, 'pending_triage')}
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{t('admin.qsourceActionReset')}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
      {/* Phase 9.12: Confirm Reclassify False PACES Local Courses Dialog */}
      <Dialog open={falsePacesModalOpen} onOpenChange={setFalsePacesModalOpen}>
        <DialogContent title={t('admin.qsourceReclassifyFalsePacesTitle')}>
          <div className="space-y-4">
            {falsePacesPreview && falsePacesPreview.candidateCount > 0 ? (
              <>
                <p className="text-sm text-[var(--ph-text)]">
                  {t('admin.qsourceReclassifyFalsePacesBody', {
                    count: falsePacesPreview.candidateCount,
                  })}
                </p>
                <ul className="max-h-48 overflow-y-auto rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] divide-y divide-[var(--ph-border)] text-xs">
                  {falsePacesPreview.sampleFiles.map((f) => (
                    <li key={f.driveFileId} className="px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-medium truncate">{f.name}</span>
                      <span className="text-[var(--ph-text-muted)] shrink-0">
                        {f.facultyProvenance ?? f.moduleLabel ?? '—'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="text-sm text-[var(--ph-text-muted)]">
                {t('admin.qsourceReclassifyFalsePacesEmpty')}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={reclassifyingPaces}
                onClick={() => setFalsePacesModalOpen(false)}
              >
                {t('common.cancel')}
              </Button>
              {falsePacesPreview && falsePacesPreview.candidateCount > 0 ? (
                <Button
                  type="button"
                  data-testid="confirm-reclassify-false-paces-btn"
                  disabled={reclassifyingPaces}
                  onClick={() => void handleConfirmReclassifyFalsePaces()}
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>
                    {t('admin.qsourceReclassifyFalsePacesConfirm', {
                      count: falsePacesPreview.candidateCount,
                    })}
                  </span>
                </Button>
              ) : null}
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
