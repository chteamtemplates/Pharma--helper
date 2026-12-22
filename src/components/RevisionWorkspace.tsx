import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BrainCircuit,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Edit2,
  Flag,
  Flame,
  History,
  Layers,
  Plus,
  RotateCcw,
  Save,
  Search,
  Target,
  Trash2,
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
  type DeckItem,
  type FlashcardItem,
  type FsrsRatingPreviewItem,
  type LearningDashboardData,
  type MistakeNotebookEntry,
  type ModuleItem,
  type OptionLabel,
  type QrocRevealResponse,
  type QrocSelfGradeScore,
  type ReviewHistoryEntry,
  type RevisionItemKind,
  type RevisionSessionDetail,
} from '../lib/api';
import { type AppRoute } from './AppShell';
import { flattenModuleChapters, getModuleDisplayTitle } from '../lib/curriculumDisplay';
import { formatCleanQuestionExplanation } from '../lib/questionDiagramHelpers';
import { QuestionDiagramViewer } from './QuestionDiagramViewer';
import {
  QuickReportDialog,
  type QuickReportQuestionTarget,
} from './QuickReportDialog';
import { QuestionAiTutorPanel } from './QuestionAiTutorPanel';
import { RichMathText } from './RichMathText';

interface RevisionWorkspaceProps {
  defaultYear: number;
  modules: ModuleItem[];
  onNavigate?: (route: AppRoute, opts?: { libraryTab?: 'drive' | 'curriculum' }) => void;
}

function formatLocalDateTime(iso: string | null | undefined, locale: 'fr' | 'ar' | 'en'): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const tag = locale === 'ar' ? 'ar-DZ' : locale === 'en' ? 'en-US' : 'fr-FR';
  return new Intl.DateTimeFormat(tag, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(d);
}

function formatLocalScheduleDate(dateStr: string, locale: 'fr' | 'ar' | 'en'): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return dateStr;
  const tag = locale === 'ar' ? 'ar-DZ' : locale === 'en' ? 'en-US' : 'fr-FR';
  return new Intl.DateTimeFormat(tag, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(d);
}

function formatIntervalLabel(
  preview: FsrsRatingPreviewItem,
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  if (preview.intervalMinutes < 1) {
    return t('revise.intervalNow');
  }
  if (preview.intervalMinutes < 60) {
    return t('revise.intervalMinutes', { n: preview.intervalMinutes });
  }
  if (preview.intervalMinutes < 24 * 60) {
    return t('revise.intervalHours', { n: Math.max(1, Math.round(preview.intervalMinutes / 60)) });
  }
  return t('revise.intervalDays', { n: Math.max(1, preview.scheduledDays) });
}

function makeIdempotencyKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function RevisionWorkspace({ modules, onNavigate }: RevisionWorkspaceProps) {
  const { locale, dir, t } = useI18n();
  const NextIcon = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  const [tab, setTab] = useState<'dashboard' | 'smart' | 'flashcards' | 'mistakes'>('dashboard');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reportQuestionTarget, setReportQuestionTarget] =
    useState<QuickReportQuestionTarget | null>(null);
  const [reportNotice, setReportNotice] = useState<string | null>(null);

  // Dashboard state
  const [dashboard, setDashboard] = useState<LearningDashboardData | null>(null);
  const [loadingDashboard, setLoadingDashboard] = useState(false);

  // Goal creation state
  const [goalTitle, setGoalTitle] = useState('');
  const [goalModuleId, setGoalModuleId] = useState('');
  const [goalTargetDate, setGoalTargetDate] = useState('');
  const [goalDailyTarget, setGoalDailyTarget] = useState('20');
  const [savingGoal, setSavingGoal] = useState(false);

  // Smart Revision Queue state
  const [activeRevision, setActiveRevision] = useState<RevisionSessionDetail | null>(null);
  const [revItemIndex, setRevItemIndex] = useState(0);
  const [revCardFlipped, setRevCardFlipped] = useState(false);
  const [revShowHints, setRevShowHints] = useState(false);
  const [revDraftSelection, setRevDraftSelection] = useState<OptionLabel[]>([]);
  const [revQrocText, setRevQrocText] = useState('');
  const [revQrocRevealMap, setRevQrocRevealMap] = useState<Record<string, QrocRevealResponse>>({});
  const [revQrocRevealing, setRevQrocRevealing] = useState(false);
  const [revSubmitting, setRevSubmitting] = useState(false);

  // Flashcards & Decks state
  const [deckScope, setDeckScope] = useState<'all' | 'personal' | 'official'>('all');
  const [deckModuleFilter, setDeckModuleFilter] = useState('');
  const [decks, setDecks] = useState<DeckItem[]>([]);
  const [loadingDecks, setLoadingDecks] = useState(false);

  const [selectedDeck, setSelectedDeck] = useState<DeckItem | null>(null);
  const [deckCards, setDeckCards] = useState<FlashcardItem[]>([]);
  const [studyQueue, setStudyQueue] = useState<FlashcardItem[] | null>(null);
  const [studyCardFlipped, setStudyCardFlipped] = useState(false);
  const [studyShowHints, setStudyShowHints] = useState(false);
  const [studySubmitting, setStudySubmitting] = useState(false);

  // Deck CRUD dialog
  const [deckDialogOpen, setDeckDialogOpen] = useState(false);
  const [editingDeck, setEditingDeck] = useState<DeckItem | null>(null);
  const [deckTitleFr, setDeckTitleFr] = useState('');
  const [deckTitleAr, setDeckTitleAr] = useState('');
  const [deckDescFr, setDeckDescFr] = useState('');
  const [deckDescAr, setDeckDescAr] = useState('');
  const [deckModuleId, setDeckModuleId] = useState('');
  const [deckChapterId, setDeckChapterId] = useState('');

  // Card CRUD dialog
  const [cardDialogOpen, setCardDialogOpen] = useState(false);
  const [editingCard, setEditingCard] = useState<FlashcardItem | null>(null);
  const [cardFront, setCardFront] = useState('');
  const [cardBack, setCardBack] = useState('');
  const [cardHints, setCardHints] = useState('');
  const [cardLanguage, setCardLanguage] = useState<'fr' | 'ar'>(locale === 'ar' ? 'ar' : 'fr');
  const [cardChapterId, setCardChapterId] = useState('');

  // Card review history dialog
  const [historyCard, setHistoryCard] = useState<FlashcardItem | null>(null);
  const [historyEntries, setHistoryEntries] = useState<ReviewHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Mistakes Notebook state
  const [mistakeStatus, setMistakeStatus] = useState<'all' | 'open' | 'learning' | 'mastered'>(
    'all'
  );
  const [mistakeModuleFilter, setMistakeModuleFilter] = useState('');
  const [mistakeSearch, setMistakeSearch] = useState('');
  const [mistakes, setMistakes] = useState<MistakeNotebookEntry[]>([]);
  const [mistakeCounts, setMistakeCounts] = useState({
    all: 0,
    open: 0,
    learning: 0,
    mastered: 0,
  });
  const [loadingMistakes, setLoadingMistakes] = useState(false);
  const [notesDraft, setNotesDraft] = useState<Record<string, string>>({});
  const [notesSavedIds, setNotesSavedIds] = useState<Record<string, boolean>>({});
  const [createdCardQuestionIds, setCreatedCardQuestionIds] = useState<Record<string, boolean>>({});

  // Mistake Retry modal state
  const [retryEntry, setRetryEntry] = useState<MistakeNotebookEntry | null>(null);
  const [retrySelection, setRetrySelection] = useState<OptionLabel[]>([]);
  const [retryQrocText, setRetryQrocText] = useState('');
  const [retryQrocReveal, setRetryQrocReveal] = useState<QrocRevealResponse | null>(null);
  const [retryQrocRevealing, setRetryQrocRevealing] = useState(false);
  const [retrySubmitting, setRetrySubmitting] = useState(false);
  const [retryResult, setRetryResult] = useState<{
    isCorrect: boolean;
    earnedScore: number;
    correctLabels: OptionLabel[];
    modelAnswer?: string;
    keywords?: string[];
    studentAnswerText?: string;
    explanation: string;
    mistakeEntry: MistakeNotebookEntry;
  } | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoadingDashboard(true);
    try {
      const res = await apiFetch<{ dashboard: LearningDashboardData }>('/api/retention/dashboard');
      setDashboard(res.dashboard);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load dashboard');
    } finally {
      setLoadingDashboard(false);
    }
  }, []);

  const loadDecks = useCallback(async () => {
    setLoadingDecks(true);
    try {
      const params = new URLSearchParams();
      params.set('scope', deckScope);
      if (deckModuleFilter) params.set('moduleId', deckModuleFilter);
      const res = await apiFetch<{ decks: DeckItem[] }>(`/api/decks?${params.toString()}`);
      setDecks(res.decks);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load decks');
    } finally {
      setLoadingDecks(false);
    }
  }, [deckScope, deckModuleFilter]);

  const loadMistakes = useCallback(async () => {
    setLoadingMistakes(true);
    try {
      const params = new URLSearchParams();
      params.set('status', mistakeStatus);
      if (mistakeModuleFilter) params.set('moduleId', mistakeModuleFilter);
      if (mistakeSearch.trim()) params.set('search', mistakeSearch.trim());

      const res = await apiFetch<{
        entries: MistakeNotebookEntry[];
        counts: { all: number; open: number; learning: number; mastered: number };
      }>(`/api/mistakes?${params.toString()}`);

      setMistakes(res.entries);
      setMistakeCounts(res.counts);
      setNotesDraft((prev) => {
        const next = { ...prev };
        for (const entry of res.entries) {
          if (next[entry.questionId] === undefined) {
            next[entry.questionId] = entry.notes;
          }
        }
        return next;
      });
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to load mistakes');
    } finally {
      setLoadingMistakes(false);
    }
  }, [mistakeStatus, mistakeModuleFilter, mistakeSearch]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    void loadDecks();
  }, [loadDecks]);

  useEffect(() => {
    void loadMistakes();
  }, [loadMistakes]);

  // ============================================================================
  // DASHBOARD & GOALS
  // ============================================================================
  async function handleCreateGoal(e: React.FormEvent) {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    setSavingGoal(true);
    setErrorMsg(null);
    try {
      await apiFetch('/api/goals', {
        method: 'POST',
        body: JSON.stringify({
          title: goalTitle.trim(),
          moduleId: goalModuleId || null,
          targetDate: goalTargetDate || null,
          dailyQuestionTarget: Number(goalDailyTarget) || 20,
        }),
      });
      setGoalTitle('');
      setGoalModuleId('');
      setGoalTargetDate('');
      setGoalDailyTarget('20');
      await loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to create goal');
    } finally {
      setSavingGoal(false);
    }
  }

  async function handleDeleteGoal(goalId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/goals/${goalId}`, { method: 'DELETE' });
      await loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to delete goal');
    }
  }

  // ============================================================================
  // SMART REVISION QUEUE
  // ============================================================================
  async function handleStartSmartRevision(durationMinutes: 10 | 20 | 40) {
    setErrorMsg(null);
    setRevSubmitting(true);
    try {
      const res = await apiFetch<{ session: RevisionSessionDetail }>('/api/revision/sessions', {
        method: 'POST',
        body: JSON.stringify({ durationMinutes }),
      });
      const firstIncomplete = res.session.items.findIndex((i) => i.completedAt === null);
      setActiveRevision(res.session);
      setRevItemIndex(firstIncomplete >= 0 ? firstIncomplete : 0);
      setRevCardFlipped(false);
      setRevShowHints(false);
      setRevDraftSelection([]);
      setRevQrocText('');
      setRevQrocRevealMap({});
      setTab('smart');
      void loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : t('revise.emptyPoolNotice'));
    } finally {
      setRevSubmitting(false);
    }
  }

  async function handleResumeRevision(sessionId: string) {
    setErrorMsg(null);
    setRevSubmitting(true);
    try {
      const res = await apiFetch<{ session: RevisionSessionDetail }>(
        `/api/revision/sessions/${sessionId}`
      );
      const firstIncomplete = res.session.items.findIndex((i) => i.completedAt === null);
      setActiveRevision(res.session);
      setRevItemIndex(firstIncomplete >= 0 ? firstIncomplete : 0);
      setRevCardFlipped(false);
      setRevShowHints(false);
      setRevDraftSelection([]);
      setRevQrocText('');
      setRevQrocRevealMap({});
      setTab('smart');
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to resume session');
    } finally {
      setRevSubmitting(false);
    }
  }

  async function handleRateRevisionFlashcard(rating: 1 | 2 | 3 | 4) {
    if (!activeRevision || revSubmitting) return;
    const item = activeRevision.items[revItemIndex];
    if (!item || item.itemKind !== 'flashcard' || item.completedAt) return;

    setRevSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ card: FlashcardItem; session: RevisionSessionDetail }>(
        `/api/revision/sessions/${activeRevision.id}/items/${item.id}/review`,
        {
          method: 'POST',
          body: JSON.stringify({
            rating,
            idempotencyKey: makeIdempotencyKey(`rev-${item.id}`),
          }),
        }
      );
      setActiveRevision(res.session);
      const nextIdx = res.session.items.findIndex((it) => it.completedAt === null);
      if (nextIdx >= 0) {
        setRevItemIndex(nextIdx);
      }
      setRevCardFlipped(false);
      setRevShowHints(false);
      void loadDashboard();
      void loadDecks();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Flashcard review failed');
    } finally {
      setRevSubmitting(false);
    }
  }

  async function handleRevealRevisionQroc(itemId: string) {
    if (!activeRevision || revQrocRevealing || revQrocRevealMap[itemId]) return;
    setRevQrocRevealing(true);
    setErrorMsg(null);
    try {
      const reveal = await apiFetch<QrocRevealResponse>(
        `/api/revision/sessions/${activeRevision.id}/items/${itemId}/qroc-reveal`,
        { method: 'POST' }
      );
      setRevQrocRevealMap((prev) => ({ ...prev, [itemId]: reveal }));
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to reveal model answer');
    } finally {
      setRevQrocRevealing(false);
    }
  }

  async function handleSubmitRevisionQrocSelfGrade(selfGradeScore: QrocSelfGradeScore) {
    if (!activeRevision || revSubmitting) return;
    const item = activeRevision.items[revItemIndex];
    if (!item || !item.question || item.question.questionType !== 'QROC' || item.completedAt) return;

    setRevSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ session: RevisionSessionDetail }>(
        `/api/revision/sessions/${activeRevision.id}/items/${item.id}/answer`,
        {
          method: 'POST',
          body: JSON.stringify({
            studentAnswerText: revQrocText,
            selfGradeScore,
          }),
        }
      );
      setActiveRevision(res.session);
      void loadDashboard();
      void loadMistakes();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Answer submission failed');
    } finally {
      setRevSubmitting(false);
    }
  }

  async function handleSubmitRevisionQuestion() {
    if (!activeRevision || revSubmitting) return;
    const item = activeRevision.items[revItemIndex];
    if (!item || !item.question || item.completedAt || revDraftSelection.length === 0) return;

    setRevSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ session: RevisionSessionDetail }>(
        `/api/revision/sessions/${activeRevision.id}/items/${item.id}/answer`,
        {
          method: 'POST',
          body: JSON.stringify({ selectedLabels: revDraftSelection }),
        }
      );
      setActiveRevision(res.session);
      void loadDashboard();
      void loadMistakes();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Answer submission failed');
    } finally {
      setRevSubmitting(false);
    }
  }

  // ============================================================================
  // FLASHCARDS & DECKS
  // ============================================================================
  async function openDeckBrowse(deck: DeckItem) {
    setErrorMsg(null);
    setStudyQueue(null);
    try {
      const res = await apiFetch<{ deck: DeckItem; cards: FlashcardItem[] }>(
        `/api/decks/${deck.id}/cards`
      );
      setSelectedDeck(res.deck);
      setDeckCards(res.cards);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to load deck cards');
    }
  }

  async function openDeckStudyDue(deck: DeckItem) {
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ deck: DeckItem; cards: FlashcardItem[] }>(
        `/api/decks/${deck.id}/cards?dueOnly=true`
      );
      setSelectedDeck(res.deck);
      setStudyQueue(res.cards);
      setStudyCardFlipped(false);
      setStudyShowHints(false);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to start deck review');
    }
  }

  async function handleRateStudyCard(card: FlashcardItem, rating: 1 | 2 | 3 | 4) {
    if (studySubmitting) return;
    setStudySubmitting(true);
    setErrorMsg(null);
    try {
      await apiFetch<{ card: FlashcardItem; reviewLog: ReviewHistoryEntry }>(
        `/api/flashcards/${card.id}/review`,
        {
          method: 'POST',
          body: JSON.stringify({
            rating,
            idempotencyKey: makeIdempotencyKey(`card-${card.id}`),
          }),
        }
      );
      // Remove answered card from front of queue; re-enqueue if 'again' was chosen and card is still immediately due
      setStudyQueue((prev) => {
        if (!prev) return null;
        return prev.slice(1);
      });
      setStudyCardFlipped(false);
      setStudyShowHints(false);
      void loadDecks();
      void loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Failed to submit review');
    } finally {
      setStudySubmitting(false);
    }
  }

  function openCreatePersonalDeck() {
    setEditingDeck(null);
    setDeckTitleFr('');
    setDeckTitleAr('');
    setDeckDescFr('');
    setDeckDescAr('');
    setDeckModuleId('');
    setDeckChapterId('');
    setDeckDialogOpen(true);
  }

  function openEditPersonalDeck(deck: DeckItem) {
    setEditingDeck(deck);
    setDeckTitleFr(deck.titleFr);
    setDeckTitleAr(deck.titleAr);
    setDeckDescFr(deck.descriptionFr);
    setDeckDescAr(deck.descriptionAr);
    setDeckModuleId(deck.moduleId ?? '');
    setDeckChapterId(deck.chapterId ?? '');
    setDeckDialogOpen(true);
  }

  async function handleSaveDeck(e: React.FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    try {
      const payload = {
        titleFr: deckTitleFr.trim(),
        titleAr: deckTitleAr.trim() || undefined,
        descriptionFr: deckDescFr.trim(),
        descriptionAr: deckDescAr.trim(),
        moduleId: deckModuleId || null,
        chapterId: deckChapterId || null,
      };
      if (editingDeck) {
        await apiFetch(`/api/decks/${editingDeck.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/decks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setDeckDialogOpen(false);
      await loadDecks();
      if (selectedDeck && editingDeck?.id === selectedDeck.id) {
        await openDeckBrowse(selectedDeck);
      }
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to save deck');
    }
  }

  async function handleDeleteDeck(deckId: string) {
    setErrorMsg(null);
    try {
      await apiFetch(`/api/decks/${deckId}`, { method: 'DELETE' });
      if (selectedDeck?.id === deckId) {
        setSelectedDeck(null);
        setDeckCards([]);
        setStudyQueue(null);
      }
      await loadDecks();
      await loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to delete deck');
    }
  }

  function openAddCardDialog() {
    setEditingCard(null);
    setCardFront('');
    setCardBack('');
    setCardHints('');
    setCardLanguage(locale === 'ar' ? 'ar' : 'fr');
    setCardChapterId(selectedDeck?.chapterId ?? '');
    setCardDialogOpen(true);
  }

  function openEditCardDialog(card: FlashcardItem) {
    setEditingCard(card);
    setCardFront(card.frontText);
    setCardBack(card.backText);
    setCardHints(card.hints);
    setCardLanguage(card.language);
    setCardChapterId(card.chapterId ?? '');
    setCardDialogOpen(true);
  }

  async function handleSaveCard(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDeck) return;
    setErrorMsg(null);
    try {
      const payload = {
        frontText: cardFront.trim(),
        backText: cardBack.trim(),
        hints: cardHints.trim(),
        language: cardLanguage,
        moduleId: selectedDeck.moduleId,
        chapterId: cardChapterId || selectedDeck.chapterId || null,
      };
      if (editingCard) {
        await apiFetch(`/api/flashcards/${editingCard.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch(`/api/decks/${selectedDeck.id}/cards`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setCardDialogOpen(false);
      await openDeckBrowse(selectedDeck);
      await loadDecks();
      await loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to save flashcard');
    }
  }

  async function handleDeleteCard(cardId: string) {
    if (!selectedDeck) return;
    setErrorMsg(null);
    try {
      await apiFetch(`/api/flashcards/${cardId}`, { method: 'DELETE' });
      await openDeckBrowse(selectedDeck);
      await loadDecks();
      await loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to delete flashcard');
    }
  }

  async function openCardHistory(card: FlashcardItem) {
    setHistoryCard(card);
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ history: ReviewHistoryEntry[] }>(
        `/api/flashcards/${card.id}/history`
      );
      setHistoryEntries(res.history);
    } catch {
      setHistoryEntries([]);
    } finally {
      setLoadingHistory(false);
    }
  }

  // ============================================================================
  // MISTAKES NOTEBOOK
  // ============================================================================
  async function handleSaveMistakeNotes(questionId: string) {
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ entry: MistakeNotebookEntry }>(
        `/api/mistakes/${questionId}/notes`,
        {
          method: 'PATCH',
          body: JSON.stringify({ notes: notesDraft[questionId] ?? '' }),
        }
      );
      setMistakes((prev) => prev.map((m) => (m.questionId === questionId ? res.entry : m)));
      setNotesSavedIds((prev) => ({ ...prev, [questionId]: true }));
      window.setTimeout(() => {
        setNotesSavedIds((prev) => ({ ...prev, [questionId]: false }));
      }, 2000);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to save notes');
    }
  }

  function openMistakeRetry(entry: MistakeNotebookEntry) {
    setRetryEntry(entry);
    setRetrySelection([]);
    setRetryQrocText('');
    setRetryQrocReveal(null);
    setRetryResult(null);
  }

  async function handleRevealMistakeQroc() {
    if (!retryEntry || retryEntry.question.questionType !== 'QROC' || retryQrocRevealing) return;
    setRetryQrocRevealing(true);
    setErrorMsg(null);
    try {
      const reveal = await apiFetch<QrocRevealResponse>(
        `/api/mistakes/${retryEntry.questionId}/qroc-reveal`,
        { method: 'POST' }
      );
      setRetryQrocReveal(reveal);
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to reveal model answer');
    } finally {
      setRetryQrocRevealing(false);
    }
  }

  async function handleSubmitMistakeQrocSelfGrade(selfGradeScore: QrocSelfGradeScore) {
    if (!retryEntry || retrySubmitting) return;
    setRetrySubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        isCorrect: boolean;
        earnedScore: number;
        correctLabels: OptionLabel[];
        modelAnswer?: string;
        keywords?: string[];
        studentAnswerText?: string;
        explanation: string;
        mistakeEntry: MistakeNotebookEntry;
      }>(`/api/mistakes/${retryEntry.questionId}/retry`, {
        method: 'POST',
        body: JSON.stringify({
          studentAnswerText: retryQrocText,
          selfGradeScore,
        }),
      });
      setRetryResult(res);
      void loadMistakes();
      void loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Retry submission failed');
    } finally {
      setRetrySubmitting(false);
    }
  }

  async function handleSubmitMistakeRetry() {
    if (!retryEntry || retrySelection.length === 0 || retrySubmitting) return;
    setRetrySubmitting(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        isCorrect: boolean;
        earnedScore: number;
        correctLabels: OptionLabel[];
        explanation: string;
        mistakeEntry: MistakeNotebookEntry;
      }>(`/api/mistakes/${retryEntry.questionId}/retry`, {
        method: 'POST',
        body: JSON.stringify({ selectedLabels: retrySelection }),
      });
      setRetryResult(res);
      void loadMistakes();
      void loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Retry submission failed');
    } finally {
      setRetrySubmitting(false);
    }
  }

  async function handleCreateFlashcardFromMistake(entry: MistakeNotebookEntry) {
    if (createdCardQuestionIds[entry.questionId]) return;
    setErrorMsg(null);
    try {
      await apiFetch('/api/flashcards/from-question', {
        method: 'POST',
        body: JSON.stringify({
          questionId: entry.questionId,
          includeHints: true,
          customNotes: notesDraft[entry.questionId]?.trim() || undefined,
        }),
      });
      setCreatedCardQuestionIds((prev) => ({ ...prev, [entry.questionId]: true }));
      void loadDecks();
      void loadDashboard();
    } catch (err) {
      setErrorMsg(err instanceof ApiClientError ? err.message : 'Unable to create flashcard');
    }
  }

  const deckModuleChapters = useMemo(
    () => flattenModuleChapters(modules.find((m) => m.id === deckModuleId), locale),
    [modules, deckModuleId, locale]
  );
  const selectedDeckChapters = useMemo(
    () => flattenModuleChapters(modules.find((m) => m.id === selectedDeck?.moduleId), locale),
    [modules, selectedDeck, locale]
  );

  function renderStateLabel(stateLabel: FlashcardItem['cardState']['stateLabel']): string {
    if (stateLabel === 'new') return t('revise.stateNew');
    if (stateLabel === 'learning') return t('revise.stateLearning');
    if (stateLabel === 'review') return t('revise.stateReview');
    return t('revise.stateRelearning');
  }

  function renderRatingLabel(rating: number): string {
    if (rating === 1) return t('revise.ratingAgain');
    if (rating === 2) return t('revise.ratingHard');
    if (rating === 3) return t('revise.ratingGood');
    return t('revise.ratingEasy');
  }

  function renderRevisionKindLabel(kind: RevisionItemKind): string {
    if (kind === 'flashcard') return t('revise.kindFlashcard');
    if (kind === 'mistake_question') return t('revise.kindMistake');
    if (kind === 'weak_chapter_question') return t('revise.kindWeakChapter');
    return t('revise.kindExamPriority');
  }

  function renderMistakeStatusLabel(status: 'open' | 'learning' | 'mastered'): string {
    if (status === 'open') return t('revise.statusOpen');
    if (status === 'learning') return t('revise.statusLearning');
    return t('revise.statusMastered');
  }

  const canStartSmartRevision = Boolean(dashboard?.revisionAvailability?.canStartSession);

  return (
    <div className="space-y-6">
      <div className="ph-card ph-hero-surface relative overflow-hidden p-5 sm:p-6">
        <div aria-hidden="true" className="ph-hero-dots pointer-events-none absolute inset-0" />
        <div className="relative z-10 space-y-1.5">
          <p className="text-xs font-mono-tabular font-semibold text-[var(--ph-primary)]">
            {t('revise.phaseBadge')}
          </p>
          <h1 className="text-2xl font-bold tracking-tight">{t('revise.title')}</h1>
          <p className="text-sm text-[var(--ph-text-muted)]">{t('revise.subtitle')}</p>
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
        onValueChange={(v) => setTab(v as 'dashboard' | 'smart' | 'flashcards' | 'mistakes')}
      >
        <TabsList>
          <TabsTrigger value="dashboard">{t('revise.tabDashboard')}</TabsTrigger>
          <TabsTrigger value="smart">{t('revise.tabSmartRevision')}</TabsTrigger>
          <TabsTrigger value="flashcards">
            {t('revise.tabFlashcards')} ({decks.length})
          </TabsTrigger>
          <TabsTrigger value="mistakes">
            {t('revise.tabMistakes')} ({mistakeCounts.open + mistakeCounts.learning})
          </TabsTrigger>
        </TabsList>

        {/* ==================================================================== */}
        {/* TAB 1: LEARNING DASHBOARD                                            */}
        {/* ==================================================================== */}
        <TabsContent value="dashboard" className="mt-6 space-y-6">
          {loadingDashboard && !dashboard ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-8 text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : dashboard ? (
            <>
              {/* 4 Key Metrics */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('revise.cardsDueToday')}
                  </p>
                  <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-primary)]">
                    {dashboard.cardsDueToday}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
                    {t('revise.cardsDueNow')}: {dashboard.cardsDueNow}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('revise.cardsReviewedToday')}
                  </p>
                  <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-success)]">
                    {dashboard.cardsReviewedToday}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
                    {t('practice.summaryAnswered')}: {dashboard.questionsAnsweredToday}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                    {t('revise.mistakesTitle')}
                  </p>
                  <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-danger)]">
                    {dashboard.mistakesSummary.open}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ph-text-subtle)] font-mono-tabular">
                    {dashboard.mistakesSummary.learning} {t('revise.statusLearning').toLowerCase()} ·{' '}
                    {dashboard.mistakesSummary.mastered} {t('revise.statusMastered').toLowerCase()}
                  </p>
                </div>

                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5">
                  <p className="text-xs font-medium text-[var(--ph-text-muted)] flex items-center gap-1.5">
                    <Flame className="w-3.5 h-3.5 text-[var(--ph-accent)]" />
                    <span>{t('revise.currentStreakDays')}</span>
                  </p>
                  <p className="mt-2 text-3xl font-bold font-mono-tabular text-[var(--ph-accent)]">
                    {dashboard.currentStreakDays}{' '}
                    <span className="text-sm font-medium text-[var(--ph-text-muted)]">
                      {t('revise.streakUnit')}
                    </span>
                  </p>
                </div>
              </div>

              {/* Daily Target + Quick Smart Revision Launch */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <section className="lg:col-span-5 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-semibold flex items-center gap-2">
                      <Target className="w-4 h-4 text-[var(--ph-primary)]" />
                      <span>{t('revise.dailyGoalProgress')}</span>
                    </h2>
                    <span className="text-xs font-mono-tabular font-semibold text-[var(--ph-primary)]">
                      {t('revise.dailyTargetLabel', {
                        done: dashboard.cardsReviewedToday + dashboard.questionsAnsweredToday,
                        target: dashboard.dailyTarget,
                        percent: Math.round(dashboard.dailyProgressPercent),
                      })}
                    </span>
                  </div>
                  <progress
                    aria-label={t('revise.dailyGoalProgress')}
                    max={100}
                    value={Math.min(100, Math.round(dashboard.dailyProgressPercent))}
                    className="block h-2.5 w-full appearance-none rounded-full overflow-hidden bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-value]:bg-[var(--ph-primary)] [&::-webkit-progress-value]:rounded-full [&::-moz-progress-bar]:bg-[var(--ph-primary)] [&::-moz-progress-bar]:rounded-full"
                  />
                  {dashboard.activeRevisionSession ? (
                    <div className="pt-2 border-t border-[var(--ph-border)] flex items-center justify-between gap-3">
                      <span className="text-xs text-[var(--ph-text-muted)] font-mono-tabular">
                        {dashboard.activeRevisionSession.durationMinutes} min ·{' '}
                        {dashboard.activeRevisionSession.completedItemCount}/
                        {dashboard.activeRevisionSession.totalItems}
                      </span>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          handleResumeRevision(dashboard.activeRevisionSession!.id)
                        }
                      >
                        {t('revise.resumeRevisionBtn', {
                          done: dashboard.activeRevisionSession.completedItemCount,
                          total: dashboard.activeRevisionSession.totalItems,
                        })}
                      </Button>
                    </div>
                  ) : null}
                </section>

                <section className="lg:col-span-7 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                  <div className="space-y-1">
                    <h2 className="text-base font-semibold flex items-center gap-2">
                      <BrainCircuit className="w-4 h-4 text-[var(--ph-primary)]" />
                      <span>{t('revise.quickLaunchTitle')}</span>
                    </h2>
                    <p className="text-xs text-[var(--ph-text-muted)]">
                      {t('revise.quickLaunchDesc')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <Button
                      disabled={revSubmitting || !canStartSmartRevision}
                      onClick={() => void handleStartSmartRevision(10)}
                    >
                      <Clock className="w-4 h-4" />
                      <span>{t('revise.start10Min')}</span>
                    </Button>
                    <Button
                      variant="secondary"
                      disabled={revSubmitting || !canStartSmartRevision}
                      onClick={() => void handleStartSmartRevision(20)}
                    >
                      <Clock className="w-4 h-4" />
                      <span>{t('revise.start20Min')}</span>
                    </Button>
                    <Button
                      variant="outline"
                      disabled={revSubmitting || !canStartSmartRevision}
                      onClick={() => void handleStartSmartRevision(40)}
                    >
                      <Clock className="w-4 h-4" />
                      <span>{t('revise.start40Min')}</span>
                    </Button>
                  </div>
                  {!canStartSmartRevision ? (
                    <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-3">
                      <p className="text-xs text-[var(--ph-text-muted)] leading-relaxed">
                        {t('revise.emptyPoolDesc')}
                      </p>
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => setTab('flashcards')}
                        >
                          {t('revise.emptyPoolCreateCardCta')}
                        </Button>
                        {onNavigate ? (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => onNavigate('practice')}
                            >
                              {t('revise.emptyPoolPracticeCta')}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                onNavigate('library', { libraryTab: 'curriculum' })
                              }
                            >
                              {t('revise.emptyPoolCurriculumCta')}
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </section>
              </div>

              {/* 7-Day Upcoming Schedule & Chapter Progress */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <section className="lg:col-span-6 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                  <h2 className="text-base font-semibold flex items-center gap-2">
                    <Calendar className="w-4 h-4 text-[var(--ph-primary)]" />
                    <span>{t('revise.upcomingScheduleTitle')}</span>
                  </h2>
                  {dashboard.upcomingSchedule.length === 0 ? (
                    <p className="text-sm text-[var(--ph-text-muted)]">
                      {t('revise.noScheduleData')}
                    </p>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm text-start border-collapse">
                        <thead>
                          <tr className="border-b border-[var(--ph-border)] text-xs text-[var(--ph-text-muted)]">
                            <th className="py-2 font-semibold text-start">
                              {t('revise.scheduleDateCol')}
                            </th>
                            <th className="py-2 font-semibold text-start">
                              {t('revise.scheduleFlashcardsCol')}
                            </th>
                            <th className="py-2 font-semibold text-start">
                              {t('revise.scheduleMistakesCol')}
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {dashboard.upcomingSchedule.map((day) => (
                            <tr
                              key={day.date}
                              className="border-b border-[var(--ph-border)] last:border-b-0"
                            >
                              <td className="py-2.5 font-medium">
                                {formatLocalScheduleDate(day.date, locale)}
                              </td>
                              <td className="py-2.5 font-mono-tabular text-[var(--ph-primary)] font-semibold">
                                {day.dueFlashcards}
                              </td>
                              <td className="py-2.5 font-mono-tabular text-[var(--ph-accent)] font-semibold">
                                {day.dueMistakes}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>

                <section className="lg:col-span-6 rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                  <h2 className="text-base font-semibold">{t('revise.chapterMasteryTitle')}</h2>
                  {dashboard.chapterProgress.length === 0 ? (
                    <p className="text-sm text-[var(--ph-text-muted)]">
                      {t('revise.noChapterMastery')}
                    </p>
                  ) : (
                    <div className="space-y-3">
                      {dashboard.chapterProgress.map((ch) => (
                        <div key={ch.chapterId} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-medium truncate">
                              <span className="font-mono-tabular text-[var(--ph-primary)] me-1.5">
                                {ch.moduleCode}
                              </span>
                              {locale === 'ar' ? ch.chapterTitleAr : ch.chapterTitleFr}
                            </span>
                            <span className="font-mono-tabular font-semibold shrink-0">
                              {Math.round(ch.masteryPercent)}% ({ch.sampleCount})
                            </span>
                          </div>
                          <progress
                            max={100}
                            value={Math.min(100, Math.round(ch.masteryPercent))}
                            className="block h-1.5 w-full appearance-none rounded-full overflow-hidden bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:bg-[var(--ph-surface-subtle)] [&::-webkit-progress-value]:bg-[var(--ph-primary)] [&::-moz-progress-bar]:bg-[var(--ph-primary)]"
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>

              {/* Study Goals & Exam Targets */}
              <section className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
                <h2 className="text-base font-semibold">{t('revise.goalsTitle')}</h2>

                <form
                  onSubmit={handleCreateGoal}
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3 items-end"
                >
                  <div className="lg:col-span-3">
                    <label htmlFor="goal-title" className="block text-xs font-medium mb-1">
                      {t('revise.goalTitleLabel')}
                    </label>
                    <Input
                      id="goal-title"
                      required
                      placeholder={t('revise.goalTitlePlaceholder')}
                      value={goalTitle}
                      onChange={(e) => setGoalTitle(e.target.value)}
                    />
                  </div>
                  <div className="lg:col-span-3">
                    <label htmlFor="goal-module" className="block text-xs font-medium mb-1">
                      {t('revise.goalModuleLabel')}
                    </label>
                    <SelectField
                      id="goal-module"
                      value={goalModuleId}
                      onChange={(e) => setGoalModuleId(e.target.value)}
                    >
                      <option value="">{t('revise.goalModuleAny')}</option>
                      {modules.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                        </option>
                      ))}
                    </SelectField>
                  </div>
                  <div className="lg:col-span-2">
                    <label htmlFor="goal-date" className="block text-xs font-medium mb-1">
                      {t('revise.goalDateLabel')}
                    </label>
                    <Input
                      id="goal-date"
                      type="date"
                      value={goalTargetDate}
                      onChange={(e) => setGoalTargetDate(e.target.value)}
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <label htmlFor="goal-target" className="block text-xs font-medium mb-1">
                      {t('revise.goalDailyTargetLabel')}
                    </label>
                    <Input
                      id="goal-target"
                      type="number"
                      min={5}
                      max={200}
                      value={goalDailyTarget}
                      onChange={(e) => setGoalDailyTarget(e.target.value)}
                    />
                  </div>
                  <div className="lg:col-span-2">
                    <Button type="submit" disabled={savingGoal} className="w-full">
                      <Plus className="w-4 h-4" />
                      <span>{t('revise.createGoalBtn')}</span>
                    </Button>
                  </div>
                </form>

                {dashboard.goals.length === 0 ? (
                  <p className="text-sm text-[var(--ph-text-muted)]">{t('revise.noGoals')}</p>
                ) : (
                  <div className="divide-y divide-[var(--ph-border)] border-t border-[var(--ph-border)]">
                    {dashboard.goals.map((g) => (
                      <div
                        key={g.id}
                        className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm"
                      >
                        <div className="space-y-0.5">
                          <p className="font-semibold">{g.title}</p>
                          <p className="text-xs text-[var(--ph-text-muted)] font-mono-tabular flex flex-wrap items-center gap-2">
                            {g.moduleCode ? <span>{g.moduleCode}</span> : null}
                            {g.moduleCode && g.targetDate ? <span aria-hidden="true">·</span> : null}
                            {g.targetDate ? <span>{g.targetDate}</span> : null}
                            {g.moduleCode || g.targetDate ? <span aria-hidden="true">·</span> : null}
                            <span>{g.dailyQuestionTarget}/j</span>
                          </p>
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => void handleDeleteGoal(g.id)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>{t('revise.deleteGoalBtn')}</span>
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : null}
        </TabsContent>

        {/* ==================================================================== */}
        {/* TAB 2: SMART REVISION QUEUE                                          */}
        {/* ==================================================================== */}
        <TabsContent value="smart" className="mt-6 space-y-6">
          {!activeRevision ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-5">
              <div className="space-y-1.5">
                <h2 className="text-lg font-bold">{t('revise.smartTitle')}</h2>
                <p className="text-sm text-[var(--ph-text-muted)]">{t('revise.smartDesc')}</p>
              </div>

              {dashboard && !canStartSmartRevision ? (
                <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-4 space-y-3">
                  <p className="text-sm text-[var(--ph-text-muted)] leading-relaxed">
                    {t('revise.emptyPoolDesc')}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setTab('flashcards')}
                    >
                      {t('revise.emptyPoolCreateCardCta')}
                    </Button>
                    {onNavigate ? (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onNavigate('practice')}
                        >
                          {t('revise.emptyPoolPracticeCta')}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => onNavigate('library', { libraryTab: 'curriculum' })}
                        >
                          {t('revise.emptyPoolCurriculumCta')}
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {(
                  [
                    {
                      duration: 10 as const,
                      title: t('revise.start10Min'),
                      desc: t('revise.duration10Desc'),
                    },
                    {
                      duration: 20 as const,
                      title: t('revise.start20Min'),
                      desc: t('revise.duration20Desc'),
                    },
                    {
                      duration: 40 as const,
                      title: t('revise.start40Min'),
                      desc: t('revise.duration40Desc'),
                    },
                  ] as const
                ).map((opt) => (
                  <div
                    key={opt.duration}
                    className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-1">
                      <p className="text-base font-bold font-mono-tabular text-[var(--ph-primary)]">
                        {opt.title}
                      </p>
                      <p className="text-xs text-[var(--ph-text-muted)]">{opt.desc}</p>
                    </div>
                    <Button
                      disabled={revSubmitting || !canStartSmartRevision}
                      onClick={() => void handleStartSmartRevision(opt.duration)}
                    >
                      <span>{t('revise.startSmartBtn')}</span>
                      <NextIcon className="w-4 h-4" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          ) : activeRevision.status === 'completed' ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-4">
              <div className="flex items-center gap-2 text-[var(--ph-success)]">
                <CheckCircle2 className="w-6 h-6" />
                <h2 className="text-xl font-bold">{t('revise.completedSummaryTitle')}</h2>
              </div>
              <p className="text-sm text-[var(--ph-text-muted)]">
                {t('revise.completedSummaryDesc', {
                  done: activeRevision.completedItemCount,
                  total: activeRevision.totalItems,
                })}
              </p>
              <Button
                onClick={() => {
                  setActiveRevision(null);
                  void loadDashboard();
                }}
              >
                {t('revise.backToSmartLauncher')}
              </Button>
            </div>
          ) : (
            (() => {
              const currentItem = activeRevision.items[revItemIndex];
              if (!currentItem) return null;

              return (
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-6">
                  {/* Runner Top Bar */}
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-4">
                    <div className="space-y-1">
                      <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {t('revise.itemProgress', {
                            current: revItemIndex + 1,
                            total: activeRevision.totalItems,
                          })}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{renderRevisionKindLabel(currentItem.itemKind)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono-tabular">
                          {activeRevision.durationMinutes} {t('exams.minutesUnit')}
                        </span>
                      </div>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setActiveRevision(null)}
                    >
                      <BackIcon className="w-4 h-4" />
                      <span>{t('revise.backToSmartLauncher')}</span>
                    </Button>
                  </div>

                  <progress
                    max={Math.max(1, activeRevision.totalItems)}
                    value={activeRevision.completedItemCount}
                    className="block h-1.5 w-full appearance-none rounded-full overflow-hidden bg-[var(--ph-surface-subtle)] [&::-webkit-progress-bar]:bg-[var(--ph-surface-subtle)] [&::-webkit-progress-value]:bg-[var(--ph-primary)] [&::-moz-progress-bar]:bg-[var(--ph-primary)]"
                  />

                  {currentItem.itemKind === 'flashcard' && currentItem.flashcard ? (
                    <div className="space-y-5">
                      <div className="text-xs text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2">
                        {currentItem.flashcard.moduleCode ? (
                          <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                            {currentItem.flashcard.moduleCode}
                          </span>
                        ) : null}
                        <span>
                          {locale === 'ar'
                            ? currentItem.flashcard.deckTitleAr
                            : currentItem.flashcard.deckTitleFr}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{renderStateLabel(currentItem.flashcard.cardState.stateLabel)}</span>
                      </div>

                      <div
                        dir={currentItem.flashcard.language === 'ar' ? 'rtl' : 'ltr'}
                        className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-6 space-y-4"
                      >
                        <div className="text-base sm:text-lg font-semibold leading-relaxed">
                          <RichMathText
                            content={currentItem.flashcard.frontText}
                            dir={currentItem.flashcard.language === 'ar' ? 'rtl' : 'ltr'}
                          />
                        </div>

                        {currentItem.flashcard.hints && !revCardFlipped ? (
                          <div>
                            {!revShowHints ? (
                              <button
                                type="button"
                                onClick={() => setRevShowHints(true)}
                                className="text-xs font-medium text-[var(--ph-accent)] hover:underline cursor-pointer"
                              >
                                {t('revise.showHints')}
                              </button>
                            ) : (
                              <div className="text-xs text-[var(--ph-accent)] border-t border-[var(--ph-border)] pt-2">
                                <RichMathText
                                  content={currentItem.flashcard.hints}
                                  dir={currentItem.flashcard.language === 'ar' ? 'rtl' : 'ltr'}
                                />
                              </div>
                            )}
                          </div>
                        ) : null}

                        {revCardFlipped ? (
                          <div className="border-t border-[var(--ph-border)] pt-4 space-y-2">
                            <RichMathText
                              content={currentItem.flashcard.backText}
                              dir={currentItem.flashcard.language === 'ar' ? 'rtl' : 'ltr'}
                              className="text-sm leading-relaxed text-[var(--ph-text)]"
                            />
                          </div>
                        ) : null}
                      </div>

                      {!revCardFlipped ? (
                        <Button onClick={() => setRevCardFlipped(true)}>
                          {t('revise.flipToBack')}
                        </Button>
                      ) : (
                        <div className="space-y-3">
                          <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                            {t('revise.ratePrompt')}
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                            {currentItem.flashcard.ratingPreviews.map((prev) => (
                              <button
                                key={prev.rating}
                                type="button"
                                disabled={revSubmitting}
                                onClick={() => void handleRateRevisionFlashcard(prev.rating)}
                                className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-primary)] px-3 py-2.5 text-center space-y-0.5 cursor-pointer disabled:opacity-50"
                              >
                                <span className="block text-sm font-semibold">
                                  {renderRatingLabel(prev.rating)}
                                </span>
                                <span className="block text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                                  {formatIntervalLabel(prev, t)}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  ) : currentItem.question ? (
                    <div className="space-y-5">
                      <div className="text-xs text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2">
                        <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                          {currentItem.question.moduleCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{currentItem.question.questionType}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('practice.difficultyLabel', {
                            level: currentItem.question.difficulty,
                          })}
                        </span>
                        {currentItem.question.questionType === 'QROC' &&
                        currentItem.question.hasOfficialCorrige === false ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span
                              data-testid="revise-sans-corrige-badge"
                              className="inline-flex items-center px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-semibold"
                            >
                              {t('practice.sansCorrigeBadge')}
                            </span>
                          </>
                        ) : null}
                        <button
                          type="button"
                          data-testid="revise-report-btn"
                          onClick={() => {
                            setReportNotice(null);
                            setReportQuestionTarget({
                              id: currentItem.question!.id,
                              moduleCode: currentItem.question!.moduleCode,
                              questionType: currentItem.question!.questionType,
                              stem: currentItem.question!.stem,
                            });
                          }}
                          className="ms-auto inline-flex items-center gap-1 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-danger)] cursor-pointer"
                        >
                          <Flag className="w-3.5 h-3.5" />
                          <span>{t('report.buttonLabel')}</span>
                        </button>
                      </div>

                      <QuestionDiagramViewer
                        imageUrl={currentItem.question.attachedImageUrl || currentItem.question.imageUrl}
                        secondaryImageUrl={currentItem.question.secondaryImageUrl}
                        cropRect={currentItem.question.sourcePageCrop}
                      />

                      <div
                        dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                        className="text-base sm:text-lg font-medium leading-relaxed"
                      >
                        <RichMathText
                          content={currentItem.question.stem}
                          dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                        />
                      </div>

                      {currentItem.question.questionType === 'QROC' ? (
                        <div className="space-y-4">
                          <p className="text-xs text-[var(--ph-text-muted)]">
                            {t('practice.qrocPrompt')}
                          </p>
                          <TextArea
                            id={`rev-qroc-${currentItem.id}`}
                            dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                            rows={4}
                            disabled={currentItem.completedAt !== null || revSubmitting}
                            value={
                              currentItem.completedAt
                                ? (currentItem.studentAnswerText ?? '')
                                : revQrocText
                            }
                            onChange={(e) => setRevQrocText(e.target.value)}
                            placeholder={t('practice.qrocAnswerPlaceholder')}
                          />

                          {!currentItem.completedAt ? (
                            currentItem.question.hasOfficialCorrige === false ? (
                              <div className="space-y-4">
                                <QuestionAiTutorPanel
                                  questionId={currentItem.question.id}
                                  questionLanguage={currentItem.question.language}
                                  hasOfficialCorrige={false}
                                  initialAiSolution={currentItem.question.aiSolution}
                                  initialAiSolutionUpdatedAt={
                                    currentItem.question.aiSolutionUpdatedAt
                                  }
                                  studentAttemptText={revQrocText}
                                  onSolutionLoaded={(res: AiSolveResponse) => {
                                    setActiveRevision((prev) =>
                                      prev
                                        ? {
                                            ...prev,
                                            items: prev.items.map((it) =>
                                              it.question && it.question.id === res.questionId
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
                                  <p className="text-xs font-semibold">
                                    {t('practice.aiTutorSelfGradeAfterNotice')}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                      size="sm"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(1)}
                                    >
                                      <CheckCircle2 className="w-4 h-4" />
                                      <span>{t('practice.qrocGradeFull')}</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(0.5)}
                                    >
                                      <span>{t('practice.qrocGradePartial')}</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(0)}
                                    >
                                      <XCircle className="w-4 h-4" />
                                      <span>{t('practice.qrocGradeWrong')}</span>
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            ) : revQrocRevealMap[currentItem.id] ? (
                              <div className="rounded-xl border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-4 space-y-3.5">
                                <div className="space-y-1">
                                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ph-primary)]">
                                    {t('practice.qrocModelAnswerTitle')}
                                  </p>
                                  <RichMathText
                                    content={
                                      revQrocRevealMap[currentItem.id]!.modelAnswer.trim() ||
                                      t('practice.qrocEmptyModelAnswerNotice')
                                    }
                                    dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                                    className="text-sm font-medium leading-relaxed"
                                  />
                                </div>

                                {revQrocRevealMap[currentItem.id]!.keywords.length > 0 ? (
                                  <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--ph-border)] pt-3">
                                    <span className="text-xs font-semibold text-[var(--ph-text-muted)]">
                                      {t('practice.qrocKeywordsTitle')}:
                                    </span>
                                    {revQrocRevealMap[currentItem.id]!.keywords.map((kw, kwIdx) => (
                                      <span
                                        key={`${kw}-${kwIdx}`}
                                        className="px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs"
                                      >
                                        {kw}
                                      </span>
                                    ))}
                                  </div>
                                ) : null}

                                <div className="border-t border-[var(--ph-border)] pt-3 space-y-2">
                                  <p className="text-xs font-semibold">
                                    {t('practice.qrocSelfGradePrompt')}
                                  </p>
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                      size="sm"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(1)}
                                    >
                                      <CheckCircle2 className="w-4 h-4" />
                                      <span>{t('practice.qrocGradeFull')}</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(0.5)}
                                    >
                                      <span>{t('practice.qrocGradePartial')}</span>
                                    </Button>
                                    <Button
                                      size="sm"
                                      variant="outline"
                                      disabled={revSubmitting}
                                      onClick={() => void handleSubmitRevisionQrocSelfGrade(0)}
                                    >
                                      <XCircle className="w-4 h-4" />
                                      <span>{t('practice.qrocGradeWrong')}</span>
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            ) : (
                              <Button
                                variant="secondary"
                                disabled={revQrocRevealing || revSubmitting}
                                onClick={() => void handleRevealRevisionQroc(currentItem.id)}
                              >
                                {revQrocRevealing
                                  ? t('practice.qrocRevealingBtn')
                                  : t('practice.qrocRevealBtn')}
                              </Button>
                            )
                          ) : null}
                        </div>
                      ) : (
                        <div
                          dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                          className="space-y-2"
                        >
                          {currentItem.question.options.map((opt) => {
                            const isDone = currentItem.completedAt !== null;
                            const activeSel = isDone
                              ? currentItem.selectedLabels
                              : revDraftSelection;
                            const isSelected = activeSel.includes(opt.label);
                            const isCorrectOpt = isDone
                              ? currentItem.correctLabels?.includes(opt.label) ?? false
                              : false;

                            let rowStyle =
                              'border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-border-strong)]';
                            if (!isDone && isSelected) {
                              rowStyle = 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]';
                            } else if (isDone && isCorrectOpt) {
                              rowStyle = 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]';
                            } else if (isDone && isSelected && !isCorrectOpt) {
                              rowStyle = 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]';
                            }

                            return (
                              <button
                                key={opt.label}
                                type="button"
                                disabled={isDone || revSubmitting}
                                onClick={() => {
                                  if (currentItem.question?.questionType === 'QCS') {
                                    setRevDraftSelection([opt.label]);
                                  } else {
                                    setRevDraftSelection((prev) =>
                                      prev.includes(opt.label)
                                        ? prev.filter((l) => l !== opt.label)
                                        : [...prev, opt.label]
                                    );
                                  }
                                }}
                                className={`w-full text-start rounded-lg border px-4 py-3 flex items-start gap-3 ${
                                  isDone ? 'cursor-default' : 'cursor-pointer'
                                } ${rowStyle}`}
                              >
                                <span
                                  className={`mt-0.5 w-5 h-5 shrink-0 flex items-center justify-center border text-xs font-mono-tabular ${
                                    currentItem.question?.questionType === 'QCS'
                                      ? 'rounded-full'
                                      : 'rounded'
                                  } ${
                                    isSelected
                                      ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                                      : 'border-[var(--ph-border-strong)]'
                                  }`}
                                >
                                  {isSelected ? <Check className="w-3.5 h-3.5" /> : null}
                                </span>
                                <span className="flex-1 text-sm">
                                  <strong className="font-mono-tabular me-2">{opt.label}.</strong>
                                  <RichMathText
                                    inline
                                    content={opt.optionText}
                                    dir={currentItem.question?.language === 'ar' ? 'rtl' : 'ltr'}
                                  />
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {currentItem.completedAt ? (
                        <div className="space-y-4">
                          <div
                            className={`rounded-lg border p-4 space-y-2 ${
                              currentItem.isCorrect
                                ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                                : (currentItem.earnedScore ?? 0) > 0
                                  ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                                  : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                            }`}
                          >
                            <p className="text-sm font-semibold">
                              {currentItem.question.questionType === 'QROC' &&
                              currentItem.earnedScore === 0.5
                                ? t('practice.qrocSavedPartialNotice')
                                : currentItem.isCorrect
                                  ? t('practice.correctFeedback')
                                  : t('practice.incorrectFeedback')}
                            </p>
                            {currentItem.question.questionType === 'QROC' ? (
                              currentItem.question.hasOfficialCorrige === false ? (
                                <QuestionAiTutorPanel
                                  compact
                                  allowAttemptEvaluation={false}
                                  questionId={currentItem.question.id}
                                  questionLanguage={currentItem.question.language}
                                  hasOfficialCorrige={false}
                                  initialAiSolution={currentItem.question.aiSolution}
                                  initialAiSolutionUpdatedAt={
                                    currentItem.question.aiSolutionUpdatedAt
                                  }
                                />
                              ) : (
                                <div className="space-y-1 text-xs">
                                  <p className="font-semibold text-[var(--ph-text-muted)]">
                                    {t('practice.qrocModelAnswerTitle')}
                                  </p>
                                  <RichMathText
                                    content={
                                      currentItem.modelAnswer?.trim() ||
                                      t('practice.qrocEmptyModelAnswerNotice')
                                    }
                                    dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                                    className="text-sm"
                                  />
                                </div>
                              )
                            ) : (
                              <p className="text-xs font-mono-tabular">
                                {t('practice.correctAnswerLabel')}:{' '}
                                {currentItem.correctLabels?.join(', ')}
                              </p>
                            )}
                            <RichMathText
                              content={
                                formatCleanQuestionExplanation(currentItem.explanation) ||
                                t('practice.noExplanation')
                              }
                              dir={currentItem.question.language === 'ar' ? 'rtl' : 'ltr'}
                              className="text-sm"
                            />
                          </div>
                          <Button
                            onClick={() => {
                              const nextIncomplete = activeRevision.items.findIndex(
                                (it, idx) => idx > revItemIndex && it.completedAt === null
                              );
                              const fallbackIncomplete = activeRevision.items.findIndex(
                                (it) => it.completedAt === null
                              );
                              const targetIdx =
                                nextIncomplete >= 0 ? nextIncomplete : fallbackIncomplete;
                              if (targetIdx >= 0) {
                                setRevItemIndex(targetIdx);
                                setRevDraftSelection([]);
                                setRevQrocText('');
                                setRevCardFlipped(false);
                                setRevShowHints(false);
                              }
                            }}
                          >
                            <span>{t('practice.nextQuestion')}</span>
                            <NextIcon className="w-4 h-4" />
                          </Button>
                        </div>
                      ) : currentItem.question.questionType !== 'QROC' ? (
                        <Button
                          disabled={revDraftSelection.length === 0 || revSubmitting}
                          onClick={() => void handleSubmitRevisionQuestion()}
                        >
                          {t('practice.submitAnswer')}
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })()
          )}
        </TabsContent>

        {/* ==================================================================== */}
        {/* TAB 3: FLASHCARDS & DECKS                                            */}
        {/* ==================================================================== */}
        <TabsContent value="flashcards" className="mt-6 space-y-6">
          {studyQueue && selectedDeck ? (
            /* FSRS DUE STUDY RUNNER */
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ph-border)] pb-4">
                <div>
                  <h2 className="text-base font-semibold">
                    {locale === 'ar' ? selectedDeck.titleAr : selectedDeck.titleFr}
                  </h2>
                  <p className="text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                    {t('revise.deckDueCount', { count: studyQueue.length })}
                  </p>
                </div>
                <Button variant="outline" size="sm" onClick={() => setStudyQueue(null)}>
                  <BackIcon className="w-4 h-4" />
                  <span>{t('revise.backToDecks')}</span>
                </Button>
              </div>

              {studyQueue.length === 0 ? (
                <div className="py-8 text-center space-y-3">
                  <CheckCircle2 className="w-8 h-8 mx-auto text-[var(--ph-success)]" />
                  <p className="text-sm text-[var(--ph-text-muted)]">{t('revise.noDueCards')}</p>
                  <Button variant="outline" onClick={() => setStudyQueue(null)}>
                    {t('revise.backToDecks')}
                  </Button>
                </div>
              ) : (
                (() => {
                  const card = studyQueue[0]!;
                  return (
                    <div className="space-y-5">
                      <div className="text-xs text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2 font-mono-tabular">
                        <span>{renderStateLabel(card.cardState.stateLabel)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.repsLabel')}: {card.cardState.reps}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.lapsesLabel')}: {card.cardState.lapses}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.dueLabel')}:{' '}
                          {formatLocalDateTime(card.cardState.dueAt, locale)}
                        </span>
                      </div>

                      <div
                        dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                        className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-6 space-y-4"
                      >
                        <div className="text-base sm:text-lg font-semibold leading-relaxed">
                          <RichMathText
                            content={card.frontText}
                            dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                          />
                        </div>

                        {card.hints && !studyCardFlipped ? (
                          <div>
                            {!studyShowHints ? (
                              <button
                                type="button"
                                onClick={() => setStudyShowHints(true)}
                                className="text-xs font-medium text-[var(--ph-accent)] hover:underline cursor-pointer"
                              >
                                {t('revise.showHints')}
                              </button>
                            ) : (
                              <div className="text-xs text-[var(--ph-accent)] border-t border-[var(--ph-border)] pt-2">
                                <RichMathText
                                  content={card.hints}
                                  dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                                />
                              </div>
                            )}
                          </div>
                        ) : null}

                        {studyCardFlipped ? (
                          <div className="border-t border-[var(--ph-border)] pt-4 space-y-2">
                            <RichMathText
                              content={card.backText}
                              dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                              className="text-sm leading-relaxed"
                            />
                          </div>
                        ) : null}
                      </div>

                      {!studyCardFlipped ? (
                        <Button onClick={() => setStudyCardFlipped(true)}>
                          {t('revise.flipToBack')}
                        </Button>
                      ) : (
                        <div className="space-y-3">
                          <p className="text-xs font-medium text-[var(--ph-text-muted)]">
                            {t('revise.ratePrompt')}
                          </p>
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                            {card.ratingPreviews.map((prev) => (
                              <button
                                key={prev.rating}
                                type="button"
                                disabled={studySubmitting}
                                onClick={() => void handleRateStudyCard(card, prev.rating)}
                                className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-primary)] px-3 py-2.5 text-center space-y-0.5 cursor-pointer disabled:opacity-50"
                              >
                                <span className="block text-sm font-semibold">
                                  {renderRatingLabel(prev.rating)}
                                </span>
                                <span className="block text-xs font-mono-tabular text-[var(--ph-text-muted)]">
                                  {formatIntervalLabel(prev, t)}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()
              )}
            </div>
          ) : selectedDeck ? (
            /* DECK CARDS BROWSER */
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSelectedDeck(null)}
                      className="inline-flex items-center gap-1 font-medium text-[var(--ph-primary)] hover:underline cursor-pointer"
                    >
                      <BackIcon className="w-3.5 h-3.5" />
                      <span>{t('revise.backToDecks')}</span>
                    </button>
                    <span aria-hidden="true">·</span>
                    <span>
                      {selectedDeck.isOfficial
                        ? t('revise.officialDeckLabel')
                        : t('revise.personalDeckLabel')}
                    </span>
                  </div>
                  <h2 className="text-lg font-bold">
                    {locale === 'ar' ? selectedDeck.titleAr : selectedDeck.titleFr}
                  </h2>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {selectedDeck.dueCount > 0 ? (
                    <Button size="sm" onClick={() => void openDeckStudyDue(selectedDeck)}>
                      {t('revise.studyDueCards', { count: selectedDeck.dueCount })}
                    </Button>
                  ) : null}
                  {selectedDeck.canEdit ? (
                    <Button size="sm" variant="outline" onClick={openAddCardDialog}>
                      <Plus className="w-4 h-4" />
                      <span>{t('revise.addCard')}</span>
                    </Button>
                  ) : null}
                </div>
              </div>

              {deckCards.length === 0 ? (
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                  {t('revise.noCardsInDeck')}
                </div>
              ) : (
                <div className="space-y-3">
                  {deckCards.map((card) => (
                    <article
                      key={card.id}
                      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div
                          dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                          className="space-y-1.5 flex-1"
                        >
                          <div className="text-sm font-semibold">
                            <RichMathText
                              content={card.frontText}
                              dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                            />
                          </div>
                          <RichMathText
                            content={card.backText}
                            dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                            className="text-sm text-[var(--ph-text-muted)]"
                          />
                          {card.hints ? (
                            <RichMathText
                              content={card.hints}
                              dir={card.language === 'ar' ? 'rtl' : 'ltr'}
                              className="text-xs text-[var(--ph-accent)]"
                            />
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => void openCardHistory(card)}
                          >
                            <History className="w-3.5 h-3.5" />
                            <span>{t('revise.viewHistory')}</span>
                          </Button>
                          {card.canEdit ? (
                            <>
                              <Button
                                variant="outline"
                                size="sm"
                                aria-label={t('revise.editCard')}
                                onClick={() => openEditCardDialog(card)}
                              >
                                <Edit2 className="w-3.5 h-3.5" />
                              </Button>
                              <Button
                                variant="danger"
                                size="sm"
                                aria-label={t('revise.deleteCard')}
                                onClick={() => void handleDeleteCard(card.id)}
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </Button>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-[var(--ph-border)] text-xs text-[var(--ph-text-subtle)] font-mono-tabular flex flex-wrap items-center gap-2">
                        <span>{renderStateLabel(card.cardState.stateLabel)}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.dueLabel')}:{' '}
                          {card.cardState.isDue
                            ? t('revise.dueNowBadge')
                            : formatLocalDateTime(card.cardState.dueAt, locale)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.repsLabel')}: {card.cardState.reps}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.stabilityLabel')}: {card.cardState.stability.toFixed(2)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.difficultyFsrsLabel')}:{' '}
                          {card.cardState.difficulty.toFixed(2)}
                        </span>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          ) : (
            /* DECKS OVERVIEW LIST */
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                    {(['all', 'personal', 'official'] as const).map((sc) => (
                      <button
                        key={sc}
                        type="button"
                        onClick={() => setDeckScope(sc)}
                        className={`px-3 py-1.5 text-xs font-medium rounded-md cursor-pointer ${
                          deckScope === sc
                            ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                            : 'text-[var(--ph-text-muted)]'
                        }`}
                      >
                        {sc === 'all'
                          ? t('revise.scopeAll')
                          : sc === 'personal'
                            ? t('revise.scopePersonal')
                            : t('revise.scopeOfficial')}
                      </button>
                    ))}
                  </div>

                  <SelectField
                    aria-label={t('practice.filterModule')}
                    value={deckModuleFilter}
                    onChange={(e) => setDeckModuleFilter(e.target.value)}
                    className="w-56"
                  >
                    <option value="">{t('revise.filterModuleAll')}</option>
                    {modules.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                      </option>
                    ))}
                  </SelectField>
                </div>

                <Button onClick={openCreatePersonalDeck}>
                  <Plus className="w-4 h-4" />
                  <span>{t('revise.newPersonalDeck')}</span>
                </Button>
              </div>

              {loadingDecks ? (
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                  {t('common.loading')}
                </div>
              ) : decks.length === 0 ? (
                <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
                  {t('revise.noDecks')}
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {decks.map((deck) => (
                    <article
                      key={deck.id}
                      className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-1.5">
                        <div className="text-xs text-[var(--ph-text-subtle)] flex flex-wrap items-center gap-2">
                          {deck.moduleCode ? (
                            <>
                              <span className="font-mono-tabular font-semibold text-[var(--ph-primary)]">
                                {deck.moduleCode}
                              </span>
                              <span aria-hidden="true">·</span>
                            </>
                          ) : null}
                          <span
                            className={
                              deck.isOfficial
                                ? 'font-medium text-[var(--ph-accent)]'
                                : 'font-medium text-[var(--ph-text-muted)]'
                            }
                          >
                            {deck.isOfficial
                              ? t('revise.officialDeckLabel')
                              : t('revise.personalDeckLabel')}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular">
                            {t('revise.deckCardsCount', { count: deck.cardCount })}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono-tabular text-[var(--ph-primary)] font-semibold">
                            {t('revise.deckDueCount', { count: deck.dueCount })}
                          </span>
                        </div>
                        <h3 className="text-base font-semibold">
                          {locale === 'ar' ? deck.titleAr : deck.titleFr}
                        </h3>
                        {(locale === 'ar' ? deck.descriptionAr : deck.descriptionFr) ? (
                          <p className="text-xs text-[var(--ph-text-muted)]">
                            {locale === 'ar' ? deck.descriptionAr : deck.descriptionFr}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--ph-border)]">
                        <div className="flex flex-wrap items-center gap-2">
                          <Button
                            size="sm"
                            disabled={deck.dueCount === 0}
                            onClick={() => void openDeckStudyDue(deck)}
                          >
                            {t('revise.studyDueCards', { count: deck.dueCount })}
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void openDeckBrowse(deck)}
                          >
                            {t('revise.viewAllCards')}
                          </Button>
                        </div>

                        {deck.canEdit ? (
                          <div className="flex items-center gap-1.5">
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={t('revise.editDeck')}
                              onClick={() => openEditPersonalDeck(deck)}
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              aria-label={t('revise.deleteDeck')}
                              onClick={() => void handleDeleteDeck(deck.id)}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}
        </TabsContent>

        {/* ==================================================================== */}
        {/* TAB 4: MISTAKES NOTEBOOK                                             */}
        {/* ==================================================================== */}
        <TabsContent value="mistakes" className="mt-6 space-y-5">
          <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold">{t('revise.mistakesTitle')}</h2>
              <p className="text-xs text-[var(--ph-text-muted)]">{t('revise.mistakesDesc')}</p>
            </div>

            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="inline-flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[var(--ph-surface-subtle)] border border-[var(--ph-border)]">
                {(
                  [
                    { key: 'all', label: `${t('revise.filterStatusAll')} (${mistakeCounts.all})` },
                    {
                      key: 'open',
                      label: `${t('revise.filterStatusOpen')} (${mistakeCounts.open})`,
                    },
                    {
                      key: 'learning',
                      label: `${t('revise.filterStatusLearning')} (${mistakeCounts.learning})`,
                    },
                    {
                      key: 'mastered',
                      label: `${t('revise.filterStatusMastered')} (${mistakeCounts.mastered})`,
                    },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setMistakeStatus(item.key)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md tabular-nums cursor-pointer ${
                      mistakeStatus === item.key
                        ? 'bg-[var(--ph-surface)] text-[var(--ph-text)] shadow-xs'
                        : 'text-[var(--ph-text-muted)]'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <SelectField
                  aria-label={t('practice.filterModule')}
                  value={mistakeModuleFilter}
                  onChange={(e) => setMistakeModuleFilter(e.target.value)}
                  className="w-48"
                >
                  <option value="">{t('revise.filterModuleAll')}</option>
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>

                <div className="relative">
                  <Search className="w-4 h-4 absolute top-1/2 -translate-y-1/2 start-3 text-[var(--ph-text-subtle)]" />
                  <Input
                    aria-label={t('common.search')}
                    placeholder={t('revise.searchMistakesPlaceholder')}
                    value={mistakeSearch}
                    onChange={(e) => setMistakeSearch(e.target.value)}
                    className="ps-9 w-60"
                  />
                </div>
              </div>
            </div>
          </div>

          {loadingMistakes ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
              {t('common.loading')}
            </div>
          ) : mistakes.length === 0 ? (
            <div className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-6 text-sm text-[var(--ph-text-muted)]">
              {t('revise.noMistakes')}
            </div>
          ) : (
            <div className="space-y-4">
              {mistakes.map((entry) => (
                <article
                  key={entry.id}
                  className="rounded-xl border border-[var(--ph-border)] bg-[var(--ph-surface)] p-5 space-y-4"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5 flex-1">
                      <div className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-[var(--ph-primary)]">
                          {entry.question.moduleCode}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{entry.question.questionType}</span>
                        <span aria-hidden="true">·</span>
                        <span
                          className={`font-semibold ${
                            entry.status === 'mastered'
                              ? 'text-[var(--ph-success)]'
                              : entry.status === 'learning'
                                ? 'text-[var(--ph-accent)]'
                                : 'text-[var(--ph-danger)]'
                          }`}
                        >
                          {renderMistakeStatusLabel(entry.status)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>{t('revise.wrongCountLabel', { count: entry.wrongCount })}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.consecutiveCorrectLabel', {
                            count: entry.consecutiveCorrect,
                          })}
                        </span>
                        {entry.nextReviewAt ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t('revise.nextReviewLabel')}:{' '}
                              {formatLocalDateTime(entry.nextReviewAt, locale)}
                            </span>
                          </>
                        ) : null}
                      </div>

                      <div
                        dir={entry.question.language === 'ar' ? 'rtl' : 'ltr'}
                        className="text-sm sm:text-base font-semibold leading-relaxed"
                      >
                        <RichMathText
                          content={entry.question.stem}
                          dir={entry.question.language === 'ar' ? 'rtl' : 'ltr'}
                        />
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={Boolean(createdCardQuestionIds[entry.questionId])}
                        onClick={() => void handleCreateFlashcardFromMistake(entry)}
                      >
                        <Layers className="w-3.5 h-3.5" />
                        <span>
                          {createdCardQuestionIds[entry.questionId]
                            ? t('revise.flashcardCreated')
                            : t('revise.createFlashcardBtn')}
                        </span>
                      </Button>
                      <Button size="sm" onClick={() => openMistakeRetry(entry)}>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>{t('revise.retryMistakeBtn')}</span>
                      </Button>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[var(--ph-border)] space-y-2">
                    <label
                      htmlFor={`notes-${entry.questionId}`}
                      className="block text-xs font-medium text-[var(--ph-text-muted)]"
                    >
                      {t('revise.personalNotesLabel')}
                    </label>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <TextArea
                        id={`notes-${entry.questionId}`}
                        rows={2}
                        placeholder={t('revise.personalNotesPlaceholder')}
                        value={notesDraft[entry.questionId] ?? ''}
                        onChange={(e) =>
                          setNotesDraft((prev) => ({
                            ...prev,
                            [entry.questionId]: e.target.value,
                          }))
                        }
                        className="flex-1"
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSaveMistakeNotes(entry.questionId)}
                        className="shrink-0 self-start"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>
                          {notesSavedIds[entry.questionId]
                            ? t('revise.notesSaved')
                            : t('revise.saveNotesBtn')}
                        </span>
                      </Button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* ==================================================================== */}
      {/* DIALOGS: PERSONAL DECK, CARD, REVIEW HISTORY, MISTAKE RETRY          */}
      {/* ==================================================================== */}
      <Dialog open={deckDialogOpen} onOpenChange={setDeckDialogOpen}>
        <DialogContent
          title={editingDeck ? t('revise.editDeck') : t('revise.newPersonalDeck')}
        >
          <form onSubmit={handleSaveDeck} className="space-y-4">
            <div>
              <label htmlFor="deck-title-fr" className="block text-xs font-medium mb-1">
                {t('revise.deckTitleFr')}
              </label>
              <Input
                id="deck-title-fr"
                required
                value={deckTitleFr}
                onChange={(e) => setDeckTitleFr(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="deck-title-ar" className="block text-xs font-medium mb-1">
                {t('revise.deckTitleAr')}
              </label>
              <Input
                id="deck-title-ar"
                dir="rtl"
                value={deckTitleAr}
                onChange={(e) => setDeckTitleAr(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="deck-mod" className="block text-xs font-medium mb-1">
                  {t('practice.filterModule')}
                </label>
                <SelectField
                  id="deck-mod"
                  value={deckModuleId}
                  onChange={(e) => {
                    setDeckModuleId(e.target.value);
                    setDeckChapterId('');
                  }}
                >
                  <option value="">{t('revise.filterModuleAll')}</option>
                  {modules.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.officialCode ?? m.code} — {getModuleDisplayTitle(m, locale)}
                    </option>
                  ))}
                </SelectField>
              </div>
              <div>
                <label htmlFor="deck-chap" className="block text-xs font-medium mb-1">
                  {t('practice.filterChapter')}
                </label>
                <SelectField
                  id="deck-chap"
                  value={deckChapterId}
                  disabled={!deckModuleId}
                  onChange={(e) => setDeckChapterId(e.target.value)}
                >
                  <option value="">{t('practice.filterAllChapters')}</option>
                  {deckModuleChapters.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </SelectField>
              </div>
            </div>
            <div>
              <label htmlFor="deck-desc-fr" className="block text-xs font-medium mb-1">
                {t('revise.deckDescFr')}
              </label>
              <TextArea
                id="deck-desc-fr"
                rows={2}
                value={deckDescFr}
                onChange={(e) => setDeckDescFr(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setDeckDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog open={cardDialogOpen} onOpenChange={setCardDialogOpen}>
        <DialogContent title={editingCard ? t('revise.editCard') : t('revise.addCard')}>
          <form onSubmit={handleSaveCard} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label htmlFor="card-lang" className="block text-xs font-medium mb-1">
                  {t('revise.languageLabel')}
                </label>
                <SelectField
                  id="card-lang"
                  value={cardLanguage}
                  onChange={(e) => setCardLanguage(e.target.value as 'fr' | 'ar')}
                >
                  <option value="fr">{t('common.languageFr')}</option>
                  <option value="ar">{t('common.languageAr')}</option>
                </SelectField>
              </div>
              {selectedDeckChapters.length > 0 ? (
                <div>
                  <label htmlFor="card-chap" className="block text-xs font-medium mb-1">
                    {t('practice.filterChapter')}
                  </label>
                  <SelectField
                    id="card-chap"
                    value={cardChapterId}
                    onChange={(e) => setCardChapterId(e.target.value)}
                  >
                    <option value="">{t('practice.filterAllChapters')}</option>
                    {selectedDeckChapters.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </SelectField>
                </div>
              ) : null}
            </div>
            <div>
              <label htmlFor="card-front" className="block text-xs font-medium mb-1">
                {t('revise.frontTextLabel')}
              </label>
              <TextArea
                id="card-front"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                required
                rows={3}
                value={cardFront}
                onChange={(e) => setCardFront(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="card-back" className="block text-xs font-medium mb-1">
                {t('revise.backTextLabel')}
              </label>
              <TextArea
                id="card-back"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                required
                rows={4}
                value={cardBack}
                onChange={(e) => setCardBack(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="card-hints" className="block text-xs font-medium mb-1">
                {t('revise.hintsLabel')}
              </label>
              <Input
                id="card-hints"
                dir={cardLanguage === 'ar' ? 'rtl' : 'ltr'}
                value={cardHints}
                onChange={(e) => setCardHints(e.target.value)}
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setCardDialogOpen(false)}>
                {t('common.cancel')}
              </Button>
              <Button type="submit">{t('common.save')}</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(historyCard)}
        onOpenChange={(open) => {
          if (!open) setHistoryCard(null);
        }}
      >
        <DialogContent title={t('revise.historyTitle')}>
          {loadingHistory ? (
            <p className="text-sm text-[var(--ph-text-muted)]">{t('common.loading')}</p>
          ) : historyEntries.length === 0 ? (
            <p className="text-sm text-[var(--ph-text-muted)]">{t('revise.noHistory')}</p>
          ) : (
            <div className="space-y-2.5 max-h-96 overflow-y-auto">
              {historyEntries.map((log) => (
                <div
                  key={log.id}
                  className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 text-xs space-y-1 font-mono-tabular"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--ph-primary)]">
                      {renderRatingLabel(log.rating)}
                    </span>
                    <span className="text-[var(--ph-text-muted)]">
                      {formatLocalDateTime(log.reviewedAt, locale)}
                    </span>
                  </div>
                  <div className="text-[var(--ph-text-muted)] flex flex-wrap items-center gap-2">
                    <span>
                      {t('revise.stabilityLabel')}: {log.stabilityAfter.toFixed(2)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {t('revise.difficultyFsrsLabel')}: {log.difficultyAfter.toFixed(2)}
                    </span>
                    {log.dueAfter ? (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t('revise.dueLabel')}: {formatLocalDateTime(log.dueAfter, locale)}
                        </span>
                      </>
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(retryEntry)}
        onOpenChange={(open) => {
          if (!open) setRetryEntry(null);
        }}
      >
        <DialogContent title={t('revise.retryModalTitle')}>
          {retryEntry ? (
            <div className="space-y-4">
              <div className="text-xs text-[var(--ph-text-subtle)] font-mono-tabular flex flex-wrap items-center gap-2">
                <span className="font-semibold text-[var(--ph-primary)]">
                  {retryEntry.question.moduleCode}
                </span>
                <span aria-hidden="true">·</span>
                <span>{retryEntry.question.questionType}</span>
                {retryEntry.question.questionType === 'QROC' &&
                retryEntry.question.hasOfficialCorrige === false ? (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="px-2 py-0.5 rounded bg-[var(--ph-accent-soft)] text-[var(--ph-accent)] font-semibold">
                      {t('practice.sansCorrigeBadge')}
                    </span>
                  </>
                ) : null}
                <span aria-hidden="true">·</span>
                <span>{renderMistakeStatusLabel(retryEntry.status)}</span>
                <button
                  type="button"
                  data-testid="retry-report-btn"
                  onClick={() => {
                    setReportNotice(null);
                    setReportQuestionTarget({
                      id: retryEntry.question.id,
                      moduleCode: retryEntry.question.moduleCode,
                      questionType: retryEntry.question.questionType,
                      stem: retryEntry.question.stem,
                    });
                  }}
                  className="ms-auto inline-flex items-center gap-1 text-xs font-medium text-[var(--ph-text-muted)] hover:text-[var(--ph-danger)] cursor-pointer font-sans"
                >
                  <Flag className="w-3.5 h-3.5" />
                  <span>{t('report.buttonLabel')}</span>
                </button>
              </div>

              <QuestionDiagramViewer
                imageUrl={retryEntry.question.attachedImageUrl || retryEntry.question.imageUrl}
                secondaryImageUrl={retryEntry.question.secondaryImageUrl}
                cropRect={retryEntry.question.sourcePageCrop}
                compact
              />

              <div
                dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                className="text-sm sm:text-base font-semibold leading-relaxed"
              >
                <RichMathText
                  content={retryEntry.question.stem}
                  dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                />
              </div>

              {retryEntry.question.questionType === 'QROC' ? (
                <div className="space-y-3.5">
                  <p className="text-xs text-[var(--ph-text-muted)]">
                    {t('practice.qrocPrompt')}
                  </p>
                  <TextArea
                    id="retry-qroc-answer"
                    dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                    rows={4}
                    disabled={Boolean(retryResult) || retrySubmitting}
                    value={retryQrocText}
                    onChange={(e) => setRetryQrocText(e.target.value)}
                    placeholder={t('practice.qrocAnswerPlaceholder')}
                  />

                  {!retryResult ? (
                    retryEntry.question.hasOfficialCorrige === false ? (
                      <div className="space-y-3">
                        <QuestionAiTutorPanel
                          compact
                          questionId={retryEntry.question.id}
                          questionLanguage={retryEntry.question.language}
                          hasOfficialCorrige={false}
                          initialAiSolution={retryEntry.question.aiSolution}
                          initialAiSolutionUpdatedAt={retryEntry.question.aiSolutionUpdatedAt}
                          studentAttemptText={retryQrocText}
                          onSolutionLoaded={(res: AiSolveResponse) => {
                            setRetryEntry((prev) =>
                              prev
                                ? {
                                    ...prev,
                                    question: {
                                      ...prev.question,
                                      aiSolution: res.solution,
                                      aiSolutionUpdatedAt: res.updatedAt,
                                    },
                                  }
                                : prev
                            );
                          }}
                        />

                        <div className="rounded-lg border border-[var(--ph-border)] bg-[var(--ph-surface-subtle)] p-3 space-y-2">
                          <p className="text-xs font-semibold">
                            {t('practice.aiTutorSelfGradeAfterNotice')}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(1)}
                            >
                              {t('practice.qrocGradeFull')}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(0.5)}
                            >
                              {t('practice.qrocGradePartial')}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(0)}
                            >
                              {t('practice.qrocGradeWrong')}
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : retryQrocReveal ? (
                      <div className="rounded-lg border border-[var(--ph-border-strong)] bg-[var(--ph-surface-subtle)] p-3.5 space-y-3">
                        <div className="space-y-1">
                          <p className="text-xs font-semibold text-[var(--ph-primary)]">
                            {t('practice.qrocModelAnswerTitle')}
                          </p>
                          <RichMathText
                            content={
                              retryQrocReveal.modelAnswer.trim() ||
                              t('practice.qrocEmptyModelAnswerNotice')
                            }
                            dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                            className="text-sm font-medium"
                          />
                        </div>
                        {retryQrocReveal.keywords.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--ph-border)] pt-2">
                            <span className="text-xs font-semibold text-[var(--ph-text-muted)]">
                              {t('practice.qrocKeywordsTitle')}:
                            </span>
                            {retryQrocReveal.keywords.map((kw, kwIdx) => (
                              <span
                                key={`${kw}-${kwIdx}`}
                                className="px-2 py-0.5 rounded border border-[var(--ph-border)] bg-[var(--ph-surface)] text-xs"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        ) : null}
                        <div className="border-t border-[var(--ph-border)] pt-2.5 space-y-2">
                          <p className="text-xs font-semibold">
                            {t('practice.qrocSelfGradePrompt')}
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              size="sm"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(1)}
                            >
                              {t('practice.qrocGradeFull')}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(0.5)}
                            >
                              {t('practice.qrocGradePartial')}
                            </Button>
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={retrySubmitting}
                              onClick={() => void handleSubmitMistakeQrocSelfGrade(0)}
                            >
                              {t('practice.qrocGradeWrong')}
                            </Button>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        disabled={retryQrocRevealing || retrySubmitting}
                        onClick={() => void handleRevealMistakeQroc()}
                      >
                        {retryQrocRevealing
                          ? t('practice.qrocRevealingBtn')
                          : t('practice.qrocRevealBtn')}
                      </Button>
                    )
                  ) : null}
                </div>
              ) : (
                <div
                  dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                  className="space-y-2"
                >
                  {retryEntry.question.options.map((opt) => {
                    const isSelected = retrySelection.includes(opt.label);
                    const isCorrectOpt = retryResult
                      ? retryResult.correctLabels.includes(opt.label)
                      : false;

                    let rowStyle =
                      'border-[var(--ph-border)] bg-[var(--ph-surface)] hover:border-[var(--ph-border-strong)]';
                    if (!retryResult && isSelected) {
                      rowStyle = 'border-[var(--ph-primary)] bg-[var(--ph-primary-soft)]';
                    } else if (retryResult && isCorrectOpt) {
                      rowStyle = 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]';
                    } else if (retryResult && isSelected && !isCorrectOpt) {
                      rowStyle = 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]';
                    }

                    return (
                      <button
                        key={opt.label}
                        type="button"
                        disabled={Boolean(retryResult) || retrySubmitting}
                        onClick={() => {
                          if (retryEntry.question.questionType === 'QCS') {
                            setRetrySelection([opt.label]);
                          } else {
                            setRetrySelection((prev) =>
                              prev.includes(opt.label)
                                ? prev.filter((l) => l !== opt.label)
                                : [...prev, opt.label]
                            );
                          }
                        }}
                        className={`w-full text-start rounded-lg border px-3.5 py-2.5 flex items-start gap-3 text-sm ${
                          retryResult ? 'cursor-default' : 'cursor-pointer'
                        } ${rowStyle}`}
                      >
                        <span
                          className={`mt-0.5 w-4 h-4 shrink-0 flex items-center justify-center border text-[11px] ${
                            retryEntry.question.questionType === 'QCS'
                              ? 'rounded-full'
                              : 'rounded'
                          } ${
                            isSelected
                              ? 'border-[var(--ph-primary)] bg-[var(--ph-primary)] text-[var(--ph-primary-fg)]'
                              : 'border-[var(--ph-border-strong)]'
                          }`}
                        >
                          {isSelected ? <Check className="w-3 h-3" /> : null}
                        </span>
                        <span>
                          <strong className="font-mono-tabular me-1.5">{opt.label}.</strong>
                          <RichMathText
                            inline
                            content={opt.optionText}
                            dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                          />
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}

              {retryResult ? (
                <div
                  className={`rounded-lg border p-3.5 space-y-1.5 text-sm ${
                    retryResult.isCorrect
                      ? 'border-[var(--ph-success)] bg-[var(--ph-success-soft)]'
                      : retryResult.earnedScore > 0
                        ? 'border-[var(--ph-accent)] bg-[var(--ph-accent-soft)]'
                        : 'border-[var(--ph-danger)] bg-[var(--ph-danger-soft)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 font-semibold">
                    <span className="inline-flex items-center gap-1.5">
                      {retryResult.isCorrect ? (
                        <CheckCircle2 className="w-4 h-4 text-[var(--ph-success)]" />
                      ) : (
                        <XCircle className="w-4 h-4 text-[var(--ph-danger)]" />
                      )}
                      <span>
                        {retryEntry.question.questionType === 'QROC' &&
                        retryResult.earnedScore === 0.5
                          ? t('practice.qrocSavedPartialNotice')
                          : retryResult.isCorrect
                            ? t('practice.correctFeedback')
                            : t('practice.incorrectFeedback')}
                      </span>
                    </span>
                    <span className="text-xs font-mono-tabular">
                      {renderMistakeStatusLabel(retryResult.mistakeEntry.status)} (
                      {retryResult.mistakeEntry.consecutiveCorrect}/2)
                    </span>
                  </div>
                  {retryEntry.question.questionType === 'QROC' &&
                  retryEntry.question.hasOfficialCorrige === false ? (
                    <QuestionAiTutorPanel
                      compact
                      allowAttemptEvaluation={false}
                      questionId={retryEntry.question.id}
                      questionLanguage={retryEntry.question.language}
                      hasOfficialCorrige={false}
                      initialAiSolution={retryEntry.question.aiSolution}
                      initialAiSolutionUpdatedAt={retryEntry.question.aiSolutionUpdatedAt}
                    />
                  ) : retryEntry.question.questionType === 'QROC' && retryResult.modelAnswer ? (
                    <div className="text-xs space-y-1">
                      <strong>{t('practice.qrocModelAnswerTitle')}: </strong>
                      <RichMathText
                        inline
                        content={retryResult.modelAnswer}
                        dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                      />
                    </div>
                  ) : null}
                  <RichMathText
                    content={
                      formatCleanQuestionExplanation(retryResult.explanation) ||
                      t('practice.noExplanation')
                    }
                    dir={retryEntry.question.language === 'ar' ? 'rtl' : 'ltr'}
                    className="text-xs"
                  />
                </div>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <Button variant="outline" onClick={() => setRetryEntry(null)}>
                  {t('common.cancel')}
                </Button>
                {!retryResult && retryEntry.question.questionType !== 'QROC' ? (
                  <Button
                    disabled={retrySelection.length === 0 || retrySubmitting}
                    onClick={() => void handleSubmitMistakeRetry()}
                  >
                    {t('practice.submitAnswer')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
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
