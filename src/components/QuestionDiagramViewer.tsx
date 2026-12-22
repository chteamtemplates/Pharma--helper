import React, { useEffect, useRef, useState } from 'react';
import { FileImage, Maximize2, Crop, RotateCcw, X, ZoomIn, ZoomOut } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import {
  isFullPageCrop,
  type SourcePageCropRect,
} from '../lib/questionCropAndAuditHelpers';
import { CroppedPageImage } from './CroppedPageImage';

interface QuestionDiagramViewerProps {
  imageUrl: string | null | undefined;
  secondaryImageUrl?: string | null | undefined;
  cropRect?: SourcePageCropRect | null | undefined;
  altText?: string;
  compact?: boolean;
  className?: string;
  showSourceHeader?: boolean;
}

const MIN_ZOOM = 1;
const MAX_ZOOM = 4;
const ZOOM_STEP = 0.5;

export function QuestionDiagramViewer({
  imageUrl,
  secondaryImageUrl,
  cropRect,
  altText,
  compact = false,
  className = '',
  showSourceHeader = true,
}: QuestionDiagramViewerProps) {
  const { t } = useI18n();
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxShowFullPage, setLightboxShowFullPage] = useState(true);
  const [activePageIndex, setActivePageIndex] = useState<number>(0);
  const [zoom, setZoom] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStateRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  }>({ active: false, startX: 0, startY: 0, origX: 0, origY: 0 });

  const pages = [imageUrl, secondaryImageUrl].filter(
    (u): u is string => typeof u === 'string' && u.trim().length > 0
  );

  useEffect(() => {
    if (activePageIndex >= pages.length) {
      setActivePageIndex(0);
    }
  }, [activePageIndex, pages.length]);

  useEffect(() => {
    if (!lightboxOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxOpen(false);
      } else if (e.key === '+' || e.key === '=') {
        setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
      } else if (e.key === '-') {
        setZoom((z) => {
          const next = Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2)));
          if (next === 1) setPan({ x: 0, y: 0 });
          return next;
        });
      } else if (e.key === '0') {
        setZoom(1);
        setPan({ x: 0, y: 0 });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [lightboxOpen]);

  if (pages.length === 0) {
    return null;
  }

  const safeIndex = activePageIndex < pages.length ? activePageIndex : 0;
  const activeUrl = pages[safeIndex];
  const label = altText || t('practice.questionDiagramAlt');
  const hasMultiplePages = pages.length > 1;

  const hasActiveCrop = Boolean(cropRect && !isFullPageCrop(cropRect));
  const activeCropForPrimary = safeIndex === 0 && hasActiveCrop ? cropRect : null;

  function openLightbox(index = safeIndex) {
    setActivePageIndex(index);
    setLightboxShowFullPage(true);
    setZoom(1);
    setPan({ x: 0, y: 0 });
    setLightboxOpen(true);
  }

  function handleZoomIn() {
    setZoom((z) => Math.min(MAX_ZOOM, Number((z + ZOOM_STEP).toFixed(2))));
  }

  function handleZoomOut() {
    setZoom((z) => {
      const next = Math.max(MIN_ZOOM, Number((z - ZOOM_STEP).toFixed(2)));
      if (next === 1) setPan({ x: 0, y: 0 });
      return next;
    });
  }

  function handleResetZoom() {
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  function handlePointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (zoom <= 1) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      origX: pan.x,
      origY: pan.y,
    };
  }

  function handlePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.active || zoom <= 1) return;
    const dx = e.clientX - dragStateRef.current.startX;
    const dy = e.clientY - dragStateRef.current.startY;
    setPan({
      x: dragStateRef.current.origX + dx,
      y: dragStateRef.current.origY + dy,
    });
  }

  function handlePointerUp(e: React.PointerEvent<HTMLDivElement>) {
    if (!dragStateRef.current.active) return;
    dragStateRef.current.active = false;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
  }

  function switchPage(idx: number) {
    setActivePageIndex(idx);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }

  return (
    <div className={className}>
      <div
        data-testid="question-source-frame"
        className={`overflow-hidden rounded-xl border border-[var(--ph-border-strong)] bg-white shadow-sm ${
          compact ? 'max-w-md' : 'w-full'
        }`}
      >
        {showSourceHeader ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] px-3 py-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] sm:text-xs font-semibold text-[var(--ph-text-muted)]">
              <FileImage className="w-3.5 h-3.5 shrink-0 text-[var(--ph-primary)]" />
              <span>{t('practice.sourceSupportHeader')}</span>
            </span>

            {hasMultiplePages ? (
              <div className="inline-flex items-center gap-1">
                {pages.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    data-testid={`question-source-page-tab-${idx + 1}`}
                    onClick={() => switchPage(idx)}
                    className={`rounded-md px-2 py-0.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                      safeIndex === idx
                        ? 'bg-[var(--ph-primary)] text-white'
                        : 'bg-white text-[var(--ph-text-muted)] border border-[var(--ph-border)] hover:text-[var(--ph-text)]'
                    }`}
                  >
                    {t('practice.sourcePageLabel', { number: idx + 1 })}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          data-testid="question-diagram-trigger"
          onClick={() => openLightbox(safeIndex)}
          aria-label={t('practice.zoomDiagramBtn')}
          className="group relative block w-full bg-white p-2 sm:p-3 text-start transition-colors hover:bg-slate-50/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ph-primary)] cursor-zoom-in"
        >
          <CroppedPageImage
            src={activeUrl}
            alt={label}
            crop={activeCropForPrimary}
            maxHeightPx={compact ? 144 : 420}
            testId="question-diagram-img"
          />
          <span className="mt-2 flex items-center justify-end gap-1.5 text-[11px] font-medium text-slate-600 group-hover:text-[var(--ph-primary)]">
            <ZoomIn className="w-3.5 h-3.5" />
            <span>{t('practice.zoomDiagramBtn')}</span>
          </span>
        </button>
      </div>

      {lightboxOpen ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('practice.diagramLightboxTitle')}
          data-testid="question-diagram-lightbox"
          className="fixed inset-0 z-50 flex flex-col bg-slate-950/92 backdrop-blur-sm"
        >
          {/* Lightbox Top Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/15 bg-slate-900/90 px-4 py-3 text-white">
            <div className="flex items-center gap-3 min-w-0">
              <h2 className="text-sm font-semibold truncate">
                {t('practice.diagramLightboxTitle')}
              </h2>
              {hasMultiplePages ? (
                <div className="inline-flex items-center gap-1 rounded-lg bg-white/10 p-0.5">
                  {pages.map((_, idx) => (
                    <button
                      key={idx}
                      type="button"
                      data-testid={`lightbox-page-tab-${idx + 1}`}
                      onClick={() => switchPage(idx)}
                      className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
                        safeIndex === idx
                          ? 'bg-white text-slate-900'
                          : 'text-white/80 hover:text-white'
                      }`}
                    >
                      {t('practice.sourcePageLabel', { number: idx + 1 })}
                    </button>
                  ))}
                </div>
              ) : null}
              {hasActiveCrop && safeIndex === 0 ? (
                <button
                  type="button"
                  data-testid="lightbox-toggle-fullpage-btn"
                  onClick={() => {
                    setLightboxShowFullPage((prev) => !prev);
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/25 bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20 cursor-pointer"
                >
                  {lightboxShowFullPage ? (
                    <>
                      <Crop className="w-3.5 h-3.5" />
                      <span>{t('practice.lightboxShowCropped')}</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 className="w-3.5 h-3.5" />
                      <span>{t('practice.lightboxShowFullPage')}</span>
                    </>
                  )}
                </button>
              ) : null}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                data-testid="lightbox-zoom-out"
                disabled={zoom <= MIN_ZOOM}
                onClick={handleZoomOut}
                aria-label={t('practice.lightboxZoomOut')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span
                data-testid="lightbox-zoom-level"
                className="min-w-[52px] text-center font-mono text-xs font-semibold tabular-nums text-white"
              >
                {Math.round(zoom * 100)}%
              </span>
              <button
                type="button"
                data-testid="lightbox-zoom-in"
                disabled={zoom >= MAX_ZOOM}
                onClick={handleZoomIn}
                aria-label={t('practice.lightboxZoomIn')}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/20 bg-white/10 text-white hover:bg-white/20 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
              <button
                type="button"
                data-testid="lightbox-zoom-reset"
                onClick={handleResetZoom}
                aria-label={t('practice.lightboxResetZoom')}
                className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20 cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t('practice.lightboxResetZoom')}</span>
              </button>
              <button
                type="button"
                data-testid="lightbox-close-btn"
                onClick={() => setLightboxOpen(false)}
                aria-label={t('common.close')}
                className="ms-2 inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/25 bg-white/15 text-white hover:bg-white/25 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Interactive Pan / Zoom Stage */}
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                setLightboxOpen(false);
              }
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            className={`relative flex-1 overflow-hidden flex items-center justify-center p-4 select-none ${
              zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'
            }`}
          >
            <div
              onClick={() => {
                if (zoom === 1) {
                  setZoom(2);
                }
              }}
              style={{
                transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
                transformOrigin: 'center center',
              }}
              className="flex items-center justify-center transition-transform duration-150"
            >
              {hasActiveCrop && safeIndex === 0 && !lightboxShowFullPage ? (
                <CroppedPageImage
                  src={activeUrl}
                  alt={label}
                  crop={cropRect}
                  maxHeightPx={680}
                  testId="lightbox-active-crop-img"
                  className="rounded-lg shadow-2xl"
                />
              ) : (
                <img
                  src={activeUrl}
                  alt={label}
                  draggable={false}
                  data-testid="lightbox-active-full-img"
                  className="max-h-[82vh] max-w-[92vw] rounded-lg bg-white object-contain shadow-2xl"
                />
              )}
            </div>
          </div>

          {/* Bottom hint */}
          <div className="border-t border-white/10 bg-slate-900/80 px-4 py-2 text-center text-[11px] text-white/70">
            {t('practice.lightboxHint')}
          </div>
        </div>
      ) : null}
    </div>
  );
}
