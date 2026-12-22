import { createEmptyCard, fsrs, Rating, State, type Card, type Grade } from 'ts-fsrs';

export class FsrsError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string
  ) {
    super(message);
  }
}

export interface PersistedCardStateInput {
  dueAt: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  state: number;
  lastReviewAt: string | null;
}

export interface FsrsRatingPreview {
  rating: 1 | 2 | 3 | 4;
  label: 'again' | 'hard' | 'good' | 'easy';
  dueAt: string;
  scheduledDays: number;
  intervalMinutes: number;
  state: number;
}

export interface FsrsScheduleOutcome {
  stateBefore: number;
  stateAfter: number;
  dueAt: string;
  stability: number;
  difficulty: number;
  elapsedDays: number;
  scheduledDays: number;
  learningSteps: number;
  reps: number;
  lapses: number;
  lastReviewAt: string;
}

// Shared deterministic ts-fsrs scheduler instance (short-term learning steps enabled, fuzz disabled for predictable verification)
const sharedScheduler = fsrs({
  enable_fuzz: false,
  enable_short_term: true,
  request_retention: 0.9,
  maximum_interval: 36500,
});

export function parseFsrsRating(raw: unknown): Grade {
  if (typeof raw === 'number' && Number.isInteger(raw)) {
    if (raw === 1) return Rating.Again;
    if (raw === 2) return Rating.Hard;
    if (raw === 3) return Rating.Good;
    if (raw === 4) return Rating.Easy;
  }
  if (typeof raw === 'string') {
    const normalized = raw.trim().toLowerCase();
    if (normalized === '1' || normalized === 'again') return Rating.Again;
    if (normalized === '2' || normalized === 'hard') return Rating.Hard;
    if (normalized === '3' || normalized === 'good') return Rating.Good;
    if (normalized === '4' || normalized === 'easy') return Rating.Easy;
  }
  throw new FsrsError(
    'Invalid FSRS rating. Expected 1 (Again), 2 (Hard), 3 (Good), or 4 (Easy).',
    400,
    'INVALID_FSRS_RATING'
  );
}

export function ratingNumberToLabel(rating: number): 'again' | 'hard' | 'good' | 'easy' {
  switch (rating) {
    case 1:
      return 'again';
    case 2:
      return 'hard';
    case 3:
      return 'good';
    case 4:
      return 'easy';
    default:
      return 'good';
  }
}

export function fsrsStateToLabel(
  state: number
): 'new' | 'learning' | 'review' | 'relearning' {
  switch (state) {
    case State.New:
      return 'new';
    case State.Learning:
      return 'learning';
    case State.Review:
      return 'review';
    case State.Relearning:
      return 'relearning';
    default:
      return 'new';
  }
}

export function toFsrsCard(existing: PersistedCardStateInput | null | undefined, now: Date): Card {
  if (!existing) {
    return createEmptyCard(now);
  }
  const dueDate = new Date(existing.dueAt);
  const lastReviewDate = existing.lastReviewAt ? new Date(existing.lastReviewAt) : undefined;
  return {
    due: Number.isNaN(dueDate.getTime()) ? now : dueDate,
    stability: existing.stability,
    difficulty: existing.difficulty,
    scheduled_days: existing.scheduledDays,
    learning_steps: existing.learningSteps,
    reps: existing.reps,
    lapses: existing.lapses,
    state: existing.state as State,
    last_review:
      lastReviewDate && !Number.isNaN(lastReviewDate.getTime()) ? lastReviewDate : undefined,
  };
}

export function previewFsrsRatings(
  existing: PersistedCardStateInput | null | undefined,
  now = new Date()
): FsrsRatingPreview[] {
  const card = toFsrsCard(existing, now);
  const recordLog = sharedScheduler.repeat(card, now);

  const grades: Array<{ grade: Grade; num: 1 | 2 | 3 | 4; label: 'again' | 'hard' | 'good' | 'easy' }> = [
    { grade: Rating.Again, num: 1, label: 'again' },
    { grade: Rating.Hard, num: 2, label: 'hard' },
    { grade: Rating.Good, num: 3, label: 'good' },
    { grade: Rating.Easy, num: 4, label: 'easy' },
  ];

  return grades.map(({ grade, num, label }) => {
    const nextItem = recordLog[grade];
    const diffMs = Math.max(0, nextItem.card.due.getTime() - now.getTime());
    return {
      rating: num,
      label,
      dueAt: nextItem.card.due.toISOString(),
      scheduledDays: nextItem.card.scheduled_days,
      intervalMinutes: Math.max(1, Math.round(diffMs / 60_000)),
      state: Number(nextItem.card.state),
    };
  });
}

export function scheduleFsrsReview(
  existing: PersistedCardStateInput | null | undefined,
  ratingInput: unknown,
  now = new Date()
): FsrsScheduleOutcome {
  const grade = parseFsrsRating(ratingInput);
  const card = toFsrsCard(existing, now);
  const stateBefore = Number(card.state);
  const elapsedDays = card.last_review
    ? Math.max(0, (now.getTime() - card.last_review.getTime()) / 86_400_000)
    : 0;

  const nextItem = sharedScheduler.next(card, now, grade);
  const updatedCard = nextItem.card;

  return {
    stateBefore,
    stateAfter: Number(updatedCard.state),
    dueAt: updatedCard.due.toISOString(),
    stability: updatedCard.stability,
    difficulty: updatedCard.difficulty,
    elapsedDays: Math.round(elapsedDays * 10_000) / 10_000,
    scheduledDays: updatedCard.scheduled_days,
    learningSteps: updatedCard.learning_steps,
    reps: updatedCard.reps,
    lapses: updatedCard.lapses,
    lastReviewAt: (updatedCard.last_review ?? now).toISOString(),
  };
}
