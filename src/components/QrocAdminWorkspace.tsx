import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit2,
  ExternalLink,
  FileUp,
  Flag,
  FolderCheck,
  Loader2,
  Play,
  Plus,
  Scissors,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Unplug,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { Dialog, DialogContent } from './ui/dialog';
import { Input, SelectField, TextArea } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  apiFetchWithGoogleToken,
  ApiClientError,
  applyQrocQaCleanup,
  demoteQrocToSansCorrige,
  runQrocAiAuditBatch,
  splitQrocQaQuestion,
  type AnswerKeyStatusFilter,
  type BulkPublishVerifiedResult,
  type DriveDiscoveryScanSummary,
  type ImportCommitResult,
  type ImportPreviewResult,
  type ModuleItem,
  type PublishSansCorrigeResult,
  type QaAuditStatus,
  type QrocRescueAndExtractResponseDto,
  type QuestionSourceItemDto,
  type QuestionSourcesResponseDto,
  type QuestionStatus,
  type StaffFilteredCounts,
  type StaffQuestionItem,
  type StaffQueueStats,
} from '../lib/api';
import {
  AdminDriveAuthError,
  checkAdminDriveTokenExpiry,
  clearAdminDriveTokenOnExpiry,
  connectAdminGoogleDrive,
  disconnectAdminGoogleDrive,
  getAdminDriveToken,
  getAdminDriveTokenSnapshot,
  subscribeAdminDriveAuth,
} from '../lib/adminDriveDiscoveryAuth';
import { flattenModuleChapters, getModuleDisplayTitle } from '../lib/curriculumDisplay';
import {
  formatCleanQuestionExplanation,
  hasMissingDiagramMarker,
  hasNeedsVerificationMarker,
} from '../lib/questionDiagramHelpers';
import { detectMissingVisualOrContext } from '../lib/questionSourceExtractor';
import { RichMathText } from './RichMathText';
import { QuestionImageEditorField } from './QuestionImageEditorField';
import { DeepForensicsPanel } from './DeepForensicsPanel';
import { reconcileQaAuditSummaryCounts } from '../lib/sourcePageIntegrityHelpers';
import {
  AdminSourcePageControls,
  SourcePageBatchAttachBar,
} from './SourcePageBatchAttachBar';

interface QrocAdminWorkspaceProps {
  modules: ModuleItem[];
  onStatsChanged?: () => void;
  canRescueDriveSources?: boolean;
  canBulkPublish?: boolean;
}

const DEFAULT_Y2_SCAN_ID = 'dscan-80f2cb58-827';

const SAMPLE_QROC_CSV = `module_code,chapter_slug,language,stem,corrigé_type,mots_clés,explanation,difficulty,source_question_ref
Y2-BIOCHIMIE,,fr,"Citer deux mécanismes de régulation allostérique d'une enzyme Michaelienne.","1) Fixation d'effecteurs positifs (activateurs) ou négatifs (inhibiteurs) sur un site distinct du site actif ; 2) Transition concertée entre état tendu (T) peu affin et état relâché (R) très affin.","allostérie,effecteur,état T,état R","Les enzymes allostériques présentent une cinétique sigmoïde.",2,sample-qroc-csv-1
Y2-GENETIQUE,,fr,"Définir le phénomène de dégénérescence du code génétique.","Un même acide aminé peut être codé par plusieurs codons différents (codons synonymes), ce qui limite l'impact de certaines mutations ponctuelles en 3e base (wobble).","codons synonymes,wobble,acides aminés","Sur 64 codons, 61 codent pour 20 acides aminés et 3 sont des codons stop.",2,sample-qroc-csv-2`;

const SAMPLE_QROC_JSON = JSON.stringify(
  [
    {
      module_code: 'Y2-PHYSIOPATHOLOGIE',
      question_type: 'QROC',
      language: 'fr',
      stem: "Citer les quatre signes cardinaux classiques de l'inflammation aiguë (tétraède de Celse).",
      model_answer: 'Rougeur (rubor), Chaleur (calor), Tuméfaction (tumor) et Douleur (dolor).',
      keywords: ['rougeur', 'chaleur', 'tuméfaction', 'douleur'],
      explanation: 'La perte de fonction (functio laesa) constitue le 5e signe ajouté ultérieurement.',
      difficulty: 1,
      source_question_ref: 'sample-qroc-json-1',
    },
  ],
  null,
  2
);

function parseKeywordsInput(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;\n]/)) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function isQrocMissingDiagram(q: StaffQuestionItem): boolean {
  const hasImage = Boolean((q.attachedImageUrl || q.imageUrl || '').trim() || q.sourcePageImageId);
  if (hasImage) return false;
  if (hasMissingDiagramMarker(q.explanation)) return true;
  return detectMissingVisualOrContext(q.stem, q.options, {
    hasImage: false,
    imageUrl: null,
    sourcePageImageId: null,
  }).missing;
}

function isQrocReadyToPublish(q: StaffQuestionItem): boolean {
  return (
    Boolean(q.modelAnswer && q.modelAnswer.trim().length > 0) &&
    !hasNeedsVerificationMarker(q.explanation) &&
    !isQrocMissingDiagram(q)
  );
}

