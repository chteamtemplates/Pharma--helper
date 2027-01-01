import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BookOpen,
  Bookmark,
  Check,
  CheckCircle2,
  Clock,
  Flag,
  History,
  Layers,
  Lightbulb,
  MessageSquare,
  Play,
  RefreshCw,
  RotateCcw,
  Sparkles,
  StickyNote,
  X,
  XCircle,
} from 'lucide-react';
import { Button } from './ui/button';
import { SelectField, TextArea } from './ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';
import { useI18n } from '../i18n/I18nContext';
import {
  apiFetch,
  ApiClientError,
  type AiChatMessage,
  type AiSolveResponse,
  type ModuleItem,
  type OptionLabel,
  type PracticeAttemptDetail,
  type PracticeAttemptSummary,
  type PracticeCorrigeFilter,
  type QrocRevealResponse,
  type QrocSelfGradeScore,
  type QuestionFormatFilter,
  type StudentQuestionItem,
  type SubmitAnswerResponse,
  type UniversityItem,
} from '../lib/api';
import {
  filterStudentFacingCurriculumNote,
  flattenModuleChapters,
  getModuleDisplayTitle,
  matchesModuleSemesterFilter,
} from '../lib/curriculumDisplay';
import {
  extractErrorQuestionIds,
  formatSessionDuration,
} from '../lib/mathMarkdownNormalizer';
import { formatCleanQuestionExplanation } from '../lib/questionDiagramHelpers';
import { detectTextDirection } from '../lib/bidi';
import { QuestionDiagramViewer } from './QuestionDiagramViewer';
import { QuickReportDialog } from './QuickReportDialog';
import { QuestionAiTutorPanel } from './QuestionAiTutorPanel';
import {
  normalizeUploadedImageFile,
  QrocStudentAnswerTools,
} from './QrocStudentAnswerTools';
import { AiFollowUpChatDrawer, CourseReferenceDrawer } from './PracticeDrawers';
import { RichMathText } from './RichMathText';

interface PracticeWorkspaceProps {
  defaultYear: number;
  userUniversityId?: string | null;
  universities?: UniversityItem[];
  modules: ModuleItem[];
  pendingRetryRequest?: { questionIds: string[]; nonce: number } | null;
  onRetryConsumed?: () => void;
  pendingTargetFilter?: {
    studyYear: number;
    moduleId: string;
    chapterId: string | null;
    filter: 'all' | 'incorrect';
    nonce: number;
  } | null;
  onTargetFilterConsumed?: () => void;
  onOpenAnalytics?: () => void;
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

export function PracticeWorkspace({
  defaultYear,
  userUniversityId = null,
  universities = [],
  modules,
  pendingRetryRequest,
  onRetryConsumed,
  pendingTargetFilter,
  onTargetFilterConsumed,
  onOpenAnalytics,
}: PracticeWorkspaceProps) {
  const { locale, dir, t } = useI18n();
  const NextIcon = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  const [tab, setTab] = useState<'session' | 'history' | 'bookmarks'>('session');

  // Filters
  const [selectedYear, setSelectedYear] = useState<string>(String(defaultYear));
  const [selectedSemester, setSelectedSemester] = useState<'all' | '1' | '2'>('all');
  const [selectedUniversityId, setSelectedUniversityId] = useState<string>(
    userUniversityId ?? ''
  );
  const [universityScope, setUniversityScope] = useState<'compatible' | 'specific'>('compatible');
  const [selectedModuleId, setSelectedModuleId] = useState<string>('');
  const [selectedChapterId, setSelectedChapterId] = useState<string>('');
  const [selectedType, setSelectedType] = useState<QuestionFormatFilter>('all');
  const [selectedDifficulty, setSelectedDifficulty] = useState<string>('');
  const [poolFilter, setPoolFilter] = useState<'all' | 'unseen' | 'incorrect' | 'bookmarked'>('all');
  const [corrigeFilter, setCorrigeFilter] = useState<PracticeCorrigeFilter>('all');
  const [sessionLimit, setSessionLimit] = useState<string>('10');

  const [poolCount, setPoolCount] = useState<number>(0);
  const [loadingPool, setLoadingPool] = useState(false);

  // Active Attempt Runner state
  const [activeAttempt, setActiveAttempt] = useState<PracticeAttemptDetail | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [draftSelection, setDraftSelection] = useState<OptionLabel[]>([]);
  const [draftQrocAnswer, setDraftQrocAnswer] = useState('');
  const [draftQrocImageMap, setDraftQrocImageMap] = useState<Record<string, string | null>>({});
  const [paperModeActiveMap, setPaperModeActiveMap] = useState<Record<string, boolean>>({});
  const [qrocRevealMap, setQrocRevealMap] = useState<Record<string, QrocRevealResponse>>({});
  const [revealingQroc, setRevealingQroc] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Focus Mode drawers, quick actions & timer
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [courseDrawerOpen, setCourseDrawerOpen] = useState(false);
  const [chatDrawerOpen, setChatDrawerOpen] = useState(false);
  const [chatMessagesByQuestion, setChatMessagesByQuestion] = useState<
    Record<string, AiChatMessage[]>
  >({});
  const [hintOpen, setHintOpen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');
  const [savingNote, setSavingNote] = useState(false);
  const [noteSavedNotice, setNoteSavedNotice] = useState(false);
  const [aiSolveTriggerNonce, setAiSolveTriggerNonce] = useState(0);

  const qrocTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const aiPanelScrollRef = useRef<HTMLDivElement | null>(null);

  // Lists: History, Bookmarks, Incorrect
  const [historyList, setHistoryList] = useState<PracticeAttemptSummary[]>([]);
  const [reviewedAttempt, setReviewedAttempt] = useState<PracticeAttemptDetail | null>(null);
  const [bookmarkedItems, setBookmarkedItems] = useState<
    Array<{ question: StudentQuestionItem; note: string; bookmarkedAt: string }>
  >([]);
  const [incorrectItems, setIncorrectItems] = useState<
    Array<{
      question: StudentQuestionItem;
      mistakeStatus: 'open' | 'learning';
      consecutiveCorrect: number;
      lastMissedAt: string;
    }>
  >([]);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdCardQuestionIds, setCreatedCardQuestionIds] = useState<Record<string, boolean>>({});
  const [reportQuestionTarget, setReportQuestionTarget] = useState<StudentQuestionItem | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  const currentItem = activeAttempt?.items[currentIndex] ?? null;
  const sessionCompleted = activeAttempt?.attempt.status === 'submitted';
  const isFocusMode = tab === 'session' && Boolean(activeAttempt) && !sessionCompleted;

  // Live session elapsed timer (stops once completed)
  useEffect(() => {
    if (!activeAttempt || sessionCompleted) return;
    const interval = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);
    return () => window.clearInterval(interval);
  }, [activeAttempt, sessionCompleted]);

  // Sync per-question quick actions state when active question changes
  useEffect(() => {
    setHintOpen(false);
    setNoteOpen(false);
    setNoteSavedNotice(false);
    if (currentItem) {
      const existingBmk = bookmarkedItems.find((b) => b.question.id === currentItem.question.id);
      setNoteDraft(existingBmk?.note ?? '');
    } else {
      setNoteDraft('');
    }
  }, [currentItem?.question.id, bookmarkedItems]);

