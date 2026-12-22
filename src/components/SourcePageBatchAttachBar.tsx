import React, { useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Crop,
  FilePlus2,
  ImagePlus,
  Loader2,
  Play,
  ShieldAlert,
  Sparkles,
  Square,
  Unlink,
} from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  attachQuestionSourcePage,
  auditNakedQuestions,
  detectQuestionCropBox,
  fetchUnattachedQuestionSources,
  updateQuestionSourcePageCrop,
  updateQuestionSourcePageLink,
  type SourcePageCropRect,
  type StaffQuestionItem,
  type UnattachedQuestionSourceItem,
} from '../lib/api';
import {
  areCropRectsEqual,
  CROP_PRESET_BOTTOM_HALF,
  CROP_PRESET_FULL,
  CROP_PRESET_TOP_HALF,
  isFullPageCrop,
} from '../lib/questionCropAndAuditHelpers';
import {
  AdminDriveAuthError,
  connectAdminGoogleDrive,
  getAdminDriveToken,
  getAdminDriveTokenSnapshot,
  subscribeAdminDriveAuth,
} from '../lib/adminDriveDiscoveryAuth';
import {
  compressImageBlobToWebp,
  DrivePdfPageRenderCache,
  pickVerifiedMatchingPageNumber,
} from '../lib/drivePdfPageRenderer';
import { QuestionDiagramViewer } from './QuestionDiagramViewer';
import { SourcePageCropModal } from './SourcePageCropModal';

interface SourcePageBatchAttachBarProps {
  questionType: 'QROC' | 'QCM_QCS';
  moduleId?: string;
  statusFilter?: string;
  onComplete: () => void | Promise<void>;
}

interface AttachProgressState {
  processed: number;
  total: number;
  attached: number;
  unresolved: number;
  statusText: string;
}

