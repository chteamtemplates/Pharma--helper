import React, { useEffect, useState } from 'react';
import { Compass, Lightbulb, Loader2, Sparkles } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError } from '../lib/api';
import { Dialog, DialogContent } from './ui/dialog';
import type { PublishLanguage, PublishSummaryPayload } from './StudioPublishModal';

interface ChapterSummaryResponse {
  summary: {
    resourceId: string;
    resourceTitle: string;
    language: PublishLanguage;
    title: string;
    summaryMarkdown: string;
    payload: PublishSummaryPayload | null;
    updatedAt: string;
  } | null;
}

interface ChapterSummaryModalProps {
  resourceId: string | null;
  resourceTitle: string;
  onClose: () => void;
}

function langLabel(lang: PublishLanguage): string {
  return lang === 'mix' ? 'Mix' : lang.toUpperCase();
}

export function ChapterSummaryModal({
  resourceId,
  resourceTitle,
  onClose,
}: ChapterSummaryModalProps) {
  const { t } = useI18n();
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [data, setData] = useState<ChapterSummaryResponse['summary']>(null);

  useEffect(() => {
    if (!resourceId) {
      setData(null);
      setErrorMsg(null);
      return;
    }
    let active = true;
    setLoading(true);
    setErrorMsg(null);
    apiFetch<ChapterSummaryResponse>(
      `/api/revision/resources/${encodeURIComponent(resourceId)}/summary`
    )
      .then((res) => {
        if (!active) return;
        setData(res.summary);
      })
      .catch((err) => {
        if (!active) return;
        setErrorMsg(
          err instanceof ApiClientError ? err.message : t('studioPublish.loadSummaryError')
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [resourceId, t]);

  const isRtl = data ? data.language === 'ar' || data.language === 'mix' : false;

  return (
    <Dialog
      open={Boolean(resourceId)}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        title={resourceTitle || t('studioPublish.summaryModalFallbackTitle')}
        className="max-w-3xl"
      >
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--ph-text-muted)]">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--ph-primary-text)]" />
            <span>{t('studioPublish.loadingSummary')}</span>
          </div>
        ) : errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
          >
            {errorMsg}
          </div>
        ) : !data ? (
          <div className="rounded-lg border border-dashed border-[var(--ph-border)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
            {t('studioPublish.noPublishedSummaryYet')}
          </div>
        ) : (
          <article dir={isRtl ? 'rtl' : 'ltr'} className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--ph-border)]">
              <div className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ph-primary-text)]">
                <Sparkles className="h-3.5 w-3.5" />
                <span>{t('studioPublish.officialSummaryBadge')}</span>
              </div>
              <span
                dir="ltr"
                className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-2 py-0.5 text-[11px] font-semibold text-[var(--ph-text-muted)]"
              >
                {langLabel(data.language)}
              </span>
            </div>

            {data.payload ? (
              <>
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 sm:p-5 space-y-2.5">
                  <h3 className="text-lg font-bold tracking-tight text-[var(--ph-text)] leading-snug">
                    {data.payload.hookTitle}
                  </h3>
                  <p className="text-sm leading-relaxed text-[var(--ph-text-muted)] whitespace-pre-wrap">
                    {data.payload.storyIntro}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]/70 p-4 flex items-start gap-3">
                  <Compass className="h-5 w-5 shrink-0 mt-0.5 text-[var(--ph-primary-text)]" />
                  <div className="space-y-1 min-w-0">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary-text)]">
                      {t('studioPublish.summaryBigPicture')}
                    </h4>
                    <p className="text-sm leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap">
                      {data.payload.bigPicture}
                    </p>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 space-y-3">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-muted)]">
                    {t('studioPublish.summaryKeyTakeaways')}
                  </h4>
                  <ul className="space-y-2.5">
                    {data.payload.keyTakeaways.map((point, idx) => (
                      <li key={idx} className="flex items-start gap-2.5 text-sm text-[var(--ph-text)]">
                        <span
                          dir="ltr"
                          className="inline-flex h-5 w-5 shrink-0 mt-0.5 items-center justify-center rounded bg-[var(--ph-primary-soft)] text-[11px] font-semibold text-[var(--ph-primary-text)] tabular-nums"
                        >
                          {idx + 1}
                        </span>
                        <span className="leading-relaxed min-w-0">{point}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 flex items-start gap-3">
                  <Lightbulb className="h-5 w-5 shrink-0 mt-0.5 text-emerald-500" />
                  <div className="space-y-1 min-w-0">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                      {t('studioPublish.summaryWhyItMatters')}
                    </h4>
                    <p className="text-sm leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap">
                      {data.payload.whyItMatters}
                    </p>
                  </div>
                </div>
              </>
            ) : (
              /* Safe plain-React markdown line fallback (never dangerouslySetInnerHTML) */
              <div className="space-y-2.5 text-sm text-[var(--ph-text)]">
                {data.summaryMarkdown.split(/\r?\n/).map((line, i) => {
                  const trimmed = line.trim();
                  if (!trimmed) return null;
                  if (trimmed.startsWith('## ')) {
                    return (
                      <h3 key={i} className="text-base font-bold text-[var(--ph-text)] pt-1">
                        {trimmed.slice(3)}
                      </h3>
                    );
                  }
                  if (trimmed.startsWith('### ')) {
                    return (
                      <h4 key={i} className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary-text)] pt-2">
                        {trimmed.slice(4)}
                      </h4>
                    );
                  }
                  return (
                    <p key={i} className="leading-relaxed text-[var(--ph-text-muted)]">
                      {trimmed}
                    </p>
                  );
                })}
              </div>
            )}
          </article>
        )}
      </DialogContent>
    </Dialog>
  );
}
