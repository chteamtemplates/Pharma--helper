import React, { useEffect, useState } from 'react';
import { BookOpen, Search } from 'lucide-react';
import { Input } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, type ModuleItem } from '../lib/api';

interface CurriculumBrowserProps {
  mode: 'practice' | 'revise' | 'library';
  defaultYear: number;
  modules: ModuleItem[];
}

export function CurriculumBrowser({ mode, defaultYear, modules }: CurriculumBrowserProps) {
  const { locale, t } = useI18n();
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(defaultYear);
  const [searchText, setSearchText] = useState('');
  const [ftsMatchedModuleIds, setFtsMatchedModuleIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    const trimmed = searchText.trim();
    if (!trimmed) {
      setFtsMatchedModuleIds(null);
      return;
    }

    const timer = window.setTimeout(async () => {
      try {
        const yearQuery = selectedYear === 'all' ? '' : `&year=${selectedYear}`;
        const res = await apiFetch<{
          modules: Array<{ id: string }>;
          chapters: Array<{ moduleId: string }>;
        }>(`/api/curriculum/search?q=${encodeURIComponent(trimmed)}${yearQuery}`);
        const ids = new Set<string>();
        res.modules.forEach((m) => ids.add(m.id));
        res.chapters.forEach((c) => ids.add(c.moduleId));
        setFtsMatchedModuleIds(ids);
      } catch {
        setFtsMatchedModuleIds(null);
      }
    }, 180);

    return () => window.clearTimeout(timer);
  }, [searchText, selectedYear]);

  const filteredModules = modules.filter((mod) => {
    if (selectedYear !== 'all' && mod.studyYear !== selectedYear) return false;
    if (ftsMatchedModuleIds !== null && !ftsMatchedModuleIds.has(mod.id)) return false;
    return true;
  });

  const headerMeta = {
    practice: {
      title: t('practice.title'),
      subtitle: t('practice.subtitle'),
      bannerTitle: t('practice.phase1Title'),
      bannerDesc: t('practice.phase1Desc'),
    },
    revise: {
      title: t('revise.title'),
      subtitle: t('revise.subtitle'),
      bannerTitle: t('revise.phase3Title'),
      bannerDesc: t('revise.phase3Desc'),
    },
    library: {
      title: t('library.title'),
      subtitle: t('library.subtitle'),
      bannerTitle: t('library.phase6Title'),
      bannerDesc: t('library.phase6Desc'),
    },
  }[mode];

  return (
    <div className="space-y-6">
      <div className="space-y-1.5">
        <h1 className="text-2xl font-bold tracking-tight">{headerMeta.title}</h1>
        <p className="text-sm text-[var(--ph-text-muted)]">{headerMeta.subtitle}</p>
      </div>

      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
        <h2 className="text-sm font-semibold text-[var(--ph-primary)]">
          {headerMeta.bannerTitle}
        </h2>
        <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
          {headerMeta.bannerDesc}
        </p>
      </div>

      {/* Filters & FTS5 search */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div
          role="group"
          aria-label="Study year filter"
          className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]"
        >
          <button
            type="button"
            onClick={() => setSelectedYear('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
              selectedYear === 'all'
                ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
            }`}
          >
            {t('common.allYears')}
          </button>
          {[1, 2, 3, 4, 5, 6].map((year) => (
            <button
              key={year}
              type="button"
              onClick={() => setSelectedYear(year)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 tabular-nums transition-colors cursor-pointer ${
                selectedYear === year
                  ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                  : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
              }`}
            >
              {t('common.year')} {year}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-80">
          <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
          <Input
            type="search"
            aria-label={t('common.search')}
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder={t('common.searchPlaceholder')}
            className="ps-9"
          />
        </div>
      </div>

      {filteredModules.length === 0 ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-10 text-center text-sm text-[var(--ph-text-muted)]">
          {t('common.noResults')}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredModules.map((mod) => (
            <article
              key={mod.id}
              className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                <div className="space-y-1">
                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                      {mod.code}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {t('common.year')} {mod.studyYear}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {t('common.semester')} {mod.semester}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {t('common.coefficient')} {mod.coefficient}
                    </span>
                    {mod.isDemoSeed ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--ph-accent)]">{t('common.demoBadge')}</span>
                      </>
                    ) : null}
                  </div>
                  <h2 className="text-lg font-semibold">
                    {locale === 'ar' ? mod.titleAr : mod.titleFr}
                  </h2>
                  <p className="text-sm text-[var(--ph-text-muted)]">
                    {locale === 'ar' ? mod.descriptionAr : mod.descriptionFr}
                  </p>
                </div>
              </div>

              {mod.chapters.length > 0 ? (
                <div className="border-t border-[var(--ph-border)] pt-3">
                  <p className="text-xs font-medium text-[var(--ph-text-subtle)] mb-2">
                    {t('common.chapters')} ({mod.chapters.length})
                  </p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {mod.chapters.map((chap) => (
                      <div
                        key={chap.id}
                        className="flex items-start gap-2.5 text-sm py-1.5"
                      >
                        <BookOpen className="w-4 h-4 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
                        <div>
                          <p className="font-medium text-[var(--ph-text)]">
                            {locale === 'ar' ? chap.titleAr : chap.titleFr}
                          </p>
                          <p className="text-xs text-[var(--ph-text-muted)]">
                            {locale === 'ar' ? chap.summaryAr : chap.summaryFr}
                          </p>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
