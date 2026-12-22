export type RevisionDurationMinutes = 10 | 20 | 40;

export type RevisionItemKind =
  | 'flashcard'
  | 'mistake_question'
  | 'weak_chapter_question'
  | 'exam_priority_question';

export interface PlannerFlashcardCandidate {
  flashcardId: string;
  dueAt: string;
}

export interface PlannerMistakeCandidate {
  questionId: string;
  status: 'open' | 'learning';
  nextReviewAt: string | null;
  wrongCount: number;
}

export interface PlannerQuestionCandidate {
  questionId: string;
  status: string;
  priorityScore: number;
}

export interface PlannedRevisionItem {
  itemKind: RevisionItemKind;
  flashcardId: string | null;
  questionId: string | null;
}

export interface SmartRevisionPlanResult {
  durationMinutes: RevisionDurationMinutes;
  targetItemCount: number;
  items: PlannedRevisionItem[];
  countsByKind: Record<RevisionItemKind, number>;
}

export function getTargetCountForDuration(durationMinutes: RevisionDurationMinutes): number {
  switch (durationMinutes) {
    case 10:
      return 10;
    case 20:
      return 20;
    case 40:
      return 36;
  }
}

export function buildSmartRevisionPlan(params: {
  durationMinutes: RevisionDurationMinutes;
  dueFlashcards: PlannerFlashcardCandidate[];
  dueMistakes: PlannerMistakeCandidate[];
  weakChapterQuestions: PlannerQuestionCandidate[];
  examPriorityQuestions: PlannerQuestionCandidate[];
}): SmartRevisionPlanResult {
  const target = getTargetCountForDuration(params.durationMinutes);

  const seenFlashcards = new Set<string>();
  const seenQuestions = new Set<string>();

  const flashcardPool: PlannedRevisionItem[] = [];
  for (const fc of [...params.dueFlashcards].sort((a, b) => a.dueAt.localeCompare(b.dueAt))) {
    if (seenFlashcards.has(fc.flashcardId)) continue;
    seenFlashcards.add(fc.flashcardId);
    flashcardPool.push({
      itemKind: 'flashcard',
      flashcardId: fc.flashcardId,
      questionId: null,
    });
  }

  const mistakePool: PlannedRevisionItem[] = [];
  const sortedMistakes = [...params.dueMistakes].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'open' ? -1 : 1;
    if (a.wrongCount !== b.wrongCount) return b.wrongCount - a.wrongCount;
    return (a.nextReviewAt ?? '').localeCompare(b.nextReviewAt ?? '');
  });
  for (const m of sortedMistakes) {
    if (seenQuestions.has(m.questionId)) continue;
    seenQuestions.add(m.questionId);
    mistakePool.push({
      itemKind: 'mistake_question',
      flashcardId: null,
      questionId: m.questionId,
    });
  }

  const weakPool: PlannedRevisionItem[] = [];
  for (const q of [...params.weakChapterQuestions].sort((a, b) => b.priorityScore - a.priorityScore)) {
    if (q.status !== 'published') continue;
    if (seenQuestions.has(q.questionId)) continue;
    seenQuestions.add(q.questionId);
    weakPool.push({
      itemKind: 'weak_chapter_question',
      flashcardId: null,
      questionId: q.questionId,
    });
  }

  const examPool: PlannedRevisionItem[] = [];
  for (const q of [...params.examPriorityQuestions].sort((a, b) => b.priorityScore - a.priorityScore)) {
    if (q.status !== 'published') continue;
    if (seenQuestions.has(q.questionId)) continue;
    seenQuestions.add(q.questionId);
    examPool.push({
      itemKind: 'exam_priority_question',
      flashcardId: null,
      questionId: q.questionId,
    });
  }

  // Target quotas per bucket (backfilled cleanly if any bucket is smaller)
  const quotaFlashcards = Math.round(target * 0.35);
  const quotaMistakes = Math.round(target * 0.30);
  const quotaWeak = Math.round(target * 0.20);
  const quotaExam = Math.max(0, target - quotaFlashcards - quotaMistakes - quotaWeak);

  const selectedFlashcards = flashcardPool.slice(0, quotaFlashcards);
  const selectedMistakes = mistakePool.slice(0, quotaMistakes);
  const selectedWeak = weakPool.slice(0, quotaWeak);
  const selectedExam = examPool.slice(0, quotaExam);

  const leftoverFlashcards = flashcardPool.slice(quotaFlashcards);
  const leftoverMistakes = mistakePool.slice(quotaMistakes);
  const leftoverWeak = weakPool.slice(quotaWeak);
  const leftoverExam = examPool.slice(quotaExam);

  const combined: PlannedRevisionItem[] = [
    ...selectedFlashcards,
    ...selectedMistakes,
    ...selectedWeak,
    ...selectedExam,
  ];

  const leftovers = [
    ...leftoverFlashcards,
    ...leftoverMistakes,
    ...leftoverWeak,
    ...leftoverExam,
  ];

  for (const item of leftovers) {
    if (combined.length >= target) break;
    combined.push(item);
  }

  // Interleave flashcards and questions cleanly so sessions mix recall modes
  const fcQueue = combined.filter((i) => i.itemKind === 'flashcard');
  const qQueue = combined.filter((i) => i.itemKind !== 'flashcard');
  const interleaved: PlannedRevisionItem[] = [];

  let fi = 0;
  let qi = 0;
  while (fi < fcQueue.length || qi < qQueue.length) {
    if (fi < fcQueue.length) {
      interleaved.push(fcQueue[fi++]!);
    }
    if (qi < qQueue.length) {
      interleaved.push(qQueue[qi++]!);
    }
  }

  const countsByKind: Record<RevisionItemKind, number> = {
    flashcard: 0,
    mistake_question: 0,
    weak_chapter_question: 0,
    exam_priority_question: 0,
  };
  for (const item of interleaved) {
    countsByKind[item.itemKind] += 1;
  }

  return {
    durationMinutes: params.durationMinutes,
    targetItemCount: target,
    items: interleaved,
    countsByKind,
  };
}

export function computeStudyStreak(activeUtcDates: string[], todayUtc: string): number {
  const uniqueDates = new Set(
    activeUtcDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
  );
  if (uniqueDates.size === 0) return 0;

  const parseDayMs = (isoDate: string) => Date.parse(`${isoDate}T00:00:00.000Z`);
  const formatDayIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);

  const todayMs = parseDayMs(todayUtc);
  if (Number.isNaN(todayMs)) return 0;

  const yesterdayIso = formatDayIso(todayMs - 86_400_000);
  let cursorMs: number;
  if (uniqueDates.has(todayUtc)) {
    cursorMs = todayMs;
  } else if (uniqueDates.has(yesterdayIso)) {
    cursorMs = todayMs - 86_400_000;
  } else {
    return 0;
  }

  let streak = 0;
  while (uniqueDates.has(formatDayIso(cursorMs))) {
    streak += 1;
    cursorMs -= 86_400_000;
  }
  return streak;
}
