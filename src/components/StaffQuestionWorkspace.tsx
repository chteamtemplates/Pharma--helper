import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Edit2,
  FileUp,
  Flag,
  Loader2,
  Plus,
  Search,
  Send,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  applyQrocQaCleanup,
  demoteQrocToSansCorrige,
  publishMcqSansCorrige,
  runQcmAiAuditBatch,
  type AnswerKeyStatusFilter,
  type BulkPublishVerifiedResult,
  type ImportCommitResult,
  type ImportPreviewResult,
  type ModuleItem,
  type OptionLabel,
  type QuestionStatus,
  type QuestionType,
  type StaffFilteredCounts,
  type StaffQuestionItem,
  type StaffQueueStats,
} from '../lib/api';
import { flattenModuleChapters, getModuleDisplayTitle } from '../lib/curriculumDisplay';
import {
  formatCleanQuestionExplanation,
  hasMissingDiagramMarker,
  hasNeedsVerificationMarker,
} from '../lib/questionDiagramHelpers';
import { detectMissingVisualOrContext } from '../lib/questionSourceExtractor';
import { type QaAuditStatus } from '../lib/questionCropAndAuditHelpers';
import { QuestionImageEditorField } from './QuestionImageEditorField';
import { QuestionSourceTriagePanel } from './QuestionSourceTriagePanel';
import { RichMathText } from './RichMathText';
import { DeepForensicsPanel } from './DeepForensicsPanel';
import { QcmAutopilotCard } from './QcmAutopilotCard';
import { reconcileQaAuditSummaryCounts } from '../lib/sourcePageIntegrityHelpers';
import {
  AdminSourcePageControls,
  SourcePageBatchAttachBar,
} from './SourcePageBatchAttachBar';

interface StaffQuestionWorkspaceProps {
  modules: ModuleItem[];
  onStatsChanged?: () => void;
  canAuditQuestionSources?: boolean;
  canBulkPublish?: boolean;
  qrocInReviewCount?: number;
  onOpenQrocTab?: () => void;
}

const ALL_LABELS: OptionLabel[] = ['A', 'B', 'C', 'D', 'E'];

const SAMPLE_CSV_TEMPLATE = `module_code,chapter_slug,question_type,language,stem,option_a,option_b,option_c,option_d,correct_options,explanation,difficulty,source_question_ref
Y3-PHARMACO-GEN,pharmacocinetique-adme,QCS,fr,"[Synthétique] Quel paramètre quantifie la fraction inchangée d'un médicament atteignant la circulation systémique ?",Clairance totale,Biodisponibilité absolue (F),Volume de distribution,Demi-vie d'élimination,B,"La biodisponibilité absolue (F) représente la fraction de dose administrée atteignant la circulation générale sous forme inchangée.",2,demo-csv-1
Y3-PHARMACO-GEN,recepteurs-pharmacodynamie,QCM,fr,"[Synthétique] Concernant les antagonistes compétitifs réversibles en pharmacodynamie :",Ils déplacent la courbe dose-réponse vers la droite,Ils diminuent l'efficacité maximale (Emax) de l'agoniste,Leur effet peut être surmonté en augmentant la concentration d'agoniste,Ils se lient de manière covalente irréversible,"A,C","Un antagoniste compétitif réversible augmente la CE50 apparente sans réduire Emax lorsque la dose d'agoniste augmente.",3,demo-csv-2`;

const SAMPLE_JSON_TEMPLATE = JSON.stringify(
  [
    {
      module_code: 'Y1-CHIM-GEN',
      chapter_slug: 'equilibres-acido-basiques',
      question_type: 'QCS',
      language: 'fr',
      stem: '[Synthétique] Quelle relation relie le pH, le pKa et les concentrations d’acide faible et de sa base conjuguée ?',
      options: [
        { label: 'A', optionText: 'Équation de Nernst', isCorrect: false },
        { label: 'B', optionText: 'Équation de Henderson-Hasselbalch', isCorrect: true },
        { label: 'C', optionText: 'Loi de Beer-Lambert', isCorrect: false },
        { label: 'D', optionText: 'Équation de Michaelis-Menten', isCorrect: false },
      ],
      explanation: 'L’équation de Henderson-Hasselbalch exprime pH = pKa + log([A-]/[HA]).',
      difficulty: 1,
      source_question_ref: 'demo-json-1',
    },
  ],
  null,
  2
);

