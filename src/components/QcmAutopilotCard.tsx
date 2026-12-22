import React, { useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  Eye,
  FolderKey,
  Link2,
  Loader2,
  Rocket,
  RotateCcw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  applyOfficialKeyRecovery,
  applySafePageRemap,
  attachQuestionSourcePage,
  auditAttachedSourcePages,
  auditPreVerifiedInReviewKeys,
  bindGridBlockAndApply,
  clearStaleUnscopedInReviewKeys,
  ignoreGridBlock,
  previewOfficialKeyRecovery,
  previewSafePageRemap,
  publishMcqSansCorrige,
  remediateSourcePages,
  type AmbiguousGridBlockDto,
  type BulkPublishVerifiedResult,
  type CandidateSectionSummaryDto,
  type PreVerifiedInReviewAuditReportDto,
  type StaffQueueStats,
} from '../lib/api';
import {
  AdminDriveAuthError,
  connectAdminGoogleDrive,
  getAdminDriveToken,
  getAdminDriveTokenSnapshot,
  subscribeAdminDriveAuth,
} from '../lib/adminDriveDiscoveryAuth';
import { DrivePdfPageRenderCache } from '../lib/drivePdfPageRenderer';
import {
  computeAutopilotActionCounts,
  runQcmAutopilot,
  type AutopilotBlockedBuckets,
  type AutopilotBlockedConflictItem,
  type AutopilotProgressEvent,
  type AutopilotRunResult,
} from '../lib/qcmAutopilotOrchestrator';

interface QcmAutopilotCardProps {
  stats: StaffQueueStats | null;
  canBulkPublish?: boolean;
  qrocInReviewCount?: number;
  onOpenQrocTab?: () => void;
  onDataChanged: () => Promise<void> | void;
}

const STEP_KEYS: Array<{
  step: 1 | 2 | 3 | 4;
  labelKey:
    | 'admin.autopilotStep1Label'
    | 'admin.autopilotStep2Label'
    | 'admin.autopilotStep3Label'
    | 'admin.autopilotStep4Label';
}> = [
  { step: 1, labelKey: 'admin.autopilotStep1Label' },
  { step: 2, labelKey: 'admin.autopilotStep2Label' },
  { step: 3, labelKey: 'admin.autopilotStep3Label' },
  { step: 4, labelKey: 'admin.autopilotStep4Label' },
];

