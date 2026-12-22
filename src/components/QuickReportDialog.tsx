import React, { useEffect, useState } from 'react';
import { Flag } from 'lucide-react';
import { Dialog, DialogContent } from './ui/dialog';
import { Button } from './ui/button';
import { SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError } from '../lib/api';
import {
  QUICK_REPORT_REASON_CHIPS,
  type QuickReportChipKey,
} from '../lib/questionCropAndAuditHelpers';
import { RichMathText } from './RichMathText';

export interface QuickReportQuestionTarget {
  id: string;
  moduleCode: string;
  questionType: string;
  stem: string;
}

interface QuickReportDialogProps {
  target: QuickReportQuestionTarget | null;
  onClose: () => void;
  onSubmitted: (notice: string) => void;
  onError?: (msg: string) => void;
}

export function QuickReportDialog({
  target,
  onClose,
  onSubmitted,
  onError,
}: QuickReportDialogProps) {
  const { t } = useI18n();
  const [selectedChip, setSelectedChip] = useState<QuickReportChipKey | null>(null);
  const [reasonKey, setReasonKey] = useState<string>('reasonWrongAnswer');
  const [details, setDetails] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (target) {
      setSelectedChip(null);
      setReasonKey('reasonWrongAnswer');
      setDetails('');
    }
  }, [target]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    setSubmitting(true);
    try {
      const chipMeta = selectedChip
        ? QUICK_REPORT_REASON_CHIPS.find((c) => c.key === selectedChip)
        : null;
      const reasonText = chipMeta
        ? `[${chipMeta.reasonTag}] ${t(`report.${chipMeta.key}`)}`
        : t(`report.${reasonKey}`);
      await apiFetch('/api/reports', {
        method: 'POST',
        body: JSON.stringify({
          entityType: 'question',
          entityId: target.id,
          reason: reasonText,
          details: details.trim(),
        }),
      });
      onSubmitted(t('report.submittedNotice'));
      onClose();
    } catch (err) {
      onError?.(
        err instanceof ApiClientError ? err.message : t('common.errorGeneric')
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent title={t('report.dialogTitle')}>
        {target ? (
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-xs">
              <p className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                {target.moduleCode} · {target.questionType}
              </p>
              <div className="mt-1 line-clamp-2">
                <RichMathText content={target.stem} className="text-xs" />
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-[var(--ph-text)]">
                {t('report.quickReasonsLabel')}
              </p>
              <div
                className="flex flex-wrap gap-2"
                data-testid="quick-report-chips"
              >
                {QUICK_REPORT_REASON_CHIPS.map((chip) => {
                  const active = selectedChip === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      data-testid={`report-chip-${chip.reasonTag}`}
                      aria-pressed={active}
                      onClick={() =>
                        setSelectedChip((prev) =>
                          prev === chip.key ? null : chip.key
                        )
                      }
                      className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-white'
                          : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface)] text-[var(--ph-text)] hover:border-[var(--ph-primary)]'
                      }`}
                    >
                      {t(`report.${chip.key}`)}
                    </button>
                  );
                })}
              </div>
            </div>

            {!selectedChip ? (
              <div>
                <label htmlFor="quick-report-reason" className="block text-xs font-medium mb-1">
                  {t('report.reasonLabel')}
                </label>
                <SelectField
                  id="quick-report-reason"
                  value={reasonKey}
                  onChange={(e) => setReasonKey(e.target.value)}
                >
                  <option value="reasonWrongAnswer">{t('report.reasonWrongAnswer')}</option>
                  <option value="reasonTypo">{t('report.reasonTypo')}</option>
                  <option value="reasonOutdated">{t('report.reasonOutdated')}</option>
                  <option value="reasonExplanation">{t('report.reasonExplanation')}</option>
                  <option value="reasonOther">{t('report.reasonOther')}</option>
                </SelectField>
              </div>
            ) : null}

            <div>
              <label htmlFor="quick-report-details" className="block text-xs font-medium mb-1">
                {t('report.detailsLabel')}
              </label>
              <TextArea
                id="quick-report-details"
                rows={3}
                value={details}
                onChange={(e) => setDetails(e.target.value)}
                placeholder={t('report.detailsPlaceholder')}
                maxLength={1500}
              />
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={onClose}
                disabled={submitting}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                data-testid="quick-report-submit-btn"
                disabled={submitting}
              >
                <Flag className="w-3.5 h-3.5" />
                <span>{submitting ? t('common.loading') : t('report.submitBtn')}</span>
              </Button>
            </div>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
