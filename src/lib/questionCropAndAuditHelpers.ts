/**
 * Phase 9.11 Pure Helpers for:
 * - Non-destructive normalized source-page crop rectangles (`0..1`)
 * - AI Corrigé QA audit record schema parsing & safe sanitization
 * - Structured 1-click quick-reason chips for student `Signaler` reports
 */

export interface SourcePageCropRect {
  /** Normalized left offset in [0, 1] */
  x: number;
  /** Normalized top offset in [0, 1] */
  y: number;
  /** Normalized width in (0, 1] */
  w: number;
  /** Normalized height in (0, 1] */
  h: number;
}

export const CROP_PRESET_FULL: SourcePageCropRect = { x: 0, y: 0, w: 1, h: 1 };
export const CROP_PRESET_TOP_HALF: SourcePageCropRect = { x: 0, y: 0, w: 1, h: 0.52 };
export const CROP_PRESET_BOTTOM_HALF: SourcePageCropRect = { x: 0, y: 0.48, w: 1, h: 0.52 };

const MIN_CROP_EXTENT = 0.05;

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/**
 * Validates and clamps a raw crop rect strictly inside normalized [0, 1] bounds.
 * Returns `null` when the input is missing or not a finite numeric object.
 */
export function normalizeAndClampCropRect(raw: unknown): SourcePageCropRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rx = Number(obj.x);
  const ry = Number(obj.y);
  const rw = Number(obj.w);
  const rh = Number(obj.h);

  if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rw) || !Number.isFinite(rh)) {
    return null;
  }

  let x = Math.min(Math.max(rx, 0), 1 - MIN_CROP_EXTENT);
  let y = Math.min(Math.max(ry, 0), 1 - MIN_CROP_EXTENT);
  let w = Math.max(rw, MIN_CROP_EXTENT);
  let h = Math.max(rh, MIN_CROP_EXTENT);

  if (x + w > 1) {
    w = Math.max(MIN_CROP_EXTENT, 1 - x);
  }
  if (y + h > 1) {
    h = Math.max(MIN_CROP_EXTENT, 1 - y);
  }
  if (x + w > 1) {
    x = Math.max(0, 1 - w);
  }
  if (y + h > 1) {
    y = Math.max(0, 1 - h);
  }

  return {
    x: round4(x),
    y: round4(y),
    w: round4(w),
    h: round4(h),
  };
}

/**
 * Returns `true` when the crop rect effectively represents the entire page.
 */
export function isFullPageCrop(rect: SourcePageCropRect | null | undefined): boolean {
  if (!rect) return true;
  return rect.x <= 0.01 && rect.y <= 0.01 && rect.w >= 0.98 && rect.h >= 0.98;
}

/**
 * Safely parses `questions.source_page_crop_json` into a clamped rect (or `null` for full page).
 */
export function parseSourcePageCropJson(
  raw: string | null | undefined
): SourcePageCropRect | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    const normalized = normalizeAndClampCropRect(parsed);
    if (!normalized || isFullPageCrop(normalized)) return null;
    return normalized;
  } catch {
    return null;
  }
}

/**
 * Serializes a crop rect for storage in `questions.source_page_crop_json` (`null` when full page).
 */
export function serializeSourcePageCrop(
  raw: SourcePageCropRect | null | undefined
): string | null {
  const normalized = normalizeAndClampCropRect(raw);
  if (!normalized || isFullPageCrop(normalized)) {
    return null;
  }
  return JSON.stringify(normalized);
}

/**
 * Compares two normalized crop rects with a tiny floating tolerance.
 */
export function areCropRectsEqual(
  a: SourcePageCropRect | null | undefined,
  b: SourcePageCropRect | null | undefined,
  eps = 0.01
): boolean {
  const normA = !a || isFullPageCrop(a) ? CROP_PRESET_FULL : a;
  const normB = !b || isFullPageCrop(b) ? CROP_PRESET_FULL : b;
  return (
    Math.abs(normA.x - normB.x) <= eps &&
    Math.abs(normA.y - normB.y) <= eps &&
    Math.abs(normA.w - normB.w) <= eps &&
    Math.abs(normA.h - normB.h) <= eps
  );
}

// ============================================================================
// AI CORRIGÉ QA AUDIT SCHEMA & SAFE PARSING
// ============================================================================

export type QaAuditStatus =
  | 'aligned'
  | 'misaligned'
  | 'missing_key'
  | 'merged_or_truncated'
  | 'formatting_issues';

export const VALID_QA_AUDIT_STATUSES: ReadonlyArray<QaAuditStatus> = [
  'aligned',
  'misaligned',
  'missing_key',
  'merged_or_truncated',
  'formatting_issues',
];

export interface QaSplitDraft {
  stem: string;
  modelAnswer: string;
  keywords: string[];
  cropRect: SourcePageCropRect | null;
}

export interface QaOptionDraft {
  label: 'A' | 'B' | 'C' | 'D' | 'E';
  optionText: string;
  isCorrect: boolean;
}

export interface QaAuditRecord {
  status: QaAuditStatus;
  reason: string;
  auditedAt: string;
  model?: string | null;
  suggestedStem?: string | null;
  suggestedModelAnswer?: string | null;
  suggestedKeywords?: string[] | null;
  suggestedOptions?: QaOptionDraft[] | null;
  suggestedAnswer?: string | null;
  splitProposal?: [QaSplitDraft, QaSplitDraft] | null;
}

function cleanOptionalString(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return trimmed.slice(0, maxLen);
}

