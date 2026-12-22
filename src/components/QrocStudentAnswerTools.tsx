import React, { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Eraser,
  FileCheck2,
  Image as ImageIcon,
  PenTool,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';

const PRIMARY_CHEM_SYMBOLS = [
  '⇌',
  '→',
  '←',
  '↑',
  '↓',
  'H⁺',
  'OH⁻',
  'H₃O⁺',
  'pH',
  'pKₐ',
  'Kₐ',
  'Kₑ',
  'α',
  'β',
  'Δ',
  '±',
  '≤',
  '≥',
  '·',
] as const;

const SUB_SUPER_SYMBOLS = [
  '₀',
  '₁',
  '₂',
  '₃',
  '₄',
  '₅',
  '₆',
  '₇',
  '₈',
  '₉',
  '²',
  '³',
  '⁺',
  '⁻',
] as const;

const SKETCH_COLORS = [
  { color: '#0F172A', label: 'Noir' },
  { color: '#0F766E', label: 'Émeraude' },
  { color: '#1D4ED8', label: 'Bleu' },
  { color: '#B91C1C', label: 'Rouge' },
] as const;

export async function normalizeUploadedImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Impossible de lire le fichier image.'));
    reader.onload = () => {
      const rawUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!rawUrl) {
        reject(new Error('Image vide.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Format image non reconnu.'));
      img.onload = () => {
        const maxDim = 1280;
        let width = img.naturalWidth || 800;
        let height = img.naturalHeight || 600;
        if (width > maxDim || height > maxDim) {
          const scale = maxDim / Math.max(width, height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawUrl);
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        // Prefer JPEG compression for photos if original is big, PNG for crisp small diagrams
        const out =
          rawUrl.length > 900_000
            ? canvas.toDataURL('image/jpeg', 0.84)
            : canvas.toDataURL('image/png');
        resolve(out);
      };
      img.src = rawUrl;
    };
    reader.readAsDataURL(file);
  });
}

interface QrocStudentAnswerToolsProps {
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  value: string;
  onChangeValue: (nextValue: string) => void;
  attachedImageDataUrl: string | null;
  onChangeAttachedImage: (nextUrl: string | null) => void;
  paperModeActive: boolean;
  onTriggerPaperMode?: () => void;
  disabled?: boolean;
  showPaperModeButton?: boolean;
}

