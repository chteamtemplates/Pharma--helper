import React from 'react';
import { ArrowRight, ArrowLeft, BookOpen, Layers } from 'lucide-react';
import { Button } from './ui/button';
import { useI18n } from '../i18n/I18nContext';
import { type ApiUser, type ModuleItem } from '../lib/api';
import { type AppRoute } from './AppShell';

interface StudentDashboardProps {
  user: ApiUser;
  modules: ModuleItem[];
  onNavigate: (route: AppRoute) => void;
}

export function StudentDashboard({ user, modules, onNavigate }: StudentDashboardProps) {
  const { locale, dir, t } = useI18n();

  const yearModules = modules.filter((m) => m.studyYear === user.studyYear);
  const yearChaptersCount = yearModules.reduce((acc, m) => acc + m.chapters.length, 0);

  const ArrowIcon = dir === 'rtl' ? ArrowLeft : ArrowRight;

  return (
    <div className="space-y-8">
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[var(--ph-border)] pb-6">
        <div className="space-y-1.5">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-balance">
            {t('home.welcome', { name: user.fullName })}
          </h1>
          <p className="text-sm text-[var(--ph-text-muted)]">
            {t('home.subtitle', { year: user.studyYear })}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <Button onClick={() => onNavigate('practice')}>
            <span>{t('home.exploreAllYears')}</span>
            <ArrowIcon className="w-4 h-4" />
          </Button>
        </div>
      </section>

      {/* Summary metrics grid (single elevation, tabular-nums, zero card-inside-card clutter) */}
      <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
          <p className="text-xs font-medium text-[var(--ph-text-muted)]">
            {t('home.modulesCount', { year: user.studyYear })}
          </p>
          <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-primary)]">
            {yearModules.length}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
          <p className="text-xs font-medium text-[var(--ph-text-muted)]">
            {t('home.chaptersCount')}
          </p>
          <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-text)]">
            {yearChaptersCount}
          </p>
        </div>
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
          <p className="text-xs font-medium text-[var(--ph-text-muted)]">
            {t('home.totalCurriculum')}
          </p>
          <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-accent)]">
            {modules.length}
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-2">
        <h2 className="text-base font-semibold">{t('home.phaseStatusTitle')}</h2>
        <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
          {t('home.phaseStatusBody')}
        </p>
        <p className="text-xs text-[var(--ph-accent)] pt-1">{t('brand.demoNotice')}</p>
      </section>

      <section className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Layers className="w-5 h-5 text-[var(--ph-primary)]" />
            <span>{t('home.currentYearModules')}</span>
          </h2>
          <button
            type="button"
            onClick={() => onNavigate('library')}
            className="text-sm font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
          >
            {t('nav.library')}
          </button>
        </div>

        {yearModules.length === 0 ? (
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
            {t('common.noResults')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {yearModules.map((mod) => (
              <article
                key={mod.id}
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3"
              >
                <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                  <span className="font-mono-tabular font-medium text-[var(--ph-primary)]">
                    {mod.code}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('common.semester')} {mod.semester}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('common.coefficient')} {mod.coefficient}
                  </span>
                  {mod.isDemoSeed ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-[var(--ph-accent)]">{t('common.demoBadge')}</span>
                    </>
                  ) : null}
                </div>

                <h3 className="text-base font-semibold text-[var(--ph-text)]">
                  {locale === 'ar' ? mod.titleAr : mod.titleFr}
                </h3>
                <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
                  {locale === 'ar' ? mod.descriptionAr : mod.descriptionFr}
                </p>

                {mod.chapters.length > 0 ? (
                  <ul className="pt-2 border-t border-[var(--ph-border)] space-y-1.5">
                    {mod.chapters.map((chap) => (
                      <li
                        key={chap.id}
                        className="flex items-start gap-2 text-xs text-[var(--ph-text-muted)]"
                      >
                        <BookOpen className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
                        <span>{locale === 'ar' ? chap.titleAr : chap.titleFr}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
