import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, ShieldCheck, Users } from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type AdminAnalyticsData } from '../lib/api';

export function AdminAnalyticsTab() {
  const { locale, t } = useI18n();
  const [data, setData] = useState<AdminAnalyticsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ analytics: AdminAnalyticsData }>('/api/admin/analytics');
      setData(res.analytics);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : 'Unable to load platform analytics'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (loading && !data) {
    return (
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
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

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
        <h2 className="text-base font-semibold flex items-center gap-2">
          <ShieldCheck className="w-4 h-4 text-[var(--ph-primary)]" />
          <span>{t('adminAnalytics.title')}</span>
        </h2>
        <p className="text-sm text-[var(--ph-text-muted)]">{t('adminAnalytics.subtitle')}</p>
      </div>

      {/* Aggregate KPI Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('adminAnalytics.totalStudents')}</p>
          <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
            {data.students.totalRegisteredStudents}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
            {t('adminAnalytics.activeStudents')}: {data.students.activeStudentsLast7Days} /{' '}
            {data.students.activeStudentsLast30Days}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('adminAnalytics.publishedQuestions')}
          </p>
          <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
            {data.questionsByStatus.published} / {data.questionsByStatus.total}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
            QCS: {data.questionsByStatus.qcsCount} · QCM: {data.questionsByStatus.qcmCount}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('adminAnalytics.meanPlatformAccuracy')}
          </p>
          <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-success)]">
            {data.aggregateQuestionPerformance.overallMeanAccuracyPercent !== null
              ? `${data.aggregateQuestionPerformance.overallMeanAccuracyPercent}%`
              : '—'}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
            {data.aggregateQuestionPerformance.overallFullCreditRatePercent !== null
              ? t('adminAnalytics.meanPlatformFullCredit', {
                  rate: data.aggregateQuestionPerformance.overallFullCreditRatePercent,
                })
              : `${data.aggregateQuestionPerformance.totalAnswerEvents} events`}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('adminAnalytics.meanExamScore', {
              count: data.aggregateQuestionPerformance.finishedExamsCount,
            })}
          </p>
          <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
            {data.aggregateQuestionPerformance.meanExamScorePercent !== null
              ? `${data.aggregateQuestionPerformance.meanExamScorePercent}%`
              : '—'}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('adminAnalytics.totalCardReviews')}
          </p>
          <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
            {data.aggregateQuestionPerformance.totalFlashcardReviews}
          </p>
        </div>

        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
          <p className="text-xs text-[var(--ph-text-muted)]">
            {t('adminAnalytics.questionsStatusTitle')}
          </p>
          <p className="text-xs font-mono-tabular text-[var(--ph-text)] pt-1 leading-relaxed">
            {t('admin.statusDraft')}: {data.questionsByStatus.draft} · {t('admin.statusInReview')}:{' '}
            {data.questionsByStatus.in_review} · {t('admin.statusFlagged')}:{' '}
            {data.questionsByStatus.flagged} · {t('admin.statusRetired')}:{' '}
            {data.questionsByStatus.retired}
          </p>
        </div>
      </div>

      {/* Cohort by Study Year */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <Users className="w-4 h-4 text-[var(--ph-primary)]" />
          <span>{t('adminAnalytics.studentsByYearTitle')}</span>
        </h3>
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
          {data.students.byStudyYear.map((yr) => (
            <div
              key={yr.studyYear}
              className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-center"
            >
              <p className="text-xs text-[var(--ph-text-muted)]">
                {t('common.year')} {yr.studyYear}
              </p>
              <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-text)]">
                {yr.count}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Most Practiced Modules */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--ph-border)]">
          <h3 className="text-sm font-semibold flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[var(--ph-primary)]" />
            <span>{t('adminAnalytics.mostPracticedModulesTitle')}</span>
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-start border-collapse">
            <thead>
              <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                <th className="py-3 px-4 font-semibold text-start">{t('analytics.colModule')}</th>
                <th className="py-3 px-4 font-semibold text-start">{t('common.year')}</th>
                <th className="py-3 px-4 font-semibold text-start">{t('adminAnalytics.colPublished')}</th>
                <th className="py-3 px-4 font-semibold text-start">{t('adminAnalytics.colAttempts')}</th>
                <th className="py-3 px-4 font-semibold text-start">{t('adminAnalytics.colLearners')}</th>
                <th className="py-3 px-4 font-semibold text-start">{t('analytics.colAccuracy')}</th>
              </tr>
            </thead>
            <tbody>
              {data.mostPracticedModules.map((m) => (
                <tr
                  key={m.moduleId}
                  className="border-b border-[var(--ph-border)] last:border-b-0"
                >
                  <td className="py-2.5 px-4">
                    <span className="font-mono-tabular text-xs font-semibold text-[var(--ph-primary)] me-2">
                      {m.moduleCode}
                    </span>
                    <span>{locale === 'ar' ? m.titleAr : m.titleFr}</span>
                  </td>
                  <td className="py-2.5 px-4 font-mono-tabular">{m.studyYear}</td>
                  <td className="py-2.5 px-4 font-mono-tabular">{m.publishedQuestionsCount}</td>
                  <td className="py-2.5 px-4 font-mono-tabular">{m.totalAttempts}</td>
                  <td className="py-2.5 px-4 font-mono-tabular">{m.distinctLearners}</td>
                  <td className="py-2.5 px-4 font-mono-tabular">
                    {m.meanAccuracyPercent !== null ? `${m.meanAccuracyPercent}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Hardest Published Questions */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
        <h3 className="text-sm font-semibold">{t('adminAnalytics.hardestQuestionsTitle')}</h3>
        {data.aggregateQuestionPerformance.hardestPublishedQuestions.length === 0 ? (
          <p className="text-sm text-[var(--ph-text-muted)]">
            {t('adminAnalytics.hardestQuestionsEmpty')}
          </p>
        ) : (
          <div className="space-y-2.5">
            {data.aggregateQuestionPerformance.hardestPublishedQuestions.map((hq) => (
              <div
                key={hq.questionId}
                className="rounded-lg border border-[var(--ph-border)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-1 min-w-0">
                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                      {hq.moduleCode}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>{hq.questionType}</span>
                    <span aria-hidden="true">·</span>
                    <span>Diff {hq.difficulty}/5</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{hq.attemptsCount} ans.</span>
                  </div>
                  <p className="text-sm text-[var(--ph-text)] line-clamp-2">{hq.stem}</p>
                </div>
                <div className="text-end shrink-0 font-mono-tabular">
                  <p className="text-base font-bold text-[var(--ph-danger)]">
                    {hq.meanAccuracyPercent}%
                  </p>
                  <p className="text-xs text-[var(--ph-text-subtle)]">
                    {hq.fullCreditRatePercent}% full
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Content Review Activity (last 14 days) */}
      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
        <div className="px-5 py-4 border-b border-[var(--ph-border)] flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{t('adminAnalytics.reviewActivityTitle')}</h3>
          <span className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
            {t('adminAnalytics.openReportsLabel', {
              open: data.contentReviewActivity.openReportsCount,
              resolved: data.contentReviewActivity.resolvedReportsCount,
            })}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs text-start border-collapse">
            <thead>
              <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)]">
                <th className="py-2.5 px-4 font-semibold text-start">{t('analytics.colDate')}</th>
                <th className="py-2.5 px-4 font-semibold text-start">{t('adminAnalytics.colPublished')}</th>
                <th className="py-2.5 px-4 font-semibold text-start">{t('adminAnalytics.colReviewed')}</th>
                <th className="py-2.5 px-4 font-semibold text-start">{t('adminAnalytics.colFlagged')}</th>
                <th className="py-2.5 px-4 font-semibold text-start">{t('adminAnalytics.colImported')}</th>
              </tr>
            </thead>
            <tbody>
              {[...data.contentReviewActivity.dailySeriesLast14Days].reverse().map((row) => (
                <tr key={row.date} className="border-b border-[var(--ph-border)] last:border-b-0">
                  <td className="py-2 px-4 font-mono-tabular">{row.date}</td>
                  <td className="py-2 px-4 font-mono-tabular text-[var(--ph-success)]">
                    {row.publishedCount}
                  </td>
                  <td className="py-2 px-4 font-mono-tabular">{row.reviewedCount}</td>
                  <td className="py-2 px-4 font-mono-tabular text-[var(--ph-danger)]">
                    {row.flaggedOrRetiredCount}
                  </td>
                  <td className="py-2 px-4 font-mono-tabular">{row.importedCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
