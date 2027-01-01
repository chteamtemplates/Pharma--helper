import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Compass,
  Lightbulb,
  Loader2,
  Pencil,
  Search,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { useI18n } from '../i18n/I18nContext';
import { apiFetch, ApiClientError } from '../lib/api';
import {
  formatYearOrdinal,
  localizeModuleName,
  localizeResourceType,
} from '../lib/i18nFormat';
import { detectTextDirection } from '../lib/bidi';
import { BidiText } from './BidiText';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';

export type PublishLanguage = 'mix' | 'fr' | 'ar' | 'en';

export interface PublishQuizQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourceQuote: string;
}

export interface PublishSummaryPayload {
  hookTitle: string;
  storyIntro: string;
  bigPicture: string;
  keyTakeaways: string[];
  whyItMatters: string;
}

export interface ChapterSearchOption {
  id: string;
  title: string;
  type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
  chapterOrder: number;
  moduleId: string;
  moduleName: string;
  moduleNameAr: string;
  moduleCode: string;
  moduleSlug: string;
  yearLevel: number;
  linkedQcmCount: number;
  hasPublishedSummary: boolean;
  summaryLanguage: PublishLanguage | null;
}

export interface ArtifactPublicationRecord {
  id: string;
  artifactId: string | null;
  resourceId: string;
  kind: 'quiz' | 'summary';
  language: PublishLanguage;
  publishedCount: number;
  createdAt: string;
  updatedAt: string;
  resourceTitle: string;
  resourceType: string;
  moduleId: string;
  moduleName: string;
  moduleNameAr: string;
  moduleSlug: string;
  yearLevel: number;
}

interface LinkedResourceHint {
  id: string;
  title: string;
  module_id: string;
  module_name: string;
  module_name_ar: string;
  module_slug: string;
  year_level: number;
  type: 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
}

interface StudioPublishModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  artifactId: string;
  kind: 'quiz' | 'summary';
  language: PublishLanguage;
  quizQuestions?: PublishQuizQuestion[];
  summaryPayload?: PublishSummaryPayload;
  linkedResource?: LinkedResourceHint | null;
  existingPublications: ArtifactPublicationRecord[];
  onPublished: (nextPublications: ArtifactPublicationRecord[]) => void;
}

const OPTION_LABELS = ['A', 'B', 'C', 'D'] as const;

function langBadgeLabel(lang: PublishLanguage): string {
  if (lang === 'mix') return 'Mix';
  return lang.toUpperCase();
}