export function QrocStudentAnswerTools({
  textareaRef,
  value,
  onChangeValue,
  attachedImageDataUrl,
  onChangeAttachedImage,
  paperModeActive,
  onTriggerPaperMode,
  disabled = false,
  showPaperModeButton = true,
}: QrocStudentAnswerToolsProps) {
  const { t } = useI18n();
  const [showSubscripts, setShowSubscripts] = useState(false);
  const [sketchOpen, setSketchOpen] = useState(false);
  const [toolError, setToolError] = useState<string | null>(null);
  const [inkColor, setInkColor] = useState<string>('#0F172A');
  const [eraserActive, setEraserActive] = useState(false);
  const [hasInkStroke, setHasInkStroke] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!sketchOpen) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (!hasInkStroke) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
  }, [sketchOpen, hasInkStroke]);

  function insertSymbolAtCursor(symbol: string) {
    if (disabled) return;
    const el = textareaRef.current;
    if (!el) {
      onChangeValue(`${value}${symbol}`);
      return;
    }
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? value.length;
    const next = value.slice(0, start) + symbol + value.slice(end);
    onChangeValue(next);
    window.requestAnimationFrame(() => {
      el.focus();
      const nextCaret = start + symbol.length;
      el.setSelectionRange(nextCaret, nextCaret);
    });
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setToolError(null);
    try {
      const normalized = await normalizeUploadedImageFile(file);
      onChangeAttachedImage(normalized);
    } catch (err) {
      setToolError(err instanceof Error ? err.message : t('common.errorGeneric'));
    }
  }

  function getCanvasCoords(e: React.PointerEvent<HTMLCanvasElement>): { x: number; y: number } {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  }

  function handlePointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (disabled) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getCanvasCoords(e);
    lastPointRef.current = pt;

    ctx.beginPath();
    ctx.arc(pt.x, pt.y, eraserActive ? 8 : 1.5, 0, Math.PI * 2);
    ctx.fillStyle = eraserActive ? '#FFFFFF' : inkColor;
    ctx.fill();
    setHasInkStroke(true);
  }

  function handlePointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current || disabled) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || !lastPointRef.current) return;

    const pt = getCanvasCoords(e);
    ctx.beginPath();
    ctx.moveTo(lastPointRef.current.x, lastPointRef.current.y);
    ctx.lineTo(pt.x, pt.y);
    ctx.strokeStyle = eraserActive ? '#FFFFFF' : inkColor;
    ctx.lineWidth = eraserActive ? 18 : 2.8;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
    lastPointRef.current = pt;
    setHasInkStroke(true);
  }

  function handlePointerUp(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if already released
    }
  }

  function handleClearCanvas() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    setHasInkStroke(false);
  }

  function handleUseSketch() {
    const canvas = canvasRef.current;
    if (!canvas || !hasInkStroke) return;
    const dataUrl = canvas.toDataURL('image/png');
    onChangeAttachedImage(dataUrl);
    setSketchOpen(false);
    setToolError(null);
  }

  return (
    <div className="space-y-2.5" data-testid="qroc-answer-tools">
      {/* Compact Chemistry & Math Quick-Insert Toolbar */}
      <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2 space-y-1.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-[11px] font-medium text-[var(--ph-text-muted)] me-1.5 px-1">
            {t('practice.chemToolbarLabel')}
          </span>
          {PRIMARY_CHEM_SYMBOLS.map((sym) => (
            <button
              key={sym}
              type="button"
              disabled={disabled}
              onClick={() => insertSymbolAtCursor(sym)}
              className="px-2 py-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-primary)] hover:text-[var(--ph-primary)] text-xs font-mono-tabular font-medium transition-colors disabled:opacity-50 cursor-pointer"
            >
              {sym}
            </button>
          ))}
          <button
            type="button"
            disabled={disabled}
            aria-expanded={showSubscripts}
            onClick={() => setShowSubscripts((v) => !v)}
            className={`px-2 py-1 rounded border text-[11px] font-medium transition-colors cursor-pointer ${
              showSubscripts
                ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary)]'
                : 'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
            }`}
          >
            ₀–₉ / ²⁺
          </button>
        </div>

        {showSubscripts ? (
          <div className="flex flex-wrap items-center gap-1 pt-1 border-t border-[var(--ph-border)]/70">
            {SUB_SUPER_SYMBOLS.map((sym) => (
              <button
                key={sym}
                type="button"
                disabled={disabled}
                onClick={() => insertSymbolAtCursor(sym)}
                className="px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-primary)] hover:text-[var(--ph-primary)] text-xs font-mono-tabular font-medium transition-colors disabled:opacity-50 cursor-pointer"
              >
                {sym}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {/* Mode Papier + Photo/Croquis Action Row */}
      <div className="flex flex-wrap items-center gap-2">
        {showPaperModeButton && onTriggerPaperMode ? (
          <Button
            type="button"
            size="sm"
            variant={paperModeActive ? 'secondary' : 'outline'}
            disabled={disabled}
            data-testid="qroc-paper-mode-btn"
            onClick={onTriggerPaperMode}
          >
            <FileCheck2 className="w-3.5 h-3.5" />
            <span>{t('practice.paperModeBtn')}</span>
          </Button>
        ) : null}

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="sr-only"
          onChange={(e) => void handleFileSelect(e)}
        />

        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          data-testid="qroc-upload-image-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          <Camera className="w-3.5 h-3.5" />
          <span>{t('practice.uploadImageBtn')}</span>
        </Button>

        <Button
          type="button"
          size="sm"
          variant={sketchOpen ? 'secondary' : 'outline'}
          disabled={disabled}
          data-testid="qroc-toggle-sketch-btn"
          onClick={() => setSketchOpen((v) => !v)}
        >
          <PenTool className="w-3.5 h-3.5" />
          <span>{t('practice.sketchPadBtn')}</span>
        </Button>

        <span className="text-[11px] text-[var(--ph-text-subtle)]">
          {t('practice.pasteImageHint')}
        </span>
      </div>

      {toolError ? (
        <p role="alert" className="text-xs text-[var(--ph-danger)]">
          {toolError}
        </p>
      ) : null}

      {/* Attached Photo / Sketch Preview */}
      {attachedImageDataUrl ? (
        <div
          data-testid="qroc-attached-image-preview"
          className="inline-flex items-start gap-3 rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-2.5"
        >
          <div className="relative">
            <img
              src={attachedImageDataUrl}
              alt={t('practice.attachedAttemptAlt')}
              className="max-h-36 w-auto rounded border border-[var(--ph-border)] bg-white object-contain"
            />
          </div>
          <div className="space-y-1.5">
            <p className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ph-primary)]">
              <ImageIcon className="w-3.5 h-3.5" />
              <span>{t('practice.attachedImageReady')}</span>
            </p>
            <p className="text-[11px] text-[var(--ph-text-muted)] max-w-xs">
              {t('practice.attachedImageAiHint')}
            </p>
            {!disabled ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onChangeAttachedImage(null)}
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('practice.removeImageBtn')}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {/* Collapsible Sketch Canvas */}
      {sketchOpen ? (
        <div
          data-testid="qroc-sketch-pad"
          className="rounded-xl border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] p-3 space-y-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {SKETCH_COLORS.map((swatch) => (
                <button
                  key={swatch.color}
                  type="button"
                  aria-label={swatch.label}
                  onClick={() => {
                    setEraserActive(false);
                    setInkColor(swatch.color);
                  }}
                  className={`w-6 h-6 rounded-full border-2 cursor-pointer transition-transform ${
                    !eraserActive && inkColor === swatch.color
                      ? 'scale-110 border-[var(--ph-primary)] ring-2 ring-[var(--ph-primary)]/30'
                      : 'border-[var(--ph-border-strong)]'
                  }`}
                  style={{ backgroundColor: swatch.color }}
                />
              ))}

              <Button
                type="button"
                size="sm"
                variant={eraserActive ? 'secondary' : 'outline'}
                onClick={() => setEraserActive((v) => !v)}
              >
                <Eraser className="w-3.5 h-3.5" />
                <span>{t('practice.sketchEraserBtn')}</span>
              </Button>

              <Button type="button" size="sm" variant="outline" onClick={handleClearCanvas}>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{t('practice.sketchClearBtn')}</span>
              </Button>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={!hasInkStroke}
                data-testid="qroc-use-sketch-btn"
                onClick={handleUseSketch}
              >
                <span>{t('practice.sketchUseBtn')}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                aria-label={t('common.close')}
                onClick={() => setSketchOpen(false)}
              >
                <X className="w-3.5 h-3.5" />
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--ph-border)] bg-white">
            <canvas
              ref={canvasRef}
              width={640}
              height={260}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className="block w-full max-w-[640px] h-[220px] sm:h-[260px] touch-none cursor-crosshair bg-white"
            />
          </div>
        </div>
      ) : null}
    </div>
  );
}
