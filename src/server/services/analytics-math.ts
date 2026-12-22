export const CHAPTER_CONFIDENCE_THRESHOLD = 5;
export const MODULE_CONFIDENCE_THRESHOLD = 10;

export const READINESS_WEIGHTS_WITH_EXAM = {
  mastery: 0.5,
  coverage: 0.2,
  exam: 0.3,
} as const;

export const READINESS_WEIGHTS_NO_EXAM = {
  mastery: 50 / 70, // 0.7142857142857143 (71.4286%)
  coverage: 20 / 70, // 0.2857142857142857 (28.5714%)
  exam: 0,
} as const;

export type ReadinessBand = 'no_content' | 'needs_work' | 'developing' | 'ready';

export interface GradedAnswerEvent {
  eventKey: string;
  source: 'practice' | 'exam' | 'revision' | 'mistake_retry';
  questionId: string;
  moduleId: string;
  chapterId: string | null;
  earnedScore: number;
  isCorrect: boolean;
  answeredAt: string;
}

export interface ReadinessBucketInput {
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  isVirtualUnassigned: boolean;
  publishedQuestionsCount: number;
  distinctPublishedAnswered: number;
  totalAnswerAttempts: number;
  /** Existing topic_mastery alpha/beta or module/bucket Beta(1,1) values */
  alpha: number;
  beta: number;
}

export interface ReadinessBucketResult {
  chapterId: string | null;
  chapterTitleFr: string | null;
  chapterTitleAr: string | null;
  isVirtualUnassigned: boolean;
  isEvaluated: boolean;
  publishedQuestionsCount: number;
  distinctPublishedAnswered: number;
  totalAnswerAttempts: number;
  lowConfidence: boolean;
  confidenceThreshold: number;
  /** Statistical Beta(1,1) posterior (0-100), kept unchanged internally */
  posteriorMasteryPercent: number;
  /** Contribution to module readiness: 0 when untouched, else posteriorMasteryPercent */
  readinessContributionPercent: number;
}

export interface ModuleReadinessResult {
  readinessPercent: number | null;
  band: ReadinessBand;
  lowConfidence: boolean;
  confidenceThreshold: number;
  hasExamData: boolean;
  usedModuleLevelFallback: boolean;
  weightsApplied: {
    masteryPercent: number;
    coveragePercent: number;
    examPercent: number;
  };
  chapterMasteryPercent: number;
  questionCoveragePercent: number;
  examPerformancePercent: number | null;
  distinctPublishedAnswered: number;
  totalPublishedQuestions: number;
  totalAnswerAttempts: number;
  examAttemptsCount: number;
  buckets: ReadinessBucketResult[];
}

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

const dtfCache = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dtfCache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour12: false,
    });
    dtfCache.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Validates an IANA timezone identifier (e.g. 'Africa/Algiers', 'Europe/Paris', 'UTC').
 * Rejects abbreviations like 'CET' or raw numeric offsets like '+01:00'.
 */
export function validateIanaTimeZone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 100) {
    return null;
  }
  if (/^[+-]?\d/.test(trimmed) || /^(GMT|UTC)[+-]/i.test(trimmed)) {
    return null;
  }
  if (trimmed !== 'UTC' && trimmed !== 'Etc/UTC' && !trimmed.includes('/')) {
    return null;
  }

  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    const resolved = fmt.resolvedOptions().timeZone;
    return resolved || trimmed;
  } catch {
    return null;
  }
}

/**
 * Converts a UTC ISO-8601 timestamp into the local calendar date (YYYY-MM-DD)
 * in the specified IANA timezone, respecting DST transitions natively.
 */
