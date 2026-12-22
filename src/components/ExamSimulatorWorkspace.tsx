import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  FileText,
  Flag,
  History,
  Layers,
  MessageSquareWarning,
  Play,
  RotateCcw,
  Shuffle,
  SlidersHorizontal,
  X,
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
  type AiSolveResponse,
  type DifficultyDistribution,
  type ExamAttemptDetail,
  type ExamAttemptItem,
  type ExamAttemptSummary,
  type ExamAutosaveResult,
  type ExamSetSummary,
  type ExamTemplateItem,
  type ModuleItem,
  type OptionLabel,
  type QrocRevealResponse,
  type QrocSelfGradeScore,
  type QuestionFormatFilter,
  type RandomExamPoolPreview,
  type ScoringMode,
  type UniversityItem,
} from '../lib/api';
import {
  flattenModuleChapters,
  formatModuleSemesterLabel,
  getModuleDisplayTitle,
  matchesModuleSemesterFilter,
} from '../lib/curriculumDisplay';
import {
  clearAttemptQueuedSaves,
  dequeueExamSave,
  enqueueExamSave,
  pruneStaleExamQueues,
  reconcileAttemptWithQueuedSaves,
} from '../lib/offlineExamQueue';
import { formatCleanQuestionExplanation } from '../lib/questionDiagramHelpers';
import { QuestionDiagramViewer } from './QuestionDiagramViewer';
import {
  QuickReportDialog,
  type QuickReportQuestionTarget,
} from './QuickReportDialog';
import { QuestionAiTutorPanel } from './QuestionAiTutorPanel';
import { RichMathText } from './RichMathText';
import {
  normalizeUploadedImageFile,
  QrocStudentAnswerTools,
} from './QrocStudentAnswerTools';

interface ExamSimulatorWorkspaceProps {
  defaultYear: number;
  userUniversityId?: string | null;
  universities?: UniversityItem[];
  modules: ModuleItem[];
  pendingExamTarget?: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    nonce: number;
  } | null;
  onExamTargetConsumed?: () => void;
  onRetryIncorrectQuestions: (questionIds: string[]) => void;
  onActiveAttemptChange?: (active: ExamAttemptSummary | null) => void;
}

type BriefingSpec =
  | {
      kind: 'fixed';
      examSet: ExamSetSummary;
    }
  | {
      kind: 'template';
      template: ExamTemplateItem;
    }
  | {
      kind: 'custom';
      module: ModuleItem;
      chapterId: string | null;
      chapterTitleFr: string | null;
      chapterTitleAr: string | null;
      questionCount: number;
      durationMinutes: number;
      scoringMode: ScoringMode;
      questionType: QuestionFormatFilter;
      includeSansCorrige: boolean;
      difficultyDistribution: DifficultyDistribution;
    };

function isExamItemAnswered(
  it: Pick<ExamAttemptItem, 'selectedLabels' | 'studentAnswerText' | 'selfGradeScore'>
): boolean {
  return (
    it.selectedLabels.length > 0 ||
    Boolean(it.studentAnswerText && it.studentAnswerText.trim().length > 0) ||
    (it.selfGradeScore !== null && it.selfGradeScore !== undefined)
  );
}

function formatScore(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '0';
  const rounded = Math.round(val * 10_000) / 10_000;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(4).replace(/\.?0+$/, '');
}

function formatRoundedPercent(val: number | null | undefined): number {
  if (val === null || val === undefined || Number.isNaN(val)) return 0;
  return Math.round(val);
}

