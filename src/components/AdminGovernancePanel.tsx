import React, { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, BookOpen, FileText, Flag, Layers, ShieldCheck } from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type ContentGovernanceData } from '../lib/api';

interface AdminGovernancePanelProps {
  onNavigateTab: (tab: string) => void;
}

export function AdminGovernancePanel({ onNavigateTab }: AdminGovernancePanelProps) {
  const { locale, t } = useI18n();
  const [data, setData] = useState<ContentGovernanceData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadGovernance = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ governance: ContentGovernanceData }>('/api/staff/governance');
      setData(res.governance);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load governance summary');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGovernance();
  }, [loadGovernance]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
        {t('common.loading')}
      </div>
    );
  }

  if (errorMsg) {
    return (
      <div
        role="alert"
        className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
      >
        {errorMsg}
      </div>
    );
  }

  if (!data) return null;

  const totalPending =
    data.pendingModeration.inReviewQuestions +
    data.pendingModeration.flaggedQuestions +
    data.pendingModeration.openReports +
    data.pendingModeration.inReviewReports +
    data.pendingModeration.pendingIngestionItems;

  return (
    <div className="space-y-6">
      {/* Top 4 KPI summary cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
            <span>{t('admin.govPendingTitle')}</span>
            <Flag className="w-4 h-4 text-[var(--ph-accent)]" />
          </div>
          <p className="text-2xl font-bold font-mono-tabular">{totalPending}</p>
          <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
            {data.pendingModeration.inReviewQuestions} {t('admin.statusInReview')} ·{' '}
            {data.pendingModeration.flaggedQuestions} {t('admin.statusFlagged')} ·{' '}
            {data.pendingModeration.openReports + data.pendingModeration.inReviewReports}{' '}
            {t('admin.tabReports')}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
            <span>{t('admin.govQuestionsTitle')}</span>
            <BookOpen className="w-4 h-4 text-[var(--ph-primary)]" />
          </div>
          <p className="text-2xl font-bold font-mono-tabular">{data.questionsByStatus.published}</p>
          <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
            / {data.questionsByStatus.total} · QCM {data.questionsByStatus.qcmCount} · QCS{' '}
            {data.questionsByStatus.qcsCount}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
            <span>{t('admin.govDocsTitle')}</span>
            <FileText className="w-4 h-4 text-[var(--ph-primary)]" />
          </div>
          <p className="text-2xl font-bold font-mono-tabular">
            {data.documentsAndProvenance.totalDocuments}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
            {t('admin.govDocsApprovedSources', {
              approved: data.documentsAndProvenance.approvedSources,
              total: data.documentsAndProvenance.totalSources,
            })}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
            <span>{t('admin.govSeparationTitle')}</span>
            <Layers className="w-4 h-4 text-[var(--ph-success)]" />
          </div>
          <p className="text-2xl font-bold font-mono-tabular">
            {data.contentSeparation.officialDecksCount} / {data.contentSeparation.officialFlashcardsCount}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
            {t('admin.govPersonalDecksSummary', {
              decks: data.contentSeparation.personalDecksCount,
              cards: data.contentSeparation.personalFlashcardsCount,
            })}
          </p>
        </div>
      </div>

      {/* Quick cross-links + Question status & Exam breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">{t('admin.govQuestionsTitle')}</h2>
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('moderator')}>
              <span>{t('admin.govOpenReviewQueue')}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
            {(
              [
                ['draft', t('admin.statusDraft'), data.questionsByStatus.draft],
                ['in_review', t('admin.statusInReview'), data.questionsByStatus.in_review],
                ['published', t('admin.statusPublished'), data.questionsByStatus.published],
                ['flagged', t('admin.statusFlagged'), data.questionsByStatus.flagged],
                ['retired', t('admin.statusRetired'), data.questionsByStatus.retired],
              ] as Array<[string, string, number]>
            ).map(([key, label, count]) => (
              <div
                key={key}
                className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 space-y-1"
              >
                <p className="text-[var(--ph-text-muted)] text-[11px] leading-snug">{label}</p>
                <p className="text-base font-bold font-mono-tabular">{count}</p>
              </div>
            ))}
          </div>

          <div className="pt-2 border-t border-[var(--ph-border)] flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--ph-text-muted)]">
            <span className="tabular-nums">
              {t('admin.govExamsSummary', {
                pubSets: data.exams.publishedExamSets,
                draftSets: data.exams.draftExamSets,
                pubTpl: data.exams.publishedTemplates,
              })}
            </span>
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('reports')}>
              <span>{t('admin.govOpenReports')}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        </section>

        <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[var(--ph-primary)]" />
                <span>{t('admin.govSeparationTitle')}</span>
              </h2>
              <p className="text-xs text-[var(--ph-text-muted)] mt-0.5">
                {t('admin.govOfficialDecksNote')}
              </p>
            </div>
            <Button variant="outline" size="sm" onClick={() => onNavigateTab('officialDecks')}>
              <span>{t('admin.govOpenOfficialDecks')}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          </div>

          {data.officialDecks.length === 0 ? (
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.govNoOfficialDecks')}</p>
          ) : (
            <div className="space-y-2 max-h-48 overflow-y-auto">
              {data.officialDecks.map((deck) => (
                <div
                  key={deck.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-[var(--ph-border)] px-3 py-2 text-xs"
                >
                  <div className="min-w-0">
                    <p className="font-medium truncate">
                      {locale === 'ar' ? deck.titleAr : deck.titleFr}
                    </p>
                    <p className="text-[var(--ph-text-subtle)] font-mono-tabular">
                      {deck.moduleCode ?? 'GENERAL'}
                    </p>
                  </div>
                  <span className="font-mono-tabular font-semibold shrink-0">
                    {deck.cardCount}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Documents & Provenance table */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">{t('admin.govRecentDocs')}</h2>
          <div className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
            {Object.entries(data.documentsAndProvenance.byLicense)
              .filter(([, count]) => count > 0)
              .map(([license, count]) => `${license}: ${count}`)
              .join(' · ')}
          </div>
        </div>

        {data.documentsAndProvenance.recentDocuments.length === 0 ? (
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.govNoDocuments')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-start border-collapse">
              <thead>
                <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
                  <th className="py-2.5 px-3 font-semibold text-start">{t('admin.titleFr')}</th>
                  <th className="py-2.5 px-3 font-semibold text-start">{t('admin.sourceNameLabel')}</th>
                  <th className="py-2.5 px-3 font-semibold text-start">{t('admin.licenseLabel')}</th>
                  <th className="py-2.5 px-3 font-semibold text-start">{t('admin.colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {data.documentsAndProvenance.recentDocuments.map((doc) => (
                  <tr
                    key={doc.id}
                    className="border-b border-[var(--ph-border)] last:border-b-0"
                  >
                    <td className="py-2.5 px-3 font-medium">
                      {doc.title}
                      {doc.moduleCode ? (
                        <span className="ms-2 font-mono-tabular text-[var(--ph-primary)]">
                          ({doc.moduleCode})
                        </span>
                      ) : null}
                    </td>
                    <td className="py-2.5 px-3 text-[var(--ph-text-muted)]">
                      {doc.sourceName ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono-tabular">{doc.licenseStatus}</td>
                    <td className="py-2.5 px-3 font-mono-tabular">{doc.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
