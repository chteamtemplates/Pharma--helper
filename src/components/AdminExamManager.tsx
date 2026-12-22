import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Edit2,
  Globe,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type ExamSetSummary,
  type ExamTemplateItem,
  type ModuleItem,
  type QuestionFormatFilter,
  type ScoringMode,
  type StaffQuestionItem,
  type UniversityItem,
} from '../lib/api';
import { flattenModuleChapters, getModuleDisplayTitle } from '../lib/curriculumDisplay';

interface AdminExamManagerProps {
  universities?: UniversityItem[];
  modules: ModuleItem[];
  onDataChanged?: () => Promise<void> | void;
}

export function AdminExamManager({
  universities = [],
  modules,
  onDataChanged,
}: AdminExamManagerProps) {
  const { locale, t } = useI18n();

  const [examSets, setExamSets] = useState<ExamSetSummary[]>([]);
  const [templates, setTemplates] = useState<ExamTemplateItem[]>([]);
  const [publishedQuestions, setPublishedQuestions] = useState<StaffQuestionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Fixed Exam Paper Dialog state
  const [setDialogOpen, setSetDialogOpen] = useState(false);
  const [editingSet, setEditingSet] = useState<ExamSetSummary | null>(null);
  const [setModuleId, setSetModuleId] = useState<string>(modules[0]?.id ?? '');
  const [setChapterId, setSetChapterId] = useState<string>('');
  const [setUniversityId, setSetUniversityId] = useState<string>('');
  const [setTitleFr, setSetTitleFr] = useState('');
  const [setTitleAr, setSetTitleAr] = useState('');
  const [setAcademicYear, setSetAcademicYear] = useState('2024-2025');
  const [setDuration, setSetDuration] = useState('60');
  const [setScoringMode, setSetScoringMode] = useState<ScoringMode>('strict');
  const [setInstructionsFr, setSetInstructionsFr] = useState('');
  const [setInstructionsAr, setSetInstructionsAr] = useState('');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [questionSearch, setQuestionSearch] = useState('');

  // Random Exam Template Dialog state
  const [tplDialogOpen, setTplDialogOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<ExamTemplateItem | null>(null);
  const [tplModuleId, setTplModuleId] = useState<string>(modules[0]?.id ?? '');
  const [tplChapterId, setTplChapterId] = useState<string>('');
  const [tplUniversityId, setTplUniversityId] = useState<string>('');
  const [tplTitleFr, setTplTitleFr] = useState('');
  const [tplTitleAr, setTplTitleAr] = useState('');
  const [tplQuestionCount, setTplQuestionCount] = useState('20');
  const [tplDuration, setTplDuration] = useState('30');
  const [tplScoringMode, setTplScoringMode] = useState<ScoringMode>('strict');
  const [tplQuestionType, setTplQuestionType] = useState<QuestionFormatFilter>('all');
  const [tplEasyPct, setTplEasyPct] = useState('34');
  const [tplMediumPct, setTplMediumPct] = useState('33');
  const [tplHardPct, setTplHardPct] = useState('33');
  const [tplIsPublished, setTplIsPublished] = useState(true);

  const loadExamData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const [setsRes, tplRes, qRes] = await Promise.all([
        apiFetch<{ examSets: ExamSetSummary[] }>('/api/admin/exam-sets'),
        apiFetch<{ templates: ExamTemplateItem[] }>('/api/admin/exam-templates'),
        apiFetch<{ questions: StaffQuestionItem[] }>('/api/staff/questions?status=published'),
      ]);
      setExamSets(setsRes.examSets);
      setTemplates(tplRes.templates);
      setPublishedQuestions(qRes.questions);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load exams');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadExamData();
  }, [loadExamData]);

  const setModuleChapters = useMemo(() => {
    const mod = modules.find((m) => m.id === setModuleId);
    return flattenModuleChapters(mod, locale);
  }, [modules, setModuleId, locale]);

  const tplModuleChapters = useMemo(() => {
    const mod = modules.find((m) => m.id === tplModuleId);
    return flattenModuleChapters(mod, locale);
  }, [modules, tplModuleId, locale]);

  const questionMap = useMemo(() => {
    const map = new Map<string, StaffQuestionItem>();
    for (const q of publishedQuestions) {
      map.set(q.id, q);
    }
    return map;
  }, [publishedQuestions]);

  const pickerPool = useMemo(() => {
    const term = questionSearch.trim().toLowerCase();
    const allowedChapterIds = setChapterId
      ? new Set([
          setChapterId,
          ...setModuleChapters
            .filter((c) => c.parentChapterId === setChapterId)
            .map((c) => c.id),
        ])
      : null;
    return publishedQuestions.filter((q) => {
      if (setModuleId && q.moduleId !== setModuleId) return false;
      if (allowedChapterIds && (!q.chapterId || !allowedChapterIds.has(q.chapterId))) return false;
      if (term) {
        const hay = `${q.stem} ${q.moduleCode} ${q.sourceQuestionRef ?? ''}`.toLowerCase();
        if (!hay.includes(term)) return false;
      }
      return true;
    });
  }, [publishedQuestions, setModuleId, setChapterId, setModuleChapters, questionSearch]);

  function openCreateExamSet() {
    setEditingSet(null);
    const firstModId = modules[0]?.id ?? '';
    setSetModuleId(firstModId);
    setSetChapterId('');
    setSetUniversityId('');
    setSetTitleFr('');
    setSetTitleAr('');
    setSetAcademicYear('2024-2025');
    setSetDuration('60');
    setSetScoringMode('strict');
    setSetInstructionsFr('');
    setSetInstructionsAr('');
    setSelectedQuestionIds([]);
    setQuestionSearch('');
    setSetDialogOpen(true);
  }

  function openEditExamSet(item: ExamSetSummary) {
    setEditingSet(item);
    setSetModuleId(item.moduleId);
    setSetChapterId(item.chapterId ?? '');
    setSetUniversityId(item.universityId ?? '');
    setSetTitleFr(item.titleFr);
    setSetTitleAr(item.titleAr);
    setSetAcademicYear(item.academicYear ?? '');
    setSetDuration(String(item.durationMinutes));
    setSetScoringMode(item.scoringMode);
    setSetInstructionsFr(item.instructionsFr);
    setSetInstructionsAr(item.instructionsAr);
    setSelectedQuestionIds(item.questionIds ?? []);
    setQuestionSearch('');
    setSetDialogOpen(true);
  }

  function addQuestionToSet(qId: string) {
    setSelectedQuestionIds((prev) => (prev.includes(qId) ? prev : [...prev, qId]));
  }

  function removeQuestionFromSet(qId: string) {
    setSelectedQuestionIds((prev) => prev.filter((id) => id !== qId));
  }

  function moveQuestionOrder(index: number, delta: -1 | 1) {
    setSelectedQuestionIds((prev) => {
      const nextIndex = index + delta;
      if (nextIndex < 0 || nextIndex >= prev.length) return prev;
      const copy = [...prev];
      const temp = copy[index]!;
      copy[index] = copy[nextIndex]!;
      copy[nextIndex] = temp;
      return copy;
    });
  }

  async function handleSaveExamSet(e: React.FormEvent) {
    e.preventDefault();
    if (selectedQuestionIds.length === 0) {
      setErrorMsg(t('admin.noSelectedQuestions'));
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload = {
        moduleId: setModuleId,
        chapterId: setChapterId || null,
        universityId: setUniversityId || null,
        titleFr: setTitleFr.trim(),
        titleAr: setTitleAr.trim(),
        academicYear: setAcademicYear.trim() || null,
        durationMinutes: Number(setDuration) || 60,
        scoringMode: setScoringMode,
        instructionsFr: setInstructionsFr.trim(),
        instructionsAr: setInstructionsAr.trim(),
        questionIds: selectedQuestionIds,
      };
      if (editingSet) {
        await apiFetch(`/api/admin/exam-sets/${editingSet.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/exam-sets', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setSetDialogOpen(false);
      await loadExamData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to save exam paper');
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePublishSet(item: ExamSetSummary) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/exam-sets/${item.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({ isPublished: !item.isPublished }),
      });
      await loadExamData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Publish update failed');
    }
  }

  async function handleDeleteExamSet(id: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/exam-sets/${id}`, { method: 'DELETE' });
      await loadExamData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Delete failed');
    }
  }

  function openCreateTemplate() {
    setEditingTpl(null);
    setTplModuleId(modules[0]?.id ?? '');
    setTplChapterId('');
    setTplUniversityId('');
    setTplTitleFr('');
    setTplTitleAr('');
    setTplQuestionCount('20');
    setTplDuration('30');
    setTplScoringMode('strict');
    setTplQuestionType('all');
    setTplEasyPct('34');
    setTplMediumPct('33');
    setTplHardPct('33');
    setTplIsPublished(true);
    setTplDialogOpen(true);
  }

  function openEditTemplate(tpl: ExamTemplateItem) {
    setEditingTpl(tpl);
    setTplModuleId(tpl.moduleId);
    setTplChapterId(tpl.chapterId ?? '');
    setTplUniversityId(tpl.universityId ?? '');
    setTplTitleFr(tpl.titleFr);
    setTplTitleAr(tpl.titleAr);
    setTplQuestionCount(String(tpl.questionCount));
    setTplDuration(String(tpl.durationMinutes));
    setTplScoringMode(tpl.scoringMode);
    setTplQuestionType(tpl.questionType);
    setTplEasyPct(String(tpl.difficultyDistribution.easy));
    setTplMediumPct(String(tpl.difficultyDistribution.medium));
    setTplHardPct(String(tpl.difficultyDistribution.hard));
    setTplIsPublished(tpl.isPublished);
    setTplDialogOpen(true);
  }

  async function handleSaveTemplate(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    try {
      const payload = {
        moduleId: tplModuleId,
        chapterId: tplChapterId || null,
        universityId: tplUniversityId || null,
        titleFr: tplTitleFr.trim(),
        titleAr: tplTitleAr.trim(),
        questionCount: Number(tplQuestionCount) || 20,
        durationMinutes: Number(tplDuration) || 30,
        scoringMode: tplScoringMode,
        questionType: tplQuestionType,
        difficultyDistribution: {
          easy: Number(tplEasyPct) || 0,
          medium: Number(tplMediumPct) || 0,
          hard: Number(tplHardPct) || 0,
        },
        isPublished: tplIsPublished,
      };
      if (editingTpl) {
        await apiFetch(`/api/admin/exam-templates/${editingTpl.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/admin/exam-templates', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setTplDialogOpen(false);
      await loadExamData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to save template');
    } finally {
      setSaving(false);
    }
  }

  async function handleDeleteTemplate(id: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/admin/exam-templates/${id}`, { method: 'DELETE' });
      await loadExamData();
      if (onDataChanged) await onDataChanged();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Template delete failed');
    }
  }

  return (
    <div className="space-y-8">
      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {/* Section 1: Fixed Exam Papers */}
      <section className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">{t('admin.examSetsTitle')}</h2>
            <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.examSetsDesc')}</p>
          </div>
          <Button onClick={openCreateExamSet}>
            <Plus className="w-4 h-4" />
            <span>{t('admin.createExamSet')}</span>
          </Button>
        </div>

        {loading ? (
          <p className="text-sm text-[var(--ph-text-muted)]">{t('common.loading')}</p>
        ) : examSets.length === 0 ? (
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
            {t('exams.noFixedPapers')}
          </div>
        ) : (
          <div className="space-y-3">
            {examSets.map((item) => (
              <div
                key={item.id}
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
              >
                <div className="space-y-1.5">
                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                      {item.moduleCode}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">
                      {t('common.year')} {item.studyYear}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {item.effectiveUniversityId
                        ? locale === 'ar'
                          ? item.universityNameAr
                          : item.universityNameFr
                        : t('common.commonCoreBadge')}
                    </span>
                    {item.academicYear ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">{item.academicYear}</span>
                      </>
                    ) : null}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {item.durationMinutes} {t('exams.minutesUnit')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">
                      {item.questionCount} {t('exams.questionsUnit')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {item.scoringMode === 'partial'
                        ? t('practice.partialBadge')
                        : t('practice.strictBadge')}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span
                      className={
                        item.isPublished
                          ? 'font-semibold text-[var(--ph-success)]'
                          : 'font-semibold text-[var(--ph-accent)]'
                      }
                    >
                      {item.isPublished ? t('admin.publishedLabel') : t('admin.draftLabel')}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold">
                    {locale === 'ar' ? item.titleAr : item.titleFr}
                  </h3>
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {locale === 'ar' ? item.titleFr : item.titleAr}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant={item.isPublished ? 'outline' : 'primary'}
                    size="sm"
                    onClick={() => handleTogglePublishSet(item)}
                  >
                    <Globe className="w-3.5 h-3.5" />
                    <span>
                      {item.isPublished
                        ? t('admin.unpublishExamSet')
                        : t('admin.publishExamSet')}
                    </span>
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openEditExamSet(item)}
                    aria-label={t('admin.editExamSet')}
                  >
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>{t('common.edit')}</span>
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => handleDeleteExamSet(item.id)}
                    aria-label={t('common.delete')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Random Exam Templates */}
      <section className="space-y-4 border-t border-[var(--ph-border)] pt-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-lg font-semibold">{t('admin.examTemplatesTitle')}</h2>
            <p className="text-sm text-[var(--ph-text-muted)]">{t('admin.examTemplatesDesc')}</p>
          </div>
          <Button variant="outline" onClick={openCreateTemplate}>
            <Plus className="w-4 h-4" />
            <span>{t('admin.createExamTemplate')}</span>
          </Button>
        </div>

        {templates.length === 0 ? (
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
            {t('exams.noTemplates')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3"
              >
                <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                  <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                    {tpl.moduleCode}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {tpl.questionCount} {t('exams.questionsUnit')}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    {tpl.durationMinutes} {t('exams.minutesUnit')}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {tpl.scoringMode === 'partial'
                      ? t('practice.partialBadge')
                      : t('practice.strictBadge')}
                  </span>
                  {tpl.questionType !== 'all' ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular">
                        {tpl.questionType === 'QCM_QCS' ? 'QCM/QCS' : tpl.questionType}
                      </span>
                    </>
                  ) : null}
                  <span aria-hidden="true">·</span>
                  <span
                    className={
                      tpl.isPublished
                        ? 'font-semibold text-[var(--ph-success)]'
                        : 'font-semibold text-[var(--ph-accent)]'
                    }
                  >
                    {tpl.isPublished ? t('admin.publishedLabel') : t('admin.draftLabel')}
                  </span>
                </div>
                <div>
                  <h3 className="text-base font-semibold">
                    {locale === 'ar' ? tpl.titleAr : tpl.titleFr}
                  </h3>
                  <p className="text-xs text-[var(--ph-text-muted)] mt-1 font-mono-tabular">
                    {t('exams.easyLabel')}: {tpl.difficultyDistribution.easy}% ·{' '}
                    {t('exams.mediumLabel')}: {tpl.difficultyDistribution.medium}% ·{' '}
                    {t('exams.hardLabel')}: {tpl.difficultyDistribution.hard}%
                  </p>
                </div>
                <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--ph-border)]">
                  <Button variant="outline" size="sm" onClick={() => openEditTemplate(tpl)}>
                    <Edit2 className="w-3.5 h-3.5" />
                    <span>{t('common.edit')}</span>
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => handleDeleteTemplate(tpl.id)}
                    aria-label={t('common.delete')}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Fixed Exam Paper Dialog */}
      <Dialog open={setDialogOpen} onOpenChange={setSetDialogOpen}>
        <DialogContent
          title={editingSet ? t('admin.editExamSet') : t('admin.createExamSet')}
          className="max-w-3xl"
        >
          <form onSubmit={handleSaveExamSet} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="exam-set-module" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="exam-set-module"
                  value={setModuleId}
                  onChange={(e) => {
                    setSetModuleId(e.target.value);
                    setSetChapterId('');
                  }}
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      Y{m.studyYear} · {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="exam-set-chapter" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="exam-set-chapter"
                  value={setChapterId}
                  onChange={(e) => setSetChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {setModuleChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <div>
              <label htmlFor="exam-set-university" className="block text-xs font-medium mb-1">
                {t('admin.moduleUniversityLabel')}
              </label>
              <SelectField
                id="exam-set-university"
                value={setUniversityId}
                onChange={(e) => setSetUniversityId(e.target.value)}
              >
                <option value="">{t('admin.universityCommonCoreOption')}</option>
                {universities.map((u) => (
                  <option key={u.id} value={u.id}>
                    {locale === 'ar' ? u.nameAr : u.nameFr}
                  </option>
                ))}
              </SelectField>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="exam-set-title-fr" className="block text-xs font-medium mb-1">
                  {t('admin.titleFr')}
                </label>
                <Input
                  id="exam-set-title-fr"
                  required
                  value={setTitleFr}
                  onChange={(e) => setSetTitleFr(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="exam-set-title-ar" className="block text-xs font-medium mb-1">
                  {t('admin.titleAr')}
                </label>
                <Input
                  id="exam-set-title-ar"
                  dir="rtl"
                  required
                  value={setTitleAr}
                  onChange={(e) => setSetTitleAr(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label htmlFor="exam-set-acyear" className="block text-xs font-medium mb-1">
                  {t('admin.academicYearLabel')}
                </label>
                <Input
                  id="exam-set-acyear"
                  placeholder="2024-2025"
                  value={setAcademicYear}
                  onChange={(e) => setSetAcademicYear(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="exam-set-duration" className="block text-xs font-medium mb-1">
                  {t('exams.durationLabel')}
                </label>
                <Input
                  id="exam-set-duration"
                  type="number"
                  min={1}
                  max={360}
                  required
                  value={setDuration}
                  onChange={(e) => setSetDuration(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="exam-set-scoring" className="block text-xs font-medium mb-1">
                  {t('admin.scoringModeLabel')}
                </label>
                <SelectField
                  id="exam-set-scoring"
                  value={setScoringMode}
                  onChange={(e) => setSetScoringMode(e.target.value as ScoringMode)}
                >
                  <option value="strict">{t('admin.scoringStrictOption')}</option>
                  <option value="partial">{t('admin.scoringPartialOption')}</option>
                </SelectField>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="exam-set-inst-fr" className="block text-xs font-medium mb-1">
                  {t('admin.instructionsFrLabel')}
                </label>
                <TextArea
                  id="exam-set-inst-fr"
                  rows={2}
                  value={setInstructionsFr}
                  onChange={(e) => setSetInstructionsFr(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="exam-set-inst-ar" className="block text-xs font-medium mb-1">
                  {t('admin.instructionsArLabel')}
                </label>
                <TextArea
                  id="exam-set-inst-ar"
                  dir="rtl"
                  rows={2}
                  value={setInstructionsAr}
                  onChange={(e) => setSetInstructionsAr(e.target.value)}
                />
              </div>
            </div>

            {/* Question Selection & Ordering */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[var(--ph-border)]">
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold">
                    {t('admin.selectPublishedQuestions')} ({pickerPool.length})
                  </span>
                </div>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 absolute start-3 top-1/2 -translate-y-1/2 text-[var(--ph-text-muted)]" />
                  <Input
                    value={questionSearch}
                    onChange={(e) => setQuestionSearch(e.target.value)}
                    placeholder={t('common.search')}
                    className="ps-8 h-9 text-xs"
                  />
                </div>
                <div className="max-h-56 overflow-y-auto rounded-lg border border-[var(--ph-border)] divide-y divide-[var(--ph-border)]">
                  {pickerPool.length === 0 ? (
                    <p className="p-3 text-xs text-[var(--ph-text-muted)]">
                      {t('common.noResults')}
                    </p>
                  ) : (
                    pickerPool.map((q) => {
                      const isAdded = selectedQuestionIds.includes(q.id);
                      return (
                        <div
                          key={q.id}
                          className="p-2.5 flex items-start justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <div className="font-mono-tabular text-[var(--ph-text-subtle)]">
                              {q.questionType} · D{q.difficulty}
                            </div>
                            <p className="line-clamp-2 text-[var(--ph-text)]">{q.stem}</p>
                          </div>
                          <Button
                            size="sm"
                            variant={isAdded ? 'secondary' : 'outline'}
                            disabled={isAdded}
                            onClick={() => addQuestionToSet(q.id)}
                          >
                            {isAdded ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
                          </Button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <span className="text-xs font-semibold block">
                  {t('admin.selectedQuestionsOrder')} ({selectedQuestionIds.length})
                </span>
                <div className="max-h-68 overflow-y-auto rounded-lg border border-[var(--ph-border)] divide-y divide-[var(--ph-border)]">
                  {selectedQuestionIds.length === 0 ? (
                    <p className="p-3 text-xs text-[var(--ph-text-muted)]">
                      {t('admin.noSelectedQuestions')}
                    </p>
                  ) : (
                    selectedQuestionIds.map((qId, idx) => {
                      const q = questionMap.get(qId);
                      return (
                        <div
                          key={qId}
                          className="p-2.5 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0 flex items-start gap-2">
                            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)] shrink-0">
                              #{idx + 1}
                            </span>
                            <span className="line-clamp-2 text-[var(--ph-text)]">
                              {q ? q.stem : qId}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              disabled={idx === 0}
                              onClick={() => moveQuestionOrder(idx, -1)}
                              aria-label={t('admin.moveUp')}
                              className="p-1 rounded hover:bg-[var(--ph-surface-subtle)] disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              disabled={idx === selectedQuestionIds.length - 1}
                              onClick={() => moveQuestionOrder(idx, 1)}
                              aria-label={t('admin.moveDown')}
                              className="p-1 rounded hover:bg-[var(--ph-surface-subtle)] disabled:opacity-30 cursor-pointer"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeQuestionFromSet(qId)}
                              aria-label={t('common.delete')}
                              className="p-1 rounded text-[var(--ph-danger)] hover:bg-[var(--ph-danger-soft)] cursor-pointer"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setSetDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Random Exam Template Dialog */}
      <Dialog open={tplDialogOpen} onOpenChange={setTplDialogOpen}>
        <DialogContent
          title={editingTpl ? t('admin.editExamTemplate') : t('admin.createExamTemplate')}
          className="max-w-xl"
        >
          <form onSubmit={handleSaveTemplate} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="tpl-module" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="tpl-module"
                  value={tplModuleId}
                  onChange={(e) => {
                    setTplModuleId(e.target.value);
                    setTplChapterId('');
                  }}
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      Y{m.studyYear} · {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="tpl-chapter" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="tpl-chapter"
                  value={tplChapterId}
                  onChange={(e) => setTplChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {tplModuleChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <div>
              <label htmlFor="tpl-university" className="block text-xs font-medium mb-1">
                {t('admin.moduleUniversityLabel')}
              </label>
              <SelectField
                id="tpl-university"
                value={tplUniversityId}
                onChange={(e) => setTplUniversityId(e.target.value)}
              >
                <option value="">{t('admin.universityCommonCoreOption')}</option>
                {universities.map((u) => (
                  <option key={u.id} value={u.id}>
                    {locale === 'ar' ? u.nameAr : u.nameFr}
                  </option>
                ))}
              </SelectField>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="tpl-title-fr" className="block text-xs font-medium mb-1">
                  {t('admin.titleFr')}
                </label>
                <Input
                  id="tpl-title-fr"
                  required
                  value={tplTitleFr}
                  onChange={(e) => setTplTitleFr(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="tpl-title-ar" className="block text-xs font-medium mb-1">
                  {t('admin.titleAr')}
                </label>
                <Input
                  id="tpl-title-ar"
                  dir="rtl"
                  required
                  value={tplTitleAr}
                  onChange={(e) => setTplTitleAr(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="tpl-count" className="block text-xs font-medium mb-1">
                  {t('exams.questionCountLabel')}
                </label>
                <Input
                  id="tpl-count"
                  type="number"
                  min={1}
                  max={150}
                  required
                  value={tplQuestionCount}
                  onChange={(e) => setTplQuestionCount(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="tpl-duration" className="block text-xs font-medium mb-1">
                  {t('exams.durationLabel')}
                </label>
                <Input
                  id="tpl-duration"
                  type="number"
                  min={1}
                  max={360}
                  required
                  value={tplDuration}
                  onChange={(e) => setTplDuration(e.target.value)}
                />
              </div>
              <div>
                <label htmlFor="tpl-scoring" className="block text-xs font-medium mb-1">
                  {t('admin.scoringModeLabel')}
                </label>
                <SelectField
                  id="tpl-scoring"
                  value={tplScoringMode}
                  onChange={(e) => setTplScoringMode(e.target.value as ScoringMode)}
                >
                  <option value="strict">{t('admin.scoringStrictOption')}</option>
                  <option value="partial">{t('admin.scoringPartialOption')}</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="tpl-type" className="block text-xs font-medium mb-1">
                  {t('practice.filterType')}
                </label>
                <SelectField
                  id="tpl-type"
                  value={tplQuestionType}
                  onChange={(e) => setTplQuestionType(e.target.value as QuestionFormatFilter)}
                >
                  <option value="all">{t('practice.filterTypeAllFormats')}</option>
                  <option value="QCM_QCS">{t('practice.filterTypeQcmQcs')}</option>
                  <option value="QCS">QCS</option>
                  <option value="QCM">QCM</option>
                  <option value="QROC">QROC</option>
                </SelectField>
              </div>
            </div>

            <div>
              <span className="block text-xs font-medium mb-1.5">
                {t('exams.distributionLabel')}
              </span>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label htmlFor="tpl-easy" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.easyLabel')}
                  </label>
                  <Input
                    id="tpl-easy"
                    type="number"
                    min={0}
                    max={100}
                    value={tplEasyPct}
                    onChange={(e) => setTplEasyPct(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="tpl-medium" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.mediumLabel')}
                  </label>
                  <Input
                    id="tpl-medium"
                    type="number"
                    min={0}
                    max={100}
                    value={tplMediumPct}
                    onChange={(e) => setTplMediumPct(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="tpl-hard" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.hardLabel')}
                  </label>
                  <Input
                    id="tpl-hard"
                    type="number"
                    min={0}
                    max={100}
                    value={tplHardPct}
                    onChange={(e) => setTplHardPct(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={tplIsPublished}
                onChange={(e) => setTplIsPublished(e.target.checked)}
              />
              <span>{t('admin.publishedLabel')}</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setTplDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={saving}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
