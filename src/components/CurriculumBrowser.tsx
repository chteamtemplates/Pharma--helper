import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  ClipboardCheck,
  CornerDownRight,
  ExternalLink,
  FileText,
  GraduationCap,
  RotateCcw,
  Search,
} from 'lucide-react';
import { Button } from './ui/button';
import { Input, SelectField } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { DriveYearShortcuts } from './DriveYearShortcuts';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  type ChapterItem,
  type ModuleItem,
  type UniversityItem,
  type VerificationStatus,
} from '../lib/api';
import {
  formatModuleSemesterLabel,
  getChapterDisplayTitle,
  getModuleDisplayTitle,
  getModuleSecondaryTitle,
  hasMissingLocalizedTitle,
  matchesModuleSemesterFilter,
} from '../lib/curriculumDisplay';
import type { SemesterStatus } from '../lib/api';

interface CurriculumBrowserProps {
  mode: 'practice' | 'revise' | 'library';
  defaultYear: number;
  userUniversityId?: string | null;
  universities?: UniversityItem[];
  modules: ModuleItem[];
  libraryTabRequest?: { tab: 'drive' | 'curriculum'; nonce: number } | null;
  onOpenPracticeTarget?: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
  onOpenExamTarget?: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
  }) => void;
  onOpenRevision?: () => void;
}

function isSafeHttpUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function CurriculumBrowser({
  mode,
  defaultYear,
  userUniversityId = null,
  universities = [],
  modules,
  libraryTabRequest,
  onOpenPracticeTarget,
  onOpenExamTarget,
  onOpenRevision,
}: CurriculumBrowserProps) {
  const { locale, t } = useI18n();
  const [libraryTab, setLibraryTab] = useState<'drive' | 'curriculum'>(
    libraryTabRequest?.tab ?? 'curriculum'
  );
  const [selectedYear, setSelectedYear] = useState<number | 'all'>(defaultYear);
  const [selectedSemester, setSelectedSemester] = useState<'all' | '1' | '2' | SemesterStatus>('all');
  const [selectedUniversityId, setSelectedUniversityId] = useState<string>(
    userUniversityId ?? ''
  );
  const [universityScope, setUniversityScope] = useState<'compatible' | 'specific'>('compatible');
  const [originFilter, setOriginFilter] = useState<'all' | 'official' | 'demo'>('all');
  const [searchText, setSearchText] = useState('');
  const [ftsMatchedModuleIds, setFtsMatchedModuleIds] = useState<Set<string> | null>(null);

  useEffect(() => {
    setSelectedYear(defaultYear);
  }, [defaultYear]);

  useEffect(() => {
    setSelectedUniversityId(userUniversityId ?? '');
  }, [userUniversityId]);

  useEffect(() => {
    if (libraryTabRequest) {
      setLibraryTab(libraryTabRequest.tab);
    }
  }, [libraryTabRequest]);

  useEffect(() => {
    const trimmed = searchText.trim();
    if (!trimmed) {
      setFtsMatchedModuleIds(null);
      return;
    }

    const timer = window.setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q: trimmed });
        if (selectedYear !== 'all') params.set('year', String(selectedYear));
        if (selectedSemester === '1' || selectedSemester === '2') {
          params.set('semester', selectedSemester);
        } else if (selectedSemester !== 'all') {
          params.set('semesterStatus', selectedSemester);
        }
        if (selectedUniversityId) {
          params.set('universityId', selectedUniversityId);
          params.set('universityScope', universityScope);
        }
        const res = await apiFetch<{
          modules: Array<{ id: string }>;
          chapters: Array<{ moduleId: string }>;
        }>(`/api/curriculum/search?${params.toString()}`);
        const ids = new Set<string>();
        res.modules.forEach((m) => ids.add(m.id));
        res.chapters.forEach((c) => ids.add(c.moduleId));
        setFtsMatchedModuleIds(ids);
      } catch {
        setFtsMatchedModuleIds(null);
      }
    }, 180);

    return () => window.clearTimeout(timer);
  }, [searchText, selectedYear, selectedSemester, selectedUniversityId, universityScope]);

  const filteredModules = modules.filter((mod) => {
    if (selectedYear !== 'all' && mod.studyYear !== selectedYear) return false;
    if (!matchesModuleSemesterFilter(mod, selectedSemester)) return false;
    if (originFilter === 'official' && mod.isDemoSeed) return false;
    if (originFilter === 'demo' && !mod.isDemoSeed) return false;
    if (selectedUniversityId) {
      if (universityScope === 'specific') {
        if (mod.universityId !== selectedUniversityId) return false;
      } else {
        if (mod.universityId && mod.universityId !== selectedUniversityId) return false;
      }
    }
    if (ftsMatchedModuleIds !== null && !ftsMatchedModuleIds.has(mod.id)) return false;
    return true;
  });

  function formatVerificationLabel(status: VerificationStatus): string {
    switch (status) {
      case 'verified':
        return t('common.verificationVerified');
      case 'in_review':
        return t('common.verificationInReview');
      case 'rejected':
        return t('common.verificationRejected');
      default:
        return t('common.verificationDraft');
    }
  }

  function renderNestedSubchapter(mod: ModuleItem, sub: ChapterItem, depth: number): React.ReactNode {
    const subTitle = getChapterDisplayTitle(sub, locale);
    const grandChildren = sub.subchapters ?? [];
    const hasOcrFlag = Array.isArray(sub.qualityFlags) && sub.qualityFlags.includes('ocr_required');

    return (
      <div key={sub.id} className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-md bg-[var(--ph-surface)] border border-[var(--ph-border)] px-2.5 py-1.5 text-xs">
          <div className="flex items-start gap-2 min-w-0 flex-1 basis-40">
            <CornerDownRight className="w-3.5 h-3.5 mt-0.5 shrink-0 text-[var(--ph-text-subtle)]" />
            <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 min-w-0">
              <span className="font-medium text-[var(--ph-text)] break-words">{subTitle}</span>
              {sub.officialCode ? (
                <span className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)]">
                  {sub.officialCode}
                </span>
              ) : null}
              {hasOcrFlag ? (
                <span className="text-[11px] text-[var(--ph-accent)]">
                  · {t('library.qualityFlagOcr')}
                </span>
              ) : null}
            </div>
          </div>
          {(onOpenPracticeTarget || onOpenExamTarget) ? (
            <div className="flex items-center gap-1 shrink-0 ms-auto">
              {onOpenPracticeTarget ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenPracticeTarget({
                      studyYear: mod.studyYear,
                      moduleId: mod.id,
                      chapterId: sub.id,
                      filter: 'all',
                    })
                  }
                  className="text-xs font-medium text-[var(--ph-primary)] hover:underline cursor-pointer px-1.5 py-0.5"
                >
                  {t('common.practiceAction')}
                </button>
              ) : null}
              {onOpenExamTarget ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenExamTarget({
                      studyYear: mod.studyYear,
                      moduleId: mod.id,
                      chapterId: sub.id,
                    })
                  }
                  className="text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:underline cursor-pointer px-1.5 py-0.5"
                >
                  {t('common.examAction')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        {grandChildren.length > 0 ? (
          <div className="ps-3 sm:ps-4 border-s border-[var(--ph-border)] space-y-1.5">
            {grandChildren.map((child) => renderNestedSubchapter(mod, child, depth + 1))}
          </div>
        ) : null}
      </div>
    );
  }

  function renderChapterCard(mod: ModuleItem, chap: ChapterItem) {
    const subs = chap.subchapters ?? [];
    const chapTitle = getChapterDisplayTitle(chap, locale);
    const chapSummary = locale === 'ar' ? chap.summaryAr || chap.summaryFr : chap.summaryFr || chap.summaryAr;
    const isParentNode = chap.chapterKind === 'parent' || subs.length > 0;
    const hasOcrFlag = Array.isArray(chap.qualityFlags) && chap.qualityFlags.includes('ocr_required');

    return (
      <div
        key={chap.id}
        className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-3"
      >
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
          <div className="flex items-start gap-2.5 text-sm min-w-0 flex-1 basis-48">
            <BookOpen className="w-4 h-4 mt-0.5 shrink-0 text-[var(--ph-primary)]" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <p className="font-medium text-[var(--ph-text)]">{chapTitle}</p>
                {chap.officialCode ? (
                  <span className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)]">
                    {chap.officialCode}
                  </span>
                ) : null}
                {isParentNode && subs.length > 0 ? (
                  <span className="text-[11px] text-[var(--ph-primary)]">
                    · {t('library.chapterKindParent')}
                  </span>
                ) : null}
                {hasOcrFlag ? (
                  <span className="text-[11px] text-[var(--ph-accent)]">
                    · {t('library.qualityFlagOcr')}
                  </span>
                ) : null}
              </div>
              {chapSummary ? (
                <p className="text-xs text-[var(--ph-text-muted)]">{chapSummary}</p>
              ) : null}
              {!chap.isDemoSeed && hasMissingLocalizedTitle(chap, locale) ? (
                <p className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('common.translationPending')}
                </p>
              ) : null}
            </div>
          </div>

          {(onOpenPracticeTarget || onOpenExamTarget) ? (
            <div className="flex items-center gap-1 shrink-0 ms-auto">
              {onOpenPracticeTarget ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onOpenPracticeTarget({
                      studyYear: mod.studyYear,
                      moduleId: mod.id,
                      chapterId: chap.id,
                      filter: 'all',
                    })
                  }
                >
                  {t('common.practiceAction')}
                </Button>
              ) : null}
              {onOpenExamTarget ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onOpenExamTarget({
                      studyYear: mod.studyYear,
                      moduleId: mod.id,
                      chapterId: chap.id,
                    })
                  }
                >
                  {t('common.examAction')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>

        {subs.length > 0 ? (
          <div className="border-t border-[var(--ph-border)] pt-2.5 space-y-1.5 ps-4">
            <p className="text-[11px] font-medium text-[var(--ph-text-subtle)]">
              {t('common.subchapters')} ({subs.length})
            </p>
            {subs.map((sub) => renderNestedSubchapter(mod, sub, 1))}
          </div>
        ) : null}
      </div>
    );
  }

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

  const curriculumDirectory = (
    <div className="space-y-6">
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-1.5">
        <h2 className="text-sm font-semibold text-[var(--ph-primary)]">
          {headerMeta.bannerTitle}
        </h2>
        <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
          {headerMeta.bannerDesc}
        </p>
      </div>

      {/* Filters & search */}
      <div className="space-y-3">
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

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <div>
            <label htmlFor="lib-semester" className="block text-xs font-medium mb-1">
              {t('common.semester')}
            </label>
            <SelectField
              id="lib-semester"
              value={selectedSemester}
              onChange={(e) =>
                setSelectedSemester(e.target.value as 'all' | '1' | '2' | SemesterStatus)
              }
            >
              <option value="all">{t('common.allSemesters')}</option>
              <option value="1">{t('common.semester')} 1</option>
              <option value="2">{t('common.semester')} 2</option>
              <option value="annual">{t('common.semesterAnnual')}</option>
              <option value="unconfirmed">{t('common.semesterUnconfirmed')}</option>
            </SelectField>
          </div>

          <div>
            <label htmlFor="lib-university" className="block text-xs font-medium mb-1">
              {t('common.universityLabel')}
            </label>
            <SelectField
              id="lib-university"
              value={selectedUniversityId}
              onChange={(e) => setSelectedUniversityId(e.target.value)}
            >
              <option value="">{t('common.allUniversities')}</option>
              {universities.map((u) => (
                <option key={u.id} value={u.id}>
                  {locale === 'ar' ? u.nameAr : u.nameFr}
                </option>
              ))}
            </SelectField>
          </div>

          <div>
            <label htmlFor="lib-univ-scope" className="block text-xs font-medium mb-1">
              {t('auth.university')}
            </label>
            <SelectField
              id="lib-univ-scope"
              value={universityScope}
              disabled={!selectedUniversityId}
              onChange={(e) => setUniversityScope(e.target.value as 'compatible' | 'specific')}
            >
              <option value="compatible">{t('common.universityScopeCompatible')}</option>
              <option value="specific">{t('common.universityScopeSpecific')}</option>
            </SelectField>
          </div>

          <div>
            <label htmlFor="lib-origin" className="block text-xs font-medium mb-1">
              {t('common.originAll')}
            </label>
            <SelectField
              id="lib-origin"
              value={originFilter}
              onChange={(e) => setOriginFilter(e.target.value as 'all' | 'official' | 'demo')}
            >
              <option value="all">{t('common.originAll')}</option>
              <option value="official">{t('common.originOfficial')}</option>
              <option value="demo">{t('common.originDemo')}</option>
            </SelectField>
          </div>
        </div>
      </div>

      {filteredModules.length === 0 ? (
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-10 text-center text-sm text-[var(--ph-text-muted)] space-y-3">
          <p>
            {selectedUniversityId && universityScope === 'specific'
              ? t('common.facultySpecificEmpty')
              : t('common.noResults')}
          </p>
          {selectedUniversityId && universityScope === 'specific' ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setUniversityScope('compatible')}
            >
              {t('common.universityScopeCompatible')}
            </Button>
          ) : null}
        </div>
      ) : (
        <div className="space-y-4">
          {filteredModules.map((mod) => {
            const primaryTitle = getModuleDisplayTitle(mod, locale);
            const secondaryTitle = getModuleSecondaryTitle(mod, locale);
            const description =
              locale === 'ar'
                ? mod.descriptionAr || mod.descriptionFr
                : mod.descriptionFr || mod.descriptionAr;

            return (
              <article
                key={mod.id}
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1">
                    <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                      <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                        {mod.officialCode ?? mod.code}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {t('common.year')} {mod.studyYear}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {formatModuleSemesterLabel(mod, t)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span className="tabular-nums">
                        {mod.coefficient !== null
                          ? `${t('common.coefficient')} ${mod.coefficient}`
                          : t('common.coefficientUndocumented')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {mod.universityId
                          ? locale === 'ar'
                            ? mod.universityNameAr
                            : mod.universityNameFr
                          : t('common.commonCoreBadge')}
                      </span>
                      <span aria-hidden="true">·</span>
                      {mod.isDemoSeed ? (
                        <span className="text-[var(--ph-accent)] font-medium">
                          DEMO · {t('common.demoBadge')}
                        </span>
                      ) : (
                        <span
                          className={
                            mod.verificationStatus === 'verified'
                              ? 'text-[var(--ph-primary)] font-medium'
                              : 'text-[var(--ph-text-muted)] font-medium'
                          }
                        >
                          {formatVerificationLabel(mod.verificationStatus)}
                        </span>
                      )}
                    </div>

                    <h2 className="text-lg font-semibold">{primaryTitle}</h2>
                    {secondaryTitle ? (
                      <p className="text-xs text-[var(--ph-text-subtle)]">{secondaryTitle}</p>
                    ) : null}
                    {description ? (
                      <p className="text-sm text-[var(--ph-text-muted)]">{description}</p>
                    ) : null}

                    {!mod.isDemoSeed && (mod.sourceReference || mod.verifiedAt || hasMissingLocalizedTitle(mod, locale)) ? (
                      <div className="pt-1 flex flex-wrap items-center gap-3 text-xs text-[var(--ph-text-subtle)]">
                        {mod.sourceReference ? (
                          <span className="inline-flex items-center gap-1">
                            <span>
                              {t('common.sourceRefLabel')}: {mod.sourceReference}
                            </span>
                            {isSafeHttpUrl(mod.sourceUrl) ? (
                              <a
                                href={mod.sourceUrl!}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center text-[var(--ph-primary)] hover:underline"
                                aria-label={mod.sourceReference}
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            ) : null}
                          </span>
                        ) : null}
                        {mod.verifiedAt ? (
                          <span className="tabular-nums">
                            {t('common.verifiedAtLabel')}: {mod.verifiedAt.slice(0, 10)}
                          </span>
                        ) : null}
                        {hasMissingLocalizedTitle(mod, locale) ? (
                          <span>{t('common.translationPending')}</span>
                        ) : null}
                      </div>
                    ) : null}
                  </div>

                  {(onOpenPracticeTarget || onOpenExamTarget || onOpenRevision) ? (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {onOpenPracticeTarget ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            onOpenPracticeTarget({
                              studyYear: mod.studyYear,
                              moduleId: mod.id,
                              chapterId: null,
                              filter: 'all',
                            })
                          }
                        >
                          <GraduationCap className="w-3.5 h-3.5" />
                          <span>{t('common.practiceAction')}</span>
                        </Button>
                      ) : null}
                      {onOpenExamTarget ? (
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
                          <ClipboardCheck className="w-3.5 h-3.5" />
                          <span>{t('common.examAction')}</span>
                        </Button>
                      ) : null}
                      {onOpenRevision ? (
                        <Button variant="outline" size="sm" onClick={onOpenRevision}>
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>{t('common.reviseAction')}</span>
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>

                {mod.chapters.length > 0 ? (
                  <div className="border-t border-[var(--ph-border)] pt-3">
                    <p className="text-xs font-medium text-[var(--ph-text-subtle)] mb-2">
                      {t('common.chapters')} ({mod.chapters.length})
                    </p>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      {mod.chapters.map((chap) => renderChapterCard(mod, chap))}
                    </div>
                  </div>
                ) : null}

                {mod.resources && mod.resources.length > 0 ? (() => {
                  const refs = mod.resources.filter((r) => r.resourceKind === 'reference');
                  const exs = mod.resources.filter((r) => r.resourceKind === 'exercise');
                  const renderResList = (
                    heading: string,
                    items: typeof mod.resources
                  ) =>
                    items && items.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                          {heading} ({items.length})
                        </p>
                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {items.map((res) => {
                            const resTitle = locale === 'ar' ? res.titleAr || res.title : res.title || res.titleAr;
                            const linkedTitle =
                              locale === 'ar'
                                ? res.chapterTitleAr || res.chapterTitleFr
                                : res.chapterTitleFr || res.chapterTitleAr;
                            return (
                              <div
                                key={res.id}
                                className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 flex items-start justify-between gap-3 text-xs"
                              >
                                <div className="flex items-start gap-2 min-w-0">
                                  <FileText className="w-4 h-4 mt-0.5 shrink-0 text-[var(--ph-text-subtle)]" />
                                  <div className="min-w-0 space-y-0.5">
                                    <p className="font-medium text-[var(--ph-text)]">{resTitle}</p>
                                    <p className="text-[11px] font-mono-tabular text-[var(--ph-text-subtle)] truncate">
                                      {res.originalFilename}
                                      {res.promoLabel ? ` · ${t('library.promoLabel')}: ${res.promoLabel}` : ''}
                                    </p>
                                    {linkedTitle ? (
                                      <p className="text-[11px] text-[var(--ph-text-muted)]">
                                        {t('library.linkedChapterLabel')}: {linkedTitle}
                                      </p>
                                    ) : null}
                                    {res.curationNote ? (
                                      <p className="text-[11px] text-[var(--ph-text-muted)]">
                                        {res.curationNote}
                                      </p>
                                    ) : null}
                                  </div>
                                </div>
                                {isSafeHttpUrl(res.webViewLink) ? (
                                  <a
                                    href={res.webViewLink!}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ph-primary)] hover:underline whitespace-nowrap shrink-0"
                                  >
                                    <span>{t('library.openOnDriveBtn')}</span>
                                    <ExternalLink className="w-3 h-3" />
                                  </a>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ) : null;

                  return (
                    <div
                      className="border-t border-[var(--ph-border)] pt-3 space-y-3"
                      data-testid={`module-resources-${mod.code}`}
                    >
                      <p className="text-xs font-medium text-[var(--ph-text-subtle)]">
                        {t('library.resourcesTitle')} ({mod.resources.length})
                      </p>
                      {renderResList(t('library.referenceResourcesHeading'), refs)}
                      {renderResList(t('library.exerciseResourcesHeading'), exs)}
                    </div>
                  );
                })() : null}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );

  return (
    <div className="space-y-6">
      <div className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6">
        <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
        <div className="relative z-10 space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight">{headerMeta.title}</h1>
          <p className="text-sm text-[var(--ph-text-muted)]">{headerMeta.subtitle}</p>
        </div>
      </div>

      {mode === 'library' ? (
        <Tabs
          value={libraryTab}
          onValueChange={(v) => setLibraryTab(v as 'drive' | 'curriculum')}
          className="space-y-5"
        >
          <TabsList>
            <TabsTrigger value="drive">{t('library.tabDrive')}</TabsTrigger>
            <TabsTrigger value="curriculum">{t('library.tabCurriculum')}</TabsTrigger>
          </TabsList>
          <TabsContent value="drive">
            <DriveYearShortcuts
              currentStudyYear={defaultYear}
              onOpenCurriculum={() => setLibraryTab('curriculum')}
            />
          </TabsContent>
          <TabsContent value="curriculum">{curriculumDirectory}</TabsContent>
        </Tabs>
      ) : (
        curriculumDirectory
      )}
    </div>
  );
}