export function formatDurationClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function ExamSimulatorWorkspace({
  defaultYear,
  userUniversityId = null,
  universities = [],
  modules,
  pendingExamTarget,
  onExamTargetConsumed,
  onRetryIncorrectQuestions,
  onActiveAttemptChange,
}: ExamSimulatorWorkspaceProps) {
  const { locale, dir, t } = useI18n();
  const NextIcon = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  const [tab, setTab] = useState<'catalog' | 'history'>('catalog');
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reportQuestionTarget, setReportQuestionTarget] =
    useState<QuickReportQuestionTarget | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  // Catalog filters
  const [selectedYear, setSelectedYear] = useState<string>(String(defaultYear));
  const [selectedSemester, setSelectedSemester] = useState<'all' | '1' | '2'>('all');
  const [selectedUniversityId, setSelectedUniversityId] = useState<string>(
    userUniversityId ?? ''
  );
  const [universityScope, setUniversityScope] = useState<'compatible' | 'specific'>('compatible');
  const [selectedModuleFilter, setSelectedModuleFilter] = useState<string>('');

  const [examSets, setExamSets] = useState<ExamSetSummary[]>([]);
  const [templates, setTemplates] = useState<ExamTemplateItem[]>([]);
  const [historyList, setHistoryList] = useState<ExamAttemptSummary[]>([]);
  const [activeAttemptBanner, setActiveAttemptBanner] = useState<ExamAttemptSummary | null>(null);

  // Custom Random Exam Configurator state
  const [genModuleId, setGenModuleId] = useState<string>(() => {
    const yearMod = modules.find((m) => m.studyYear === defaultYear);
    return yearMod?.id ?? modules[0]?.id ?? '';
  });
  const [genChapterId, setGenChapterId] = useState<string>('');
  const [genType, setGenType] = useState<QuestionFormatFilter>('all');
  const [genQuestionCount, setGenQuestionCount] = useState<string>('10');
  const [genDuration, setGenDuration] = useState<string>('20');
  const [genScoringMode, setGenScoringMode] = useState<ScoringMode>('strict');
  const [genEasyPct, setGenEasyPct] = useState<string>('34');
  const [genMediumPct, setGenMediumPct] = useState<string>('33');
  const [genHardPct, setGenHardPct] = useState<string>('33');
  const [genIncludeSansCorrige, setGenIncludeSansCorrige] = useState<boolean>(false);
  const [poolPreview, setPoolPreview] = useState<RandomExamPoolPreview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Sub-views: briefing, active runner, results
  const [briefingSpec, setBriefingSpec] = useState<BriefingSpec | null>(null);
  const [startingExam, setStartingExam] = useState(false);

  const [runningAttempt, setRunningAttempt] = useState<ExamAttemptDetail | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [remainingSeconds, setRemainingSeconds] = useState(0);
  const [autosaveState, setAutosaveState] = useState<'saved' | 'saving' | 'retrying'>('saved');
  const [queuedSaveCount, setQueuedSaveCount] = useState(0);
  const [submitConfirmOpen, setSubmitConfirmOpen] = useState(false);
  const [submittingExam, setSubmittingExam] = useState(false);
  const [createdCardQuestionIds, setCreatedCardQuestionIds] = useState<Record<string, boolean>>({});
  const [qrocRevealMap, setQrocRevealMap] = useState<Record<string, QrocRevealResponse>>({});
  const [revealingQrocId, setRevealingQrocId] = useState<string | null>(null);
  const [examQrocImageMap, setExamQrocImageMap] = useState<Record<string, string | null>>({});

  const [resultDetail, setResultDetail] = useState<ExamAttemptDetail | null>(null);

  // Refs for server clock sync, autosave queue, and auto-submit guard
  const serverOffsetMsRef = useRef<number>(0);
  const runningAttemptRef = useRef<ExamAttemptDetail | null>(null);
  runningAttemptRef.current = runningAttempt;
  const didAutoRestoreRef = useRef(false);
  const autoSubmittedAttemptIdRef = useRef<string | null>(null);

  const pendingSavesRef = useRef<
    Map<
      string,
      {
        selectedLabels: OptionLabel[];
        studentAnswerText?: string;
        selfGradeScore?: QrocSelfGradeScore | null;
        isFlagged: boolean;
        queuedAtMs: number;
      }
    >
  >(new Map());
  const inFlightQuestionsRef = useRef<Set<string>>(new Set());
  const retryTimeoutRef = useRef<number | null>(null);
  const qrocDebounceTimerRef = useRef<number | null>(null);
  const examQrocTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const flushWaitersRef = useRef<Array<() => void>>([]);

  const syncServerClock = useCallback((serverNowIso: string, deadlineIso: string) => {
    const serverMs = Date.parse(serverNowIso);
    if (!Number.isNaN(serverMs)) {
      serverOffsetMsRef.current = serverMs - Date.now();
    }
    const deadlineMs = Date.parse(deadlineIso);
    if (!Number.isNaN(deadlineMs)) {
      const rem = Math.max(0, Math.floor((deadlineMs - (Date.now() + serverOffsetMsRef.current)) / 1000));
      setRemainingSeconds(rem);
    }
  }, []);

  const refreshCatalogAndHistory = useCallback(async () => {
    try {
      const params = new URLSearchParams();
      if (selectedYear !== 'all') params.set('year', selectedYear);
      if (selectedSemester !== 'all') params.set('semester', selectedSemester);
      if (selectedUniversityId) {
        params.set('universityId', selectedUniversityId);
        params.set('universityScope', universityScope);
      }
      const query = params.toString() ? `?${params.toString()}` : '';
      const [setsRes, tplRes, histRes, activeRes] = await Promise.all([
        apiFetch<{ examSets: ExamSetSummary[] }>(`/api/exams/sets${query}`),
        apiFetch<{ templates: ExamTemplateItem[] }>(`/api/exams/templates${query}`),
        apiFetch<{ attempts: ExamAttemptSummary[] }>('/api/exams/attempts'),
        apiFetch<{ activeAttempt: ExamAttemptDetail | null }>('/api/exams/attempts/active'),
      ]);
      setExamSets(setsRes.examSets);
      setTemplates(tplRes.templates);
      setHistoryList(histRes.attempts);

      const active = activeRes.activeAttempt;
      setActiveAttemptBanner(active ? active.attempt : null);
      onActiveAttemptChange?.(active ? active.attempt : null);
      return active;
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load exams');
      return null;
    } finally {
      setLoading(false);
    }
  }, [onActiveAttemptChange, selectedYear, selectedSemester, selectedUniversityId, universityScope]);

  const flushQuestionSaveRef = useRef<(attemptId: string, questionId: string) => Promise<void>>(
    async () => {}
  );

  const openRunningAttempt = useCallback(
    (detail: ExamAttemptDetail) => {
      pruneStaleExamQueues();
      pendingSavesRef.current.clear();
      inFlightQuestionsRef.current.clear();
      if (retryTimeoutRef.current !== null) {
        window.clearTimeout(retryTimeoutRef.current);
        retryTimeoutRef.current = null;
      }
      if (qrocDebounceTimerRef.current !== null) {
        window.clearTimeout(qrocDebounceTimerRef.current);
        qrocDebounceTimerRef.current = null;
      }

      const reconciled = reconcileAttemptWithQueuedSaves(detail);
      for (const [qId, queued] of reconciled.pendingMap.entries()) {
        pendingSavesRef.current.set(qId, queued);
      }
      setQueuedSaveCount(reconciled.pendingMap.size);

      autoSubmittedAttemptIdRef.current = null;
      setBriefingSpec(null);
      setResultDetail(null);
      setQrocRevealMap({});
      setRunningAttempt(reconciled.detail);
      setActiveAttemptBanner(reconciled.detail.attempt);
      onActiveAttemptChange?.(reconciled.detail.attempt);
      setAutosaveState(reconciled.pendingMap.size > 0 ? 'saving' : 'saved');
      syncServerClock(reconciled.detail.attempt.serverNow, reconciled.detail.attempt.deadlineAt);

      let restoredIndex = 0;
      try {
        const stored = window.sessionStorage.getItem(`ph_exam_idx_${reconciled.detail.attempt.id}`);
        if (stored !== null) {
          const idx = Number(stored);
          if (Number.isInteger(idx) && idx >= 0 && idx < reconciled.detail.items.length) {
            restoredIndex = idx;
          }
        }
      } catch {
        restoredIndex = 0;
      }
      setCurrentIndex(restoredIndex);

      if (reconciled.pendingMap.size > 0) {
        window.setTimeout(() => {
          for (const qId of Array.from(reconciled.pendingMap.keys())) {
            void flushQuestionSaveRef.current(reconciled.detail.attempt.id, qId);
          }
        }, 0);
      }
    },
    [onActiveAttemptChange, syncServerClock]
  );

  useEffect(() => {
    let mounted = true;
    async function init() {
      const active = await refreshCatalogAndHistory();
      if (!mounted) return;
      if (active && !didAutoRestoreRef.current) {
        didAutoRestoreRef.current = true;
        openRunningAttempt(active);
      }
    }
    void init();
    return () => {
      mounted = false;
    };
  }, [openRunningAttempt, refreshCatalogAndHistory]);

  // Persist current question index per attempt across browser refresh
  useEffect(() => {
    if (!runningAttempt) return;
    try {
      window.sessionStorage.setItem(`ph_exam_idx_${runningAttempt.attempt.id}`, String(currentIndex));
    } catch {
      // ignore storage errors
    }
  }, [runningAttempt, currentIndex]);

  // Sync catalog university filter when user updates profile university
  useEffect(() => {
    setSelectedUniversityId(userUniversityId ?? '');
    setSelectedModuleFilter('');
  }, [userUniversityId]);

  // Ensure default genModuleId tracks modules if initially empty
  useEffect(() => {
    if (!genModuleId && modules.length > 0) {
      const yearMod = modules.find((m) => m.studyYear === defaultYear);
      setGenModuleId(yearMod?.id ?? modules[0]!.id);
    }
  }, [modules, defaultYear, genModuleId]);

  const lastExamTargetNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!pendingExamTarget || lastExamTargetNonceRef.current === pendingExamTarget.nonce) {
      return;
    }
    lastExamTargetNonceRef.current = pendingExamTarget.nonce;
    setTab('catalog');
    setResultDetail(null);
    setBriefingSpec(null);
    setSelectedYear(String(pendingExamTarget.studyYear));
    setSelectedSemester('all');
    setUniversityScope('compatible');
    setSelectedModuleFilter(pendingExamTarget.moduleId);
    setGenModuleId(pendingExamTarget.moduleId);
    setGenChapterId(pendingExamTarget.chapterId ?? '');
    onExamTargetConsumed?.();
  }, [pendingExamTarget, onExamTargetConsumed]);

  // Fetch pool preview for custom random exam generator
  useEffect(() => {
    if (!genModuleId) {
      setPoolPreview(null);
      return;
    }
    let active = true;
    async function loadPreview() {
      setLoadingPreview(true);
      try {
        const params = new URLSearchParams();
        params.set('moduleId', genModuleId);
        if (genChapterId) params.set('chapterId', genChapterId);
        if (genType !== 'all') params.set('type', genType);
        params.set('includeSansCorrige', genIncludeSansCorrige ? 'true' : 'false');
        const res = await apiFetch<RandomExamPoolPreview>(
          `/api/exams/random/preview?${params.toString()}`
        );
        if (active) setPoolPreview(res);
      } catch {
        if (active) setPoolPreview(null);
      } finally {
        if (active) setLoadingPreview(false);
      }
    }
    void loadPreview();
    return () => {
      active = false;
    };
  }, [genModuleId, genChapterId, genType, genIncludeSansCorrige]);

  const resolveFlushWaitersIfIdle = useCallback(() => {
    if (pendingSavesRef.current.size === 0 && inFlightQuestionsRef.current.size === 0) {
      const waiters = flushWaitersRef.current.splice(0);
      for (const resolve of waiters) resolve();
    }
  }, []);

  const handleServerExpiredDetected = useCallback(
    async (attemptId: string) => {
      pendingSavesRef.current.clear();
      inFlightQuestionsRef.current.clear();
      clearAttemptQueuedSaves(attemptId);
      setQueuedSaveCount(0);
      if (retryTimeoutRef.current !== null) {
        window.clearTimeout(retryTimeoutRef.current);
        retryTimeoutRef.current = null;
      }
      resolveFlushWaitersIfIdle();
      try {
        const detail = await apiFetch<ExamAttemptDetail>(`/api/exams/attempts/${attemptId}`);
        setRunningAttempt(null);
        setSubmitConfirmOpen(false);
        setResultDetail(detail);
        setActiveAttemptBanner(null);
        onActiveAttemptChange?.(null);
        void refreshCatalogAndHistory();
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Exam expired');
      }
    },
    [onActiveAttemptChange, refreshCatalogAndHistory, resolveFlushWaitersIfIdle]
  );

  const flushQuestionSave = useCallback(
    async (attemptId: string, questionId: string) => {
      if (inFlightQuestionsRef.current.has(questionId)) return;
      if (!pendingSavesRef.current.has(questionId)) {
        resolveFlushWaitersIfIdle();
        return;
      }

      inFlightQuestionsRef.current.add(questionId);
      setAutosaveState('saving');

      try {
        while (pendingSavesRef.current.has(questionId)) {
          const currentAttempt = runningAttemptRef.current;
          if (!currentAttempt || currentAttempt.attempt.id !== attemptId) {
            pendingSavesRef.current.delete(questionId);
            break;
          }

          const payload = pendingSavesRef.current.get(questionId)!;
          pendingSavesRef.current.delete(questionId);

          try {
            const res = await apiFetch<ExamAutosaveResult>(
              `/api/exams/attempts/${attemptId}/items/${questionId}`,
              {
                method: 'PUT',
                body: JSON.stringify({
                  selectedLabels: payload.selectedLabels,
                  studentAnswerText: payload.studentAnswerText,
                  selfGradeScore: payload.selfGradeScore,
                  isFlagged: payload.isFlagged,
                }),
              }
            );
            dequeueExamSave(attemptId, questionId, payload.queuedAtMs);
            setQueuedSaveCount(pendingSavesRef.current.size);
            syncServerClock(res.serverNow, currentAttempt.attempt.deadlineAt);
            setRunningAttempt((prev) =>
              prev && prev.attempt.id === attemptId
                ? {
                    ...prev,
                    attempt: {
                      ...prev.attempt,
                      serverNow: res.serverNow,
                      remainingSeconds: res.remainingSeconds,
                      answeredCount: res.answeredCount,
                      flaggedCount: res.flaggedCount,
                    },
                  }
                : prev
            );
          } catch (err) {
            if (
              err instanceof ApiClientError &&
              (err.code === 'EXAM_DEADLINE_EXPIRED' || err.status === 409)
            ) {
              inFlightQuestionsRef.current.delete(questionId);
              await handleServerExpiredDetected(attemptId);
              return;
            }
            // Re-queue if newer change wasn't already added (persisted in localStorage for reload safety)
            if (!pendingSavesRef.current.has(questionId)) {
              pendingSavesRef.current.set(questionId, payload);
            }
            setQueuedSaveCount(pendingSavesRef.current.size);
            setAutosaveState('retrying');
            if (retryTimeoutRef.current === null) {
              retryTimeoutRef.current = window.setTimeout(() => {
                retryTimeoutRef.current = null;
                const active = runningAttemptRef.current;
                if (!active) return;
                for (const qId of Array.from(pendingSavesRef.current.keys())) {
                  void flushQuestionSave(active.attempt.id, qId);
                }
              }, 1500);
            }
            throw err;
          }
        }

        if (pendingSavesRef.current.size === 0 && inFlightQuestionsRef.current.size <= 1) {
          setAutosaveState('saved');
          setQueuedSaveCount(0);
        }
      } catch {
        // Error handled with retry backoff
      } finally {
        inFlightQuestionsRef.current.delete(questionId);
        resolveFlushWaitersIfIdle();
      }
    },
    [handleServerExpiredDetected, resolveFlushWaitersIfIdle, syncServerClock]
  );
  flushQuestionSaveRef.current = flushQuestionSave;

  // Automatically flush queued offline saves when network connectivity returns
  useEffect(() => {
    function handleOnline() {
      const active = runningAttemptRef.current;
      if (!active) return;
      for (const qId of Array.from(pendingSavesRef.current.keys())) {
        void flushQuestionSave(active.attempt.id, qId);
      }
    }
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [flushQuestionSave]);

  const flushAllPendingSaves = useCallback(async (timeoutMs = 2500) => {
    if (pendingSavesRef.current.size === 0 && inFlightQuestionsRef.current.size === 0) {
      return;
    }
    const active = runningAttemptRef.current;
    if (active) {
      for (const qId of Array.from(pendingSavesRef.current.keys())) {
        void flushQuestionSave(active.attempt.id, qId);
      }
    }
    await new Promise<void>((resolve) => {
      const timer = window.setTimeout(resolve, timeoutMs);
      flushWaitersRef.current.push(() => {
        window.clearTimeout(timer);
        resolve();
      });
    });
  }, [flushQuestionSave]);

  const handleFinalSubmit = useCallback(
    async (isAuto = false) => {
      const active = runningAttemptRef.current;
      if (!active || submittingExam) return;
      if (isAuto) {
        if (autoSubmittedAttemptIdRef.current === active.attempt.id) return;
        autoSubmittedAttemptIdRef.current = active.attempt.id;
      }

      setSubmittingExam(true);
      setErrorMsg(null);
      try {
        await flushAllPendingSaves();
        const result = await apiFetch<ExamAttemptDetail>(
          `/api/exams/attempts/${active.attempt.id}/submit`,
          { method: 'POST' }
        );
        clearAttemptQueuedSaves(active.attempt.id);
        setQueuedSaveCount(0);
        try {
          window.sessionStorage.removeItem(`ph_exam_idx_${active.attempt.id}`);
        } catch {
          // ignore
        }
        setSubmitConfirmOpen(false);
        setRunningAttempt(null);
        setResultDetail(result);
        setActiveAttemptBanner(null);
        onActiveAttemptChange?.(null);
        void refreshCatalogAndHistory();
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Submission failed');
      } finally {
        setSubmittingExam(false);
      }
    },
    [flushAllPendingSaves, onActiveAttemptChange, refreshCatalogAndHistory, submittingExam]
  );

  // Server-anchored countdown timer + automatic expiry submission
  useEffect(() => {
    if (!runningAttempt || runningAttempt.attempt.status !== 'in_progress') return;

    const tick = () => {
      const deadlineMs = Date.parse(runningAttempt.attempt.deadlineAt);
      const serverNowApprox = Date.now() + serverOffsetMsRef.current;
      const rem = Math.max(0, Math.floor((deadlineMs - serverNowApprox) / 1000));
      setRemainingSeconds(rem);
      if (rem <= 0 && autoSubmittedAttemptIdRef.current !== runningAttempt.attempt.id) {
        void handleFinalSubmit(true);
      }
    };

    tick();
    const interval = window.setInterval(tick, 250);
    return () => window.clearInterval(interval);
  }, [runningAttempt, handleFinalSubmit]);

  // Cleanup retry timer on unmount
  useEffect(() => {
    return () => {
      if (retryTimeoutRef.current !== null) {
        window.clearTimeout(retryTimeoutRef.current);
      }
      if (qrocDebounceTimerRef.current !== null) {
        window.clearTimeout(qrocDebounceTimerRef.current);
      }
    };
  }, []);

  const filteredModules = useMemo(() => {
    return modules.filter((m) => {
      if (selectedYear !== 'all' && m.studyYear !== Number(selectedYear)) return false;
      if (!matchesModuleSemesterFilter(m, selectedSemester)) return false;
      if (selectedUniversityId) {
        if (universityScope === 'specific') {
          if (m.universityId !== selectedUniversityId) return false;
        } else {
          if (m.universityId && m.universityId !== selectedUniversityId) return false;
        }
      }
      return true;
    });
  }, [modules, selectedYear, selectedSemester, selectedUniversityId, universityScope]);

  const filteredExamSets = useMemo(() => {
    return examSets.filter((s) => {
      if (selectedYear !== 'all' && s.studyYear !== Number(selectedYear)) return false;
      if (!matchesModuleSemesterFilter(s, selectedSemester)) return false;
      if (selectedModuleFilter && s.moduleId !== selectedModuleFilter) return false;
      return true;
    });
  }, [examSets, selectedYear, selectedSemester, selectedModuleFilter]);

  const filteredTemplates = useMemo(() => {
    return templates.filter((tpl) => {
      if (selectedYear !== 'all' && tpl.studyYear !== Number(selectedYear)) return false;
      if (!matchesModuleSemesterFilter(tpl, selectedSemester)) return false;
      if (selectedModuleFilter && tpl.moduleId !== selectedModuleFilter) return false;
      return true;
    });
  }, [templates, selectedYear, selectedSemester, selectedModuleFilter]);

  useEffect(() => {
    if (filteredModules.length === 0) {
      if (genModuleId !== '') {
        setGenModuleId('');
        setGenChapterId('');
      }
      return;
    }
    if (!filteredModules.some((m) => m.id === genModuleId)) {
      setGenModuleId(filteredModules[0]!.id);
      setGenChapterId('');
    }
  }, [filteredModules, genModuleId]);

  const genModule = useMemo(
    () => filteredModules.find((m) => m.id === genModuleId) ?? null,
    [filteredModules, genModuleId]
  );

  const genChapters = useMemo(
    () => flattenModuleChapters(genModule, locale),
    [genModule, locale]
  );

  function openCustomBriefing() {
    if (!genModule) return;
    setErrorMsg(null);
    const chapter = genChapters.find((c) => c.id === genChapterId) ?? null;
    setBriefingSpec({
      kind: 'custom',
      module: genModule,
      chapterId: chapter?.id ?? null,
      chapterTitleFr: chapter?.titleFr ?? null,
      chapterTitleAr: chapter?.titleAr ?? null,
      questionCount: Math.max(1, Number(genQuestionCount) || 10),
      durationMinutes: Math.max(1, Number(genDuration) || 20),
      scoringMode: genScoringMode,
      questionType: genType,
      includeSansCorrige: genIncludeSansCorrige,
      difficultyDistribution: {
        easy: Math.max(0, Number(genEasyPct) || 0),
        medium: Math.max(0, Number(genMediumPct) || 0),
        hard: Math.max(0, Number(genHardPct) || 0),
      },
    });
  }

  async function handleStartFromBriefing() {
    if (!briefingSpec) return;
    setStartingExam(true);
    setErrorMsg(null);
    try {
      let detail: ExamAttemptDetail;
      if (briefingSpec.kind === 'fixed') {
        detail = await apiFetch<ExamAttemptDetail>('/api/exams/attempts/fixed', {
          method: 'POST',
          body: JSON.stringify({ examSetId: briefingSpec.examSet.id }),
        });
      } else if (briefingSpec.kind === 'template') {
        detail = await apiFetch<ExamAttemptDetail>('/api/exams/attempts/random', {
          method: 'POST',
          body: JSON.stringify({ templateId: briefingSpec.template.id }),
        });
      } else {
        detail = await apiFetch<ExamAttemptDetail>('/api/exams/attempts/random', {
          method: 'POST',
          body: JSON.stringify({
            moduleId: briefingSpec.module.id,
            chapterId: briefingSpec.chapterId,
            questionCount: briefingSpec.questionCount,
            durationMinutes: briefingSpec.durationMinutes,
            scoringMode: briefingSpec.scoringMode,
            questionType: briefingSpec.questionType,
            includeSansCorrige: briefingSpec.includeSansCorrige,
            difficultyDistribution: briefingSpec.difficultyDistribution,
          }),
        });
      }
      openRunningAttempt(detail);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to start exam');
    } finally {
      setStartingExam(false);
    }
  }

  function updateItemAndAutosave(
    item: ExamAttemptItem,
    next: {
      selectedLabels?: OptionLabel[];
      studentAnswerText?: string;
      selfGradeScore?: QrocSelfGradeScore | null;
      isFlagged?: boolean;
    },
    options?: { debounceMs?: number }
  ) {
    if (!runningAttempt) return;
    const attemptId = runningAttempt.attempt.id;
    const questionId = item.question.id;
    const nextLabels = next.selectedLabels ?? item.selectedLabels;
    const nextText =
      next.studentAnswerText !== undefined
        ? next.studentAnswerText
        : item.studentAnswerText ?? '';
    const nextSelfGrade =
      next.selfGradeScore !== undefined ? next.selfGradeScore : item.selfGradeScore ?? null;
    const nextFlagged = next.isFlagged ?? item.isFlagged;

    setRunningAttempt((prev) => {
      if (!prev) return prev;
      const updatedItems = prev.items.map((it) => {
        if (it.id !== item.id) return it;
        const updated = {
          ...it,
          selectedLabels: nextLabels,
          studentAnswerText: nextText,
          selfGradeScore: nextSelfGrade,
          isFlagged: nextFlagged,
        };
        return {
          ...updated,
          answeredAt: isExamItemAnswered(updated) ? new Date().toISOString() : null,
        };
      });
      const answeredCount = updatedItems.filter((it) => isExamItemAnswered(it)).length;
      const flaggedCount = updatedItems.filter((it) => it.isFlagged).length;
      return {
        ...prev,
        attempt: {
          ...prev.attempt,
          answeredCount,
          flaggedCount,
        },
        items: updatedItems,
      };
    });

    const queuedEntry = enqueueExamSave(attemptId, questionId, {
      selectedLabels: nextLabels,
      studentAnswerText: item.question.questionType === 'QROC' ? nextText : undefined,
      selfGradeScore: item.question.questionType === 'QROC' ? nextSelfGrade : undefined,
      isFlagged: nextFlagged,
    });
    pendingSavesRef.current.set(questionId, queuedEntry);
    setQueuedSaveCount(pendingSavesRef.current.size);

    if (qrocDebounceTimerRef.current !== null) {
      window.clearTimeout(qrocDebounceTimerRef.current);
      qrocDebounceTimerRef.current = null;
    }

    if (options?.debounceMs && options.debounceMs > 0) {
      qrocDebounceTimerRef.current = window.setTimeout(() => {
        qrocDebounceTimerRef.current = null;
        void flushQuestionSave(attemptId, questionId);
      }, options.debounceMs);
    } else {
      void flushQuestionSave(attemptId, questionId);
    }
  }

  function handleOptionClick(item: ExamAttemptItem, label: OptionLabel) {
    if (item.question.questionType === 'QROC') return;
    let nextLabels: OptionLabel[];
    if (item.question.questionType === 'QCS') {
      nextLabels = [label];
    } else {
      const exists = item.selectedLabels.includes(label);
      nextLabels = exists
        ? item.selectedLabels.filter((l) => l !== label)
        : [...item.selectedLabels, label];
    }
    updateItemAndAutosave(item, { selectedLabels: nextLabels });
  }

  function handleClearSelection(item: ExamAttemptItem) {
    if (item.question.questionType === 'QROC') {
      updateItemAndAutosave(item, {
        selectedLabels: [],
        studentAnswerText: '',
        selfGradeScore: null,
      });
      return;
    }
    updateItemAndAutosave(item, { selectedLabels: [] });
  }

  function handleToggleFlag(item: ExamAttemptItem) {
    updateItemAndAutosave(item, { isFlagged: !item.isFlagged });
  }

  async function handleRevealExamQroc(item: ExamAttemptItem) {
    if (!runningAttempt || item.question.questionType !== 'QROC') return;
    if (qrocRevealMap[item.question.id] || revealingQrocId === item.question.id) return;
    setRevealingQrocId(item.question.id);
    setErrorMsg(null);
    try {
      const reveal = await apiFetch<QrocRevealResponse>(
        `/api/exams/attempts/${runningAttempt.attempt.id}/qroc-reveal`,
        {
          method: 'POST',
          body: JSON.stringify({ questionId: item.question.id }),
        }
      );
      setQrocRevealMap((prev) => ({ ...prev, [item.question.id]: reveal }));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to reveal model answer');
    } finally {
      setRevealingQrocId(null);
    }
  }

  async function handleResumeActiveBanner() {
    if (!activeAttemptBanner) return;
    setErrorMsg(null);
    try {
      const detail = await apiFetch<ExamAttemptDetail>(
        `/api/exams/attempts/${activeAttemptBanner.id}`
      );
      if (detail.attempt.status === 'in_progress') {
        openRunningAttempt(detail);
      } else {
        setResultDetail(detail);
        setActiveAttemptBanner(null);
        onActiveAttemptChange?.(null);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to resume exam');
    }
  }

  async function handleViewAttemptResult(attemptId: string) {
    setErrorMsg(null);
    try {
      const detail = await apiFetch<ExamAttemptDetail>(`/api/exams/attempts/${attemptId}`);
      if (detail.attempt.status === 'in_progress') {
        openRunningAttempt(detail);
      } else {
        setResultDetail(detail);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to load exam result');
    }
  }

  async function handleToggleBookmark(questionId: string, currentlyBookmarked: boolean) {
    try {
      if (currentlyBookmarked) {
        await apiFetch(`/api/bookmarks/${questionId}`, { method: 'DELETE' });
      } else {
        await apiFetch(`/api/bookmarks/${questionId}`, {
          method: 'POST',
          body: JSON.stringify({ note: '' }),
        });
      }
      setResultDetail((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.question.id === questionId
                  ? { ...it, question: { ...it.question, isBookmarked: !currentlyBookmarked } }
                  : it
              ),
            }
          : prev
      );
    } catch {
      // ignore bookmark error
    }
  }

  async function handleCreateFlashcardFromQuestion(questionId: string) {
    try {
      await apiFetch('/api/flashcards/from-question', {
        method: 'POST',
        body: JSON.stringify({ questionId, includeHints: true }),
      });
      setCreatedCardQuestionIds((prev) => ({ ...prev, [questionId]: true }));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to create flashcard');
    }
  }

  // ============================================================================
  // RENDER 1: ACTIVE EXAM RUNNER
  // ============================================================================
  if (runningAttempt) {
    const { attempt, items } = runningAttempt;
    const currentItem = items[currentIndex] ?? items[0];
    const isLowTime = remainingSeconds <= 120;
    const answeredCount = items.filter((it) => isExamItemAnswered(it)).length;
    const unansweredCount = items.length - answeredCount;

    return (
      <div className="space-y-5">
        {errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
          >
            {errorMsg}
          </div>
        ) : null}

        {reportNotice ? (
          <div
            role="status"
            className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] px-4 py-3 text-sm text-[var(--ph-success)]"
          >
            {reportNotice}
          </div>
        ) : null}

        {/* Sticky-like top status bar with Server Timer & Autosave Indicator */}
        <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1 min-w-0">
            <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
              {attempt.moduleCode ? (
                <>
                  <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                    {attempt.moduleCode}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span>
                {attempt.scoringMode === 'partial'
                  ? t('practice.partialBadge')
                  : t('practice.strictBadge')}
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-mono-tabular">
                {answeredCount}/{items.length} {t('exams.legendAnswered').toLowerCase()}
              </span>
            </div>
            <h1 className="text-lg font-bold tracking-tight truncate">
              {locale === 'ar' ? attempt.titleAr : attempt.titleFr}
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-3 shrink-0">
            <span
              data-testid="exam-autosave-status"
              className={`text-xs font-medium px-2.5 py-1 rounded-md border ${
                autosaveState === 'retrying'
                  ? 'border-[var(--ph-accent)] text-[var(--ph-accent)] bg-[var(--ph-surface-subtle)]'
                  : 'border-[var(--ph-border)] text-[var(--ph-text-muted)] bg-[var(--ph-surface-subtle)]'
              }`}
            >
              {autosaveState === 'saved'
                ? t('exams.autosaveSaved')
                : autosaveState === 'saving'
                  ? t('exams.autosaveSaving')
                  : queuedSaveCount > 0
                    ? t('exams.autosaveRetryingCount', { count: queuedSaveCount })
                    : t('exams.autosaveRetrying')}
            </span>

            <div
              data-testid="exam-timer"
              aria-live="polite"
              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border font-mono-tabular text-base font-bold ${
                isLowTime
                  ? 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-danger)]'
                  : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text)]'
              }`}
            >
              <Clock className="w-4 h-4 shrink-0" />
              <span>{formatDurationClock(remainingSeconds)}</span>
            </div>

            <Button
              variant="primary"
              onClick={() => setSubmitConfirmOpen(true)}
              disabled={submittingExam}
            >
              <span>{t('exams.submitExamBtn')}</span>
            </Button>
          </div>
        </div>

        {isLowTime ? (
          <div className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-2 text-xs font-medium text-[var(--ph-danger)] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{t('exams.lowTimeWarning')}</span>
          </div>
        ) : null}

        {currentItem ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Main Question Panel */}
            <div className="lg:col-span-8 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-4">
                <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                  <span className="font-mono-tabular font-semibold text-[var(--ph-text)]">
                    {t('practice.questionProgress', {
                      current: currentIndex + 1,
                      total: items.length,
                    })}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {currentItem.question.questionType === 'QROC'
                      ? t('practice.qrocBadge')
                      : currentItem.question.questionType === 'QCS'
                        ? t('practice.qcsBadge')
                        : t('practice.qcmBadge')}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {t('practice.difficultyLabel', { level: currentItem.question.difficulty })}
                  </span>
                  {currentItem.question.questionType === 'QROC' &&
                  currentItem.question.hasOfficialCorrige === false ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span
                        data-testid="exam-sans-corrige-badge"
                        className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-semibold"
                      >
                        {t('practice.sansCorrigeBadge')}
                      </span>
                    </>
                  ) : null}
                  {currentItem.question.chapterTitleFr ? (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>
                        {locale === 'ar'
                          ? currentItem.question.chapterTitleAr
                          : currentItem.question.chapterTitleFr}
                      </span>
                    </>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <Button
                    variant="outline"
                    size="sm"
                    data-testid="exam-report-btn"
                    onClick={() => {
                      setReportNotice(null);
                      setReportQuestionTarget({
                        id: currentItem.question.id,
                        moduleCode: currentItem.question.moduleCode,
                        questionType: currentItem.question.questionType,
                        stem: currentItem.question.stem,
                      });
                    }}
                  >
                    <MessageSquareWarning className="w-3.5 h-3.5" />
                    <span>{t('report.buttonLabel')}</span>
                  </Button>
                  <Button
                    variant={currentItem.isFlagged ? 'secondary' : 'outline'}
                    size="sm"
                    onClick={() => handleToggleFlag(currentItem)}
                    aria-pressed={currentItem.isFlagged}
                  >
                    <Flag
                      className={`w-3.5 h-3.5 ${
                        currentItem.isFlagged ? 'text-[var(--ph-accent)] fill-current' : ''
                      }`}
                    />
                    <span>
                      {currentItem.isFlagged
                        ? t('exams.unflagQuestionBtn')
                        : t('exams.flagQuestionBtn')}
                    </span>
                  </Button>
                </div>
              </div>

              <QuestionDiagramViewer
                imageUrl={currentItem.question.attachedImageUrl || currentItem.question.imageUrl}
                secondaryImageUrl={currentItem.question.secondaryImageUrl}
                cropRect={currentItem.question.sourcePageCrop}
              />

              <div
                dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                className="text-base sm:text-lg font-semibold leading-relaxed text-[var(--ph-text)]"
              >
                <RichMathText
                  content={currentItem.question.stem}
                  dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                />
              </div>

              <div className="flex items-center justify-between gap-3">
                <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                  {currentItem.question.questionType === 'QROC'
                    ? t('practice.qrocPrompt')
                    : currentItem.question.questionType === 'QCS'
                      ? t('practice.selectOnePrompt')
                      : t('practice.selectMultiPrompt')}
                </p>
                {(currentItem.question.questionType === 'QROC'
                  ? isExamItemAnswered(currentItem)
                  : currentItem.selectedLabels.length > 0) ? (
                  <button
                    type="button"
                    onClick={() => handleClearSelection(currentItem)}
                    className="text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] underline cursor-pointer"
                  >
                    {t('exams.clearSelection')}
                  </button>
                ) : null}
              </div>

              {currentItem.question.questionType === 'QROC' ? (
                <div className="space-y-4">
                  <QrocStudentAnswerTools
                    textareaRef={examQrocTextareaRef}
                    value={currentItem.studentAnswerText ?? ''}
                    onChangeValue={(nextVal) =>
                      updateItemAndAutosave(
                        currentItem,
                        { studentAnswerText: nextVal },
                        { debounceMs: 450 }
                      )
                    }
                    attachedImageDataUrl={examQrocImageMap[currentItem.question.id] ?? null}
                    onChangeAttachedImage={(nextUrl) =>
                      setExamQrocImageMap((prev) => ({
                        ...prev,
                        [currentItem.question.id]: nextUrl,
                      }))
                    }
                    paperModeActive={false}
                    showPaperModeButton={false}
                  />

                  <TextArea
                    ref={examQrocTextareaRef}
                    id={`exam-qroc-${currentItem.question.id}`}
                    dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                    rows={4}
                    value={currentItem.studentAnswerText ?? ''}
                    onChange={(e) =>
                      updateItemAndAutosave(
                        currentItem,
                        { studentAnswerText: e.target.value },
                        { debounceMs: 450 }
                      )
                    }
                    onPaste={(e) => {
                      const items = e.clipboardData?.items;
                      if (!items) return;
                      for (let i = 0; i < items.length; i += 1) {
                        const item = items[i];
                        if (item && item.type.startsWith('image/')) {
                          const file = item.getAsFile();
                          if (file) {
                            e.preventDefault();
                            void normalizeUploadedImageFile(file).then((url) =>
                              setExamQrocImageMap((prev) => ({
                                ...prev,
                                [currentItem.question.id]: url,
                              }))
                            );
                            break;
                          }
                        }
                      }
                    }}
                    onBlur={() => {
                      if (qrocDebounceTimerRef.current !== null) {
                        window.clearTimeout(qrocDebounceTimerRef.current);
                        qrocDebounceTimerRef.current = null;
                      }
                      void flushQuestionSave(attempt.id, currentItem.question.id);
                    }}
                    placeholder={t('practice.qrocAnswerPlaceholder')}
                  />

                  {currentItem.question.hasOfficialCorrige === false ? (
                    <div className="space-y-4">
                      <QuestionAiTutorPanel
                        questionId={currentItem.question.id}
                        questionLanguage={currentItem.question.language}
                        hasOfficialCorrige={false}
                        initialAiSolution={currentItem.question.aiSolution}
                        initialAiSolutionUpdatedAt={currentItem.question.aiSolutionUpdatedAt}
                        studentAttemptText={currentItem.studentAnswerText ?? ''}
                        studentAttemptImageDataUrl={examQrocImageMap[currentItem.question.id] ?? null}
                        onSolutionLoaded={(res: AiSolveResponse) => {
                          setRunningAttempt((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  items: prev.items.map((it) =>
                                    it.question.id === res.questionId
                                      ? {
                                          ...it,
                                          question: {
                                            ...it.question,
                                            aiSolution: res.solution,
                                            aiSolutionUpdatedAt: res.updatedAt,
                                          },
                                        }
                                      : it
                                  ),
                                }
                              : prev
                          );
                        }}
                      />

                      <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-2">
                        <p className="text-xs font-semibold text-[var(--ph-text)]">
                          {t('practice.aiTutorSelfGradeAfterNotice')}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {(
                            [
                              { score: 1 as const, label: t('practice.qrocGradeFull') },
                              { score: 0.5 as const, label: t('practice.qrocGradePartial') },
                              { score: 0 as const, label: t('practice.qrocGradeWrong') },
                            ] as const
                          ).map((opt) => {
                            const selected = currentItem.selfGradeScore === opt.score;
                            return (
                              <Button
                                key={opt.score}
                                size="sm"
                                variant={selected ? 'primary' : 'outline'}
                                onClick={() =>
                                  updateItemAndAutosave(currentItem, {
                                    studentAnswerText: currentItem.studentAnswerText ?? '',
                                    selfGradeScore: opt.score,
                                  })
                                }
                              >
                                {selected ? <Check className="w-3.5 h-3.5" /> : null}
                                <span>{opt.label}</span>
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : qrocRevealMap[currentItem.question.id] ? (
                    <div className="rounded-xl border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-4 space-y-3.5">
                      <div className="space-y-1">
                        <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary)]">
                          {t('practice.qrocModelAnswerTitle')}
                        </p>
                        <RichMathText
                          content={
                            qrocRevealMap[currentItem.question.id]!.modelAnswer.trim() ||
                            t('practice.qrocEmptyModelAnswerNotice')
                          }
                          dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                          className="text-sm font-medium leading-relaxed text-[var(--ph-text)]"
                        />
                      </div>

                      {qrocRevealMap[currentItem.question.id]!.keywords.length > 0 ? (
                        <div className="space-y-1.5 border-t border-[var(--ph-border)] pt-3">
                          <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
                            {t('practice.qrocKeywordsTitle')}
                          </p>
                          <div className="flex flex-wrap gap-2">
                            {qrocRevealMap[currentItem.question.id]!.keywords.map((kw, kwIdx) => (
                              <span
                                key={`${kw}-${kwIdx}`}
                                className="px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs font-medium text-[var(--ph-text)]"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      <div className="border-t border-[var(--ph-border)] pt-3 space-y-2">
                        <p className="text-xs font-semibold text-[var(--ph-text)]">
                          {t('practice.qrocSelfGradePrompt')}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          {(
                            [
                              { score: 1 as const, label: t('practice.qrocGradeFull') },
                              { score: 0.5 as const, label: t('practice.qrocGradePartial') },
                              { score: 0 as const, label: t('practice.qrocGradeWrong') },
                            ] as const
                          ).map((opt) => {
                            const selected = currentItem.selfGradeScore === opt.score;
                            return (
                              <Button
                                key={opt.score}
                                size="sm"
                                variant={selected ? 'primary' : 'outline'}
                                onClick={() =>
                                  updateItemAndAutosave(currentItem, {
                                    studentAnswerText: currentItem.studentAnswerText ?? '',
                                    selfGradeScore: opt.score,
                                  })
                                }
                              >
                                {selected ? <Check className="w-3.5 h-3.5" /> : null}
                                <span>{opt.label}</span>
                              </Button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  ) : (
                    <Button
                      variant="secondary"
                      disabled={revealingQrocId === currentItem.question.id}
                      onClick={() => void handleRevealExamQroc(currentItem)}
                    >
                      {revealingQrocId === currentItem.question.id
                        ? t('practice.qrocRevealingBtn')
                        : t('practice.qrocRevealBtn')}
                    </Button>
                  )}
                </div>
              ) : (
                <div
                  dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                  className="space-y-2.5"
                >
                  {currentItem.question.options.map((opt) => {
                    const isSelected = currentItem.selectedLabels.includes(opt.label);
                    const isRadio = currentItem.question.questionType === 'QCS';
                    return (
                      <button
                        key={opt.label}
                        type="button"
                        role={isRadio ? 'radio' : 'checkbox'}
                        aria-checked={isSelected}
                        onClick={() => handleOptionClick(currentItem, opt.label)}
                        className={`w-full text-start rounded-lg border p-3.5 flex items-start gap-3 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]'
                            : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] hover:border-[var(--ph-border-strong)]'
                        }`}
                      >
                        <span
                          className={`mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center border text-xs font-mono-tabular font-semibold ${
                            isRadio ? 'rounded-full' : 'rounded-md'
                          } ${
                            isSelected
                              ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                              : 'border-[var(--ph-border-strong)] bg-[var(--ph-surface)] text-[var(--ph-text)]'
                          }`}
                        >
                          {isSelected ? <Check className="w-3.5 h-3.5" /> : opt.label}
                        </span>
                        <span className="flex-1 text-sm leading-relaxed">
                          <span className="font-mono-tabular font-semibold me-2">{opt.label}.</span>
                          <RichMathText
                            inline
                            content={opt.optionText}
                            dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              <div className="flex items-center justify-between gap-3 pt-4 border-t border-[var(--ph-border)]">
                <Button
                  variant="outline"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
                >
                  <BackIcon className="w-4 h-4" />
                  <span>{t('exams.prevQuestion')}</span>
                </Button>

                {currentIndex < items.length - 1 ? (
                  <Button
                    variant="secondary"
                    onClick={() => setCurrentIndex((i) => Math.min(items.length - 1, i + 1))}
                  >
                    <span>{t('exams.nextQuestion')}</span>
                    <NextIcon className="w-4 h-4" />
                  </Button>
                ) : (
                  <Button variant="primary" onClick={() => setSubmitConfirmOpen(true)}>
                    <span>{t('exams.submitExamBtn')}</span>
                  </Button>
                )}
              </div>
            </div>

            {/* Exam Navigator Panel */}
            <aside className="lg:col-span-4 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold">{t('exams.navigatorTitle')}</h2>
                <span className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                  {answeredCount}/{items.length}
                </span>
              </div>

              <div className="grid grid-cols-5 gap-2">
                {items.map((it, idx) => {
                  const isCurrent = idx === currentIndex;
                  const isAnswered = isExamItemAnswered(it);
                  const isFlagged = it.isFlagged;

                  const stateLabel = [
                    `Q${idx + 1}`,
                    isCurrent ? t('exams.legendCurrent') : null,
                    isAnswered ? t('exams.legendAnswered') : t('exams.legendUnanswered'),
                    isFlagged ? t('exams.legendFlagged') : null,
                  ]
                    .filter(Boolean)
                    .join(' · ');

                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => setCurrentIndex(idx)}
                      aria-label={stateLabel}
                      aria-current={isCurrent ? 'step' : undefined}
                      className={`relative h-10 rounded-lg border font-mono-tabular text-xs font-semibold flex items-center justify-center transition-colors cursor-pointer ${
                        isCurrent
                          ? 'ring-2 ring-[var(--ph-primary)] border-[var(--ph-primary)] bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                          : isAnswered
                            ? 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] text-[var(--ph-text)]'
                            : 'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text-muted)] hover:border-[var(--ph-border-strong)]'
                      }`}
                    >
                      <span>{idx + 1}</span>
                      {isFlagged ? (
                        <Flag
                          aria-hidden="true"
                          className={`w-2.5 h-2.5 absolute top-1 end-1 ${
                            isCurrent ? 'text-[var(--ph-primary-fg)]' : 'text-[var(--ph-accent)]'
                          } fill-current`}
                        />
                      ) : isAnswered && !isCurrent ? (
                        <Check
                          aria-hidden="true"
                          className="w-2.5 h-2.5 absolute bottom-1 end-1 text-[var(--ph-primary)]"
                        />
                      ) : null}
                    </button>
                  );
                })}
              </div>

              {/* Legend (distinct shapes/icons + labels, not hue alone) */}
              <div className="grid grid-cols-2 gap-2 pt-3 border-t border-[var(--ph-border)] text-xs text-[var(--ph-text-muted)]">
                <div className="flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 rounded bg-[var(--ph-primary)] ring-1 ring-[var(--ph-primary)]" />
                  <span>{t('exams.legendCurrent')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center justify-center w-3.5 h-3.5 rounded border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]">
                    <Check className="w-2.5 h-2.5 text-[var(--ph-primary)]" />
                  </span>
                  <span>{t('exams.legendAnswered')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="inline-block w-3.5 h-3.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]" />
                  <span>{t('exams.legendUnanswered')}</span>
                </div>
                <div className="flex items-center gap-2">
                  <Flag className="w-3.5 h-3.5 text-[var(--ph-accent)] fill-current" />
                  <span>{t('exams.legendFlagged')}</span>
                </div>
              </div>
            </aside>
          </div>
        ) : null}

        {/* Manual Submit Confirmation Dialog */}
        <Dialog open={submitConfirmOpen} onOpenChange={setSubmitConfirmOpen}>
          <DialogContent
            title={t('exams.submitConfirmTitle')}
            description={t('exams.submitConfirmDesc', {
              answered: answeredCount,
              total: items.length,
              unanswered: unansweredCount,
            })}
          >
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setSubmitConfirmOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="primary"
                onClick={() => handleFinalSubmit(false)}
                disabled={submittingExam}
              >
                {t('exams.confirmSubmitBtn')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <QuickReportDialog
          target={reportQuestionTarget}
          onClose={() => setReportQuestionTarget(null)}
          onSubmitted={(notice) => setReportNotice(notice)}
          onError={(msg) => setErrorMsg(msg)}
        />
      </div>
    );
  }

  // ============================================================================
  // RENDER 2: EXAM RESULTS & CORRECTIONS
  // ============================================================================
  if (resultDetail) {
    const { attempt, items, chapterBreakdown } = resultDetail;
    const incorrectQuestionIds = items
      .filter((it) => isExamItemAnswered(it) && !it.isCorrect)
      .map((it) => it.question.id);

    return (
      <div className="space-y-6">
        <div className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6 flex flex-wrap items-center justify-between gap-4">
          <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
          <div className="relative z-10 space-y-1">
            <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
              {attempt.moduleCode ? (
                <>
                  <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                    {attempt.moduleCode}
                  </span>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <span>
                {attempt.status === 'expired'
                  ? t('exams.resultsStatusExpired')
                  : t('exams.resultsStatusSubmitted')}
              </span>
              <span aria-hidden="true">·</span>
              <span>
                {attempt.scoringMode === 'partial'
                  ? t('practice.partialBadge')
                  : t('practice.strictBadge')}
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight">
              {t('exams.resultsTitle')} — {locale === 'ar' ? attempt.titleAr : attempt.titleFr}
            </h1>
          </div>

          <div className="relative z-10 flex flex-wrap items-center gap-2">
            {incorrectQuestionIds.length > 0 ? (
              <Button
                variant="primary"
                onClick={() => onRetryIncorrectQuestions(incorrectQuestionIds)}
              >
                <RotateCcw className="w-4 h-4" />
                <span>
                  {t('exams.retryIncorrectQuestionsBtn', {
                    count: incorrectQuestionIds.length,
                  })}
                </span>
              </Button>
            ) : null}
            <Button variant="outline" onClick={() => setResultDetail(null)}>
              <BackIcon className="w-4 h-4" />
              <span>{t('exams.backToCatalog')}</span>
            </Button>
          </div>
        </div>

        {reportNotice ? (
          <div
            role="status"
            className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] px-4 py-3 text-sm text-[var(--ph-success)]"
          >
            {reportNotice}
          </div>
        ) : null}

        {attempt.status === 'expired' ? (
          <div className="rounded-lg border border-[var(--ph-accent)] bg-[var(--ph-surface-subtle)] px-4 py-3 text-sm text-[var(--ph-text)] flex items-center gap-2">
            <Clock className="w-4 h-4 text-[var(--ph-accent)] shrink-0" />
            <span>{t('exams.expiredNotice')}</span>
          </div>
        ) : null}

        {/* Score & Counts Summary Grid */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 col-span-2 lg:col-span-1">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.scoreFinalLabel')}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
              {formatScore(attempt.earnedPoints)}/{attempt.totalQuestions}
              <span className="ms-2 text-base font-semibold text-[var(--ph-text-muted)]">
                ({formatRoundedPercent(attempt.scorePercent)}%)
              </span>
            </p>
          </div>
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.correctCountLabel')}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono-tabular text-[var(--ph-success)]">
              {attempt.correctCount ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.incorrectCountLabel')}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono-tabular text-[var(--ph-danger)]">
              {attempt.incorrectCount ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.unansweredCountLabel')}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
              {attempt.unansweredCount ?? 0}
            </p>
          </div>
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
            <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.timeSpentLabel')}</p>
            <p className="mt-1.5 text-2xl font-bold font-mono-tabular text-[var(--ph-text)]">
              {formatDurationClock(attempt.timeSpentSeconds)}
            </p>
          </div>
        </div>

        {/* Chapter-level Performance Breakdown */}
        {chapterBreakdown.length > 0 ? (
          <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
            <h2 className="text-base font-semibold">{t('exams.chapterBreakdownTitle')}</h2>
            <div className="space-y-3">
              {chapterBreakdown.map((ch) => {
                const label = ch.chapterId
                  ? locale === 'ar'
                    ? ch.chapterTitleAr ?? ch.chapterTitleFr ?? t('exams.chapterGeneral')
                    : ch.chapterTitleFr ?? ch.chapterTitleAr ?? t('exams.chapterGeneral')
                  : t('exams.chapterGeneral');
                const pct = formatRoundedPercent(ch.accuracyPercent);
                return (
                  <div
                    key={ch.chapterId ?? 'general'}
                    className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-2"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                      <span className="font-medium">{label}</span>
                      <div className="text-xs font-mono-tabular text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2">
                        <span>
                          {formatScore(ch.earnedPoints)}/{ch.totalQuestions}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-[var(--ph-text)]">{pct}%</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--ph-success)]">
                          {ch.correctCount} {t('exams.correctCountLabel').toLowerCase()}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--ph-danger)]">
                          {ch.incorrectCount} {t('exams.incorrectCountLabel').toLowerCase()}
                        </span>
                      </div>
                    </div>
                    <div className="h-2 rounded-full bg-[var(--ph-border)] overflow-hidden">
                      <div
                        className="h-full bg-[var(--ph-primary)] transition-all"
                        style={{ width: `${Math.min(100, Math.max(0, pct))}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        {/* Detailed Question Corrections */}
        <section className="space-y-4">
          <h2 className="text-lg font-semibold">{t('exams.correctionsTitle')}</h2>
          <div className="space-y-4">
            {items.map((it, idx) => {
              const isUnanswered = !isExamItemAnswered(it);
              const isFullCorrect = Boolean(it.isCorrect);
              const isPartial =
                !isFullCorrect && (it.earnedScore ?? 0) > 0 && (it.earnedScore ?? 0) < 1;

              return (
                <article
                  key={it.id}
                  className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-3">
                    <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                      <span className="font-mono-tabular font-semibold text-[var(--ph-text)]">
                        #{idx + 1}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{it.question.questionType}</span>
                      <span aria-hidden="true">·</span>
                      {isUnanswered ? (
                        <span className="font-semibold text-[var(--ph-text-muted)]">
                          {t('exams.unansweredBadge')} (0)
                        </span>
                      ) : isFullCorrect ? (
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--ph-success)]">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>{t('practice.correctFeedback')}</span>
                        </span>
                      ) : isPartial ? (
                        <span className="font-semibold text-[var(--ph-accent)]">
                          {t('practice.partialFeedback', {
                            score: formatScore(it.earnedScore),
                            percent: Math.round((it.earnedScore ?? 0) * 100),
                          })}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 font-semibold text-[var(--ph-danger)]">
                          <XCircle className="w-3.5 h-3.5" />
                          <span>{t('practice.incorrectFeedback')}</span>
                        </span>
                      )}
                      {it.isFlagged ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 text-[var(--ph-accent)]">
                            <Flag className="w-3 h-3 fill-current" />
                            <span>{t('exams.flaggedBadge')}</span>
                          </span>
                        </>
                      ) : null}
                    </div>

                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        disabled={Boolean(createdCardQuestionIds[it.question.id])}
                        onClick={() => handleCreateFlashcardFromQuestion(it.question.id)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-primary)] hover:underline disabled:opacity-60 cursor-pointer"
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span>
                          {createdCardQuestionIds[it.question.id]
                            ? t('revise.flashcardCreated')
                            : t('revise.createFlashcardBtn')}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleBookmark(it.question.id, it.question.isBookmarked)}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-text)] cursor-pointer"
                      >
                        <Bookmark
                          className={`w-3.5 h-3.5 ${
                            it.question.isBookmarked ? 'text-[var(--ph-primary)] fill-current' : ''
                          }`}
                        />
                        <span>
                          {it.question.isBookmarked
                            ? t('practice.removeBookmark')
                            : t('practice.addBookmark')}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReportNotice(null);
                          setReportQuestionTarget({
                            id: it.question.id,
                            moduleCode: it.question.moduleCode,
                            questionType: it.question.questionType,
                            stem: it.question.stem,
                          });
                        }}
                        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-danger)] cursor-pointer"
                      >
                        <MessageSquareWarning className="w-3.5 h-3.5" />
                        <span>{t('report.buttonLabel')}</span>
                      </button>
                    </div>
                  </div>

                  <QuestionDiagramViewer
                    imageUrl={it.question.attachedImageUrl || it.question.imageUrl}
                    secondaryImageUrl={it.question.secondaryImageUrl}
                    cropRect={it.question.sourcePageCrop}
                    compact
                  />

                  <div
                    dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                    className="text-base font-semibold leading-relaxed"
                  >
                    <RichMathText
                      content={it.question.stem}
                      dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                    />
                  </div>

                  {it.question.questionType === 'QROC' ? (
                    <div className="space-y-3 text-sm">
                      <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-1">
                        <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
                          {t('practice.qrocStudentAnswerTitle')}
                        </p>
                        <RichMathText
                          content={
                            it.studentAnswerText?.trim() || t('practice.qrocNoWrittenAnswer')
                          }
                          dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                          className="text-[var(--ph-text)]"
                        />
                      </div>
                      {it.question.hasOfficialCorrige === false ? (
                        <QuestionAiTutorPanel
                          compact
                          allowAttemptEvaluation={false}
                          questionId={it.question.id}
                          questionLanguage={it.question.language}
                          hasOfficialCorrige={false}
                          initialAiSolution={it.question.aiSolution}
                          initialAiSolutionUpdatedAt={it.question.aiSolutionUpdatedAt}
                        />
                      ) : (
                        <div className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] p-3.5 space-y-1.5">
                          <p className="text-xs font-semibold text-[var(--ph-success)]">
                            {t('practice.qrocModelAnswerTitle')}
                          </p>
                          <RichMathText
                            content={
                              it.modelAnswer?.trim() || t('practice.qrocEmptyModelAnswerNotice')
                            }
                            dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                            className="text-[var(--ph-text)] font-medium"
                          />
                          {it.keywords && it.keywords.length > 0 ? (
                            <p className="text-xs text-[var(--ph-text-muted)]">
                              <strong>{t('practice.qrocKeywordsTitle')}: </strong>
                              {it.keywords.join(', ')}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div
                      dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                      className="space-y-2"
                    >
                      {it.question.options.map((opt) => {
                        const wasSelected = it.selectedLabels.includes(opt.label);
                        const isCorrectOpt = it.correctLabels?.includes(opt.label) ?? false;

                        let rowClass =
                          'border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-[var(--ph-text)]';
                        if (isCorrectOpt) {
                          rowClass =
                            'border-[var(--ph-success)] bg-[var(--ph-success-soft)] text-[var(--ph-text)]';
                        } else if (wasSelected && !isCorrectOpt) {
                          rowClass =
                            'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] text-[var(--ph-text)]';
                        }

                        return (
                          <div
                            key={opt.label}
                            className={`rounded-lg border p-3 flex items-center justify-between gap-3 text-sm ${rowClass}`}
                          >
                            <div className="flex items-start gap-2.5">
                              <span className="font-mono-tabular font-semibold">{opt.label}.</span>
                              <RichMathText
                                inline
                                content={opt.optionText}
                                dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                              />
                            </div>
                            <div className="flex items-center gap-2 text-xs font-medium shrink-0">
                              {wasSelected ? (
                                <span className="text-[var(--ph-text-muted)]">
                                  {t('practice.yourChoice')}
                                </span>
                              ) : null}
                              {isCorrectOpt ? (
                                <Check className="w-4 h-4 text-[var(--ph-success)]" />
                              ) : wasSelected ? (
                                <X className="w-4 h-4 text-[var(--ph-danger)]" />
                              ) : null}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}

                  <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5 text-sm space-y-1">
                    <p className="text-xs font-semibold text-[var(--ph-text)]">
                      {t('practice.explanationLabel')}
                    </p>
                    <RichMathText
                      content={
                        formatCleanQuestionExplanation(it.explanation) ||
                        t('practice.noExplanation')
                      }
                      dir={it.question.language === 'ar' ? 'rtl' : 'ltr'}
                      className="text-[var(--ph-text-muted)] leading-relaxed"
                    />
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <QuickReportDialog
          target={reportQuestionTarget}
          onClose={() => setReportQuestionTarget(null)}
          onSubmitted={(notice) => setReportNotice(notice)}
          onError={(msg) => setErrorMsg(msg)}
        />
      </div>
    );
  }

  // ============================================================================
  // RENDER 3: EXAM BRIEFING
  // ============================================================================
  if (briefingSpec) {
    let title = '';
    let moduleCode = '';
    let studyYear = 1;
    let durationMinutes = 30;
    let questionCount = 10;
    let scoringMode: ScoringMode = 'strict';
    let instructions = t('exams.briefingDefaultInstructions');
    let modeLabel = t('exams.briefingModeRandom');

    if (briefingSpec.kind === 'fixed') {
      const s = briefingSpec.examSet;
      title = locale === 'ar' ? s.titleAr : s.titleFr;
      moduleCode = s.moduleCode;
      studyYear = s.studyYear;
      durationMinutes = s.durationMinutes;
      questionCount = s.questionCount;
      scoringMode = s.scoringMode;
      modeLabel = t('exams.briefingModeFixed');
      const customInst = locale === 'ar' ? s.instructionsAr : s.instructionsFr;
      if (customInst.trim().length > 0) instructions = customInst;
    } else if (briefingSpec.kind === 'template') {
      const tpl = briefingSpec.template;
      title = locale === 'ar' ? tpl.titleAr : tpl.titleFr;
      moduleCode = tpl.moduleCode;
      studyYear = tpl.studyYear;
      durationMinutes = tpl.durationMinutes;
      questionCount = tpl.questionCount;
      scoringMode = tpl.scoringMode;
    } else {
      title = locale === 'ar' ? briefingSpec.module.titleAr : briefingSpec.module.titleFr;
      moduleCode = briefingSpec.module.code;
      studyYear = briefingSpec.module.studyYear;
      durationMinutes = briefingSpec.durationMinutes;
      questionCount = briefingSpec.questionCount;
      scoringMode = briefingSpec.scoringMode;
    }

    return (
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4">
          <Button variant="outline" size="sm" onClick={() => setBriefingSpec(null)}>
            <BackIcon className="w-4 h-4" />
            <span>{t('exams.backToCatalog')}</span>
          </Button>
          <span className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">{modeLabel}</span>
        </div>

        {errorMsg ? (
          <div
            role="alert"
            className="rounded-lg border border-[var(--ph-danger)] bg-[var(--ph-danger-soft)] px-4 py-3 text-sm text-[var(--ph-danger)]"
          >
            {errorMsg}
          </div>
        ) : null}

        <div className="ph-card ph-hero-surface relative overflow-hidden p-6">
          <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
          <div className="relative z-10 space-y-6">
          <div className="space-y-1.5 border-b border-[var(--ph-border)] pb-4">
            <div className="text-xs text-[var(--ph-text-subtle)] flex items-center gap-2">
              <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                {moduleCode}
              </span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                {t('common.year')} {studyYear}
              </span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
            <p className="text-sm text-[var(--ph-text-muted)]">{t('exams.briefingSubtitle')}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4">
              <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.briefingDuration')}</p>
              <p className="mt-1 text-xl font-bold font-mono-tabular">
                {durationMinutes} {t('exams.minutesUnit')}
              </p>
            </div>
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4">
              <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.briefingQuestions')}</p>
              <p className="mt-1 text-xl font-bold font-mono-tabular">{questionCount}</p>
            </div>
            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4">
              <p className="text-xs text-[var(--ph-text-muted)]">{t('exams.briefingScoring')}</p>
              <p className="mt-1 text-sm font-semibold">
                {scoringMode === 'partial'
                  ? t('practice.partialBadge')
                  : t('practice.strictBadge')}
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <h2 className="text-sm font-semibold">{t('exams.briefingInstructions')}</h2>
            <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">{instructions}</p>
            <p className="text-xs text-[var(--ph-text-subtle)] leading-relaxed">
              {scoringMode === 'partial'
                ? t('exams.scoringPartialExplain')
                : t('exams.scoringStrictExplain')}
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 pt-2 border-t border-[var(--ph-border)]">
            <Button variant="outline" onClick={() => setBriefingSpec(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="lg"
              onClick={handleStartFromBriefing}
              disabled={startingExam}
            >
              <Play className="w-4 h-4" />
              <span>{t('exams.startExamBtn')}</span>
            </Button>
          </div>
          </div>
        </div>
      </div>
    );
  }

  // ============================================================================
  // RENDER 4: CATALOG, GENERATOR & HISTORY
  // ============================================================================
  const requestedGenCount = Math.max(1, Number(genQuestionCount) || 10);
  const insufficientCustomPool =
    poolPreview !== null && requestedGenCount > poolPreview.totalMatching;

  return (
    <div className="space-y-6">
      <div className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
        <div className="relative z-10 space-y-1.5">
          <div className="text-xs font-mono-tabular text-[var(--ph-primary)] font-semibold">
            {t('exams.phaseBadge')}
          </div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{t('exams.title')}</h1>
          <p className="text-sm text-[var(--ph-text-muted)] max-w-2xl">{t('exams.subtitle')}</p>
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

      {activeAttemptBanner ? (
        <div className="rounded-xl border border-[var(--ph-primary)] bg-[var(--ph-primary-soft)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-[var(--ph-primary)]">
              {t('exams.activeBannerTitle')}
            </h2>
            <p className="text-sm text-[var(--ph-text)]">
              {t('exams.activeBannerDesc', {
                title:
                  locale === 'ar'
                    ? activeAttemptBanner.titleAr
                    : activeAttemptBanner.titleFr,
                answered: activeAttemptBanner.answeredCount,
                total: activeAttemptBanner.totalQuestions,
                remaining: formatDurationClock(activeAttemptBanner.remainingSeconds),
              })}
            </p>
          </div>
          <Button variant="primary" onClick={handleResumeActiveBanner}>
            <Play className="w-4 h-4" />
            <span>{t('exams.resumeExamBtn')}</span>
          </Button>
        </div>
      ) : null}

      <Tabs value={tab} onValueChange={(val) => setTab(val as 'catalog' | 'history')}>
        <TabsList>
          <TabsTrigger value="catalog">{t('exams.tabCatalog')}</TabsTrigger>
          <TabsTrigger value="history">
            {t('exams.tabHistory')} ({historyList.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="catalog" className="mt-6 space-y-8">
          {/* Catalog Filter Bar */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4">
            <div>
              <label htmlFor="exam-filter-year" className="block text-xs font-medium mb-1">
                {t('common.year')}
              </label>
              <SelectField
                id="exam-filter-year"
                value={selectedYear}
                onChange={(e) => {
                  setSelectedYear(e.target.value);
                  setSelectedModuleFilter('');
                }}
              >
                <option value="all">{t('common.allYears')}</option>
                {[1, 2, 3, 4, 5, 6].map((y) => (
                  <option key={y} value={y}>
                    {t('auth.yearOption', { year: y })}
                  </option>
                ))}
              </SelectField>
            </div>
            <div>
              <label htmlFor="exam-filter-semester" className="block text-xs font-medium mb-1">
                {t('common.semester')}
              </label>
              <SelectField
                id="exam-filter-semester"
                value={selectedSemester}
                onChange={(e) => {
                  setSelectedSemester(e.target.value as 'all' | '1' | '2');
                  setSelectedModuleFilter('');
                }}
              >
                <option value="all">{t('common.allSemesters')}</option>
                <option value="1">{t('common.semester')} 1</option>
                <option value="2">{t('common.semester')} 2</option>
              </SelectField>
            </div>
            <div>
              <label htmlFor="exam-filter-university" className="block text-xs font-medium mb-1">
                {t('common.universityLabel')}
              </label>
              <SelectField
                id="exam-filter-university"
                value={selectedUniversityId}
                onChange={(e) => {
                  setSelectedUniversityId(e.target.value);
                  setSelectedModuleFilter('');
                }}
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
              <label htmlFor="exam-filter-univ-scope" className="block text-xs font-medium mb-1">
                {t('auth.university')}
              </label>
              <SelectField
                id="exam-filter-univ-scope"
                value={universityScope}
                disabled={!selectedUniversityId}
                onChange={(e) => {
                  setUniversityScope(e.target.value as 'compatible' | 'specific');
                  setSelectedModuleFilter('');
                }}
              >
                <option value="compatible">{t('common.universityScopeCompatible')}</option>
                <option value="specific">{t('common.universityScopeSpecific')}</option>
              </SelectField>
            </div>
            <div>
              <label htmlFor="exam-filter-module" className="block text-xs font-medium mb-1">
                {t('practice.filterModule')}
              </label>
              <SelectField
                id="exam-filter-module"
                value={selectedModuleFilter}
                onChange={(e) => setSelectedModuleFilter(e.target.value)}
              >
                <option value="">{t('practice.filterAllModules')}</option>
                {filteredModules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.code} — {locale === 'ar' ? m.titleAr : m.titleFr}
                  </option>
                ))}
              </SelectField>
            </div>
          </div>

          {/* 1. Fixed Exam Papers */}
          <section className="space-y-4">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <FileText className="w-5 h-5 text-[var(--ph-primary)]" />
                <span>{t('exams.fixedPapersTitle')}</span>
              </h2>
              <p className="text-sm text-[var(--ph-text-muted)]">{t('exams.fixedPapersDesc')}</p>
            </div>

            {loading ? (
              <p className="text-sm text-[var(--ph-text-muted)]">{t('common.loading')}</p>
            ) : filteredExamSets.length === 0 ? (
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                {t('exams.noFixedPapers')}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredExamSets.map((item) => (
                  <article
                    key={item.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {item.moduleCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {t('common.year')} {item.studyYear}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {formatModuleSemesterLabel(item, t)}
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
                      </div>
                      <h3 className="text-base font-semibold">
                        {locale === 'ar' ? item.titleAr : item.titleFr}
                      </h3>
                      <div className="text-xs text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2 font-mono-tabular">
                        <span>
                          {item.questionCount} {t('exams.questionsUnit')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {item.durationMinutes} {t('exams.minutesUnit')}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans">
                          {item.scoringMode === 'partial'
                            ? t('practice.partialBadge')
                            : t('practice.strictBadge')}
                        </span>
                      </div>
                    </div>

                    <div className="flex justify-end pt-2 border-t border-[var(--ph-border)]">
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => setBriefingSpec({ kind: 'fixed', examSet: item })}
                      >
                        <span>{t('exams.openBriefing')}</span>
                        <NextIcon className="w-4 h-4" />
                      </Button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>

          {/* 2. Saved Random Exam Templates */}
          {filteredTemplates.length > 0 ? (
            <section className="space-y-4">
              <div className="space-y-1">
                <h2 className="text-lg font-semibold flex items-center gap-2">
                  <Shuffle className="w-5 h-5 text-[var(--ph-primary)]" />
                  <span>{t('exams.templatesTitle')}</span>
                </h2>
                <p className="text-sm text-[var(--ph-text-muted)]">{t('exams.templatesDesc')}</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {filteredTemplates.map((tpl) => {
                  const hasEnough = tpl.availablePublishedCount >= tpl.questionCount;
                  return (
                    <article
                      key={tpl.id}
                      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-2">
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
                        </div>
                        <h3 className="text-base font-semibold">
                          {locale === 'ar' ? tpl.titleAr : tpl.titleFr}
                        </h3>
                        <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                          {t('exams.easyLabel')}: {tpl.difficultyDistribution.easy}% ·{' '}
                          {t('exams.mediumLabel')}: {tpl.difficultyDistribution.medium}% ·{' '}
                          {t('exams.hardLabel')}: {tpl.difficultyDistribution.hard}%
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--ph-border)]">
                        {!hasEnough ? (
                          <span className="text-xs text-[var(--ph-danger)]">
                            {t('exams.insufficientPool', {
                              available: tpl.availablePublishedCount,
                              requested: tpl.questionCount,
                            })}
                          </span>
                        ) : (
                          <span className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                            {tpl.availablePublishedCount} {t('exams.questionsUnit')}
                          </span>
                        )}
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!hasEnough}
                          onClick={() => setBriefingSpec({ kind: 'template', template: tpl })}
                        >
                          <span>{t('exams.openBriefing')}</span>
                          <NextIcon className="w-4 h-4" />
                        </Button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          ) : null}

          {/* 3. Custom Random Exam Generator */}
          <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold flex items-center gap-2">
                <SlidersHorizontal className="w-5 h-5 text-[var(--ph-primary)]" />
                <span>{t('exams.customGeneratorTitle')}</span>
              </h2>
              <p className="text-sm text-[var(--ph-text-muted)]">
                {t('exams.customGeneratorDesc')}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              <div>
                <label htmlFor="gen-module" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="gen-module"
                  value={genModuleId}
                  disabled={filteredModules.length === 0}
                  onChange={(e) => {
                    setGenModuleId(e.target.value);
                    setGenChapterId('');
                  }}
                >
                  {filteredModules.length === 0 ? (
                    <option value="">{t('common.noResults')}</option>
                  ) : (
                    filteredModules.map((m) => (
                      <option key={m.id} value={m.id}>
                        Y{m.studyYear} · {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                      </option>
                    ))
                  )}
                </SelectField>
              </div>

              <div>
                <label htmlFor="gen-chapter" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="gen-chapter"
                  value={genChapterId}
                  disabled={!genModuleId}
                  onChange={(e) => setGenChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {genChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>

              <div>
                <label htmlFor="gen-type" className="block text-xs font-medium mb-1">
                  {t('practice.filterType')}
                </label>
                <SelectField
                  id="gen-type"
                  value={genType}
                  onChange={(e) => setGenType(e.target.value as QuestionFormatFilter)}
                >
                  <option value="all">{t('practice.filterTypeAllFormats')}</option>
                  <option value="QCM_QCS">{t('practice.filterTypeQcmQcs')}</option>
                  <option value="QCS">QCS</option>
                  <option value="QCM">QCM</option>
                  <option value="QROC">QROC</option>
                </SelectField>
              </div>

              <div>
                <label htmlFor="gen-count" className="block text-xs font-medium mb-1">
                  {t('exams.questionCountLabel')}
                </label>
                <Input
                  id="gen-count"
                  type="number"
                  min={1}
                  max={150}
                  value={genQuestionCount}
                  onChange={(e) => setGenQuestionCount(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="gen-duration" className="block text-xs font-medium mb-1">
                  {t('exams.durationLabel')}
                </label>
                <Input
                  id="gen-duration"
                  type="number"
                  min={1}
                  max={360}
                  value={genDuration}
                  onChange={(e) => setGenDuration(e.target.value)}
                />
              </div>

              <div>
                <label htmlFor="gen-scoring" className="block text-xs font-medium mb-1">
                  {t('admin.scoringModeLabel')}
                </label>
                <SelectField
                  id="gen-scoring"
                  value={genScoringMode}
                  onChange={(e) => setGenScoringMode(e.target.value as ScoringMode)}
                >
                  <option value="strict">{t('admin.scoringStrictOption')}</option>
                  <option value="partial">{t('admin.scoringPartialOption')}</option>
                </SelectField>
              </div>
            </div>

            <div className="space-y-2">
              <span className="block text-xs font-medium">{t('exams.distributionLabel')}</span>
              <div className="grid grid-cols-3 gap-3 max-w-lg">
                <div>
                  <label htmlFor="gen-easy" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.easyLabel')}
                  </label>
                  <Input
                    id="gen-easy"
                    type="number"
                    min={0}
                    max={100}
                    value={genEasyPct}
                    onChange={(e) => setGenEasyPct(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="gen-medium" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.mediumLabel')}
                  </label>
                  <Input
                    id="gen-medium"
                    type="number"
                    min={0}
                    max={100}
                    value={genMediumPct}
                    onChange={(e) => setGenMediumPct(e.target.value)}
                  />
                </div>
                <div>
                  <label htmlFor="gen-hard" className="block text-xs text-[var(--ph-text-muted)] mb-1">
                    {t('exams.hardLabel')}
                  </label>
                  <Input
                    id="gen-hard"
                    type="number"
                    min={0}
                    max={100}
                    value={genHardPct}
                    onChange={(e) => setGenHardPct(e.target.value)}
                  />
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3.5">
              <label
                htmlFor="gen-include-sans-corrige"
                className="flex items-start gap-3 cursor-pointer"
              >
                <input
                  id="gen-include-sans-corrige"
                  data-testid="exam-include-sans-corrige"
                  type="checkbox"
                  checked={genIncludeSansCorrige}
                  onChange={(e) => setGenIncludeSansCorrige(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-[var(--ph-border-strong)] text-[var(--ph-primary)] focus:ring-[var(--ph-primary)]"
                />
                <span className="space-y-0.5">
                  <span className="block text-xs font-semibold text-[var(--ph-text)]">
                    {t('exams.includeSansCorrigeLabel')}
                  </span>
                  <span className="block text-xs text-[var(--ph-text-muted)]">
                    {t('exams.includeSansCorrigeHint')}
                  </span>
                </span>
              </label>
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-[var(--ph-border)]">
              <div className="text-xs">
                {loadingPreview ? (
                  <span className="text-[var(--ph-text-muted)]">{t('common.loading')}</span>
                ) : poolPreview ? (
                  insufficientCustomPool ? (
                    <span className="text-[var(--ph-danger)] font-medium">
                      {t('exams.insufficientPool', {
                        available: poolPreview.totalMatching,
                        requested: requestedGenCount,
                      })}
                    </span>
                  ) : (
                    <span className="text-[var(--ph-text-muted)] font-mono-tabular">
                      {t('exams.poolSummary', {
                        total: poolPreview.totalMatching,
                        easy: poolPreview.easyCount,
                        medium: poolPreview.mediumCount,
                        hard: poolPreview.hardCount,
                      })}
                    </span>
                  )
                ) : null}
              </div>

              <Button
                variant="primary"
                disabled={!genModule || !poolPreview || insufficientCustomPool || requestedGenCount <= 0}
                onClick={openCustomBriefing}
              >
                <span>{t('exams.openBriefing')}</span>
                <NextIcon className="w-4 h-4" />
              </Button>
            </div>
          </section>
        </TabsContent>

        {/* History Tab */}
        <TabsContent value="history" className="mt-6 space-y-4">
          {historyList.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('exams.historyEmpty')}
            </div>
          ) : (
            <div className="space-y-3">
              {historyList.map((attempt) => (
                <div
                  key={attempt.id}
                  className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1">
                    <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2 font-mono-tabular">
                      {attempt.moduleCode ? (
                        <>
                          <span className="font-semibold text-[var(--ph-primary)]">
                            {attempt.moduleCode}
                          </span>
                          <span aria-hidden="true">·</span>
                        </>
                      ) : null}
                      <span>
                        {attempt.status === 'in_progress'
                          ? t('practice.statusInProgress')
                          : attempt.status === 'expired'
                            ? t('exams.resultsStatusExpired')
                            : t('exams.resultsStatusSubmitted')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {attempt.answeredCount}/{attempt.totalQuestions}
                      </span>
                      {attempt.scorePercent !== null ? (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-semibold text-[var(--ph-text)]">
                            {formatScore(attempt.earnedPoints)}/{attempt.totalQuestions} (
                            {formatRoundedPercent(attempt.scorePercent)}%)
                          </span>
                        </>
                      ) : null}
                    </div>
                    <h3 className="text-base font-semibold">
                      {locale === 'ar' ? attempt.titleAr : attempt.titleFr}
                    </h3>
                  </div>

                  <Button
                    variant={attempt.status === 'in_progress' ? 'primary' : 'outline'}
                    size="sm"
                    onClick={() => handleViewAttemptResult(attempt.id)}
                  >
                    <History className="w-3.5 h-3.5" />
                    <span>
                      {attempt.status === 'in_progress'
                        ? t('exams.resumeExamBtn')
                        : t('exams.viewResults')}
                    </span>
                  </Button>
                </div>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      <QuickReportDialog
        target={reportQuestionTarget}
        onClose={() => setReportQuestionTarget(null)}
        onSubmitted={(notice) => setReportNotice(notice)}
        onError={(msg) => setErrorMsg(msg)}
      />
    </div>
  );
}