export function QcmAutopilotCard({
  stats,
  canBulkPublish = false,
  qrocInReviewCount = 0,
  onOpenQrocTab,
  onDataChanged,
}: QcmAutopilotCardProps) {
  const { t } = useI18n();
  const driveSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );
  const pdfCacheRef = useRef<DrivePdfPageRenderCache | null>(null);

  const [connectingDrive, setConnectingDrive] = useState(false);
  const [running, setRunning] = useState(false);
  const [stepProgress, setStepProgress] = useState<AutopilotProgressEvent | null>(null);
  const [stepStatuses, setStepStatuses] = useState<
    Record<number, 'running' | 'done' | 'warning'>
  >({});
  const [runResult, setRunResult] = useState<AutopilotRunResult | null>(null);
  const [liveStats, setLiveStats] = useState<StaffQueueStats | null>(null);
  const [blocked, setBlocked] = useState<AutopilotBlockedBuckets>({
    typeMismatchItems: [],
    conflictItems: [],
    ambiguousItems: [],
    scanNoTextItems: [],
    missingDiagramCount: 0,
  });

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [busyPublish, setBusyPublish] = useState<'official' | 'sans_corrige' | null>(null);
  const [blockedModalOpen, setBlockedModalOpen] = useState(false);
  const [blockedTab, setBlockedTab] = useState<
    'all' | 'conflicts' | 'type_mismatch' | 'ambiguous' | 'scans' | 'diagrams'
  >('all');
  const [busyBlockedAction, setBusyBlockedAction] = useState<string | null>(null);
  const [openDiagFiles, setOpenDiagFiles] = useState<Record<string, boolean>>({});
  const [selectedBlockSections, setSelectedBlockSections] = useState<Record<string, string>>({});
  const [dismissedBlockKeys, setDismissedBlockKeys] = useState<Record<string, boolean>>({});
  const [busyGridBlock, setBusyGridBlock] = useState<string | null>(null);
  const [autoBindProgress, setAutoBindProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [boundBlockSummaryRows, setBoundBlockSummaryRows] = useState<
    Array<{
      key: string;
      sourceLabel: string;
      pageNumber: number;
      sectionSlug: string;
      evidence: string;
      appliedCount: number;
      skippedPublishedCount: number;
      blockedQcsMultiKeyCount: number;
      ignoredEntriesCount: number;
    }>
  >([]);
  const [preVerifiedAudit, setPreVerifiedAudit] =
    useState<PreVerifiedInReviewAuditReportDto | null>(null);
  const [preVerifiedOpen, setPreVerifiedOpen] = useState(false);
  const [busyPreVerified, setBusyPreVerified] = useState<'audit' | 'clear' | null>(null);

  const [pdfModal, setPdfModal] = useState<{
    open: boolean;
    pageNumber: number;
    label: string;
    loading: boolean;
    dataUrl: string | null;
    error: string | null;
  }>({
    open: false,
    pageNumber: 1,
    label: '',
    loading: false,
    dataUrl: null,
    error: null,
  });

  function getPdfCache() {
    if (!pdfCacheRef.current) pdfCacheRef.current = new DrivePdfPageRenderCache();
    return pdfCacheRef.current;
  }

  const effectiveStats = liveStats ?? stats;
  const effectiveBlocked: AutopilotBlockedBuckets = runResult
    ? blocked
    : {
        typeMismatchItems: [],
        conflictItems: [],
        ambiguousItems: [],
        scanNoTextItems: [],
        missingDiagramCount: Math.max(0, effectiveStats?.inReviewMissingDiagramCount ?? 0),
      };

  const actionCounts = computeAutopilotActionCounts(
    effectiveStats,
    effectiveBlocked,
    runResult?.keys.autoAppliedCount ?? 0
  );
  const safeOfficialPublishCount = Math.max(
    0,
    actionCounts.readyOfficialCount - actionCounts.unscopedGridBlockedCount
  );

  // Collect unmapped ambiguous grid blocks from the latest run across all PDFs
  const pendingGridBlocks: Array<{
    key: string;
    sourceLabel: string;
    driveFileId: string;
    block: AmbiguousGridBlockDto;
    candidateSections: CandidateSectionSummaryDto[];
  }> = [];
  if (runResult) {
    for (const file of runResult.keys.perFile) {
      if (!file.driveFileId || !file.ambiguousGridBlocks?.length) continue;
      for (const block of file.ambiguousGridBlocks) {
        const key = `${file.driveFileId}::${block.blockId}`;
        if (dismissedBlockKeys[key]) continue;
        pendingGridBlocks.push({
          key,
          sourceLabel: file.sourceLabel,
          driveFileId: file.driveFileId,
          block,
          candidateSections: file.candidateSections ?? [],
        });
      }
    }
  }
  const highConfidenceGridBlocks = pendingGridBlocks.filter(
    (item) =>
      item.block.suggestionConfidence === 'high' &&
      Boolean(item.block.suggestedSectionSlug)
  );

  // QCS multi-letter guards for bulk conflict resolution buttons
  const bulkColorQcsViolations = effectiveBlocked.conflictItems.filter(
    (it) => it.questionType === 'QCS' && (it.rgbLetters?.length ?? 0) >= 2
  ).length;
  const bulkGridQcsViolations = effectiveBlocked.conflictItems.filter(
    (it) => it.questionType === 'QCS' && (it.gridLetters?.length ?? 0) >= 2
  ).length;
  const bulkColorAllHaveLetters =
    effectiveBlocked.conflictItems.length > 0 &&
    effectiveBlocked.conflictItems.every((it) => (it.rgbLetters?.length ?? 0) > 0);
  const bulkGridAllHaveLetters =
    effectiveBlocked.conflictItems.length > 0 &&
    effectiveBlocked.conflictItems.every((it) => (it.gridLetters?.length ?? 0) > 0);

  async function refreshFreshStats(): Promise<StaffQueueStats> {
    const res = await apiFetch<{ stats: StaffQueueStats }>(
      '/api/staff/questions?status=in_review&type=QCM_QCS&statsScope=QCM_QCS&limit=1'
    );
    setLiveStats(res.stats);
    return res.stats;
  }

  async function handleConnectDrive() {
    setConnectingDrive(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await connectAdminGoogleDrive();
    } catch (err) {
      if (err instanceof AdminDriveAuthError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('admin.sourcePageDriveConnectError'));
      }
    } finally {
      setConnectingDrive(false);
    }
  }

  async function handleRunAutopilot() {
    if (running) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    setRunning(true);
    setStepStatuses({});
    setStepProgress({
      step: 1,
      totalSteps: 4,
      phase: 'running',
      key: 'integrity',
    });

    try {
      const result = await runQcmAutopilot({
        getDriveToken: getAdminDriveToken,
        auditSourcePages: ({ scope, status, googleAccessToken }) =>
          auditAttachedSourcePages({ scope, status, googleAccessToken }),
        remediateSourcePages,
        previewSafePageRemap: ({ scope, status, minOverlapRatio, googleAccessToken }) =>
          previewSafePageRemap({ scope, status, minOverlapRatio, googleAccessToken }),
        applySafePageRemap,
        renderAndAttachPage: async ({
          questionId,
          driveFileId,
          pageNumber,
          googleAccessToken,
        }) => {
          const rendered = await getPdfCache().renderPdfPage(
            driveFileId,
            pageNumber,
            googleAccessToken
          );
          await attachQuestionSourcePage({
            questionIds: [questionId],
            driveFileId,
            pageNumber: rendered.pageNumber,
            imageDataUrl: rendered.imageDataUrl,
            mimeType: rendered.mimeType,
            width: rendered.width,
            height: rendered.height,
            attachAsSecondary: false,
          });
        },
        previewOfficialKeyRecovery: ({ googleAccessToken, includePublished, maxFiles }) =>
          previewOfficialKeyRecovery({ googleAccessToken, includePublished, maxFiles }),
        applyOfficialKeyRecovery,
        fetchQueueStats: refreshFreshStats,
        onProgress: (ev) => {
          setStepProgress(ev);
          setStepStatuses((prev) => ({
            ...prev,
            [ev.step]: ev.phase,
          }));
        },
      });

      if (result.status === 'drive_disconnected') {
        setErrorMsg(t('admin.autopilotDriveRequiredHint'));
        return;
      }

      setRunResult(result);
      setBlocked(result.blocked);
      setDismissedBlockKeys({});
      setBoundBlockSummaryRows([]);
      // Auto-preselect deterministic suggestions (never auto-applies or publishes)
      const preselected: Record<string, string> = {};
      for (const file of result.keys.perFile) {
        if (!file.driveFileId || !file.ambiguousGridBlocks?.length) continue;
        for (const blk of file.ambiguousGridBlocks) {
          if (blk.suggestedSectionSlug) {
            preselected[`${file.driveFileId}::${blk.blockId}`] = blk.suggestedSectionSlug;
          }
        }
      }
      setSelectedBlockSections(preselected);
      if (result.stats) {
        setLiveStats(result.stats);
      }
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setRunning(false);
    }
  }

  async function handleBindGridBlock(
    key: string,
    sourceLabel: string,
    driveFileId: string,
    block: AmbiguousGridBlockDto
  ) {
    const sectionSlug = selectedBlockSections[key];
    if (!sectionSlug || busyGridBlock || autoBindProgress) return;
    setBusyGridBlock(key);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await bindGridBlockAndApply({
        driveFileId,
        blockId: block.blockId,
        pageNumber: block.pageNumber,
        sectionSlug,
        entries: block.entries,
      });
      setDismissedBlockKeys((prev) => ({ ...prev, [key]: true }));
      const evidenceText = block.isContinuationOfPage
        ? t('admin.autopilotGridMapperContinuationBadge', {
            page: block.isContinuationOfPage,
          })
        : block.suggestionEvidenceHeading || block.surroundingTextAbove || '—';
      setBoundBlockSummaryRows((prev) => [
        ...prev.filter((r) => r.key !== key),
        {
          key,
          sourceLabel,
          pageNumber: block.pageNumber,
          sectionSlug: res.sectionSlug,
          evidence: evidenceText,
          appliedCount: res.appliedCount,
          skippedPublishedCount: res.skippedPublishedCount,
          blockedQcsMultiKeyCount: res.blockedQcsMultiKeyCount,
          ignoredEntriesCount: block.skippedEntriesCount ?? 0,
        },
      ]);
      setNoticeMsg(
        t('admin.autopilotGridMapperBindDone', {
          page: block.pageNumber,
          slug: res.sectionSlug,
          applied: res.appliedCount,
          blockedQcs: res.blockedQcsMultiKeyCount,
          skippedPub: res.skippedPublishedCount,
        })
      );
      const freshStats = await refreshFreshStats();
      setLiveStats(freshStats);
      if (preVerifiedOpen) {
        const freshAudit = await auditPreVerifiedInReviewKeys();
        setPreVerifiedAudit(freshAudit);
      }
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyGridBlock(null);
    }
  }

  async function handleAutoBindHighConfidence() {
    if (highConfidenceGridBlocks.length === 0 || busyGridBlock || autoBindProgress) return;
    setErrorMsg(null);
    setNoticeMsg(null);
    const targets = [...highConfidenceGridBlocks].sort(
      (a, b) =>
        a.sourceLabel.localeCompare(b.sourceLabel) ||
        a.block.pageNumber - b.block.pageNumber
    );
    setAutoBindProgress({ done: 0, total: targets.length });

    let totalApplied = 0;
    let totalBlockedQcs = 0;
    let totalSkippedPub = 0;
    const boundSlugByFilePage = new Map<string, string>();
    const newRows: typeof boundBlockSummaryRows = [];
    const newDismissed: Record<string, boolean> = {};

    try {
      for (let idx = 0; idx < targets.length; idx += 1) {
        const item = targets[idx];
        const contKey = item.block.isContinuationOfPage
          ? `${item.driveFileId}::p${item.block.isContinuationOfPage}`
          : null;
        // Guarantee continuation pages bind to the exact same section slug as their parent page
        const targetSlug =
          (contKey ? boundSlugByFilePage.get(contKey) : null) ??
          selectedBlockSections[item.key] ??
          item.block.suggestedSectionSlug;
        if (!targetSlug) continue;

        const res = await bindGridBlockAndApply({
          driveFileId: item.driveFileId,
          blockId: item.block.blockId,
          pageNumber: item.block.pageNumber,
          sectionSlug: targetSlug,
          entries: item.block.entries,
        });
        boundSlugByFilePage.set(
          `${item.driveFileId}::p${item.block.pageNumber}`,
          res.sectionSlug
        );
        totalApplied += res.appliedCount;
        totalBlockedQcs += res.blockedQcsMultiKeyCount;
        totalSkippedPub += res.skippedPublishedCount;
        newDismissed[item.key] = true;
        newRows.push({
          key: item.key,
          sourceLabel: item.sourceLabel,
          pageNumber: item.block.pageNumber,
          sectionSlug: res.sectionSlug,
          evidence: item.block.isContinuationOfPage
            ? t('admin.autopilotGridMapperContinuationBadge', {
                page: item.block.isContinuationOfPage,
              })
            : item.block.suggestionEvidenceHeading ||
              item.block.surroundingTextAbove ||
              '—',
          appliedCount: res.appliedCount,
          skippedPublishedCount: res.skippedPublishedCount,
          blockedQcsMultiKeyCount: res.blockedQcsMultiKeyCount,
          ignoredEntriesCount: item.block.skippedEntriesCount ?? 0,
        });
        setAutoBindProgress({ done: idx + 1, total: targets.length });
      }

      if (newRows.length > 0) {
        setDismissedBlockKeys((prev) => ({ ...prev, ...newDismissed }));
        setBoundBlockSummaryRows((prev) => {
          const keys = new Set(newRows.map((r) => r.key));
          return [...prev.filter((r) => !keys.has(r.key)), ...newRows];
        });
        setNoticeMsg(
          t('admin.autopilotGridMapperAutoBindDoneNotice', {
            blocks: newRows.length,
            applied: totalApplied,
            blockedQcs: totalBlockedQcs,
            skippedPub: totalSkippedPub,
          })
        );
        const freshStats = await refreshFreshStats();
        setLiveStats(freshStats);
        if (preVerifiedOpen) {
          const freshAudit = await auditPreVerifiedInReviewKeys();
          setPreVerifiedAudit(freshAudit);
        }
        await onDataChanged();
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setAutoBindProgress(null);
    }
  }

  async function handleIgnoreGridBlock(
    key: string,
    driveFileId: string,
    block: AmbiguousGridBlockDto
  ) {
    if (busyGridBlock) return;
    setBusyGridBlock(key);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await ignoreGridBlock({
        driveFileId,
        blockId: block.blockId,
        pageNumber: block.pageNumber,
      });
      setDismissedBlockKeys((prev) => ({ ...prev, [key]: true }));
      setNoticeMsg(
        t('admin.autopilotGridMapperIgnoredDone', {
          page: block.pageNumber,
        })
      );
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyGridBlock(null);
    }
  }

  async function handleAuditPreVerified() {
    if (preVerifiedOpen && preVerifiedAudit) {
      setPreVerifiedOpen(false);
      return;
    }
    setBusyPreVerified('audit');
    setErrorMsg(null);
    try {
      const report = await auditPreVerifiedInReviewKeys();
      setPreVerifiedAudit(report);
      setPreVerifiedOpen(true);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('common.genericError')
      );
    } finally {
      setBusyPreVerified(null);
    }
  }

  async function handleClearStaleKeys(questionIds: string[]) {
    if (questionIds.length === 0) return;
    setBusyPreVerified('clear');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await clearStaleUnscopedInReviewKeys({
        questionIds,
        reason: 'phase9_17_autopilot_stale_unscoped_grid_reset',
      });
      setNoticeMsg(
        t('admin.autopilotClearStaleKeysDone', {
          cleared: res.clearedCount,
          skipped: res.skippedPublishedCount,
        })
      );
      const [freshReport, freshStats] = await Promise.all([
        auditPreVerifiedInReviewKeys(),
        refreshFreshStats(),
      ]);
      setPreVerifiedAudit(freshReport);
      setLiveStats(freshStats);
      await onDataChanged();
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : t('common.genericError')
      );
    } finally {
      setBusyPreVerified(null);
    }
  }

  async function handlePublishOfficial() {
    if (busyPublish || safeOfficialPublishCount === 0) return;
    setBusyPublish('official');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await apiFetch<BulkPublishVerifiedResult>(
        '/api/admin/questions/bulk-publish-verified',
        {
          method: 'POST',
          body: JSON.stringify({ questionType: 'QCM_QCS' }),
        }
      );
      setLiveStats(res.stats);
      const baseMsg = t('admin.bulkPublishDoneNotice', {
        publishedCount: res.publishedCount,
        blockedCount: res.blockedNeedsVerificationCount,
      });
      const blockedUnscoped = res.blockedUnscopedGridCount ?? 0;
      setNoticeMsg(
        blockedUnscoped > 0
          ? `${baseMsg} ${t('admin.autopilotPublishBlockedUnscopedNote', { blocked: blockedUnscoped })}`
          : baseMsg
      );
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyPublish(null);
    }
  }

  async function handlePublishSansCorrige() {
    if (busyPublish || actionCounts.readySansCorrigeCount === 0) return;
    setBusyPublish('sans_corrige');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await publishMcqSansCorrige();
      setLiveStats(res.stats);
      setNoticeMsg(
        t('admin.qcmPublishSansCorrigeDone', {
          promoted: res.promotedCount,
          missingDiagram: res.skippedMissingDiagramCount,
          incomplete: res.skippedIncompleteOptionsCount ?? 0,
        })
      );
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyPublish(null);
    }
  }

  async function handleRetypeAllQcsAndApply() {
    if (blocked.typeMismatchItems.length === 0) return;
    setBusyBlockedAction('retype_all');
    setErrorMsg(null);
    try {
      const res = await applyOfficialKeyRecovery({
        allowOverwritePublished: false,
        items: blocked.typeMismatchItems.map((it) => ({
          questionId: it.questionId,
          letters: it.recommendedLetters,
          category: it.category,
          gridPageNumber: it.gridPageNumber,
          gridSectionSlug: it.gridSectionSlug ?? null,
          rgbHex: it.rgbHex,
          rgbPageNumber: it.rgbPageNumber,
          retypeToQcm: true,
        })),
      });
      setBlocked((prev) => ({
        ...prev,
        typeMismatchItems: [],
      }));
      setNoticeMsg(
        t('admin.autopilotRetypeAllDone', {
          applied: res.appliedCount,
          retyped: res.retypedToQcmCount,
        })
      );
      await refreshFreshStats();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyBlockedAction(null);
    }
  }

  async function handleResolveConflict(
    item: AutopilotBlockedConflictItem,
    choice: 'rgb' | 'grid' | 'keep_sans_corrige',
    bucket: 'conflictItems' | 'ambiguousItems' = 'conflictItems'
  ) {
    setBusyBlockedAction(`conflict-${item.questionId}`);
    setErrorMsg(null);
    try {
      if (choice === 'rgb' || choice === 'grid') {
        const letters = choice === 'rgb' ? item.rgbLetters : item.gridLetters;
        if (!letters || letters.length === 0) return;
        const needsRetype = item.questionType === 'QCS' && letters.length >= 2;
        await applyOfficialKeyRecovery({
          allowOverwritePublished: false,
          items: [
            {
              questionId: item.questionId,
              letters,
              category: choice === 'rgb' ? 'rgb_only_high' : 'grid_only_high',
              gridPageNumber: choice === 'grid' ? item.gridPageNumber : null,
              gridSectionSlug: choice === 'grid' ? (item.gridSectionSlug ?? null) : null,
              rgbHex: choice === 'rgb' ? item.rgbHex : null,
              rgbPageNumber: choice === 'rgb' ? item.rgbPageNumber : null,
              retypeToQcm: needsRetype,
            },
          ],
        });
        await refreshFreshStats();
        await onDataChanged();
      }
      setBlocked((prev) => ({
        ...prev,
        [bucket]: prev[bucket].filter((c) => c.questionId !== item.questionId),
      }));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyBlockedAction(null);
    }
  }

  async function handleBulkResolveConflicts(choice: 'rgb' | 'grid') {
    const items = blocked.conflictItems;
    if (items.length === 0) return;
    if (choice === 'rgb' && (bulkColorQcsViolations > 0 || !bulkColorAllHaveLetters)) return;
    if (choice === 'grid' && (bulkGridQcsViolations > 0 || !bulkGridAllHaveLetters)) return;

    setBusyBlockedAction(`bulk-${choice}`);
    setErrorMsg(null);
    try {
      const res = await applyOfficialKeyRecovery({
        allowOverwritePublished: false,
        items: items.map((item) => ({
          questionId: item.questionId,
          letters: (choice === 'rgb' ? item.rgbLetters! : item.gridLetters!) as Array<
            'A' | 'B' | 'C' | 'D' | 'E'
          >,
          category: choice === 'rgb' ? 'rgb_only_high' : 'grid_only_high',
          gridPageNumber: choice === 'grid' ? item.gridPageNumber : null,
          gridSectionSlug: choice === 'grid' ? (item.gridSectionSlug ?? null) : null,
          rgbHex: choice === 'rgb' ? item.rgbHex : null,
          rgbPageNumber: choice === 'rgb' ? item.rgbPageNumber : null,
          retypeToQcm: false,
        })),
      });
      setBlocked((prev) => ({
        ...prev,
        conflictItems: [],
      }));
      setNoticeMsg(
        t('admin.autopilotBulkApplyDone', {
          applied: res.appliedCount,
          source:
            choice === 'rgb'
              ? t('admin.autopilotTrustRgb')
              : t('admin.autopilotTrustGrid'),
        })
      );
      await refreshFreshStats();
      await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyBlockedAction(null);
    }
  }

  async function handlePreviewPdfPage(
    driveFileId: string | null,
    pageNumber: number | null,
    label: string
  ) {
    if (!driveFileId || !pageNumber) return;
    setPdfModal({
      open: true,
      pageNumber,
      label,
      loading: true,
      dataUrl: null,
      error: null,
    });
    const token = getAdminDriveToken();
    if (!token) {
      setPdfModal((prev) => ({
        ...prev,
        loading: false,
        error: t('admin.forensicsRecoverPdfLoadHint'),
      }));
      return;
    }
    try {
      const rendered = await getPdfCache().renderPdfPage(driveFileId, pageNumber, token);
      setPdfModal((prev) => ({
        ...prev,
        loading: false,
        dataUrl: rendered.imageDataUrl,
      }));
    } catch (err) {
      setPdfModal((prev) => ({
        ...prev,
        loading: false,
        error: err instanceof Error ? err.message : t('common.errorGeneric'),
      }));
    }
  }

  const progressPercent = stepProgress
    ? stepProgress.phase === 'running'
      ? Math.max(12, Math.round(((stepProgress.step - 0.5) / stepProgress.totalSteps) * 100))
      : Math.round((stepProgress.step / stepProgress.totalSteps) * 100)
    : 0;

  return (
    <section
      data-testid="qcm-autopilot-card"
      aria-label={t('admin.autopilotTitle')}
      className="rounded-xl border-2 border-[var(--ph-primary)]/35 bg-[var(--ph-surface)] shadow-sm overflow-hidden"
    >
      <div className="p-5 space-y-4">
        {/* Top Row: Title + Single Clear Action */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Rocket className="w-5 h-5 text-[var(--ph-primary)] shrink-0" />
              <h2 className="text-base font-bold text-[var(--ph-text)]">
                {t('admin.autopilotTitle')}
              </h2>
              <span className="text-[11px] font-medium px-2 py-0.5 rounded bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]">
                {t('admin.autopilotFreeBadge')}
              </span>
            </div>
            <p className="text-xs text-[var(--ph-text-muted)]">
              {t('admin.autopilotSubtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {!driveSnapshot.hasToken ? (
              <Button
                type="button"
                size="md"
                variant="primary"
                data-testid="autopilot-connect-drive-btn"
                disabled={connectingDrive}
                onClick={() => void handleConnectDrive()}
                className="font-semibold"
              >
                {connectingDrive ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <FolderKey className="w-4 h-4" />
                )}
                <span>{t('admin.autopilotConnectDriveBtn')}</span>
              </Button>
            ) : !runResult ? (
              <Button
                type="button"
                size="md"
                variant="primary"
                data-testid="autopilot-run-btn"
                disabled={running}
                onClick={() => void handleRunAutopilot()}
                className="font-semibold"
              >
                {running ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Rocket className="w-4 h-4" />
                )}
                <span>
                  {running
                    ? t('admin.autopilotRunningBtn', {
                        step: stepProgress?.step ?? 1,
                        total: 4,
                      })
                    : t('admin.autopilotRunBtn')}
                </span>
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="autopilot-rerun-btn"
                disabled={running}
                onClick={() => void handleRunAutopilot()}
              >
                {running ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>{t('admin.autopilotRerunBtn')}</span>
              </Button>
            )}
          </div>
        </div>

        {/* Live 1/4 -> 4/4 Step Progress Indicator */}
        {(running || runResult) ? (
          <div data-testid="autopilot-progress-section" className="space-y-2.5">
            {running && stepProgress ? (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs font-medium text-[var(--ph-text)]">
                  <span>
                    {t('admin.autopilotProgressStepCounter', {
                      step: stepProgress.step,
                      total: stepProgress.totalSteps,
                    })}
                  </span>
                  <span className="font-mono-tabular text-[var(--ph-primary)]">
                    {progressPercent}%
                  </span>
                </div>
                <div className="w-full h-2 rounded-full bg-[var(--ph-surface-subtle)] overflow-hidden">
                  <div
                    className="h-full bg-[var(--ph-primary)] transition-all duration-300"
                    style={{ width: `${progressPercent}%` }}
                  />
                </div>
              </div>
            ) : null}

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {STEP_KEYS.map(({ step, labelKey }) => {
                const status = stepStatuses[step];
                return (
                  <div
                    key={step}
                    className={`rounded-lg border px-3 py-2 text-xs flex items-center gap-2 ${
                      status === 'done'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-800 dark:text-emerald-200'
                        : status === 'warning'
                          ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                          : status === 'running'
                            ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] font-semibold'
                            : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {status === 'running' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                    ) : status === 'done' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : status === 'warning' ? (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <span className="w-4 h-4 rounded-full border border-current inline-flex items-center justify-center text-[10px] font-mono-tabular shrink-0">
                        {step}
                      </span>
                    )}
                    <span className="truncate">{t(labelKey)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* Inline Error / Notice */}
        {errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
          >
            {errorMsg}
          </div>
        ) : null}

        {noticeMsg ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200 font-medium"
          >
            {noticeMsg}
          </div>
        ) : null}

        {/* Result Summary (Single Glance — Zero Scrolling) */}
        {runResult ? (
          <div
            data-testid="autopilot-result-summary"
            className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-3"
          >
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2">
                <p className="text-[var(--ph-text-muted)]">
                  {t('admin.autopilotMetricDetached')}
                </p>
                <p className="text-lg font-bold font-mono-tabular text-[var(--ph-text)]">
                  {runResult.integrity.detachedMismatchesCount}
                </p>
              </div>
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2">
                <p className="text-[var(--ph-text-muted)]">
                  {t('admin.autopilotMetricRemapped')}
                </p>
                <p className="text-lg font-bold font-mono-tabular text-[var(--ph-text)]">
                  {runResult.remap.remappedCount}
                </p>
              </div>
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2">
                <p className="text-[var(--ph-text-muted)]">
                  {t('admin.autopilotMetricKeysRecovered')}
                </p>
                <p className="text-lg font-bold font-mono-tabular text-emerald-700 dark:text-emerald-300">
                  {runResult.keys.autoAppliedCount}
                </p>
              </div>
              <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2">
                <p className="text-[var(--ph-text-muted)]">
                  {t('admin.autopilotMetricRejected')}
                </p>
                <p className="text-lg font-bold font-mono-tabular text-amber-700 dark:text-amber-300">
                  {runResult.keys.rejectedFalsePositivesTotal}
                </p>
                <p className="text-[10px] text-[var(--ph-text-subtle)] leading-tight">
                  {t('admin.autopilotMetricRejectedHint')}
                </p>
              </div>
            </div>

            {actionCounts.blockedTotalCount > 0 ? (
              <div className="space-y-0.5 px-1">
                <p
                  data-testid="autopilot-blocked-breakdown"
                  className="text-[11px] font-mono-tabular text-[var(--ph-text-muted)]"
                >
                  {t('admin.autopilotBlockedBreakdownLine', {
                    total: actionCounts.blockedTotalCount,
                    conflicts: actionCounts.blockedBreakdown.conflictCount,
                    ambiguous: actionCounts.blockedBreakdown.ambiguousCount,
                    typeMismatch: actionCounts.blockedBreakdown.typeMismatchCount,
                    scans: actionCounts.blockedBreakdown.scanNoTextCount,
                    diagrams: actionCounts.blockedBreakdown.missingDiagramCount,
                  })}
                </p>
                {actionCounts.blockedBreakdown.sharedOverlapCount > 0 ? (
                  <p
                    data-testid="autopilot-blocked-overlap-note"
                    className="text-[10px] text-[var(--ph-text-subtle)]"
                  >
                    {t('admin.autopilotBlockedOverlapNote', {
                      overlap: actionCounts.blockedBreakdown.sharedOverlapCount,
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}

            {runResult.keys.perFile.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-[11px] font-semibold text-[var(--ph-text-muted)]">
                  {t('admin.autopilotPerFileTitle', {
                    count: runResult.keys.perFile.length,
                  })}
                </p>
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-2">
                  {runResult.keys.perFile.map((file) => {
                    const fileKey = `${file.sourceLabel}:${file.driveFileId ?? ''}`;
                    const diag = file.channelDiagnostics;
                    const diagOpen = Boolean(openDiagFiles[fileKey]);
                    const trustLabel =
                      diag?.recommendedTrustSource === 'consensus'
                        ? t('admin.autopilotTrustConsensus')
                        : diag?.recommendedTrustSource === 'rgb'
                          ? t('admin.autopilotTrustRgb')
                          : diag?.recommendedTrustSource === 'grid'
                            ? t('admin.autopilotTrustGrid')
                            : diag?.recommendedTrustSource === 'manual_review'
                              ? t('admin.autopilotTrustManual')
                              : t('admin.autopilotTrustNone');
                    return (
                      <div
                        key={fileKey}
                        className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-3 py-2 text-xs space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--ph-text)] truncate">
                            {file.sourceLabel}
                          </span>
                          <span className="font-mono-tabular text-[11px] text-[var(--ph-text-muted)] shrink-0">
                            {file.questionCount} Q
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--ph-text-muted)] font-mono-tabular">
                          {t('admin.autopilotPerFileLine', {
                            applied: file.autoAppliedCount,
                            conflicts: file.conflictCount + file.typeMismatchCount,
                            ambiguous: file.ambiguousCount,
                            rejected: file.rejectedFalsePositivesCount,
                          })}
                        </p>
                        {file.skippedCount > 0 ? (
                          <p className="text-[10px] text-[var(--ph-text-subtle)]">
                            {t('admin.autopilotPerFileSkippedNote', {
                              skipped: file.skippedCount,
                            })}
                          </p>
                        ) : null}
                        {diag?.rgbEmptyHint ? (
                          <p
                            data-testid="autopilot-rgb-empty-hint"
                            className="text-[10px] text-amber-800 dark:text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded px-2 py-1 leading-snug"
                          >
                            {t('admin.autopilotRgbEmptyHint')}
                          </p>
                        ) : null}
                        {diag ? (
                          <div className="pt-1 border-t border-[var(--ph-border)]/70 space-y-1">
                            <button
                              type="button"
                              onClick={() =>
                                setOpenDiagFiles((prev) => ({
                                  ...prev,
                                  [fileKey]: !prev[fileKey],
                                }))
                              }
                              className="text-[10px] font-semibold text-[var(--ph-primary)] hover:underline cursor-pointer"
                            >
                              {t('admin.autopilotChannelDiagToggle')} ·{' '}
                              {t('admin.autopilotChannelTrustBadge', {
                                source: trustLabel,
                              })}
                            </button>
                            {diagOpen ? (
                              <div className="rounded bg-[var(--ph-surface-subtle)] p-2 text-[10px] space-y-1.5 text-[var(--ph-text-muted)]">
                                <p className="text-[var(--ph-text)]">{diag.summaryNote}</p>
                                <div>
                                  <p className="font-semibold text-[var(--ph-text)]">
                                    {t('admin.autopilotChannelRgbLabel')} (
                                    {diag.matchedFromRgbTotalCount !== undefined
                                      ? t('admin.autopilotChannelMatchedMeta', {
                                          total: diag.rgbHighCount,
                                          matched: diag.matchedFromRgbTotalCount,
                                        })
                                      : diag.rgbHighCount}
                                    ) · {t('admin.autopilotChannelSamples')}
                                  </p>
                                  <p dir="ltr" className="font-mono break-words">
                                    {diag.rgbSamplePairs.length > 0
                                      ? diag.rgbSamplePairs.join(' · ')
                                      : '—'}
                                  </p>
                                </div>
                                <div>
                                  <p className="font-semibold text-[var(--ph-text)]">
                                    {t('admin.autopilotChannelGridLabel')} (
                                    {diag.matchedFromGridTotalCount !== undefined
                                      ? t('admin.autopilotChannelMatchedMeta', {
                                          total: diag.gridValidEntryCount,
                                          matched: diag.matchedFromGridTotalCount,
                                        })
                                      : diag.gridValidEntryCount}
                                    ) · {t('admin.autopilotChannelSamples')}
                                  </p>
                                  <p dir="ltr" className="font-mono break-words">
                                    {diag.gridSamplePairs.length > 0
                                      ? diag.gridSamplePairs.join(' · ')
                                      : '—'}
                                  </p>
                                </div>
                                {diag.scopedGridBlockCount !== undefined &&
                                (diag.scopedGridBlockCount > 0 ||
                                  (diag.unresolvedGridBlockCount ?? 0) > 0) ? (
                                  <p className="text-[10px] font-mono-tabular text-[var(--ph-text-subtle)]">
                                    {t('admin.autopilotChannelBlocksMeta', {
                                      scoped: diag.scopedGridBlockCount,
                                      unresolved: diag.unresolvedGridBlockCount ?? 0,
                                    })}
                                  </p>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Phase 9.18 Interactive 1-Click Grid Block Mapper */}
            {pendingGridBlocks.length > 0 ? (
              <div
                data-testid="autopilot-grid-mapper-panel"
                className="rounded-lg border border-amber-500/40 bg-[var(--ph-surface)] p-3.5 space-y-3"
              >
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2 text-xs font-bold text-[var(--ph-text)]">
                      <Link2 className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                      <span>
                        {t('admin.autopilotGridMapperTitle', {
                          count: pendingGridBlocks.length,
                        })}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {t('admin.autopilotGridMapperSubtitle')}
                    </p>
                  </div>

                  {highConfidenceGridBlocks.length > 0 ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      data-testid="grid-mapper-autobind-high-btn"
                      disabled={busyGridBlock !== null || autoBindProgress !== null}
                      onClick={() => void handleAutoBindHighConfidence()}
                      className="shrink-0 font-semibold"
                    >
                      {autoBindProgress ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <ShieldCheck className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {autoBindProgress
                          ? t('admin.autopilotGridMapperAutoBindRunning', {
                              done: autoBindProgress.done,
                              total: autoBindProgress.total,
                            })
                          : t('admin.autopilotGridMapperAutoBindHighBtn', {
                              count: highConfidenceGridBlocks.length,
                            })}
                      </span>
                    </Button>
                  ) : null}
                </div>

                <div className="space-y-2.5">
                  {pendingGridBlocks.map(({ key, sourceLabel, driveFileId, block, candidateSections }) => {
                    const selectedSlug = selectedBlockSections[key] ?? '';
                    const isBusy = busyGridBlock === key;
                    const confidence = block.suggestionConfidence ?? 'none';
                    const confidenceLabel =
                      confidence === 'high'
                        ? t('admin.autopilotGridMapperConfidenceHigh')
                        : confidence === 'medium'
                          ? t('admin.autopilotGridMapperConfidenceMedium')
                          : t('admin.autopilotGridMapperConfidenceNone');
                    const confidenceClasses =
                      confidence === 'high'
                        ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border border-emerald-500/30'
                        : confidence === 'medium'
                          ? 'bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/30'
                          : 'bg-[var(--ph-surface)] text-[var(--ph-text-muted)] border border-[var(--ph-border)]';
                    return (
                      <div
                        key={key}
                        data-testid={`grid-mapper-row-${block.blockId}`}
                        className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <span className="font-semibold text-[var(--ph-text)]">
                              {sourceLabel}
                            </span>
                            <span className="rounded bg-[var(--ph-primary-soft)] px-2 py-0.5 text-[10px] font-mono-tabular font-semibold text-[var(--ph-primary)]">
                              {t('admin.autopilotGridMapperPageBadge', {
                                page: block.pageNumber,
                              })}
                            </span>
                            {block.minQ !== null && block.maxQ !== null ? (
                              <span
                                dir="ltr"
                                className="text-[11px] font-mono-tabular text-[var(--ph-text-muted)]"
                              >
                                {t('admin.autopilotGridMapperRangeMeta', {
                                  min: block.minQ,
                                  max: block.maxQ,
                                  count: block.entryCount,
                                })}
                              </span>
                            ) : null}
                            <span
                              data-testid={`grid-mapper-confidence-${block.blockId}`}
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${confidenceClasses}`}
                            >
                              {confidenceLabel}
                            </span>
                            {block.isContinuationOfPage ? (
                              <span
                                data-testid={`grid-mapper-continuation-${block.blockId}`}
                                className="rounded bg-sky-500/15 border border-sky-500/30 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 dark:text-sky-200"
                              >
                                {t('admin.autopilotGridMapperContinuationBadge', {
                                  page: block.isContinuationOfPage,
                                })}
                              </span>
                            ) : null}
                          </div>

                          {block.driveViewUrl ? (
                            <a
                              href={block.driveViewUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--ph-primary)] hover:underline shrink-0"
                            >
                              <span>{t('admin.autopilotGridMapperOpenDrive')}</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : null}
                        </div>

                        {block.suggestionEvidenceHeading ? (
                          <div
                            data-testid={`grid-mapper-evidence-${block.blockId}`}
                            className="rounded border border-emerald-500/25 bg-emerald-500/5 px-2 py-1 text-[11px] text-[var(--ph-text)]"
                          >
                            <span className="font-semibold text-emerald-800 dark:text-emerald-200">
                              {t('admin.autopilotGridMapperEvidenceBeforeCt')}:
                            </span>{' '}
                            <span dir="ltr" className="font-medium">
                              {block.suggestionEvidenceHeading}
                            </span>
                          </div>
                        ) : block.suggestionReason ? (
                          <p className="text-[10px] text-[var(--ph-text-muted)]">
                            <span dir="ltr">{block.suggestionReason}</span>
                          </p>
                        ) : null}

                        <p
                          dir="ltr"
                          className="font-mono text-[11px] text-[var(--ph-text)] bg-[var(--ph-surface)] border border-[var(--ph-border)] rounded px-2 py-1 break-words"
                        >
                          {block.samplePairs.join(' · ')}
                        </p>

                        {(block.skippedEntriesCount ?? 0) > 0 ? (
                          <p
                            data-testid={`grid-mapper-skipped-${block.blockId}`}
                            className="text-[10px] text-amber-800 dark:text-amber-200"
                          >
                            {t('admin.autopilotGridMapperSkippedNote', {
                              count: block.skippedEntriesCount ?? 0,
                            })}
                          </p>
                        ) : null}

                        {(block.surroundingTextAbove || block.surroundingTextBelow) ? (
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-1.5 text-[10px] text-[var(--ph-text-muted)]">
                            {block.surroundingTextAbove ? (
                              <p className="truncate">
                                <span className="font-semibold text-[var(--ph-text)]">
                                  {t('admin.autopilotGridMapperAboveLabel')}:
                                </span>{' '}
                                <span dir="ltr">{block.surroundingTextAbove}</span>
                              </p>
                            ) : null}
                            {block.surroundingTextBelow ? (
                              <p className="truncate">
                                <span className="font-semibold text-[var(--ph-text)]">
                                  {t('admin.autopilotGridMapperBelowLabel')}:
                                </span>{' '}
                                <span dir="ltr">{block.surroundingTextBelow}</span>
                              </p>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-1">
                          <select
                            data-testid={`grid-mapper-select-${block.blockId}`}
                            value={selectedSlug}
                            disabled={isBusy || busyGridBlock !== null || autoBindProgress !== null}
                            onChange={(e) =>
                              setSelectedBlockSections((prev) => ({
                                ...prev,
                                [key]: e.target.value,
                              }))
                            }
                            className="flex-1 min-w-0 rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-xs text-[var(--ph-text)] focus:outline-none focus:ring-2 focus:ring-[var(--ph-primary)]/40"
                          >
                            <option value="">
                              {t('admin.autopilotGridMapperSelectPlaceholder')}
                            </option>
                            {candidateSections.map((sec) => (
                              <option key={sec.slug} value={sec.slug}>
                                {t('admin.autopilotGridMapperSectionOption', {
                                  slug: sec.slug,
                                  count: sec.questionCount,
                                  minPage: sec.minPage ?? '?',
                                  maxPage: sec.maxPage ?? '?',
                                  keyed: sec.keyedCount,
                                })}
                              </option>
                            ))}
                          </select>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              variant="primary"
                              data-testid={`grid-mapper-bind-${block.blockId}`}
                              disabled={
                                !selectedSlug ||
                                isBusy ||
                                busyGridBlock !== null ||
                                autoBindProgress !== null
                              }
                              onClick={() =>
                                void handleBindGridBlock(key, sourceLabel, driveFileId, block)
                              }
                            >
                              {isBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Link2 className="w-3.5 h-3.5" />
                              )}
                              <span>{t('admin.autopilotGridMapperBindBtn')}</span>
                            </Button>

                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`grid-mapper-ignore-${block.blockId}`}
                              disabled={
                                isBusy ||
                                busyGridBlock !== null ||
                                autoBindProgress !== null
                              }
                              onClick={() => void handleIgnoreGridBlock(key, driveFileId, block)}
                            >
                              <span>{t('admin.autopilotGridMapperIgnoreBtn')}</span>
                            </Button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Compact Auto-Bind Summary Table (Zero Auto-Publish) */}
            {boundBlockSummaryRows.length > 0 ? (
              <div
                data-testid="grid-mapper-summary-table"
                className="rounded-lg border border-emerald-500/35 bg-[var(--ph-surface)] p-3 space-y-2"
              >
                <p className="text-xs font-bold text-emerald-800 dark:text-emerald-200 flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{t('admin.autopilotGridMapperAutoBindSummaryTitle')}</span>
                </p>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--ph-border)] text-[var(--ph-text-muted)] text-start">
                        <th className="py-1.5 pe-3 font-semibold text-start">
                          {t('admin.autopilotGridMapperColPdf')}
                        </th>
                        <th className="py-1.5 px-2 font-semibold text-start">
                          {t('admin.autopilotGridMapperColPage')}
                        </th>
                        <th className="py-1.5 px-2 font-semibold text-start">
                          {t('admin.autopilotGridMapperColSection')}
                        </th>
                        <th className="py-1.5 px-2 font-semibold text-start">
                          {t('admin.autopilotGridMapperColEvidence')}
                        </th>
                        <th className="py-1.5 px-2 font-semibold text-end">
                          {t('admin.autopilotGridMapperColApplied')}
                        </th>
                        <th className="py-1.5 ps-2 font-semibold text-start">
                          {t('admin.autopilotGridMapperColNotes')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {boundBlockSummaryRows.map((row) => (
                        <tr
                          key={row.key}
                          className="border-b border-[var(--ph-border)]/60 last:border-b-0"
                        >
                          <td className="py-1.5 pe-3 font-medium text-[var(--ph-text)]">
                            {row.sourceLabel}
                          </td>
                          <td className="py-1.5 px-2 font-mono-tabular text-[var(--ph-text)]">
                            p.{row.pageNumber}
                          </td>
                          <td dir="ltr" className="py-1.5 px-2 font-mono text-[var(--ph-primary)]">
                            {row.sectionSlug}
                          </td>
                          <td className="py-1.5 px-2 text-[var(--ph-text-muted)] max-w-[260px] truncate">
                            <span dir="ltr">{row.evidence}</span>
                          </td>
                          <td className="py-1.5 px-2 font-mono-tabular font-bold text-emerald-700 dark:text-emerald-300 text-end">
                            {row.appliedCount}
                          </td>
                          <td className="py-1.5 ps-2 font-mono-tabular text-[var(--ph-text-muted)]">
                            {t('admin.autopilotGridMapperNoteRow', {
                              skippedPub: row.skippedPublishedCount,
                              blockedQcs: row.blockedQcsMultiKeyCount,
                              ignoredEntries: row.ignoredEntriesCount,
                            })}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}

            {runResult.warnings.length > 0 ? (
              <div className="rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-900 dark:text-amber-100 space-y-0.5">
                <p className="font-semibold flex items-center gap-1">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>{t('admin.autopilotWarningsTitle')}</span>
                </p>
                {runResult.warnings.map((w, idx) => (
                  <p key={idx}>{w}</p>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Max 3 Big Clear Action Buttons (Shown when ready or after run) */}
        {canBulkPublish && (runResult || driveSnapshot.hasToken) ? (
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                type="button"
                size="md"
                data-testid="autopilot-publish-official-btn"
                disabled={
                  running || busyPublish !== null || safeOfficialPublishCount === 0
                }
                onClick={() => void handlePublishOfficial()}
                className="bg-emerald-600 hover:bg-emerald-700 text-white border-emerald-700 font-semibold"
              >
                {busyPublish === 'official' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-4 h-4" />
                )}
                <span>
                  {t('admin.autopilotPublishOfficialBtn', {
                    count: safeOfficialPublishCount,
                  })}
                </span>
              </Button>

              <Button
                type="button"
                size="md"
                data-testid="autopilot-publish-sans-corrige-btn"
                disabled={
                  running || busyPublish !== null || actionCounts.readySansCorrigeCount === 0
                }
                onClick={() => void handlePublishSansCorrige()}
                className="bg-amber-600 hover:bg-amber-700 text-white border-amber-700 font-semibold"
              >
                {busyPublish === 'sans_corrige' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Sparkles className="w-4 h-4" />
                )}
                <span>
                  {t('admin.autopilotPublishSansCorrigeBtn', {
                    count: actionCounts.readySansCorrigeCount,
                  })}
                </span>
              </Button>

              {actionCounts.blockedTotalCount > 0 ? (
                <Button
                  type="button"
                  size="md"
                  variant="outline"
                  data-testid="autopilot-view-blocked-btn"
                  disabled={running}
                  onClick={() => {
                    setBlockedTab(
                      effectiveBlocked.conflictItems.length > 0 ? 'conflicts' : 'all'
                    );
                    setBlockedModalOpen(true);
                  }}
                  className="border-amber-500/50 text-amber-800 dark:text-amber-200 hover:bg-amber-500/10 font-semibold"
                >
                  <AlertTriangle className="w-4 h-4" />
                  <span>
                    {t('admin.autopilotViewBlockedBtn', {
                      count: actionCounts.blockedTotalCount,
                    })}
                  </span>
                </Button>
              ) : null}
            </div>
            {actionCounts.unscopedGridBlockedCount > 0 ? (
              <div
                data-testid="autopilot-unscoped-grid-warning"
                className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-[11px] font-medium text-amber-900 dark:text-amber-100 flex items-center gap-2"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>
                  {t('admin.autopilotUnscopedGridWarning', {
                    count: actionCounts.unscopedGridBlockedCount,
                  })}
                </span>
              </div>
            ) : null}
            {runResult && actionCounts.preExistingReadyOfficialCount > 0 ? (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--ph-text-muted)]">
                  <p data-testid="autopilot-preexisting-verified-note">
                    {t('admin.autopilotPreExistingVerifiedNote', {
                      extra: actionCounts.preExistingReadyOfficialCount,
                    })}
                  </p>
                  <button
                    type="button"
                    data-testid="autopilot-audit-preverified-btn"
                    disabled={busyPreVerified !== null}
                    onClick={() => void handleAuditPreVerified()}
                    className="font-semibold text-[var(--ph-primary)] hover:underline cursor-pointer disabled:opacity-50"
                  >
                    {busyPreVerified === 'audit'
                      ? t('admin.autopilotAuditPreVerifiedLoading')
                      : t('admin.autopilotAuditPreVerifiedBtn')}
                  </button>
                </div>
                {preVerifiedOpen && preVerifiedAudit ? (
                  <div
                    data-testid="autopilot-preverified-panel"
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2 text-[11px]"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-[var(--ph-text)] font-mono-tabular">
                        {t('admin.autopilotAuditPreVerifiedSummary', {
                          total: preVerifiedAudit.totalPreVerifiedCount,
                          consensus: preVerifiedAudit.byProvenance.pdfConsensus,
                          rgb: preVerifiedAudit.byProvenance.pdfRgb,
                          grid: preVerifiedAudit.byProvenance.pdfGrid,
                          other: preVerifiedAudit.byProvenance.otherPreExisting,
                        })}
                      </p>
                      {(() => {
                        const suspiciousIds = preVerifiedAudit.items
                          .filter((it) => it.isSuspiciousUnscopedGrid)
                          .map((it) => it.questionId);
                        if (suspiciousIds.length === 0) return null;
                        return (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid="autopilot-clear-stale-keys-btn"
                            disabled={busyPreVerified !== null}
                            onClick={() => void handleClearStaleKeys(suspiciousIds)}
                            className="border-amber-500/50 text-amber-800 dark:text-amber-200 hover:bg-amber-500/10"
                          >
                            {busyPreVerified === 'clear' ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <AlertTriangle className="w-3.5 h-3.5" />
                            )}
                            <span>
                              {t('admin.autopilotClearStaleKeysBtn', {
                                count: suspiciousIds.length,
                              })}
                            </span>
                          </Button>
                        );
                      })()}
                    </div>
                    <div className="max-h-44 overflow-y-auto ph-scroll-thin space-y-1">
                      {preVerifiedAudit.items.map((it) => (
                        <div
                          key={it.questionId}
                          className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-[10px] space-y-0.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-mono">
                            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                              <span dir="ltr" className="font-semibold text-[var(--ph-text)]">
                                {it.questionId}
                              </span>
                              <span dir="ltr" className="text-[var(--ph-text-muted)] truncate">
                                {it.sourceQuestionRef ?? it.sourceLabel}
                              </span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span dir="ltr" className="text-emerald-700 dark:text-emerald-300 font-semibold">
                                {it.correctLabels.join(',')}
                              </span>
                              <span dir="ltr" className="text-[var(--ph-text-subtle)]">
                                {it.provenanceTag ?? it.provenanceKind}
                              </span>
                              {it.isSuspiciousUnscopedGrid ? (
                                <span className="rounded border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-amber-800 dark:text-amber-200 font-sans">
                                  {it.unscopedReason === 'mismatched_section_grid'
                                    ? t('admin.autopilotSuspiciousMismatchedTag')
                                    : t('admin.autopilotSuspiciousUnscopedTag')}
                                </span>
                              ) : null}
                            </div>
                          </div>
                          {it.provenanceReason ? (
                            <p className="text-[10px] font-sans text-[var(--ph-text-muted)]">
                              <span className="font-semibold text-[var(--ph-text)]">
                                {t('admin.autopilotAuditProvenanceReasonLabel')}:
                              </span>{' '}
                              {it.provenanceReason}
                            </p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Compact 1-line Footer Link to QROC Review Queue */}
      <div className="border-t border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-[var(--ph-text-muted)]">
          {t('admin.autopilotSafetyNote')}
        </span>
        {onOpenQrocTab ? (
          <button
            type="button"
            data-testid="autopilot-qroc-link"
            onClick={onOpenQrocTab}
            className="inline-flex items-center gap-1.5 font-semibold text-[var(--ph-primary)] hover:underline cursor-pointer"
          >
            <span>
              {t('admin.autopilotQrocFooterLink', {
                count: qrocInReviewCount,
              })}
            </span>
            <ArrowRight className="w-3.5 h-3.5 rtl:rotate-180" />
          </button>
        ) : (
          <span className="font-mono-tabular text-[var(--ph-text-muted)]">
            {t('admin.autopilotQrocFooterLink', {
              count: qrocInReviewCount,
            })}
          </span>
        )}
      </div>

      {/* Centered Blocked Cases Modal */}
      <Dialog open={blockedModalOpen} onOpenChange={setBlockedModalOpen}>
        <DialogContent
          className="max-w-3xl ph-scroll-thin flex flex-col max-h-[88vh] overflow-hidden"
          title={t('admin.autopilotBlockedModalTitle', {
            count: actionCounts.blockedTotalCount,
          })}
        >
          {/* Sticky Grouped Breakdown & Filter Tabs */}
          <div
            data-testid="blocked-modal-tabs"
            className="flex flex-wrap items-center gap-1.5 pb-3 mb-3 border-b border-[var(--ph-border)] shrink-0"
          >
            {(
              [
                {
                  id: 'all',
                  label: t('admin.autopilotTabAll', { count: actionCounts.blockedTotalCount }),
                  show: true,
                },
                {
                  id: 'conflicts',
                  label: t('admin.autopilotTabConflicts', {
                    count: effectiveBlocked.conflictItems.length,
                  }),
                  show: effectiveBlocked.conflictItems.length > 0,
                },
                {
                  id: 'type_mismatch',
                  label: t('admin.autopilotTabTypeMismatch', {
                    count: effectiveBlocked.typeMismatchItems.length,
                  }),
                  show: effectiveBlocked.typeMismatchItems.length > 0,
                },
                {
                  id: 'ambiguous',
                  label: t('admin.autopilotTabAmbiguous', {
                    count: effectiveBlocked.ambiguousItems.length,
                  }),
                  show: effectiveBlocked.ambiguousItems.length > 0,
                },
                {
                  id: 'scans',
                  label: t('admin.autopilotTabScans', {
                    count: effectiveBlocked.scanNoTextItems.length,
                  }),
                  show: effectiveBlocked.scanNoTextItems.length > 0,
                },
                {
                  id: 'diagrams',
                  label: t('admin.autopilotTabDiagrams', {
                    count: effectiveBlocked.missingDiagramCount,
                  }),
                  show: effectiveBlocked.missingDiagramCount > 0,
                },
              ] as const
            )
              .filter((tab) => tab.show)
              .map((tab) => {
                const active = blockedTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    data-testid={`blocked-tab-${tab.id}`}
                    onClick={() => setBlockedTab(tab.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]'
                        : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
          </div>

          <div
            data-testid="blocked-modal-scroll"
            className="flex-1 min-h-0 overflow-y-auto ph-scroll-thin space-y-5 pe-2"
          >
            {/* Section 1: Genuine Binary Key Conflicts (Couleur vs Grille) */}
            {(blockedTab === 'all' || blockedTab === 'conflicts') &&
            effectiveBlocked.conflictItems.length > 0 ? (
              <div data-testid="blocked-section-conflicts" className="space-y-2.5">
                <div className="sticky top-0 z-10 rounded-lg border border-amber-500/35 bg-[var(--ph-surface)]/95 backdrop-blur-sm px-3 py-2.5 space-y-2 shadow-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs font-bold text-amber-800 dark:text-amber-200">
                      {t('admin.autopilotBlockedConflictsTitle', {
                        count: effectiveBlocked.conflictItems.length,
                      })}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="autopilot-bulk-apply-color-btn"
                        disabled={
                          busyBlockedAction !== null ||
                          bulkColorQcsViolations > 0 ||
                          !bulkColorAllHaveLetters
                        }
                        onClick={() => void handleBulkResolveConflicts('rgb')}
                      >
                        {busyBlockedAction === 'bulk-rgb' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : null}
                        <span>{t('admin.autopilotBulkApplyColorBtn')}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="autopilot-bulk-apply-grid-btn"
                        disabled={
                          busyBlockedAction !== null ||
                          bulkGridQcsViolations > 0 ||
                          !bulkGridAllHaveLetters
                        }
                        onClick={() => void handleBulkResolveConflicts('grid')}
                      >
                        {busyBlockedAction === 'bulk-grid' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : null}
                        <span>{t('admin.autopilotBulkApplyGridBtn')}</span>
                      </Button>
                    </div>
                  </div>
                  {(bulkColorQcsViolations > 0 || bulkGridQcsViolations > 0) ? (
                    <div className="text-[11px] text-amber-800 dark:text-amber-200 space-y-0.5">
                      {bulkColorQcsViolations > 0 ? (
                        <p>
                          {t('admin.autopilotBulkColorBlockedQcs', {
                            count: bulkColorQcsViolations,
                          })}
                        </p>
                      ) : null}
                      {bulkGridQcsViolations > 0 ? (
                        <p>
                          {t('admin.autopilotBulkGridBlockedQcs', {
                            count: bulkGridQcsViolations,
                          })}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                <div className="space-y-2.5">
                  {effectiveBlocked.conflictItems.map((it) => {
                    const busyRow = busyBlockedAction === `conflict-${it.questionId}`;
                    return (
                      <div
                        key={it.questionId}
                        data-testid={`conflict-card-${it.questionId}`}
                        className="rounded-lg border border-amber-500/30 bg-amber-500/5 p-3 text-xs space-y-2.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-semibold text-[var(--ph-text)]">
                              {it.moduleCode}
                            </span>
                            <span className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-1.5 py-0.5 text-[10px] font-bold">
                              {it.questionType}
                            </span>
                            <span dir="ltr" className="text-[var(--ph-text-muted)] font-mono text-[11px]">
                              {it.sourceQuestionRef ?? it.questionId}
                            </span>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {it.driveFileId && it.rgbPageNumber ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePreviewPdfPage(
                                    it.driveFileId,
                                    it.rgbPageNumber,
                                    `${it.sourceLabel} — ${t('admin.autopilotTrustRgb')} p.${it.rgbPageNumber}`
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--ph-surface-subtle)] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                <span>
                                  {t('admin.autopilotTrustRgb')} p.{it.rgbPageNumber}
                                </span>
                              </button>
                            ) : null}
                            {it.driveFileId &&
                            it.gridPageNumber &&
                            it.gridPageNumber !== it.rgbPageNumber ? (
                              <button
                                type="button"
                                onClick={() =>
                                  void handlePreviewPdfPage(
                                    it.driveFileId,
                                    it.gridPageNumber,
                                    `${it.sourceLabel} — ${t('admin.autopilotTrustGrid')} p.${it.gridPageNumber}`
                                  )
                                }
                                className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--ph-surface-subtle)] cursor-pointer"
                              >
                                <Eye className="w-3 h-3" />
                                <span>
                                  {t('admin.autopilotTrustGrid')} p.{it.gridPageNumber}
                                </span>
                              </button>
                            ) : null}
                          </div>
                        </div>

                        <p dir="auto" className="text-[var(--ph-text)] line-clamp-2">{it.stem}</p>

                        {/* Explicit Channel-by-Channel Comparison */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-2 flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ph-text)]">
                              {it.rgbHex ? (
                                <span
                                  aria-hidden="true"
                                  className="w-3 h-3 rounded-sm border border-black/20 shrink-0"
                                  style={{ backgroundColor: it.rgbHex }}
                                />
                              ) : null}
                              <span className="font-mono">
                                {t('admin.autopilotColorValueLine', {
                                  letters: it.rgbLetters?.join(', ') ?? '—',
                                })}
                              </span>
                            </span>
                            <span dir="ltr" className="text-[10px] font-mono-tabular text-[var(--ph-text-muted)] shrink-0">
                              {it.rgbPageNumber ? `p.${it.rgbPageNumber}` : ''}
                              {it.rgbHex ? ` · ${it.rgbHex}` : ''}
                            </span>
                          </div>

                          <div className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-2 flex items-center justify-between gap-2">
                            <span className="font-semibold font-mono text-[var(--ph-text)]">
                              {t('admin.autopilotGridValueLine', {
                                letters: it.gridLetters?.join(', ') ?? '—',
                              })}
                            </span>
                            <span dir="ltr" className="text-[10px] font-mono-tabular text-[var(--ph-text-muted)] shrink-0">
                              {it.gridPageNumber ? `p.${it.gridPageNumber}` : ''}
                            </span>
                          </div>
                        </div>

                        <p dir="auto" className="text-[11px] text-[var(--ph-text-muted)]">{it.reason}</p>

                        {/* 3 Clear Side-by-Side Actions */}
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid={`conflict-keep-color-${it.questionId}`}
                            disabled={busyRow || !it.rgbLetters || it.rgbLetters.length === 0}
                            onClick={() => void handleResolveConflict(it, 'rgb', 'conflictItems')}
                          >
                            {t('admin.autopilotChoiceColor')}
                          </Button>

                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            data-testid={`conflict-keep-grid-${it.questionId}`}
                            disabled={busyRow || !it.gridLetters || it.gridLetters.length === 0}
                            onClick={() => void handleResolveConflict(it, 'grid', 'conflictItems')}
                          >
                            {t('admin.autopilotChoiceGrid')}
                          </Button>

                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            data-testid={`conflict-keep-none-${it.questionId}`}
                            disabled={busyRow}
                            onClick={() =>
                              void handleResolveConflict(it, 'keep_sans_corrige', 'conflictItems')
                            }
                          >
                            {t('admin.autopilotChoiceKeepSansCorrige')}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Section 2: QCS multi-key type mismatch */}
            {(blockedTab === 'all' || blockedTab === 'type_mismatch') &&
            effectiveBlocked.typeMismatchItems.length > 0 ? (
              <div data-testid="blocked-section-type-mismatch" className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-bold text-purple-800 dark:text-purple-200">
                    {t('admin.autopilotBlockedTypeMismatchTitle', {
                      count: effectiveBlocked.typeMismatchItems.length,
                    })}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="primary"
                    data-testid="autopilot-retype-all-qcm-btn"
                    disabled={busyBlockedAction !== null}
                    onClick={() => void handleRetypeAllQcsAndApply()}
                  >
                    {busyBlockedAction === 'retype_all' ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ShieldCheck className="w-3.5 h-3.5" />
                    )}
                    <span>{t('admin.autopilotRetypeAllBtn')}</span>
                  </Button>
                </div>

                <div className="space-y-1.5">
                  {effectiveBlocked.typeMismatchItems.map((it) => (
                    <div
                      key={it.questionId}
                      className="rounded-lg border border-purple-500/25 bg-purple-500/5 p-2.5 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span dir="ltr" className="font-semibold">
                          {it.moduleCode} · QCS → QCM ·{' '}
                          {it.sourceQuestionRef ?? it.questionId}
                        </span>
                        <span dir="ltr" className="font-mono font-semibold text-purple-800 dark:text-purple-200">
                          {it.recommendedLetters.join(', ')}
                        </span>
                      </div>
                      <p dir="auto" className="text-[var(--ph-text-muted)] line-clamp-2">{it.stem}</p>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Section 3: Ambiguous / uncertain section (separate from binary conflicts) */}
            {(blockedTab === 'all' || blockedTab === 'ambiguous') &&
            effectiveBlocked.ambiguousItems.length > 0 ? (
              <div data-testid="blocked-section-ambiguous" className="space-y-2.5">
                <div className="space-y-0.5">
                  <p className="text-xs font-bold text-slate-700 dark:text-slate-200">
                    {t('admin.autopilotBlockedAmbiguousTitle', {
                      count: effectiveBlocked.ambiguousItems.length,
                    })}
                  </p>
                  <p className="text-[11px] text-[var(--ph-text-muted)]">
                    {t('admin.autopilotBlockedAmbiguousHint')}
                  </p>
                </div>

                <div className="space-y-2">
                  {effectiveBlocked.ambiguousItems.map((it) => {
                    const busyRow = busyBlockedAction === `conflict-${it.questionId}`;
                    return (
                      <div
                        key={it.questionId}
                        className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-xs space-y-2"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-[var(--ph-text)]">
                            {it.moduleCode} · {it.questionType} ·{' '}
                            {it.sourceQuestionRef ?? it.questionId}
                          </span>
                          {it.driveFileId && (it.rgbPageNumber || it.gridPageNumber) ? (
                            <button
                              type="button"
                              onClick={() =>
                                void handlePreviewPdfPage(
                                  it.driveFileId,
                                  it.rgbPageNumber ?? it.gridPageNumber,
                                  `${it.sourceLabel} — p.${it.rgbPageNumber ?? it.gridPageNumber}`
                                )
                              }
                              className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px] hover:bg-[var(--ph-surface-subtle)] cursor-pointer"
                            >
                              <Eye className="w-3 h-3" />
                              <span>
                                {t('admin.forensicsRecoverViewPdfPage', {
                                  page: it.rgbPageNumber ?? it.gridPageNumber ?? 1,
                                })}
                              </span>
                            </button>
                          ) : null}
                        </div>
                        <p dir="auto" className="text-[var(--ph-text)] line-clamp-2">{it.stem}</p>
                        <p dir="auto" className="text-[11px] text-[var(--ph-text-muted)]">{it.reason}</p>
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {it.rgbLetters && it.rgbLetters.length > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyRow}
                              onClick={() =>
                                void handleResolveConflict(it, 'rgb', 'ambiguousItems')
                              }
                            >
                              {t('admin.autopilotChoiceColor')} ({it.rgbLetters.join(',')})
                            </Button>
                          ) : null}
                          {it.gridLetters && it.gridLetters.length > 0 ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyRow}
                              onClick={() =>
                                void handleResolveConflict(it, 'grid', 'ambiguousItems')
                              }
                            >
                              {t('admin.autopilotChoiceGrid')} ({it.gridLetters.join(',')})
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            disabled={busyRow}
                            onClick={() =>
                              void handleResolveConflict(
                                it,
                                'keep_sans_corrige',
                                'ambiguousItems'
                              )
                            }
                          >
                            {t('admin.autopilotChoiceKeepSansCorrige')}
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {/* Section 4: Scan sans texte & quarantined missing-diagram items */}
            {((blockedTab === 'all' || blockedTab === 'scans') &&
              effectiveBlocked.scanNoTextItems.length > 0) ||
            ((blockedTab === 'all' || blockedTab === 'diagrams') &&
              effectiveBlocked.missingDiagramCount > 0) ? (
              <div className="space-y-2">
                <p className="text-xs font-bold text-[var(--ph-text)]">
                  {t('admin.autopilotBlockedQuarantineTitle')}
                </p>
                {(blockedTab === 'all' || blockedTab === 'diagrams') &&
                effectiveBlocked.missingDiagramCount > 0 ? (
                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 text-xs text-[var(--ph-text-muted)]">
                    {t('admin.autopilotBlockedMissingDiagramLine', {
                      count: effectiveBlocked.missingDiagramCount,
                    })}
                  </div>
                ) : null}
                {(blockedTab === 'all' || blockedTab === 'scans')
                  ? effectiveBlocked.scanNoTextItems.map((it) => (
                      <div
                        key={it.questionId}
                        className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <p className="font-semibold text-[var(--ph-text)]">
                            {it.moduleCode} · {it.driveFileName ?? it.driveFileId ?? '—'}{' '}
                            {it.sourcePageNumber ? `p.${it.sourcePageNumber}` : ''}
                          </p>
                          <p className="text-[var(--ph-text-muted)] truncate">{it.stem}</p>
                        </div>
                        {it.driveFileId && it.sourcePageNumber ? (
                          <button
                            type="button"
                            onClick={() =>
                              void handlePreviewPdfPage(
                                it.driveFileId,
                                it.sourcePageNumber,
                                `${it.driveFileName ?? it.driveFileId} — p.${it.sourcePageNumber}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-1 text-[11px] cursor-pointer"
                          >
                            <Eye className="w-3 h-3" />
                            <span>
                              {t('admin.forensicsRecoverViewPdfPage', {
                                page: it.sourcePageNumber,
                              })}
                            </span>
                          </button>
                        ) : null}
                      </div>
                    ))
                  : null}
              </div>
            ) : null}

            {actionCounts.blockedTotalCount === 0 ? (
              <p className="text-xs text-[var(--ph-text-muted)] py-6 text-center">
                {t('admin.autopilotBlockedEmptyTab')}
              </p>
            ) : null}
          </div>

          <div className="flex justify-end pt-3 mt-3 border-t border-[var(--ph-border)] shrink-0">
            <Button
              type="button"
              variant="outline"
              onClick={() => setBlockedModalOpen(false)}
            >
              {t('common.close')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* PDF Page Visual Check Modal */}
      <Dialog
        open={pdfModal.open}
        onOpenChange={(open) => setPdfModal((prev) => ({ ...prev, open }))}
      >
        <DialogContent
          title={t('admin.forensicsRecoverViewPageTitle', { page: pdfModal.pageNumber })}
        >
          <div className="space-y-3">
            <p className="text-xs text-[var(--ph-text-muted)]">{pdfModal.label}</p>
            {pdfModal.loading ? (
              <div className="flex items-center justify-center py-12">
                <Loader2 className="w-6 h-6 animate-spin text-[var(--ph-primary)]" />
              </div>
            ) : pdfModal.error ? (
              <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-200">
                {pdfModal.error}
              </div>
            ) : pdfModal.dataUrl ? (
              <div className="max-h-[70vh] overflow-auto rounded-lg border border-[var(--ph-border)] bg-white p-2">
                <img
                  src={pdfModal.dataUrl}
                  alt={pdfModal.label}
                  className="w-full h-auto block"
                />
              </div>
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