export function SourcePageBatchAttachBar({
  questionType,
  moduleId,
  statusFilter,
  onComplete,
}: SourcePageBatchAttachBarProps) {
  const { t } = useI18n();
  const driveSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );

  const [running, setRunning] = useState(false);
  const [auditing, setAuditing] = useState(false);
  const [progress, setProgress] = useState<AttachProgressState | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const stopRef = useRef(false);

  async function ensureDriveToken(): Promise<string | null> {
    const existing = getAdminDriveToken();
    if (existing) return existing;
    try {
      const res = await connectAdminGoogleDrive();
      return res.accessToken;
    } catch (err) {
      if (err instanceof AdminDriveAuthError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('admin.sourcePageDriveConnectError'));
      }
      return null;
    }
  }

  async function handleStartBatchAttach() {
    setErrorMsg(null);
    setMessage(null);

    const token = await ensureDriveToken();
    if (!token) return;

    stopRef.current = false;
    setRunning(true);
    const cache = new DrivePdfPageRenderCache();
    const excludeIds = new Set<string>();
    let processed = 0;
    let total = 0;
    let attached = 0;
    let unresolved = 0;

    try {
      while (!stopRef.current) {
        const activeToken = getAdminDriveToken();
        if (!activeToken) {
          setErrorMsg(t('admin.sourcePageDriveExpired'));
          break;
        }

        const effectiveStatus =
          statusFilter &&
          ['published', 'in_review', 'draft', 'flagged'].includes(statusFilter)
            ? (statusFilter as 'published' | 'in_review' | 'draft' | 'flagged')
            : undefined;

        const resp = await fetchUnattachedQuestionSources({
          questionType,
          status: effectiveStatus,
          moduleId: moduleId || undefined,
          limit: 10,
          excludeIds: Array.from(excludeIds),
        });

        if (total === 0) {
          total = resp.totalUnattached;
        }

        if (resp.batch.length === 0) {
          setProgress({
            processed,
            total: Math.max(total, processed),
            attached,
            unresolved,
            statusText: '',
          });
          setMessage(
            t('admin.sourcePageBatchDone', {
              attached,
              unresolved,
            })
          );
          break;
        }

        // Group batch items by resolved (driveFileId, pageNumber) to upload each PDF page ONCE
        const grouped = new Map<
          string,
          {
            driveFileId: string;
            pageNumber: number;
            mimeType: 'image/webp' | 'image/jpeg';
            imageDataUrl: string;
            width: number;
            height: number;
            questionIds: string[];
          }
        >();

        for (const item of resp.batch as UnattachedQuestionSourceItem[]) {
          if (stopRef.current) break;
          excludeIds.add(item.id);
          processed += 1;

          if (!item.driveFileId) {
            unresolved += 1;
            continue;
          }

          try {
            let pageNum = item.sourcePageNumber ?? item.sourcePage ?? 1;
            const isImage = (item.driveMimeType ?? '').toLowerCase().startsWith('image/');
            if (!isImage) {
              const entry = await cache.loadPdf(item.driveFileId, activeToken);
              const check = pickVerifiedMatchingPageNumber({
                pageTexts: entry.pageTexts,
                stem: item.stem,
                moduleCode: item.moduleCode,
                moduleTitleFr: item.moduleTitleFr,
                sourceQuestionRef: item.sourceQuestionRef,
                preferredPage: item.sourcePageNumber ?? item.sourcePage ?? null,
                fileName: item.driveFileName,
              });
              if (!check.allowed || !check.pageNumber) {
                // Phase 9.13: Never attach an unverified, ambiguous, or wrong-module page blindly
                unresolved += 1;
                continue;
              }
              pageNum = check.pageNumber;
            }

            const rendered = await cache.renderDriveFileAsBestPage({
              driveFileId: item.driveFileId,
              driveMimeType: item.driveMimeType,
              accessToken: activeToken,
              stem: item.stem,
              sourceQuestionRef: item.sourceQuestionRef,
              preferredPage: pageNum,
            });

            const key = `${item.driveFileId}:${rendered.pageNumber}`;
            const bucket = grouped.get(key);
            if (bucket) {
              bucket.questionIds.push(item.id);
            } else {
              grouped.set(key, {
                driveFileId: item.driveFileId,
                pageNumber: rendered.pageNumber,
                mimeType: rendered.mimeType,
                imageDataUrl: rendered.imageDataUrl,
                width: rendered.width,
                height: rendered.height,
                questionIds: [item.id],
              });
            }
          } catch (err) {
            const status =
              typeof err === 'object' && err !== null && 'status' in err
                ? Number((err as { status?: unknown }).status)
                : 0;
            if (status === 401) {
              setErrorMsg(t('admin.sourcePageDriveExpired'));
              stopRef.current = true;
              break;
            }
            unresolved += 1;
          }

          setProgress({
            processed,
            total: Math.max(total, processed),
            attached,
            unresolved,
            statusText: t('admin.sourcePageBatchProgress', {
              processed,
              total: Math.max(total, processed),
              attached,
              unresolved,
            }),
          });
        }

        for (const group of grouped.values()) {
          try {
            const res = await attachQuestionSourcePage({
              driveFileId: group.driveFileId,
              pageNumber: group.pageNumber,
              imageDataUrl: group.imageDataUrl,
              mimeType: group.mimeType,
              width: group.width,
              height: group.height,
              questionIds: group.questionIds,
            });
            attached += res.linkedQuestionCount;
          } catch {
            unresolved += group.questionIds.length;
          }
        }

        setProgress({
          processed,
          total: Math.max(total, processed),
          attached,
          unresolved,
          statusText: t('admin.sourcePageBatchProgress', {
            processed,
            total: Math.max(total, processed),
            attached,
            unresolved,
          }),
        });
      }

      if (stopRef.current) {
        setMessage(
          t('admin.sourcePageBatchStopped', {
            processed,
            attached,
            unresolved,
          })
        );
      }

      await onComplete();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      await cache.dispose();
      setRunning(false);
    }
  }

  async function handleRunAudit() {
    setErrorMsg(null);
    setMessage(null);
    setAuditing(true);
    try {
      const res = await auditNakedQuestions();
      setMessage(
        t('admin.sourcePageAuditResult', {
          scanned: res.scannedPublishedCount,
          quarantined: res.quarantinedCount,
        })
      );
      await onComplete();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      setAuditing(false);
    }
  }

  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.processed / progress.total) * 100))
      : 0;

  return (
    <div
      data-testid={`source-page-batch-bar-${questionType.toLowerCase()}`}
      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-3"
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="space-y-0.5 text-xs">
          <p className="font-semibold text-[var(--ph-text)]">
            {t('admin.sourcePageBarTitle')}
          </p>
          <p className="text-[var(--ph-text-muted)]">
            {t('admin.sourcePageBarHint')}
            {driveSnapshot.account?.email ? ` · ${driveSnapshot.account.email}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!running ? (
            <Button
              size="sm"
              data-testid="auto-attach-source-pages-btn"
              onClick={() => void handleStartBatchAttach()}
            >
              <Play className="w-3.5 h-3.5" />
              <span>{t('admin.sourcePageAutoAttachBtn')}</span>
            </Button>
          ) : (
            <Button
              size="sm"
              variant="danger"
              data-testid="stop-attach-source-pages-btn"
              onClick={() => {
                stopRef.current = true;
              }}
            >
              <Square className="w-3.5 h-3.5" />
              <span>{t('admin.sourcePageStopBtn')}</span>
            </Button>
          )}

          <Button
            size="sm"
            variant="outline"
            data-testid="audit-naked-questions-btn"
            disabled={auditing || running}
            onClick={() => void handleRunAudit()}
          >
            {auditing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ShieldAlert className="w-3.5 h-3.5" />
            )}
            <span>{t('admin.sourcePageAuditBtn')}</span>
          </Button>
        </div>
      </div>

      {progress ? (
        <div className="space-y-1.5">
          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ph-border)]">
            <div
              className="h-full bg-[var(--ph-primary)] transition-all duration-200"
              style={{ width: `${pct}%` }}
            />
          </div>
          {!message && progress.statusText ? (
            <p className="text-xs font-medium text-[var(--ph-text-muted)]">
              {progress.statusText}
            </p>
          ) : null}
        </div>
      ) : null}

      {message ? (
        <p
          data-testid="source-page-batch-message"
          className="text-xs font-medium text-[var(--ph-success)]"
        >
          {message}
        </p>
      ) : null}

      {errorMsg ? (
        <p
          data-testid="source-page-batch-error"
          className="text-xs font-medium text-[var(--ph-danger)]"
        >
          {errorMsg}
        </p>
      ) : null}
    </div>
  );
}

interface AdminSourcePageControlsProps {
  question: StaffQuestionItem;
  onUpdated: () => void | Promise<void>;
}

export function AdminSourcePageControls({
  question,
  onUpdated,
}: AdminSourcePageControlsProps) {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [detectingCrop, setDetectingCrop] = useState(false);
  const [cropModalOpen, setCropModalOpen] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const displayImageUrl = question.attachedImageUrl || question.imageUrl || null;
  const currentCrop = question.sourcePageCrop ?? null;
  const currentPage = question.sourcePageNumber ?? question.sourcePage ?? 1;

  async function handleSaveCrop(crop: SourcePageCropRect | null) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      await updateQuestionSourcePageCrop(question.id, crop);
      setFeedback(
        !crop || isFullPageCrop(crop)
          ? t('admin.cropResetDone')
          : t('admin.cropSavedDone')
      );
      setCropModalOpen(false);
      await onUpdated();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDetectCrop(): Promise<SourcePageCropRect | null> {
    setDetectingCrop(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const res = await detectQuestionCropBox(question.id);
      if (res.detected && res.cropRect) {
        return res.cropRect;
      }
      setFeedback(res.reason ?? t('admin.cropDetectFallback'));
      return null;
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('admin.cropDetectFallback')
      );
      return null;
    } finally {
      setDetectingCrop(false);
    }
  }

  async function handleStepPage(delta: -1 | 1, asSecondary = false) {
    if (!question.sourceDriveFileId) {
      setErrorMsg(t('admin.sourcePageNoDriveFileId'));
      return;
    }
    const targetPage = Math.max(1, currentPage + delta);
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const token = getAdminDriveToken();
      if (token) {
        const cache = new DrivePdfPageRenderCache();
        try {
          const rendered = await cache.renderPdfPage(
            question.sourceDriveFileId,
            targetPage,
            token
          );
          await attachQuestionSourcePage({
            driveFileId: question.sourceDriveFileId,
            pageNumber: rendered.pageNumber,
            imageDataUrl: rendered.imageDataUrl,
            mimeType: rendered.mimeType,
            width: rendered.width,
            height: rendered.height,
            questionId: question.id,
            attachAsSecondary: asSecondary,
          });
          setFeedback(
            asSecondary
              ? t('admin.sourcePageSecondaryAttached', { page: rendered.pageNumber })
              : t('admin.sourcePageChanged', { page: rendered.pageNumber })
          );
        } finally {
          await cache.dispose();
        }
      } else {
        await updateQuestionSourcePageLink(question.id, {
          action: 'link_existing_page',
          sourceDriveFileId: question.sourceDriveFileId,
          pageNumber: targetPage,
          asSecondary,
        });
        setFeedback(t('admin.sourcePageChanged', { page: targetPage }));
      }
      await onUpdated();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('admin.sourcePageStepError')
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadOrPasteBlob(blob: Blob) {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      const compressed = await compressImageBlobToWebp(blob);
      await apiFetch(`/api/staff/questions/${encodeURIComponent(question.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          imageUrl: compressed.imageDataUrl,
        }),
      });
      setFeedback(t('admin.sourcePageReplaced'));
      await onUpdated();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleDetach() {
    setBusy(true);
    setErrorMsg(null);
    setFeedback(null);
    try {
      if (question.sourcePageImageId) {
        const res = await updateQuestionSourcePageLink(question.id, {
          action: 'detach',
        });
        setFeedback(
          res.quarantinedToInReview
            ? t('admin.sourcePageDetachedQuarantined')
            : t('admin.sourcePageDetached')
        );
      } else {
        await apiFetch(`/api/staff/questions/${encodeURIComponent(question.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ imageUrl: null }),
        });
        setFeedback(t('admin.sourcePageDetached'));
      }
      await onUpdated();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      setBusy(false);
    }
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const items = Array.from(e.clipboardData?.items ?? []);
    const imgItem = items.find((i) => i.type.startsWith('image/'));
    if (!imgItem) return;
    const file = imgItem.getAsFile();
    if (!file) return;
    e.preventDefault();
    void handleUploadOrPasteBlob(file);
  }

  return (
    <div
      className="space-y-2 pt-1"
      onPaste={handlePaste}
      data-testid={`admin-source-controls-${question.id}`}
    >
      {displayImageUrl ? (
        <QuestionDiagramViewer
          imageUrl={displayImageUrl}
          secondaryImageUrl={question.secondaryImageUrl}
          cropRect={currentCrop}
          compact
        />
      ) : null}

      {displayImageUrl ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-testid={`admin-crop-presets-${question.id}`}
        >
          <Button
            type="button"
            variant={isFullPageCrop(currentCrop) ? 'primary' : 'outline'}
            size="sm"
            disabled={busy}
            onClick={() => void handleSaveCrop(null)}
            className="h-7 px-2 text-[11px]"
          >
            {t('admin.cropPresetFull')}
          </Button>
          <Button
            type="button"
            variant={areCropRectsEqual(currentCrop, CROP_PRESET_TOP_HALF) ? 'primary' : 'outline'}
            size="sm"
            disabled={busy}
            onClick={() => void handleSaveCrop(CROP_PRESET_TOP_HALF)}
            className="h-7 px-2 text-[11px]"
          >
            {t('admin.cropPresetTop')}
          </Button>
          <Button
            type="button"
            variant={areCropRectsEqual(currentCrop, CROP_PRESET_BOTTOM_HALF) ? 'primary' : 'outline'}
            size="sm"
            disabled={busy}
            onClick={() => void handleSaveCrop(CROP_PRESET_BOTTOM_HALF)}
            className="h-7 px-2 text-[11px]"
          >
            {t('admin.cropPresetBottom')}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            data-testid={`admin-crop-open-btn-${question.id}`}
            onClick={() => setCropModalOpen(true)}
            className="h-7 px-2 text-[11px]"
          >
            <Crop className="w-3.5 h-3.5" />
            <span>{t('admin.cropOpenBtn')}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || detectingCrop}
            onClick={() => {
              void handleDetectCrop().then((rect) => {
                if (rect) void handleSaveCrop(rect);
              });
            }}
            className="h-7 px-2 text-[11px]"
          >
            {detectingCrop ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>{t('admin.cropDetectZoneBtn')}</span>
          </Button>
        </div>
      ) : null}

      {displayImageUrl ? (
        <SourcePageCropModal
          open={cropModalOpen}
          onOpenChange={setCropModalOpen}
          imageUrl={displayImageUrl}
          initialCrop={currentCrop}
          saving={busy}
          detecting={detectingCrop}
          onSave={handleSaveCrop}
          onAutoDetect={handleDetectCrop}
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-1.5">
        {question.sourceDriveFileId ? (
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || currentPage <= 1}
              onClick={() => void handleStepPage(-1, false)}
              className="h-7 px-2 text-[11px]"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>{t('admin.sourcePagePrev')}</span>
            </Button>
            <span className="px-1.5 font-mono text-[11px] font-semibold text-[var(--ph-text-muted)]">
              {t('practice.sourcePageLabel', { number: currentPage })}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void handleStepPage(1, false)}
              className="h-7 px-2 text-[11px]"
            >
              <span>{t('admin.sourcePageNext')}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void handleStepPage(1, true)}
              className="h-7 px-2 text-[11px]"
            >
              <FilePlus2 className="w-3.5 h-3.5" />
              <span>{t('admin.sourcePageAddNext')}</span>
            </Button>
          </>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) void handleUploadOrPasteBlob(file);
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          className="h-7 px-2 text-[11px]"
        >
          <ImagePlus className="w-3.5 h-3.5" />
          <span>{t('admin.sourcePageUploadReplace')}</span>
        </Button>

        {displayImageUrl ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void handleDetach()}
            className="h-7 px-2 text-[11px] text-[var(--ph-danger)] hover:text-[var(--ph-danger)]"
          >
            <Unlink className="w-3.5 h-3.5" />
            <span>{t('admin.sourcePageDetach')}</span>
          </Button>
        ) : null}

        {busy ? <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--ph-primary)]" /> : null}
      </div>

      {feedback ? (
        <p className="text-[11px] font-medium text-[var(--ph-success)]">{feedback}</p>
      ) : null}
      {errorMsg ? (
        <p className="text-[11px] font-medium text-[var(--ph-danger)]">{errorMsg}</p>
      ) : null}
    </div>
  );
}
