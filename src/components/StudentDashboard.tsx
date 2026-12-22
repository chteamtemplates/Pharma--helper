import React, { useEffect, useMemo, useState } from 'react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  getBrowserTimeZone,
  type ApiUser,
  type ExamAttemptSummary,
  type LearningDashboardData,
  type ModuleItem,
  type ModuleReadinessItem,
  type StudentAnalyticsData,
  type UniversityItem,
} from '../lib/api';
import { type AppRoute } from './AppShell';
import { formatDurationClock } from './ExamSimulatorWorkspace';
import {
  formatModuleSemesterLabel,
  getModuleDisplayTitle,
  matchesModuleSemesterFilter,
} from '../lib/curriculumDisplay';
import {
  formatChapterCount,
  formatHeroActivitySubtitle,
  formatQuestionBankProgress,
  formatStreakCount,
  formatYearBankSummary,
  formatYearPharmacyLabel,
  formatYearTabLabel,
  getWeekdayInitials,
} from '../lib/i18nFormatters';
import {
  EmptyStateEmblem,
  getModuleIcon,
  IconArrowRight,
  IconCheck,
  IconExams,
  IconFlame,
  IconLayers,
  IconPlay,
  IconPractice,
  IconRevise,
  IconTarget,
  IconTrendingUp,
} from './icons/DuotoneIcons';

interface StudentDashboardProps {
  user: ApiUser;
  universities: UniversityItem[];
  modules: ModuleItem[];
  activeExamAttempt?: ExamAttemptSummary | null;
  onNavigate: (route: AppRoute, opts?: { libraryTab?: 'drive' | 'curriculum' }) => void;
  onOpenPracticeTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
  onOpenExamTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
  }) => void;
}

const DAILY_GOAL_OPTIONS = [15, 20, 30] as const;
const DAILY_GOAL_STORAGE_KEY = 'ph_daily_goal';

function readStoredDailyGoal(): number {
  if (typeof window === 'undefined') return 20;
  const raw = Number(window.localStorage.getItem(DAILY_GOAL_STORAGE_KEY));
  return DAILY_GOAL_OPTIONS.includes(raw as (typeof DAILY_GOAL_OPTIONS)[number]) ? raw : 20;
}

