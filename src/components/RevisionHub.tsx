import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bookmark,
  BookOpen,
  CheckCircle2,
  Circle,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileCheck2,
  FileText,
  FolderOpen,
  GraduationCap,
  Layers,
  Loader2,
  Pencil,
  RefreshCw,
  Search,
  Settings2,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { useI18n, type Locale } from '../i18n/I18nContext';
import { apiFetch, ApiClientError, type ApiUser } from '../lib/api';
import {
  formatAccuracyBadge,
  formatErrorCount,
  formatExamCount,
  formatHoursLabel,
  formatLectureCount,
  formatLinkedExamQcmButton,
  formatModuleQcmButton,
  formatResourceFormatLabel,
  formatShortErrorCount,
  formatSizeMb,
  formatTdTpCount,
  formatViewedProgress,
  formatYearHeaderLabel,
  formatYearOrdinal,
  localizeModuleName,
  localizeResourceType,
  localizeSemester,
  localizeSessionType,
} from '../lib/i18nFormat';
import { type AppRoute } from './AppShell';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { detectTextDirection } from '../lib/bidi';
import { BidiText } from './BidiText';
import { RichMathText } from './RichMathText';
import {
  RevisionAdminDrawer,
  type RevisionModuleSummary,
  type RevisionResourceItem,
} from './RevisionAdminDrawer';
import { ChapterSummaryModal } from './ChapterSummaryModal';

interface ModuleDetailResponse {
  module: Omit<RevisionModuleSummary, 'stats'>;
  resources: {
    cours: RevisionResourceItem[];
    td: RevisionResourceItem[];
    tp: RevisionResourceItem[];
    exam: RevisionResourceItem[];
    qcm_bank: RevisionResourceItem[];
  };
  stats: {
    totalPublishedResources: number;
    completedCount: number;
  };
}

interface RevisionQuestionItem {
  id: string;
  moduleId: string;
  resourceId: string | null;
  questionType: 'QCS' | 'QCM' | 'QROC';
  stem: string;
  explanation: string;
  hasOfficialCorrige: boolean;
  difficulty: number;
  options: Array<{
    label: string;
    optionText: string;
    isCorrect: boolean;
  }>;
  userState: {
    wrongCount: number;
    correctCount: number;
    isBookmarked: boolean;
    lastAttemptAt: string | null;
  };
}

interface SearchResourceHit {
  id: string;
  title: string;
  type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
  fileFormat: string;
  examYear: number | null;
  moduleId: string;
  moduleSlug: string;
  moduleName: string;
  yearLevel: number;
}

interface RevisionHubProps {
  user: ApiUser;
  defaultYear: number;
  onNavigate: (route: AppRoute, opts?: { resourceId?: string }) => void;
  onOpenPracticeTarget: (target: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
  }) => void;
  onOpenExamTarget: (target: {
    studyYear: number;
    moduleId: string;
  }) => void;
  onStartPracticeQuestions?: (questionIds: string[]) => void;
  onOpenClassicSrs: () => void;
}

const YEARS = [1, 2, 3, 4, 5, 6] as const;

function ResourceFormatBadge({
  resource,
  locale,
  scanLabel,
  draftLabel,
}: {
  resource: RevisionResourceItem;
  locale: Locale;
  scanLabel: string;
  draftLabel: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-medium">
      <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)] uppercase">
        {formatResourceFormatLabel(resource.fileFormat, locale)}
      </span>
      {resource.fileSizeMb !== null ? (
        <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]">
          {formatSizeMb(resource.fileSizeMb, locale)}
        </span>
      ) : null}
      {resource.isScanned ? (
        <span className="rounded px-1.5 py-0.5 border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
          {scanLabel}
        </span>
      ) : null}
      {!resource.isPublished ? (
        <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] text-[var(--ph-text-subtle)]">
          {draftLabel}
        </span>
      ) : null}
    </div>
  );
}

function readRevisionSlugFromHash(): string | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#\/?/, '').trim();
  if (!raw.startsWith('revise/')) return null;
  const slugPart = raw.slice('revise/'.length).trim();
  if (!slugPart) return null;
  try {
    return decodeURIComponent(slugPart);
  } catch {
    return slugPart;
  }
}