function cleanKeywordList(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const kw = item.trim();
    if (!kw || kw.length > 80) continue;
    // Strip pure numeric / operator OCR garbage like "102+10" or "164,20,1015"
    if (/^[\d\s+\-*/.,=×·()^]+$/.test(kw)) continue;
    const key = kw.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
    if (out.length >= 16) break;
  }
  return out;
}

function parseSplitDraft(
  raw: unknown,
  defaultCrop: SourcePageCropRect
): QaSplitDraft | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const stem = cleanOptionalString(obj.stem, 4000);
  if (!stem) return null;
  const modelAnswer = cleanOptionalString(obj.modelAnswer, 8000) ?? '';
  const keywords = cleanKeywordList(obj.keywords) ?? [];
  const cropRect = normalizeAndClampCropRect(obj.cropRect) ?? defaultCrop;
  return {
    stem,
    modelAnswer,
    keywords,
    cropRect,
  };
}

/**
 * Extracts a JSON object string from raw LLM text (handles optional ```json fences).
 */
export function extractJsonObjectFromText(raw: string): Record<string, unknown> | null {
  if (!raw || typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  }
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback: slice first '{' to last '}'
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Safely validates and normalizes an AI audit response payload (object or raw JSON text).
 * Returns `null` on malformed input so DB records are never corrupted.
 */
export function sanitizeAiAuditResponse(
  raw: unknown,
  options?: { auditedAt?: string; model?: string | null }
): QaAuditRecord | null {
  const obj =
    typeof raw === 'string'
      ? extractJsonObjectFromText(raw)
      : raw && typeof raw === 'object' && !Array.isArray(raw)
        ? (raw as Record<string, unknown>)
        : null;
  if (!obj) return null;

  const statusCandidate = String(obj.status ?? '').trim().toLowerCase();
  const status: QaAuditStatus | null = VALID_QA_AUDIT_STATUSES.includes(
    statusCandidate as QaAuditStatus
  )
    ? (statusCandidate as QaAuditStatus)
    : null;
  if (!status) return null;

  const reason =
    cleanOptionalString(obj.reason, 800) ??
    (status === 'aligned'
      ? 'Énoncé et corrigé cohérents avec le support.'
      : 'Anomalie détectée lors de l’audit IA.');

  const auditedAt =
    cleanOptionalString(obj.auditedAt, 64) ??
    options?.auditedAt ??
    new Date().toISOString();

  const suggestedStem = cleanOptionalString(obj.suggestedStem, 4000);
  const suggestedModelAnswer = cleanOptionalString(obj.suggestedModelAnswer, 8000);
  const suggestedKeywords = cleanKeywordList(obj.suggestedKeywords);
  const suggestedAnswer = cleanOptionalString(obj.suggestedAnswer, 64);

  let suggestedOptions: QaOptionDraft[] | null = null;
  if (Array.isArray(obj.suggestedOptions) && obj.suggestedOptions.length >= 2) {
    const validLabels = new Set(['A', 'B', 'C', 'D', 'E']);
    const cleanedOpts: QaOptionDraft[] = [];
    for (const rawOpt of obj.suggestedOptions) {
      if (!rawOpt || typeof rawOpt !== 'object') continue;
      const o = rawOpt as Record<string, unknown>;
      const label = String(o.label ?? '')
        .trim()
        .toUpperCase();
      const optionText = cleanOptionalString(o.optionText, 2000);
      if (!validLabels.has(label) || !optionText) continue;
      cleanedOpts.push({
        label: label as 'A' | 'B' | 'C' | 'D' | 'E',
        optionText,
        isCorrect: Boolean(o.isCorrect),
      });
      if (cleanedOpts.length >= 5) break;
    }
    if (cleanedOpts.length >= 2) {
      suggestedOptions = cleanedOpts;
    }
  }

  let splitProposal: [QaSplitDraft, QaSplitDraft] | null = null;
  if (Array.isArray(obj.splitProposal) && obj.splitProposal.length >= 2) {
    const partA = parseSplitDraft(obj.splitProposal[0], CROP_PRESET_TOP_HALF);
    const partB = parseSplitDraft(obj.splitProposal[1], CROP_PRESET_BOTTOM_HALF);
    if (partA && partB) {
      splitProposal = [partA, partB];
    }
  }

  return {
    status,
    reason,
    auditedAt,
    model: cleanOptionalString(obj.model, 80) ?? options?.model ?? null,
    suggestedStem,
    suggestedModelAnswer,
    suggestedKeywords,
    suggestedOptions,
    suggestedAnswer,
    splitProposal,
  };
}

/**
 * Safely parses `questions.qa_audit_json` stored in SQLite/Turso.
 */
export function parseQaAuditJson(raw: string | null | undefined): QaAuditRecord | null {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return null;
  return sanitizeAiAuditResponse(raw);
}

// ============================================================================
// QUICK STUDENT REPORT REASON CHIPS (FR + AR RTL)
// ============================================================================

export type QuickReportChipKey =
  | 'chipPdfIssue'
  | 'chipWrongOfficialKey'
  | 'chipAiSolutionError'
  | 'chipMergedUnreadable';

export const QUICK_REPORT_REASON_CHIPS: ReadonlyArray<{
  key: QuickReportChipKey;
  reasonTag: string;
}> = [
  { key: 'chipPdfIssue', reasonTag: 'pdf_issue' },
  { key: 'chipWrongOfficialKey', reasonTag: 'wrong_official_key' },
  { key: 'chipAiSolutionError', reasonTag: 'ai_solution_error' },
  { key: 'chipMergedUnreadable', reasonTag: 'merged_or_unreadable' },
];
