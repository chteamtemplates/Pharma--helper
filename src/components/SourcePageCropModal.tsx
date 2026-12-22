import React, { useEffect, useRef, useState } from 'react';
import { Crop, Loader2, Sparkles } from 'lucide-react';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import {
  CROP_PRESET_BOTTOM_HALF,
  CROP_PRESET_FULL,
  CROP_PRESET_TOP_HALF,
  isFullPageCrop,
  normalizeAndClampCropRect,
  type SourcePageCropRect,
} from '../lib/questionCropAndAuditHelpers';
import { CroppedPageImage } from './CroppedPageImage';

interface SourcePageCropModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  imageUrl: string;
  initialCrop: SourcePageCropRect | null | undefined;
  saving?: boolean;
  detecting?: boolean;
  onSave: (crop: SourcePageCropRect | null) => Promise<void> | void;
  onAutoDetect?: () => Promise<SourcePageCropRect | null>;
}

export function SourcePageCropModal({
  open,
  onOpenChange,
  imageUrl,
  initialCrop,
  saving = false,
  detecting = false,
  onSave,
  onAutoDetect,
}: SourcePageCropModalProps) {
  const { t } = useI18n();
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [draftCrop, setDraftCrop] = useState<SourcePageCropRect>(
    initialCrop ?? CROP_PRESET_FULL
  );
  const [dragOrigin, setDragOrigin] = useState<{ x: number; y: number } | null>(null);
  const [hintMsg, setHintMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setDraftCrop(initialCrop ?? CROP_PRESET_FULL);
      setHintMsg(null);
      setDragOrigin(null);
    }
  }, [open, initialCrop]);

  function getNormalizedPoint(e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null {
    const el = stageRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragOrigin(pt);
    setHintMsg(null);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;
    const x = Math.min(dragOrigin.x, pt.x);
    const y = Math.min(dragOrigin.y, pt.y);
    const w = Math.abs(pt.x - dragOrigin.x);
    const h = Math.abs(pt.y - dragOrigin.y);
    if (w < 0.02 || h < 0.02) return;
    const clamped = normalizeAndClampCropRect({ x, y, w, h });
    if (clamped) setDraftCrop(clamped);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragOrigin) return;
    setDragOrigin(null);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
  }

  async function handleDetectClick() {
    if (!onAutoDetect) return;
    setHintMsg(null);
    const found = await onAutoDetect();
    if (found) {
      setDraftCrop(found);
      setHintMsg(t('admin.cropDetectSuccess'));
    } else {
      setHintMsg(t('admin.cropDetectFallback'));
    }
  }

  const effectiveSaveCrop = isFullPageCrop(draftCrop) ? null : draftCrop;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={t('admin.cropModalTitle')} className="max-w-4xl">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant={isFullPageCrop(draftCrop) ? 'primary' : 'outline'}
                onClick={() => setDraftCrop(CROP_PRESET_FULL)}
              >
                {t('admin.cropPresetFull')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setDraftCrop(CROP_PRESET_TOP_HALF)}
              >
                {t('admin.cropPresetTop')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setDraftCrop(CROP_PRESET_BOTTOM_HALF)}
              >
                {t('admin.cropPresetBottom')}
              </Button>
            </div>

            {onAutoDetect ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={detecting || saving}
                data-testid="crop-modal-auto-detect-btn"
                onClick={() => void handleDetectClick()}
              >
                {detecting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                <span>{t('admin.cropDetectZoneBtn')}</span>
              </Button>
            ) : null}
          </div>

          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.cropModalHint')}</p>

          {hintMsg ? (
            <p className="text-xs font-medium text-[var(--ph-primary)]">{hintMsg}</p>
          ) : null}

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-start">
            {/* Drag-to-select Stage */}
            <div className="lg:col-span-2 flex justify-center rounded-lg border border-[var(--ph-border)] bg-slate-100 p-2">
              <div
                ref={stageRef}
                data-testid="crop-drag-stage"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                className="relative inline-block cursor-crosshair select-none touch-none overflow-hidden rounded bg-white shadow-sm"
              >
                <img
                  src={imageUrl}
                  alt={t('admin.cropModalTitle')}
                  draggable={false}
                  className="block max-h-[58vh] w-auto max-w-full object-contain"
                />
                {/* Dimmed overlay outside selected rectangle */}
                <div
                  className="pointer-events-none absolute border-2 border-[var(--ph-primary)] bg-[var(--ph-primary)]/12"
                  style={{
                    left: `${draftCrop.x * 100}%`,
                    top: `${draftCrop.y * 100}%`,
                    width: `${draftCrop.w * 100}%`,
                    height: `${draftCrop.h * 100}%`,
                    boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.42)',
                  }}
                />
              </div>
            </div>

            {/* Instant Preview */}
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2">
              <p className="text-xs font-semibold text-[var(--ph-text)]">
                {t('admin.cropPreviewTitle')}
              </p>
              <div className="rounded border border-[var(--ph-border)] bg-white p-2">
                <CroppedPageImage
                  src={imageUrl}
                  alt={t('admin.cropPreviewTitle')}
                  crop={effectiveSaveCrop}
                  maxHeightPx={260}
                  testId="crop-modal-preview-img"
                />
              </div>
              <p className="font-mono text-[11px] text-[var(--ph-text-muted)] tabular-nums">
                {`x:${Math.round(draftCrop.x * 100)}% y:${Math.round(draftCrop.y * 100)}% w:${Math.round(draftCrop.w * 100)}% h:${Math.round(draftCrop.h * 100)}%`}
              </p>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-[var(--ph-border)]">
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => onOpenChange(false)}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              data-testid="crop-modal-save-btn"
              disabled={saving}
              onClick={() => void onSave(effectiveSaveCrop)}
            >
              {saving ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Crop className="w-3.5 h-3.5" />
              )}
              <span>{t('admin.cropSaveBtn')}</span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
