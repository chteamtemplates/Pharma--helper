import type { ExamAttemptDetail, OptionLabel, QrocSelfGradeScore } from './api';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QueuedExamItemUpdate {
  selectedLabels: OptionLabel[];
  studentAnswerText?: string;
  selfGradeScore?: QrocSelfGradeScore | null;
  isFlagged: boolean;
  queuedAtMs: number;
}

type PersistedQueueMap = Record<string, Record<string, QueuedExamItemUpdate>>;

const QUEUE_STORAGE_KEY = 'ph_exam_offline_queue_v1';
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

function readQueueMap(storage: StorageLike | null): PersistedQueueMap {
  if (!storage) return {};
  try {
    const raw = storage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }
    return parsed as PersistedQueueMap;
  } catch {
    return {};
  }
}

function writeQueueMap(storage: StorageLike | null, map: PersistedQueueMap): void {
  if (!storage) return;
  try {
    if (Object.keys(map).length === 0) {
      storage.removeItem(QUEUE_STORAGE_KEY);
    } else {
      storage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(map));
    }
  } catch {
    // Ignore storage quota or private mode failures
  }
}

export function enqueueExamSave(
  attemptId: string,
  questionId: string,
  payload: {
    selectedLabels: OptionLabel[];
    studentAnswerText?: string;
    selfGradeScore?: QrocSelfGradeScore | null;
    isFlagged: boolean;
  },
  nowMs = Date.now(),
  storage: StorageLike | null = getDefaultStorage()
): QueuedExamItemUpdate {
  const map = readQueueMap(storage);
  const entry: QueuedExamItemUpdate = {
    selectedLabels: [...payload.selectedLabels],
    ...(payload.studentAnswerText !== undefined
      ? { studentAnswerText: payload.studentAnswerText }
      : {}),
    ...(payload.selfGradeScore !== undefined
      ? { selfGradeScore: payload.selfGradeScore }
      : {}),
    isFlagged: Boolean(payload.isFlagged),
    queuedAtMs: nowMs,
  };
  if (!map[attemptId]) {
    map[attemptId] = {};
  }
  map[attemptId]![questionId] = entry;
  writeQueueMap(storage, map);
  return entry;
}

export function dequeueExamSave(
  attemptId: string,
  questionId: string,
  expectedQueuedAtMs?: number,
  storage: StorageLike | null = getDefaultStorage()
): void {
  const map = readQueueMap(storage);
  const attemptBucket = map[attemptId];
  if (!attemptBucket) return;
  const current = attemptBucket[questionId];
  if (!current) return;
  if (expectedQueuedAtMs !== undefined && current.queuedAtMs > expectedQueuedAtMs) {
    // A newer offline edit arrived while the previous HTTP request was in flight
    return;
  }
  delete attemptBucket[questionId];
  if (Object.keys(attemptBucket).length === 0) {
    delete map[attemptId];
  }
  writeQueueMap(storage, map);
}

export function getAttemptQueuedSaves(
  attemptId: string,
  storage: StorageLike | null = getDefaultStorage()
): Map<string, QueuedExamItemUpdate> {
  const map = readQueueMap(storage);
  const attemptBucket = map[attemptId];
  const result = new Map<string, QueuedExamItemUpdate>();
  if (!attemptBucket) return result;
  for (const [qId, item] of Object.entries(attemptBucket)) {
    if (item && Array.isArray(item.selectedLabels)) {
      result.set(qId, {
        selectedLabels: item.selectedLabels,
        ...(item.studentAnswerText !== undefined
          ? { studentAnswerText: item.studentAnswerText }
          : {}),
        ...(item.selfGradeScore !== undefined
          ? { selfGradeScore: item.selfGradeScore }
          : {}),
        isFlagged: Boolean(item.isFlagged),
        queuedAtMs: Number(item.queuedAtMs) || 0,
      });
    }
  }
  return result;
}

export function clearAttemptQueuedSaves(
  attemptId: string,
  storage: StorageLike | null = getDefaultStorage()
): void {
  const map = readQueueMap(storage);
  if (!map[attemptId]) return;
  delete map[attemptId];
  writeQueueMap(storage, map);
}

export function pruneStaleExamQueues(
  nowMs = Date.now(),
  maxAgeMs = DEFAULT_MAX_AGE_MS,
  storage: StorageLike | null = getDefaultStorage()
): void {
  const map = readQueueMap(storage);
  let changed = false;
  for (const [attemptId, bucket] of Object.entries(map)) {
    const entries = Object.entries(bucket ?? {});
    const freshEntries = entries.filter(
      ([, v]) => v && typeof v.queuedAtMs === 'number' && nowMs - v.queuedAtMs <= maxAgeMs
    );
    if (freshEntries.length !== entries.length) {
      changed = true;
      if (freshEntries.length === 0) {
        delete map[attemptId];
      } else {
        map[attemptId] = Object.fromEntries(freshEntries);
      }
    }
  }
  if (changed) {
    writeQueueMap(storage, map);
  }
}

export function reconcileAttemptWithQueuedSaves(
  detail: ExamAttemptDetail,
  storage: StorageLike | null = getDefaultStorage()
): {
  detail: ExamAttemptDetail;
  pendingMap: Map<string, QueuedExamItemUpdate>;
} {
  if (detail.attempt.status !== 'in_progress') {
    clearAttemptQueuedSaves(detail.attempt.id, storage);
    return {
      detail,
      pendingMap: new Map(),
    };
  }

  const pendingMap = getAttemptQueuedSaves(detail.attempt.id, storage);
  if (pendingMap.size === 0) {
    return { detail, pendingMap };
  }

  const validQuestionIds = new Set(detail.items.map((it) => it.question.id));
  for (const qId of Array.from(pendingMap.keys())) {
    if (!validQuestionIds.has(qId)) {
      pendingMap.delete(qId);
      dequeueExamSave(detail.attempt.id, qId, undefined, storage);
    }
  }

  if (pendingMap.size === 0) {
    return { detail, pendingMap };
  }

  const updatedItems = detail.items.map((item) => {
    const queued = pendingMap.get(item.question.id);
    if (!queued) return item;
    const nextAnswerText =
      queued.studentAnswerText !== undefined
        ? queued.studentAnswerText
        : item.studentAnswerText;
    const nextSelfGrade =
      queued.selfGradeScore !== undefined ? queued.selfGradeScore : item.selfGradeScore;
    const isAnswered =
      queued.selectedLabels.length > 0 ||
      Boolean(nextAnswerText?.trim()) ||
      nextSelfGrade != null;
    return {
      ...item,
      selectedLabels: queued.selectedLabels,
      ...(nextAnswerText !== undefined ? { studentAnswerText: nextAnswerText } : {}),
      ...(nextSelfGrade !== undefined ? { selfGradeScore: nextSelfGrade } : {}),
      isFlagged: queued.isFlagged,
      answeredAt: isAnswered
        ? item.answeredAt ?? new Date(queued.queuedAtMs).toISOString()
        : null,
    };
  });

  const answeredCount = updatedItems.filter(
    (it) =>
      it.selectedLabels.length > 0 ||
      Boolean(it.studentAnswerText?.trim()) ||
      it.selfGradeScore != null ||
      it.answeredAt !== null
  ).length;
  const flaggedCount = updatedItems.filter((it) => it.isFlagged).length;

  return {
    detail: {
      ...detail,
      attempt: {
        ...detail.attempt,
        answeredCount,
        flaggedCount,
      },
      items: updatedItems,
    },
    pendingMap,
  };
}
