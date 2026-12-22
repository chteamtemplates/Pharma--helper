import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowRight,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Info,
  RotateCcw,
  Target,
} from 'lucide-react';
import { Button } from './ui/button';
import { SelectField } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import {
  formatActiveDaysAndExams,
  formatDistinctQuestionsAndAttempts,
  formatDistinctVsTotal,
  formatDueFlashcardsCount,
  formatFinishedExamsSummary,
  formatOpenMistakesCount,
  formatWrongTimesCount,
} from '../lib/i18nFormatters';
import {
  apiFetch,
  ApiClientError,
  getBrowserTimeZone,
  type ModuleReadinessItem,
  type ReadinessBand,
  type StudentAnalyticsData,
} from '../lib/api';

interface AnalyticsWorkspaceProps {
  defaultYear: number;
  userPreferredTimezone?: string | null;
  onPracticeTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
  onOpenRevision: () => void;
}

function formatDurationSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  const mins = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (mins >= 60) {
    const hrs = Math.floor(mins / 60);
    const remMins = mins % 60;
    return `${hrs}h ${String(remMins).padStart(2, '0')}m`;
  }
  if (mins > 0) return `${mins}m ${String(remSec).padStart(2, '0')}s`;
  return `${remSec}s`;
}

function formatPercent(val: number | null | undefined, emptyLabel = '—'): string {
  if (val === null || val === undefined || Number.isNaN(val)) return emptyLabel;
  return `${Math.round(val * 10) / 10}%`;
}

function bandStyles(band: ReadinessBand): {
  text: string;
  bg: string;
  border: string;
  bar: string;
} {
  switch (band) {
    case 'ready':
      return {
        text: 'text-[var(--ph-success)]',
        bg: 'bg-[var(--ph-success-soft)]',
        border: 'border-[var(--ph-success)]/40',
        bar: 'bg-[var(--ph-success)]',
      };
    case 'developing':
      return {
        text: 'text-[var(--ph-accent)]',
        bg: 'bg-[var(--ph-accent-soft)]',
        border: 'border-[var(--ph-accent)]/40',
        bar: 'bg-[var(--ph-accent)]',
      };
    case 'needs_work':
      return {
        text: 'text-[var(--ph-danger)]',
        bg: 'bg-[var(--ph-danger-soft)]',
        border: 'border-[var(--ph-danger)]/40',
        bar: 'bg-[var(--ph-danger)]',
      };
    case 'no_content':
    default:
      return {
        text: 'text-[var(--ph-text-muted)]',
        bg: 'bg-[var(--ph-surface-subtle)]',
        border: 'border-[var(--ph-border)]',
        bar: 'bg-[var(--ph-border-strong)]',
      };
  }
}