export function StudentDashboard({
  user,
  universities,
  modules,
  activeExamAttempt,
  onNavigate,
  onOpenPracticeTarget,
  onOpenExamTarget,
}: StudentDashboardProps) {
  const { locale, dir, t } = useI18n();
  const [dailyGoal, setDailyGoal] = useState<number>(readStoredDailyGoal);
  const [semesterFilter, setSemesterFilter] = useState<'all' | '1' | '2'>('all');
  const [statsLoading, setStatsLoading] = useState(true);
  const [dashboard, setDashboard] = useState<LearningDashboardData | null>(null);
  const [analytics, setAnalytics] = useState<StudentAnalyticsData | null>(null);

  // Always default active curriculum view to Year 2 (populated dataset), never jumping to empty Year 6
  const defaultActiveYear = useMemo(() => {
    if (modules.some((m) => m.studyYear === 2)) return 2;
    const populated = [2, 1, 3, 4, 5, 6].find((y) => modules.some((m) => m.studyYear === y));
    return populated ?? 2;
  }, [modules]);

  const [selectedYear, setSelectedYear] = useState<number>(2);

  useEffect(() => {
    setSelectedYear(defaultActiveYear);
  }, [defaultActiveYear]);

  useEffect(() => {
    let active = true;
    async function loadMetrics() {
      setStatsLoading(true);
      const tz = user.preferredTimezone?.trim() || getBrowserTimeZone();
      const params = new URLSearchParams({ days: '30' });
      if (tz) params.set('tz', tz);

      const [dashRes, analyticsRes] = await Promise.allSettled([
        apiFetch<{ dashboard: LearningDashboardData }>('/api/retention/dashboard'),
        apiFetch<{ analytics: StudentAnalyticsData }>(`/api/analytics/student?${params.toString()}`),
      ]);

      if (!active) return;
      if (dashRes.status === 'fulfilled') setDashboard(dashRes.value.dashboard);
      if (analyticsRes.status === 'fulfilled') setAnalytics(analyticsRes.value.analytics);
      setStatsLoading(false);
    }
    void loadMetrics();
    return () => {
      active = false;
    };
  }, [user.preferredTimezone, user.id]);

  function handleSelectDailyGoal(value: number) {
    setDailyGoal(value);
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(DAILY_GOAL_STORAGE_KEY, String(value));
    }
  }

  const userUniversity = useMemo(
    () => universities.find((u) => u.id === user.universityId) ?? null,
    [universities, user.universityId]
  );

  const yearModuleCounts = useMemo(() => {
    const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0 };
    for (const m of modules) {
      if (counts[m.studyYear] !== undefined) counts[m.studyYear] += 1;
    }
    return counts;
  }, [modules]);

  const selectedYearModules = useMemo(() => {
    return modules.filter((m) => {
      if (m.studyYear !== selectedYear) return false;
      if (user.universityId && m.universityId && m.universityId !== user.universityId) return false;
      return true;
    });
  }, [modules, selectedYear, user.universityId]);

  const visibleModules = useMemo(() => {
    return selectedYearModules.filter((m) => matchesModuleSemesterFilter(m, semesterFilter));
  }, [selectedYearModules, semesterFilter]);

  const readinessByModuleId = useMemo(() => {
    const map = new Map<string, ModuleReadinessItem>();
    for (const item of analytics?.moduleReadiness ?? []) {
      map.set(item.moduleId, item);
    }
    return map;
  }, [analytics]);

  // Real available content counts for the active year (never mocked)
  const yearBankStats = useMemo(() => {
    let publishedQuestions = 0;
    let totalChapters = 0;
    for (const m of selectedYearModules) {
      totalChapters += m.chapters.length;
      const r = readinessByModuleId.get(m.id);
      if (r && r.totalPublishedQuestions > 0) {
        publishedQuestions += r.totalPublishedQuestions;
      } else {
        for (const ch of m.chapters) {
          publishedQuestions += (ch as { questionCount?: number }).questionCount ?? 0;
        }
      }
    }
    return {
      publishedQuestions,
      activeModules: selectedYearModules.length,
      totalChapters,
    };
  }, [selectedYearModules, readinessByModuleId]);

  // Real Monday–Sunday week activity derived from scoreTrends.dailySeries
  const weekDays = useMemo(() => {
    const labels = getWeekdayInitials(locale);
    const todayLocal = analytics?.overview.todayProgress.localDate ?? new Date().toISOString().slice(0, 10);
    const startStr = analytics?.overview.weeklyProgress.weekStartDate;
    const baseDate = startStr
      ? new Date(`${startStr}T12:00:00Z`)
      : (() => {
          const d = new Date(`${todayLocal}T12:00:00Z`);
          const day = d.getUTCDay();
          const diffToMonday = day === 0 ? -6 : 1 - day;
          d.setUTCDate(d.getUTCDate() + diffToMonday);
          return d;
        })();

    const dailyMap = new Map<string, number>();
    for (const pt of analytics?.scoreTrends.dailySeries ?? []) {
      dailyMap.set(pt.date, (pt.questionsAnswered ?? 0) + (pt.flashcardsReviewed ?? 0));
    }

    return labels.map((label, idx) => {
      const d = new Date(baseDate.getTime());
      d.setUTCDate(baseDate.getUTCDate() + idx);
      const iso = d.toISOString().slice(0, 10);
      const count = dailyMap.get(iso) ?? 0;
      return {
        label,
        date: iso,
        active: count > 0,
        isToday: iso === todayLocal,
      };
    });
  }, [analytics, locale]);

  // Real accuracy sparkline points (empty when no graded days exist)
  const accuracySparkPoints = useMemo(() => {
    const pts = (analytics?.scoreTrends.dailySeries ?? [])
      .filter((pt) => pt.accuracyPercent !== null && pt.accuracyPercent !== undefined)
      .slice(-10)
      .map((pt) => Math.max(0, Math.min(100, pt.accuracyPercent ?? 0)));
    return pts;
  }, [analytics]);

  // Strict zero-state real metrics
  const answeredToday = dashboard?.questionsAnsweredToday ?? 0;
  const streakDays = dashboard?.currentStreakDays ?? analytics?.overview.retentionSummary.currentStreakDays ?? 0;
  const cardsDue = dashboard?.cardsDueToday ?? 0;
  const totalAttempts = analytics?.overview.totalAnswerAttempts ?? 0;
  const accuracyPercent =
    totalAttempts > 0 && analytics?.overview.overallAccuracyPercent !== null && analytics?.overview.overallAccuracyPercent !== undefined
      ? Math.round(analytics.overview.overallAccuracyPercent)
      : null;

  const goalProgress = Math.min(1, dailyGoal > 0 ? answeredToday / dailyGoal : 0);
  const goalReached = dailyGoal > 0 && answeredToday >= dailyGoal;
  const ringRadius = 34;
  const ringCircumference = 2 * Math.PI * ringRadius;
  const ringOffset = ringCircumference * (1 - goalProgress);

  const hasActiveMomentum = answeredToday > 0 || streakDays > 0;
  const hasAnyActivity = totalAttempts > 0 || hasActiveMomentum;
  const heroTitleKey = hasActiveMomentum
    ? 'home.heroTitleActive'
    : totalAttempts > 0
      ? 'home.heroTitleReturning'
      : 'home.heroTitleEmpty';
  const arrowFlip = dir === 'rtl' ? 'rotate-180' : '';
  const selectedYearLabel = formatYearPharmacyLabel(selectedYear, locale);
  const bankSummary = formatYearBankSummary(
    yearBankStats.publishedQuestions,
    yearBankStats.activeModules,
    yearBankStats.totalChapters,
    locale
  );
  const quickJumpModules = selectedYearModules.slice(0, 4);

  return (
    <div className="space-y-6">
      {/* Greeting row */}
      <header className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-[28px] font-semibold tracking-tight text-balance">
            {t('home.welcome', { name: user.fullName })}
          </h1>
          <p className="text-sm text-[var(--ph-text-muted)]">
            {selectedYearLabel}
            {userUniversity ? (
              <>
                <span className="mx-2 text-[var(--ph-text-subtle)]">·</span>
                <span>{locale === 'ar' ? userUniversity.nameAr : userUniversity.nameFr}</span>
              </>
            ) : null}
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('library', { libraryTab: 'curriculum' })}
          className="inline-flex items-center gap-1.5 self-start sm:self-auto text-xs font-medium text-[var(--ph-primary-text)] hover:underline cursor-pointer"
        >
          <span>{t('home.exploreAllYears')}</span>
          <IconArrowRight className={`h-3.5 w-3.5 ${arrowFlip}`} />
        </button>
      </header>

      {/* Active exam banner (only when real active attempt exists) */}
      {activeExamAttempt ? (
        <section className="rounded-[var(--ph-radius-card)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-5 py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <p className="text-sm font-medium text-[var(--ph-text)]">
            {t('home.resumeActiveExam', {
              title: locale === 'ar' ? activeExamAttempt.titleAr : activeExamAttempt.titleFr,
              remaining: formatDurationClock(activeExamAttempt.remainingSeconds),
            })}
          </p>
          <Button variant="primary" size="sm" onClick={() => onNavigate('exams')}>
            <IconPlay className="h-3.5 w-3.5" />
            <span>{t('home.resumeActiveExamBtn')}</span>
          </Button>
        </section>
      ) : null}

      {/* Bento Hero + Daily Goal Ring + Real KPI Tiles */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Featured Architectural Hero Card */}
        <article className="lg:col-span-7 ph-card ph-card-interactive ph-hero-surface relative overflow-hidden p-6 flex flex-col justify-between gap-6">
          <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />

          <div className="relative z-10 space-y-3">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-badge)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--ph-primary-text)]">
                <IconLayers className="h-3.5 w-3.5" />
                <span>{selectedYearLabel}</span>
              </span>
              {bankSummary ? (
                <span className="text-[11px] text-[var(--ph-text-subtle)] tabular-nums">
                  {bankSummary}
                </span>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-balance">
                {t(heroTitleKey)}
              </h2>
              <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed max-w-lg">
                {hasAnyActivity
                  ? formatHeroActivitySubtitle(answeredToday, cardsDue, locale)
                  : t('home.heroDescEmpty')}
              </p>
            </div>
          </div>

          <div className="relative z-10 space-y-4">
            <div className="flex flex-wrap items-center gap-2.5">
              <Button
                variant="primary"
                size="md"
                onClick={() => {
                  const firstMod = visibleModules[0];
                  if (firstMod) {
                    onOpenPracticeTarget({
                      studyYear: firstMod.studyYear,
                      moduleId: firstMod.id,
                      chapterId: null,
                      filter: 'all',
                    });
                  } else {
                    onNavigate('practice');
                  }
                }}
              >
                <IconPlay className="h-4 w-4" />
                <span>
                  {hasAnyActivity ? t('home.continueSession') : t('home.startFirstSession')}
                </span>
              </Button>
              <Button variant="outline" size="md" onClick={() => onNavigate('exams')}>
                <IconExams className="h-4 w-4" />
                <span>{t('nav.exams')}</span>
              </Button>
              <Button variant="outline" size="md" onClick={() => onNavigate('revise')}>
                <IconRevise className="h-4 w-4" />
                <span>{t('nav.revise')}</span>
              </Button>
            </div>

            {quickJumpModules.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--ph-border)]">
                <span className="text-[11px] font-medium text-[var(--ph-text-subtle)] me-0.5">
                  {t('home.quickJumpLabel')}
                </span>
                {quickJumpModules.map((mod) => {
                  const ModIcon = getModuleIcon(
                    `${mod.officialCode ?? ''} ${mod.code ?? ''} ${mod.titleFr ?? ''} ${mod.titleAr ?? ''}`
                  );
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() =>
                        onOpenPracticeTarget({
                          studyYear: mod.studyYear,
                          moduleId: mod.id,
                          chapterId: null,
                          filter: 'all',
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)]/80 px-2.5 py-1 text-[11px] font-medium text-[var(--ph-text-muted)] transition-colors duration-150 hover:border-[var(--ph-primary-border)] hover:bg-[var(--ph-primary-soft)] hover:text-[var(--ph-primary-text)] cursor-pointer max-w-[180px]"
                    >
                      <ModIcon className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{getModuleDisplayTitle(mod, locale)}</span>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        </article>

        {/* Daily Goal Ring Card with inline 15 / 20 / 30 selector */}
        <article className="lg:col-span-5 ph-card ph-card-interactive p-6 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-medium text-[var(--ph-text-muted)]">
              {t('home.dailyGoalTitle')}
            </p>
            <div
              className="inline-flex items-center rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5"
              role="group"
              aria-label={t('home.dailyGoalTitle')}
            >
              {DAILY_GOAL_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  onClick={() => handleSelectDailyGoal(opt)}
                  className={`rounded-[var(--ph-radius-badge)] px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors duration-150 cursor-pointer ${
                    dailyGoal === opt
                      ? 'bg-[var(--ph-primary)] text-white shadow-xs'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {opt}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-1 items-center justify-between gap-6 py-1">
            <div className="space-y-1.5">
              <p className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--ph-text)] leading-none">
                {statsLoading ? (
                  <span className="inline-block h-8 w-24 rounded-[var(--ph-radius-badge)] ph-skeleton align-middle" />
                ) : (
                  <span dir="ltr" className="inline-block">
                    {answeredToday}{' '}
                    <span className="text-xl font-normal text-[var(--ph-text-subtle)]">
                      / {dailyGoal}
                    </span>
                  </span>
                )}
              </p>
              <p className="text-xs text-[var(--ph-text-muted)]">
                {goalReached ? (
                  <span className="font-medium text-[var(--ph-success)]">
                    {t('home.dailyGoalReached')}
                  </span>
                ) : (
                  t('home.dailyGoalCaption')
                )}
              </p>
            </div>

            <div className="relative flex h-24 w-24 shrink-0 items-center justify-center">
              <svg viewBox="0 0 80 80" className="h-24 w-24 -rotate-90" aria-hidden="true">
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke="var(--ph-border)"
                  strokeWidth="6.5"
                />
                <circle
                  cx="40"
                  cy="40"
                  r={ringRadius}
                  fill="none"
                  stroke={goalReached ? 'var(--ph-success)' : 'var(--ph-primary)'}
                  strokeWidth="6.5"
                  strokeLinecap="round"
                  strokeDasharray={ringCircumference}
                  strokeDashoffset={ringOffset}
                  className="transition-[stroke-dashoffset,stroke] duration-[320ms] ph-ease"
                />
              </svg>
              <span className="absolute text-base font-semibold tabular-nums text-[var(--ph-text)]">
                {goalReached ? (
                  <IconCheck className="h-6 w-6 text-[var(--ph-success)]" />
                ) : (
                  `${Math.round(goalProgress * 100)}%`
                )}
              </span>
            </div>
          </div>
        </article>

        {/* 3 Real KPI Tiles with Purposeful Micro-Visuals */}
        <article className="lg:col-span-4 ph-card ph-card-interactive p-5 flex flex-col justify-between gap-3.5">
          <div className="flex items-center gap-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ph-radius-inner)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
              <IconFlame className="h-5 w-5" />
            </span>
            <div className="min-w-0">
              <p className="text-xs font-medium text-[var(--ph-text-muted)]">{t('home.streakTitle')}</p>
              <p className="mt-0.5 text-xl font-semibold tabular-nums text-[var(--ph-text)] leading-tight">
                {statsLoading ? (
                  <span className="inline-block h-6 w-16 rounded-[var(--ph-radius-badge)] ph-skeleton" />
                ) : (
                  formatStreakCount(streakDays, locale)
                )}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-7 gap-1.5" aria-label={t('home.streakTitle')}>
            {weekDays.map((day) => (
              <div
                key={day.date}
                title={day.date}
                className={`flex h-7 items-center justify-center rounded-[var(--ph-radius-badge)] border text-[10px] font-medium transition-colors ${
                  day.active
                    ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-white'
                    : day.isToday
                      ? 'border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text)]'
                      : 'border-[var(--ph-border)] bg-[var(--ph-surface-elevated)]/60 text-[var(--ph-text-subtle)]'
                }`}
              >
                {day.label}
              </div>
            ))}
          </div>
        </article>

        <article className="lg:col-span-4 ph-card ph-card-interactive p-5 flex flex-col justify-between gap-3.5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3.5 min-w-0">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ph-radius-inner)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                <IconTrendingUp className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">{t('home.accuracyTitle')}</p>
                <p className="mt-0.5 text-xl font-semibold tabular-nums text-[var(--ph-text)] leading-tight">
                  {statsLoading ? (
                    <span className="inline-block h-6 w-14 rounded-[var(--ph-radius-badge)] ph-skeleton" />
                  ) : accuracyPercent !== null ? (
                    `${accuracyPercent}%`
                  ) : (
                    '—'
                  )}
                </p>
              </div>
            </div>
            {accuracyPercent === null && !statsLoading ? (
              <span className="text-[11px] text-[var(--ph-text-subtle)] shrink-0">
                {t('home.accuracyEmpty')}
              </span>
            ) : null}
          </div>

          <AccuracySparkline points={accuracySparkPoints} />
        </article>

        <article className="lg:col-span-4 ph-card ph-card-interactive p-5 flex items-center gap-3.5">
          <span
            className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ph-radius-inner)] border ${
              cardsDue === 0 && !statsLoading
                ? 'border-[var(--ph-success)]/25 bg-[var(--ph-success-soft)] text-[var(--ph-success)]'
                : 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]'
            }`}
          >
            {cardsDue === 0 && !statsLoading ? (
              <IconCheck className="h-5 w-5" />
            ) : (
              <IconTarget className="h-5 w-5" />
            )}
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium text-[var(--ph-text-muted)]">{t('home.dueCardsTitle')}</p>
            <p className="mt-0.5 text-xl font-semibold tabular-nums text-[var(--ph-text)] leading-tight">
              {statsLoading ? (
                <span className="inline-block h-6 w-10 rounded-[var(--ph-radius-badge)] ph-skeleton" />
              ) : (
                cardsDue
              )}
            </p>
            {cardsDue === 0 && !statsLoading ? (
              <p className="text-[11px] text-[var(--ph-text-subtle)]">{t('home.dueCardsZero')}</p>
            ) : null}
          </div>
          {cardsDue > 0 ? (
            <Button variant="outline" size="sm" onClick={() => onNavigate('revise')}>
              {t('common.reviseAction')}
            </Button>
          ) : null}
        </article>
      </section>

      {/* Curriculum Year Selector (Year 2 active default, unpopulated years clearly marked Coming soon) */}
      <section className="space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label={t('home.studyYearSelector')}>
            {[1, 2, 3, 4, 5, 6].map((year) => {
              const populated = yearModuleCounts[year] > 0;
              const isSelected = selectedYear === year;
              return (
                <button
                  key={year}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setSelectedYear(year)}
                  className={`inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border px-3 py-1.5 text-xs font-medium transition-colors duration-150 cursor-pointer ${
                    isSelected
                      ? 'border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]'
                      : populated
                        ? 'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)] hover:text-[var(--ph-text)]'
                        : 'border-[var(--ph-border)] bg-transparent text-[var(--ph-text-subtle)] hover:border-[var(--ph-border-strong)]'
                  }`}
                >
                  <span className="tabular-nums">{formatYearTabLabel(year, locale)}</span>
                  {!populated ? (
                    <span className="rounded-[var(--ph-radius-badge)] bg-[var(--ph-surface-elevated)] px-1.5 py-0.5 text-[10px] font-normal text-[var(--ph-text-subtle)]">
                      {t('home.yearComingSoon')}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {yearModuleCounts[selectedYear] > 0 ? (
            <div className="inline-flex self-start rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] bg-[var(--ph-surface)] p-0.5 text-xs">
              {(['all', '1', '2'] as const).map((sem) => (
                <button
                  key={sem}
                  type="button"
                  onClick={() => setSemesterFilter(sem)}
                  className={`rounded-[var(--ph-radius-badge)] px-2.5 py-1 font-medium transition-colors cursor-pointer ${
                    semesterFilter === sem
                      ? 'bg-[var(--ph-surface-elevated)] text-[var(--ph-text)] border border-[var(--ph-border-strong)]'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] border border-transparent'
                  }`}
                >
                  {sem === 'all' ? t('common.allSemesters') : `S${sem}`}
                </button>
              ))}
            </div>
          ) : null}
        </div>

        {/* Module Mastery Grid */}
        {visibleModules.length === 0 ? (
          <div className="rounded-[var(--ph-radius-card)] border border-dashed border-[var(--ph-border-strong)] bg-[var(--ph-surface)] p-10 text-center space-y-3">
            <EmptyStateEmblem icon={IconLayers} />
            <div className="space-y-1">
              <p className="text-sm font-medium text-[var(--ph-text)]">
                {yearModuleCounts[selectedYear] === 0
                  ? `${formatYearTabLabel(selectedYear, locale)} · ${t('home.yearComingSoon')}`
                  : t('home.noModulesYet')}
              </p>
              <p className="text-xs text-[var(--ph-text-muted)]">
                {yearModuleCounts[selectedYear] === 0
                  ? t('home.yearComingSoonBody')
                  : t('home.noModulesYet')}
              </p>
            </div>
            {yearModuleCounts[2] > 0 && selectedYear !== 2 ? (
              <Button variant="outline" size="sm" onClick={() => setSelectedYear(2)}>
                {t('home.returnToYear2')}
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {visibleModules.map((mod) => {
              const Icon = getModuleIcon(
                `${mod.officialCode ?? ''} ${mod.code ?? ''} ${mod.titleFr ?? ''} ${mod.titleAr ?? ''}`
              );
              const readiness = readinessByModuleId.get(mod.id);
              const answeredCount = readiness?.distinctPublishedAnswered ?? 0;
              const totalCount = readiness?.totalPublishedQuestions ?? 0;
              const masteryPct =
                answeredCount > 0 && readiness?.readinessPercent !== null && readiness?.readinessPercent !== undefined
                  ? Math.round(readiness.readinessPercent)
                  : 0;
              const coveragePct =
                totalCount > 0 ? Math.min(100, Math.round((answeredCount / totalCount) * 100)) : 0;

              return (
                <article
                  key={mod.id}
                  className="group ph-card ph-card-interactive p-5 flex flex-col justify-between gap-4"
                >
                  <div className="space-y-3.5">
                    <div className="flex items-start justify-between gap-3">
                      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ph-radius-inner)] border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                        <Icon className="h-5 w-5" />
                      </span>
                      <span className="rounded-[var(--ph-radius-badge)] border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] px-2 py-0.5 text-[11px] font-medium text-[var(--ph-text-muted)]">
                        {formatModuleSemesterLabel(mod, t)}
                      </span>
                    </div>

                    <div className="space-y-1">
                      <h3 className="text-[15px] font-semibold leading-snug text-[var(--ph-text)]">
                        {getModuleDisplayTitle(mod, locale)}
                      </h3>
                      <p className="text-xs text-[var(--ph-text-subtle)] tabular-nums">
                        <span dir="ltr" translate="no" className="notranslate font-mono">
                          {mod.officialCode ?? mod.code}
                        </span>
                        <span className="mx-1.5">·</span>
                        <span>{formatChapterCount(mod.chapters.length, locale)}</span>
                      </p>
                    </div>

                    {/* Honest real mastery progress bar */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-[var(--ph-text-muted)]">{t('home.masteryLabel')}</span>
                        <span className="tabular-nums font-medium text-[var(--ph-text)]">
                          {answeredCount > 0 ? `${masteryPct}%` : '—'}
                        </span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ph-border)]">
                        <div
                          className="h-full rounded-full bg-[var(--ph-primary)] transition-[width] duration-[260ms] ph-ease"
                          style={{ width: `${answeredCount > 0 ? Math.max(masteryPct, coveragePct) : 0}%` }}
                        />
                      </div>
                      <p className="text-[11px] text-[var(--ph-text-subtle)] tabular-nums">
                        {totalCount > 0
                          ? formatQuestionBankProgress(answeredCount, totalCount, locale)
                          : t('home.emptyProgressHint')}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 pt-3 border-t border-[var(--ph-border)]">
                    <Button
                      variant="primary"
                      size="sm"
                      className="flex-1"
                      onClick={() =>
                        onOpenPracticeTarget({
                          studyYear: mod.studyYear,
                          moduleId: mod.id,
                          chapterId: null,
                          filter: 'all',
                        })
                      }
                    >
                      <IconPractice className="h-3.5 w-3.5" />
                      <span>{t('common.practiceAction')}</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        onOpenExamTarget({
                          studyYear: mod.studyYear,
                          moduleId: mod.id,
                          chapterId: null,
                        })
                      }
                    >
                      <IconExams className="h-3.5 w-3.5" />
                      <span>{t('common.examAction')}</span>
                    </Button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function AccuracySparkline({ points }: { points: number[] }) {
  const width = 240;
  const height = 30;
  const padX = 4;
  const padY = 5;

  if (points.length === 0) {
    return (
      <div className="relative h-7 w-full flex items-center" aria-hidden="true">
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ph-border-strong)]" />
        <div className="flex-1 border-t border-dashed border-[var(--ph-border-strong)]" />
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--ph-border-strong)]" />
      </div>
    );
  }

  const rawMin = Math.min(...points);
  const rawMax = Math.max(...points);
  const span = Math.max(20, rawMax - rawMin);
  const minVal = Math.max(0, rawMin - span * 0.2);
  const maxVal = Math.min(100, rawMax + span * 0.2);
  const safeSpan = Math.max(1, maxVal - minVal);

  const coords = points.map((value, idx) => {
    const xPct = points.length === 1 ? 50 : (idx / (points.length - 1)) * 100;
    const x =
      points.length === 1
        ? width / 2
        : padX + (idx / (points.length - 1)) * (width - padX * 2);
    const norm = (value - minVal) / safeSpan;
    const y = padY + (1 - norm) * (height - padY * 2);
    const yPct = (y / height) * 100;
    return { x, y, xPct, yPct };
  });

  if (coords.length === 1) {
    const p = coords[0];
    return (
      <div className="relative h-7 w-full" aria-hidden="true">
        <div className="absolute inset-x-0 bottom-1.5 border-t border-[var(--ph-border)]" />
        <span
          className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--ph-primary)]"
          style={{ left: `${p.xPct}%`, top: `${p.yPct}%` }}
        />
      </div>
    );
  }

  const last = coords[coords.length - 1];
  const linePath = coords
    .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${last.x.toFixed(1)} ${height} L ${coords[0].x.toFixed(1)} ${height} Z`;

  return (
    <div className="relative h-7 w-full" aria-hidden="true">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-full w-full overflow-visible"
        preserveAspectRatio="none"
      >
        <path d={areaPath} fill="var(--ph-primary-soft)" />
        <path
          d={linePath}
          fill="none"
          stroke="var(--ph-primary)"
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span
        className="absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--ph-primary)] ring-2 ring-[var(--ph-surface)]"
        style={{ left: `${(last.x / width) * 100}%`, top: `${last.yPct}%` }}
      />
    </div>
  );
}

