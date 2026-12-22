import React, { useId, useRef, useState } from 'react';
import { ClipboardPaste, ImagePlus, Trash2 } from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import {
  MAX_QUESTION_IMAGE_BYTES,
  validateSafeQuestionImageUrl,
} from '../lib/questionDiagramHelpers';

interface QuestionImageEditorFieldProps {
  value: string | null;
  onChange: (nextImageUrl: string | null) => void;
}

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);

export function QuestionImageEditorField({ value, onChange }: QuestionImageEditorFieldProps) {
  const { t } = useI18n();
  const inputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  function readAndSetImageFile(file: File) {
    setLocalError(null);
    if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type.toLowerCase())) {
      setLocalError(t('admin.questionImageInvalidFormat'));
      return;
    }
    if (file.size > MAX_QUESTION_IMAGE_BYTES) {
      setLocalError(t('admin.questionImageTooLarge'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') {
        setLocalError(t('admin.questionImageInvalidFormat'));
        return;
      }
      const check = validateSafeQuestionImageUrl(reader.result);
      if (!check.valid) {
        setLocalError(check.error);
        return;
      }
      onChange(check.value);
    };
    reader.onerror = () => {
      setLocalError(t('admin.questionImageInvalidFormat'));
    };
    reader.readAsDataURL(file);
  }

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (file) {
      readAndSetImageFile(file);
    }
    e.target.value = '';
  }

  function handlePaste(e: React.ClipboardEvent<HTMLDivElement>) {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          readAndSetImageFile(file);
          return;
        }
      }
    }
  }

  return (
    <div className="space-y-2 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={inputId} className="text-xs font-medium text-[var(--ph-text)]">
          {t('admin.questionImageLabel')}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <label
            htmlFor={inputId}
            className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-xs font-medium text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] cursor-pointer"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            <span>{t('admin.questionImageUploadBtn')}</span>
            <input
              ref={fileInputRef}
              id={inputId}
              data-testid="question-image-file-input"
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handleFileChange}
              className="sr-only"
            />
          </label>
          {value ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="question-image-remove-btn"
              onClick={() => {
                setLocalError(null);
                onChange(null);
              }}
            >
              <Trash2 className="w-3.5 h-3.5 text-[var(--ph-danger)]" />
              <span>{t('admin.questionImageRemoveBtn')}</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div
        tabIndex={0}
        onPaste={handlePaste}
        data-testid="question-image-paste-zone"
        className="rounded-md border border-dashed border-[var(--ph-border-strong)] bg-[var(--ph-surface)] px-3 py-2 text-xs text-[var(--ph-text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--ph-primary)] flex items-center gap-2"
      >
        <ClipboardPaste className="w-4 h-4 shrink-0 text-[var(--ph-primary)]" />
        <span>{t('admin.questionImagePasteHint')}</span>
      </div>

      {localError ? (
        <p role="alert" className="text-xs text-[var(--ph-danger)] font-medium">
          {localError}
        </p>
      ) : null}

      {value ? (
        <div className="rounded-md border border-[var(--ph-border)] bg-white p-2 flex justify-center">
          <img
            src={value}
            alt={t('practice.questionDiagramAlt')}
            data-testid="question-image-editor-preview"
            className="max-h-44 w-auto object-contain rounded"
          />
        </div>
      ) : null}
    </div>
  );
}