export function AnalyticsWorkspace({
  defaultYear,
  userPreferredTimezone,
  onPracticeTarget,
  onOpenRevision,
}: AnalyticsWorkspaceProps) {
  const { locale, dir, t } = useI18n();
  const ActionArrow = dir === 'rtl' ? ArrowLeft : ArrowRight;

  const [tab, setTab] = useState<'overview' | 'readiness' | 'exams' | 'weaknesses'>('overview');
  const [windowDays, setWindowDays] = useState<number>(30);
  const [yearFilter, setYearFilter] = useState<string>(String(defaultYear));
  const [expandedModules, setExpandedModules] = useState<Record<string, boolean>>({});
  const [data, setData] = useState<StudentAnalyticsData | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const effectiveTz = useMemo(() => {
    return userPreferredTimezone?.trim() || getBrowserTimeZone();
  }, [userPreferredTimezone]);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      params.set('days', String(windowDays));
      if (effectiveTz) {
        params.set('tz', effectiveTz);
      }
      const res = await apiFetch<{ analytics: StudentAnalyticsData }>(
        `/api/analytics/student?${params.toString()}`
      );
      setData(res.analytics);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to load analytics');
    } finally {
      setLoading(false);
    }
  }, [effectiveTz, windowDays]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  function bandLabel(band: ReadinessBand): string {
    switch (band) {
      case 'ready':
        return t('analytics.bandReady');
      case 'developing':
        return t('analytics.bandDeveloping');
      case 'needs_work':
        return t('analytics.bandNeedsWork');
      case 'no_content':
      default:
        return t('analytics.bandNoContent');
    }
  }

  function toggleModuleExpand(moduleId: string) {
    setExpandedModules((prev) => ({ ...prev, [moduleId]: !prev[moduleId] }));
  }

  const filteredReadiness = useMemo(() => {
    if (!data) return [];
    const list =
      yearFilter === 'all'
        ? data.moduleReadiness
        : data.moduleReadiness.filter((m) => m.studyYear === Number(yearFilter));
    // Put modules with published content first, then no_content
    return [...list].sort((a, b) => {
      if ((a.band === 'no_content') !== (b.band === 'no_content')) {
        return a.band === 'no_content' ? 1 : -1;
      }
      return (b.distinctPublishedAnswered || 0) - (a.distinctPublishedAnswered || 0);
    });
  }, [data, yearFilter]);

  const filteredChapterMastery = useMemo(() => {
    if (!data) return [];
    if (yearFilter === 'all') return data.chapterMastery;
    const modIds = new Set(
      data.moduleReadiness.filter((m) => m.studyYear === Number(yearFilter)).map((m) => m.moduleId)
    );
    return data.chapterMastery.filter((c) => modIds.has(c.moduleId));
  }, [data, yearFilter]);

  const dailyHasActivity = useMemo(() => {
    if (!data) return false;
    return data.scoreTrends.dailySeries.some(
      (d) => d.questionsAnswered > 0 || d.flashcardsReviewed > 0
    );
  }, [data]);

  return (
    <div className="space-y-6">
      <section className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6">
        <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-balance">
              {t('analytics.title')}
            </h1>
            <p className="text-sm text-[var(--ph-text-muted)] max-w-3xl">
              {t('analytics.subtitle')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {data ? (
              <div className="px-3 py-1.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs text-[var(--ph-text-muted)] font-mono-tabular whitespace-nowrap">
                {t('analytics.timezoneLabel')}: <span className="text-[var(--ph-text)] font-medium">{data.timezone.iana}</span>{' '}
                ({data.timezone.source === 'profile' ? t('analytics.timezoneSourceProfile') : t('analytics.timezoneSourceBrowser')})
              </div>
            ) : null}

            <div className="inline-flex items-center gap-1 p-1 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]">
              {[7, 14, 30, 90].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setWindowDays(d)}
                  className={`px-2.5 py-1 text-xs font-medium rounded-md tabular-nums whitespace-nowrap cursor-pointer transition-colors ${
                    windowDays === d
                      ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {t('analytics.windowDays', { days: d })}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {loading && !data ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
          {t('common.loading')}
        </div>
      ) : null}

      {data ? (
        <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
          <TabsList>
            <TabsTrigger value="overview">{t('analytics.tabOverview')}</TabsTrigger>
            <TabsTrigger value="readiness">{t('analytics.tabReadiness')}</TabsTrigger>
            <TabsTrigger value="exams">{t('analytics.tabExams')}</TabsTrigger>
            <TabsTrigger value="weaknesses">{t('analytics.tabWeaknesses')}</TabsTrigger>
          </TabsList>

          {/* ================================================================
              TAB 1: OVERVIEW & TRENDS
              ================================================================ */}
          <TabsContent value="overview" className="mt-6 space-y-6">
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                  {t('analytics.overallAccuracy')}
                </p>
                <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                  {formatPercent(data.overview.overallAccuracyPercent, '—')}
                </p>
                <p className="text-xs text-[var(--ph-text-subtle)]">
                  {t('analytics.overallAccuracySub')}
                </p>
              </div>

              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                  {t('analytics.fullCreditRate')}
                </p>
                <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {formatPercent(data.overview.fullCreditRatePercent, '—')}
                </p>
                <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                  {t('analytics.fullCreditRateSub', {
                    full: data.overview.fullCreditCount,
                    partial: data.overview.partialCreditCount,
                    zero: data.overview.zeroCreditCount,
                  })}
                </p>
              </div>

              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                  {t('analytics.totalAnswered')}
                </p>
                <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {data.overview.totalAnswerAttempts}
                </p>
                <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                  {formatDistinctQuestionsAndAttempts(
                    data.overview.distinctQuestionsAnswered,
                    data.overview.totalAnswerAttempts,
                    locale
                  )}
                </p>
              </div>

              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                  {t('analytics.examMeanScore')}
                </p>
                <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                  {formatPercent(data.overview.examSummary.meanScorePercent, '—')}
                </p>
                <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                  {data.overview.examSummary.finishedExamsCount > 0
                    ? formatFinishedExamsSummary(
                        data.overview.examSummary.finishedExamsCount,
                        Math.round((data.overview.examSummary.bestScorePercent ?? 0) * 10) / 10,
                        locale
                      )
                    : t('analytics.noDataYet')}
                </p>
              </div>

              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('analytics.todayProgress')}
                  </p>
                  <span className="text-xs font-mono-tabular text-[var(--ph-primary)]">
                    {data.overview.todayProgress.localDate}
                  </span>
                </div>
                <div className="flex items-baseline gap-2.5">
                  <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-text)]">
                    <span dir="ltr" className="inline-block">
                      {data.overview.todayProgress.totalActions}{' '}
                      <span className="text-xl font-normal text-[var(--ph-text-subtle)]">
                        / {data.overview.todayProgress.dailyTarget}
                      </span>
                    </span>
                  </p>
                  <span className="text-xs font-medium font-mono-tabular text-[var(--ph-text-subtle)]">
                    {data.overview.todayProgress.progressPercent}%
                  </span>
                </div>
                <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                  {t('analytics.todayProgressSub', {
                    questions: data.overview.todayProgress.questionsAnswered,
                    cards: data.overview.todayProgress.flashcardsReviewed,
                    target: data.overview.todayProgress.dailyTarget,
                  })}
                </p>
              </div>

              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('analytics.weeklyProgress')}
                  </p>
                  <span
                    className={`text-xs font-mono-tabular ${
                      data.overview.retentionSummary.currentStreakDays > 0
                        ? 'text-[var(--ph-success)]'
                        : 'text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {t('analytics.streakDays', {
                      count: data.overview.retentionSummary.currentStreakDays,
                    })}
                  </span>
                </div>
                <p className="text-3xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {data.overview.weeklyProgress.questionsAnswered +
                    data.overview.weeklyProgress.flashcardsReviewed}
                </p>
                <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                  {formatActiveDaysAndExams(
                    data.overview.weeklyProgress.activeDaysCount,
                    data.overview.weeklyProgress.examsCompleted,
                    locale
                  )}
                </p>
              </div>
            </section>

            {/* Daily Activity & Accuracy Trend Chart */}
            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <BarChart3 className="w-4 h-4 text-[var(--ph-primary)]" />
                  <span>{t('analytics.dailyChartTitle', { days: data.scoreTrends.windowDays })}</span>
                </h2>
                <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--ph-text-muted)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[var(--ph-primary)] inline-block" />
                    {t('analytics.legendQuestions')}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[var(--ph-accent)] inline-block" />
                    {t('analytics.legendCards')}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-0.5 bg-[var(--ph-success)] inline-block" />
                    {t('analytics.legendAccuracy')}
                  </span>
                </div>
              </div>

              {!dailyHasActivity ? (
                <p className="py-8 text-center text-sm text-[var(--ph-text-muted)]">
                  {t('analytics.dailyChartEmpty')}
                </p>
              ) : (
                <DailyActivityChart series={data.scoreTrends.dailySeries} />
              )}
            </section>

            {/* Weekly ISO Monday-Sunday Table */}
            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--ph-border)]">
                <h2 className="text-base font-semibold">{t('analytics.weeklyTableTitle')}</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colWeek')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colActiveDays')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colQuestions')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colFlashcards')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colAccuracy')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colExams')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...data.scoreTrends.weeklySeries].reverse().map((wk) => (
                      <tr
                        key={wk.isoWeek}
                        className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/40"
                      >
                        <td className="py-2.5 px-4 font-mono-tabular whitespace-nowrap">
                          <span className="font-medium text-[var(--ph-text)]">{wk.isoWeek}</span>
                          <span className="ms-2 text-xs text-[var(--ph-text-subtle)]">
                            ({wk.weekStartDate} → {wk.weekEndDate})
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono-tabular">{wk.activeDaysCount}/7</td>
                        <td className="py-2.5 px-4 font-mono-tabular">{wk.questionsAnswered}</td>
                        <td className="py-2.5 px-4 font-mono-tabular">{wk.flashcardsReviewed}</td>
                        <td className="py-2.5 px-4 font-mono-tabular">
                          {formatPercent(wk.accuracyPercent)}
                        </td>
                        <td className="py-2.5 px-4 font-mono-tabular">
                          {wk.examsCount > 0
                            ? `${wk.examsCount} (${formatPercent(wk.examMeanScorePercent)})`
                            : '0'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </TabsContent>

          {/* ================================================================
              TAB 2: MODULE READINESS & CHAPTER MASTERY
              ================================================================ */}
          <TabsContent value="readiness" className="mt-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold">{t('analytics.moduleReadinessTitle')}</h2>
                <p className="text-xs text-[var(--ph-text-muted)] max-w-3xl">
                  {t('analytics.moduleReadinessDesc')}
                </p>
              </div>
              <div className="w-full sm:w-52 shrink-0">
                <SelectField
                  aria-label={t('analytics.filterStudyYear')}
                  value={yearFilter}
                  onChange={(e) => setYearFilter(e.target.value)}
                >
                  <option value="all">{t('analytics.allYears')}</option>
                  {[1, 2, 3, 4, 5, 6].map((y) => (
                    <option key={y} value={y}>
                      {t('auth.yearOption', { year: y })}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredReadiness.map((mod) => (
                <ModuleReadinessCard
                  key={mod.moduleId}
                  mod={mod}
                  locale={locale}
                  expanded={Boolean(expandedModules[mod.moduleId])}
                  onToggle={() => toggleModuleExpand(mod.moduleId)}
                  bandLabel={bandLabel(mod.band)}
                  t={t}
                />
              ))}
            </div>

            {/* Chapter Mastery Table (Beta(1,1)) */}
            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--ph-border)] space-y-1">
                <h2 className="text-base font-semibold">{t('analytics.chapterMasteryTitle')}</h2>
                <p className="text-xs text-[var(--ph-text-muted)]">
                  {t('analytics.chapterMasteryDesc')}
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colModule')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colChapter')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colMastery')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colSample')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colBreakdown')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colTrend')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredChapterMastery.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-8 px-4 text-center text-sm text-[var(--ph-text-muted)]"
                        >
                          {t('analytics.noDataYet')}
                        </td>
                      </tr>
                    ) : (
                      filteredChapterMastery.map((ch) => (
                        <tr
                          key={ch.chapterId}
                          className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/40"
                        >
                          <td className="py-3 px-4 font-mono-tabular text-xs font-semibold text-[var(--ph-primary)] whitespace-nowrap">
                            {ch.moduleCode}
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium text-[var(--ph-text)]">
                              {locale === 'ar' ? ch.chapterTitleAr : ch.chapterTitleFr}
                            </div>
                            {!ch.isEvaluated ? (
                              <span className="text-xs text-[var(--ph-text-subtle)]">
                                {t('analytics.notEvaluated')}
                              </span>
                            ) : ch.lowConfidence ? (
                              <span className="text-xs text-[var(--ph-accent)]">
                                {t('analytics.lowConfidenceChapter', {
                                  threshold: ch.confidenceThreshold,
                                })}
                              </span>
                            ) : null}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                            {ch.isEvaluated ? (
                              <span className="font-semibold">{ch.posteriorMasteryPercent}%</span>
                            ) : (
                              <span className="text-[var(--ph-text-muted)]">
                                {t('analytics.notEvaluated')} (50% prior)
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                            {ch.distinctQuestionsAnswered}/{ch.publishedQuestionsCount} ·{' '}
                            {ch.totalAnswerAttempts}
                          </td>
                          <td className="py-3 px-4 font-mono-tabular whitespace-nowrap text-xs">
                            <span className="text-[var(--ph-success)]">{ch.fullCreditCount}</span>
                            {' / '}
                            <span className="text-[var(--ph-accent)]">{ch.partialCreditCount}</span>
                            {' / '}
                            <span className="text-[var(--ph-danger)]">{ch.incorrectCount}</span>
                          </td>
                          <td className="py-3 px-4 font-mono-tabular whitespace-nowrap text-xs">
                            {ch.recentTrendDeltaPercent === null ? (
                              <span className="text-[var(--ph-text-subtle)]">—</span>
                            ) : ch.recentTrendDeltaPercent > 0 ? (
                              <span className="text-[var(--ph-success)]">
                                +{ch.recentTrendDeltaPercent}%
                              </span>
                            ) : ch.recentTrendDeltaPercent < 0 ? (
                              <span className="text-[var(--ph-danger)]">
                                {ch.recentTrendDeltaPercent}%
                              </span>
                            ) : (
                              <span>0%</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </TabsContent>

          {/* ================================================================
              TAB 3: EXAM PERFORMANCE
              ================================================================ */}
          <TabsContent value="exams" className="mt-6 space-y-6">
            <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('analytics.examMeanScore')}</p>
                <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                  {formatPercent(data.overview.examSummary.meanScorePercent)}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('analytics.examAnsweredAcc')}</p>
                <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {formatPercent(data.overview.examSummary.answeredItemsAccuracyPercent)}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('analytics.examTotalTime')}</p>
                <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {formatDurationSeconds(data.overview.examSummary.totalTimeSpentSeconds)}
                </p>
              </div>
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1">
                <p className="text-xs text-[var(--ph-text-muted)]">{t('analytics.examAvgTime')}</p>
                <p className="text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
                  {data.overview.examSummary.avgTimeSpentSeconds !== null
                    ? formatDurationSeconds(data.overview.examSummary.avgTimeSpentSeconds)
                    : '—'}
                </p>
              </div>
            </section>

            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--ph-primary)]" />
                <span>{t('analytics.examTimelineTitle')}</span>
              </h2>
              {data.scoreTrends.examTimeline.length === 0 ? (
                <p className="py-8 text-center text-sm text-[var(--ph-text-muted)]">
                  {t('analytics.examNoTimeline')}
                </p>
              ) : (
                <ExamTimelineChart timeline={data.scoreTrends.examTimeline} />
              )}
            </section>

            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
              <div className="px-5 py-4 border-b border-[var(--ph-border)]">
                <h2 className="text-base font-semibold">{t('analytics.examAttemptsTable')}</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colExamTitle')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colDate')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colScore')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colDelta')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colDuration')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('analytics.colAnsweredRatio')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.examPerformance.attempts.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="py-8 px-4 text-center text-sm text-[var(--ph-text-muted)]"
                        >
                          {t('analytics.examNoTimeline')}
                        </td>
                      </tr>
                    ) : (
                      data.examPerformance.attempts.map((ex) => {
                        const delta = ex.deltaFromPreviousSameModulePercent ?? ex.deltaFromPreviousPercent;
                        return (
                          <tr
                            key={ex.attemptId}
                            className="border-b border-[var(--ph-border)] last:border-b-0 hover:bg-[var(--ph-surface-subtle)]/40"
                          >
                            <td className="py-3 px-4">
                              <div className="font-medium text-[var(--ph-text)]">
                                {locale === 'ar' ? ex.titleAr : ex.titleFr}
                              </div>
                              <div className="text-xs text-[var(--ph-text-subtle)]">
                                {ex.moduleCode ? `${ex.moduleCode} · ` : ''}
                                {ex.scoringMode} · {ex.status}
                              </div>
                            </td>
                            <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                              {ex.localDate}
                            </td>
                            <td className="py-3 px-4 font-mono-tabular font-semibold whitespace-nowrap">
                              {ex.scorePercent}%
                            </td>
                            <td className="py-3 px-4 font-mono-tabular whitespace-nowrap text-xs">
                              {delta === null ? (
                                <span className="text-[var(--ph-text-subtle)]">
                                  {t('analytics.trendBaseline')}
                                </span>
                              ) : delta > 0.5 ? (
                                <span className="inline-flex items-center gap-0.5 text-[var(--ph-success)]">
                                  <ArrowUpRight className="w-3.5 h-3.5" />
                                  {t('analytics.trendImproved', { delta })}
                                </span>
                              ) : delta < -0.5 ? (
                                <span className="inline-flex items-center gap-0.5 text-[var(--ph-danger)]">
                                  <ArrowDownRight className="w-3.5 h-3.5" />
                                  {t('analytics.trendRegressed', { delta })}
                                </span>
                              ) : (
                                <span className="text-[var(--ph-text-muted)]">
                                  {t('analytics.trendSteady')}
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                              <span className="inline-flex items-center gap-1">
                                <Clock className="w-3.5 h-3.5 text-[var(--ph-text-subtle)]" />
                                {formatDurationSeconds(ex.timeSpentSeconds)}
                              </span>
                            </td>
                            <td className="py-3 px-4 font-mono-tabular whitespace-nowrap">
                              {ex.answeredCount}/{ex.totalQuestions} ({ex.correctCount}✓)
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>

            {data.examPerformance.chapterPerformance.length > 0 ? (
              <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden">
                <div className="px-5 py-4 border-b border-[var(--ph-border)]">
                  <h2 className="text-base font-semibold">{t('analytics.examChapterBreakdown')}</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm text-start border-collapse">
                    <thead>
                      <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                        <th className="py-3 px-4 font-semibold text-start">{t('analytics.colModule')}</th>
                        <th className="py-3 px-4 font-semibold text-start">{t('analytics.colChapter')}</th>
                        <th className="py-3 px-4 font-semibold text-start">{t('analytics.colAnsweredRatio')}</th>
                        <th className="py-3 px-4 font-semibold text-start">{t('analytics.colAccuracy')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.examPerformance.chapterPerformance.map((cp, idx) => (
                        <tr
                          key={`${cp.chapterId ?? 'unassigned'}-${idx}`}
                          className="border-b border-[var(--ph-border)] last:border-b-0"
                        >
                          <td className="py-2.5 px-4 font-mono-tabular text-xs font-semibold text-[var(--ph-primary)]">
                            {cp.moduleCode ?? '—'}
                          </td>
                          <td className="py-2.5 px-4">
                            {cp.isVirtualUnassigned
                              ? t('analytics.unassignedQuestions')
                              : locale === 'ar'
                                ? cp.chapterTitleAr
                                : cp.chapterTitleFr}
                          </td>
                          <td className="py-2.5 px-4 font-mono-tabular">
                            {cp.answeredCount}/{cp.totalQuestions} ({cp.correctCount}✓)
                          </td>
                          <td className="py-2.5 px-4 font-mono-tabular font-semibold">
                            {cp.accuracyPercent}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            ) : null}
          </TabsContent>

          {/* ================================================================
              TAB 4: WEAKNESS ANALYSIS & TRANSPARENT METHODOLOGY
              ================================================================ */}
          <TabsContent value="weaknesses" className="mt-6 space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Weakest Chapters */}
              <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <Target className="w-4 h-4 text-[var(--ph-danger)]" />
                  <span>{t('analytics.weakestChaptersTitle')}</span>
                </h2>
                {data.weaknessAnalysis.weakestChapters.length === 0 ? (
                  <p className="text-sm text-[var(--ph-text-muted)]">
                    {t('analytics.weakestChaptersEmpty')}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {data.weaknessAnalysis.weakestChapters.map((ch) => (
                      <div
                        key={ch.chapterId}
                        className="rounded-lg border border-[var(--ph-border)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                              {ch.moduleCode}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-tabular">
                              {ch.distinctQuestionsAnswered} distinct ({ch.totalAnswerAttempts} att.)
                            </span>
                            {ch.lowConfidence ? (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[var(--ph-accent)]">
                                  {t('analytics.lowConfidenceChapter', {
                                    threshold: data.methodology.chapterConfidenceThreshold,
                                  })}
                                </span>
                              </>
                            ) : null}
                          </div>
                          <p className="text-sm font-medium text-[var(--ph-text)]">
                            {locale === 'ar' ? ch.chapterTitleAr : ch.chapterTitleFr}
                          </p>
                          <p className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                            Beta(1,1): {ch.posteriorMasteryPercent}% · {ch.openMistakesCount} open
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            onPracticeTarget({
                              studyYear: ch.studyYear,
                              moduleId: ch.moduleId,
                              chapterId: ch.chapterId,
                              filter: ch.openMistakesCount > 0 ? 'incorrect' : 'all',
                            })
                          }
                        >
                          <span>{t('analytics.actionPracticeChapter')}</span>
                          <ActionArrow className="w-3.5 h-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Evidence-based Revision Targets */}
              <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                <h2 className="text-base font-semibold flex items-center gap-2">
                  <RotateCcw className="w-4 h-4 text-[var(--ph-primary)]" />
                  <span>{t('analytics.revisionTopicsTitle')}</span>
                </h2>
                {data.weaknessAnalysis.topicsNeedingRevision.length === 0 ? (
                  <p className="text-sm text-[var(--ph-text-muted)]">
                    {t('analytics.revisionTopicsEmpty')}
                  </p>
                ) : (
                  <div className="space-y-3">
                    {data.weaknessAnalysis.topicsNeedingRevision.map((topic, idx) => {
                      const reasonText =
                        topic.reasonCode === 'low_mastery'
                          ? t('analytics.reasonLowMastery')
                          : topic.reasonCode === 'open_mistakes'
                            ? formatOpenMistakesCount(topic.openMistakesCount, locale)
                            : topic.reasonCode === 'due_flashcards'
                              ? formatDueFlashcardsCount(topic.dueFlashcardsCount, locale)
                              : t('analytics.reasonLowReadiness');
                      return (
                        <div
                          key={`${topic.moduleId}-${topic.chapterId ?? 'mod'}-${idx}`}
                          className="rounded-lg border border-[var(--ph-border)] p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-1 min-w-0">
                            <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                              <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                                {topic.moduleCode}
                              </span>
                              <span aria-hidden="true">·</span>
                              <span className="text-[var(--ph-accent)]">{reasonText}</span>
                            </div>
                            <p className="text-sm font-medium text-[var(--ph-text)]">
                              {topic.chapterId
                                ? locale === 'ar'
                                  ? topic.chapterTitleAr
                                  : topic.chapterTitleFr
                                : locale === 'ar'
                                  ? topic.moduleTitleAr
                                  : topic.moduleTitleFr}
                            </p>
                          </div>
                          {topic.recommendedAction === 'revise_queue' ? (
                            <Button variant="outline" size="sm" onClick={onOpenRevision}>
                              <span>{t('analytics.actionOpenRevision')}</span>
                              <ActionArrow className="w-3.5 h-3.5" />
                            </Button>
                          ) : (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                onPracticeTarget({
                                  studyYear: topic.studyYear,
                                  moduleId: topic.moduleId,
                                  chapterId: topic.chapterId,
                                  filter:
                                    topic.recommendedAction === 'practice_incorrect'
                                      ? 'incorrect'
                                      : 'all',
                                })
                              }
                            >
                              <span>
                                {topic.recommendedAction === 'practice_incorrect'
                                  ? t('analytics.actionPracticeIncorrect')
                                  : t('analytics.actionPracticeChapter')}
                              </span>
                              <ActionArrow className="w-3.5 h-3.5" />
                            </Button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>

            {/* Most Frequently Missed Questions */}
            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <h2 className="text-base font-semibold flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-[var(--ph-accent)]" />
                <span>{t('analytics.frequentlyMissedTitle')}</span>
              </h2>
              {data.weaknessAnalysis.mostFrequentlyMissedQuestions.length === 0 ? (
                <p className="text-sm text-[var(--ph-text-muted)]">
                  {t('analytics.frequentlyMissedEmpty')}
                </p>
              ) : (
                <div className="space-y-3">
                  {data.weaknessAnalysis.mostFrequentlyMissedQuestions.map((q) => (
                    <div
                      key={q.questionId}
                      className="rounded-lg border border-[var(--ph-border)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {q.moduleCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{q.questionType}</span>
                          <span aria-hidden="true">·</span>
                          <span className="text-[var(--ph-danger)] font-mono-tabular">
                            {formatWrongTimesCount(q.wrongCount, locale)}
                          </span>
                          {q.missRatePercent !== null ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                {t('analytics.missRate', { rate: q.missRatePercent })}
                              </span>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span>{q.mistakeStatus}</span>
                        </div>
                        <p className="text-sm text-[var(--ph-text)] line-clamp-2">{q.stem}</p>
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          onPracticeTarget({
                            studyYear: q.studyYear,
                            moduleId: q.moduleId,
                            chapterId: q.chapterId,
                            filter: 'incorrect',
                          })
                        }
                      >
                        <BookOpen className="w-3.5 h-3.5" />
                        <span>{t('analytics.actionPracticeIncorrect')}</span>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>

            {/* Transparent Methodology & Limitations */}
            <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-5 space-y-2">
              <h2 className="text-sm font-semibold flex items-center gap-2">
                <Info className="w-4 h-4 text-[var(--ph-primary)]" />
                <span>{t('analytics.methodologyTitle')}</span>
              </h2>
              <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                {t('analytics.methodologyPrior', {
                  nCh: data.methodology.chapterConfidenceThreshold,
                  nMod: data.methodology.moduleConfidenceThreshold,
                })}
              </p>
              <ul className="list-disc ps-5 space-y-1 text-xs text-[var(--ph-text-muted)]">
                {data.methodology.limitations.map((lim, idx) => (
                  <li key={idx}>{lim}</li>
                ))}
              </ul>
            </section>
          </TabsContent>
        </Tabs>
      ) : null}
    </div>
  );
}

function ModuleReadinessCard({
  mod,
  locale,
  expanded,
  onToggle,
  bandLabel,
  t,
}: {
  mod: ModuleReadinessItem;
  locale: 'fr' | 'ar' | 'en';
  expanded: boolean;
  onToggle: () => void;
  bandLabel: string;
  t: (key: string, vars?: Record<string, string | number>) => string;
}) {
  const styles = bandStyles(mod.band);
  const title = locale === 'ar' ? mod.moduleTitleAr : mod.moduleTitleFr;

  return (
    <article className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
              {mod.moduleCode}
            </span>
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {t('common.year')} {mod.studyYear}
            </span>
            <span aria-hidden="true">·</span>
            <span className={`font-medium ${styles.text}`}>{bandLabel}</span>
          </div>
          <h3 className="text-base font-semibold text-[var(--ph-text)]">{title}</h3>
        </div>

        <div className="text-end shrink-0">
          <p className={`text-2xl font-bold font-mono-tabular ${styles.text}`}>
            {mod.readinessPercent !== null ? `${mod.readinessPercent}%` : '—'}
          </p>
          <p className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
            {formatDistinctVsTotal(
              mod.distinctPublishedAnswered,
              mod.totalPublishedQuestions,
              mod.totalAnswerAttempts,
              locale
            )}
          </p>
        </div>
      </div>

      {/* Progress bar */}
      <div className="h-2 rounded-sm bg-[var(--ph-surface-subtle)] overflow-hidden">
        <div
          className={`h-full transition-all ${styles.bar}`}
          style={{ width: `${mod.readinessPercent ?? 0}%` }}
        />
      </div>

      {/* Confidence / fallback notices */}
      {mod.band !== 'no_content' && mod.lowConfidence ? (
        <p className="text-xs text-[var(--ph-accent)] flex items-center gap-1.5">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>{t('analytics.lowConfidenceModule', { threshold: mod.confidenceThreshold })}</span>
        </p>
      ) : null}
      {mod.usedModuleLevelFallback && mod.band !== 'no_content' ? (
        <p className="text-xs text-[var(--ph-text-muted)]">{t('analytics.moduleFallbackNote')}</p>
      ) : null}

      {/* Component breakdown */}
      {mod.band !== 'no_content' ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 pt-2 border-t border-[var(--ph-border)] text-xs">
          <div>
            <p className="text-[var(--ph-text-subtle)]">
              {t('analytics.componentMastery', {
                weight: Math.round(mod.weightsApplied.masteryPercent * 10) / 10,
              })}
            </p>
            <p className="font-mono-tabular font-semibold text-[var(--ph-text)] mt-0.5">
              {mod.chapterMasteryPercent}%
            </p>
          </div>
          <div>
            <p className="text-[var(--ph-text-subtle)]">
              {t('analytics.componentCoverage', {
                weight: Math.round(mod.weightsApplied.coveragePercent * 10) / 10,
              })}
            </p>
            <p className="font-mono-tabular font-semibold text-[var(--ph-text)] mt-0.5">
              {mod.questionCoveragePercent}%
            </p>
          </div>
          {mod.hasExamData ? (
            <div>
              <p className="text-[var(--ph-text-subtle)]">
                {t('analytics.componentExam', { weight: mod.weightsApplied.examPercent })}
              </p>
              <p className="font-mono-tabular font-semibold text-[var(--ph-text)] mt-0.5">
                {formatPercent(mod.examPerformancePercent)}
              </p>
            </div>
          ) : null}
        </div>
      ) : null}

      {mod.buckets.length > 0 ? (
        <div className="pt-1">
          <button
            type="button"
            onClick={onToggle}
            className="inline-flex items-center gap-1 text-xs font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
          >
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span>{expanded ? t('analytics.hideBreakdown') : t('analytics.showBreakdown')}</span>
          </button>

          {expanded ? (
            <div className="mt-3 space-y-2 border-t border-[var(--ph-border)] pt-3">
              {mod.buckets.map((b, i) => (
                <div
                  key={`${b.chapterId ?? 'unassigned'}-${i}`}
                  className="flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <span className="text-[var(--ph-text)] font-medium">
                      {b.isVirtualUnassigned
                        ? t('analytics.unassignedQuestions')
                        : locale === 'ar'
                          ? b.chapterTitleAr
                          : b.chapterTitleFr}
                    </span>
                    <span className="ms-2 font-mono-tabular text-[var(--ph-text-subtle)]">
                      ({b.distinctPublishedAnswered}/{b.publishedQuestionsCount})
                    </span>
                  </div>
                  <div className="font-mono-tabular shrink-0">
                    {b.isEvaluated ? (
                      <span className="text-[var(--ph-text)] font-semibold">
                        {b.readinessContributionPercent}%
                      </span>
                    ) : (
                      <span className="text-[var(--ph-text-subtle)]">
                        {t('analytics.notEvaluated')} (0%)
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function DailyActivityChart({
  series,
}: {
  series: StudentAnalyticsData['scoreTrends']['dailySeries'];
}) {
  const width = 760;
  const height = 220;
  const padL = 36;
  const padR = 36;
  const padT = 18;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const maxActivity = Math.max(
    4,
    ...series.map((d) => d.questionsAnswered + d.flashcardsReviewed)
  );
  const stepX = innerW / Math.max(1, series.length);
  const barW = Math.max(3, Math.min(18, stepX * 0.65));

  const accuracyPoints: Array<{ x: number; y: number; date: string; acc: number }> = [];
  series.forEach((d, idx) => {
    if (d.accuracyPercent !== null) {
      const cx = padL + idx * stepX + stepX / 2;
      const cy = padT + innerH - (d.accuracyPercent / 100) * innerH;
      accuracyPoints.push({ x: cx, y: cy, date: d.date, acc: d.accuracyPercent });
    }
  });

  const linePath =
    accuracyPoints.length > 0
      ? accuracyPoints
          .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
          .join(' ')
      : '';

  const labelStep = series.length > 45 ? 14 : series.length > 20 ? 5 : 2;

  return (
    <div dir="ltr" className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[520px] h-52"
        role="img"
        aria-label="Daily activity and accuracy chart"
      >
        {[0, 25, 50, 75, 100].map((pct) => {
          const y = padT + innerH - (pct / 100) * innerH;
          return (
            <g key={pct}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--ph-border)"
                strokeDasharray="3 3"
              />
              <text
                x={width - padR + 4}
                y={y + 3}
                fontSize="10"
                fill="var(--ph-text-subtle)"
                fontFamily="IBM Plex Mono, monospace"
              >
                {pct}%
              </text>
            </g>
          );
        })}

        {series.map((d, idx) => {
          const x = padL + idx * stepX + (stepX - barW) / 2;
          const qH = (d.questionsAnswered / maxActivity) * innerH;
          const cH = (d.flashcardsReviewed / maxActivity) * innerH;
          const qY = padT + innerH - qH;
          const cY = qY - cH;
          return (
            <g key={d.date}>
              <title>
                {`${d.date}: ${d.questionsAnswered} Q, ${d.flashcardsReviewed} cards${
                  d.accuracyPercent !== null ? `, ${d.accuracyPercent}%` : ''
                }`}
              </title>
              {d.questionsAnswered > 0 ? (
                <rect
                  x={x}
                  y={qY}
                  width={barW}
                  height={Math.max(1.5, qH)}
                  fill="var(--ph-primary)"
                  opacity={0.85}
                  rx={1.5}
                />
              ) : null}
              {d.flashcardsReviewed > 0 ? (
                <rect
                  x={x}
                  y={cY}
                  width={barW}
                  height={Math.max(1.5, cH)}
                  fill="var(--ph-accent)"
                  opacity={0.85}
                  rx={1.5}
                />
              ) : null}
              {idx % labelStep === 0 || idx === series.length - 1 ? (
                <text
                  x={x + barW / 2}
                  y={height - 8}
                  textAnchor="middle"
                  fontSize="9.5"
                  fill="var(--ph-text-subtle)"
                  fontFamily="IBM Plex Mono, monospace"
                >
                  {d.date.slice(5)}
                </text>
              ) : null}
            </g>
          );
        })}

        {linePath ? (
          <path
            d={linePath}
            fill="none"
            stroke="var(--ph-success)"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {accuracyPoints.map((p) => (
          <circle
            key={p.date}
            cx={p.x}
            cy={p.y}
            r="3.2"
            fill="var(--ph-success)"
            stroke="var(--ph-surface)"
            strokeWidth="1.2"
          >
            <title>{`${p.date}: ${p.acc}%`}</title>
          </circle>
        ))}
      </svg>
    </div>
  );
}

function ExamTimelineChart({
  timeline,
}: {
  timeline: StudentAnalyticsData['scoreTrends']['examTimeline'];
}) {
  const width = 760;
  const height = 200;
  const padL = 38;
  const padR = 24;
  const padT = 18;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const points = timeline.map((ex, idx) => {
    const x =
      timeline.length === 1
        ? padL + innerW / 2
        : padL + (idx / (timeline.length - 1)) * innerW;
    const y = padT + innerH - (ex.scorePercent / 100) * innerH;
    return { ...ex, x, y };
  });

  const pathD = points
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');

  return (
    <div dir="ltr" className="w-full overflow-x-auto">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full min-w-[480px] h-48"
        role="img"
        aria-label="Exam score progression chart"
      >
        {[0, 25, 50, 75, 100].map((pct) => {
          const y = padT + innerH - (pct / 100) * innerH;
          return (
            <g key={pct}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="var(--ph-border)"
                strokeDasharray="3 3"
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize="10"
                fill="var(--ph-text-subtle)"
                fontFamily="IBM Plex Mono, monospace"
              >
                {pct}%
              </text>
            </g>
          );
        })}

        {points.length > 1 ? (
          <path
            d={pathD}
            fill="none"
            stroke="var(--ph-primary)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : null}

        {points.map((p) => (
          <g key={p.attemptId}>
            <circle
              cx={p.x}
              cy={p.y}
              r="4.5"
              fill="var(--ph-primary)"
              stroke="var(--ph-surface)"
              strokeWidth="1.5"
            >
              <title>{`${p.localDate}: ${p.titleFr} — ${p.scorePercent}%`}</title>
            </circle>
            <text
              x={p.x}
              y={p.y - 9}
              textAnchor="middle"
              fontSize="10"
              fontWeight="600"
              fill="var(--ph-text)"
              fontFamily="IBM Plex Mono, monospace"
            >
              {p.scorePercent}%
            </text>
            <text
              x={p.x}
              y={height - 8}
              textAnchor="middle"
              fontSize="9.5"
              fill="var(--ph-text-subtle)"
              fontFamily="IBM Plex Mono, monospace"
            >
              {p.localDate.slice(5)}
            </text>
          </g>
        ))}
      </svg>
    </div>
  );
}