export function toLocalDateKey(utcIso: string, timeZone: string): string | null {
  const ms = Date.parse(utcIso);
  if (Number.isNaN(ms)) return null;

  const fmt = getDateFormatter(timeZone);
  const parts = fmt.formatToParts(new Date(ms));
  let year = '';
  let month = '';
  let day = '';
  for (const p of parts) {
    if (p.type === 'year') year = p.value;
    else if (p.type === 'month') month = p.value;
    else if (p.type === 'day') day = p.value;
  }
  if (!year || !month || !day) return null;
  return `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}

/**
 * Pure calendar-date arithmetic (avoids DST 23h/25h millisecond drift).
 */
export function addCalendarDays(dateKey: string, deltaDays: number): string {
  const [yStr, mStr, dStr] = dateKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function enumerateLocalDates(startDateKey: string, endDateKey: string): string[] {
  const out: string[] = [];
  let cursor = startDateKey;
  while (cursor <= endDateKey && out.length < 400) {
    out.push(cursor);
    cursor = addCalendarDays(cursor, 1);
  }
  return out;
}

/**
 * Computes ISO-8601 Monday-Sunday week bounds and YYYY-Www key from a local YYYY-MM-DD date.
 */
export function getIsoWeekInfo(localDateKey: string): {
  isoWeek: string;
  weekStartDate: string;
  weekEndDate: string;
} {
  const [yStr, mStr, dStr] = localDateKey.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const d = Number(dStr);
  const utcDay = new Date(Date.UTC(y, m - 1, d));
  const isoDayOfWeek = (utcDay.getUTCDay() + 6) % 7; // 0 = Monday ... 6 = Sunday

  const weekStartDate = addCalendarDays(localDateKey, -isoDayOfWeek);
  const weekEndDate = addCalendarDays(weekStartDate, 6);

  // Thursday of the same ISO week determines the ISO week-year
  const thursday = new Date(Date.UTC(y, m - 1, d + (3 - isoDayOfWeek)));
  const isoYear = thursday.getUTCFullYear();
  const jan1 = new Date(Date.UTC(isoYear, 0, 1));
  const weekNum = Math.ceil(((thursday.getTime() - jan1.getTime()) / 86_400_000 + 1) / 7);

  return {
    isoWeek: `${isoYear}-W${String(weekNum).padStart(2, '0')}`,
    weekStartDate,
    weekEndDate,
  };
}

export function computeBetaPosterior(
  scores: number[],
  existingAlpha?: number,
  existingBeta?: number
): { alpha: number; beta: number; masteryEstimate: number } {
  if (existingAlpha !== undefined && existingBeta !== undefined) {
    const denom = existingAlpha + existingBeta;
    return {
      alpha: existingAlpha,
      beta: existingBeta,
      masteryEstimate: denom > 0 ? existingAlpha / denom : 0.5,
    };
  }

  let alpha = 1;
  let beta = 1;
  for (const raw of scores) {
    const clamped = Math.max(0, Math.min(1, raw));
    alpha += clamped;
    beta += 1 - clamped;
  }
  return {
    alpha,
    beta,
    masteryEstimate: alpha / (alpha + beta),
  };
}

/**
 * Deduplicates answer events by canonical eventKey while keeping attempt-based
 * events distinct across separate attempts / sessions / retries.
 */
export function deduplicateAnswerEvents(events: GradedAnswerEvent[]): GradedAnswerEvent[] {
  const seen = new Set<string>();
  const deduped: GradedAnswerEvent[] = [];
  for (const ev of events) {
    if (seen.has(ev.eventKey)) continue;
    seen.add(ev.eventKey);
    deduped.push({
      ...ev,
      earnedScore: Math.max(0, Math.min(1, ev.earnedScore)),
    });
  }
  return deduped;
}

export function computeAccuracyMetrics(events: GradedAnswerEvent[]): {
  totalAnswerAttempts: number;
  distinctQuestionsAnswered: number;
  overallAccuracyPercent: number | null;
  fullCreditRatePercent: number | null;
  fullCreditCount: number;
  partialCreditCount: number;
  zeroCreditCount: number;
} {
  const deduped = deduplicateAnswerEvents(events);
  const total = deduped.length;
  const distinct = new Set(deduped.map((e) => e.questionId)).size;

  if (total === 0) {
    return {
      totalAnswerAttempts: 0,
      distinctQuestionsAnswered: 0,
      overallAccuracyPercent: null,
      fullCreditRatePercent: null,
      fullCreditCount: 0,
      partialCreditCount: 0,
      zeroCreditCount: 0,
    };
  }

  let earnedSum = 0;
  let fullCreditCount = 0;
  let partialCreditCount = 0;
  let zeroCreditCount = 0;

  for (const ev of deduped) {
    earnedSum += ev.earnedScore;
    if (ev.earnedScore >= 0.999999) {
      fullCreditCount += 1;
    } else if (ev.earnedScore > 0.000001) {
      partialCreditCount += 1;
    } else {
      zeroCreditCount += 1;
    }
  }

  return {
    totalAnswerAttempts: total,
    distinctQuestionsAnswered: distinct,
    overallAccuracyPercent: round2((earnedSum / total) * 100),
    fullCreditRatePercent: round2((fullCreditCount / total) * 100),
    fullCreditCount,
    partialCreditCount,
    zeroCreditCount,
  };
}

export function classifyReadinessBand(readinessPercent: number | null): ReadinessBand {
  if (readinessPercent === null) return 'no_content';
  if (readinessPercent < 50) return 'needs_work';
  if (readinessPercent < 75) return 'developing';
  return 'ready';
}

export function computeModuleReadiness(params: {
  totalPublishedQuestions: number;
  distinctPublishedAnswered: number;
  totalAnswerAttempts: number;
  buckets: ReadinessBucketInput[];
  moduleFallbackBeta?: { alpha: number; beta: number } | null;
  finishedExamScorePercents: number[];
}): ModuleReadinessResult {
  const {
    totalPublishedQuestions,
    distinctPublishedAnswered,
    totalAnswerAttempts,
    buckets,
    moduleFallbackBeta,
    finishedExamScorePercents,
  } = params;

  const bucketResults: ReadinessBucketResult[] = buckets.map((b) => {
    const denom = b.alpha + b.beta;
    const posterior = denom > 0 ? b.alpha / denom : 0.5;
    const posteriorMasteryPercent = round2(posterior * 100);
    const isEvaluated = b.distinctPublishedAnswered > 0;
    const readinessContributionPercent = isEvaluated ? posteriorMasteryPercent : 0;
    return {
      chapterId: b.chapterId,
      chapterTitleFr: b.chapterTitleFr,
      chapterTitleAr: b.chapterTitleAr,
      isVirtualUnassigned: b.isVirtualUnassigned,
      isEvaluated,
      publishedQuestionsCount: b.publishedQuestionsCount,
      distinctPublishedAnswered: b.distinctPublishedAnswered,
      totalAnswerAttempts: b.totalAnswerAttempts,
      lowConfidence: b.distinctPublishedAnswered < CHAPTER_CONFIDENCE_THRESHOLD,
      confidenceThreshold: CHAPTER_CONFIDENCE_THRESHOLD,
      posteriorMasteryPercent,
      readinessContributionPercent,
    };
  });

  const validExamScores = finishedExamScorePercents.filter(
    (s) => typeof s === 'number' && Number.isFinite(s)
  );
  const hasExamData = validExamScores.length > 0;
  const examPerformancePercent = hasExamData
    ? round2(validExamScores.reduce((acc, v) => acc + v, 0) / validExamScores.length)
    : null;

  if (totalPublishedQuestions <= 0) {
    return {
      readinessPercent: null,
      band: 'no_content',
      lowConfidence: true,
      confidenceThreshold: MODULE_CONFIDENCE_THRESHOLD,
      hasExamData,
      usedModuleLevelFallback: buckets.length === 0,
      weightsApplied: hasExamData
        ? { masteryPercent: 50, coveragePercent: 20, examPercent: 30 }
        : {
            masteryPercent: round4(READINESS_WEIGHTS_NO_EXAM.mastery * 100),
            coveragePercent: round4(READINESS_WEIGHTS_NO_EXAM.coverage * 100),
            examPercent: 0,
          },
      chapterMasteryPercent: 0,
      questionCoveragePercent: 0,
      examPerformancePercent,
      distinctPublishedAnswered,
      totalPublishedQuestions: 0,
      totalAnswerAttempts,
      examAttemptsCount: validExamScores.length,
      buckets: bucketResults,
    };
  }

  const coverageRatio = Math.min(1, distinctPublishedAnswered / totalPublishedQuestions);
  const questionCoveragePercent = round2(coverageRatio * 100);

  let masteryRatio = 0;
  let usedModuleLevelFallback = false;

  if (bucketResults.length > 0) {
    const sumContribs = bucketResults.reduce(
      (acc, b) => acc + b.readinessContributionPercent / 100,
      0
    );
    masteryRatio = sumContribs / bucketResults.length;
  } else {
    usedModuleLevelFallback = true;
    if (distinctPublishedAnswered > 0 && moduleFallbackBeta) {
      const denom = moduleFallbackBeta.alpha + moduleFallbackBeta.beta;
      masteryRatio = denom > 0 ? moduleFallbackBeta.alpha / denom : 0;
    } else {
      masteryRatio = 0;
    }
  }

  const chapterMasteryPercent = round2(masteryRatio * 100);

  let compositeRatio: number;
  let weightsApplied: ModuleReadinessResult['weightsApplied'];

  if (hasExamData && examPerformancePercent !== null) {
    const examRatio = Math.max(0, Math.min(1, examPerformancePercent / 100));
    compositeRatio =
      READINESS_WEIGHTS_WITH_EXAM.mastery * masteryRatio +
      READINESS_WEIGHTS_WITH_EXAM.coverage * coverageRatio +
      READINESS_WEIGHTS_WITH_EXAM.exam * examRatio;
    weightsApplied = {
      masteryPercent: 50,
      coveragePercent: 20,
      examPercent: 30,
    };
  } else {
    compositeRatio =
      READINESS_WEIGHTS_NO_EXAM.mastery * masteryRatio +
      READINESS_WEIGHTS_NO_EXAM.coverage * coverageRatio;
    weightsApplied = {
      masteryPercent: round4(READINESS_WEIGHTS_NO_EXAM.mastery * 100),
      coveragePercent: round4(READINESS_WEIGHTS_NO_EXAM.coverage * 100),
      examPercent: 0,
    };
  }

  const readinessPercent =
    distinctPublishedAnswered === 0 && !hasExamData ? 0 : round2(compositeRatio * 100);

  return {
    readinessPercent,
    band: classifyReadinessBand(readinessPercent),
    lowConfidence: distinctPublishedAnswered < MODULE_CONFIDENCE_THRESHOLD,
    confidenceThreshold: MODULE_CONFIDENCE_THRESHOLD,
    hasExamData,
    usedModuleLevelFallback,
    weightsApplied,
    chapterMasteryPercent,
    questionCoveragePercent,
    examPerformancePercent,
    distinctPublishedAnswered,
    totalPublishedQuestions,
    totalAnswerAttempts,
    examAttemptsCount: validExamScores.length,
    buckets: bucketResults,
  };
}