export function QrocAdminWorkspace({
  modules,
  onStatsChanged,
  canRescueDriveSources = false,
  canBulkPublish = false,
}: QrocAdminWorkspaceProps) {
  const { locale, t } = useI18n();
  const [subTab, setSubTab] = useState<'queue' | 'import' | 'sources'>('queue');

  // Queue state
  const [statusFilter, setStatusFilter] = useState<string>('in_review');
  const [answerKeyFilter, setAnswerKeyFilter] = useState<AnswerKeyStatusFilter>('all');
  const [qaAuditFilter, setQaAuditFilter] = useState<'all' | QaAuditStatus | 'unaudited'>('all');
  const [moduleFilter, setModuleFilter] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [questions, setQuestions] = useState<StaffQuestionItem[]>([]);
  const [stats, setStats] = useState<StaffQueueStats | null>(null);
  const [filteredCounts, setFilteredCounts] = useState<StaffFilteredCounts | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [bulkPublishDialogOpen, setBulkPublishDialogOpen] = useState(false);
  const [bulkPublishing, setBulkPublishing] = useState(false);
  const [sansCorrigeDialogOpen, setSansCorrigeDialogOpen] = useState(false);
  const [publishingSansCorrige, setPublishingSansCorrige] = useState(false);
  const [runningQaAudit, setRunningQaAudit] = useState(false);
  const [busyQaQuestionId, setBusyQaQuestionId] = useState<string | null>(null);

  // Create/Edit QROC modal state
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<StaffQuestionItem | null>(null);
  const [qModuleId, setQModuleId] = useState(modules[0]?.id ?? '');
  const [qChapterId, setQChapterId] = useState('');
  const [qLanguage, setQLanguage] = useState<'fr' | 'ar'>('fr');
  const [qDifficulty, setQDifficulty] = useState('3');
  const [qStem, setQStem] = useState('');
  const [qImageUrl, setQImageUrl] = useState<string | null>(null);
  const [qModelAnswer, setQModelAnswer] = useState('');
  const [qKeywordsInput, setQKeywordsInput] = useState('');
  const [qExplanation, setQExplanation] = useState('');
  const [qSourceRef, setQSourceRef] = useState('');
  const [savingQuestion, setSavingQuestion] = useState(false);

  // Import state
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

  // Drive QROC Sources & Rescue state
  const tokenSnapshot = useSyncExternalStore(
    subscribeAdminDriveAuth,
    getAdminDriveTokenSnapshot,
    getAdminDriveTokenSnapshot
  );
  const hasValidToken = tokenSnapshot.status === 'connected' && tokenSnapshot.hasToken;
  const isTokenExpired = tokenSnapshot.status === 'expired';
  const googleAccount = tokenSnapshot.account;
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [scans, setScans] = useState<DriveDiscoveryScanSummary[]>([]);
  const [selectedScanId, setSelectedScanId] = useState<string>(DEFAULT_Y2_SCAN_ID);
  const [sourcesData, setSourcesData] = useState<QuestionSourcesResponseDto | null>(null);
  const [loadingSources, setLoadingSources] = useState(false);
  const [rescuing, setRescuing] = useState(false);
  const [autoExtracting, setAutoExtracting] = useState(false);
  const [stopRequested, setStopRequested] = useState(false);
  const autoExtractStopRef = useRef(false);
  const [autoChainStats, setAutoChainStats] = useState<{
    batchesCompleted: number;
    cumulativeProcessedFiles: number;
    cumulativeInserted: number;
    cumulativeDuplicates: number;
  } | null>(null);
  const [busySourceFileId, setBusySourceFileId] = useState<string | null>(null);
  const [purgingLegacyNoise, setPurgingLegacyNoise] = useState(false);
  const [pairingCompanions, setPairingCompanions] = useState(false);
  const [lastRescueResult, setLastRescueResult] =
    useState<QrocRescueAndExtractResponseDto | null>(null);

  useEffect(() => {
    checkAdminDriveTokenExpiry();
    return () => {
      autoExtractStopRef.current = true;
    };
  }, []);

  const loadQuestions = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const params = new URLSearchParams();
      if (statusFilter) params.set('status', statusFilter);
      if (answerKeyFilter !== 'all') params.set('answerKeyStatus', answerKeyFilter);
      if (qaAuditFilter !== 'all') params.set('qaAuditStatus', qaAuditFilter);
      if (moduleFilter) params.set('moduleId', moduleFilter);
      params.set('type', 'QROC');
      params.set('statsScope', 'QROC');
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
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, answerKeyFilter, qaAuditFilter, moduleFilter, searchQuery, t]);

  useEffect(() => {
    void loadQuestions();
  }, [loadQuestions]);

  const loadSources = useCallback(
    async (preferredScanId: string) => {
      if (!canRescueDriveSources) return;
      setLoadingSources(true);
      setErrorMsg(null);
      try {
        const scanRes = await apiFetch<{ scans: DriveDiscoveryScanSummary[] }>(
          '/api/admin/drive-discovery/scans'
        );
        setScans(scanRes.scans);
        const resolved =
          scanRes.scans.find((s) => s.id === preferredScanId) ??
          scanRes.scans.find((s) => s.id === DEFAULT_Y2_SCAN_ID) ??
          scanRes.scans.find((s) => s.status === 'completed') ??
          scanRes.scans[0];

        if (!resolved) {
          setSourcesData(null);
          return;
        }
        if (resolved.id !== selectedScanId) {
          setSelectedScanId(resolved.id);
        }

        const sourcesRes = await apiFetch<QuestionSourcesResponseDto>(
          `/api/admin/drive-discovery/scans/${encodeURIComponent(resolved.id)}/question-sources`
        );
        setSourcesData(sourcesRes);
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
      } finally {
        setLoadingSources(false);
      }
    },
    [canRescueDriveSources, selectedScanId, t]
  );

  useEffect(() => {
    if (subTab === 'sources' && canRescueDriveSources) {
      void loadSources(selectedScanId);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subTab, selectedScanId, canRescueDriveSources]);

  const qrocSourceCandidates = useMemo(() => {
    if (!sourcesData) return [];
    return sourcesData.items.filter((it) => {
      if (it.triageStatus === 'approved_for_qroc') return true;
      if (
        /\bdiapo(?:s|sitifs?|sitives?)?\b|\.(?:ppt|pptx)\b/i.test(`${it.name} ${it.pathText}`) ||
        /(?:powerpoint|presentation)/i.test(it.mimeType)
      ) {
        return false;
      }
      return (
        it.triageStatus === 'excluded_lecture_false_positive' ||
        it.triageStatus === 'excluded_no_answer_key' ||
        /\b(?:td|emd|solution|qroc|sujet|rattrapage)\b/i.test(it.name)
      );
    });
  }, [sourcesData]);

  const qrocBatchProgress = useMemo(() => {
    const items = sourcesData?.items ?? [];
    const approved = items.filter((it) => it.triageStatus === 'approved_for_qroc');
    const total = approved.length;
    const extracted = approved.filter((it) => Boolean(it.lastExtractedAt)).length;
    const remaining = Math.max(0, total - extracted);
    const nextBatchCount = Math.min(30, remaining);
    const hasRecoverable = qrocSourceCandidates.some(
      (it) => it.triageStatus !== 'approved_for_qroc'
    );
    return {
      total,
      extracted,
      remaining,
      nextBatchCount,
      hasRecoverable,
      percent: total > 0 ? Math.round((extracted / total) * 100) : 0,
    };
  }, [sourcesData, qrocSourceCandidates]);

  function openCreateDialog() {
    setEditingQuestion(null);
    setQModuleId(modules[0]?.id ?? '');
    setQChapterId('');
    setQLanguage(locale === 'ar' ? 'ar' : 'fr');
    setQDifficulty('3');
    setQStem('');
    setQImageUrl(null);
    setQModelAnswer('');
    setQKeywordsInput('');
    setQExplanation('');
    setQSourceRef('');
    setDialogOpen(true);
  }

  function openEditDialog(q: StaffQuestionItem) {
    setEditingQuestion(q);
    setQModuleId(q.moduleId);
    setQChapterId(q.chapterId ?? '');
    setQLanguage(q.language);
    setQDifficulty(String(q.difficulty));
    setQStem(q.stem);
    setQImageUrl(q.imageUrl ?? null);
    setQModelAnswer(q.modelAnswer ?? '');
    setQKeywordsInput((q.keywords ?? []).join(', '));
    setQExplanation(formatCleanQuestionExplanation(q.explanation));
    setQSourceRef(q.sourceQuestionRef ?? '');
    setDialogOpen(true);
  }

  async function handleSaveQuestion(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSavingQuestion(true);
    try {
      const trimmedModelAnswer = qModelAnswer.trim();
      const cleanedExplanation = formatCleanQuestionExplanation(qExplanation);
      const payload = {
        moduleId: qModuleId,
        chapterId: qChapterId || null,
        questionType: 'QROC' as const,
        scoringMode: 'strict' as const,
        language: qLanguage,
        difficulty: Number(qDifficulty),
        stem: qStem,
        imageUrl: qImageUrl,
        modelAnswer: trimmedModelAnswer,
        keywords: parseKeywordsInput(qKeywordsInput),
        explanation: cleanedExplanation,
        sourceQuestionRef: qSourceRef || null,
        initialStatus: 'in_review' as const,
        options: [],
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
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setSavingQuestion(false);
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
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    }
  }

  async function handleBulkPublishVerified() {
    setErrorMsg(null);
    setStatusBanner(null);
    setBulkPublishing(true);
    try {
      const res = await apiFetch<BulkPublishVerifiedResult>(
        '/api/admin/questions/bulk-publish-verified',
        {
          method: 'POST',
          body: JSON.stringify({ questionType: 'QROC' }),
        }
      );
      setBulkPublishDialogOpen(false);
      setStats(res.stats);
      setStatusBanner(
        t('admin.qrocBulkPublishDoneNotice', {
          publishedCount: res.publishedCount,
          blockedCount: res.blockedNeedsVerificationCount,
        })
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBulkPublishing(false);
    }
  }

  async function handlePublishSansCorrige() {
    setErrorMsg(null);
    setStatusBanner(null);
    setPublishingSansCorrige(true);
    try {
      const res = await apiFetch<PublishSansCorrigeResult>(
        '/api/admin/qroc/publish-sans-corrige',
        { method: 'POST' }
      );
      setSansCorrigeDialogOpen(false);
      setStats(res.stats);
      setStatusBanner(
        t('admin.qrocPublishSansCorrigeDoneNotice', {
          promoted: res.promotedCount,
          cleared: res.misalignedClearedCount,
          skippedDiagram: res.skippedMissingDiagramCount,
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

  async function handleRunQaAuditBatch() {
    if (runningQaAudit) return;
    setErrorMsg(null);
    setStatusBanner(null);
    setRunningQaAudit(true);
    try {
      const normalizedStatus: 'in_review' | 'published' | 'all' =
        statusFilter === 'in_review' || statusFilter === 'published'
          ? statusFilter
          : 'all';
      const res = await runQrocAiAuditBatch({
        batchSize: 10,
        onlyUnaudited: true,
        statusFilter: normalizedStatus,
      });
      const summary = reconcileQaAuditSummaryCounts({
        results: res.results,
        auditedCount: res.auditedCount,
        failedCount: res.failedCount,
        skippedCount: res.skippedCount,
      });
      setStatusBanner(
        t('admin.qaAuditBatchDone', {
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
      setRunningQaAudit(false);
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

  async function handleSplitQaQuestion(questionId: string) {
    setBusyQaQuestionId(questionId);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      await splitQrocQaQuestion(questionId);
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

  async function handlePreviewImport() {
    setErrorMsg(null);
    setStatusBanner(null);
    setCommitResult(null);
    setImporting(true);
    try {
      const res = await apiFetch<ImportPreviewResult>('/api/staff/qroc/import/preview', {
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
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setImporting(false);
    }
  }

  async function handleCommitImport() {
    setErrorMsg(null);
    setStatusBanner(null);
    setImporting(true);
    try {
      const res = await apiFetch<ImportCommitResult>('/api/staff/qroc/import/commit', {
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
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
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

  async function handleConnectGoogleDrive() {
    setConnectingGoogle(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      await connectAdminGoogleDrive();
      setStatusBanner(t('admin.qsourceDriveConnectedNotice'));
    } catch (err) {
      if (err instanceof AdminDriveAuthError || err instanceof ApiClientError) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setConnectingGoogle(false);
    }
  }

  async function handleDisconnectGoogleDrive() {
    await disconnectAdminGoogleDrive();
    setStatusBanner(null);
  }

  async function handleRescueAndExtract(reclassifyOnly = !hasValidToken) {
    if (!selectedScanId || rescuing || autoExtracting) return;
    setRescuing(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const token = !reclassifyOnly ? getAdminDriveToken() : null;
      const res = await apiFetchWithGoogleToken<QrocRescueAndExtractResponseDto>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/qroc-rescue-and-extract`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ reclassifyOnly, batchSize: 30 }),
        }
      );
      setSourcesData({ summary: res.summary, items: res.items });
      setLastRescueResult(res);
      if (!reclassifyOnly && !res.extraction.requiresDriveOauth && res.extraction.batchProcessedCount > 0) {
        setStatusBanner(
          t('admin.qrocBatchDoneNotice', {
            batchProcessed: res.extraction.batchProcessedCount,
            inserted: res.extraction.newQrocInReview,
            duplicates: res.extraction.duplicatesSkipped,
            remaining: res.extraction.remainingToExtractCount,
          })
        );
      } else {
        setStatusBanner(
          t('admin.qrocRescueDoneNotice', {
            reclassified: res.rescue.reclassifiedCount,
            inserted: res.extraction.newQrocInReview,
            duplicates: res.extraction.duplicatesSkipped,
          })
        );
      }
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'DRIVE_TOKEN_EXPIRED' || err.code === 'DRIVE_TOKEN_REQUIRED') {
          clearAdminDriveTokenOnExpiry();
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setRescuing(false);
    }
  }

  async function handlePurgeLegacyQrocNoise() {
    if (purgingLegacyNoise) return;
    setPurgingLegacyNoise(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await apiFetch<{
        executed: boolean;
        purgedLegacyInReviewCount: number;
        purgedQuarantinedDraftCount: number;
        deletedQuestionsCount: number;
        stats: StaffQueueStats;
      }>('/api/admin/qroc/purge-legacy-noise', {
        method: 'POST',
      });
      setStats(res.stats);
      setStatusBanner(
        res.deletedQuestionsCount > 0
          ? t('admin.qrocPurgeLegacyDoneNotice', {
              deleted: res.deletedQuestionsCount,
              inReview: res.purgedLegacyInReviewCount,
              drafts: res.purgedQuarantinedDraftCount,
            })
          : t('admin.qrocPurgeLegacyAlreadyCleanNotice')
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setPurgingLegacyNoise(false);
    }
  }

  async function handlePairCompanionAnswerKeys() {
    if (!selectedScanId || rescuing || autoExtracting || pairingCompanions) return;
    const token = getAdminDriveToken();
    if (!token) {
      setErrorMsg(t('admin.qsourceDriveRequiredLabel'));
      return;
    }
    setPairingCompanions(true);
    setErrorMsg(null);
    setStatusBanner(null);
    try {
      const res = await apiFetchWithGoogleToken<QrocRescueAndExtractResponseDto>(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/qroc-rescue-and-extract`,
        token,
        {
          method: 'POST',
          body: JSON.stringify({ reclassifyOnly: false, pairCompanionsOnly: true, batchSize: 50 }),
        }
      );
      setSourcesData({ summary: res.summary, items: res.items });
      setLastRescueResult(res);
      setStatusBanner(
        t('admin.qrocPairCompanionsDoneNotice', {
          processed: res.extraction.batchProcessedCount,
          companionMatched: res.extraction.companionMatchedCount ?? 0,
          upgraded: res.extraction.upgradedExistingQrocsCount ?? 0,
          inserted: res.extraction.newQrocInReview,
        })
      );
      await loadQuestions();
      onStatsChanged?.();
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.code === 'DRIVE_TOKEN_EXPIRED' || err.code === 'DRIVE_TOKEN_REQUIRED') {
          clearAdminDriveTokenOnExpiry();
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setPairingCompanions(false);
    }
  }

  function handleStopAutoExtract() {
    autoExtractStopRef.current = true;
    setStopRequested(true);
  }

  async function handleAutoExtractAll() {
    if (!selectedScanId || rescuing || autoExtracting) return;
    const initialToken = getAdminDriveToken();
    if (!initialToken) {
      setErrorMsg(t('admin.qsourceDriveRequiredLabel'));
      return;
    }

    autoExtractStopRef.current = false;
    setAutoExtracting(true);
    setStopRequested(false);
    setErrorMsg(null);
    setStatusBanner(null);

    let batchesCompleted = 0;
    let cumulativeProcessedFiles = 0;
    let cumulativeInserted = 0;
    let cumulativeDuplicates = 0;
    let previousRemaining: number | null = null;

    setAutoChainStats({
      batchesCompleted: 0,
      cumulativeProcessedFiles: 0,
      cumulativeInserted: 0,
      cumulativeDuplicates: 0,
    });

    try {
      while (!autoExtractStopRef.current) {
        const currentToken = getAdminDriveToken();
        if (!currentToken) {
          clearAdminDriveTokenOnExpiry();
          setErrorMsg(t('admin.qsourceDriveExpiredLabel'));
          break;
        }

        let res: QrocRescueAndExtractResponseDto;
        try {
          res = await apiFetchWithGoogleToken<QrocRescueAndExtractResponseDto>(
            `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/qroc-rescue-and-extract`,
            currentToken,
            {
              method: 'POST',
              body: JSON.stringify({ reclassifyOnly: false, batchSize: 30 }),
            }
          );
        } catch (err) {
          if (err instanceof ApiClientError && err.status === 429 && !autoExtractStopRef.current) {
            const waitMs = 2000;
            const steps = Math.ceil(waitMs / 250);
            for (let s = 0; s < steps && !autoExtractStopRef.current; s += 1) {
              await new Promise((resolve) => setTimeout(resolve, 250));
            }
            if (autoExtractStopRef.current) {
              setStatusBanner(
                t('admin.qrocAutoExtractStoppedNotice', {
                  batches: batchesCompleted,
                  processed: cumulativeProcessedFiles,
                  inserted: cumulativeInserted,
                  duplicates: cumulativeDuplicates,
                })
              );
              break;
            }
            continue;
          }
          throw err;
        }

        setSourcesData({ summary: res.summary, items: res.items });
        setLastRescueResult(res);

        batchesCompleted += 1;
        cumulativeProcessedFiles += res.extraction.batchProcessedCount;
        cumulativeInserted += res.extraction.newQrocInReview;
        cumulativeDuplicates += res.extraction.duplicatesSkipped;

        setAutoChainStats({
          batchesCompleted,
          cumulativeProcessedFiles,
          cumulativeInserted,
          cumulativeDuplicates,
        });

        if (res.extraction.requiresDriveOauth) {
          setErrorMsg(t('admin.qsourceDriveRequiredLabel'));
          break;
        }

        const remaining = res.extraction.remainingToExtractCount;
        if (remaining <= 0) {
          setStatusBanner(
            t('admin.qrocAutoExtractFinishedNotice', {
              batches: batchesCompleted,
              processed: cumulativeProcessedFiles,
              inserted: cumulativeInserted,
              duplicates: cumulativeDuplicates,
            })
          );
          break;
        }

        if (
          res.extraction.batchProcessedCount === 0 &&
          (res.rescue.reclassifiedCount === 0 ||
            (previousRemaining !== null && remaining >= previousRemaining))
        ) {
          setStatusBanner(
            t('admin.qrocAutoExtractStoppedNotice', {
              batches: batchesCompleted,
              processed: cumulativeProcessedFiles,
              inserted: cumulativeInserted,
              duplicates: cumulativeDuplicates,
            })
          );
          break;
        }
        previousRemaining = remaining;

        if (autoExtractStopRef.current) {
          setStatusBanner(
            t('admin.qrocAutoExtractStoppedNotice', {
              batches: batchesCompleted,
              processed: cumulativeProcessedFiles,
              inserted: cumulativeInserted,
              duplicates: cumulativeDuplicates,
            })
          );
          break;
        }

        setStatusBanner(
          t('admin.qrocAutoExtractProgressBanner', {
            batches: batchesCompleted,
            processed: cumulativeProcessedFiles,
            inserted: cumulativeInserted,
            remaining,
          })
        );
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (
          err.status === 401 ||
          err.code === 'DRIVE_TOKEN_EXPIRED' ||
          err.code === 'DRIVE_TOKEN_REQUIRED'
        ) {
          clearAdminDriveTokenOnExpiry();
        }
        setErrorMsg(err.message);
      } else {
        setErrorMsg(t('common.errorGeneric'));
      }
    } finally {
      setAutoExtracting(false);
      setStopRequested(false);
      await loadQuestions();
      onStatsChanged?.();
    }
  }

  async function handleMarkSourceAsApprovedQroc(item: QuestionSourceItemDto) {
    if (!selectedScanId) return;
    setBusySourceFileId(item.driveFileId);
    setErrorMsg(null);
    try {
      const res = await apiFetch<
        QuestionSourcesResponseDto & { updatedItem: QuestionSourceItemDto }
      >(
        `/api/admin/drive-discovery/scans/${encodeURIComponent(selectedScanId)}/question-sources/${encodeURIComponent(item.driveFileId)}/triage`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            triageStatus: 'approved_for_qroc',
            targetModuleCode: item.targetModuleCode ?? item.stagingModuleCode ?? null,
            notes: item.notes,
          }),
        }
      );
      setSourcesData({ summary: res.summary, items: res.items });
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusySourceFileId(null);
    }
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
    <div className="space-y-5" data-testid="qroc-admin-workspace">
      {/* KPI Metrics Strip scoped to QROC */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
          <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.statusInReview')}</p>
          <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
            {stats?.inReviewCount ?? 0}
          </p>
          {stats ? (
            <p className="mt-1 text-[11px] font-mono-tabular text-[var(--ph-text-muted)]">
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
          {stats && stats.publishedOfficialCount !== undefined ? (
            <p className="mt-1 text-[11px] font-mono-tabular text-[var(--ph-text-muted)]">
              {t('admin.publishedBreakdownHint', {
                official: stats.publishedOfficialCount,
                sansCorrige: stats.publishedSansCorrigeCount ?? 0,
              })}
            </p>
          ) : null}
        </div>
      </div>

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

      <Tabs
        value={subTab}
        onValueChange={(v) => setSubTab(v as 'queue' | 'import' | 'sources')}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <TabsList>
            <TabsTrigger value="queue" data-testid="qroc-tab-queue">
              {t('admin.qrocTabQueue')}
            </TabsTrigger>
            <TabsTrigger value="import" data-testid="qroc-tab-import">
              {t('admin.qrocTabImport')}
            </TabsTrigger>
            {canRescueDriveSources ? (
              <TabsTrigger value="sources" data-testid="qroc-tab-sources">
                {t('admin.qrocTabSources')}
              </TabsTrigger>
            ) : null}
          </TabsList>

          <div className="flex flex-wrap items-center gap-2">
            {canBulkPublish ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="qroc-purge-legacy-btn"
                disabled={purgingLegacyNoise || loading}
                onClick={() => void handlePurgeLegacyQrocNoise()}
              >
                {purgingLegacyNoise ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Trash2 className="w-4 h-4" />
                )}
                <span>
                  {purgingLegacyNoise
                    ? t('admin.qrocPurgeLegacyRunningBtn')
                    : t('admin.qrocPurgeLegacyBtn')}
                </span>
              </Button>
            ) : null}
            <Button size="sm" onClick={openCreateDialog} data-testid="qroc-create-btn">
              <Plus className="w-4 h-4" />
              <span>{t('admin.qrocCreateBtn')}</span>
            </Button>
          </div>
        </div>

        {/* SUB-TAB 1: QROC QUEUE */}
        <TabsContent value="queue" className="mt-5 space-y-4">
          {canBulkPublish ? (
            <div className="space-y-3">
              {(stats?.inReviewVerifiedCount ?? 0) > 0 ? (
                <div className="rounded-xl border border-[var(--ph-primary)]/30 bg-[var(--ph-primary-soft)]/50 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5 text-xs">
                    <p className="font-semibold text-[var(--ph-text)]">
                      {t('admin.inReviewBreakdownHint', {
                        verified: stats?.inReviewVerifiedCount ?? 0,
                        needsKey: stats?.inReviewNeedsKeyCount ?? 0,
                      })}
                    </p>
                    <p className="text-[var(--ph-text-muted)]">
                      {t('admin.qrocBulkPublishConfirmSafetyNote', {
                        needsKeyCount: stats?.inReviewNeedsKeyCount ?? 0,
                      })}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    data-testid="qroc-bulk-publish-btn"
                    disabled={bulkPublishing}
                    onClick={() => setBulkPublishDialogOpen(true)}
                    className="shrink-0"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>
                      {t('admin.qrocBulkPublishBtn', {
                        count: stats?.inReviewVerifiedCount ?? 0,
                      })}
                    </span>
                  </Button>
                </div>
              ) : null}

              <div className="rounded-xl border border-[var(--ph-accent)]/35 bg-[var(--ph-accent-soft)]/45 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="space-y-0.5 text-xs">
                  <p className="font-semibold text-[var(--ph-text)]">
                    {t('admin.qrocPublishSansCorrigeConfirmTitle')}
                  </p>
                  <p className="text-[var(--ph-text-muted)]">
                    {t('admin.qrocPublishSansCorrigeConfirmBody')}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  data-testid="qroc-publish-sans-corrige-btn"
                  disabled={publishingSansCorrige}
                  onClick={() => setSansCorrigeDialogOpen(true)}
                  className="shrink-0"
                >
                  {publishingSansCorrige ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  <span>
                    {publishingSansCorrige
                      ? t('admin.qrocPublishSansCorrigeRunningBtn')
                      : t('admin.qrocPublishSansCorrigeBtn')}
                  </span>
                </Button>
              </div>
            </div>
          ) : null}

          <SourcePageBatchAttachBar
            questionType="QROC"
            moduleId={moduleFilter}
            statusFilter={statusFilter}
            onComplete={async () => {
              await loadQuestions();
              onStatsChanged?.();
            }}
          />

          <DeepForensicsPanel
            scope="QROC"
            onChanged={async () => {
              await loadQuestions();
              onStatsChanged?.();
            }}
          />

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 py-3">
            <p className="text-xs text-[var(--ph-text-muted)]">
              {t('admin.qaAuditBatchHint')}
            </p>
            <Button
              size="sm"
              variant="outline"
              data-testid="qroc-qa-audit-batch-btn"
              disabled={runningQaAudit || loading}
              onClick={() => void handleRunQaAuditBatch()}
              className="shrink-0"
            >
              {runningQaAudit ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>
                {runningQaAudit
                  ? t('admin.qaAuditBatchRunning')
                  : t('admin.qaAuditBatchBtn')}
              </span>
            </Button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <SelectField
              aria-label="Filter QROC by status"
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

            <SelectField
              aria-label={t('admin.answerKeyFilterLabel')}
              data-testid="qroc-answer-key-filter-select"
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
              <option value="official_only">
                {t('admin.answerKeyFilterOfficialOnly', {
                  count: filteredCounts?.officialOnly ?? stats?.publishedOfficialCount ?? 0,
                })}
              </option>
              <option value="sans_corrige">
                {t('admin.answerKeyFilterSansCorrige', {
                  count: filteredCounts?.sansCorrige ?? stats?.publishedSansCorrigeCount ?? 0,
                })}
              </option>
            </SelectField>

            <SelectField
              aria-label={t('admin.qaAuditFilterLabel')}
              data-testid="qroc-qa-audit-filter-select"
              value={qaAuditFilter}
              onChange={(e) =>
                setQaAuditFilter(e.target.value as 'all' | QaAuditStatus | 'unaudited')
              }
            >
              <option value="all">{t('admin.qaAuditFilterAll')}</option>
              <option value="aligned">{t('admin.qaAuditStatusAligned')}</option>
              <option value="misaligned">{t('admin.qaAuditStatusMisaligned')}</option>
              <option value="merged_or_truncated">{t('admin.qaAuditStatusMerged')}</option>
              <option value="formatting_issues">{t('admin.qaAuditStatusFormatting')}</option>
              <option value="unaudited">{t('admin.qaAuditFilterUnaudited')}</option>
            </SelectField>

            <SelectField
              aria-label="Filter QROC by module"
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

            <div className="relative">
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
              {t('admin.qrocEmptyQueue')}
            </div>
          ) : (
            <div className="space-y-4">
              {questions.map((q) => {
                const missingDiagram = isQrocMissingDiagram(q);
                const ready = isQrocReadyToPublish(q);
                return (
                  <article
                    key={q.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3"
                  >
                    <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {q.moduleCode}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[var(--ph-text)]">QROC</span>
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
                          {q.status === 'published' ? (
                            <span
                              data-testid={
                                q.hasOfficialCorrige === false
                                  ? 'qroc-card-sans-corrige-badge'
                                  : 'qroc-card-official-badge'
                              }
                              className={`inline-flex items-center px-2 py-0.5 rounded font-semibold ${
                                q.hasOfficialCorrige === false
                                  ? 'bg-[var(--ph-accent-soft)] text-[var(--ph-accent)]'
                                  : 'bg-[var(--ph-success-soft)] text-[var(--ph-success)]'
                              }`}
                            >
                              {q.hasOfficialCorrige === false
                                ? t('admin.qrocPublishedSansCorrigeBadge')
                                : t('admin.qrocPublishedOfficialBadge')}
                            </span>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-medium ${
                              ready
                                ? 'text-[var(--ph-success)]'
                                : q.hasOfficialCorrige === false
                                  ? 'text-[var(--ph-accent)]'
                                  : 'text-[var(--ph-accent)]'
                            }`}
                          >
                            {ready
                              ? t('admin.qrocModelAnswerVerifiedBadge')
                              : q.modelAnswer && q.modelAnswer.trim().length > 0
                                ? t('admin.qsourceAnswerKeyNeedsVerification')
                                : t('admin.qrocNeedsModelAnswerBadge')}
                          </span>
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
                          className="text-sm font-semibold leading-snug"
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
                            disabled={!ready}
                            title={
                              missingDiagram
                                ? t('admin.missingDiagramPublishBlocked')
                                : !ready
                                  ? t('admin.qrocPublishBlockedEmptyModel')
                                  : undefined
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

                    <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-2">
                      <p className="text-xs font-semibold text-[var(--ph-text)]">
                        {t('admin.qrocModelAnswerLabel')}
                      </p>
                      {q.modelAnswer && q.modelAnswer.trim().length > 0 ? (
                        <RichMathText
                          content={q.modelAnswer}
                          dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                          className="text-xs leading-relaxed text-[var(--ph-text)]"
                        />
                      ) : (
                        <p className="text-xs text-[var(--ph-accent)]">
                          {t('admin.qrocPublishBlockedEmptyModel')}
                        </p>
                      )}

                      {q.keywords && q.keywords.length > 0 ? (
                        <p className="text-xs text-[var(--ph-text-muted)] pt-1 border-t border-[var(--ph-border)]">
                          <span className="font-medium text-[var(--ph-text)]">
                            {t('practice.qrocKeywordsTitle')}:{' '}
                          </span>
                          {q.keywords.join(' · ')}
                        </p>
                      ) : null}
                    </div>

                    {(() => {
                      const cleanExplanation = formatCleanQuestionExplanation(q.explanation);
                      return cleanExplanation ? (
                        <div
                          dir={q.language === 'ar' ? 'rtl' : 'ltr'}
                          className="text-xs text-[var(--ph-text-muted)] space-y-1"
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
                      ) : null;
                    })()}

                    {q.qaAudit ? (() => {
                      const audit = q.qaAudit;
                      const isBusy = busyQaQuestionId === q.id;
                      const hasSuggestedCleanup = Boolean(
                        audit.suggestedStem ||
                          audit.suggestedModelAnswer ||
                          (audit.suggestedKeywords && audit.suggestedKeywords.length > 0)
                      );
                      const hasSplit = Boolean(audit.splitProposal);
                      const canDemote = Boolean(
                        q.modelAnswer &&
                          q.modelAnswer.trim().length > 0 &&
                          (audit.status === 'misaligned' ||
                            audit.status === 'merged_or_truncated')
                      );
                      const badgeTone =
                        audit.status === 'aligned'
                          ? 'bg-[var(--ph-success-soft)] text-[var(--ph-success)] border-[var(--ph-success)]/30'
                          : audit.status === 'misaligned'
                            ? 'bg-[var(--ph-danger-soft)] text-[var(--ph-danger)] border-[var(--ph-danger)]/30'
                            : audit.status === 'merged_or_truncated'
                              ? 'bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] border-[var(--ph-accent)]/30'
                              : 'bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] border-[var(--ph-primary)]/30';
                      const badgeLabel =
                        audit.status === 'aligned'
                          ? t('admin.qaAuditStatusAligned')
                          : audit.status === 'misaligned'
                            ? t('admin.qaAuditStatusMisaligned')
                            : audit.status === 'merged_or_truncated'
                              ? t('admin.qaAuditStatusMerged')
                              : t('admin.qaAuditStatusFormatting');
                      return (
                        <div
                          data-testid={`qa-audit-panel-${q.id}`}
                          className="rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface)] p-3.5 space-y-2.5"
                        >
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              data-testid={`qa-audit-badge-${audit.status}`}
                              className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-semibold ${badgeTone}`}
                            >
                              {audit.status === 'aligned' ? (
                                <ShieldCheck className="w-3.5 h-3.5" />
                              ) : (
                                <AlertTriangle className="w-3.5 h-3.5" />
                              )}
                              <span>{badgeLabel}</span>
                            </span>
                            {audit.reason ? (
                              <span className="text-xs text-[var(--ph-text)]">{audit.reason}</span>
                            ) : null}
                          </div>

                          {hasSuggestedCleanup || hasSplit ? (
                            <div className="rounded border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-2.5 space-y-1.5 text-xs text-[var(--ph-text-muted)]">
                              {audit.suggestedStem ? (
                                <div>
                                  <strong className="text-[var(--ph-text)]">
                                    {t('admin.qaAuditSuggestedStemLabel')}:{' '}
                                  </strong>
                                  <RichMathText inline content={audit.suggestedStem} />
                                </div>
                              ) : null}
                              {audit.suggestedModelAnswer ? (
                                <div>
                                  <strong className="text-[var(--ph-text)]">
                                    {t('admin.qaAuditSuggestedAnswerLabel')}:{' '}
                                  </strong>
                                  <RichMathText inline content={audit.suggestedModelAnswer} />
                                </div>
                              ) : null}
                              {audit.suggestedKeywords && audit.suggestedKeywords.length > 0 ? (
                                <p>
                                  <strong className="text-[var(--ph-text)]">
                                    {t('practice.qrocKeywordsTitle')}:{' '}
                                  </strong>
                                  {audit.suggestedKeywords.join(' · ')}
                                </p>
                              ) : null}
                              {audit.splitProposal ? (
                                <div className="space-y-1 pt-1 border-t border-[var(--ph-border)]">
                                  <p className="font-semibold text-[var(--ph-text)]">
                                    {t('admin.qaAuditSplitPreviewTitle')}
                                  </p>
                                  <p>A : {audit.splitProposal[0].stem}</p>
                                  <p>B : {audit.splitProposal[1].stem}</p>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {hasSuggestedCleanup || hasSplit || canDemote ? (
                            <div className="flex flex-wrap items-center gap-2">
                              {hasSuggestedCleanup ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid="qa-apply-cleanup-btn"
                                  disabled={isBusy}
                                  onClick={() => void handleApplyQaCleanup(q.id)}
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Sparkles className="w-3.5 h-3.5" />
                                  )}
                                  <span>{t('admin.qaAuditApplyCleanupBtn')}</span>
                                </Button>
                              ) : null}
                              {hasSplit ? (
                                <Button
                                  size="sm"
                                  variant="outline"
                                  data-testid="qa-split-btn"
                                  disabled={isBusy}
                                  onClick={() => void handleSplitQaQuestion(q.id)}
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Scissors className="w-3.5 h-3.5" />
                                  )}
                                  <span>{t('admin.qaAuditSplitBtn')}</span>
                                </Button>
                              ) : null}
                              {canDemote ? (
                                <Button
                                  size="sm"
                                  variant="danger"
                                  data-testid="qa-demote-sans-corrige-btn"
                                  disabled={isBusy}
                                  onClick={() => void handleDemoteToSansCorrige(q.id)}
                                >
                                  {isBusy ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <AlertTriangle className="w-3.5 h-3.5" />
                                  )}
                                  <span>{t('admin.qaAuditDemoteBtn')}</span>
                                </Button>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })() : null}
                  </article>
                );
              })}
            </div>
          )}
        </TabsContent>

        {/* SUB-TAB 2: QROC CSV / JSON IMPORTER */}
        <TabsContent value="import" className="mt-5 space-y-5">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-4">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('admin.qrocImportIntro')}</p>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label htmlFor="qroc-imp-format" className="block text-xs font-medium mb-1">
                  {t('admin.importFormat')}
                </label>
                <SelectField
                  id="qroc-imp-format"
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
                <label htmlFor="qroc-imp-source" className="block text-xs font-medium mb-1">
                  {t('admin.sourceNameLabel')}
                </label>
                <Input
                  id="qroc-imp-source"
                  value={sourceName}
                  onChange={(e) => setSourceName(e.target.value)}
                  placeholder="Annales Annaba EMD 2024"
                />
              </div>

              <div>
                <label htmlFor="qroc-imp-license" className="block text-xs font-medium mb-1">
                  {t('admin.licenseLabel')}
                </label>
                <SelectField
                  id="qroc-imp-license"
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
                  data-testid="qroc-load-sample-btn"
                  onClick={() => {
                    setImportContent(importFormat === 'csv' ? SAMPLE_QROC_CSV : SAMPLE_QROC_JSON);
                    setPreviewResult(null);
                    setCommitResult(null);
                  }}
                >
                  {t('admin.qrocSampleBtn')}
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
              <label htmlFor="qroc-imp-content" className="block text-xs font-medium mb-1">
                {t('admin.importContentLabel')}
              </label>
              <TextArea
                id="qroc-imp-content"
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
                data-testid="qroc-preview-import-btn"
                disabled={!importContent.trim() || importing}
                onClick={() => void handlePreviewImport()}
              >
                {t('admin.previewImport')}
              </Button>
              <Button
                data-testid="qroc-commit-import-btn"
                disabled={!previewResult || previewResult.validCount === 0 || importing}
                onClick={() => void handleCommitImport()}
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
                    className={`rounded-lg border p-3 text-xs space-y-1.5 ${
                      item.status === 'valid'
                        ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                        : item.status === 'duplicate'
                          ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                          : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono-tabular font-semibold">
                      <span>
                        Row #{item.rowIndex} · {item.moduleCode ?? '—'} · {item.questionType ?? 'QROC'}
                      </span>
                      <span className="uppercase">{item.status}</span>
                    </div>
                    {item.stem ? <p className="font-medium text-[var(--ph-text)]">{item.stem}</p> : null}
                    {item.modelAnswer ? (
                      <p className="text-[var(--ph-text-muted)]">
                        <strong>{t('admin.qrocModelAnswerLabel')}: </strong>
                        {item.modelAnswer}
                      </p>
                    ) : null}
                    {item.keywords && item.keywords.length > 0 ? (
                      <p className="text-[var(--ph-text-muted)]">
                        <strong>{t('practice.qrocKeywordsTitle')}: </strong>
                        {item.keywords.join(' · ')}
                      </p>
                    ) : null}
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

        {/* SUB-TAB 3: DRIVE QROC RESCUE & EXTRACTION */}
        {canRescueDriveSources ? (
          <TabsContent value="sources" className="mt-5 space-y-4">
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <FolderCheck className="w-5 h-5 text-[var(--ph-primary)] shrink-0" />
                    <h3 className="text-sm font-semibold">{t('admin.qrocTabSources')}</h3>
                  </div>
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('admin.qrocRescueNoTokenHint')}
                  </p>
                </div>

                {scans.length > 0 ? (
                  <div className="w-full lg:w-80 shrink-0">
                    <SelectField
                      aria-label={t('admin.qrocSourcesScanLabel')}
                      value={selectedScanId}
                      disabled={rescuing || autoExtracting}
                      onChange={(e) => setSelectedScanId(e.target.value)}
                      className="h-9 text-xs"
                    >
                      {scans.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.id} · Y{s.studyYear} · {s.rootFolderName}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                ) : null}
              </div>

              <div className="pt-3 border-t border-[var(--ph-border)] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  {hasValidToken ? (
                    <>
                      <span className="font-medium text-[var(--ph-primary)]">
                        {t('admin.qsourceDriveConnected', {
                          email: googleAccount?.email ?? 'Google Drive',
                        })}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={rescuing || autoExtracting}
                        onClick={() => void handleDisconnectGoogleDrive()}
                      >
                        <Unplug className="w-3.5 h-3.5" />
                        <span>{t('admin.qsourceDriveDisconnectBtn')}</span>
                      </Button>
                    </>
                  ) : (
                    <>
                      <span
                        className={`text-xs ${
                          isTokenExpired
                            ? 'text-[var(--ph-danger)] font-medium'
                            : 'text-[var(--ph-text-muted)]'
                        }`}
                      >
                        {isTokenExpired
                          ? t('admin.qsourceDriveExpiredLabel')
                          : t('admin.qsourceDriveRequiredLabel')}
                      </span>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={connectingGoogle || rescuing || autoExtracting}
                        onClick={() => void handleConnectGoogleDrive()}
                      >
                        <span>
                          {connectingGoogle
                            ? t('common.loading')
                            : t('admin.qsourceDriveConnectBtn')}
                        </span>
                      </Button>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {hasValidToken ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="primary"
                      data-testid="qroc-auto-extract-all-btn"
                      disabled={
                        rescuing ||
                        autoExtracting ||
                        !selectedScanId ||
                        (qrocBatchProgress.total > 0 &&
                          qrocBatchProgress.remaining === 0 &&
                          !qrocBatchProgress.hasRecoverable)
                      }
                      onClick={() => void handleAutoExtractAll()}
                    >
                      {autoExtracting ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {autoExtracting
                          ? t('admin.qrocAutoExtractRunningBtn', {
                              batches: (autoChainStats?.batchesCompleted ?? 0) + 1,
                            })
                          : t('admin.qrocAutoExtractAllBtn')}
                      </span>
                    </Button>
                  ) : null}

                  {autoExtracting ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      data-testid="qroc-auto-extract-stop-btn"
                      disabled={stopRequested}
                      onClick={handleStopAutoExtract}
                    >
                      <Square className="w-3.5 h-3.5" />
                      <span>
                        {stopRequested
                          ? t('admin.qrocAutoExtractStoppingBtn')
                          : t('admin.qrocAutoExtractStopBtn')}
                      </span>
                    </Button>
                  ) : null}

                  <Button
                    type="button"
                    size="sm"
                    variant={hasValidToken ? 'outline' : 'primary'}
                    data-testid="qroc-rescue-extract-btn"
                    disabled={
                      rescuing ||
                      autoExtracting ||
                      pairingCompanions ||
                      !selectedScanId ||
                      (hasValidToken &&
                        qrocBatchProgress.total > 0 &&
                        qrocBatchProgress.remaining === 0 &&
                        !qrocBatchProgress.hasRecoverable)
                    }
                    onClick={() => void handleRescueAndExtract(!hasValidToken)}
                  >
                    {rescuing ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FolderCheck className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {rescuing
                        ? t('admin.qrocRescueRunning')
                        : hasValidToken && qrocBatchProgress.remaining > 0
                          ? t('admin.qrocRescueBatchBtn', { count: qrocBatchProgress.nextBatchCount })
                          : hasValidToken &&
                              qrocBatchProgress.total > 0 &&
                              qrocBatchProgress.remaining === 0
                            ? t('admin.qrocRescueAllExtractedBtn')
                            : t('admin.qrocRescueBtn')}
                    </span>
                  </Button>

                  {hasValidToken ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="qroc-pair-companions-btn"
                      disabled={rescuing || autoExtracting || pairingCompanions || !selectedScanId}
                      onClick={() => void handlePairCompanionAnswerKeys()}
                    >
                      {pairingCompanions ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5" />
                      )}
                      <span>
                        {pairingCompanions
                          ? t('admin.qrocPairCompanionsRunningBtn')
                          : t('admin.qrocPairCompanionsBtn')}
                      </span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {sourcesData ? (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[var(--ph-border)] text-xs">
                    <div className="rounded-lg border border-[var(--ph-border)] p-3">
                      <span className="text-[var(--ph-text-muted)]">
                        {t('admin.qrocApprovedSourcesKpi')}
                      </span>
                      <p className="mt-1 text-lg font-bold font-mono-tabular text-[var(--ph-primary)]">
                        {sourcesData.summary.triageCounts.approved_for_qroc ?? 0}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[var(--ph-border)] p-3">
                      <span className="text-[var(--ph-text-muted)]">
                        {t('admin.qrocProgressExtractedLabel')}
                      </span>
                      <p className="mt-1 text-lg font-bold font-mono-tabular text-[var(--ph-success)]">
                        {qrocBatchProgress.extracted} / {qrocBatchProgress.total}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[var(--ph-border)] p-3">
                      <span className="text-[var(--ph-text-muted)]">
                        {t('admin.qrocProgressRemainingLabel')}
                      </span>
                      <p className="mt-1 text-lg font-bold font-mono-tabular text-[var(--ph-accent)]">
                        {qrocBatchProgress.remaining}
                      </p>
                    </div>
                    <div className="rounded-lg border border-[var(--ph-border)] p-3">
                      <span className="text-[var(--ph-text-muted)]">
                        {t('admin.qrocListedCandidatesKpi')}
                      </span>
                      <p className="mt-1 text-lg font-bold font-mono-tabular">
                        {qrocSourceCandidates.length}
                      </p>
                    </div>
                  </div>

                  {qrocBatchProgress.total > 0 ? (
                    <div
                      className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2 text-xs"
                      data-testid="qroc-batch-progress"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold font-mono-tabular">
                          {t('admin.qrocProgressCounterSummary', {
                            processed: qrocBatchProgress.extracted,
                            total: qrocBatchProgress.total,
                            remaining: qrocBatchProgress.remaining,
                          })}
                        </span>
                        <span className="font-mono-tabular text-[var(--ph-text-muted)]">
                          {qrocBatchProgress.percent}%
                        </span>
                      </div>
                      <div
                        className="h-2 w-full rounded-full bg-[var(--ph-border)] overflow-hidden"
                        role="progressbar"
                        aria-valuenow={qrocBatchProgress.percent}
                        aria-valuemin={0}
                        aria-valuemax={100}
                      >
                        <div
                          className="h-full rounded-full bg-[var(--ph-primary)] transition-all duration-300"
                          style={{ width: `${qrocBatchProgress.percent}%` }}
                        />
                      </div>
                      {autoChainStats ? (
                        <p
                          className="text-[11px] font-mono-tabular text-[var(--ph-text-muted)]"
                          data-testid="qroc-auto-chain-stats"
                        >
                          {t('admin.qrocAutoChainStatsLine', {
                            batches: autoChainStats.batchesCompleted,
                            processed: autoChainStats.cumulativeProcessedFiles,
                            inserted: autoChainStats.cumulativeInserted,
                            duplicates: autoChainStats.cumulativeDuplicates,
                          })}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                </>
              ) : null}

              {lastRescueResult ? (
                <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-xs space-y-1">
                  <p className="font-semibold">
                    {lastRescueResult.rescue.reclassifiedCount} reclassé(s) ·{' '}
                    {lastRescueResult.extraction.batchProcessedCount} fichier(s) traité(s) dans ce lot ·{' '}
                    {lastRescueResult.extraction.newQrocInReview} QROC extraite(s) en revue ·{' '}
                    {lastRescueResult.extraction.remainingToExtractCount} restant(s)
                  </p>
                  {(lastRescueResult.extraction.companionMatchedCount ?? 0) > 0 ||
                  (lastRescueResult.extraction.upgradedExistingQrocsCount ?? 0) > 0 ? (
                    <p className="text-[var(--ph-success)] font-medium">
                      {t('admin.qrocCompanionSummarySegment', {
                        matched: lastRescueResult.extraction.companionMatchedCount ?? 0,
                        upgraded: lastRescueResult.extraction.upgradedExistingQrocsCount ?? 0,
                      })}
                    </p>
                  ) : null}
                  {lastRescueResult.extraction.requiresDriveOauth ? (
                    <p className="text-[var(--ph-text-muted)]">
                      {t('admin.qrocRescueNoTokenHint')}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            {loadingSources ? (
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                {t('common.loading')}
              </div>
            ) : qrocSourceCandidates.length === 0 ? (
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
                {t('admin.qrocSourcesEmpty')}
              </div>
            ) : (
              <div className="space-y-3">
                {qrocSourceCandidates.map((item) => {
                  const isApprovedQroc = item.triageStatus === 'approved_for_qroc';
                  return (
                    <article
                      key={item.driveFileId}
                      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {item.targetModuleCode ?? item.stagingModuleCode ?? item.moduleLabel ?? '—'}
                          </span>
                          {item.promoLabel ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{item.promoLabel}</span>
                            </>
                          ) : null}
                          <span aria-hidden="true">·</span>
                          <span
                            className={`font-medium ${
                              isApprovedQroc
                                ? 'text-[var(--ph-success)]'
                                : 'text-[var(--ph-text-muted)]'
                            }`}
                          >
                            {item.triageStatus}
                          </span>
                          {item.extractedQuestionsInserted > 0 ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-mono-tabular">
                                +{item.extractedQuestionsInserted}
                              </span>
                            </>
                          ) : null}
                        </div>
                        <p className="text-sm font-semibold truncate">{item.name}</p>
                        <p className="text-xs text-[var(--ph-text-muted)] truncate">
                          {item.pathText}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        {item.webViewLink ? (
                          <a
                            href={item.webViewLink}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-xs text-[var(--ph-primary)] hover:underline px-2 py-1"
                          >
                            <span>Drive</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        ) : null}
                        {!isApprovedQroc ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busySourceFileId === item.driveFileId}
                            onClick={() => void handleMarkSourceAsApprovedQroc(item)}
                          >
                            <FolderCheck className="w-3.5 h-3.5" />
                            <span>Approuver QROC</span>
                          </Button>
                        ) : null}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </TabsContent>
        ) : null}
      </Tabs>

      {/* Create / Edit QROC Dialog */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent
          title={editingQuestion ? t('admin.qrocEditTitle') : t('admin.qrocCreateTitle')}
        >
          <form
            onSubmit={handleSaveQuestion}
            className="space-y-4 max-h-[75vh] overflow-y-auto pe-1"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="qroc-mod" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="qroc-mod"
                  value={qModuleId}
                  onChange={(e) => {
                    setQModuleId(e.target.value);
                    setQChapterId('');
                  }}
                >
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="qroc-chap" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="qroc-chap"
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

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label htmlFor="qroc-lang" className="block text-xs font-medium mb-1">
                  Lang
                </label>
                <SelectField
                  id="qroc-lang"
                  value={qLanguage}
                  onChange={(e) => setQLanguage(e.target.value as 'fr' | 'ar')}
                >
                  <option value="fr">FR</option>
                  <option value="ar">AR</option>
                </SelectField>
              </div>
              <div>
                <label htmlFor="qroc-diff" className="block text-xs font-medium mb-1">
                  {t('practice.filterDifficulty')}
                </label>
                <SelectField
                  id="qroc-diff"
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
              <label htmlFor="qroc-stem" className="block text-xs font-medium mb-1">
                {t('admin.stemLabel')}
              </label>
              <TextArea
                id="qroc-stem"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                rows={3}
                required
                value={qStem}
                onChange={(e) => setQStem(e.target.value)}
              />
            </div>

            <QuestionImageEditorField value={qImageUrl} onChange={setQImageUrl} />

            <div>
              <label htmlFor="qroc-model-answer" className="block text-xs font-medium mb-1">
                {t('admin.qrocModelAnswerLabel')}
              </label>
              <TextArea
                id="qroc-model-answer"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                rows={3}
                value={qModelAnswer}
                onChange={(e) => setQModelAnswer(e.target.value)}
                placeholder={t('admin.qrocModelAnswerPlaceholder')}
              />
            </div>

            <div>
              <label htmlFor="qroc-keywords" className="block text-xs font-medium mb-1">
                {t('admin.qrocKeywordsLabel')}
              </label>
              <Input
                id="qroc-keywords"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                value={qKeywordsInput}
                onChange={(e) => setQKeywordsInput(e.target.value)}
                placeholder={t('admin.qrocKeywordsPlaceholder')}
              />
            </div>

            <div>
              <label htmlFor="qroc-expl" className="block text-xs font-medium mb-1">
                {t('practice.explanationLabel')}
              </label>
              <TextArea
                id="qroc-expl"
                dir={qLanguage === 'ar' ? 'rtl' : 'ltr'}
                rows={2}
                value={qExplanation}
                onChange={(e) => setQExplanation(e.target.value)}
              />
            </div>

            <div>
              <label htmlFor="qroc-ref" className="block text-xs font-medium mb-1">
                {t('practice.sourceRefLabel')}
              </label>
              <Input
                id="qroc-ref"
                value={qSourceRef}
                onChange={(e) => setQSourceRef(e.target.value)}
                placeholder="ex: TD Génétique Q3"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit" disabled={savingQuestion}>
                {t('common.save')}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Bulk Publish Verified QROCs Dialog */}
      <Dialog open={bulkPublishDialogOpen} onOpenChange={setBulkPublishDialogOpen}>
        <DialogContent title={t('admin.bulkPublishConfirmTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text)]">
              {t('admin.qrocBulkPublishConfirmBody', {
                verifiedCount: stats?.inReviewVerifiedCount ?? 0,
              })}
            </p>
            <div className="rounded-lg border border-[var(--ph-accent)]/40 bg-[var(--ph-accent-soft)] px-3.5 py-2.5 text-xs text-[var(--ph-accent)] font-medium">
              {t('admin.qrocBulkPublishConfirmSafetyNote', {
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
                data-testid="qroc-confirm-bulk-publish-btn"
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

      {/* Publish Sans Corrigé Officiel (AI Tutor Pool) Dialog */}
      <Dialog open={sansCorrigeDialogOpen} onOpenChange={setSansCorrigeDialogOpen}>
        <DialogContent title={t('admin.qrocPublishSansCorrigeConfirmTitle')}>
          <div className="space-y-4">
            <p className="text-sm text-[var(--ph-text)]">
              {t('admin.qrocPublishSansCorrigeConfirmBody')}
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
                data-testid="qroc-confirm-publish-sans-corrige-btn"
                disabled={publishingSansCorrige}
                onClick={() => void handlePublishSansCorrige()}
              >
                <Sparkles className="w-4 h-4" />
                <span>
                  {publishingSansCorrige
                    ? t('admin.qrocPublishSansCorrigeRunningBtn')
                    : t('admin.qrocPublishSansCorrigeConfirmAction')}
                </span>
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
