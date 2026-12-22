import React, { useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  KeyRound,
  Loader2,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { useI18n } from '../i18n/I18nContext';
import {
  ApiClientError,
  apiFetch,
  applyOfficialKeyRecovery,
  applySafePageRemap,
  previewOfficialKeyRecovery,
  previewSafePageRemap,
  type KeyRecoveryCategoryDto,
  type KeyRecoveryMatchItemDto,
  type OfficialKeyRecoveryPreviewReportDto,
  type SafePageRemapPreviewReportDto,
} from '../lib/api';
import { getAdminDriveToken } from '../lib/adminDriveDiscoveryAuth';
import { DrivePdfPageRenderCache } from '../lib/drivePdfPageRenderer';

interface OfficialKeyRecoverySectionProps {
  scope: 'all' | 'QCM_QCS' | 'QROC';
  onChanged?: () => void | Promise<void>;
}

type ConflictChoice = 'grid' | 'rgb' | 'ignore';

export function OfficialKeyRecoverySection({
  scope,
  onChanged,
}: OfficialKeyRecoverySectionProps) {
  const { t } = useI18n();
  const pdfCacheRef = useRef<DrivePdfPageRenderCache | null>(null);

  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // Official Key Recovery state
  const [recoveryReport, setRecoveryReport] = useState<OfficialKeyRecoveryPreviewReportDto | null>(null);
  const [expandedFileKeys, setExpandedFileKeys] = useState<Set<string>>(new Set());
  const [conflictChoices, setConflictChoices] = useState<Record<string, ConflictChoice>>({});
  const [retypeQcmIds, setRetypeQcmIds] = useState<Set<string>>(new Set());
  const [allowOverwritePublished, setAllowOverwritePublished] = useState(false);
  const [applyModalOpen, setApplyModalOpen] = useState(false);

  // Visual check PDF page modal state
  const [pdfModal, setPdfModal] = useState<{
    open: boolean;
    driveFileId: string;
    pageNumber: number;
    label: string;
    dataUrl: string | null;
    loading: boolean;
    error: string | null;
  }>({
    open: false,
    driveFileId: '',
    pageNumber: 1,
    label: '',
    dataUrl: null,
    loading: false,
    error: null,
  });

  // Safe page remap state
  const [remapReport, setRemapReport] = useState<SafePageRemapPreviewReportDto | null>(null);

  function getPdfCache() {
    if (!pdfCacheRef.current) pdfCacheRef.current = new DrivePdfPageRenderCache();
    return pdfCacheRef.current;
  }

  async function handlePreviewRecovery() {
    setBusyAction('recovery_preview');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const token = getAdminDriveToken();
      const report = await previewOfficialKeyRecovery({
        googleAccessToken: token,
        includePublished: false,
        maxFiles: 10,
      });
      setRecoveryReport(report);
      // Pre-expand first file with actionable items
      const firstKey = report.files.find(
        (f) =>
          f.counts.officialConsensus +
            f.counts.rgbOnlyHigh +
            f.counts.gridOnlyHigh +
            f.counts.keyConflict >
          0
      );
      setExpandedFileKeys(
        firstKey ? new Set([`${firstKey.sourceLabel}:${firstKey.driveFileId ?? ''}`]) : new Set()
      );
      setConflictChoices({});
      setRetypeQcmIds(new Set());
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  function buildApplicablePayloads(): Array<{
    questionId: string;
    letters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
    category: KeyRecoveryCategoryDto;
    gridPageNumber: number | null;
    rgbHex: string | null;
    rgbPageNumber: number | null;
    retypeToQcm: boolean;
  }> {
    if (!recoveryReport) return [];
    const out: Array<{
      questionId: string;
      letters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
      category: KeyRecoveryCategoryDto;
      gridPageNumber: number | null;
      rgbHex: string | null;
      rgbPageNumber: number | null;
      retypeToQcm: boolean;
    }> = [];

    for (const file of recoveryReport.files) {
      for (const item of file.items) {
        let letters: Array<'A' | 'B' | 'C' | 'D' | 'E'> = [];
        if (
          item.category === 'official_consensus' ||
          item.category === 'rgb_only_high' ||
          item.category === 'grid_only_high'
        ) {
          letters = item.recommendedLetters;
        } else if (item.category === 'key_conflict') {
          const choice = conflictChoices[item.questionId] ?? 'ignore';
          if (choice === 'grid' && item.gridLetters && item.gridLetters.length > 0) {
            letters = item.gridLetters;
          } else if (choice === 'rgb' && item.rgbLetters && item.rgbLetters.length > 0) {
            letters = item.rgbLetters;
          }
        }
        if (letters.length === 0) continue;

        const isQcsMulti = item.questionType === 'QCS' && letters.length >= 2;
        const retypeToQcm = isQcsMulti && retypeQcmIds.has(item.questionId);
        // Extra safety check: omit QCS multi-key items until admin toggles retype
        if (isQcsMulti && !retypeToQcm) continue;

        out.push({
          questionId: item.questionId,
          letters,
          category: item.category,
          gridPageNumber: item.gridPageNumber,
          rgbHex: item.rgbHex,
          rgbPageNumber: item.rgbPageNumber,
          retypeToQcm,
        });
      }
    }
    return out;
  }

  async function handleConfirmApplyRecovery() {
    const items = buildApplicablePayloads();
    if (items.length === 0) return;
    setBusyAction('recovery_apply');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await applyOfficialKeyRecovery({
        allowOverwritePublished,
        items,
      });
      setApplyModalOpen(false);
      setNoticeMsg(
        t('admin.forensicsRecoverApplyDone', {
          applied: res.appliedCount,
          retyped: res.retypedToQcmCount,
          blocked: res.blockedQcsMultiKeyCount,
          skipped: res.skippedPublishedCount,
        })
      );
      await handlePreviewRecovery();
      await onChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleOpenPdfPageCheck(
    driveFileId: string | null,
    pageNumber: number,
    label: string
  ) {
    if (!driveFileId) return;
    setPdfModal({
      open: true,
      driveFileId,
      pageNumber,
      label,
      dataUrl: null,
      loading: true,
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

  async function handlePreviewRemap() {
    setBusyAction('remap_preview');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const token = getAdminDriveToken();
      const report = await previewSafePageRemap({
        scope,
        status: 'all',
        minOverlapRatio: 0.45,
        googleAccessToken: token,
      });
      setRemapReport(report);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyRemap() {
    if (!remapReport || remapReport.candidateMoves.length === 0) return;
    setBusyAction('remap_apply');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await applySafePageRemap({
        moves: remapReport.candidateMoves.map((m) => ({
          questionId: m.questionId,
          driveFileId: m.driveFileId,
          targetPageNumber: m.suggestedPageNumber,
        })),
      });

      // Best-effort client WebP render & upload for any uncached target PDF pages
      let uploaded = 0;
      const token = getAdminDriveToken();
      if (token && res.needsClientRenderTargets.length > 0) {
        const cache = getPdfCache();
        for (const target of res.needsClientRenderTargets) {
          try {
            const rendered = await cache.renderPdfPage(
              target.driveFileId,
              target.pageNumber,
              token
            );
            await apiFetch('/api/admin/questions/attach-source-page', {
              method: 'POST',
              body: JSON.stringify({
                questionIds: [target.questionId],
                driveFileId: target.driveFileId,
                pageNumber: rendered.pageNumber,
                imageDataUrl: rendered.imageDataUrl,
                mimeType: rendered.mimeType,
                width: rendered.width,
                height: rendered.height,
                slot: 'primary',
              }),
            });
            uploaded += 1;
          } catch {
            // Keep sourcePageNumber updated even if thumbnail render fails
          }
        }
      }

      setNoticeMsg(
        t('admin.forensicsRemapDone', {
          remapped: res.remappedCount,
          cached: res.updatedWithCachedImageCount,
          uploaded,
        })
      );
      await handlePreviewRemap();
      await onChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  function renderCategoryBadge(item: KeyRecoveryMatchItemDto) {
    switch (item.category) {
      case 'official_consensus':
        return (
          <span className="rounded-md bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 px-2 py-0.5 text-[11px] font-semibold">
            {t('admin.forensicsRecoverConsensus')}
          </span>
        );
      case 'rgb_only_high':
        return (
          <span className="rounded-md bg-sky-500/15 text-sky-800 dark:text-sky-200 px-2 py-0.5 text-[11px] font-semibold">
            {t('admin.forensicsRecoverRgbOnly')}
          </span>
        );
      case 'grid_only_high':
        return (
          <span className="rounded-md bg-teal-500/15 text-teal-800 dark:text-teal-200 px-2 py-0.5 text-[11px] font-semibold">
            {t('admin.forensicsRecoverGridOnly')}
          </span>
        );
      case 'key_conflict':
      case 'ambiguous_blocked':
        return (
          <span className="rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-200 px-2 py-0.5 text-[11px] font-semibold">
            {t('admin.forensicsRecoverConflict')}
          </span>
        );
      default:
        return (
          <span className="rounded-md bg-slate-500/10 text-[var(--ph-text-muted)] px-2 py-0.5 text-[11px]">
            {t('admin.forensicsRecoverNoKey')}
          </span>
        );
    }
  }

  const applicableCount = buildApplicablePayloads().length;

  return (
    <div className="space-y-3 pt-1">
      <div className="flex flex-wrap items-center gap-2">
        {scope !== 'QROC' ? (
          <Button
            type="button"
            size="sm"
            variant="primary"
            data-testid="forensics-recover-keys-btn"
            disabled={busyAction !== null}
            onClick={() => void handlePreviewRecovery()}
          >
            {busyAction === 'recovery_preview' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <KeyRound className="w-3.5 h-3.5" />
            )}
            <span>{t('admin.forensicsRecoverKeysBtn')}</span>
          </Button>
        ) : null}

        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="forensics-remap-preview-btn"
          disabled={busyAction !== null}
          onClick={() => void handlePreviewRemap()}
        >
          {busyAction === 'remap_preview' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <ArrowRightLeft className="w-3.5 h-3.5" />
          )}
          <span>{t('admin.forensicsRemapPreviewBtn')}</span>
        </Button>
      </div>

      {errorMsg ? (
        <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      ) : null}

      {noticeMsg ? (
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-200">
          {noticeMsg}
        </div>
      ) : null}

      {/* Official Key Recovery Preview Report */}
      {recoveryReport ? (
        <div
          data-testid="forensics-key-recovery-report"
          className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-1">
              <p className="text-xs font-semibold text-[var(--ph-text)]">
                {t('admin.forensicsRecoverKeysSummary', {
                  files: recoveryReport.totalFilesScanned,
                  questions: recoveryReport.totalQuestionsEvaluated,
                })}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
                <span className="rounded-md bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 px-2 py-0.5">
                  {t('admin.forensicsRecoverConsensus')}: {recoveryReport.totals.officialConsensus}
                </span>
                <span className="rounded-md bg-sky-500/15 text-sky-800 dark:text-sky-200 px-2 py-0.5">
                  {t('admin.forensicsRecoverRgbOnly')}: {recoveryReport.totals.rgbOnlyHigh}
                </span>
                <span className="rounded-md bg-teal-500/15 text-teal-800 dark:text-teal-200 px-2 py-0.5">
                  {t('admin.forensicsRecoverGridOnly')}: {recoveryReport.totals.gridOnlyHigh}
                </span>
                <span className="rounded-md bg-amber-500/15 text-amber-800 dark:text-amber-200 px-2 py-0.5">
                  {t('admin.forensicsRecoverConflict')}:{' '}
                  {recoveryReport.totals.keyConflict + recoveryReport.totals.ambiguousBlocked}
                </span>
                <span className="rounded-md bg-red-500/15 text-red-700 dark:text-red-300 px-2 py-0.5">
                  {t('admin.forensicsRecoverRejected')}:{' '}
                  {recoveryReport.totals.rejectedFalsePositives}
                </span>
                {recoveryReport.totals.typeMismatchMultiKey > 0 ? (
                  <span className="rounded-md bg-purple-500/15 text-purple-800 dark:text-purple-200 px-2 py-0.5">
                    {t('admin.forensicsRecoverTypeMismatch')}:{' '}
                    {recoveryReport.totals.typeMismatchMultiKey}
                  </span>
                ) : null}
                <span className="rounded-md bg-slate-500/10 text-[var(--ph-text-muted)] px-2 py-0.5">
                  {t('admin.forensicsRecoverNoKey')}: {recoveryReport.totals.noKeyFound}
                </span>
              </div>
            </div>

            <Button
              type="button"
              size="sm"
              variant="primary"
              data-testid="forensics-recover-apply-btn"
              disabled={applicableCount === 0 || busyAction !== null}
              onClick={() => setApplyModalOpen(true)}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{t('admin.forensicsRecoverApplyBtn', { count: applicableCount })}</span>
            </Button>
          </div>

          <div className="space-y-2.5">
            {recoveryReport.files.map((file) => {
              const fileKey = `${file.sourceLabel}:${file.driveFileId ?? ''}`;
              const isExpanded = expandedFileKeys.has(fileKey);
              const actionableItems = file.items.filter((i) => i.category !== 'no_key_found');

              return (
                <div
                  key={fileKey}
                  className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-3 space-y-2"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-[var(--ph-text)]">
                          {file.sourceLabel}
                        </span>
                        <span className="text-[11px] text-[var(--ph-text-muted)]">
                          ({file.questionCount} Q · {file.numPages} p.)
                        </span>
                        {file.validGridPages.map((gp) => (
                          <button
                            key={gp}
                            type="button"
                            onClick={() =>
                              void handleOpenPdfPageCheck(
                                file.driveFileId,
                                gp,
                                `${file.sourceLabel} — Grille p.${gp}`
                              )
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-teal-500/30 bg-teal-500/10 px-1.5 py-0.5 text-[11px] text-teal-800 dark:text-teal-200 hover:bg-teal-500/20"
                          >
                            <Eye className="w-3 h-3" />
                            <span>{t('admin.forensicsRecoverViewPdfPage', { page: gp })}</span>
                          </button>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                          {t('admin.forensicsRecoverConsensus')}: {file.counts.officialConsensus}
                        </span>
                        <span>·</span>
                        <span className="text-sky-700 dark:text-sky-300 font-medium">
                          {t('admin.forensicsRecoverRgbOnly')}: {file.counts.rgbOnlyHigh}
                        </span>
                        <span>·</span>
                        <span className="text-teal-700 dark:text-teal-300 font-medium">
                          {t('admin.forensicsRecoverGridOnly')}: {file.counts.gridOnlyHigh}
                        </span>
                        <span>·</span>
                        <span className="text-amber-700 dark:text-amber-300 font-medium">
                          {t('admin.forensicsRecoverConflict')}: {file.counts.keyConflict + file.counts.ambiguousBlocked}
                        </span>
                        <span>·</span>
                        <span className="text-[var(--ph-text-muted)]">
                          {t('admin.forensicsRecoverNoKey')}: {file.counts.noKeyFound}
                        </span>
                      </div>
                    </div>

                    {actionableItems.length > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setExpandedFileKeys((prev) => {
                            const next = new Set(prev);
                            if (next.has(fileKey)) next.delete(fileKey);
                            else next.add(fileKey);
                            return next;
                          });
                        }}
                      >
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {isExpanded
                            ? t('admin.forensicsRecoverHideSamples')
                            : t('admin.forensicsRecoverShowSamples', {
                                count: actionableItems.length,
                              })}
                        </span>
                      </Button>
                    ) : null}
                  </div>

                  {file.error ? (
                    <p className="text-xs text-red-700 dark:text-red-300">{file.error}</p>
                  ) : null}

                  {/* Anti-all-A rejected false positives */}
                  {file.rejectedFalsePositives.length > 0 ? (
                    <div className="rounded-md border border-red-500/25 bg-red-500/5 p-2 space-y-1">
                      <p className="text-[11px] font-semibold text-red-700 dark:text-red-300 flex items-center gap-1">
                        <AlertTriangle className="w-3 h-3" />
                        {t('admin.forensicsRecoverRejectedTitle')}
                      </p>
                      {file.rejectedFalsePositives.map((fp, idx) => (
                        <div key={`${fp.pageNumber}-${idx}`} className="text-[11px] space-y-0.5">
                          <p className="text-[var(--ph-text)]">{fp.detail}</p>
                          <p className="text-[var(--ph-text-muted)] font-mono">
                            {fp.samplePairs.join(' · ')}
                          </p>
                        </div>
                      ))}
                    </div>
                  ) : null}

                  {/* Expandable sample evidence cards */}
                  {isExpanded && actionableItems.length > 0 ? (
                    <div className="space-y-2 max-h-[38rem] overflow-y-auto pt-1">
                      {actionableItems.slice(0, 60).map((it) => {
                        const effectiveLetters =
                          it.category === 'key_conflict'
                            ? conflictChoices[it.questionId] === 'grid'
                              ? (it.gridLetters ?? [])
                              : conflictChoices[it.questionId] === 'rgb'
                                ? (it.rgbLetters ?? [])
                                : []
                            : it.recommendedLetters;
                        const needsRetype =
                          it.questionType === 'QCS' && effectiveLetters.length >= 2;
                        const isRetyped = retypeQcmIds.has(it.questionId);

                        return (
                          <div
                            key={it.questionId}
                            className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 text-xs space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-semibold text-[var(--ph-text)]">
                                  {it.questionType} · {it.sourceQuestionRef ?? it.questionId}
                                </span>
                                {renderCategoryBadge(it)}
                                {needsRetype ? (
                                  <span className="rounded-md bg-purple-500/15 text-purple-800 dark:text-purple-200 px-2 py-0.5 text-[11px] font-semibold">
                                    {t('admin.forensicsRecoverTypeMismatch')}
                                  </span>
                                ) : null}
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                {effectiveLetters.length > 0 ? (
                                  <span className="rounded-md bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 px-2 py-0.5 font-mono font-semibold">
                                    {effectiveLetters.join(', ')}
                                  </span>
                                ) : null}
                                {it.rgbPageNumber ? (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      void handleOpenPdfPageCheck(
                                        file.driveFileId,
                                        it.rgbPageNumber!,
                                        `${file.sourceLabel} — RGB p.${it.rgbPageNumber}`
                                      )
                                    }
                                    className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-1.5 py-0.5 text-[11px] hover:bg-[var(--ph-surface-subtle)]"
                                  >
                                    <Eye className="w-3 h-3" />
                                    <span>
                                      {t('admin.forensicsRecoverViewPdfPage', {
                                        page: it.rgbPageNumber,
                                      })}
                                    </span>
                                  </button>
                                ) : null}
                              </div>
                            </div>

                            <p className="text-[var(--ph-text)] line-clamp-2">{it.stem}</p>

                            {/* Grid snippet evidence */}
                            {it.gridSnippet ? (
                              <p className="text-[11px] font-mono text-teal-800 dark:text-teal-200">
                                Grille p.{it.gridPageNumber}
                                {it.gridSectionTitle ? ` (${it.gridSectionTitle})` : ''} :{' '}
                                {it.gridSnippet}
                              </p>
                            ) : null}

                            {/* RGB color swatch evidence */}
                            {it.rgbOptionSamples.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {it.rgbOptionSamples.map((sample) => (
                                  <span
                                    key={`${it.questionId}-${sample.label}`}
                                    className="inline-flex items-center gap-1.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2 py-0.5 text-[11px]"
                                  >
                                    <span
                                      className="inline-block w-2.5 h-2.5 rounded-sm border border-black/20 shrink-0"
                                      style={{ backgroundColor: sample.colorHex }}
                                    />
                                    <span className="font-mono">{sample.colorHex}</span>
                                    <span className="font-semibold">{sample.label}.</span>
                                    <span className="truncate max-w-[200px]">
                                      {sample.optionText}
                                    </span>
                                  </span>
                                ))}
                              </div>
                            ) : null}

                            {/* Conflict side-by-side picker */}
                            {it.category === 'key_conflict' ? (
                              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={
                                    conflictChoices[it.questionId] === 'grid'
                                      ? 'primary'
                                      : 'outline'
                                  }
                                  onClick={() =>
                                    setConflictChoices((prev) => ({
                                      ...prev,
                                      [it.questionId]: 'grid',
                                    }))
                                  }
                                >
                                  {t('admin.forensicsRecoverUseGrid')} (
                                  {it.gridLetters?.join(',') ?? '—'})
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={
                                    conflictChoices[it.questionId] === 'rgb'
                                      ? 'primary'
                                      : 'outline'
                                  }
                                  onClick={() =>
                                    setConflictChoices((prev) => ({
                                      ...prev,
                                      [it.questionId]: 'rgb',
                                    }))
                                  }
                                >
                                  {t('admin.forensicsRecoverUseRgb')} (
                                  {it.rgbLetters?.join(',') ?? '—'})
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={
                                    !conflictChoices[it.questionId] ||
                                    conflictChoices[it.questionId] === 'ignore'
                                      ? 'secondary'
                                      : 'outline'
                                  }
                                  onClick={() =>
                                    setConflictChoices((prev) => ({
                                      ...prev,
                                      [it.questionId]: 'ignore',
                                    }))
                                  }
                                >
                                  {t('admin.forensicsRecoverIgnore')}
                                </Button>
                              </div>
                            ) : null}

                            {/* Extra Safety Check: QCS multi-key toggle */}
                            {needsRetype ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-purple-500/30 bg-purple-500/10 px-2.5 py-1.5">
                                <span className="text-[11px] text-purple-900 dark:text-purple-100">
                                  {t('admin.forensicsRecoverRetypeRequired', {
                                    count: effectiveLetters.length,
                                  })}
                                </span>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isRetyped ? 'primary' : 'outline'}
                                  data-testid={`retype-qcm-toggle-${it.questionId}`}
                                  onClick={() => {
                                    setRetypeQcmIds((prev) => {
                                      const next = new Set(prev);
                                      if (next.has(it.questionId)) next.delete(it.questionId);
                                      else next.add(it.questionId);
                                      return next;
                                    });
                                  }}
                                >
                                  <Sparkles className="w-3 h-3" />
                                  <span>{t('admin.forensicsRecoverRetypeToggle')}</span>
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {/* Safe Page Remap Preview Report */}
      {remapReport ? (
        <div
          data-testid="forensics-remap-report"
          className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-[var(--ph-text)]">
              {t('admin.forensicsRemapTitle')} ({remapReport.candidateMoves.length} /{' '}
              {remapReport.scannedCount})
            </p>
            {remapReport.candidateMoves.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="primary"
                data-testid="forensics-remap-apply-btn"
                disabled={busyAction !== null}
                onClick={() => void handleApplyRemap()}
              >
                {busyAction === 'remap_apply' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5" />
                )}
                <span>
                  {t('admin.forensicsRemapApplyBtn', {
                    count: remapReport.candidateMoves.length,
                  })}
                </span>
              </Button>
            ) : (
              <span className="text-xs text-[var(--ph-text-muted)]">
                {t('admin.forensicsRemapNone')}
              </span>
            )}
          </div>

          {remapReport.candidateMoves.length > 0 ? (
            <div className="space-y-1.5 max-h-64 overflow-y-auto">
              {remapReport.candidateMoves.map((m) => (
                <div
                  key={m.questionId}
                  className="rounded-md border border-[var(--ph-border)] bg-[var(--ph-surface)] p-2 text-xs flex flex-wrap items-center justify-between gap-2"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold">
                        {m.moduleCode} · {m.sourceQuestionRef ?? m.questionId}
                      </span>
                      <span className="rounded bg-sky-500/15 text-sky-800 dark:text-sky-200 px-1.5 py-0.5 font-mono text-[11px]">
                        {t('admin.forensicsRemapMoveBadge', {
                          from: m.currentPageNumber ?? t('admin.forensicsRemapUnattached'),
                          to: m.suggestedPageNumber,
                        })}
                      </span>
                      <span className="rounded bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 px-1.5 py-0.5 text-[11px]">
                        {t('admin.forensicsRemapOverlapBadge', {
                          pct: Math.round(m.overlapRatio * 100),
                        })}
                      </span>
                      <span className="text-[11px] text-[var(--ph-text-muted)]">
                        {m.hasCachedImage
                          ? t('admin.forensicsRemapCached')
                          : t('admin.forensicsRemapNeedsRender')}
                      </span>
                    </div>
                    <p className="truncate text-[var(--ph-text-muted)]">{m.stem}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleOpenPdfPageCheck(
                        m.driveFileId,
                        m.suggestedPageNumber,
                        `${m.driveFileName ?? m.driveFileId} — p.${m.suggestedPageNumber}`
                      )
                    }
                    className="inline-flex items-center gap-1 rounded border border-[var(--ph-border)] px-2 py-1 text-[11px] hover:bg-[var(--ph-surface-subtle)]"
                  >
                    <Eye className="w-3 h-3" />
                    <span>
                      {t('admin.forensicsRecoverViewPdfPage', { page: m.suggestedPageNumber })}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          ) : null}

          {/* Explicit surfacing of Scan sans texte items */}
          {remapReport.noTextLayerItems.length > 0 ? (
            <div className="rounded-md border border-amber-500/30 bg-amber-500/10 p-2.5 space-y-1">
              <p className="text-[11px] font-semibold text-amber-900 dark:text-amber-100">
                {t('admin.forensicsRemapNoTextTitle')} ({remapReport.noTextLayerItems.length})
              </p>
              {remapReport.noTextLayerItems.map((it) => (
                <div
                  key={it.questionId}
                  className="text-[11px] flex flex-wrap items-center justify-between gap-2 text-[var(--ph-text)]"
                >
                  <span>
                    <strong>{it.questionId}</strong> · {it.driveFileName ?? it.driveFileId ?? '—'}{' '}
                    {it.sourcePageNumber ? `p.${it.sourcePageNumber}` : ''} —{' '}
                    {it.sourceQuestionRef ?? it.stem}
                  </span>
                  {it.driveFileId && it.sourcePageNumber ? (
                    <button
                      type="button"
                      onClick={() =>
                        void handleOpenPdfPageCheck(
                          it.driveFileId,
                          it.sourcePageNumber!,
                          `${it.driveFileName ?? it.driveFileId} — p.${it.sourcePageNumber}`
                        )
                      }
                      className="inline-flex items-center gap-1 rounded border border-amber-600/30 bg-[var(--ph-surface)] px-1.5 py-0.5 text-[11px]"
                    >
                      <Eye className="w-3 h-3" />
                      <span>
                        {t('admin.forensicsRecoverViewPdfPage', { page: it.sourcePageNumber })}
                      </span>
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* Apply Official Keys Confirmation Modal */}
      <Dialog open={applyModalOpen} onOpenChange={setApplyModalOpen}>
        <DialogContent title={t('admin.forensicsRecoverApplyConfirmTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text-muted)]">
              {t('admin.forensicsRecoverApplyConfirmBody', { count: applicableCount })}
            </p>
            <label className="flex items-start gap-2 text-xs text-[var(--ph-text)] cursor-pointer">
              <input
                type="checkbox"
                checked={allowOverwritePublished}
                onChange={(e) => setAllowOverwritePublished(e.target.checked)}
                className="mt-0.5"
              />
              <span>{t('admin.forensicsRecoverOverwritePublished')}</span>
            </label>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setApplyModalOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="primary"
                disabled={busyAction === 'recovery_apply'}
                onClick={() => void handleConfirmApplyRecovery()}
              >
                {busyAction === 'recovery_apply' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <ShieldCheck className="w-4 h-4" />
                )}
                <span>{t('admin.forensicsRecoverApplyBtn', { count: applicableCount })}</span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* 1-Click PDF Page Thumbnail Visual Check Modal */}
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
    </div>
  );
}