export function StaffQuestionWorkspace({
  modules,
  onStatsChanged,
  canAuditQuestionSources = false,
  canBulkPublish = false,
  qrocInReviewCount = 0,
  onOpenQrocTab,
}: StaffQuestionWorkspaceProps) {
  const { locale, t } = useI18n();
  const [subTab, setSubTab] = useState<'queue' | 'import' | 'sources'>('queue');

  // Queue & Bank Filters
  const [statusFilter, setStatusFilter] = useState<string>('in_review');
  const [answerKeyFilter, setAnswerKeyFilter] = useState<AnswerKeyStatusFilter>('all');
  const [moduleFilter, setModuleFilter] = useState<string>('');
  const [typeFilter, setTypeFilter] = useState<string>('QCM_QCS');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [questions, setQuestions] = useState<StaffQuestionItem[]>([]);
  const [stats, setStats] = useState<StaffQueueStats | null>(null);
  const [filteredCounts, setFilteredCounts] = useState<StaffFilteredCounts | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [bulkPublishDialogOpen, setBulkPublishDialogOpen] = useState(false);
  const [bulkPublishing, setBulkPublishing] = useState(false);
  const [qaAuditFilter, setQaAuditFilter] = useState<'all' | 'unaudited' | QaAuditStatus>('all');
  const [auditingQaBatch, setAuditingQaBatch] = useState(false);
  const [busyQaQuestionId, setBusyQaQuestionId] = useState<string | null>(null);
  const [sansCorrigeDialogOpen, setSansCorrigeDialogOpen] = useState(false);
  const [publishingSansCorrige, setPublishingSansCorrige] = useState(false);
  const [advancedToolsOpen, setAdvancedToolsOpen] = useState(false);

  // Create/Edit Question Dialog State
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<StaffQuestionItem | null>(null);
  const [qModuleId, setQModuleId] = useState(modules[0]?.id ?? '');
  const [qChapterId, setQChapterId] = useState('');
  const [qType, setQType] = useState<QuestionType>('QCS');
  const [qScoringMode, setQScoringMode] = useState<'strict' | 'partial'>('strict');
  const [qLanguage, setQLanguage] = useState<'fr' | 'ar'>('fr');
  const [qDifficulty, setQDifficulty] = useState('3');
  const [qStem, setQStem] = useState('');
  const [qImageUrl, setQImageUrl] = useState<string | null>(null);
  const [qExplanation, setQExplanation] = useState('');
  const [qSourceRef, setQSourceRef] = useState('');
  const [qOptions, setQOptions] = useState<
    Array<{ label: OptionLabel; optionText: string; isCorrect: boolean }>
  >([
    { label: 'A', optionText: '', isCorrect: true },
    { label: 'B', optionText: '', isCorrect: false },
    { label: 'C', optionText: '', isCorrect: false },
    { label: 'D', optionText: '', isCorrect: false },
  ]);

  // CSV / JSON Importer State
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importContent, setImportContent] = useState('');
  const [sourceName, setSourceName] = useState('');
  const [sourceUrl, setSourceUrl] = useState('');
  const [licenseStatus, setLicenseStatus] = useState<
    'unknown' | 'public_domain' | 'cc_by' | 'university_authorized' | 'restricted'
  >('unknown');
  const [previewResult, setPreviewResult] = useState<ImportPreviewResult | null>(null);
  const [commitResult, setCommitResult] = useState<ImportCommitResult | null>(null);
  const [importing, setImporting] = useState(false);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (answerKeyFilter !== 'all') params.set('answerKeyStatus', answerKeyFilter);
      if (qaAuditFilter !== 'all') params.set('qaAuditStatus', qaAuditFilter);
      if (moduleFilter) params.set('moduleId', moduleFilter);
      params.set('type', typeFilter || 'QCM_QCS');
      params.set('statsScope', 'QCM_QCS');
      if (searchQuery.trim()) params.set('q', searchQuery.trim());
      params.set('limit', '250');

      const res = await apiFetch<{
        questions: StaffQuestionItem[];
        filteredCounts?: StaffFilteredCounts;
        stats: StaffQueueStats;
      }>(`/api/staff/questions?${params.toString()}`);
      setQuestions(res.questions);
      setFilteredCounts(res.filteredCounts ?? null);
      setStats(res.stats);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load questions');
    } finally {
      setLoading(false);
    }
  }, [statusFilter, answerKeyFilter, qaAuditFilter, moduleFilter, typeFilter, searchQuery]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  async function handleBulkPublishVerified() {
    setErrorMsg(null);
    setStatusBanner(null);
    setBulkPublishing(true);
    try {
      const res = await apiFetch<BulkPublishVerifiedResult>(
        '/api/admin/questions/bulk-publish-verified',
        {
          method: 'POST',
          body: JSON.stringify({ questionType: 'QCM_QCS' }),
        }
      );
      setBulkPublishDialogOpen(false);
      setStats(res.stats);
      setStatusBanner(
        t('admin.bulkPublishDoneNotice', {
          publishedCount: res.publishedCount,
          blockedCount: res.blockedNeedsVerificationCount,
        })
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Bulk publish failed');
    } finally {
      setBulkPublishing(false);
    }
  }

  async function handleRunQcmAiAuditBatch() {
    if (auditingQaBatch) return;
    setAuditingQaBatch(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await runQcmAiAuditBatch({
        batchSize: 15,
        onlyUnaudited: true,
        statusFilter:
          statusFilter === 'published'
            ? 'published'
            : statusFilter === 'in_review'
              ? 'in_review'
              : 'all',
      });
      const summary = reconcileQaAuditSummaryCounts({
        results: res.results,
        auditedCount: res.auditedCount,
        failedCount: res.failedCount,
        skippedCount: res.skippedCount,
      });
      setStatusBanner(
        t('admin.qcmQaAuditBatchDone', {
          total: summary.batchTotal,
          aligned: summary.aligned,
          missingKey: summary.missingKey,
          misaligned: summary.misaligned,
          merged: summary.merged,
          formatting: summary.formatting,
          failed: summary.failedOrSkipped + summary.other,
        })
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setAuditingQaBatch(false);
    }
  }

  async function handleApplyQaCleanup(questionId: string) {
    setBusyQaQuestionId(questionId);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      await applyQrocQaCleanup(questionId);
      setStatusBanner(t('admin.qaAuditActionDone'));
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyQaQuestionId(null);
    }
  }

  async function handleDemoteToSansCorrige(questionId: string) {
    setBusyQaQuestionId(questionId);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      await demoteQrocToSansCorrige(questionId);
      setStatusBanner(t('admin.qaAuditActionDone'));
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusyQaQuestionId(null);
    }
  }

  async function handlePublishMcqSansCorrige() {
    if (publishingSansCorrige) return;
    setPublishingSansCorrige(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await publishMcqSansCorrige();
      setSansCorrigeDialogOpen(false);
      setStats(res.stats);
      setStatusBanner(
        t('admin.qcmPublishSansCorrigeDone', {
          promoted: res.promotedCount,
          missingDiagram: res.skippedMissingDiagramCount,
          incomplete: res.skippedIncompleteOptionsCount ?? 0,
        })
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setPublishingSansCorrige(false);
    }
  }

  function openCreateDialog() {
    setEditingQuestion(null);
    setQModuleId(modules[0]?.id ?? '');
    setQChapterId('');
    setQType('QCS');
    setQScoringMode('strict');
    setQLanguage(locale === 'ar' ? 'ar' : 'fr');
    setQDifficulty('3');
    setQStem('');
    setQImageUrl(null);
    setQExplanation('');
    setQSourceRef('');
    setQOptions([
      { label: 'A', optionText: '', isCorrect: true },
      { label: 'B', optionText: '', isCorrect: false },
      { label: 'C', optionText: '', isCorrect: false },
      { label: 'D', optionText: '', isCorrect: false },
    ]);
    setDialogOpen(true);
  }

  function openEditDialog(q: StaffQuestionItem) {
    setEditingQuestion(q);
    setQModuleId(q.moduleId);
    setQChapterId(q.chapterId ?? '');
    setQType(q.questionType);
    setQScoringMode(q.questionType === 'QCS' ? 'strict' : q.scoringMode);
    setQLanguage(q.language);
    setQDifficulty(String(q.difficulty));
    setQStem(q.stem);
    setQImageUrl(q.imageUrl ?? null);
    setQExplanation(formatCleanQuestionExplanation(q.explanation));
    setQSourceRef(q.sourceQuestionRef ?? '');
    setQOptions(
      q.options.map((o) => ({
        label: o.label,
        optionText: o.optionText,
        isCorrect: o.isCorrect,
      }))
    );
    setDialogOpen(true);
  }

  async function handleSaveQuestion(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const payload = {
        moduleId: qModuleId,
        chapterId: qChapterId || null,
        questionType: qType,
        scoringMode: qType === 'QCS' ? 'strict' : qScoringMode,
        language: qLanguage,
        difficulty: Number(qDifficulty),
        stem: qStem,
        imageUrl: qImageUrl,
        explanation: qExplanation,
        sourceQuestionRef: qSourceRef || null,
        initialStatus: 'in_review',
        options: qOptions,
      };

      if (editingQuestion) {
        await apiFetch(`/api/staff/questions/${editingQuestion.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/staff/questions', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setDialogOpen(false);
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Question save failed');
    }
  }

  async function handleReviewDecision(
    questionId: string,
    decision: 'approve' | 'reject' | 'flag' | 'send_to_review' | 'unpublish'
  ) {
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      await apiFetch(`/api/staff/questions/${questionId}/review`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Review action failed');
    }
  }

  async function handlePreviewImport() {
    setErrorMsg(null);
    setStatusBanner(null);
    setCommitResult(null);
    setImporting(true);
    try {
      const res = await apiFetch<ImportPreviewResult>('/api/staff/questions/import/preview', {
        method: 'POST',
        body: JSON.stringify({
          format: importFormat,
          content: importContent,
          sourceName: sourceName || undefined,
          sourceUrl: sourceUrl || undefined,
          licenseStatus,
        }),
      });
      setPreviewResult(res);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Import preview failed');
    } finally {
      setImporting(false);
    }
  }

  async function handleCommitImport() {
    setErrorMsg(null);
    setStatusBanner(null);
    setImporting(true);
    try {
      const res = await apiFetch<ImportCommitResult>('/api/staff/questions/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          format: importFormat,
          content: importContent,
          sourceName: sourceName || undefined,
          sourceUrl: sourceUrl || undefined,
          licenseStatus,
        }),
      });
      setCommitResult(res);
      setPreviewResult(res);
      setStatusBanner(t('admin.importCommittedNotice', { count: res.importedCount }));
      setStatusFilter('in_review');
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Import commit failed');
    } finally {
      setImporting(false);
    }
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json')) {
      setImportFormat('json');
    } else if (file.name.toLowerCase().endsWith('.csv')) {
      setImportFormat('csv');
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setImportContent(reader.result);
        setPreviewResult(null);
        setCommitResult(null);
      }
    };
    reader.readAsText(file);
  }

  const dialogChapters = flattenModuleChapters(
    modules.find((m) => m.id === qModuleId),
    locale
  );

  const statusLabel = (s: QuestionStatus) => {
    switch (s) {
      case 'draft':
        return t('admin.statusDraft');
      case 'in_review':
        return t('admin.statusInReview');
      case 'published':
        return t('admin.statusPublished');
      case 'flagged':
        return t('admin.statusFlagged');
      case 'retired':
        return t('admin.statusRetired');
    }
  };

  return (
    <div className="space-y-5">
      {/* Queue Metrics Summary */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.statusInReview')}</p>
          <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
            {stats?.inReviewCount ?? 0}
          </p>
          {stats ? (
            <p
              data-testid="qcm-inreview-breakdown"
              className="mt-1 text-[11px] font-mono-tabular text-[var(--ph-text-muted)]"
            >
              {(stats.inReviewVerifiedMissingDiagramCount ?? 0) > 0
                ? t('admin.inReviewVerifiedMissingDiagramHint', {
                    verified: stats.inReviewVerifiedCount,
                    verifiedBlocked: stats.inReviewVerifiedMissingDiagramCount ?? 0,
                    needsKey: stats.inReviewNeedsKeyCount,
                  })
                : t('admin.inReviewBreakdownHint', {
                    verified: stats.inReviewVerifiedCount,
                    needsKey: stats.inReviewNeedsKeyCount,
                  })}
            </p>
          ) : null}
        </div>
        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.statusDraft')}</p>
          <p className="mt-1 text-2xl font-bold font-mono-tabular">{stats?.draftCount ?? 0}</p>
        </div>
        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.statusFlagged')}</p>
          <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-danger)]">
            {stats?.flaggedCount ?? 0}
          </p>
        </div>
        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.publishedQuestions')}</p>
          <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
            {stats?.publishedCount ?? 0}
          </p>
        </div>
      </div>

      {/* Phase 9.15: Pinned 1-Click Autopilot Card directly below KPIs */}
      <QcmAutopilotCard
        stats={stats}
        canBulkPublish={canBulkPublish}
        qrocInReviewCount={qrocInReviewCount}
        onOpenQrocTab={onOpenQrocTab}
        onDataChanged={async () => {
          await loadQuestions();
          onStatsChanged?.();
        }}
      />

      {errorMsg ? (
        <div
          role="alert"
          className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
        >
          {errorMsg}
        </div>
      ) : null}

      {statusBanner ? (
        <div
          role="status"
          className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] px-4 py-3 text-sm text-[var(--ph-success)]"
        >
          {statusBanner}
        </div>
      ) : null}

      <Tabs value={subTab} onValueChange={(v) => setSubTab(v as 'queue' | 'import' | 'sources')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="queue">{t('admin.staffTabQueue')}</TabsTrigger>
            <TabsTrigger value="import">{t('admin.staffTabImport')}</TabsTrigger>
            {canAuditQuestionSources ? (
              <TabsTrigger value="sources" data-testid="staff-tab-question-sources">
                {t('admin.currSubtabQuestionSources')}
              </TabsTrigger>
            ) : null}
          </TabsList>

          <Button size="sm" onClick={openCreateDialog}>
            <Plus className="w-4 h-4" />
            <span>{t('admin.createQuestion')}</span>
          </Button>
        </div>

        {/* SUB-TAB 1: QUESTION BANK & REVIEW QUEUE */}
        <TabsContent value="queue" className="mt-5 space-y-4">
          {/* Phase 9.15: All legacy batch, AI QA, PDF attach, and deep forensics controls live inside one collapsed drawer */}
          <div
            data-testid="qcm-advanced-tools-drawer"
            className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-hidden"
          >
            <button
              type="button"
              aria-expanded={advancedToolsOpen}
              data-testid="qcm-advanced-tools-toggle"
              onClick={() => setAdvancedToolsOpen((prev) => !prev)}
              className="w-full px-4 py-3 flex items-center justify-between gap-3 text-start hover:bg-[var(--ph-surface-subtle)] transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2 text-sm font-semibold text-[var(--ph-text)]">
                <Wrench className="w-4 h-4 text-[var(--ph-text-muted)] shrink-0" />
                <span>{t('admin.autopilotAdvancedToolsToggle')}</span>
              </span>
              {advancedToolsOpen ? (
                <ChevronUp className="w-4 h-4 text-[var(--ph-text-muted)] shrink-0" />
              ) : (
                <ChevronDown className="w-4 h-4 text-[var(--ph-text-muted)] shrink-0" />
              )}
            </button>

            {advancedToolsOpen ? (
              <div className="border-t border-[var(--ph-border)] p-4 space-y-4 bg-[var(--ph-surface-subtle)]/40">
                {canBulkPublish && (stats?.inReviewVerifiedCount ?? 0) > 0 ? (
                  <div className="rounded-xl border border-[var(--ph-primary)]/30 bg-[var(--ph-primary-soft)]/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-semibold text-[var(--ph-text)]">
                        {t('admin.inReviewBreakdownHint', {
                          verified: stats?.inReviewVerifiedCount ?? 0,
                          needsKey: stats?.inReviewNeedsKeyCount ?? 0,
                        })}
                      </p>
                      <p className="text-[var(--ph-text-muted)]">
                        {t('admin.bulkPublishConfirmSafetyNote', {
                          needsKeyCount: stats?.inReviewNeedsKeyCount ?? 0,
                        })}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      data-testid="bulk-publish-verified-btn"
                      disabled={bulkPublishing}
                      onClick={() => setBulkPublishDialogOpen(true)}
                      className="shrink-0"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {t('admin.bulkPublishVerifiedBtn', {
                          count: stats?.inReviewVerifiedCount ?? 0,
                        })}
                      </span>
                    </Button>
                  </div>
                ) : null}

                {/* QCM/QCS AI QA Audit & Sans Corrigé Officiel (IA) Unlock Bar */}
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 flex flex-col gap-3">
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('admin.qcmQaAuditBatchHint')}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="qcm-qa-audit-batch-btn"
                      disabled={auditingQaBatch}
                      onClick={() => void handleRunQcmAiAuditBatch()}
                    >
                      {auditingQaBatch ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {auditingQaBatch
                          ? t('admin.qaAuditBatchRunning')
                          : t('admin.qcmQaAuditBatchBtn')}
                      </span>
                    </Button>

                    {canBulkPublish && (stats?.inReviewNeedsKeyCount ?? 0) > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="primary"
                        data-testid="qcm-publish-sans-corrige-btn"
                        disabled={publishingSansCorrige}
                        onClick={() => setSansCorrigeDialogOpen(true)}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('admin.qcmPublishSansCorrigeBtn')}</span>
                      </Button>
                    ) : null}
                  </div>
                </div>

                <SourcePageBatchAttachBar
                  questionType="QCM_QCS"
                  moduleId={moduleFilter}
                  statusFilter={statusFilter}
                  onComplete={async () => {
                    await loadQuestions();
                    onStatsChanged?.();
                  }}
                />

                <DeepForensicsPanel
                  scope="QCM_QCS"
                  onChanged={async () => {
                    await loadQuestions();
                    onStatsChanged?.();
                  }}
                />
              </div>
            ) : null}
          </div>

          <div
            data-testid="qcm-filter-toolbar"
            className="flex flex-wrap items-center gap-3"
          >
            <div className="min-w-[165px] flex-1 basis-[165px]">
              <SelectField
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
              >
                <option value="all">{t('admin.statusAll')}</option>
                <option value="in_review">{t('admin.statusInReview')}</option>
                <option value="draft">{t('admin.statusDraft')}</option>
                <option value="published">{t('admin.statusPublished')}</option>
                <option value="flagged">{t('admin.statusFlagged')}</option>
                <option value="retired">{t('admin.statusRetired')}</option>
              </SelectField>
            </div>

            <div className="min-w-[215px] flex-1 basis-[215px]">
              <SelectField
                aria-label={t('admin.answerKeyFilterLabel')}
                data-testid="answer-key-filter-select"
                value={answerKeyFilter}
                onChange={(e) => setAnswerKeyFilter(e.target.value as AnswerKeyStatusFilter)}
              >
                <option value="all">
                  {t('admin.answerKeyFilterAll', {
                    count: filteredCounts?.total ?? stats?.inReviewCount ?? 0,
                  })}
                </option>
                <option value="verified">
                  {t('admin.answerKeyFilterVerified', {
                    count: filteredCounts?.verified ?? stats?.inReviewVerifiedCount ?? 0,
                  })}
                </option>
                <option value="needs_verification">
                  {t('admin.answerKeyFilterNeedsVerification', {
                    count: filteredCounts?.needsVerification ?? stats?.inReviewNeedsKeyCount ?? 0,
                  })}
                </option>
                <option value="missing_diagram">
                  {t('admin.answerKeyFilterMissingDiagram', {
                    count:
                      filteredCounts?.missingDiagram ?? stats?.inReviewMissingDiagramCount ?? 0,
                  })}
                </option>
              </SelectField>
            </div>

            <div className="min-w-[210px] flex-1 basis-[210px]">
              <SelectField
                aria-label="Filter by module"
                value={moduleFilter}
                onChange={(e) => setModuleFilter(e.target.value)}
              >
                <option value="">{t('practice.filterAllModules')}</option>
                {modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                  </option>
                ))}
              </SelectField>
            </div>

            <div className="min-w-[195px] flex-1 basis-[195px]">
              <SelectField
                aria-label="Filter by type"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
              >
                <option value="QCM_QCS">{t('practice.filterTypeQcmQcs')}</option>
                <option value="QCM">QCM</option>
                <option value="QCS">QCS</option>
              </SelectField>
            </div>

            <div className="min-w-[205px] flex-1 basis-[205px]">
              <SelectField
                aria-label={t('admin.qaAuditFilterLabel')}
                data-testid="qcm-qa-audit-filter-select"
                value={qaAuditFilter}
                onChange={(e) =>
                  setQaAuditFilter(e.target.value as 'all' | 'unaudited' | QaAuditStatus)
                }
              >
                <option value="all">{t('admin.qaAuditFilterAll')}</option>
                <option value="unaudited">{t('admin.qaAuditFilterUnaudited')}</option>
                <option value="aligned">{t('admin.qaAuditStatusAligned')}</option>
                <option value="missing_key">{t('admin.qaAuditStatusMissingKey')}</option>
                <option value="misaligned">{t('admin.qaAuditStatusMisaligned')}</option>
                <option value="merged_or_truncated">{t('admin.qaAuditStatusMerged')}</option>
                <option value="formatting_issues">{t('admin.qaAuditStatusFormatting')}</option>
              </SelectField>
            </div>

            <div className="relative min-w-[220px] flex-[1.4] basis-[220px]">
              <Search className="w-4 h-4 text-[var(--ph-text-subtle)] absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none" />
              <Input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={t('common.search')}
                className="ps-9"
              />
            </div>
          </div>

          {loading ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : questions.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('common.noResults')}
            </div>
          ) : (
            <div className="space-y-4">
              {questions.map((q) => {
                const hasAttachedImage = Boolean(
                  (q.attachedImageUrl || q.imageUrl || '').trim() || q.sourcePageImageId
                );
                const missingDiagram =
                  !hasAttachedImage &&
                  (hasMissingDiagramMarker(q.explanation) ||
                    detectMissingVisualOrContext(
                      q.stem,
                      q.options,
                      {
                        hasImage: false,
                        imageUrl: null,
                        sourcePageImageId: null,
                        questionType: q.questionType,
                      },
                      q.questionType
                    ).missing);
                const needsKeyVerification =
                  q.options.every((o) => !o.isCorrect) ||
                  hasNeedsVerificationMarker(q.explanation);
                const cleanExplanation = formatCleanQuestionExplanation(q.explanation);
                const qaAudit = q.qaAudit ?? null;
                const isQaBusy = busyQaQuestionId === q.id;

                return (
                  <article
                    key={q.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {q.moduleCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{q.questionType}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {q.questionType === 'QCM' && q.scoringMode === 'partial'
                              ? t('practice.partialBadge')
                              : t('practice.strictBadge')}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="tabular-nums">
                            {t('practice.difficultyLabel', { level: q.difficulty })}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-semibold ${
                              q.status === 'published'
                                ? 'text-[var(--ph-success)]'
                                : q.status === 'flagged' || q.status === 'retired'
                                  ? 'text-[var(--ph-danger)]'
                                  : 'text-[var(--ph-accent)]'
                            }`}
                          >
                            {statusLabel(q.status)}
                          </span>
                          {q.sourceQuestionRef ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">{q.sourceQuestionRef}</span>
                            </>
                          ) : null}
                          {missingDiagram ? (
                            <span
                              data-testid="missing-diagram-badge"
                              className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-danger-soft)] text-[var(--ph-danger)] font-medium"
                            >
                              {t('admin.missingDiagramBadge')}
                            </span>
                          ) : null}
                          {needsKeyVerification ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-medium">
                              {t('admin.qsourceAnswerKeyNeedsVerification')}
                            </span>
                          ) : !missingDiagram && q.status === 'in_review' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-success-soft)] text-[var(--ph-success)] font-medium">
                              {t('admin.inReviewVerifiedBadge')}
                            </span>
                          ) : null}
                        </div>
                        <AdminSourcePageControls
                          question={q}
                          onUpdated={async () => {
                            await loadQuestions();
                            onStatsChanged?.();
                          }}
                        />
                        <div
                          dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                          className="text-sm font-semibold"
                        >
                          <RichMathText
                            content={q.stem}
                            dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Button variant="outline" size="sm" onClick={() => openEditDialog(q)}>
                          <Edit2 className="w-3.5 h-3.5" />
                          <span>{t('common.edit')}</span>
                        </Button>

                        {q.status !== 'published' ? (
                          <Button
                            size="sm"
                            disabled={missingDiagram}
                            title={
                              missingDiagram ? t('admin.missingDiagramPublishBlocked') : undefined
                            }
                            onClick={() => handleReviewDecision(q.id, 'approve')}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{t('admin.approvePublish')}</span>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleReviewDecision(q.id, 'unpublish')}
                          >
                            <span>{t('admin.unpublishQuestion')}</span>
                          </Button>
                        )}

                        {q.status !== 'flagged' ? (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleReviewDecision(q.id, 'flag')}
                          >
                            <Flag className="w-3.5 h-3.5" />
                            <span>{t('admin.flagQuestion')}</span>
                          </Button>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleReviewDecision(q.id, 'send_to_review')}
                          >
                            <Send className="w-3.5 h-3.5" />
                            <span>{t('admin.sendToReview')}</span>
                          </Button>
                        )}

                        {q.status !== 'retired' ? (
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => handleReviewDecision(q.id, 'reject')}
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>{t('admin.rejectQuestion')}</span>
                          </Button>
                        ) : null}
                      </div>
                    </div>

                    {/* Options with verified correct markers */}
                    <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
                      {q.options.map((opt) => (
                        <li
                          key={opt.id}
                          className={`text-xs rounded-md border px-3 py-2 flex items-center justify-between gap-2 ${
                            opt.isCorrect
                              ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)] font-medium'
                              : 'border-[var(--ph-border)] text-[var(--ph-text-muted)]'
                          }`}
                        >
                          <span dir={q.language === 'ar' ? 'rtl' : 'ltr'}>
                            <strong className="font-mono-tabular me-1.5">{opt.label}.</strong>
                            <RichMathText
                              inline
                              content={opt.optionText}
                              dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                            />
                          </span>
                          {opt.isCorrect ? (
                            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 text-[var(--ph-success)]" />
                          ) : null}
                        </li>
                      ))}
                    </ul>

                    {cleanExplanation ? (
                      <div
                        dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                        className="text-xs text-[var(--ph-text-muted)] pt-2 border-t border-[var(--ph-border)]"
                      >
                        <strong className="text-[var(--ph-text)]">
                          {t('practice.explanationLabel')}:{' '}
                        </strong>
                        <RichMathText
                          inline
                          content={cleanExplanation}
                          dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                        />
                      </div>
                    ) : null}

                    {/* Phase 9.12: Per-Card AI Corrigé QA Audit Panel */}
                    {qaAudit ? (
                      <div
                        data-testid={`qcm-qa-audit-panel-${q.id}`}
                        className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded font-semibold ${
                              qaAudit.status === 'aligned'
                                ? 'bg-[var(--ph-success-soft)] text-[var(--ph-success)]'
                                : qaAudit.status === 'misaligned'
                                  ? 'bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                                  : 'bg-[var(--ph-accent-soft)] text-[var(--ph-accent)]'
                            }`}
                          >
                            {qaAudit.status === 'aligned'
                              ? t('admin.qaAuditStatusAligned')
                              : qaAudit.status === 'missing_key'
                                ? t('admin.qaAuditStatusMissingKey')
                                : qaAudit.status === 'misaligned'
                                  ? t('admin.qaAuditStatusMisaligned')
                                  : qaAudit.status === 'merged_or_truncated'
                                    ? t('admin.qaAuditStatusMerged')
                                    : t('admin.qaAuditStatusFormatting')}
                          </span>
                          {qaAudit.suggestedAnswer ? (
                            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                              {t('admin.qaAuditSuggestedAnswerLabel')}: {qaAudit.suggestedAnswer}
                            </span>
                          ) : null}
                        </div>
                        <p className="text-[var(--ph-text-muted)]">{qaAudit.reason}</p>
                        {qaAudit.suggestedStem ? (
                          <div className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] px-2.5 py-1.5">
                            <span className="font-semibold">{t('admin.qaAuditSuggestedStemLabel')}: </span>
                            <RichMathText inline content={qaAudit.suggestedStem} dir={q.language === 'ar' ? 'rtl' : 'ltr'} />
                          </div>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-2 pt-1">
                          {qaAudit.suggestedStem || qaAudit.suggestedOptions?.length ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isQaBusy}
                              onClick={() => void handleApplyQaCleanup(q.id)}
                            >
                              <span>{t('admin.qaAuditApplyCleanupBtn')}</span>
                            </Button>
                          ) : null}
                          {qaAudit.status === 'misaligned' || qaAudit.status === 'missing_key' ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={isQaBusy}
                              onClick={() => void handleDemoteToSansCorrige(q.id)}
                            >
                              <span>{t('admin.qaAuditDemoteBtn')}</span>
                            </Button>
                          ) : null}
                        </div>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* SUB-TAB 2: BULK CSV / JSON IMPORTER */}
        <TabsContent value="import" className="mt-5 space-y-5">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="imp-format" className="block text-xs font-medium mb-1">
                  {t('admin.importFormat')}
                </label>
                <SelectField
                  id="imp-format"
                  value={importFormat}
                  onChange={(e) => {
                    setImportFormat(e.target.value as 'csv' | 'json');
                    setPreviewResult(null);
                    setCommitResult(null);
                  }}
                >
                  <option value="csv">CSV (RFC 4180)</option>
                  <option value="json">JSON</option>
                </SelectField>
              </div>

              <div>
                <label htmlFor="imp-source" className="block text-xs font-medium mb-1">
                  {t('admin.sourceNameLabel')}
                </label>
                <Input
                  id="imp-source"
                  value={sourceName}
                  onChange={(e) => setSourceName(e.target.value)}
                  placeholder="Annales Alger 2024"
                />
              </div>

              <div>
                <label htmlFor="imp-license" className="block text-xs font-medium mb-1">
                  {t('admin.licenseLabel')}
                </label>
                <SelectField
                  id="imp-license"
                  value={licenseStatus}
                  onChange={(e) =>
                    setLicenseStatus(
                      e.target.value as
                        | 'unknown'
                        | 'public_domain'
                        | 'cc_by'
                        | 'university_authorized'
                        | 'restricted'
                    )
                  }
                >
                  <option value="unknown">unknown</option>
                  <option value="university_authorized">university_authorized</option>
                  <option value="cc_by">cc_by</option>
                  <option value="public_domain">public_domain</option>
                  <option value="restricted">restricted</option>
                </SelectField>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs font-medium cursor-pointer hover:border-[var(--ph-border-strong)]">
                  <FileUp className="w-3.5 h-3.5" />
                  <span>{t('admin.uploadFile')}</span>
                  <input
                    type="file"
                    accept=".csv,.json,text/csv,application/json"
                    onChange={handleFileUpload}
                    className="sr-only"
                  />
                </label>

                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setImportContent(
                      importFormat === 'csv' ? SAMPLE_CSV_TEMPLATE : SAMPLE_JSON_TEMPLATE
                    );
                    setPreviewResult(null);
                    setCommitResult(null);
                  }}
                >
                  {t('admin.loadSample')}
                </Button>
              </div>

              <Input
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                placeholder={t('admin.sourceUrlLabel')}
                className="max-w-xs"
              />
            </div>

            <div>
              <label htmlFor="imp-content" className="block text-xs font-medium mb-1">
                {t('admin.importContentLabel')}
              </label>
              <TextArea
                id="imp-content"
                rows={8}
                className="font-mono-tabular text-xs"
                value={importContent}
                onChange={(e) => {
                  setImportContent(e.target.value);
                  setPreviewResult(null);
                  setCommitResult(null);
                }}
              />
            </div>

            <div className="flex flex-wrap items-center justify-end gap-3">
              <Button
                variant="outline"
                disabled={!importContent.trim() || importing}
                onClick={handlePreviewImport}
              >
                {t('admin.previewImport')}
              </Button>
              <Button
                disabled={!previewResult || previewResult.validCount === 0 || importing}
                onClick={handleCommitImport}
              >
                {t('admin.commitImport')}
              </Button>
            </div>
          </div>

          {previewResult ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('admin.importSummaryValid')}
                  </p>
                  <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-success)]">
                    {previewResult.validCount}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('admin.importSummaryDuplicate')}
                  </p>
                  <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                    {previewResult.duplicateCount}
                  </p>
                </div>
                <div className="rounded-lg border border-[var(--ph-border)] p-3">
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('admin.importSummaryInvalid')}
                  </p>
                  <p className="mt-1 text-xl font-bold font-mono-tabular text-[var(--ph-danger)]">
                    {previewResult.invalidCount}
                  </p>
                </div>
              </div>

              <div className="space-y-2">
                {previewResult.items.map((item) => (
                  <div
                    key={item.rowIndex}
                    className={`rounded-lg border p-3 text-xs space-y-1 ${
                      item.status === 'valid'
                        ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                        : item.status === 'duplicate'
                          ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                          : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono-tabular font-semibold">
                      <span>
                        Row #{item.rowIndex} · {item.moduleCode ?? '—'} ·{' '}
                        {item.questionType ?? '—'}
                      </span>
                      <span className="uppercase">{item.status}</span>
                    </div>
                    {item.stem ? <p className="text-[var(--ph-text)]">{item.stem}</p> : null}
                    {item.errors.length > 0 ? (
                      <ul className="list-disc ps-5 text-[var(--ph-danger)]">
                        {item.errors.map((err, i) => (
                          <li key={i}>{err}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>

              {commitResult ? (
                <p className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                  Job ID: {commitResult.jobId} · Published: {commitResult.publishedCount}
                </p>
              ) : null}
            </div>
          ) : null}
        </TabsContent>

        {canAuditQuestionSources ? (
          <TabsContent value="sources" className="mt-5">
            <QuestionSourceTriagePanel
              modules={modules}
              onNavigateToReviewQueue={() => {
                setStatusFilter('in_review');
                setSubTab('queue');
                void loadQuestions();
              }}
              onQuestionsExtracted={async () => {
                await loadQuestions();
                onStatsChanged?.();
              }}
            />
          </TabsContent>
        ) : null}
      </Tabs>

      {/* Create / Edit Question Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent
          title={editingQuestion ? t('admin.editQuestion') : t('admin.createQuestion')}
        >
          <form onSubmit={handleSaveQuestion} className="space-y-4 max-h-[75vh] overflow-y-auto pe-1">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="q-mod" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="q-mod"
                  value={qModuleId}
                  onChange={(e) => {
                    setQModuleId(e.target.value);
                    setQChapterId('');
                  }}
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="q-chap" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="q-chap"
                  value={qChapterId}
                  onChange={(e) => setQChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {dialogChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label htmlFor="q-type" className="block text-xs font-medium mb-1">
                  {t('practice.filterType')}
                </label>
                <SelectField
                  id="q-type"
                  value={qType}
                  onChange={(e) => {
                    const nextType = e.target.value as QuestionType;
                    setQType(nextType);
                    if (nextType === 'QCS') {
                      setQScoringMode('strict');
                      // Ensure exactly 1 correct option when switching to QCS
                      let found = false;
                      setQOptions((prev) =>
                        prev.map((opt, idx) => {
                          if (opt.isCorrect && !found) {
                            found = true;
                            return opt;
                          }
                          return { ...opt, isCorrect: !found && idx === 0 };
                        })
                      );
                    }
                  }}
                >
                  <option value="QCS">QCS</option>
                  <option value="QCM">QCM</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="q-scoring" className="block text-xs font-medium mb-1">
                  {t('admin.scoringModeLabel')}
                </label>
                <SelectField
                  id="q-scoring"
                  value={qType === 'QCS' ? 'strict' : qScoringMode}
                  disabled={qType === 'QCS'}
                  onChange={(e) => setQScoringMode(e.target.value as 'strict' | 'partial')}
                >
                  <option value="strict">{t('admin.scoringStrictOption')}</option>
                  {qType === 'QCM' ? (
                    <option value="partial">{t('admin.scoringPartialOption')}</option>
                  ) : null}
                </SelectField>
              </div>
              <div>
                <label htmlFor="q-lang" className="block text-xs font-medium mb-1">
                  Lang
                </label>
                <SelectField
                  id="q-lang"
                  value={qLanguage}
                  onChange={(e) => setQLanguage(e.target.value as 'fr' | 'ar')}
                >
                  <option value="fr">FR</option>
                  <option value="ar">AR</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="q-diff" className="block text-xs font-medium mb-1">
                  {t('practice.filterDifficulty')}
                </label>
                <SelectField
                  id="q-diff"
                  value={qDifficulty}
                  onChange={(e) => setQDifficulty(e.target.value)}
                >
                  {[1, 2, 3, 4, 5].map((lvl) => (
                    <option key={lvl} value={String(lvl)}>
                      {lvl}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>

            <div>
              <label htmlFor="q-stem" className="block text-xs font-medium mb-1">
                {t('admin.stemLabel')}
              </label>
              <TextArea
                id="q-stem"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                rows={3}
                required
                value={qStem}
                onChange={(e) => setQStem(e.target.value)}
              />
            </div>

            <QuestionImageEditorField value={qImageUrl} onChange={setQImageUrl} />

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">{t('admin.optionsLabel')}</span>
                {qOptions.length < 5 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const nextLabel = ALL_LABELS[qOptions.length];
                      if (nextLabel) {
                        setQOptions((prev) => [
                          ...prev,
                          { label: nextLabel, optionText: '', isCorrect: false },
                        ]);
                      }
                    }}
                    className="text-xs text-[var(--ph-primary)] hover:underline cursor-pointer"
                  >
                    + {t('admin.addOption')}
                  </button>
                ) : null}
              </div>

              {qOptions.map((opt, idx) => (
                <div key={opt.label} className="flex items-center gap-2">
                  <span className="w-6 text-xs font-mono-tabular font-semibold">{opt.label}</span>
                  <Input
                    required
                    dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                    value={opt.optionText}
                    onChange={(e) =>
                      setQOptions((prev) =>
                        prev.map((o, i) => (i === idx ? { ...o, optionText: e.target.value } : o))
                      )
                    }
                  />
                  <label className="inline-flex items-center gap-1 text-xs shrink-0 cursor-pointer">
                    <input
                      type={qType === 'QCS' ? 'radio' : 'checkbox'}
                      name="q-correct"
                      checked={opt.isCorrect}
                      onChange={() =>
                        setQOptions((prev) =>
                          prev.map((o, i) =>
                            qType === 'QCS'
                              ? { ...o, isCorrect: i === idx }
                              : i === idx
                                ? { ...o, isCorrect: !o.isCorrect }
                                : o
                          )
                        )
                      }
                    />
                    <span>{t('admin.correctToggle')}</span>
                  </label>
                  {qOptions.length > 2 ? (
                    <button
                      type="button"
                      aria-label={`Remove option ${opt.label}`}
                      onClick={() =>
                        setQOptions((prev) =>
                          prev
                            .filter((_, i) => i !== idx)
                            .map((o, newIdx) => ({ ...o, label: ALL_LABELS[newIdx] }))
                        )
                      }
                      className="text-[var(--ph-danger)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  ) : null}
                </div>
              ))}
            </div>

            <div>
              <label htmlFor="q-expl" className="block text-xs font-medium mb-1">
                {t('practice.explanationLabel')}
              </label>
              <TextArea
                id="q-expl"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                rows={2}
                value={qExplanation}
                onChange={(e) => setQExplanation(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="q-ref" className="block text-xs font-medium mb-1">
                {t('practice.sourceRefLabel')}
              </label>
              <Input
                id="q-ref"
                value={qSourceRef}
                onChange={(e) => setQSourceRef(e.target.value)}
                placeholder="ex: Exam 2024 Q12"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Confirm Bulk Publish Verified Questions Dialog */}
      <Dialog open={bulkPublishDialogOpen} onOpenChange={setBulkPublishDialogOpen}>
        <DialogContent title={t('admin.bulkPublishConfirmTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text)]">
              {t('admin.bulkPublishConfirmBody', {
                verifiedCount: stats?.inReviewVerifiedCount ?? 0,
              })}
            </p>
            <div className="rounded-lg border border-[var(--ph-accent)]/40 bg-[var(--ph-accent-soft)] px-3.5 py-2.5 text-xs text-[var(--ph-accent)] font-medium">
              {t('admin.bulkPublishConfirmSafetyNote', {
                needsKeyCount: stats?.inReviewNeedsKeyCount ?? 0,
              })}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={bulkPublishing}
                onClick={() => setBulkPublishDialogOpen(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                data-testid="confirm-bulk-publish-btn"
                disabled={bulkPublishing || (stats?.inReviewVerifiedCount ?? 0) === 0}
                onClick={() => void handleBulkPublishVerified()}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>
                  {bulkPublishing
                    ? t('admin.bulkPublishRunningBtn')
                    : t('admin.bulkPublishConfirmAction', {
                        count: stats?.inReviewVerifiedCount ?? 0,
                      })}
                </span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {/* Confirm Promote Unkeyed QCM/QCS to Sans Corrigé Officiel (IA) */}
      <Dialog open={sansCorrigeDialogOpen} onOpenChange={setSansCorrigeDialogOpen}>
        <DialogContent title={t('admin.qcmPublishSansCorrigeTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text)]">
              {t('admin.qcmPublishSansCorrigeBody')}
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                disabled={publishingSansCorrige}
                onClick={() => setSansCorrigeDialogOpen(false)}
              >
                {t('common.cancel')}
              </Button>
              <Button
                type="button"
                data-testid="confirm-qcm-publish-sans-corrige-btn"
                disabled={publishingSansCorrige}
                onClick={() => void handlePublishMcqSansCorrige()}
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{t('admin.qcmPublishSansCorrigeBtn')}</span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