  const availableModules = useMemo(() => {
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

  const availableChapters = useMemo(() => {
    if (!selectedModuleId) return [];
    const mod = modules.find((m) => m.id === selectedModuleId);
    return flattenModuleChapters(mod, locale);
  }, [modules, selectedModuleId, locale]);

  useEffect(() => {
    setSelectedUniversityId(userUniversityId ?? '');
    setSelectedModuleId('');
    setSelectedChapterId('');
  }, [userUniversityId]);

  const refreshPoolCount = useCallback(async () => {
    setLoadingPool(true);
    try {
      const params = new URLSearchParams();
      if (selectedYear !== 'all') params.set('year', selectedYear);
      if (selectedSemester !== 'all') params.set('semester', selectedSemester);
      if (selectedUniversityId) {
        params.set('universityId', selectedUniversityId);
        params.set('universityScope', universityScope);
      }
      if (selectedModuleId) params.set('moduleId', selectedModuleId);
      if (selectedChapterId) params.set('chapterId', selectedChapterId);
      if (selectedType !== 'all') params.set('type', selectedType);
      if (selectedDifficulty) params.set('difficulty', selectedDifficulty);
      params.set('filter', poolFilter);
      if (corrigeFilter !== 'all') params.set('corrigeFilter', corrigeFilter);
      params.set('limit', sessionLimit);

      const res = await apiFetch<{ totalMatching: number }>(
        `/api/practice/questions?${params.toString()}`
      );
      setPoolCount(res.totalMatching);
    } catch {
      setPoolCount(0);
    } finally {
      setLoadingPool(false);
    }
  }, [
    selectedYear,
    selectedSemester,
    selectedUniversityId,
    universityScope,
    selectedModuleId,
    selectedChapterId,
    selectedType,
    selectedDifficulty,
    poolFilter,
    corrigeFilter,
    sessionLimit,
  ]);

  const refreshLists = useCallback(async () => {
    try {
      const [histRes, bmkRes, incRes] = await Promise.all([
        apiFetch<{ attempts: PracticeAttemptSummary[] }>('/api/practice/attempts'),
        apiFetch<{
          items: Array<{ question: StudentQuestionItem; note: string; bookmarkedAt: string }>;
        }>('/api/bookmarks'),
        apiFetch<{
          items: Array<{
            question: StudentQuestionItem;
            mistakeStatus: 'open' | 'learning';
            consecutiveCorrect: number;
            lastMissedAt: string;
          }>;
        }>('/api/practice/incorrect'),
      ]);
      setHistoryList(histRes.attempts);
      setBookmarkedItems(bmkRes.items);
      setIncorrectItems(incRes.items);
    } catch {
      // ignore initial background fetch issues
    }
  }, []);

  useEffect(() => {
    void refreshPoolCount();
  }, [refreshPoolCount]);

  useEffect(() => {
    void refreshLists();
  }, [refreshLists]);

  function handleYearChange(val: string) {
    setSelectedYear(val);
    setSelectedModuleId('');
    setSelectedChapterId('');
  }

  function handleModuleChange(val: string) {
    setSelectedModuleId(val);
    setSelectedChapterId('');
  }

  async function startSession(override?: {
    filter?: 'all' | 'unseen' | 'incorrect' | 'bookmarked';
    questionIds?: string[];
  }) {
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        questionType: selectedType,
        filter: override?.filter ?? poolFilter,
        corrigeFilter,
        limit: override?.questionIds
          ? Math.min(50, Math.max(1, override.questionIds.length))
          : Number(sessionLimit) || 10,
      };
      if (override?.questionIds) {
        payload.questionIds = override.questionIds;
      } else {
        if (selectedYear !== 'all') payload.studyYear = Number(selectedYear);
        if (selectedSemester !== 'all') payload.semester = Number(selectedSemester);
        if (selectedUniversityId) {
          payload.universityId = selectedUniversityId;
          payload.universityScope = universityScope;
        }
        if (selectedModuleId) payload.moduleId = selectedModuleId;
        if (selectedChapterId) payload.chapterId = selectedChapterId;
        if (selectedDifficulty) payload.difficulty = Number(selectedDifficulty);
      }

      const detail = await apiFetch<PracticeAttemptDetail>('/api/practice/attempts', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      setActiveAttempt(detail);
      setCurrentIndex(0);
      setDraftSelection([]);
      setDraftQrocAnswer('');
      setDraftQrocImageMap({});
      setPaperModeActiveMap({});
      setQrocRevealMap({});
      setElapsedSeconds(0);
      setCourseDrawerOpen(false);
      setChatDrawerOpen(false);
      setTab('session');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to start practice');
    } finally {
      setSubmitting(false);
    }
  }

  const lastConsumedRetryNonceRef = React.useRef<number | null>(null);
  useEffect(() => {
    if (
      !pendingRetryRequest ||
      pendingRetryRequest.questionIds.length === 0 ||
      lastConsumedRetryNonceRef.current === pendingRetryRequest.nonce
    ) {
      return;
    }
    lastConsumedRetryNonceRef.current = pendingRetryRequest.nonce;
    void (async () => {
      setErrorMsg(null);
      setSubmitting(true);
      try {
        const detail = await apiFetch<PracticeAttemptDetail>('/api/practice/attempts', {
          method: 'POST',
          body: JSON.stringify({
            questionIds: pendingRetryRequest.questionIds,
            filter: 'all',
            limit: Math.min(50, pendingRetryRequest.questionIds.length),
          }),
        });
        setActiveAttempt(detail);
        setReviewedAttempt(null);
        setCurrentIndex(0);
        setDraftSelection([]);
        setDraftQrocAnswer('');
        setDraftQrocImageMap({});
        setPaperModeActiveMap({});
        setQrocRevealMap({});
        setElapsedSeconds(0);
        setTab('session');
      } catch (err) {
        setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to start practice');
      } finally {
        setSubmitting(false);
        onRetryConsumed?.();
      }
    })();
  }, [pendingRetryRequest, onRetryConsumed]);

  const lastConsumedTargetNonceRef = React.useRef<number | null>(null);
  useEffect(() => {
    if (
      !pendingTargetFilter ||
      lastConsumedTargetNonceRef.current === pendingTargetFilter.nonce
    ) {
      return;
    }
    lastConsumedTargetNonceRef.current = pendingTargetFilter.nonce;
    setActiveAttempt(null);
    setReviewedAttempt(null);
    setSelectedYear(String(pendingTargetFilter.studyYear));
    setSelectedSemester('all');
    setUniversityScope('compatible');
    setSelectedModuleId(pendingTargetFilter.moduleId);
    setSelectedChapterId(pendingTargetFilter.chapterId ?? '');
    setPoolFilter(pendingTargetFilter.filter);
    setTab('session');
    onTargetFilterConsumed?.();
  }, [pendingTargetFilter, onTargetFilterConsumed]);

  function navigateToQuestionIndex(nextIdx: number) {
    if (!activeAttempt) return;
    const bounded = Math.max(0, Math.min(activeAttempt.items.length - 1, nextIdx));
    const targetItem = activeAttempt.items[bounded];
    setCurrentIndex(bounded);
    setDraftSelection(targetItem?.selectedLabels ?? []);
    setDraftQrocAnswer(targetItem?.studentAnswerText ?? '');
  }

  async function handleRevealQroc() {
    if (!activeAttempt || revealingQroc) return;
    const item = activeAttempt.items[currentIndex];
    if (!item || item.question.questionType !== 'QROC' || item.answeredAt) return;
    if (qrocRevealMap[item.id]) return;

    setErrorMsg(null);
    setRevealingQroc(true);
    try {
      const reveal = await apiFetch<QrocRevealResponse>(
        `/api/practice/attempts/${activeAttempt.attempt.id}/qroc-reveal`,
        {
          method: 'POST',
          body: JSON.stringify({ questionId: item.question.id }),
        }
      );
      setQrocRevealMap((prev) => ({ ...prev, [item.id]: reveal }));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to reveal model answer');
    } finally {
      setRevealingQroc(false);
    }
  }

  function handleActivatePaperMode() {
    if (!currentItem || currentItem.answeredAt) return;
    setPaperModeActiveMap((prev) => ({ ...prev, [currentItem.question.id]: true }));
    if (currentItem.question.hasOfficialCorrige === false) {
      setAiSolveTriggerNonce((n) => n + 1);
      window.setTimeout(() => {
        aiPanelScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }, 60);
    } else {
      void handleRevealQroc();
    }
  }

  async function handleQrocPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    if (!currentItem || currentItem.answeredAt || submitting) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const clipItem = items[i];
      if (clipItem && clipItem.kind === 'file' && clipItem.type.startsWith('image/')) {
        const file = clipItem.getAsFile();
        if (file) {
          e.preventDefault();
          try {
            const normalized = await normalizeUploadedImageFile(file);
            setDraftQrocImageMap((prev) => ({
              ...prev,
              [currentItem.question.id]: normalized,
            }));
          } catch {
            // ignore unparseable clipboard image
          }
          break;
        }
      }
    }
  }

  async function handleSubmitQrocSelfGrade(selfGradeScore: QrocSelfGradeScore) {
    if (!activeAttempt || submitting) return;
    const item = activeAttempt.items[currentIndex];
    if (!item || item.question.questionType !== 'QROC' || item.answeredAt) return;

    const effectiveText =
      draftQrocAnswer.trim() ||
      (paperModeActiveMap[item.question.id] ? t('practice.paperModeSubmittedLabel') : '') ||
      (draftQrocImageMap[item.question.id] ? t('practice.imageSubmittedLabel') : '');

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<SubmitAnswerResponse>(
        `/api/practice/attempts/${activeAttempt.attempt.id}/answer`,
        {
          method: 'POST',
          body: JSON.stringify({
            questionId: item.question.id,
            studentAnswerText: effectiveText,
            selfGradeScore,
          }),
        }
      );

      setActiveAttempt((prev) => {
        if (!prev) return null;
        const updatedItems = prev.items.map((existingItem) =>
          existingItem.id === res.itemId
            ? {
                ...existingItem,
                selectedLabels: res.selectedLabels,
                studentAnswerText: res.studentAnswerText ?? effectiveText,
                selfGradeScore: res.selfGradeScore ?? selfGradeScore,
                answeredAt: new Date().toISOString(),
                isCorrect: res.isCorrect,
                earnedScore: res.earnedScore,
                correctLabels: res.correctLabels,
                modelAnswer: res.modelAnswer,
                keywords: res.keywords,
                explanation: res.explanation,
              }
            : existingItem
        );
        return {
          attempt: res.attempt,
          items: updatedItems,
        };
      });

      void refreshLists();
      void refreshPoolCount();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Answer submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleSubmitAnswer() {
    if (!activeAttempt) return;
    const item = activeAttempt.items[currentIndex];
    if (!item || item.answeredAt) return;
    if (draftSelection.length === 0) return;

    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await apiFetch<SubmitAnswerResponse>(
        `/api/practice/attempts/${activeAttempt.attempt.id}/answer`,
        {
          method: 'POST',
          body: JSON.stringify({
            questionId: item.question.id,
            selectedLabels: draftSelection,
          }),
        }
      );

      setActiveAttempt((prev) => {
        if (!prev) return null;
        const updatedItems = prev.items.map((existingItem) =>
          existingItem.id === res.itemId
            ? {
                ...existingItem,
                selectedLabels: res.selectedLabels,
                answeredAt: new Date().toISOString(),
                isCorrect: res.isCorrect,
                earnedScore: res.earnedScore,
                correctLabels: res.correctLabels,
                explanation: res.explanation,
              }
            : existingItem
        );
        return {
          attempt: res.attempt,
          items: updatedItems,
        };
      });

      void refreshLists();
      void refreshPoolCount();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Answer submission failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleFinishEarly() {
    if (!activeAttempt) return;
    if (activeAttempt.attempt.answeredCount === 0) {
      setActiveAttempt(null);
      setDraftSelection([]);
      setDraftQrocAnswer('');
      setQrocRevealMap({});
      setCourseDrawerOpen(false);
      setChatDrawerOpen(false);
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ attempt: PracticeAttemptSummary }>(
        `/api/practice/attempts/${activeAttempt.attempt.id}/finish`,
        { method: 'POST' }
      );
      setActiveAttempt((prev) => (prev ? { ...prev, attempt: res.attempt } : null));
      setCourseDrawerOpen(false);
      setChatDrawerOpen(false);
      void refreshLists();
      void refreshPoolCount();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to finish session');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleToggleBookmark(question: StudentQuestionItem) {
    setErrorMsg(null);
    try {
      if (question.isBookmarked) {
        await apiFetch(`/api/bookmarks/${question.id}`, { method: 'DELETE' });
      } else {
        await apiFetch('/api/bookmarks', {
          method: 'POST',
          body: JSON.stringify({ questionId: question.id, note: noteDraft.trim() || undefined }),
        });
      }

      const nextState = !question.isBookmarked;
      setActiveAttempt((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.question.id === question.id
                  ? { ...it, question: { ...it.question, isBookmarked: nextState } }
                  : it
              ),
            }
          : null
      );
      setReviewedAttempt((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.question.id === question.id
                  ? { ...it, question: { ...it.question, isBookmarked: nextState } }
                  : it
              ),
            }
          : null
      );
      void refreshLists();
      void refreshPoolCount();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Bookmark update failed');
    }
  }

  async function handleSavePersonalNote(question: StudentQuestionItem) {
    setSavingNote(true);
    setNoteSavedNotice(false);
    setErrorMsg(null);
    try {
      await apiFetch('/api/bookmarks', {
        method: 'POST',
        body: JSON.stringify({
          questionId: question.id,
          note: noteDraft.trim(),
        }),
      });
      setActiveAttempt((prev) =>
        prev
          ? {
              ...prev,
              items: prev.items.map((it) =>
                it.question.id === question.id
                  ? { ...it, question: { ...it.question, isBookmarked: true } }
                  : it
              ),
            }
          : null
      );
      setNoteSavedNotice(true);
      void refreshLists();
      window.setTimeout(() => setNoteSavedNotice(false), 2500);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to save note');
    } finally {
      setSavingNote(false);
    }
  }

  async function handleCreateFlashcardFromQuestion(questionId: string) {
    if (createdCardQuestionIds[questionId]) return;
    setErrorMsg(null);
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

  function openReportDialog(question: StudentQuestionItem) {
    setReportQuestionTarget(question);
    setReportNotice(null);
  }

  async function openHistoryAttempt(attemptId: string, resume: boolean) {
    setErrorMsg(null);
    try {
      const detail = await apiFetch<PracticeAttemptDetail>(`/api/practice/attempts/${attemptId}`);
      if (resume && detail.attempt.status === 'in_progress') {
        const firstUnanswered = detail.items.findIndex((i) => !i.answeredAt);
        const startIdx = firstUnanswered >= 0 ? firstUnanswered : 0;
        setActiveAttempt(detail);
        setCurrentIndex(startIdx);
        setDraftSelection(detail.items[startIdx]?.selectedLabels ?? []);
        setDraftQrocAnswer(detail.items[startIdx]?.studentAnswerText ?? '');
        setQrocRevealMap({});
        setElapsedSeconds(0);
        setTab('session');
      } else {
        setReviewedAttempt(detail);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load attempt');
    }
  }

  function handleOptionToggle(
    label: OptionLabel,
    questionType: 'QCS' | 'QCM' | 'QROC',
    locked: boolean
  ) {
    if (locked || questionType === 'QROC') return;
    if (questionType === 'QCS') {
      setDraftSelection([label]);
    } else {
      setDraftSelection((prev) =>
        prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]
      );
    }
  }

  const activeModuleItem = useMemo(() => {
    if (!currentItem) return null;
    return modules.find((m) => m.id === currentItem.question.moduleId) ?? null;
  }, [currentItem, modules]);

  const activeChapterHint = useMemo(() => {
    if (!currentItem || !activeModuleItem) return null;
    const flat = flattenModuleChapters(activeModuleItem, locale);
    return flat.find((c) => c.id === currentItem.question.chapterId) ?? null;
  }, [activeModuleItem, currentItem, locale]);

  // Sticky Bottom Action Bar contextual primary action
  function handleStickyPrimaryAction() {
    if (!activeAttempt || !currentItem || submitting) return;
    if (currentItem.answeredAt) {
      if (currentIndex + 1 < activeAttempt.items.length) {
        navigateToQuestionIndex(currentIndex + 1);
      } else {
        void handleFinishEarly();
      }
      return;
    }

    if (currentItem.question.questionType !== 'QROC') {
      if (draftSelection.length > 0) {
        void handleSubmitAnswer();
      }
      return;
    }

    if (currentItem.question.hasOfficialCorrige === false) {
      setAiSolveTriggerNonce((n) => n + 1);
      aiPanelScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    if (!qrocRevealMap[currentItem.id]) {
      void handleRevealQroc();
    } else {
      aiPanelScrollRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  const stickyPrimaryDisabled = (() => {
    if (!currentItem || submitting || revealingQroc) return true;
    if (currentItem.answeredAt) return false;
    if (currentItem.question.questionType !== 'QROC') {
      return draftSelection.length === 0;
    }
    return false;
  })();

  const stickyPrimaryLabel = (() => {
    if (!currentItem) return t('practice.submitAnswer');
    if (currentItem.answeredAt) {
      return currentIndex + 1 < (activeAttempt?.items.length ?? 0)
        ? t('practice.nextQuestion')
        : t('practice.finishSession');
    }
    if (currentItem.question.questionType !== 'QROC') {
      return submitting ? t('common.loading') : t('practice.verifyActionBtn');
    }
    if (currentItem.question.hasOfficialCorrige === false) {
      return currentItem.question.aiSolution
        ? t('practice.seeResolutionBtn')
        : t('practice.solveActionBtn');
    }
    return qrocRevealMap[currentItem.id]
      ? t('practice.seeCorrigeBtn')
      : t('practice.verifyActionBtn');
  })();

  // Desktop keyboard shortcuts during active practice (A–E, Enter, S, Esc)
  useEffect(() => {
    if (!activeAttempt || !currentItem || sessionCompleted) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable) {
        return;
      }

      if (e.key === 'Escape') {
        if (courseDrawerOpen) {
          e.preventDefault();
          setCourseDrawerOpen(false);
        } else if (chatDrawerOpen) {
          e.preventDefault();
          setChatDrawerOpen(false);
        }
        return;
      }

      if (courseDrawerOpen || chatDrawerOpen) return;

      const keyUpper = e.key.toUpperCase();
      if (
        ['A', 'B', 'C', 'D', 'E'].includes(keyUpper) &&
        currentItem &&
        currentItem.question.questionType !== 'QROC' &&
        !currentItem.answeredAt &&
        !submitting
      ) {
        const exists = currentItem.question.options.some((o) => o.label === keyUpper);
        if (exists) {
          e.preventDefault();
          handleOptionToggle(
            keyUpper as OptionLabel,
            currentItem.question.questionType,
            false
          );
        }
        return;
      }

      if (e.key === 'Enter' && !stickyPrimaryDisabled) {
        e.preventDefault();
        handleStickyPrimaryAction();
        return;
      }

      if (
        (e.key === 's' || e.key === 'S') &&
        activeAttempt &&
        currentIndex + 1 < activeAttempt.items.length &&
        !submitting
      ) {
        e.preventDefault();
        navigateToQuestionIndex(currentIndex + 1);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  // Error replay set for Completed Recap
  const sessionErrorIds = useMemo(
    () => (activeAttempt ? extractErrorQuestionIds(activeAttempt.items) : []),
    [activeAttempt]
  );

  const sessionErrorItems = useMemo(() => {
    if (!activeAttempt) return [];
    const errSet = new Set(sessionErrorIds);
    return activeAttempt.items.filter((it) => errSet.has(it.question.id));
  }, [activeAttempt, sessionErrorIds]);

  const currentQrocImage = currentItem
    ? draftQrocImageMap[currentItem.question.id] ?? null
    : null;
  const currentPaperModeActive = currentItem
    ? Boolean(paperModeActiveMap[currentItem.question.id])
    : false;

  return (
    <div className={isFocusMode ? 'space-y-4 pb-24' : 'space-y-6'}>
      {/* Hide main workspace title & tabs in Focus Mode */}
      {!isFocusMode ? (
        <div className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6">
          <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
          <div className="relative z-10 space-y-1.5">
            <h1 className="text-2xl font-bold tracking-tight">{t('practice.title')}</h1>
            <p className="text-sm text-[var(--ph-text-muted)]">{t('practice.subtitle')}</p>
          </div>
        </div>
      ) : null}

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

      <Tabs
        value={tab}
        onValueChange={(v) => {
          setReviewedAttempt(null);
          setTab(v as 'session' | 'history' | 'bookmarks');
        }}
      >
        {!isFocusMode ? (
          <TabsList>
            <TabsTrigger value="session">{t('practice.tabPractice')}</TabsTrigger>
            <TabsTrigger value="history">
              {t('practice.tabHistory')} ({historyList.length})
            </TabsTrigger>
            <TabsTrigger value="bookmarks">
              {t('practice.tabBookmarks')} ({bookmarkedItems.length + incorrectItems.length})
            </TabsTrigger>
          </TabsList>
        ) : null}

        {/* TAB 1: PRACTICE SETUP, ACTIVE FOCUS RUNNER, OR RECAP */}
        <TabsContent value="session" className={isFocusMode ? 'mt-0 space-y-4' : 'mt-6 space-y-6'}>
          {!activeAttempt ? (
            /* FILTER CONFIGURATION CARD */
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div>
                  <label htmlFor="prac-year" className="block text-xs font-medium mb-1.5">
                    {t('common.year')}
                  </label>
                  <SelectField
                    id="prac-year"
                    value={selectedYear}
                    onChange={(e) => handleYearChange(e.target.value)}
                  >
                    <option value="all">{t('common.allYears')}</option>
                    {[1, 2, 3, 4, 5, 6].map((y) => (
                      <option key={y} value={String(y)}>
                        {t('auth.yearOption', { year: y })}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-semester" className="block text-xs font-medium mb-1.5">
                    {t('common.semester')}
                  </label>
                  <SelectField
                    id="prac-semester"
                    value={selectedSemester}
                    onChange={(e) => {
                      setSelectedSemester(e.target.value as 'all' | '1' | '2');
                      setSelectedModuleId('');
                      setSelectedChapterId('');
                    }}
                  >
                    <option value="all">{t('common.allSemesters')}</option>
                    <option value="1">{t('common.semester')} 1</option>
                    <option value="2">{t('common.semester')} 2</option>
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-university" className="block text-xs font-medium mb-1.5">
                    {t('common.universityLabel')}
                  </label>
                  <SelectField
                    id="prac-university"
                    value={selectedUniversityId}
                    onChange={(e) => {
                      setSelectedUniversityId(e.target.value);
                      setSelectedModuleId('');
                      setSelectedChapterId('');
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
                  <label htmlFor="prac-univ-scope" className="block text-xs font-medium mb-1.5">
                    {t('auth.university')}
                  </label>
                  <SelectField
                    id="prac-univ-scope"
                    value={universityScope}
                    disabled={!selectedUniversityId}
                    onChange={(e) => {
                      setUniversityScope(e.target.value as 'compatible' | 'specific');
                      setSelectedModuleId('');
                      setSelectedChapterId('');
                    }}
                  >
                    <option value="compatible">{t('common.universityScopeCompatible')}</option>
                    <option value="specific">{t('common.universityScopeSpecific')}</option>
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-module" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterModule')}
                  </label>
                  <SelectField
                    id="prac-module"
                    value={selectedModuleId}
                    onChange={(e) => handleModuleChange(e.target.value)}
                  >
                    <option value="">{t('practice.filterAllModules')}</option>
                    {availableModules.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-chapter" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterChapter')}
                  </label>
                  <SelectField
                    id="prac-chapter"
                    value={selectedChapterId}
                    disabled={!selectedModuleId}
                    onChange={(e) => setSelectedChapterId(e.target.value)}
                  >
                    <option value="">{t('practice.filterAllChapters')}</option>
                    {availableChapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-type" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterType')}
                  </label>
                  <SelectField
                    id="prac-type"
                    value={selectedType}
                    onChange={(e) => setSelectedType(e.target.value as QuestionFormatFilter)}
                  >
                    <option value="all">{t('practice.filterTypeAllFormats')}</option>
                    <option value="QCM_QCS">{t('practice.filterTypeQcmQcs')}</option>
                    <option value="QCM">QCM</option>
                    <option value="QCS">QCS</option>
                    <option value="QROC">QROC</option>
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-diff" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterDifficulty')}
                  </label>
                  <SelectField
                    id="prac-diff"
                    value={selectedDifficulty}
                    onChange={(e) => setSelectedDifficulty(e.target.value)}
                  >
                    <option value="">{t('practice.filterAllDifficulties')}</option>
                    {[1, 2, 3, 4, 5].map((lvl) => (
                      <option key={lvl} value={String(lvl)}>
                        {t('practice.difficultyLabel', { level: lvl })}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-pool" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterPool')}
                  </label>
                  <SelectField
                    id="prac-pool"
                    value={poolFilter}
                    onChange={(e) =>
                      setPoolFilter(
                        e.target.value as 'all' | 'unseen' | 'incorrect' | 'bookmarked'
                      )
                    }
                  >
                    <option value="all">{t('practice.poolAll')}</option>
                    <option value="unseen">{t('practice.poolUnseen')}</option>
                    <option value="incorrect">{t('practice.poolIncorrect')}</option>
                    <option value="bookmarked">{t('practice.poolBookmarked')}</option>
                  </SelectField>
                </div>

                <div>
                  <label htmlFor="prac-corrige" className="block text-xs font-medium mb-1.5">
                    {t('practice.filterCorrige')}
                  </label>
                  <SelectField
                    id="prac-corrige"
                    data-testid="practice-corrige-filter"
                    value={corrigeFilter}
                    onChange={(e) => setCorrigeFilter(e.target.value as PracticeCorrigeFilter)}
                  >
                    <option value="all">{t('practice.corrigeAll')}</option>
                    <option value="official_only">{t('practice.corrigeOfficialOnly')}</option>
                    <option value="sans_corrige_only">{t('practice.corrigeSansCorrigeOnly')}</option>
                  </SelectField>
                </div>
              </div>

              <div className="border-t border-[var(--ph-border)] pt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-4">
                  <div className="flex items-center gap-2">
                    <label htmlFor="prac-limit" className="text-xs font-medium">
                      {t('practice.sessionSize')}
                    </label>
                    <SelectField
                      id="prac-limit"
                      value={sessionLimit}
                      onChange={(e) => setSessionLimit(e.target.value)}
                      className="w-24"
                    >
                      <option value="5">5</option>
                      <option value="10">10</option>
                      <option value="20">20</option>
                      <option value="50">50</option>
                    </SelectField>
                  </div>
                  <span className="text-sm font-medium font-mono-tabular text-[var(--ph-primary)]">
                    {loadingPool
                      ? t('common.loading')
                      : t('practice.matchingCount', { count: poolCount })}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {incorrectItems.length > 0 ? (
                    <Button
                      variant="outline"
                      disabled={submitting}
                      onClick={() =>
                        startSession({
                          filter: 'incorrect',
                          questionIds: incorrectItems.map((i) => i.question.id),
                        })
                      }
                    >
                      <RotateCcw className="w-4 h-4" />
                      <span>
                        {t('practice.retryIncorrectBtn', { count: incorrectItems.length })}
                      </span>
                    </Button>
                  ) : null}

                  {bookmarkedItems.length > 0 ? (
                    <Button
                      variant="outline"
                      disabled={submitting}
                      onClick={() =>
                        startSession({
                          filter: 'bookmarked',
                          questionIds: bookmarkedItems.map((i) => i.question.id),
                        })
                      }
                    >
                      <Bookmark className="w-4 h-4" />
                      <span>
                        {t('practice.practiceBookmarksBtn', { count: bookmarkedItems.length })}
                      </span>
                    </Button>
                  ) : null}

                  <Button
                    disabled={submitting || poolCount === 0}
                    data-testid="practice-start-btn"
                    onClick={() => startSession()}
                  >
                    <Play className="w-4 h-4" />
                    <span>{t('practice.startSession')}</span>
                  </Button>
                </div>
              </div>

              {!loadingPool && poolCount === 0 ? (
                <p className="text-xs text-[var(--ph-text-muted)]">
                  {t('practice.noPublishedQuestions')}
                </p>
              ) : null}
            </div>
          ) : sessionCompleted ? (
            /* COMPLETED SESSION RECAP VIEW */
            <div className="space-y-6" data-testid="practice-session-recap">
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[var(--ph-border)] pb-4">
                  <div className="space-y-1">
                    <p className="text-xs font-mono-tabular font-semibold uppercase tracking-wide text-[var(--ph-primary)]">
                      {t('practice.recapEndBadge')}
                    </p>
                    <h2 className="text-xl font-bold">{t('practice.summaryTitle')}</h2>
                  </div>

                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setActiveAttempt(null);
                      setDraftSelection([]);
                      setDraftQrocAnswer('');
                      setDraftQrocImageMap({});
                      setPaperModeActiveMap({});
                      setQrocRevealMap({});
                      void refreshPoolCount();
                    }}
                  >
                    {t('practice.newSession')}
                  </Button>
                </div>

                {/* Completion bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-xs text-[var(--ph-text-muted)]">
                    <span>{t('practice.summaryCompletion')}</span>
                    <span className="font-mono-tabular font-semibold text-[var(--ph-text)]">
                      {activeAttempt.attempt.answeredCount} / {activeAttempt.attempt.totalQuestions} (
                      {Math.round(
                        (activeAttempt.attempt.answeredCount /
                          Math.max(1, activeAttempt.attempt.totalQuestions)) *
                          100
                      )}
                      %)
                    </span>
                  </div>
                  <progress
                    max={Math.max(1, activeAttempt.attempt.totalQuestions)}
                    value={activeAttempt.attempt.answeredCount}
                    className="block h-2 w-full appearance-none rounded-full overflow-hidden bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:bg-[var(--ph-primary)] [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:bg-[var(--ph-primary)] [&::-moz-progress-bar]:rounded-full"
                  />
                </div>

                {/* Metrics Grid including Durée cumulée */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-lg border border-[var(--ph-border)] p-4">
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('practice.summaryScore')}
                    </p>
                    <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                      {formatScore(activeAttempt.attempt.earnedPoints)} /{' '}
                      {activeAttempt.attempt.answeredCount}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] p-4">
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('practice.summaryAccuracy')}
                    </p>
                    <p className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                      {formatRoundedPercent(activeAttempt.attempt.scorePercent)}%
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] p-4">
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('practice.summaryAnswered')}
                    </p>
                    <p className="mt-1 text-2xl font-bold font-mono-tabular">
                      {activeAttempt.attempt.answeredCount} / {activeAttempt.attempt.totalQuestions}
                    </p>
                  </div>
                  <div className="rounded-lg border border-[var(--ph-border)] p-4">
                    <p className="text-xs text-[var(--ph-text-muted)] flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-[var(--ph-primary)]" />
                      <span>{t('practice.cumulativeDuration')}</span>
                    </p>
                    <p
                      data-testid="recap-cumulative-duration"
                      className="mt-1 text-2xl font-bold font-mono-tabular text-[var(--ph-text)]"
                    >
                      {formatSessionDuration(elapsedSeconds)}
                    </p>
                  </div>
                </div>

                {/* 3 Recap Action CTAs */}
                <div
                  data-testid="practice-recap-actions"
                  className="pt-2 border-t border-[var(--ph-border)] flex flex-wrap items-center gap-2.5"
                >
                  {onOpenAnalytics ? (
                    <Button
                      variant="outline"
                      data-testid="recap-stats-btn"
                      onClick={onOpenAnalytics}
                    >
                      <BarChart3 className="w-4 h-4" />
                      <span>{t('practice.recapStatsBtn')}</span>
                    </Button>
                  ) : null}

                  <Button
                    variant="secondary"
                    disabled={submitting}
                    data-testid="recap-replay-all-btn"
                    onClick={() =>
                      startSession({
                        filter: 'all',
                        questionIds: activeAttempt.items.map((it) => it.question.id),
                      })
                    }
                  >
                    <RefreshCw className="w-4 h-4" />
                    <span>{t('practice.recapReplayQuizBtn')}</span>
                  </Button>

                  <Button
                    variant="primary"
                    disabled={submitting || sessionErrorIds.length === 0}
                    data-testid="recap-replay-errors-btn"
                    onClick={() =>
                      startSession({
                        filter: 'all',
                        questionIds: sessionErrorIds,
                      })
                    }
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>
                      {t('practice.recapReplayErrorsBtn', { count: sessionErrorIds.length })}
                    </span>
                  </Button>
                </div>
              </div>

              {/* Auto-collected Cartes d'erreurs */}
              {sessionErrorItems.length > 0 ? (
                <section className="space-y-3" data-testid="recap-error-cards">
                  <h3 className="text-base font-semibold text-[var(--ph-danger)] flex items-center gap-2">
                    <XCircle className="w-4 h-4" />
                    <span>
                      {t('practice.recapErrorCardsTitle', { count: sessionErrorItems.length })}
                    </span>
                  </h3>
                  <div className="space-y-4">
                    {sessionErrorItems.map((item, idx) => (
                      <AttemptCorrectionCard
                        key={`err-${item.id}`}
                        index={idx + 1}
                        item={item}
                        cardCreated={Boolean(createdCardQuestionIds[item.question.id])}
                        onCreateFlashcard={() =>
                          handleCreateFlashcardFromQuestion(item.question.id)
                        }
                        onToggleBookmark={() => handleToggleBookmark(item.question)}
                        onReportQuestion={() => openReportDialog(item.question)}
                      />
                    ))}
                  </div>
                </section>
              ) : null}

              {/* Complete breakdown */}
              <section className="space-y-3">
                <h3 className="text-base font-semibold">{t('exams.correctionsTitle')}</h3>
                <div className="space-y-4">
                  {activeAttempt.items.map((item, idx) => (
                    <AttemptCorrectionCard
                      key={item.id}
                      index={idx + 1}
                      item={item}
                      cardCreated={Boolean(createdCardQuestionIds[item.question.id])}
                      onCreateFlashcard={() =>
                        handleCreateFlashcardFromQuestion(item.question.id)
                      }
                      onToggleBookmark={() => handleToggleBookmark(item.question)}
                      onReportQuestion={() => openReportDialog(item.question)}
                    />
                  ))}
                </div>
              </section>
            </div>
          ) : currentItem ? (
            /* QCMOLOGY-INSPIRED DISTRACTION-FREE FOCUS MODE RUNNER */
            <div className="max-w-4xl mx-auto space-y-4" data-testid="practice-focus-mode">
              {/* Compact Top Session Header Bar */}
              <header
                data-testid="practice-focus-header"
                className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] px-4 py-3 flex items-center justify-between gap-3"
              >
                <div className="min-w-0 flex items-center gap-3">
                  <span className="font-mono-tabular text-xs font-semibold px-2 py-0.5 rounded bg-[var(--ph-primary-soft)] text-[var(--ph-primary)] shrink-0">
                    {currentItem.question.moduleCode}
                  </span>
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold truncate text-[var(--ph-text)]">
                      {locale === 'ar'
                        ? currentItem.question.moduleTitleAr || currentItem.question.moduleTitleFr
                        : currentItem.question.moduleTitleFr || currentItem.question.moduleTitleAr}
                    </h2>
                    {currentItem.question.chapterTitleFr || currentItem.question.chapterTitleAr ? (
                      <p className="text-[11px] text-[var(--ph-text-muted)] truncate">
                        {locale === 'ar'
                          ? currentItem.question.chapterTitleAr || currentItem.question.chapterTitleFr
                          : currentItem.question.chapterTitleFr || currentItem.question.chapterTitleAr}
                      </p>
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <span
                    data-testid="focus-session-timer"
                    className="hidden sm:inline-flex items-center gap-1.5 text-xs font-mono-tabular text-[var(--ph-text-muted)] px-2 py-1 rounded border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)]"
                  >
                    <Clock className="w-3.5 h-3.5 text-[var(--ph-primary)]" />
                    <span>{formatSessionDuration(elapsedSeconds)}</span>
                  </span>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="focus-course-drawer-btn"
                    onClick={() => setCourseDrawerOpen(true)}
                  >
                    <BookOpen className="w-3.5 h-3.5 text-[var(--ph-primary)]" />
                    <span>{t('practice.courseBtn')}</span>
                  </Button>

                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="focus-exit-btn"
                    disabled={submitting}
                    aria-label={t('practice.quitBtn')}
                    title={t('practice.quitBtn')}
                    onClick={() => void handleFinishEarly()}
                  >
                    <X className="w-4 h-4" />
                    <span className="hidden sm:inline">{t('practice.quitBtn')}</span>
                  </Button>
                </div>
              </header>

              {/* Main Focused Question Card */}
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 sm:p-6 space-y-5">
                {/* Clean Metadata Strip + Quick Actions */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-3.5">
                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                    <span className="font-mono-tabular font-bold text-[var(--ph-primary)]">
                      {t('practice.questionProgressShort', {
                        current: currentIndex + 1,
                        total: activeAttempt.items.length,
                      })}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-semibold text-[var(--ph-text)]">
                      {currentItem.question.questionType}
                    </span>
                    {currentItem.question.sourceQuestionRef ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular text-[var(--ph-text-muted)]">
                          {currentItem.question.sourceQuestionRef}
                        </span>
                      </>
                    ) : null}
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular text-[var(--ph-text-muted)]">
                      {t('practice.scoreRunning', {
                        earned: formatScore(activeAttempt.attempt.earnedPoints),
                        answered: activeAttempt.attempt.answeredCount,
                        percent: formatRoundedPercent(activeAttempt.attempt.scorePercent),
                      })}
                    </span>
                    {currentItem.question.questionType === 'QROC' &&
                    currentItem.question.hasOfficialCorrige === false ? (
                      <span
                        data-testid="practice-sans-corrige-badge"
                        className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-semibold"
                      >
                        {t('practice.sansCorrigeBadgeCompact')}
                      </span>
                    ) : null}
                  </div>

                  {/* Quick Action Icon Bar: Favori, Note personnelle, Signaler, Indice */}
                  <div
                    data-testid="practice-quick-actions"
                    className="flex flex-wrap items-center gap-1.5 shrink-0"
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-pressed={currentItem.question.isBookmarked}
                      data-testid="quick-action-bookmark"
                      onClick={() => handleToggleBookmark(currentItem.question)}
                    >
                      <Bookmark
                        className={`w-3.5 h-3.5 ${
                          currentItem.question.isBookmarked
                            ? 'fill-[var(--ph-accent)] text-[var(--ph-accent)]'
                            : ''
                        }`}
                      />
                      <span>{t('practice.quickFavori')}</span>
                    </Button>

                    <Button
                      type="button"
                      variant={noteOpen ? 'secondary' : 'outline'}
                      size="sm"
                      aria-expanded={noteOpen}
                      data-testid="quick-action-note"
                      onClick={() => setNoteOpen((v) => !v)}
                    >
                      <StickyNote className="w-3.5 h-3.5" />
                      <span>{t('practice.quickNote')}</span>
                    </Button>

                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="quick-action-report"
                      onClick={() => openReportDialog(currentItem.question)}
                    >
                      <Flag className="w-3.5 h-3.5" />
                      <span>{t('practice.quickSignaler')}</span>
                    </Button>

                    <Button
                      type="button"
                      variant={hintOpen ? 'secondary' : 'outline'}
                      size="sm"
                      aria-expanded={hintOpen}
                      data-testid="quick-action-hint"
                      onClick={() => setHintOpen((v) => !v)}
                    >
                      <Lightbulb className="w-3.5 h-3.5 text-[var(--ph-accent)]" />
                      <span>{t('practice.quickIndice')}</span>
                    </Button>
                  </div>
                </div>

                {/* Progress bar */}
                <progress
                  aria-label={t('practice.questionProgress', {
                    current: currentIndex + 1,
                    total: activeAttempt.items.length,
                  })}
                  max={activeAttempt.items.length}
                  value={currentIndex + (currentItem.answeredAt ? 1 : 0)}
                  className="block h-1.5 w-full appearance-none rounded-full overflow-hidden bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:bg-[var(--ph-primary)] [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:transition-all [&::-moz-progress-bar]:bg-[var(--ph-primary)] [&::-moz-progress-bar]:rounded-full"
                />

                {/* Inline Personal Note Drawer Box */}
                {noteOpen ? (
                  <div
                    data-testid="personal-note-box"
                    className="rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <label
                        htmlFor="focus-personal-note"
                        className="text-xs font-semibold text-[var(--ph-text)]"
                      >
                        {t('practice.personalNoteTitle')}
                      </label>
                      {noteSavedNotice ? (
                        <span className="text-xs font-medium text-[var(--ph-success)]">
                          {t('revise.notesSaved')}
                        </span>
                      ) : null}
                    </div>
                    <TextArea
                      id="focus-personal-note"
                      rows={2}
                      value={noteDraft}
                      onChange={(e) => setNoteDraft(e.target.value)}
                      placeholder={t('revise.personalNotesPlaceholder')}
                    />
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setNoteOpen(false)}
                      >
                        {t('common.close')}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        disabled={savingNote}
                        data-testid="save-personal-note-btn"
                        onClick={() => void handleSavePersonalNote(currentItem.question)}
                      >
                        <span>{savingNote ? t('common.loading') : t('revise.saveNotesBtn')}</span>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Collapsible Indice Box (never leaks model answer) */}
                {hintOpen ? (
                  <div
                    data-testid="question-hint-box"
                    className="rounded-lg border border-[var(--ph-accent)]/40 bg-[var(--ph-accent-soft)]/35 p-3.5 space-y-1.5 text-xs"
                  >
                    <p className="font-semibold text-[var(--ph-accent)] flex items-center gap-1.5">
                      <Lightbulb className="w-3.5 h-3.5" />
                      <span>{t('practice.hintBoxTitle')}</span>
                    </p>
                    <p className="text-[var(--ph-text)]">
                      {activeChapterHint ? (
                        <>
                          <strong>{t('practice.filterChapter')}: </strong>
                          {activeChapterHint.label}
                        </>
                      ) : (
                        <>
                          <strong>{t('practice.filterModule')}: </strong>
                          {currentItem.question.moduleCode}
                        </>
                      )}
                    </p>
                    {(() => {
                      const cleanHintSummary = activeChapterHint
                        ? filterStudentFacingCurriculumNote(
                            locale === 'ar'
                              ? activeChapterHint.summaryAr || activeChapterHint.summaryFr
                              : activeChapterHint.summaryFr || activeChapterHint.summaryAr
                          )
                        : '';
                      return cleanHintSummary ? (
                        <RichMathText
                          content={cleanHintSummary}
                          className="text-xs text-[var(--ph-text-muted)]"
                        />
                      ) : (
                        <p className="text-[var(--ph-text-muted)]">{t('practice.hintBoxFallback')}</p>
                      );
                    })()}
                  </div>
                ) : null}

                {/* Source-Page / Diagram & Stem */}
                <div className="space-y-3">
                  <QuestionDiagramViewer
                    imageUrl={currentItem.question.attachedImageUrl || currentItem.question.imageUrl}
                    secondaryImageUrl={currentItem.question.secondaryImageUrl}
                    cropRect={currentItem.question.sourcePageCrop}
                  />
                  <RichMathText
                    content={currentItem.question.stem}
                    dir={detectTextDirection(
                      currentItem.question.stem,
                      currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                    )}
                    className="text-base sm:text-lg font-medium"
                  />
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {currentItem.question.questionType === 'QROC'
                      ? currentItem.question.hasOfficialCorrige === false
                        ? t('practice.qrocAiPrompt')
                        : t('practice.qrocPrompt')
                      : currentItem.question.questionType === 'QCS'
                        ? t('practice.selectOnePrompt')
                        : t('practice.selectMultiPrompt')}
                  </p>
                </div>

                {/* Answer Input Area */}
                {currentItem.question.questionType === 'QROC' ? (
                  <div className="space-y-4">
                    <TextArea
                      ref={qrocTextareaRef}
                      id="prac-qroc-answer"
                      dir={detectTextDirection(
                        currentItem.answeredAt ? currentItem.studentAnswerText : draftQrocAnswer,
                        currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                      )}
                      rows={4}
                      disabled={Boolean(currentItem.answeredAt) || submitting}
                      value={
                        currentItem.answeredAt
                          ? (currentItem.studentAnswerText ?? '')
                          : draftQrocAnswer
                      }
                      onChange={(e) => setDraftQrocAnswer(e.target.value)}
                      onPaste={(e) => void handleQrocPaste(e)}
                      placeholder={t('practice.qrocAnswerPlaceholder')}
                    />

                    {!currentItem.answeredAt ? (
                      <QrocStudentAnswerTools
                        textareaRef={qrocTextareaRef}
                        value={draftQrocAnswer}
                        onChangeValue={setDraftQrocAnswer}
                        attachedImageDataUrl={currentQrocImage}
                        onChangeAttachedImage={(nextUrl) =>
                          setDraftQrocImageMap((prev) => ({
                            ...prev,
                            [currentItem.question.id]: nextUrl,
                          }))
                        }
                        paperModeActive={currentPaperModeActive}
                        onTriggerPaperMode={handleActivatePaperMode}
                        disabled={Boolean(currentItem.answeredAt) || submitting}
                      />
                    ) : null}

                    {!currentItem.answeredAt ? (
                      currentItem.question.hasOfficialCorrige === false ? (
                        <div className="space-y-4" ref={aiPanelScrollRef}>
                          <p className="rounded-lg border border-[var(--ph-accent)]/40 bg-[var(--ph-accent-soft)]/50 px-3.5 py-2.5 text-xs text-[var(--ph-text)]">
                            {t('practice.sansCorrigeNotice')}
                          </p>

                          <QuestionAiTutorPanel
                            questionId={currentItem.question.id}
                            questionLanguage={currentItem.question.language}
                            hasOfficialCorrige={false}
                            initialAiSolution={currentItem.question.aiSolution}
                            initialAiSolutionUpdatedAt={currentItem.question.aiSolutionUpdatedAt}
                            studentAttemptText={draftQrocAnswer}
                            studentAttemptImageDataUrl={currentQrocImage}
                            triggerSolveNonce={aiSolveTriggerNonce}
                            onSolutionLoaded={(res: AiSolveResponse) => {
                              if (res.cached || res.solution) {
                                setActiveAttempt((prev) =>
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
                              }
                            }}
                          />

                          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-2.5">
                            <p className="text-xs font-semibold text-[var(--ph-text)]">
                              {t('practice.aiTutorSelfGradeAfterNotice')}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                size="sm"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(1)}
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>{t('practice.qrocGradeFull')}</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(0.5)}
                              >
                                <span>{t('practice.qrocGradePartial')}</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(0)}
                              >
                                <XCircle className="w-4 h-4" />
                                <span>{t('practice.qrocGradeWrong')}</span>
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : qrocRevealMap[currentItem.id] ? (
                        <div
                          ref={aiPanelScrollRef}
                          className="rounded-xl border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-4 space-y-4"
                        >
                          <div className="space-y-1.5">
                            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary)]">
                              {t('practice.qrocModelAnswerTitle')}
                            </p>
                            <RichMathText
                              content={
                                qrocRevealMap[currentItem.id]!.modelAnswer.trim() ||
                                t('practice.qrocEmptyModelAnswerNotice')
                              }
                              dir={detectTextDirection(
                                qrocRevealMap[currentItem.id]!.modelAnswer,
                                currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                              )}
                              className="text-sm font-medium"
                            />
                          </div>

                          {qrocRevealMap[currentItem.id]!.keywords.length > 0 ? (
                            <div className="space-y-1.5 border-t border-[var(--ph-border)] pt-3">
                              <p className="text-xs font-semibold text-[var(--ph-text-muted)]">
                                {t('practice.qrocKeywordsTitle')}
                              </p>
                              <div className="flex flex-wrap gap-2">
                                {qrocRevealMap[currentItem.id]!.keywords.map((kw, kwIdx) => (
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

                          {formatCleanQuestionExplanation(qrocRevealMap[currentItem.id]!.explanation) ? (
                            <div className="space-y-1 border-t border-[var(--ph-border)] pt-3 text-sm text-[var(--ph-text-muted)]">
                              <p className="text-xs font-semibold text-[var(--ph-text)]">
                                {t('practice.explanationLabel')}
                              </p>
                              <RichMathText
                                content={formatCleanQuestionExplanation(
                                  qrocRevealMap[currentItem.id]!.explanation
                                )}
                                dir={detectTextDirection(
                                  formatCleanQuestionExplanation(
                                    qrocRevealMap[currentItem.id]!.explanation
                                  ),
                                  currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                                )}
                                className="text-sm"
                              />
                            </div>
                          ) : null}

                          <div className="border-t border-[var(--ph-border)] pt-3 space-y-2.5">
                            <p className="text-xs font-semibold text-[var(--ph-text)]">
                              {t('practice.qrocSelfGradePrompt')}
                            </p>
                            <div className="flex flex-wrap items-center gap-2">
                              <Button
                                size="sm"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(1)}
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                <span>{t('practice.qrocGradeFull')}</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(0.5)}
                              >
                                <span>{t('practice.qrocGradePartial')}</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={submitting}
                                onClick={() => void handleSubmitQrocSelfGrade(0)}
                              >
                                <XCircle className="w-4 h-4" />
                                <span>{t('practice.qrocGradeWrong')}</span>
                              </Button>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-3">
                          <Button
                            variant="secondary"
                            disabled={revealingQroc || submitting}
                            onClick={() => void handleRevealQroc()}
                          >
                            {revealingQroc
                              ? t('practice.qrocRevealingBtn')
                              : t('practice.qrocRevealBtn')}
                          </Button>
                        </div>
                      )
                    ) : null}
                  </div>
                ) : (
                  /* Options A–E */
                  <div
                    role={currentItem.question.questionType === 'QCS' ? 'radiogroup' : 'group'}
                    aria-label="Answer options"
                    className="space-y-2.5"
                  >
                    {currentItem.question.options.map((opt) => {
                      const isAnswered = Boolean(currentItem.answeredAt);
                      const activeSelection = isAnswered
                        ? currentItem.selectedLabels
                        : draftSelection;
                      const isSelected = activeSelection.includes(opt.label);
                      const isCorrectOpt = isAnswered
                        ? currentItem.correctLabels?.includes(opt.label) ?? false
                        : false;

                      let borderStyle =
                        'border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-border-strong)]';
                      if (!isAnswered && isSelected) {
                        borderStyle =
                          'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]';
                      } else if (isAnswered && isCorrectOpt) {
                        borderStyle =
                          'border-[var(--ph-success)] bg-[var(--ph-success-soft)]';
                      } else if (isAnswered && isSelected && !isCorrectOpt) {
                        borderStyle =
                          'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]';
                      }

                      return (
                        <button
                          key={opt.label}
                          type="button"
                          disabled={isAnswered || submitting}
                          role={currentItem.question.questionType === 'QCS' ? 'radio' : 'checkbox'}
                          aria-checked={isSelected}
                          onClick={() =>
                            handleOptionToggle(
                              opt.label,
                              currentItem.question.questionType,
                              isAnswered
                            )
                          }
                          className={`w-full text-start rounded-lg border px-4 py-3 flex items-start gap-3 transition-colors ${
                            isAnswered ? 'cursor-default' : 'cursor-pointer'
                          } ${borderStyle}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`mt-0.5 w-5 h-5 shrink-0 flex items-center justify-center border text-xs font-mono-tabular ${
                              currentItem.question.questionType === 'QCS'
                                ? 'rounded-full'
                                : 'rounded'
                            } ${
                              isSelected
                                ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                                : 'border-[var(--ph-border-strong)] text-[var(--ph-text-muted)]'
                            }`}
                          >
                            {isSelected ? <Check className="w-3.5 h-3.5" /> : null}
                          </span>

                          <span
                            dir={detectTextDirection(
                              opt.optionText,
                              currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                            )}
                            className="flex-1 text-sm leading-relaxed flex items-baseline gap-1.5"
                          >
                            <strong dir="ltr" className="font-mono-tabular shrink-0">
                              {opt.label}.
                            </strong>
                            <RichMathText
                              inline
                              content={opt.optionText}
                              dir={detectTextDirection(
                                opt.optionText,
                                currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                              )}
                              className="text-sm"
                            />
                          </span>

                          {isAnswered && isCorrectOpt ? (
                            <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--ph-success)] mt-0.5" />
                          ) : null}
                          {isAnswered && isSelected && !isCorrectOpt ? (
                            <XCircle className="w-4 h-4 shrink-0 text-[var(--ph-danger)] mt-0.5" />
                          ) : null}
                          {!isAnswered ? (
                            <span
                              translate="no"
                              className="notranslate hidden sm:inline-flex ph-kbd shrink-0 self-center"
                            >
                              {opt.label}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Correction & Explanation panel (shown ONLY after server submission) */}
                {currentItem.answeredAt ? (
                  <div
                    className={`rounded-lg border p-4 space-y-2.5 ${
                      currentItem.isCorrect
                        ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                        : (currentItem.earnedScore ?? 0) > 0
                          ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                          : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <p
                        className={`text-sm font-semibold ${
                          currentItem.isCorrect
                            ? 'text-[var(--ph-success)]'
                            : (currentItem.earnedScore ?? 0) > 0
                              ? 'text-[var(--ph-accent)]'
                              : 'text-[var(--ph-danger)]'
                        }`}
                      >
                        {currentItem.question.questionType === 'QROC' &&
                        currentItem.earnedScore === 0.5
                          ? t('practice.qrocSavedPartialNotice')
                          : currentItem.isCorrect
                            ? t('practice.correctFeedback')
                            : (currentItem.earnedScore ?? 0) > 0
                              ? t('practice.partialFeedback', {
                                  score: formatScore(currentItem.earnedScore),
                                  percent: formatRoundedPercent((currentItem.earnedScore ?? 0) * 100),
                                })
                              : t('practice.incorrectFeedback')}
                      </p>
                      <div className="flex flex-wrap items-center gap-3">
                        {currentItem.question.questionType !== 'QROC' ? (
                          <span className="text-xs font-mono-tabular font-medium">
                            {t('practice.correctAnswerLabel')}: {currentItem.correctLabels?.join(', ')}
                          </span>
                        ) : null}
                        <button
                          type="button"
                          disabled={Boolean(createdCardQuestionIds[currentItem.question.id])}
                          onClick={() => handleCreateFlashcardFromQuestion(currentItem.question.id)}
                          className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-primary)] hover:underline disabled:opacity-60 cursor-pointer"
                        >
                          <Layers className="w-3.5 h-3.5" />
                          <span>
                            {createdCardQuestionIds[currentItem.question.id]
                              ? t('revise.flashcardCreated')
                              : t('revise.createFlashcardBtn')}
                          </span>
                        </button>
                      </div>
                    </div>

                    {currentItem.question.questionType === 'QROC' ? (
                      currentItem.question.hasOfficialCorrige === false ? (
                        <div className="pt-2 border-t border-[var(--ph-border)] space-y-2">
                          <QuestionAiTutorPanel
                            compact
                            allowAttemptEvaluation={false}
                            questionId={currentItem.question.id}
                            questionLanguage={currentItem.question.language}
                            hasOfficialCorrige={false}
                            initialAiSolution={currentItem.question.aiSolution}
                            initialAiSolutionUpdatedAt={currentItem.question.aiSolutionUpdatedAt}
                          />
                        </div>
                      ) : (
                        <div className="pt-1 border-t border-[var(--ph-border)] text-sm space-y-2">
                          <div>
                            <p className="text-xs font-semibold text-[var(--ph-text-muted)] mb-0.5">
                              {t('practice.qrocModelAnswerTitle')}
                            </p>
                            <RichMathText
                              content={
                                currentItem.modelAnswer?.trim() ||
                                t('practice.qrocEmptyModelAnswerNotice')
                              }
                              dir={detectTextDirection(
                                currentItem.modelAnswer,
                                currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                              )}
                              className="text-sm font-medium"
                            />
                          </div>
                          {currentItem.keywords && currentItem.keywords.length > 0 ? (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs font-semibold text-[var(--ph-text-muted)]">
                                {t('practice.qrocKeywordsTitle')}:
                              </span>
                              {currentItem.keywords.map((kw, kwIdx) => (
                                <span
                                  key={`${kw}-${kwIdx}`}
                                  className="px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs"
                                >
                                  {kw}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      )
                    ) : null}

                    <div className="pt-1 border-t border-[var(--ph-border)] text-sm text-[var(--ph-text)]">
                      <p className="text-xs font-semibold text-[var(--ph-text-muted)] mb-1">
                        {t('practice.explanationLabel')}
                      </p>
                      <RichMathText
                        content={
                          formatCleanQuestionExplanation(currentItem.explanation) ||
                          t('practice.noExplanation')
                        }
                        dir={detectTextDirection(
                          formatCleanQuestionExplanation(currentItem.explanation),
                          currentItem.question.language === 'ar' ? 'rtl' : 'ltr'
                        )}
                        className="text-sm"
                      />
                    </div>
                  </div>
                ) : null}
              </div>

              {/* Floating Chat IA Button (bottom-right above sticky bar) */}
              <div className="fixed bottom-20 end-4 sm:end-6 z-40">
                <Button
                  type="button"
                  size="sm"
                  variant="primary"
                  data-testid="floating-ai-chat-btn"
                  onClick={() => setChatDrawerOpen(true)}
                  className="shadow-lg rounded-xl px-3.5 py-2.5 h-auto"
                >
                  <Sparkles className="w-4 h-4" />
                  <MessageSquare className="w-4 h-4" />
                  <span>{t('practice.floatingChatAiBtn')}</span>
                </Button>
              </div>

              {/* Sticky Bottom Navigation & Verification Bar */}
              <div
                data-testid="practice-sticky-bar"
                className="fixed bottom-0 inset-x-0 z-30 border-t border-[var(--ph-border)] bg-[var(--ph-surface)]/95 backdrop-blur-sm"
              >
                <div className="max-w-4xl mx-auto px-4 py-2.5 flex items-center justify-between gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={currentIndex === 0 || submitting}
                    data-testid="sticky-prev-btn"
                    onClick={() => navigateToQuestionIndex(currentIndex - 1)}
                  >
                    <BackIcon className="w-4 h-4" />
                    <span>{t('practice.prevBtn')}</span>
                  </Button>

                  <div
                    translate="no"
                    className="notranslate hidden md:flex items-center gap-3 text-[11px] text-[var(--ph-text-subtle)]"
                  >
                    <span className="inline-flex items-center gap-1">
                      <span className="ph-kbd">A–E</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="ph-kbd">Enter</span>
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="ph-kbd">S</span>
                    </span>
                  </div>

                  <Button
                    type="button"
                    variant={currentItem.answeredAt ? 'secondary' : 'primary'}
                    size="sm"
                    disabled={stickyPrimaryDisabled}
                    data-testid="sticky-primary-btn"
                    onClick={handleStickyPrimaryAction}
                  >
                    <span>{stickyPrimaryLabel}</span>
                    <span
                      translate="no"
                      className="notranslate hidden sm:inline-flex ms-1 rounded border border-current/25 px-1 text-[10px] font-mono opacity-80"
                    >
                      ↵
                    </span>
                  </Button>

                  {currentIndex + 1 < activeAttempt.items.length ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={submitting}
                      data-testid="sticky-next-btn"
                      onClick={() => navigateToQuestionIndex(currentIndex + 1)}
                    >
                      <span>{t('practice.nextBtn')}</span>
                      <NextIcon className="w-4 h-4" />
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={submitting}
                      data-testid="sticky-finish-btn"
                      onClick={() => void handleFinishEarly()}
                    >
                      <span>{t('practice.finishSession')}</span>
                    </Button>
                  )}
                </div>
              </div>

              {/* Slide-over Drawers */}
              <CourseReferenceDrawer
                open={courseDrawerOpen}
                onClose={() => setCourseDrawerOpen(false)}
                question={currentItem.question}
                moduleItem={activeModuleItem}
              />

              <AiFollowUpChatDrawer
                open={chatDrawerOpen}
                onClose={() => setChatDrawerOpen(false)}
                question={currentItem.question}
                canonicalSolution={
                  qrocRevealMap[currentItem.id]?.modelAnswer ??
                  currentItem.modelAnswer ??
                  currentItem.question.aiSolution
                }
                studentAttempt={
                  currentItem.question.questionType === 'QROC'
                    ? draftQrocAnswer
                    : draftSelection.join(', ')
                }
                messages={chatMessagesByQuestion[currentItem.question.id] ?? []}
                onMessagesChange={(qId, nextMsgs) =>
                  setChatMessagesByQuestion((prev) => ({ ...prev, [qId]: nextMsgs }))
                }
              />
            </div>
          ) : null}
        </TabsContent>

        {/* TAB 2: PRACTICE HISTORY */}
        <TabsContent value="history" className="mt-6 space-y-4">
          {reviewedAttempt ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <Button variant="outline" size="sm" onClick={() => setReviewedAttempt(null)}>
                  <BackIcon className="w-4 h-4" />
                  <span>{t('practice.backToHistory')}</span>
                </Button>
                <span className="text-sm font-mono-tabular font-semibold">
                  {formatScore(reviewedAttempt.attempt.earnedPoints)} /{' '}
                  {reviewedAttempt.attempt.answeredCount} (
                  {formatRoundedPercent(reviewedAttempt.attempt.scorePercent)}%)
                </span>
              </div>

              <div className="space-y-4">
                {reviewedAttempt.items.map((item, idx) => (
                  <AttemptCorrectionCard
                    key={item.id}
                    index={idx + 1}
                    item={item}
                    cardCreated={Boolean(createdCardQuestionIds[item.question.id])}
                    onCreateFlashcard={() => handleCreateFlashcardFromQuestion(item.question.id)}
                    onToggleBookmark={() => handleToggleBookmark(item.question)}
                    onReportQuestion={() => openReportDialog(item.question)}
                  />
                ))}
              </div>
            </div>
          ) : historyList.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-center text-sm text-[var(--ph-text-muted)]">
              {t('practice.historyEmpty')}
            </div>
          ) : (
            <>
              {/* Mobile stacked cards */}
              <div className="sm:hidden space-y-3">
                {historyList.map((att) => (
                  <div
                    key={att.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2 text-xs text-[var(--ph-text-muted)]">
                      <span className="inline-flex items-center gap-1.5 font-mono-tabular">
                        <History className="w-3.5 h-3.5 text-[var(--ph-text-subtle)] shrink-0" />
                        {new Date(att.startedAt).toLocaleString(
                          locale === 'ar' ? 'ar-DZ' : 'fr-FR'
                        )}
                      </span>
                      <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                        {att.scorePercent !== null ? `${formatRoundedPercent(att.scorePercent)}%` : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs font-mono-tabular text-[var(--ph-text)]">
                        {t('practice.summaryAnswered')}: {att.answeredCount} / {att.totalQuestions}
                      </span>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          openHistoryAttempt(att.id, att.status === 'in_progress')
                        }
                      >
                        {att.status === 'in_progress'
                          ? t('practice.resumeSession')
                          : t('practice.viewCorrection')}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Desktop table */}
              <div className="hidden sm:block rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] overflow-x-auto">
                <table className="w-full text-sm text-start border-collapse">
                  <thead>
                    <tr className="border-b border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] text-xs text-[var(--ph-text-muted)]">
                      <th className="py-3 px-4 font-semibold text-start">{t('admin.colTimestamp')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('practice.summaryAnswered')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('practice.summaryAccuracy')}</th>
                      <th className="py-3 px-4 font-semibold text-start">{t('admin.colAction')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {historyList.map((att) => (
                      <tr
                        key={att.id}
                        className="border-b border-[var(--ph-border)] last:border-b-0"
                      >
                        <td className="py-3 px-4 font-mono-tabular text-xs whitespace-nowrap">
                          <span className="inline-flex items-center gap-1.5">
                            <History className="w-3.5 h-3.5 text-[var(--ph-text-subtle)]" />
                            {new Date(att.startedAt).toLocaleString(
                              locale === 'ar' ? 'ar-DZ' : 'fr-FR'
                            )}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono-tabular">
                          {att.answeredCount} / {att.totalQuestions}
                        </td>
                        <td className="py-3 px-4 font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {att.scorePercent !== null ? `${formatRoundedPercent(att.scorePercent)}%` : '—'}
                        </td>
                        <td className="py-3 px-4">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              openHistoryAttempt(att.id, att.status === 'in_progress')
                            }
                          >
                            {att.status === 'in_progress'
                              ? t('practice.resumeSession')
                              : t('practice.viewCorrection')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </TabsContent>

        {/* TAB 3: BOOKMARKS & INCORRECT QUESTIONS */}
        <TabsContent value="bookmarks" className="mt-6 space-y-6">
          {/* Incorrect questions section */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{t('practice.incorrectTitle')}</h2>
              {incorrectItems.length > 0 ? (
                <Button
                  size="sm"
                  onClick={() =>
                    startSession({
                      filter: 'incorrect',
                      questionIds: incorrectItems.map((i) => i.question.id),
                    })
                  }
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{t('practice.retryIncorrectBtn', { count: incorrectItems.length })}</span>
                </Button>
              ) : null}
            </div>

            {incorrectItems.length === 0 ? (
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                {t('practice.incorrectEmpty')}
              </div>
            ) : (
              <div className="space-y-3">
                {incorrectItems.map((entry) => (
                  <div
                    key={entry.question.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {entry.question.moduleCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.question.questionType}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[var(--ph-accent)]">
                          {entry.mistakeStatus === 'learning'
                            ? t('practice.mistakeLearning', { count: entry.consecutiveCorrect })
                            : t('practice.mistakeOpen')}
                        </span>
                      </div>
                      <RichMathText
                        content={entry.question.stem}
                        dir={detectTextDirection(
                          entry.question.stem,
                          entry.question.language === 'ar' ? 'rtl' : 'ltr'
                        )}
                        className="text-sm font-medium"
                      />
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={Boolean(createdCardQuestionIds[entry.question.id])}
                        onClick={() => handleCreateFlashcardFromQuestion(entry.question.id)}
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span>
                          {createdCardQuestionIds[entry.question.id]
                            ? t('revise.flashcardCreated')
                            : t('revise.createFlashcardBtn')}
                        </span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          startSession({
                            filter: 'incorrect',
                            questionIds: [entry.question.id],
                          })
                        }
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{t('practice.retryQuestion')}</span>
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Bookmarked questions section */}
          <section className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold">{t('practice.bookmarksTitle')}</h2>
              {bookmarkedItems.length > 0 ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    startSession({
                      filter: 'bookmarked',
                      questionIds: bookmarkedItems.map((i) => i.question.id),
                    })
                  }
                >
                  <Bookmark className="w-3.5 h-3.5" />
                  <span>{t('practice.practiceBookmarksBtn', { count: bookmarkedItems.length })}</span>
                </Button>
              ) : null}
            </div>

            {bookmarkedItems.length === 0 ? (
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                {t('practice.bookmarksEmpty')}
              </div>
            ) : (
              <div className="space-y-3">
                {bookmarkedItems.map((entry) => (
                  <div
                    key={entry.question.id}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {entry.question.moduleCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.question.questionType}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('practice.difficultyLabel', { level: entry.question.difficulty })}
                        </span>
                      </div>
                      <RichMathText
                        content={entry.question.stem}
                        dir={detectTextDirection(
                          entry.question.stem,
                          entry.question.language === 'ar' ? 'rtl' : 'ltr'
                        )}
                        className="text-sm font-medium"
                      />
                      {entry.note ? (
                        <p className="text-xs text-[var(--ph-text-muted)] italic">
                          {entry.note}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          startSession({
                            filter: 'bookmarked',
                            questionIds: [entry.question.id],
                          })
                        }
                      >
                        <Play className="w-3.5 h-3.5" />
                        <span>{t('practice.startSession')}</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={t('practice.removeBookmark')}
                        onClick={() =>
                          handleToggleBookmark({ ...entry.question, isBookmarked: true })
                        }
                      >
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
        </TabsContent>
      </Tabs>

      {/* Report Question Dialog */}
      <QuickReportDialog
        target={reportQuestionTarget}
        onClose={() => setReportQuestionTarget(null)}
        onSubmitted={(notice) => setReportNotice(notice)}
        onError={(msg) => setErrorMsg(msg)}
      />
    </div>
  );
}

function AttemptCorrectionCard({
  index,
  item,
  cardCreated,
  onCreateFlashcard,
  onToggleBookmark,
  onReportQuestion,
}: {
  index: number;
  item: PracticeAttemptDetail['items'][number];
  cardCreated: boolean;
  onCreateFlashcard: () => void;
  onToggleBookmark: () => void;
  onReportQuestion: () => void;
}) {
  const { t } = useI18n();
  const isAnswered = Boolean(item.answeredAt);

  return (
    <article className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-1 min-w-0">
          <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
            <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
              #{index} · {item.question.moduleCode}
            </span>
            <span aria-hidden="true">·</span>
            <span>{item.question.questionType}</span>
            {item.question.questionType === 'QROC' && item.question.hasOfficialCorrige === false ? (
              <>
                <span aria-hidden="true">·</span>
                <span className="px-1.5 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-medium">
                  {t('practice.sansCorrigeBadge')}
                </span>
              </>
            ) : null}
            {item.question.questionType === 'QCM' && item.question.scoringMode === 'partial' ? (
              <>
                <span aria-hidden="true">·</span>
                <span>{t('practice.partialBadge')}</span>
              </>
            ) : null}
            <span aria-hidden="true">·</span>
            {isAnswered ? (
              <span
                className={
                  item.isCorrect
                    ? 'text-[var(--ph-success)] font-medium'
                    : (item.earnedScore ?? 0) > 0
                      ? 'text-[var(--ph-accent)] font-medium'
                      : 'text-[var(--ph-danger)] font-medium'
                }
              >
                {item.isCorrect
                  ? t('practice.correctFeedback')
                  : (item.earnedScore ?? 0) > 0
                    ? t('practice.partialFeedback', {
                        score: formatScore(item.earnedScore),
                        percent: formatRoundedPercent((item.earnedScore ?? 0) * 100),
                      })
                    : t('practice.incorrectFeedback')}
              </span>
            ) : (
              <span>{t('practice.notAnswered')}</span>
            )}
          </div>
          <QuestionDiagramViewer
            imageUrl={item.question.attachedImageUrl || item.question.imageUrl}
            secondaryImageUrl={item.question.secondaryImageUrl}
            cropRect={item.question.sourcePageCrop}
            compact
            className="pb-2"
          />
          <RichMathText
            content={item.question.stem}
            dir={detectTextDirection(
              item.question.stem,
              item.question.language === 'ar' ? 'rtl' : 'ltr'
            )}
            className="text-sm font-semibold"
          />
        </div>

        <div className="flex items-center gap-3 shrink-0">
          {isAnswered ? (
            <button
              type="button"
              disabled={cardCreated}
              onClick={onCreateFlashcard}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--ph-primary)] hover:underline disabled:opacity-60 cursor-pointer"
            >
              <Layers className="w-3.5 h-3.5" />
              <span>{cardCreated ? t('revise.flashcardCreated') : t('revise.createFlashcardBtn')}</span>
            </button>
          ) : null}
          <button
            type="button"
            onClick={onReportQuestion}
            aria-label={t('report.buttonLabel')}
            className="text-[var(--ph-text-muted)] hover:text-[var(--ph-danger)] cursor-pointer shrink-0"
          >
            <Flag className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={onToggleBookmark}
            aria-label={
              item.question.isBookmarked
                ? t('practice.removeBookmark')
                : t('practice.addBookmark')
            }
            className="text-[var(--ph-text-muted)] hover:text-[var(--ph-accent)] cursor-pointer shrink-0"
          >
            <Bookmark
              className={`w-4 h-4 ${
                item.question.isBookmarked
                  ? 'fill-[var(--ph-accent)] text-[var(--ph-accent)]'
                  : ''
              }`}
            />
          </button>
        </div>
      </div>

      {item.question.questionType === 'QROC' ? (
        <div className="space-y-2.5 text-xs">
          <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-1">
            <p className="font-semibold text-[var(--ph-text-muted)]">
              {t('practice.qrocStudentAnswerTitle')}
            </p>
            <RichMathText
              content={item.studentAnswerText?.trim() || t('practice.qrocNoWrittenAnswer')}
              dir={detectTextDirection(
                item.studentAnswerText,
                item.question.language === 'ar' ? 'rtl' : 'ltr'
              )}
              className="text-xs"
            />
          </div>
          {isAnswered ? (
            item.question.hasOfficialCorrige === false ? (
              <QuestionAiTutorPanel
                compact
                allowAttemptEvaluation={false}
                questionId={item.question.id}
                questionLanguage={item.question.language}
                hasOfficialCorrige={false}
                initialAiSolution={item.question.aiSolution}
                initialAiSolutionUpdatedAt={item.question.aiSolutionUpdatedAt}
              />
            ) : (
              <div className="rounded-lg border border-[var(--ph-success)] bg-[var(--ph-success-soft)] p-3 space-y-1.5">
                <p className="font-semibold text-[var(--ph-success)]">
                  {t('practice.qrocModelAnswerTitle')}
                </p>
                <RichMathText
                  content={
                    item.modelAnswer?.trim() || t('practice.qrocEmptyModelAnswerNotice')
                  }
                  dir={detectTextDirection(
                    item.modelAnswer,
                    item.question.language === 'ar' ? 'rtl' : 'ltr'
                  )}
                  className="text-xs"
                />
                {item.keywords && item.keywords.length > 0 ? (
                  <p className="text-[var(--ph-text-muted)]">
                    <strong>{t('practice.qrocKeywordsTitle')}: </strong>
                    {item.keywords.join(', ')}
                  </p>
                ) : null}
              </div>
            )
          ) : null}
        </div>
      ) : (
        <ul className="space-y-1.5">
          {item.question.options.map((opt) => {
            const selected = item.selectedLabels.includes(opt.label);
            const correct = isAnswered && (item.correctLabels?.includes(opt.label) ?? false);
            return (
              <li
                key={opt.label}
                className={`text-xs rounded-md border px-3 py-2 flex items-center justify-between gap-2 ${
                  correct
                    ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                    : selected
                      ? 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                      : 'border-[var(--ph-border)]'
                }`}
              >
                <span
                  dir={detectTextDirection(
                    opt.optionText,
                    item.question.language === 'ar' ? 'rtl' : 'ltr'
                  )}
                  className="flex items-baseline gap-1.5 min-w-0"
                >
                  <strong dir="ltr" className="font-mono-tabular shrink-0">
                    {opt.label}.
                  </strong>
                  <RichMathText
                    inline
                    content={opt.optionText}
                    dir={detectTextDirection(
                      opt.optionText,
                      item.question.language === 'ar' ? 'rtl' : 'ltr'
                    )}
                    className="text-xs"
                  />
                </span>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium shrink-0">
                  {selected ? (
                    <span className="px-1.5 py-0.5 rounded border border-current/25">
                      {t('practice.yourChoice')}
                    </span>
                  ) : null}
                  {correct ? (
                    <CheckCircle2
                      aria-label={t('practice.correctChoice')}
                      className="w-4 h-4 text-[var(--ph-success)]"
                    />
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {isAnswered ? (
        <div className="pt-2 border-t border-[var(--ph-border)] text-xs text-[var(--ph-text-muted)] space-y-1">
          <strong className="text-[var(--ph-text)]">{t('practice.explanationLabel')}:</strong>
          <RichMathText
            content={formatCleanQuestionExplanation(item.explanation) || t('practice.noExplanation')}
            dir={detectTextDirection(
              formatCleanQuestionExplanation(item.explanation),
              item.question.language === 'ar' ? 'rtl' : 'ltr'
            )}
            className="text-xs"
          />
        </div>
      ) : null}
    </article>
  );
}
