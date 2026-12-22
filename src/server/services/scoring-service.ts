export type QuestionType = 'QCS' | 'QCM' | 'QROC';
export type ScoringMode = 'strict' | 'partial';
export type OptionLabel = 'A' | 'B' | 'C' | 'D' | 'E';
export type QrocSelfGradeScore = 0 | 0.5 | 1;

export const VALID_OPTION_LABELS: readonly OptionLabel[] = ['A', 'B', 'C', 'D', 'E'] as const;
export const VALID_QROC_SELF_GRADES: readonly QrocSelfGradeScore[] = [0, 0.5, 1] as const;

export interface OptionValidationInput {
  label: OptionLabel;
  optionText: string;
  isCorrect: boolean;
}

export interface ScoreResult {
  isCorrect: boolean;
  earnedScore: number;
  maxScore: 1;
}

export class ScoringError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'SCORING_ERROR'
  ) {
    super(message);
  }
}

export function normalizeQuestionType(raw: string): QuestionType {
  const normalized = raw.trim().toUpperCase();
  if (normalized === 'QCS' || normalized === 'QCM' || normalized === 'QROC') {
    return normalized;
  }
  throw new ScoringError(`Invalid question type: ${raw}`, 400, 'INVALID_QUESTION_TYPE');
}

export function normalizeQrocKeywords(
  input: readonly string[] | string | null | undefined
): string[] {
  const rawItems = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[,;\n|]+/g)
      : [];

  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of rawItems) {
    const cleaned = String(raw ?? '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 120);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(cleaned);
    if (result.length >= 20) break;
  }
  return result;
}

export function validateQrocSelfGradeScore(input: unknown): QrocSelfGradeScore {
  const num = typeof input === 'number' ? input : Number(input);
  if (num === 0 || num === 0.5 || num === 1) {
    return num;
  }
  throw new ScoringError(
    'QROC self-grade score must be 0, 0.5, or 1',
    400,
    'INVALID_QROC_SELF_GRADE'
  );
}

export function scoreQrocSelfGrade(scoreInput: unknown): ScoreResult {
  const score = validateQrocSelfGradeScore(scoreInput);
  return {
    isCorrect: score >= 1,
    earnedScore: score,
    maxScore: 1,
  };
}

export function normalizeOptionLabels(labels: readonly string[]): OptionLabel[] {
  const orderMap = new Map<string, number>(
    VALID_OPTION_LABELS.map((label, idx) => [label, idx])
  );
  const unique = new Set<OptionLabel>();

  for (const raw of labels) {
    const upper = raw.trim().toUpperCase();
    if (!orderMap.has(upper)) {
      throw new ScoringError(`Invalid option label: ${raw}`, 400, 'INVALID_OPTION_LABEL');
    }
    unique.add(upper as OptionLabel);
  }

  return Array.from(unique).sort((a, b) => (orderMap.get(a) ?? 0) - (orderMap.get(b) ?? 0));
}

export function validateQuestionOptions(
  questionType: QuestionType,
  options: readonly OptionValidationInput[]
): void {
  if (questionType === 'QROC') {
    if (options.length > 0) {
      throw new ScoringError(
        'QROC questions do not use A–E multiple-choice options',
        400,
        'INVALID_QROC_OPTIONS'
      );
    }
    return;
  }

  if (options.length < 2 || options.length > 5) {
    throw new ScoringError(
      'Questions must define between 2 and 5 options (A–E)',
      400,
      'INVALID_OPTION_COUNT'
    );
  }

  const seenLabels = new Set<OptionLabel>();
  let correctCount = 0;

  for (const opt of options) {
    if (!VALID_OPTION_LABELS.includes(opt.label)) {
      throw new ScoringError(`Invalid option label: ${opt.label}`, 400, 'INVALID_OPTION_LABEL');
    }
    if (seenLabels.has(opt.label)) {
      throw new ScoringError(`Duplicate option label: ${opt.label}`, 400, 'DUPLICATE_OPTION_LABEL');
    }
    seenLabels.add(opt.label);

    if (!opt.optionText || opt.optionText.trim().length === 0) {
      throw new ScoringError(
        `Option ${opt.label} text cannot be empty`,
        400,
        'EMPTY_OPTION_TEXT'
      );
    }

    if (opt.isCorrect) {
      correctCount += 1;
    }
  }

  if (questionType === 'QCS' && correctCount !== 1) {
    throw new ScoringError(
      'QCS questions must have exactly one correct option',
      400,
      'INVALID_QCS_CORRECT_COUNT'
    );
  }

  if (questionType === 'QCM' && correctCount < 1) {
    throw new ScoringError(
      'QCM questions must have at least one correct option',
      400,
      'INVALID_QCM_CORRECT_COUNT'
    );
  }
}

