import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearAttemptQueuedSaves,
  dequeueExamSave,
  enqueueExamSave,
  getAttemptQueuedSaves,
  pruneStaleExamQueues,
  reconcileAttemptWithQueuedSaves,
  type StorageLike,
} from './offlineExamQueue';
import type { ExamAttemptDetail } from './api';

class MemoryStorage implements StorageLike {
  private store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function makeSampleDetail(status: 'in_progress' | 'submitted' | 'expired' = 'in_progress'): ExamAttemptDetail {
  return {
    attempt: {
      id: 'att-1',
      mode: 'exam_set',
      examSetId: 'es-1',
      examTemplateId: null,
      titleFr: 'Test Exam',
      titleAr: 'امتحان',
      moduleId: 'mod-1',
      moduleCode: 'Y3-PHARMACO',
      studyYear: 3,
      academicYear: '2025-2026',
      scoringMode: 'strict',
      durationMinutes: 30,
      status,
      startedAt: '2026-11-25T10:00:00.000Z',
      deadlineAt: '2026-11-25T10:30:00.000Z',
      serverNow: '2026-11-25T10:05:00.000Z',
      remainingSeconds: 1500,
      submittedAt: status === 'in_progress' ? null : '2026-11-25T10:20:00.000Z',
      timeSpentSeconds: 300,
      totalQuestions: 2,
      answeredCount: 0,
      flaggedCount: 0,
      correctCount: null,
      incorrectCount: null,
      unansweredCount: null,
      earnedPoints: null,
      scorePercent: null,
    },
    chapterBreakdown: [],
    items: [
      {
        id: 'item-1',
        sortOrder: 0,
        selectedLabels: [],
        isFlagged: false,
        answeredAt: null,
        isCorrect: null,
        earnedScore: null,
        question: {
          id: 'q-1',
          moduleId: 'mod-1',
          moduleCode: 'Y3-PHARMACO',
          moduleTitleFr: 'Pharmaco',
          moduleTitleAr: 'صيدلة',
          studyYear: 3,
          chapterId: null,
          chapterTitleFr: null,
          chapterTitleAr: null,
          questionType: 'QCS',
          scoringMode: 'strict',
          stem: 'Q1',
          difficulty: 2,
          language: 'fr',
          sourceQuestionRef: null,
          sourcePage: null,
          version: 1,
          isBookmarked: false,
          mistakeStatus: null,
          options: [
            { label: 'A', optionText: 'Opt A', sortOrder: 0 },
            { label: 'B', optionText: 'Opt B', sortOrder: 1 },
          ],
        },
      },
      {
        id: 'item-2',
        sortOrder: 1,
        selectedLabels: ['A'],
        isFlagged: false,
        answeredAt: '2026-11-25T10:02:00.000Z',
        isCorrect: null,
        earnedScore: null,
        question: {
          id: 'q-2',
          moduleId: 'mod-1',
          moduleCode: 'Y3-PHARMACO',
          moduleTitleFr: 'Pharmaco',
          moduleTitleAr: 'صيدلة',
          studyYear: 3,
          chapterId: null,
          chapterTitleFr: null,
          chapterTitleAr: null,
          questionType: 'QCM',
          scoringMode: 'partial',
          stem: 'Q2',
          difficulty: 3,
          language: 'fr',
          sourceQuestionRef: null,
          sourcePage: null,
          version: 1,
          isBookmarked: false,
          mistakeStatus: null,
          options: [
            { label: 'A', optionText: 'Opt A', sortOrder: 0 },
            { label: 'B', optionText: 'Opt B', sortOrder: 1 },
          ],
        },
      },
    ],
  };
}

test('offlineExamQueue persists across simulated reload and reconciles onto in_progress attempts', () => {
  const storage = new MemoryStorage();

  enqueueExamSave(
    'att-1',
    'q-1',
    { selectedLabels: ['B'], isFlagged: true },
    1000,
    storage
  );

  // Reconcile on reload using the same storage backend
  const serverDetail = makeSampleDetail('in_progress');
  const { detail, pendingMap } = reconcileAttemptWithQueuedSaves(serverDetail, storage);

  assert.equal(pendingMap.size, 1);
  assert.deepEqual(detail.items[0]!.selectedLabels, ['B']);
  assert.equal(detail.items[0]!.isFlagged, true);
  assert.equal(detail.attempt.answeredCount, 2);
  assert.equal(detail.attempt.flaggedCount, 1);
});

test('dequeueExamSave preserves newer edits that arrived while an older save was in flight', () => {
  const storage = new MemoryStorage();

  const first = enqueueExamSave('att-1', 'q-1', { selectedLabels: ['A'], isFlagged: false }, 1000, storage);
  enqueueExamSave('att-1', 'q-1', { selectedLabels: ['B'], isFlagged: true }, 2000, storage);

  // Older request finishes — must NOT remove newer queued update
  dequeueExamSave('att-1', 'q-1', first.queuedAtMs, storage);
  const stillQueued = getAttemptQueuedSaves('att-1', storage);
  assert.equal(stillQueued.size, 1);
  assert.deepEqual(stillQueued.get('q-1')!.selectedLabels, ['B']);

  // Newer timestamp dequeue removes it cleanly
  dequeueExamSave('att-1', 'q-1', 2000, storage);
  assert.equal(getAttemptQueuedSaves('att-1', storage).size, 0);
});

test('reconcileAttemptWithQueuedSaves clears queued items once attempt is submitted or expired', () => {
  const storage = new MemoryStorage();
  enqueueExamSave('att-1', 'q-1', { selectedLabels: ['A'], isFlagged: false }, 1000, storage);

  const submittedDetail = makeSampleDetail('submitted');
  const { detail, pendingMap } = reconcileAttemptWithQueuedSaves(submittedDetail, storage);

  assert.equal(pendingMap.size, 0);
  assert.deepEqual(detail.items[0]!.selectedLabels, []);
  assert.equal(getAttemptQueuedSaves('att-1', storage).size, 0);
});

test('pruneStaleExamQueues drops expired entries and clearAttemptQueuedSaves cleans bucket', () => {
  const storage = new MemoryStorage();
  enqueueExamSave('att-old', 'q-1', { selectedLabels: ['A'], isFlagged: false }, 1000, storage);
  enqueueExamSave('att-fresh', 'q-1', { selectedLabels: ['B'], isFlagged: false }, 95_000, storage);

  pruneStaleExamQueues(100_000, 10_000, storage);

  assert.equal(getAttemptQueuedSaves('att-old', storage).size, 0);
  assert.equal(getAttemptQueuedSaves('att-fresh', storage).size, 1);

  clearAttemptQueuedSaves('att-fresh', storage);
  assert.equal(getAttemptQueuedSaves('att-fresh', storage).size, 0);
});