export function RevisionHub({
  user,
  defaultYear,
  onNavigate,
  onOpenPracticeTarget,
  onOpenExamTarget,
  onStartPracticeQuestions,
  onOpenClassicSrs,
}: RevisionHubProps) {
  const { locale, t } = useI18n();
  const isAdmin =
    user.role === 'admin' ||
    (Array.isArray(user.permissions) && user.permissions.includes('admin:console'));
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [year, setYear] = useState<number>(
    defaultYear >= 1 && defaultYear <= 6 ? defaultYear : 2
  );
  const [semesterFilter, setSemesterFilter] = useState<'all' | 'S1' | 'S2'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<SearchResourceHit[]>([]);
  const [searchFocused, setSearchFocused] = useState(false);

  const [modules, setModules] = useState<RevisionModuleSummary[]>([]);
  const [loadingModules, setLoadingModules] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Selected module view (synced with #revise/<slug>)
  const [selectedSlug, setSelectedSlug] = useState<string | null>(() => readRevisionSlugFromHash());
  const [detail, setDetail] = useState<ModuleDetailResponse | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [detailTab, setDetailTab] = useState<'cours' | 'tdtp' | 'exam' | 'errors'>('cours');

  // Erreurs & Favoris inside module
  const [qMode, setQMode] = useState<'errors' | 'bookmarks' | 'all'>('errors');
  const [qResourceId, setQResourceId] = useState<string | null>(null);
  const [questions, setQuestions] = useState<RevisionQuestionItem[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());

  // Drive preview modal
  const [previewResource, setPreviewResource] = useState<RevisionResourceItem | null>(null);
  const [summaryModalResource, setSummaryModalResource] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [startingPracticeResourceId, setStartingPracticeResourceId] = useState<string | null>(null);

  // Admin drawer
  const [adminOpen, setAdminOpen] = useState(false);
  const [editingResource, setEditingResource] = useState<RevisionResourceItem | null>(null);

  // Ctrl+K / Cmd+K focuses the Révision Hub search bar directly
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  const loadModules = useCallback(async (targetYear: number) => {
    setLoadingModules(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ year: number; modules: RevisionModuleSummary[] }>(
        `/api/revision/modules?year=${targetYear}`
      );
      setModules(res.modules);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.loadModulesError')
      );
      setModules([]);
    } finally {
      setLoadingModules(false);
    }
  }, [t]);

  useEffect(() => {
    void loadModules(year);
  }, [year, loadModules]);

  // Quick search across resources
  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchHits([]);
      return;
    }
    const timer = setTimeout(() => {
      apiFetch<{ results: SearchResourceHit[] }>(
        `/api/revision/search?year=${year}&q=${encodeURIComponent(q)}`
      )
        .then((res) => setSearchHits(res.results))
        .catch(() => setSearchHits([]));
    }, 180);
    return () => clearTimeout(timer);
  }, [searchQuery, year]);

  // Sync selected module slug with browser Back/Forward (#revise <-> #revise/<slug>)
  useEffect(() => {
    const syncFromHash = () => {
      const nextSlug = readRevisionSlugFromHash();
      setSelectedSlug(nextSlug);
      if (!nextSlug) {
        setQResourceId(null);
      }
    };
    window.addEventListener('hashchange', syncFromHash);
    window.addEventListener('popstate', syncFromHash);
    return () => {
      window.removeEventListener('hashchange', syncFromHash);
      window.removeEventListener('popstate', syncFromHash);
    };
  }, []);

  const openModule = useCallback((slug: string) => {
    const targetHash = `#revise/${encodeURIComponent(slug)}`;
    if (typeof window !== 'undefined' && window.location.hash !== targetHash) {
      window.history.pushState({ revisionSlug: slug }, '', targetHash);
    }
    setQResourceId(null);
    setSelectedSlug(slug);
  }, []);

  const closeModule = useCallback((opts?: { replace?: boolean; preferHistoryBack?: boolean }) => {
    if (typeof window !== 'undefined') {
      const hasPushedState = Boolean(
        window.history.state &&
          typeof window.history.state === 'object' &&
          'revisionSlug' in window.history.state
      );
      if (opts?.preferHistoryBack && hasPushedState) {
        window.history.back();
        return;
      }
      if (window.location.hash !== '#revise') {
        if (opts?.replace) {
          window.history.replaceState(null, '', '#revise');
        } else {
          window.history.pushState(null, '', '#revise');
        }
      }
    }
    setQResourceId(null);
    setSelectedSlug(null);
  }, []);

  const loadModuleDetail = useCallback(async (slug: string) => {
    setLoadingDetail(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<ModuleDetailResponse>(
        `/api/revision/modules/${encodeURIComponent(slug)}`
      );
      setDetail(res);
      if (res.module.yearLevel >= 1 && res.module.yearLevel <= 6) {
        setYear((prev) => (prev === res.module.yearLevel ? prev : res.module.yearLevel));
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.loadModuleError')
      );
      setDetail(null);
    } finally {
      setLoadingDetail(false);
    }
  }, [t]);

  useEffect(() => {
    if (selectedSlug) {
      void loadModuleDetail(selectedSlug);
    } else {
      setDetail(null);
    }
  }, [selectedSlug, loadModuleDetail]);

  const loadQuestions = useCallback(async () => {
    if (!detail?.module.id) return;
    setLoadingQuestions(true);
    try {
      const params = new URLSearchParams({
        moduleId: detail.module.id,
        mode: qMode,
      });
      if (qResourceId) {
        params.set('resourceId', qResourceId);
      }
      const res = await apiFetch<{ questions: RevisionQuestionItem[] }>(
        `/api/revision/questions?${params.toString()}`
      );
      setQuestions(res.questions);
      setRevealedIds(new Set());
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.loadQuestionsError')
      );
      setQuestions([]);
    } finally {
      setLoadingQuestions(false);
    }
  }, [detail?.module.id, qMode, qResourceId, t]);

  useEffect(() => {
    if (selectedSlug && detailTab === 'errors' && detail?.module.id) {
      void loadQuestions();
    }
  }, [selectedSlug, detailTab, detail?.module.id, loadQuestions]);

  const filteredModules = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return modules.filter((m) => {
      if (semesterFilter !== 'all' && m.semester !== semesterFilter && m.semester !== 'annual') {
        return false;
      }
      if (!q) return true;
      const localized = localizeModuleName(m.name, m.nameAr, locale).toLowerCase();
      return (
        m.name.toLowerCase().includes(q) ||
        m.nameAr.toLowerCase().includes(q) ||
        localized.includes(q) ||
        m.code.toLowerCase().includes(q) ||
        m.slug.toLowerCase().includes(q)
      );
    });
  }, [modules, semesterFilter, searchQuery, locale]);

  const allModuleResources = useMemo(() => {
    if (!detail) return [];
    return [
      ...detail.resources.cours,
      ...detail.resources.td,
      ...detail.resources.tp,
      ...detail.resources.exam,
      ...detail.resources.qcm_bank,
    ];
  }, [detail]);

  const examsByYear = useMemo(() => {
    if (!detail) return [];
    const map = new Map<number | 'other', RevisionResourceItem[]>();
    for (const item of detail.resources.exam) {
      const key = item.examYear ?? 'other';
      const arr = map.get(key) ?? [];
      arr.push(item);
      map.set(key, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => {
      if (a === 'other') return 1;
      if (b === 'other') return -1;
      return b - a;
    });
  }, [detail]);

  async function toggleResourceProgress(resource: RevisionResourceItem) {
    const nextStatus: 'todo' | 'done' = resource.progress.status === 'done' ? 'todo' : 'done';
    // Optimistic update
    setDetail((prev) => {
      if (!prev) return prev;
      const updateList = (list: RevisionResourceItem[]) =>
        list.map((r) =>
          r.id === resource.id
            ? {
                ...r,
                progress: {
                  ...r.progress,
                  status: nextStatus,
                  completedAt: nextStatus === 'done' ? new Date().toISOString() : null,
                },
              }
            : r
        );
      return {
        ...prev,
        resources: {
          cours: updateList(prev.resources.cours),
          td: updateList(prev.resources.td),
          tp: updateList(prev.resources.tp),
          exam: updateList(prev.resources.exam),
          qcm_bank: updateList(prev.resources.qcm_bank),
        },
        stats: {
          ...prev.stats,
          completedCount: Math.max(
            0,
            prev.stats.completedCount + (nextStatus === 'done' ? 1 : -1)
          ),
        },
      };
    });

    try {
      await apiFetch('/api/revision/progress', {
        method: 'POST',
        body: JSON.stringify({ resourceId: resource.id, status: nextStatus }),
      });
      void loadModules(year);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.saveProgressError')
      );
      if (selectedSlug) void loadModuleDetail(selectedSlug);
    }
  }

  async function handleToggleBookmark(questionId: string) {
    try {
      const res = await apiFetch<{ questionId: string; isBookmarked: boolean }>(
        `/api/revision/questions/${encodeURIComponent(questionId)}/bookmark`,
        { method: 'POST' }
      );
      setQuestions((prev) =>
        prev
          .map((q) =>
            q.id === questionId
              ? { ...q, userState: { ...q.userState, isBookmarked: res.isBookmarked } }
              : q
          )
          .filter((q) => (qMode === 'bookmarks' ? q.userState.isBookmarked : true))
      );
      void loadModules(year);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.bookmarkError')
      );
    }
  }

  function handleOpenInStudio(resourceId: string) {
    onNavigate('studio', { resourceId });
  }

  function openResourceModal(resource: RevisionResourceItem) {
    setPreviewResource(resource);
  }

  async function handlePracticeResourceMcqs(resource: RevisionResourceItem) {
    if (resource.type === 'exam') {
      onOpenExamTarget({ studyYear: year, moduleId: resource.moduleId });
      return;
    }
    if (!onStartPracticeQuestions) {
      setQResourceId(resource.id);
      setQMode('all');
      setDetailTab('errors');
      return;
    }
    setStartingPracticeResourceId(resource.id);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ questions: Array<{ id: string }> }>(
        `/api/revision/questions?resourceId=${encodeURIComponent(resource.id)}&mode=all&limit=50`
      );
      const ids = res.questions.map((q) => q.id).filter(Boolean);
      if (ids.length > 0) {
        onStartPracticeQuestions(ids);
      } else {
        setQResourceId(resource.id);
        setQMode('all');
        setDetailTab('errors');
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('revisionHub.loadQuestionsError')
      );
    } finally {
      setStartingPracticeResourceId(null);
    }
  }

  function renderResourceCard(resource: RevisionResourceItem) {
    const isDone = resource.progress.status === 'done';
    return (
      <div
        key={resource.id}
        className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 transition-colors hover:border-[var(--ph-border-strong)] space-y-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              {resource.chapterOrder > 0 && resource.type === 'cours' ? (
                <span className="text-[11px] font-semibold text-[var(--ph-primary-text)] bg-[var(--ph-primary-soft)] px-1.5 py-0.5 rounded">
                  {t('revisionHub.chapterShort', { order: resource.chapterOrder })}
                </span>
              ) : null}
              {resource.sessionType ? (
                <span className="text-[11px] font-medium px-1.5 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]">
                  {localizeSessionType(resource.sessionType, locale)}
                </span>
              ) : null}
              <h4
                dir={detectTextDirection(resource.title, locale === 'ar' ? 'rtl' : 'ltr')}
                className="text-start text-sm font-semibold text-[var(--ph-text)] leading-snug"
              >
                <BidiText text={resource.title} />
              </h4>
            </div>
            <ResourceFormatBadge
              resource={resource}
              locale={locale}
              scanLabel={t('revisionHub.scanBadge')}
              draftLabel={t('revisionHub.draftBadge')}
            />
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isAdmin ? (
              <button
                type="button"
                onClick={() => {
                  setEditingResource(resource);
                  setAdminOpen(true);
                }}
                className="p-2 rounded-lg border border-[var(--ph-border)] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] cursor-pointer"
                title={t('revisionHub.editBtnTitle')}
                aria-label={t('revisionHub.editBtnTitle')}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => void toggleResourceProgress(resource)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer ${
                isDone
                  ? 'border-[var(--ph-success)]/50 bg-[var(--ph-success)]/10 text-[var(--ph-success)]'
                  : 'border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
              }`}
            >
              {isDone ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{t('revisionHub.statusDone')}</span>
                </>
              ) : (
                <>
                  <Circle className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">{t('revisionHub.markDone')}</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {resource.previewUrl ? (
            <Button
              type="button"
              size="sm"
              variant="primary"
              className="min-h-[40px]"
              onClick={() => openResourceModal(resource)}
            >
              <Eye className="h-3.5 w-3.5 shrink-0" />
              <span>{t('revisionHub.previewBtn')}</span>
            </Button>
          ) : null}

          <a
            href={resource.fileUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface-subtle)] transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
            <span>{t('revisionHub.openOnDrive')}</span>
          </a>

          {resource.downloadUrl ? (
            <a
              href={resource.downloadUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border)] px-3 py-1.5 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] transition-colors"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              <span>{t('revisionHub.downloadBtn')}</span>
            </a>
          ) : null}

          {resource.correctionUrl ? (
            <a
              href={resource.correctionUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-primary)]/40 bg-[var(--ph-primary-soft)] px-3 py-1.5 text-xs font-medium text-[var(--ph-primary-text)] hover:opacity-90 transition-opacity"
            >
              <FileCheck2 className="h-3.5 w-3.5 shrink-0" />
              <span>{t('revisionHub.viewCorrection')}</span>
            </a>
          ) : null}

          {resource.hasPublishedSummary ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-[40px]"
              onClick={() =>
                setSummaryModalResource({ id: resource.id, title: resource.title })
              }
            >
              <BookOpen className="h-3.5 w-3.5 shrink-0 text-[var(--ph-primary-text)]" />
              <span>{t('studioPublish.hubSummaryBtn')}</span>
              {resource.summaryLanguage ? (
                <span
                  dir="ltr"
                  className="rounded px-1 py-0.5 text-[10px] font-semibold bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]"
                >
                  {resource.summaryLanguage === 'mix'
                    ? 'Mix'
                    : resource.summaryLanguage.toUpperCase()}
                </span>
              ) : null}
            </Button>
          ) : null}

          {resource.linkedQuestionCount > 0 ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-[40px]"
              disabled={startingPracticeResourceId === resource.id}
              onClick={() => void handlePracticeResourceMcqs(resource)}
            >
              {startingPracticeResourceId === resource.id ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
              ) : resource.type === 'exam' ? (
                <Clock className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Layers className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>
                {resource.type === 'exam'
                  ? formatLinkedExamQcmButton(resource.linkedQuestionCount, locale)
                  : formatModuleQcmButton(resource.linkedQuestionCount, locale)}
              </span>
            </Button>
          ) : resource.type === 'cours' ? (
            <Button type="button" size="sm" variant="ghost" className="min-h-[40px]" disabled>
              <Layers className="h-3.5 w-3.5 shrink-0" />
              <span>{t('revisionHub.noLinkedMcq')}</span>
            </Button>
          ) : null}

          {resource.type === 'cours' ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="min-h-[40px]"
              onClick={() => handleOpenInStudio(resource.id)}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" />
              <span>{t('revisionHub.openInStudio')}</span>
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Bar */}
      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 sm:p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)] flex items-center justify-center shrink-0">
              <GraduationCap className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-[var(--ph-text)]">
                {t('revisionHub.title')}
              </h1>
              <p className="text-xs text-[var(--ph-text-muted)]">
                {t('revisionHub.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={onOpenClassicSrs}>
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t('revisionHub.flashcardsSrs')}</span>
            </Button>
            {isAdmin ? (
              <Button
                type="button"
                variant="primary"
                size="sm"
                onClick={() => {
                  setEditingResource(null);
                  setAdminOpen(true);
                }}
              >
                <Settings2 className="h-3.5 w-3.5" />
                <span>{t('revisionHub.adminManageResources')}</span>
              </Button>
            ) : null}
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {/* Year pills */}
            <div className="inline-flex flex-wrap rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
              {YEARS.map((y) => (
                <button
                  key={y}
                  type="button"
                  onClick={() => {
                    setYear(y);
                    closeModule({ replace: true });
                  }}
                  className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                    year === y
                      ? 'bg-[var(--ph-primary)] text-white'
                      : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                  }`}
                >
                  {formatYearOrdinal(y, locale)}
                </button>
              ))}
            </div>

            {/* Semester filter */}
            {!selectedSlug ? (
              <div className="inline-flex rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
                {(['all', 'S1', 'S2'] as const).map((sem) => (
                  <button
                    key={sem}
                    type="button"
                    onClick={() => setSemesterFilter(sem)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                      semesterFilter === sem
                        ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs border border-[var(--ph-border)]'
                        : 'text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                    }`}
                  >
                    {localizeSemester(sem, locale)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>

          {/* Search with Ctrl+K */}
          <div className="relative w-full lg:w-80">
            <Search className="h-4 w-4 text-[var(--ph-text-subtle)] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <Input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onFocus={() => setSearchFocused(true)}
              onBlur={() => setTimeout(() => setSearchFocused(false), 180)}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t('revisionHub.searchPlaceholder')}
              aria-label={t('revisionHub.searchAriaLabel')}
              className="ps-9 pe-14"
            />
            <span
              dir="ltr"
              className="hidden sm:inline-flex items-center absolute end-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono text-[var(--ph-text-subtle)] border border-[var(--ph-border)] rounded px-1.5 py-0.5 pointer-events-none"
            >
              Ctrl+K
            </span>

            {searchFocused && searchHits.length > 0 ? (
              <div className="absolute inset-x-0 mt-1.5 z-30 rounded-xl border border-[var(--ph-border-strong)] bg-[var(--ph-surface-elevated)] shadow-xl p-1.5 max-h-64 overflow-y-auto space-y-0.5">
                {searchHits.map((hit) => (
                  <button
                    key={hit.id}
                    type="button"
                    onMouseDown={() => {
                      setDetailTab(
                        hit.type === 'exam'
                          ? 'exam'
                          : hit.type === 'td' || hit.type === 'tp'
                            ? 'tdtp'
                            : 'cours'
                      );
                      openModule(hit.moduleSlug);
                      setSearchQuery('');
                    }}
                    className="w-full text-start rounded-lg px-2.5 py-2 hover:bg-[var(--ph-surface)] transition-colors cursor-pointer"
                  >
                    <p
                      dir={detectTextDirection(hit.title, locale === 'ar' ? 'rtl' : 'ltr')}
                      className="text-start text-xs font-medium text-[var(--ph-text)] truncate"
                    >
                      <BidiText text={hit.title} />
                    </p>
                    <p className="text-[11px] text-[var(--ph-text-muted)]">
                      {localizeModuleName(hit.moduleName, null, locale)} ·{' '}
                      {localizeResourceType(hit.type, locale)} ·{' '}
                      {formatResourceFormatLabel(hit.fileFormat, locale)}
                    </p>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-xl border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Module Detail View */}
      {selectedSlug ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => closeModule({ preferHistoryBack: true })}
            >
              <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
              <span>
                {t('revisionHub.allModulesForYear', {
                  year: formatYearHeaderLabel(year, locale),
                })}
              </span>
            </Button>
          </div>

          {loadingDetail ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-10 text-center text-sm text-[var(--ph-text-muted)]">
              {t('revisionHub.loadingModule')}
            </div>
          ) : detail ? (
            <>
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-semibold px-2 py-0.5 rounded bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                      {localizeSemester(detail.module.semester, locale)}
                    </span>
                    {detail.module.coefficient !== null ? (
                      <span className="text-xs text-[var(--ph-text-muted)]">
                        {t('revisionHub.coefLabel', { coef: detail.module.coefficient })}
                      </span>
                    ) : null}
                    {detail.module.hoursCours !== null ? (
                      <span className="text-xs text-[var(--ph-text-muted)]">
                        · {formatHoursLabel('cours', detail.module.hoursCours, locale)}
                      </span>
                    ) : null}
                    {detail.module.hoursTd !== null ? (
                      <span className="text-xs text-[var(--ph-text-muted)]">
                        · {formatHoursLabel('td', detail.module.hoursTd, locale)}
                      </span>
                    ) : null}
                  </div>
                  <h2 className="text-xl font-bold text-[var(--ph-text)]">
                    {localizeModuleName(detail.module.name, detail.module.nameAr, locale)}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-3 shrink-0">
                  <div className="text-end">
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('revisionHub.progressionLabel')}
                    </p>
                    <p className="text-sm font-bold text-[var(--ph-text)]">
                      {detail.stats.completedCount} / {detail.stats.totalPublishedResources}
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() =>
                      onOpenPracticeTarget({
                        studyYear: detail.module.yearLevel,
                        moduleId: detail.module.id,
                        chapterId: null,
                        filter: 'all',
                      })
                    }
                  >
                    <BookOpen className="h-3.5 w-3.5" />
                    <span>{t('revisionHub.practiceBtn')}</span>
                  </Button>
                  {isAdmin ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      onClick={() => {
                        setEditingResource(null);
                        setAdminOpen(true);
                      }}
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                      <span>{t('revisionHub.adminManageResources')}</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              <Tabs
                value={detailTab}
                onValueChange={(v) => {
                  setDetailTab(v as 'cours' | 'tdtp' | 'exam' | 'errors');
                  if (v !== 'errors') setQResourceId(null);
                }}
              >
                <TabsList className="w-full justify-start overflow-x-auto">
                  <TabsTrigger value="cours">
                    {t('revisionHub.tabCours', { count: detail.resources.cours.length })}
                  </TabsTrigger>
                  <TabsTrigger value="tdtp">
                    {t('revisionHub.tabTdTp', {
                      count: detail.resources.td.length + detail.resources.tp.length,
                    })}
                  </TabsTrigger>
                  <TabsTrigger value="exam">
                    {t('revisionHub.tabExam', { count: detail.resources.exam.length })}
                  </TabsTrigger>
                  <TabsTrigger value="errors">{t('revisionHub.tabErrors')}</TabsTrigger>
                </TabsList>

                <TabsContent value="cours" className="space-y-3 mt-4">
                  {detail.resources.cours.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                      {t('revisionHub.emptyCours')}
                    </div>
                  ) : (
                    detail.resources.cours.map(renderResourceCard)
                  )}
                </TabsContent>

                <TabsContent value="tdtp" className="space-y-5 mt-4">
                  {detail.resources.td.length === 0 && detail.resources.tp.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                      {t('revisionHub.emptyTdTp')}
                    </div>
                  ) : (
                    <>
                      {detail.resources.td.length > 0 ? (
                        <section className="space-y-2.5">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                            {t('revisionHub.tdSectionHeading')}
                          </h3>
                          {detail.resources.td.map(renderResourceCard)}
                        </section>
                      ) : null}
                      {detail.resources.tp.length > 0 ? (
                        <section className="space-y-2.5">
                          <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                            {t('revisionHub.tpSectionHeading')}
                          </h3>
                          {detail.resources.tp.map(renderResourceCard)}
                        </section>
                      ) : null}
                    </>
                  )}
                </TabsContent>

                <TabsContent value="exam" className="space-y-5 mt-4">
                  {examsByYear.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                      {t('revisionHub.emptyExam')}
                    </div>
                  ) : (
                    examsByYear.map(([yr, items]) => (
                      <section key={String(yr)} className="space-y-2.5">
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-text-subtle)]">
                          {yr === 'other'
                            ? t('revisionHub.examOtherHeading')
                            : t('revisionHub.examSessionHeading', { year: yr })}
                        </h3>
                        {items.map(renderResourceCard)}
                      </section>
                    ))
                  )}
                </TabsContent>

                <TabsContent value="errors" className="space-y-4 mt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="inline-flex rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setQResourceId(null);
                          setQMode('errors');
                        }}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                          qMode === 'errors' && !qResourceId
                            ? 'bg-[var(--ph-primary)] text-white'
                            : 'text-[var(--ph-text-muted)]'
                        }`}
                      >
                        {t('revisionHub.filterMyErrors')}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setQResourceId(null);
                          setQMode('bookmarks');
                        }}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                          qMode === 'bookmarks' && !qResourceId
                            ? 'bg-[var(--ph-primary)] text-white'
                            : 'text-[var(--ph-text-muted)]'
                        }`}
                      >
                        {t('revisionHub.filterBookmarks')}
                      </button>
                      {qResourceId ? (
                        <button
                          type="button"
                          onClick={() => setQMode('all')}
                          className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                            qMode === 'all'
                              ? 'bg-[var(--ph-primary)] text-white'
                              : 'text-[var(--ph-text-muted)]'
                          }`}
                        >
                          {t('revisionHub.filterCourseMcqs')}
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {loadingQuestions ? (
                    <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                      {t('revisionHub.loadingQuestions')}
                    </div>
                  ) : questions.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                      {qMode === 'errors'
                        ? t('revisionHub.emptyErrors')
                        : qMode === 'bookmarks'
                          ? t('revisionHub.emptyBookmarks')
                          : t('revisionHub.emptyLinkedQuestions')}
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {questions.map((q) => {
                        const revealed = revealedIds.has(q.id);
                        return (
                          <div
                            key={q.id}
                            className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3"
                          >
                            <div className="flex items-start justify-between gap-3">
                              <div className="space-y-1.5 min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                  <span className="rounded px-1.5 py-0.5 border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] font-semibold text-[var(--ph-text-muted)]">
                                    {q.questionType}
                                  </span>
                                  {q.userState.wrongCount > 0 ? (
                                    <span className="rounded px-1.5 py-0.5 bg-[var(--ph-danger-soft)] text-[var(--ph-danger)] font-medium">
                                      {formatShortErrorCount(q.userState.wrongCount, locale)}
                                    </span>
                                  ) : null}
                                  {!q.hasOfficialCorrige ? (
                                    <span className="rounded px-1.5 py-0.5 border border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                      {t('revisionHub.noOfficialKeyAi')}
                                    </span>
                                  ) : null}
                                </div>
                                {(() => {
                                  const stemDir = detectTextDirection(
                                    q.stem,
                                    locale === 'ar' ? 'rtl' : 'ltr'
                                  );
                                  return (
                                    <div
                                      dir={stemDir}
                                      className="text-start text-sm font-medium text-[var(--ph-text)]"
                                    >
                                      <RichMathText content={q.stem} dir={stemDir} />
                                    </div>
                                  );
                                })()}
                              </div>
                              <button
                                type="button"
                                onClick={() => void handleToggleBookmark(q.id)}
                                className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                                  q.userState.isBookmarked
                                    ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]'
                                    : 'border-[var(--ph-border)] text-[var(--ph-text-muted)] hover:text-[var(--ph-text)]'
                                }`}
                                title={
                                  q.userState.isBookmarked
                                    ? t('revisionHub.removeBookmarkTitle')
                                    : t('revisionHub.addBookmarkTitle')
                                }
                                aria-label={
                                  q.userState.isBookmarked
                                    ? t('revisionHub.removeBookmarkTitle')
                                    : t('revisionHub.addBookmarkTitle')
                                }
                              >
                                <Bookmark
                                  className={`h-4 w-4 ${q.userState.isBookmarked ? 'fill-current' : ''}`}
                                />
                              </button>
                            </div>

                            <div className="space-y-1.5">
                              {q.options.map((opt) => (
                                <div
                                  key={opt.label}
                                  className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                                    revealed && opt.isCorrect
                                      ? 'border-[var(--ph-success)]/50 bg-[var(--ph-success)]/10 text-[var(--ph-text)]'
                                      : 'border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]'
                                  }`}
                                >
                                  <span dir="ltr" className="font-semibold shrink-0">
                                    {opt.label}.
                                  </span>
                                  {(() => {
                                    const optDir = detectTextDirection(
                                      opt.optionText,
                                      locale === 'ar' ? 'rtl' : 'ltr'
                                    );
                                    return (
                                      <div dir={optDir} className="flex-1 min-w-0 text-start">
                                        <RichMathText content={opt.optionText} dir={optDir} />
                                      </div>
                                    );
                                  })()}
                                  {revealed ? (
                                    opt.isCorrect ? (
                                      <CheckCircle2 className="h-4 w-4 text-[var(--ph-success)] shrink-0" />
                                    ) : (
                                      <XCircle className="h-4 w-4 text-[var(--ph-text-subtle)] shrink-0" />
                                    )
                                  ) : null}
                                </div>
                              ))}
                            </div>

                            <div className="flex items-center justify-between gap-2 pt-1">
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() =>
                                  setRevealedIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(q.id)) next.delete(q.id);
                                    else next.add(q.id);
                                    return next;
                                  })
                                }
                              >
                                {revealed
                                  ? t('revisionHub.hideCorrection')
                                  : t('revisionHub.showCorrection')}
                              </Button>
                            </div>

                            {revealed && q.explanation
                              ? (() => {
                                  const expDir = detectTextDirection(
                                    q.explanation,
                                    locale === 'ar' ? 'rtl' : 'ltr'
                                  );
                                  return (
                                    <div
                                      dir={expDir}
                                      className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-3 text-start text-xs text-[var(--ph-text-muted)]"
                                    >
                                      <RichMathText content={q.explanation} dir={expDir} />
                                    </div>
                                  );
                                })()
                              : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </TabsContent>
              </Tabs>
            </>
          ) : null}
        </div>
      ) : (
        /* Modules Grid */
        <div>
          {loadingModules ? (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {[1, 2, 3, 4, 5, 6].map((i) => (
                <div
                  key={i}
                  className="h-44 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] animate-pulse"
                />
              ))}
            </div>
          ) : filteredModules.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--ph-border)] bg-[var(--ph-surface)] p-10 text-center space-y-2">
              <FolderOpen className="h-8 w-8 mx-auto text-[var(--ph-text-subtle)]" />
              <p className="text-sm font-medium text-[var(--ph-text)]">
                {t('revisionHub.emptyModulesTitle')}
              </p>
              <p className="text-xs text-[var(--ph-text-muted)]">
                {t('revisionHub.emptyModulesSubtitle')}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {filteredModules.map((mod) => {
                const { stats } = mod;
                const progressPct =
                  stats.totalPublishedResources > 0
                    ? Math.round((stats.completedCount / stats.totalPublishedResources) * 100)
                    : 0;
                return (
                  <button
                    key={mod.id}
                    type="button"
                    onClick={() => {
                      setDetailTab('cours');
                      openModule(mod.slug);
                    }}
                    className="group text-start rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 transition-all hover:border-[var(--ph-primary)] hover:bg-[var(--ph-surface-elevated)] flex flex-col justify-between gap-4 cursor-pointer"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <span className="inline-flex items-center rounded px-1.5 py-0.5 text-[11px] font-semibold bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]">
                          {localizeSemester(mod.semester, locale)}
                        </span>
                        {stats.wrongCount > 0 ? (
                          <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]">
                            <AlertTriangle className="h-3 w-3" />
                            <span>{formatErrorCount(stats.wrongCount, locale)}</span>
                          </span>
                        ) : null}
                      </div>

                      <div>
                        <h3 className="text-base font-semibold text-[var(--ph-text)] group-hover:text-[var(--ph-primary-text)] transition-colors line-clamp-2">
                          {localizeModuleName(mod.name, mod.nameAr, locale)}
                        </h3>
                        <p className="mt-1 text-xs text-[var(--ph-text-muted)]">
                          {[
                            mod.coefficient !== null
                              ? t('revisionHub.coefLabel', { coef: mod.coefficient })
                              : null,
                            mod.hoursCours !== null
                              ? formatHoursLabel('cours', mod.hoursCours, locale)
                              : null,
                            mod.hoursTd !== null
                              ? formatHoursLabel('td', mod.hoursTd, locale)
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ') || mod.code}
                        </p>
                      </div>
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--ph-text-muted)]">
                        <span className="inline-flex items-center gap-1">
                          <FileText className="h-3 w-3" />
                          {formatLectureCount(stats.totalCours, locale)}
                        </span>
                        <span>· {formatTdTpCount(stats.totalTd + stats.totalTp, locale)}</span>
                        <span>· {formatExamCount(stats.totalExam, locale)}</span>
                      </div>

                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="text-[var(--ph-text-muted)]">
                            {formatViewedProgress(
                              stats.completedCount,
                              stats.totalPublishedResources,
                              locale
                            )}
                          </span>
                          <span className="font-medium text-[var(--ph-text)]">
                            {formatAccuracyBadge(stats.accuracyPct, locale)}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--ph-surface-subtle)] overflow-hidden">
                          <div
                            className="h-full rounded-full bg-[var(--ph-primary)] transition-all"
                            style={{ width: `${progressPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Embedded Drive Preview Modal */}
      <Dialog
        open={Boolean(previewResource)}
        onOpenChange={(open) => {
          if (!open) {
            setPreviewResource(null);
          }
        }}
      >
        <DialogContent
          title={previewResource?.title ?? t('revisionHub.previewModalFallbackTitle')}
          className="max-w-5xl"
        >
          {previewResource ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--ph-border)]">
                <div className="flex flex-wrap items-center gap-2">
                  <a
                    href={previewResource.fileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] bg-[var(--ph-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--ph-primary-hover)]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    <span>{t('revisionHub.openOnDrive')}</span>
                  </a>
                  {previewResource.downloadUrl ? (
                    <a
                      href={previewResource.downloadUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-[var(--ph-radius-control)] border border-[var(--ph-border-strong)] px-3 py-1.5 text-xs font-medium text-[var(--ph-text)] hover:bg-[var(--ph-surface-elevated)]"
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>{t('revisionHub.downloadBtn')}</span>
                    </a>
                  ) : null}
                </div>
                <span className="text-[11px] text-[var(--ph-text-subtle)]">
                  {t('revisionHub.previewMobileHint')}
                </span>
              </div>

              {previewResource.previewUrl ? (
                <iframe
                  title={previewResource.title}
                  src={previewResource.previewUrl}
                  className="w-full h-[65dvh] rounded-lg border border-[var(--ph-border)] bg-white"
                  sandbox="allow-scripts allow-same-origin allow-popups"
                  allow="autoplay"
                />
              ) : (
                <div className="rounded-lg border border-[var(--ph-border)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                  {t('revisionHub.previewUnavailable')}
                </div>
              )}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Published Chapter Summary Modal */}
      <ChapterSummaryModal
        resourceId={summaryModalResource?.id ?? null}
        resourceTitle={summaryModalResource?.title ?? ''}
        onClose={() => setSummaryModalResource(null)}
      />

      {/* Admin-only Quick Add / Edit Drawer */}
      {isAdmin ? (
        <RevisionAdminDrawer
          open={adminOpen}
          onOpenChange={setAdminOpen}
          modules={modules}
          activeYear={year}
          selectedModuleId={detail?.module.id ?? null}
          editingResource={editingResource}
          existingResources={allModuleResources}
          onSaved={async () => {
            await loadModules(year);
            if (selectedSlug) {
              await loadModuleDetail(selectedSlug);
            }
          }}
        />
      ) : null}
    </div>
  );
}