export function validateStudentSelection(
  questionType: QuestionType,
  selectedLabelsInput: readonly string[],
  availableLabels: readonly OptionLabel[]
): OptionLabel[] {
  if (questionType === 'QROC') {
    throw new ScoringError(
      'QROC questions must be answered using text and self-grading',
      400,
      'INVALID_QROC_SELECTION_MODE'
    );
  }

  const selectedLabels = normalizeOptionLabels(selectedLabelsInput);

  if (selectedLabels.length === 0) {
    throw new ScoringError('Select at least one option before submitting', 400, 'EMPTY_SELECTION');
  }

  if (questionType === 'QCS' && selectedLabels.length !== 1) {
    throw new ScoringError(
      'QCS questions accept exactly one selected option',
      400,
      'INVALID_QCS_SELECTION'
    );
  }

  const availableSet = new Set<OptionLabel>(availableLabels);
  for (const label of selectedLabels) {
    if (!availableSet.has(label)) {
      throw new ScoringError(
        `Option ${label} is not available for this question`,
        400,
        'UNKNOWN_OPTION_LABEL'
      );
    }
  }

  return selectedLabels;
}

/**
 * Strict scoring: full credit (1.0) only when all correct options are selected
 * and zero incorrect options are selected; otherwise 0.0.
 */
export function scoreQuestionStrict(
  correctLabelsInput: readonly OptionLabel[],
  selectedLabelsInput: readonly OptionLabel[]
): ScoreResult {
  const correctLabels = normalizeOptionLabels(correctLabelsInput);
  const selectedLabels = normalizeOptionLabels(selectedLabelsInput);

  if (correctLabels.length === 0) {
    throw new ScoringError('Question has no correct options configured', 500, 'INVALID_QUESTION_KEY');
  }

  const isExactMatch =
    correctLabels.length === selectedLabels.length &&
    correctLabels.every((label, index) => selectedLabels[index] === label);

  return {
    isCorrect: isExactMatch,
    earnedScore: isExactMatch ? 1 : 0,
    maxScore: 1,
  };
}

/**
 * Approved partial-credit QCM scoring formula:
 *   C = total number of correct options
 *   c = number of correct options selected by the student
 *   W = total number of incorrect options
 *   w = number of incorrect options selected by the student
 *   partialScore = clamp(0, 1, max(0, (c / C) - (W > 0 ? w / W : 0)))
 *
 * Stored with 6 decimal places of precision (>= 4 required) to eliminate binary
 * floating-point noise while preserving exact fractional fidelity.
 */
export function scoreQuestionPartial(
  correctLabelsInput: readonly OptionLabel[],
  selectedLabelsInput: readonly OptionLabel[],
  totalOptionsCount: number
): ScoreResult {
  const correctLabels = normalizeOptionLabels(correctLabelsInput);
  const selectedLabels = normalizeOptionLabels(selectedLabelsInput);

  const C = correctLabels.length;
  if (C === 0) {
    throw new ScoringError('Question has no correct options configured', 500, 'INVALID_QUESTION_KEY');
  }

  if (
    !Number.isInteger(totalOptionsCount) ||
    totalOptionsCount < C ||
    totalOptionsCount > VALID_OPTION_LABELS.length
  ) {
    throw new ScoringError(
      'Total option count must be between correct option count and 5',
      400,
      'INVALID_OPTION_COUNT'
    );
  }

  if (selectedLabels.length > totalOptionsCount) {
    throw new ScoringError(
      'Selected options exceed total available options',
      400,
      'INVALID_SELECTION_COUNT'
    );
  }

  const correctSet = new Set(correctLabels);
  let c = 0;
  let w = 0;
  for (const label of selectedLabels) {
    if (correctSet.has(label)) {
      c += 1;
    } else {
      w += 1;
    }
  }

  const W = totalOptionsCount - C;
  if (w > W) {
    throw new ScoringError(
      'Selected incorrect options exceed total incorrect options',
      400,
      'INVALID_SELECTION_COUNT'
    );
  }

  const rawScore = c / C - (W > 0 ? w / W : 0);
  const clampedScore = Math.min(1, Math.max(0, rawScore));
  const earnedScore = Math.round(clampedScore * 1_000_000) / 1_000_000;
  const isExactMatch = c === C && w === 0;

  return {
    isCorrect: isExactMatch,
    earnedScore,
    maxScore: 1,
  };
}

/**
 * Evaluates a student response exclusively server-side according to the
 * question's scoring mode and type. QCS always uses strict single-answer scoring.
 */
export function scoreQuestion(
  scoringMode: ScoringMode,
  questionType: QuestionType,
  correctLabels: readonly OptionLabel[],
  selectedLabels: readonly OptionLabel[],
  totalOptionsCount?: number
): ScoreResult {
  if (questionType === 'QROC') {
    throw new ScoringError(
      'Use scoreQrocSelfGrade for QROC questions',
      400,
      'INVALID_QROC_SCORING_PATH'
    );
  }

  if (questionType === 'QCS' || scoringMode === 'strict') {
    return scoreQuestionStrict(correctLabels, selectedLabels);
  }

  if (totalOptionsCount === undefined) {
    throw new ScoringError(
      'Total option count is required for partial QCM scoring',
      500,
      'MISSING_OPTION_COUNT'
    );
  }

  return scoreQuestionPartial(correctLabels, selectedLabels, totalOptionsCount);
}
