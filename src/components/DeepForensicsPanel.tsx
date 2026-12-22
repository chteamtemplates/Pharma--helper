import React, { useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CopyCheck,
  FileSearch,
  KeyRound,
  Loader2,
  ShieldAlert,
  Sparkles,
  Unlink,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { useI18n } from '../i18n/I18nContext';
import {
  ApiClientError,
  applyQcmHygieneFixes,
  auditAttachedSourcePages,
  fetchQcmHygieneReport,
  remediateSourcePages,
  scanPdfAnswerKeys,
  type AnswerKeyArchaeologyReportDto,
  type QcmHygieneReportDto,
  type SourcePageAuditReportDto,
} from '../lib/api';
import {
  getAdminDriveToken,
  getAdminDriveTokenSnapshot,
  subscribeAdminDriveAuth,
} from '../lib/adminDriveDiscoveryAuth';
import { OfficialKeyRecoverySection } from './OfficialKeyRecoverySection';

interface DeepForensicsPanelProps {
  scope?: 'all' | 'QCM_QCS' | 'QROC';
  onChanged?: () => void | Promise<void>;
}

export function DeepForensicsPanel({
  scope = 'QCM_QCS',
  onChanged,
}: DeepForensicsPanelProps) {
  const { t } = useI18n();
  const driveSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );

  const [expanded, setExpanded] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [sourceAudit, setSourceAudit] = useState<SourcePageAuditReportDto | null>(null);
  const [answerKeyReport, setAnswerKeyReport] = useState<AnswerKeyArchaeologyReportDto | null>(null);
  const [hygieneReport, setHygieneReport] = useState<QcmHygieneReportDto | null>(null);
  const [detachModalOpen, setDetachModalOpen] = useState(false);

  async function handleScanSourcePages() {
    setBusyAction('source_pages');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const token = getAdminDriveToken();
      const report = await auditAttachedSourcePages({
        scope,
        status: 'all',
        googleAccessToken: token,
      });
      setSourceAudit(report);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleConfirmDetachMismatches() {
    if (!sourceAudit || sourceAudit.mismatches.length === 0) return;
    setBusyAction('detach');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const ids = sourceAudit.mismatches.map((m) => m.questionId);
      const res = await remediateSourcePages({
        mode: 'detach_mismatches',
        confirmedMismatchIds: ids,
      });
      setDetachModalOpen(false);
      setNoticeMsg(
        t('admin.forensicsDetachDone', {
          detached: res.detachedCount,
          quarantined: res.reQuarantinedCount,
          clean: res.keptCleanSelfContainedCount,
        })
      );
      await handleScanSourcePages();
      await onChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleScanAnswerKeys() {
    setBusyAction('answer_keys');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const token = getAdminDriveToken();
      const report = await scanPdfAnswerKeys({
        googleAccessToken: token,
        maxFiles: 12,
      });
      setAnswerKeyReport(report);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleScanHygiene() {
    setBusyAction('hygiene');
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const report = await fetchQcmHygieneReport();
      setHygieneReport(report);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyQcs(questionId: string) {
    setBusyAction(`qcs-${questionId}`);
    setErrorMsg(null);
    try {
      await applyQcmHygieneFixes({ retypeToQcsIds: [questionId] });
      setNoticeMsg(t('admin.forensicsHygieneApplied'));
      const report = await fetchQcmHygieneReport();
      setHygieneReport(report);
      await onChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  async function handleApplyTypo(questionId: string) {
    setBusyAction(`typo-${questionId}`);
    setErrorMsg(null);
    try {
      await applyQcmHygieneFixes({ applyTypoFixIds: [questionId] });
      setNoticeMsg(t('admin.forensicsHygieneApplied'));
      const report = await fetchQcmHygieneReport();
      setHygieneReport(report);
      await onChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyAction(null);
    }
  }

  function renderKeyClassLabel(cls: string): string {
    switch (cls) {
      case 'has_trailing_key_table':
        return t('admin.forensicsKeyClassTable');
      case 'has_styled_in_text_keys':
        return t('admin.forensicsKeyClassStyled');
      case 'wrong_file_mapping':
        return t('admin.forensicsKeyClassWrongFile');
      case 'questions_only_no_key':
        return t('admin.forensicsKeyClassNoKey');
      case 'unresolved_drive_file':
        return t('admin.forensicsKeyClassUnresolved');
      case 'download_error':
        return t('admin.forensicsKeyClassError');
      default:
        return t('admin.forensicsKeyClassScanned');
    }
  }

  return (
    <div
      data-testid={`deep-forensics-panel-${scope.toLowerCase()}`}
      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden"
    >
      <div className="p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ph-text)]">
            <ShieldAlert className="w-4 h-4 text-[var(--ph-primary)] shrink-0" />
            <span>{t('admin.forensicsTitle')}</span>
          </div>
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.forensicsHint')}</p>
        </div>

        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid={`deep-forensics-toggle-${scope.toLowerCase()}`}
          onClick={() => setExpanded((prev) => !prev)}
        >
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          <span>{expanded ? t('admin.forensicsToggleClose') : t('admin.forensicsToggleOpen')}</span>
        </Button>
      </div>

      {expanded ? (
        <div className="border-t border-[var(--ph-border)] p-4 space-y-4">
          {!driveSnapshot.hasToken ? (
            <p className="text-xs rounded-lg border border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200 px-3 py-2">
              {t('admin.forensicsDriveHint')}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="forensics-scan-source-pages-btn"
              disabled={busyAction !== null}
              onClick={() => void handleScanSourcePages()}
            >
              {busyAction === 'source_pages' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileSearch className="w-3.5 h-3.5" />
              )}
              <span>{t('admin.forensicsScanSourcePagesBtn')}</span>
            </Button>

            {scope !== 'QROC' ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="forensics-scan-answer-keys-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleScanAnswerKeys()}
                >
                  {busyAction === 'answer_keys' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="w-3.5 h-3.5" />
                  )}
                  <span>{t('admin.forensicsScanAnswerKeysBtn')}</span>
                </Button>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="forensics-scan-hygiene-btn"
                  disabled={busyAction !== null}
                  onClick={() => void handleScanHygiene()}
                >
                  {busyAction === 'hygiene' ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <CopyCheck className="w-3.5 h-3.5" />
                  )}
                  <span>{t('admin.forensicsScanHygieneBtn')}</span>
                </Button>
              </>
            ) : null}
          </div>

          <OfficialKeyRecoverySection scope={scope} onChanged={onChanged} />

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

          {/* Source-page integrity report */}
          {sourceAudit ? (
            <div
              data-testid="forensics-source-audit-report"
              className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-xs font-medium">
                  <span className="rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 px-2 py-0.5">
                    {t('admin.forensicsVerdictVerified')}: {sourceAudit.countsByVerdict.verified_match}
                  </span>
                  <span className="rounded-md bg-amber-500/10 text-amber-800 dark:text-amber-300 px-2 py-0.5">
                    {t('admin.forensicsVerdictSuspicious')}: {sourceAudit.countsByVerdict.suspicious_low_overlap}
                  </span>
                  <span className="rounded-md bg-red-500/10 text-red-700 dark:text-red-300 px-2 py-0.5">
                    {t('admin.forensicsVerdictMismatch')}: {sourceAudit.countsByVerdict.confirmed_mismatch}
                  </span>
                  <span className="rounded-md bg-slate-500/10 text-[var(--ph-text-muted)] px-2 py-0.5">
                    {t('admin.forensicsVerdictNoText')}: {sourceAudit.countsByVerdict.no_text_layer_unverified}
                  </span>
                </div>

                {sourceAudit.mismatches.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="danger"
                    data-testid="forensics-detach-mismatches-btn"
                    onClick={() => setDetachModalOpen(true)}
                  >
                    <Unlink className="w-3.5 h-3.5" />
                    <span>
                      {t('admin.forensicsDetachMismatchesBtn', {
                        count: sourceAudit.mismatches.length,
                      })}
                    </span>
                  </Button>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {t('admin.forensicsNoMismatches')}
                  </span>
                )}
              </div>

              {sourceAudit.mismatches.length > 0 ? (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {sourceAudit.mismatches.slice(0, 40).map((m) => (
                    <div
                      key={m.questionId}
                      className="rounded-lg border border-red-500/25 bg-[var(--ph-surface)] p-2.5 text-xs space-y-1"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--ph-text)]">
                          {m.moduleCode} · {m.questionType} · {m.sourceQuestionRef ?? m.questionId}
                        </span>
                        <span className="text-[11px] text-[var(--ph-text-muted)]">
                          {m.driveFileName ?? m.sourceDriveFileId ?? '—'} · p.{m.sourcePageNumber ?? '?'}
                        </span>
                      </div>
                      <p className="text-[var(--ph-text)] line-clamp-2">{m.stem}</p>
                      <p className="text-red-700 dark:text-red-300">{m.reason}</p>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ph-text-muted)]">
                        <span>
                          {m.wouldRequireDiagramIfDetached
                            ? t('admin.forensicsWouldQuarantine')
                            : t('admin.forensicsWouldKeepClean')}
                        </span>
                        {m.suggestedPageNumber ? (
                          <span>
                            {t('admin.forensicsSuggestedPage', { page: m.suggestedPageNumber })}
                          </span>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Answer-key archaeology report */}
          {answerKeyReport ? (
            <div
              data-testid="forensics-answer-key-report"
              className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2"
            >
              <p className="text-xs font-semibold text-[var(--ph-text)]">
                {t('admin.forensicsAnswerKeyTitle', {
                  count: answerKeyReport.totalSourcesScanned,
                })}
              </p>
              <div className="space-y-1.5 max-h-64 overflow-y-auto">
                {answerKeyReport.files.map((f) => (
                  <div
                    key={`${f.sourceLabel}-${f.driveFileId ?? 'none'}`}
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-2.5 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--ph-text)]">
                        {f.sourceLabel} ({f.inReviewQuestionCount})
                      </span>
                      <span className="rounded-md bg-[var(--ph-surface-subtle)] px-2 py-0.5 font-medium">
                        {renderKeyClassLabel(f.classification)}
                      </span>
                    </div>
                    {f.sampleKeyPairs.length > 0 ? (
                      <p className="text-emerald-700 dark:text-emerald-300">
                        {f.sampleKeyPairs.slice(0, 6).join(' · ')}
                      </p>
                    ) : null}
                    {f.styledSignals.length > 0 ? (
                      <p className="text-amber-700 dark:text-amber-300">
                        {f.styledSignals.join(', ')}
                      </p>
                    ) : null}
                    {f.wrongFileReason ? (
                      <p className="text-red-700 dark:text-red-300">{f.wrongFileReason}</p>
                    ) : null}
                    {f.error ? (
                      <p className="text-[var(--ph-text-muted)]">{f.error}</p>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {/* QCM Hygiene & verified in_review inspector */}
          {hygieneReport ? (
            <div
              data-testid="forensics-hygiene-report"
              className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-3"
            >
              {/* Verified in_review QCM/QCS exact details */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('admin.forensicsVerifiedInReviewTitle', {
                    count: hygieneReport.verifiedInReviewCount,
                  })}
                </p>
                {hygieneReport.verifiedInReviewDetails.map((v) => (
                  <div
                    key={v.id}
                    className="rounded-lg border border-emerald-500/25 bg-[var(--ph-surface)] p-2.5 text-xs space-y-1"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold">
                        {v.moduleCode} · {v.questionType} · {v.sourceQuestionRef ?? v.id}
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-300 font-medium">
                        {v.correctLabels.join(', ') || '—'}
                      </span>
                    </div>
                    <p>{v.stem}</p>
                  </div>
                ))}
              </div>

              {/* Fuzzy duplicates */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('admin.forensicsDuplicatesTitle', {
                    count: hygieneReport.duplicateGroups.length,
                  })}
                </p>
                {hygieneReport.duplicateGroups.slice(0, 12).map((g) => (
                  <div
                    key={g.key}
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-2.5 text-xs space-y-1"
                  >
                    {g.items.map((it) => (
                      <div key={it.id} className="flex flex-wrap items-center justify-between gap-2">
                        <span className="truncate max-w-xl">
                          [{it.provenanceTag}] {it.sourceQuestionRef ?? it.id} — {it.stem}
                        </span>
                        <span className="text-[11px] text-[var(--ph-text-muted)]">
                          {it.status} · {Math.round(g.similarity * 100)}%
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>

              {/* External faculty provenance */}
              <div className="space-y-1">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('admin.forensicsExternalTitle', {
                    count: hygieneReport.externalFacultyItems.length,
                  })}
                </p>
                {hygieneReport.externalFacultyItems.slice(0, 12).map((ex) => (
                  <p key={ex.id} className="text-xs text-[var(--ph-text-muted)]">
                    <AlertTriangle className="inline w-3 h-3 me-1 text-amber-600" />
                    {ex.provenanceTag} ({ex.matchedCue}) · {ex.sourceQuestionRef ?? ex.id}
                  </p>
                ))}
              </div>

              {/* Singular QCM -> QCS candidates */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('admin.forensicsQcmToQcsTitle', {
                    count: hygieneReport.qcmToQcsCandidates.length,
                  })}
                </p>
                {hygieneReport.qcmToQcsCandidates.slice(0, 12).map((c) => (
                  <div
                    key={c.id}
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-2 text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="min-w-0 flex-1">
                      <strong>{c.moduleCode}</strong> · {c.stem}
                    </span>
                    {c.status === 'in_review' ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busyAction !== null}
                        onClick={() => void handleApplyQcs(c.id)}
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>{t('admin.forensicsApplyQcsBtn')}</span>
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>

              {/* Safe OCR typo fixes */}
              <div className="space-y-1.5">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('admin.forensicsTyposTitle', {
                    count: hygieneReport.ocrTypoSuggestions.length,
                  })}
                </p>
                {hygieneReport.ocrTypoSuggestions.slice(0, 12).map((ty) => (
                  <div
                    key={ty.id}
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-2 text-xs flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <p className="text-[var(--ph-text-muted)] line-through">{ty.originalStem}</p>
                      <p className="text-emerald-700 dark:text-emerald-300">{ty.suggestedStem}</p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={busyAction !== null}
                      onClick={() => void handleApplyTypo(ty.id)}
                    >
                      <span>{t('admin.forensicsApplyTypoBtn')}</span>
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <Dialog open={detachModalOpen} onOpenChange={setDetachModalOpen}>
        <DialogContent title={t('admin.forensicsDetachConfirmTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text-muted)]">
              {t('admin.forensicsDetachConfirmBody', {
                count: sourceAudit?.mismatches.length ?? 0,
              })}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDetachModalOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                variant="danger"
                disabled={busyAction === 'detach'}
                onClick={() => void handleConfirmDetachMismatches()}
              >
                {busyAction === 'detach' ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Unlink className="w-4 h-4" />
                )}
                <span>{t('admin.forensicsDetachConfirmBtn')}</span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