export function StudioPublishModal({
  open,
  onOpenChange,
  artifactId,
  kind,
  language,
  quizQuestions = [],
  summaryPayload,
  linkedResource = null,
  existingPublications,
  onPublished,
}: StudioPublishModalProps) {
  const { locale, t } = useI18n();

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ChapterSearchOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedResource, setSelectedResource] = useState<ChapterSearchOption | null>(null);

  // Quiz checklist & inline editing state
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editedMap, setEditedMap] = useState<
    Record<number, { question: string; explanation: string; correctIndex: number }>
  >({});

  // Submission & status feedback
  const [submitting, setSubmitting] = useState(false);
  const [unpublishingId, setUnpublishingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [localPubs, setLocalPubs] = useState<ArtifactPublicationRecord[]>(existingPublications);

  useEffect(() => {
    setLocalPubs(existingPublications);
  }, [existingPublications]);

  // Reset modal state on open
  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setEditingIndex(null);
    setEditedMap({});
    setSelectedIndices(new Set(quizQuestions.map((_q, i) => i)));
    setSearchQuery('');

    if (linkedResource) {
      setSelectedResource({
        id: linkedResource.id,
        title: linkedResource.title,
        type: linkedResource.type,
        chapterOrder: 0,
        moduleId: linkedResource.module_id,
        moduleName: linkedResource.module_name,
        moduleNameAr: linkedResource.module_name_ar,
        moduleCode: '',
        moduleSlug: linkedResource.module_slug,
        yearLevel: linkedResource.year_level,
        linkedQcmCount: 0,
        hasPublishedSummary: false,
        summaryLanguage: null,
      });
    } else if (existingPublications.length > 0) {
      const first = existingPublications[0];
      setSelectedResource({
        id: first.resourceId,
        title: first.resourceTitle,
        type: (first.resourceType as ChapterSearchOption['type']) || 'cours',
        chapterOrder: 0,
        moduleId: first.moduleId,
        moduleName: first.moduleName,
        moduleNameAr: first.moduleNameAr,
        moduleCode: '',
        moduleSlug: first.moduleSlug,
        yearLevel: first.yearLevel,
        linkedQcmCount: 0,
        hasPublishedSummary: first.kind === 'summary',
        summaryLanguage: first.kind === 'summary' ? first.language : null,
      });
    } else {
      setSelectedResource(null);
    }
  }, [open, artifactId, linkedResource, existingPublications, quizQuestions.length]);

  // Fetch initial searchable chapter list (and hydrate live hasPublishedSummary / linkedQcmCount)
  const fetchResources = useCallback(async (q: string) => {
    setSearching(true);
    try {
      const params = new URLSearchParams({ limit: '20' });
      if (q.trim()) params.set('q', q.trim());
      const res = await apiFetch<{ resources: ChapterSearchOption[] }>(
        `/api/admin/studio/resources/search?${params.toString()}`
      );
      const list = Array.isArray(res.resources) ? res.resources : [];
      setSearchResults(list);
      setSelectedResource((prev) => {
        if (!prev) return null;
        const match = list.find((item) => item.id === prev.id);
        return match ?? prev;
      });
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      void fetchResources(searchQuery);
    }, 180);
    return () => window.clearTimeout(timer);
  }, [open, searchQuery, fetchResources]);

  const refreshSelectedMeta = useCallback(
    async (resourceId: string, titleFallback: string) => {
      try {
        const res = await apiFetch<{ resources: ChapterSearchOption[] }>(
          `/api/admin/studio/resources/search?q=${encodeURIComponent(titleFallback.slice(0, 60))}&limit=10`
        );
        const match = res.resources.find((r) => r.id === resourceId);
        if (match) setSelectedResource(match);
      } catch {
        // Non-blocking
      }
    },
    []
  );

  useEffect(() => {
    if (!open || !linkedResource) return;
    void refreshSelectedMeta(linkedResource.id, linkedResource.title);
  }, [open, linkedResource, refreshSelectedMeta]);

  const matchingExistingPub = useMemo(
    () =>
      selectedResource
        ? localPubs.find((p) => p.resourceId === selectedResource.id) ?? null
        : null,
    [localPubs, selectedResource]
  );

  const selectedCount = selectedIndices.size;
  const allSelected = quizQuestions.length > 0 && selectedCount === quizQuestions.length;

  function toggleQuestion(idx: number) {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }

  function toggleAllQuestions() {
    if (allSelected) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(quizQuestions.map((_q, i) => i)));
    }
  }

  function getDisplayItem(idx: number): PublishQuizQuestion {
    const base = quizQuestions[idx];
    const edit = editedMap[idx];
    if (!edit) return base;
    return {
      ...base,
      question: edit.question,
      explanation: edit.explanation,
      correctIndex: edit.correctIndex,
    };
  }

  function updateEditField(
    idx: number,
    patch: Partial<{ question: string; explanation: string; correctIndex: number }>
  ) {
    const base = quizQuestions[idx];
    setEditedMap((prev) => {
      const current = prev[idx] ?? {
        question: base.question,
        explanation: base.explanation,
        correctIndex: base.correctIndex,
      };
      return {
        ...prev,
        [idx]: {
          ...current,
          ...patch,
        },
      };
    });
  }

  async function refreshArtifactPublications() {
    try {
      const res = await apiFetch<{ publications: ArtifactPublicationRecord[] }>(
        `/api/admin/studio/artifacts/${encodeURIComponent(artifactId)}/publications`
      );
      const next = Array.isArray(res.publications) ? res.publications : [];
      setLocalPubs(next);
      onPublished(next);
      return next;
    } catch {
      return localPubs;
    }
  }

  async function handlePublish() {
    if (!selectedResource) {
      setErrorMsg(t('studioPublish.selectChapterRequired'));
      return;
    }
    if (kind === 'quiz' && selectedCount === 0) {
      setErrorMsg(t('studioPublish.selectOneQuestionRequired'));
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const bodyPayload: Record<string, unknown> = {
        resourceId: selectedResource.id,
      };

      if (kind === 'quiz') {
        const sortedIndices = Array.from(selectedIndices).sort((a, b) => a - b);
        bodyPayload.selectedIndices = sortedIndices;
        const editedItems = sortedIndices
          .filter((idx) => Boolean(editedMap[idx]))
          .map((idx) => {
            const edit = editedMap[idx];
            return {
              index: idx,
              question: edit.question.trim(),
              explanation: edit.explanation.trim(),
              correctIndex: edit.correctIndex,
            };
          })
          .filter((item) => item.question.length > 0);
        if (editedItems.length > 0) {
          bodyPayload.editedItems = editedItems;
        }
      } else {
        bodyPayload.replaceSummary = true;
      }

      const res = await apiFetch<{
        publishedCount: number;
        skippedDuplicates: number;
        replacedExisting?: boolean;
        linkedQcmCount: number;
        hasPublishedSummary?: boolean;
        summaryLanguage?: PublishLanguage;
      }>(`/api/admin/studio/artifacts/${encodeURIComponent(artifactId)}/publish`, {
        method: 'POST',
        body: JSON.stringify(bodyPayload),
      });

      if (kind === 'quiz') {
        setSuccessMsg(
          res.skippedDuplicates > 0
            ? t('studioPublish.quizPublishedWithSkipped', {
                published: res.publishedCount,
                skipped: res.skippedDuplicates,
                total: res.linkedQcmCount,
              })
            : t('studioPublish.quizPublishedSuccess', {
                published: res.publishedCount,
                total: res.linkedQcmCount,
              })
        );
        setSelectedResource((prev) =>
          prev ? { ...prev, linkedQcmCount: res.linkedQcmCount } : prev
        );
      } else {
        setSuccessMsg(
          res.replacedExisting
            ? t('studioPublish.summaryReplacedSuccess')
            : t('studioPublish.summaryPublishedSuccess')
        );
        setSelectedResource((prev) =>
          prev
            ? {
                ...prev,
                hasPublishedSummary: true,
                summaryLanguage: res.summaryLanguage ?? language,
              }
            : prev
        );
      }

      await refreshArtifactPublications();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('studioPublish.publishError')
      );
    } finally {
      setSubmitting(false);
    }
  }

  async function handleUnpublish(pub: ArtifactPublicationRecord) {
    if (!window.confirm(t('studioPublish.unpublishConfirm'))) return;
    setUnpublishingId(pub.id);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await apiFetch<{
        deletedQuestionsCount: number;
        retiredQuestionsCount: number;
        removedSummary: boolean;
        linkedQcmCount: number;
      }>(`/api/admin/studio/publications/${encodeURIComponent(pub.id)}`, {
        method: 'DELETE',
      });

      if (pub.kind === 'summary') {
        setSuccessMsg(t('studioPublish.unpublishSummaryDone'));
        if (selectedResource?.id === pub.resourceId) {
          setSelectedResource((prev) =>
            prev ? { ...prev, hasPublishedSummary: false, summaryLanguage: null } : prev
          );
        }
      } else {
        setSuccessMsg(
          t('studioPublish.unpublishQuizDone', {
            deleted: res.deletedQuestionsCount,
            retired: res.retiredQuestionsCount,
          })
        );
        if (selectedResource?.id === pub.resourceId) {
          setSelectedResource((prev) =>
            prev ? { ...prev, linkedQcmCount: res.linkedQcmCount } : prev
          );
        }
      }
      await refreshArtifactPublications();
    } catch (err) {
      setErrorMsg(
        err instanceof ApiClientError ? err.message : t('studioPublish.unpublishError')
      );
    } finally {
      setUnpublishingId(null);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={
          kind === 'quiz'
            ? t('studioPublish.modalTitleQuiz')
            : t('studioPublish.modalTitleSummary')
        }
        description={t('studioPublish.modalSubtitle')}
        className="max-w-3xl"
      >
        <div className="space-y-5">
          {/* Chapter Target Picker */}
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-3.5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label
                htmlFor="studio-publish-chapter-search"
                className="text-xs font-semibold text-[var(--ph-text)]"
              >
                {t('studioPublish.targetChapterLabel')}
              </label>
              <span
                dir="ltr"
                className="inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold bg-[var(--ph-primary-soft)] text-[var(--ph-primary-text)]"
              >
                {langBadgeLabel(language)}
              </span>
            </div>

            {selectedResource ? (
              <div className="flex items-start justify-between gap-3 rounded-lg border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]/50 p-3">
                <div className="min-w-0 space-y-0.5">
                  <p dir="auto" className="text-sm font-semibold text-[var(--ph-text)] leading-snug">
                    {selectedResource.title}
                  </p>
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {localizeModuleName(
                      selectedResource.moduleName,
                      selectedResource.moduleNameAr,
                      locale
                    )}{' '}
                    · {formatYearOrdinal(selectedResource.yearLevel, locale)} ·{' '}
                    {localizeResourceType(selectedResource.type, locale)}
                    {selectedResource.linkedQcmCount > 0 ? (
                      <>
                        {' '}
                        ·{' '}
                        <span dir="ltr" className="font-medium text-[var(--ph-text)]">
                          {selectedResource.linkedQcmCount} QCM
                        </span>
                      </>
                    ) : null}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedResource(null)}
                  className="shrink-0 text-xs font-medium text-[var(--ph-primary-text)] hover:underline cursor-pointer"
                >
                  {t('studioPublish.changeChapterBtn')}
                </button>
              </div>
            ) : null}

            <div className="relative">
              <Search className="h-4 w-4 text-[var(--ph-text-subtle)] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id="studio-publish-chapter-search"
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('studioPublish.searchChapterPlaceholder')}
                className="w-full min-h-[40px] rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] ps-9 pe-3 text-base md:text-sm text-[var(--ph-text)] placeholder:text-[var(--ph-text-subtle)] focus:border-[var(--ph-primary)] focus:outline-none"
              />
            </div>

            {searching ? (
              <div className="flex items-center gap-2 text-xs text-[var(--ph-text-muted)] py-1">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                <span>{t('studioPublish.searchingChapters')}</span>
              </div>
            ) : searchResults.length > 0 && (!selectedResource || searchQuery.trim().length > 0) ? (
              <div className="max-h-44 overflow-y-auto rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] divide-y divide-[var(--ph-border)]">
                {searchResults.map((item) => {
                  const isPicked = selectedResource?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setSelectedResource(item);
                        setSearchQuery('');
                        setErrorMsg(null);
                      }}
                      className={`w-full text-start px-3 py-2 flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        isPicked
                          ? 'bg-[var(--ph-primary-soft)]'
                          : 'hover:bg-[var(--ph-surface-elevated)]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p dir="auto" className="text-xs font-medium text-[var(--ph-text)] truncate">
                          {item.title}
                        </p>
                        <p className="text-[11px] text-[var(--ph-text-muted)] truncate">
                          {localizeModuleName(item.moduleName, item.moduleNameAr, locale)} ·{' '}
                          {formatYearOrdinal(item.yearLevel, locale)} ·{' '}
                          {localizeResourceType(item.type, locale)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {item.hasPublishedSummary ? (
                          <span className="rounded px-1.5 py-0.5 text-[10px] font-medium border border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                            {t('studioPublish.hasSummaryTag')}
                          </span>
                        ) : null}
                        {item.linkedQcmCount > 0 ? (
                          <span
                            dir="ltr"
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] text-[var(--ph-text-muted)]"
                          >
                            {item.linkedQcmCount} QCM
                          </span>
                        ) : null}
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : !selectedResource && searchResults.length === 0 ? (
              <p className="text-xs text-[var(--ph-text-muted)]">
                {t('studioPublish.noChaptersFound')}
              </p>
            ) : null}

            {/* Existing publication status banner for selected chapter */}
            {matchingExistingPub ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    {matchingExistingPub.kind === 'quiz'
                      ? t('studioPublish.alreadyPublishedQuizInfo', {
                          count: matchingExistingPub.publishedCount,
                        })
                      : t('studioPublish.alreadyPublishedSummaryInfo')}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={unpublishingId === matchingExistingPub.id}
                  onClick={() => void handleUnpublish(matchingExistingPub)}
                  className="inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-[var(--ph-danger)] hover:bg-[var(--ph-danger-soft)] disabled:opacity-50 cursor-pointer"
                >
                  {unpublishingId === matchingExistingPub.id ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Trash2 className="h-3 w-3" />
                  )}
                  <span>{t('studioPublish.unpublishBtn')}</span>
                </button>
              </div>
            ) : null}
          </div>

          {/* QUIZ Preview & Selection Checklist */}
          {kind === 'quiz' ? (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-[var(--ph-text)]">
                  {t('studioPublish.quizSelectCount', {
                    selected: selectedCount,
                    total: quizQuestions.length,
                  })}
                </p>
                <button
                  type="button"
                  onClick={toggleAllQuestions}
                  className="text-xs font-medium text-[var(--ph-primary-text)] hover:underline cursor-pointer"
                >
                  {allSelected
                    ? t('studioPublish.deselectAll')
                    : t('studioPublish.selectAll')}
                </button>
              </div>

              <div className="max-h-[42dvh] overflow-y-auto space-y-2.5 pe-1">
                {quizQuestions.map((_base, idx) => {
                  const checked = selectedIndices.has(idx);
                  const isEditing = editingIndex === idx;
                  const item = getDisplayItem(idx);
                  return (
                    <div
                      key={idx}
                      className={`rounded-xl border p-3.5 space-y-2.5 transition-colors ${
                        checked
                          ? 'border-[var(--ph-primary-border)] bg-[var(--ph-surface-elevated)]'
                          : 'border-[var(--ph-border)] bg-[var(--ph-surface)] opacity-70'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <label className="flex items-start gap-2.5 cursor-pointer min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleQuestion(idx)}
                            className="mt-1 h-4 w-4 accent-[var(--ph-primary)] shrink-0 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex items-center gap-2">
                              <span
                                dir="ltr"
                                className="text-[11px] font-bold text-[var(--ph-primary-text)] tabular-nums"
                              >
                                #{idx + 1}
                              </span>
                              {editedMap[idx] ? (
                                <span className="rounded px-1.5 py-0.5 text-[10px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300">
                                  {t('studioPublish.editedBadge')}
                                </span>
                              ) : null}
                            </div>
                            {!isEditing ? (
                              <p
                                dir={detectTextDirection(item.question)}
                                className="text-start text-sm font-medium text-[var(--ph-text)] leading-snug"
                              >
                                <BidiText text={item.question} />
                              </p>
                            ) : null}
                          </div>
                        </label>
                        <button
                          type="button"
                          onClick={() => setEditingIndex(isEditing ? null : idx)}
                          className="inline-flex items-center gap-1 rounded-md border border-[var(--ph-border)] px-2 py-1 text-[11px] font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] hover:border-[var(--ph-border-strong)] shrink-0 cursor-pointer"
                        >
                          {isEditing ? (
                            <>
                              <Check className="h-3 w-3" />
                              <span>{t('studioPublish.doneEditBtn')}</span>
                            </>
                          ) : (
                            <>
                              <Pencil className="h-3 w-3" />
                              <span>{t('studioPublish.editBtn')}</span>
                            </>
                          )}
                        </button>
                      </div>

                      {isEditing ? (
                        <div className="space-y-2.5 ps-6">
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                              {t('studioPublish.editQuestionLabel')}
                            </label>
                            <textarea
                              dir="auto"
                              rows={2}
                              value={item.question}
                              onChange={(e) => updateEditField(idx, { question: e.target.value })}
                              className="w-full rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-base md:text-sm text-[var(--ph-text)] focus:border-[var(--ph-primary)] focus:outline-none"
                            />
                          </div>
                          <div className="space-y-1">
                            <span className="block text-[11px] font-medium text-[var(--ph-text-muted)]">
                              {t('studioPublish.editCorrectOptionLabel')}
                            </span>
                            <div className="flex flex-wrap gap-1.5">
                              {OPTION_LABELS.map((label, optIdx) => (
                                <button
                                  key={label}
                                  type="button"
                                  onClick={() => updateEditField(idx, { correctIndex: optIdx })}
                                  className={`px-2.5 py-1 rounded-md border text-xs font-semibold cursor-pointer ${
                                    item.correctIndex === optIdx
                                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                                      : 'border-[var(--ph-border)] text-[var(--ph-text-muted)]'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                          </div>
                          <div className="space-y-1">
                            <label className="text-[11px] font-medium text-[var(--ph-text-muted)]">
                              {t('studioPublish.editExplanationLabel')}
                            </label>
                            <textarea
                              dir="auto"
                              rows={2}
                              value={item.explanation}
                              onChange={(e) =>
                                updateEditField(idx, { explanation: e.target.value })
                              }
                              className="w-full rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5 text-base md:text-sm text-[var(--ph-text)] focus:border-[var(--ph-primary)] focus:outline-none"
                            />
                          </div>
                        </div>
                      ) : (
                        <div className="ps-6 space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                            {item.options.map((opt, optIdx) => {
                              const isCorrect = optIdx === item.correctIndex;
                              return (
                                <div
                                  key={optIdx}
                                  dir={detectTextDirection(opt)}
                                  className={`flex items-start gap-1.5 rounded-md border px-2 py-1 text-xs ${
                                    isCorrect
                                      ? 'border-emerald-500/40 bg-emerald-500/10 text-[var(--ph-text)] font-medium'
                                      : 'border-[var(--ph-border)] bg-[var(--ph-surface)] text-[var(--ph-text-muted)]'
                                  }`}
                                >
                                  <span dir="ltr" className="font-bold shrink-0">
                                    {OPTION_LABELS[optIdx]}.
                                  </span>
                                  <span className="min-w-0 flex-1 text-start break-words">
                                    <BidiText text={opt} />
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                          <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                            <strong className="text-[var(--ph-text)]">
                              {t('studioPublish.explanationPrefix')}
                            </strong>{' '}
                            <bdi dir={detectTextDirection(item.explanation)}>
                              <BidiText text={item.explanation} />
                            </bdi>
                          </p>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : summaryPayload ? (
            /* SUMMARY Preview */
            <div className="space-y-3">
              {selectedResource?.hasPublishedSummary ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>{t('studioPublish.replaceSummaryWarning')}</span>
                </div>
              ) : null}

              <div className="max-h-[42dvh] overflow-y-auto rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-elevated)] p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-[var(--ph-primary-text)] shrink-0" />
                  <h4
                    dir={detectTextDirection(summaryPayload.hookTitle)}
                    className="min-w-0 flex-1 text-start text-sm font-bold text-[var(--ph-text)]"
                  >
                    <BidiText text={summaryPayload.hookTitle} />
                  </h4>
                </div>
                <p
                  dir={detectTextDirection(summaryPayload.storyIntro)}
                  className="text-start text-xs leading-relaxed text-[var(--ph-text-muted)] whitespace-pre-wrap"
                >
                  <BidiText text={summaryPayload.storyIntro} />
                </p>
                <div className="rounded-lg border border-[var(--ph-primary-border)] bg-[var(--ph-primary-soft)]/50 p-3 flex items-start gap-2">
                  <Compass className="h-4 w-4 text-[var(--ph-primary-text)] shrink-0 mt-0.5" />
                  <p
                    dir={detectTextDirection(summaryPayload.bigPicture)}
                    className="min-w-0 flex-1 text-start text-xs leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap"
                  >
                    <BidiText text={summaryPayload.bigPicture} />
                  </p>
                </div>
                <ul className="space-y-1.5">
                  {summaryPayload.keyTakeaways.map((point, idx) => (
                    <li
                      key={idx}
                      dir={detectTextDirection(point)}
                      className="flex items-start gap-2 text-xs text-[var(--ph-text)]"
                    >
                      <span
                        dir="ltr"
                        className="inline-flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded bg-[var(--ph-primary-soft)] text-[10px] font-bold text-[var(--ph-primary-text)]"
                      >
                        {idx + 1}
                      </span>
                      <span className="min-w-0 flex-1 text-start leading-relaxed">
                        <BidiText text={point} />
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/5 p-3 flex items-start gap-2">
                  <Lightbulb className="h-4 w-4 text-emerald-500 shrink-0 mt-0.5" />
                  <p
                    dir={detectTextDirection(summaryPayload.whyItMatters)}
                    className="min-w-0 flex-1 text-start text-xs leading-relaxed text-[var(--ph-text)] whitespace-pre-wrap"
                  >
                    <BidiText text={summaryPayload.whyItMatters} />
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {errorMsg ? (
            <div
              role="alert"
              className="rounded-lg border border-[var(--ph-danger)]/40 bg-[var(--ph-danger-soft)] px-3 py-2 text-xs text-[var(--ph-danger)]"
            >
              {errorMsg}
            </div>
          ) : null}

          {successMsg ? (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-800 dark:text-emerald-300">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          ) : null}

          {/* Sticky Action Footer */}
          <div className="sticky bottom-0 -mx-4 -mb-4 sm:-mx-6 sm:-mb-6 px-4 py-3 sm:px-6 border-t border-[var(--ph-border)] bg-[var(--ph-surface)] flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
            >
              {t('studioPublish.closeBtn')}
            </Button>
            <Button
              type="button"
              variant="primary"
              size="sm"
              disabled={
                submitting ||
                !selectedResource ||
                (kind === 'quiz' && selectedCount === 0)
              }
              onClick={() => void handlePublish()}
            >
              {submitting ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              <span>
                {submitting
                  ? t('studioPublish.publishingBtn')
                  : kind === 'quiz'
                    ? t('studioPublish.publishQuizCta', { count: selectedCount })
                    : selectedResource?.hasPublishedSummary
                      ? t('studioPublish.replaceSummaryCta')
                      : t('studioPublish.publishSummaryCta')}
              </span>
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
