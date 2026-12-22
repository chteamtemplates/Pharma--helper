/**
 * Phase 9.14 Pure Deterministic Official Answer-Key Recovery & Safe Remap Helpers:
 * - Channel A: RGB/highlight colored option extraction (dominant body color vs minority accent)
 * - Channel B: Multi-column, section-scoped trailing answer-key grid parser
 * - Mandatory Anti-All-A / option-start prose false-positive guard
 * - Cross-verification (`official_consensus` vs `key_conflict` vs single-channel high confidence)
 * - Extra safety check: `type_mismatch_multi_key` when a `QCS` gets >= 2 official letters
 * - Safe source-page remap matcher (`>= 0.45` overlap + zero cross-module conflict)
 */

import {
  classifySourcePageMatch,
  normalizeForensicText,
  tokenizeForensicText,
} from './sourcePageIntegrityHelpers';

export const ANSWER_LETTERS = ['A', 'B', 'C', 'D', 'E'] as const;
export type AnswerLetter = (typeof ANSWER_LETTERS)[number];

// ============================================================================
// COLOR HELPERS
// ============================================================================

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const toHex = (v: number) => clamp(v).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const clean = hex.trim().replace(/^#/, '');
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

export function parsePdfColorArgToHex(
  op: 'rgb' | 'gray' | 'cmyk',
  args: ReadonlyArray<unknown>
): string | null {
  if (!args || args.length === 0) return null;

  if (op === 'gray') {
    const raw = Number(args[0]);
    if (!Number.isFinite(raw)) return null;
    const v = raw <= 1 ? raw * 255 : raw;
    return rgbToHex(v, v, v);
  }

  if (op === 'cmyk' && args.length >= 4) {
    const c = Number(args[0]);
    const m = Number(args[1]);
    const y = Number(args[2]);
    const k = Number(args[3]);
    if (![c, m, y, k].every(Number.isFinite)) return null;
    const scale = Math.max(c, m, y, k) > 1 ? 1 / 255 : 1;
    const nc = c * scale;
    const nm = m * scale;
    const ny = y * scale;
    const nk = k * scale;
    const r = 255 * (1 - nc) * (1 - nk);
    const g = 255 * (1 - nm) * (1 - nk);
    const b = 255 * (1 - ny) * (1 - nk);
    return rgbToHex(r, g, b);
  }

  // RGB: pdfjs-dist sometimes emits a single '#rrggbb' string, or [r,g,b] in 0..1 or 0..255
  const first = args[0];
  if (typeof first === 'string' && /^#[0-9a-f]{6}$/i.test(first.trim())) {
    return first.trim().toUpperCase();
  }
  if (args.length >= 3) {
    const rRaw = Number(args[0]);
    const gRaw = Number(args[1]);
    const bRaw = Number(args[2]);
    if (![rRaw, gRaw, bRaw].every(Number.isFinite)) return null;
    const maxVal = Math.max(rRaw, gRaw, bRaw);
    const scale = maxVal <= 1 ? 255 : 1;
    return rgbToHex(rRaw * scale, gRaw * scale, bRaw * scale);
  }
  // Occasionally pdfjs encodes packed integer or Uint8ClampedArray
  if (first && typeof first === 'object' && 'length' in first) {
    const arr = first as ArrayLike<number>;
    if (arr.length >= 3) {
      const rRaw = Number(arr[0]);
      const gRaw = Number(arr[1]);
      const bRaw = Number(arr[2]);
      if ([rRaw, gRaw, bRaw].every(Number.isFinite)) {
        const scale = Math.max(rRaw, gRaw, bRaw) <= 1 ? 255 : 1;
        return rgbToHex(rRaw * scale, gRaw * scale, bRaw * scale);
      }
    }
  }
  return null;
}

export function colorDistanceRgb(hexA: string, hexB: string): number {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return 0;
  return Math.sqrt((a.r - b.r) ** 2 + (a.g - b.g) ** 2 + (a.b - b.b) ** 2);
}

export function isNearWhiteHex(hex: string): boolean {
  const rgb = hexToRgb(hex);
  if (!rgb) return false;
  return rgb.r >= 242 && rgb.g >= 242 && rgb.b >= 242;
}

export function colorSaturationSpread(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  return Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);
}

export function isChromaticAccentHex(hex: string, dominantHex: string): boolean {
  if (!hex || isNearWhiteHex(hex)) return false;
  const dist = colorDistanceRgb(hex, dominantHex);
  const spread = colorSaturationSpread(hex);
  // Distinct non-gray chromatic accent OR strong luminance jump from dominant body color
  return (spread >= 35 && dist >= 45) || dist >= 120;
}

export function normalizeLettersArray(raw: ReadonlyArray<string> | string): AnswerLetter[] {
  const chars = Array.isArray(raw)
    ? raw.join('')
    : String(raw ?? '');
  const set = new Set<AnswerLetter>();
  for (const ch of chars.toUpperCase()) {
    if ((ANSWER_LETTERS as readonly string[]).includes(ch)) {
      set.add(ch as AnswerLetter);
    }
  }
  return ANSWER_LETTERS.filter((l) => set.has(l));
}

export function areLetterSetsEqual(
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>
): boolean {
  const na = normalizeLettersArray(a);
  const nb = normalizeLettersArray(b);
  if (na.length === 0 || na.length !== nb.length) return false;
  return na.every((l, i) => l === nb[i]);
}

// ============================================================================
// CHANNEL A — RGB / HIGHLIGHT COLORED OPTIONS EXTRACTOR
// ============================================================================

export interface ColoredTextSpan {
  str: string;
  x: number;
  y: number;
  width?: number;
  height?: number;
  colorHex: string;
  highlightHex?: string | null;
  fontName?: string;
}

export interface RgbColoredOptionEvidence {
  label: AnswerLetter;
  optionText: string;
  colorHex: string;
  source: 'text_color' | 'highlight_rect';
  coloredCharRatio: number;
}

export interface RgbQuestionKeyCandidate {
  pageNumber: number;
  questionNumber: string | null;
  stem: string;
  allOptions: Array<{ label: AnswerLetter; optionText: string; dominantColorHex: string }>;
  selectedLetters: AnswerLetter[];
  accentColorHex: string;
  dominantOptionColorHex: string;
  evidence: RgbColoredOptionEvidence[];
  confidence: 'high' | 'ambiguous';
  reason: string;
}

export interface RgbPageExtractionResult {
  dominantBodyColorHex: string;
  candidates: RgbQuestionKeyCandidate[];
  rejectedBlocks: Array<{
    pageNumber: number;
    questionNumber: string | null;
    reason: 'all_options_colored' | 'heading_only_color' | 'conflicting_colors' | 'prefix_only_color';
    sample: string;
  }>;
}

interface VisualLine {
  y: number;
  spans: ColoredTextSpan[];
  text: string;
}

const OPTION_LINE_PREFIX_RE = /^\s*([A-E])\s*(?:[.)\-–—:]|\s-\s)\s*(.+)$/;
const QUESTION_START_RE = /^\s*(?:Q(?:uestion)?\s*)?(\d{1,3})\s*(?:[-–—.)/:\s])\s*(.*)$/i;
const INLINE_OPTION_SPLIT_RE = /(?:^|\s{2,}|\t)([A-E])\s*[.)\-–—]\s+/g;

function groupSpansIntoVisualLines(spans: ReadonlyArray<ColoredTextSpan>): VisualLine[] {
  const clean = spans
    .filter((s) => s.str && s.str.length > 0 && Number.isFinite(s.x) && Number.isFinite(s.y))
    .slice()
    .sort((a, b) => {
      if (Math.abs(a.y - b.y) <= 3.5) return a.x - b.x;
      return b.y - a.y; // PDF y axis goes bottom-to-top
    });

  const lines: VisualLine[] = [];
  for (const span of clean) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - span.y) <= 3.5) {
      last.spans.push(span);
    } else {
      lines.push({ y: span.y, spans: [span], text: '' });
    }
  }

  for (const line of lines) {
    line.spans.sort((a, b) => a.x - b.x);
    let text = '';
    for (let i = 0; i < line.spans.length; i += 1) {
      const s = line.spans[i];
      const prev = i > 0 ? line.spans[i - 1] : null;
      if (prev) {
        const prevEnd = prev.x + (prev.width ?? prev.str.length * 4.5);
        const gap = s.x - prevEnd;
        if (gap >= 14 && !text.endsWith('  ')) text += '  ';
        else if (gap >= 1.5 && !text.endsWith(' ') && !s.str.startsWith(' ')) text += ' ';
      }
      text += s.str;
    }
    line.text = text.replace(/[ \t]+/g, ' ').trim();
  }
  return lines.filter((l) => l.text.length > 0);
}

/**
 * Splits a visual line that contains multiple horizontal option columns
 * (e.g., "A. Glucose   B. Fructose") into separate logical option chunks preserving spans.
 */
function splitLineIntoOptionChunks(
  line: VisualLine
): Array<{ text: string; spans: ColoredTextSpan[] }> {
  // Check for horizontal gaps >= 18px followed by an option label
  const chunks: Array<{ text: string; spans: ColoredTextSpan[] }> = [];
  let current: ColoredTextSpan[] = [];

  for (let i = 0; i < line.spans.length; i += 1) {
    const s = line.spans[i];
    const prev = i > 0 ? line.spans[i - 1] : null;
    if (prev && current.length > 0) {
      const prevEnd = prev.x + (prev.width ?? prev.str.length * 4.5);
      const gap = s.x - prevEnd;
      if (gap >= 18 && /^[A-E]\s*[.)\-–—]\s*/.test(s.str.trim())) {
        const txt = current.map((c) => c.str).join(' ').replace(/\s+/g, ' ').trim();
        if (txt) chunks.push({ text: txt, spans: current });
        current = [s];
        continue;
      }
    }
    current.push(s);
  }
  if (current.length > 0) {
    const txt = current.map((c) => c.str).join(' ').replace(/\s+/g, ' ').trim();
    if (txt) chunks.push({ text: txt, spans: current });
  }

  // Fallback check if inline options came packed in one string span
  if (chunks.length === 1) {
    const raw = chunks[0].text;
    INLINE_OPTION_SPLIT_RE.lastIndex = 0;
    const matches = Array.from(raw.matchAll(INLINE_OPTION_SPLIT_RE));
    if (matches.length >= 2) {
      const spanColor = chunks[0].spans[0]?.colorHex ?? '#000000';
      const spanHighlight = chunks[0].spans[0]?.highlightHex ?? null;
      const out: Array<{ text: string; spans: ColoredTextSpan[] }> = [];
      for (let i = 0; i < matches.length; i += 1) {
        const start = matches[i].index ?? 0;
        const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length;
        const part = raw.slice(start, end).trim();
        if (part) {
          out.push({
            text: part,
            spans: [{ str: part, x: start, y: line.y, colorHex: spanColor, highlightHex: spanHighlight }],
          });
        }
      }
      return out;
    }
  }

  return chunks;
}

function findDominantColor(counts: Map<string, number>, fallback = '#000000'): string {
  let bestHex = fallback;
  let bestCount = 0;
  for (const [hex, cnt] of counts.entries()) {
    if (cnt > bestCount) {
      bestCount = cnt;
      bestHex = hex;
    }
  }
  return bestHex;
}

function isLikelyHeadingLine(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/^(?:chapitre|partie|section|module|universit[eé]|facult[eé]|correction|corrig[eé]|examen|emd|rattrapage|s[eé]rie)\b/i.test(t)) {
    return true;
  }
  // Short ALL-CAPS titles
  const letters = t.replace(/[^A-Za-zÀ-ÿ]/g, '');
  if (letters.length >= 5 && letters === letters.toUpperCase() && !OPTION_LINE_PREFIX_RE.test(t)) {
    return true;
  }
  return false;
}

export function extractRgbColoredOptionKeysFromPage(input: {
  pageNumber: number;
  spans: ReadonlyArray<ColoredTextSpan>;
  dominantBodyColorOverride?: string;
}): RgbPageExtractionResult {
  const lines = groupSpansIntoVisualLines(input.spans);

  // Determine dominant body color across entire page (ignore near-white).
  // Count per-option dominant color votes first so colored question stems or a
  // single long red/green answer option never invert short black options into an "accent".
  const colorCharCounts = new Map<string, number>();
  let totalNonWhiteChars = 0;
  const darkNeutralCounts = new Map<string, number>();
  let totalDarkNeutralChars = 0;
  const optionLineColorVotes = new Map<string, number>();
  const optionLineDarkNeutralVotes = new Map<string, number>();
  let totalOptionLinesWithColor = 0;

  for (const line of lines) {
    if (isLikelyHeadingLine(line.text)) continue;
    const isOptLine = OPTION_LINE_PREFIX_RE.test(line.text);
    const lineColorCounts = isOptLine ? new Map<string, number>() : null;
    for (const s of line.spans) {
      const len = s.str.replace(/\s+/g, '').length;
      if (len === 0 || isNearWhiteHex(s.colorHex)) continue;
      totalNonWhiteChars += len;
      colorCharCounts.set(s.colorHex, (colorCharCounts.get(s.colorHex) ?? 0) + len);
      if (lineColorCounts) {
        lineColorCounts.set(s.colorHex, (lineColorCounts.get(s.colorHex) ?? 0) + len);
      }
      const rgb = hexToRgb(s.colorHex);
      if (rgb && colorSaturationSpread(s.colorHex) <= 20 && Math.max(rgb.r, rgb.g, rgb.b) <= 95) {
        totalDarkNeutralChars += len;
        darkNeutralCounts.set(s.colorHex, (darkNeutralCounts.get(s.colorHex) ?? 0) + len);
      }
    }
    if (lineColorCounts && lineColorCounts.size > 0) {
      const lineDom = findDominantColor(lineColorCounts, '#000000');
      optionLineColorVotes.set(lineDom, (optionLineColorVotes.get(lineDom) ?? 0) + 1);
      const rgb = hexToRgb(lineDom);
      if (rgb && colorSaturationSpread(lineDom) <= 20 && Math.max(rgb.r, rgb.g, rgb.b) <= 95) {
        optionLineDarkNeutralVotes.set(lineDom, (optionLineDarkNeutralVotes.get(lineDom) ?? 0) + 1);
      }
      totalOptionLinesWithColor += 1;
    }
  }
  const preferDarkNeutralPage =
    totalNonWhiteChars > 0 && totalDarkNeutralChars / totalNonWhiteChars >= 0.25;
  let dominantBodyColorHex = input.dominantBodyColorOverride ?? '';
  if (!dominantBodyColorHex) {
    if (optionLineDarkNeutralVotes.size > 0 && optionLineColorVotes.size >= 2) {
      // Whenever option lines mix dark neutral (e.g. black/dark gray) with chromatic
      // answer highlights (green/red/blue), dark neutral is the true body color even if
      // a multi-answer QCM highlights >= 2 of 3 options or has a long colored option.
      dominantBodyColorHex = findDominantColor(optionLineDarkNeutralVotes, '#000000');
    } else if (totalOptionLinesWithColor >= 2) {
      // No dark neutral option lines (e.g. dark-blue body + red answers) -> vote by line count
      let bestHex = '';
      let bestVotes = -1;
      for (const [hex, votes] of optionLineColorVotes.entries()) {
        if (votes > bestVotes) {
          bestHex = hex;
          bestVotes = votes;
        }
      }
      dominantBodyColorHex = bestHex || '#000000';
    } else {
      dominantBodyColorHex = preferDarkNeutralPage
        ? findDominantColor(darkNeutralCounts, '#000000')
        : findDominantColor(colorCharCounts, '#000000');
    }
  }

  interface DraftOption {
    label: AnswerLetter;
    optionText: string;
    spans: ColoredTextSpan[];
  }
  interface DraftQuestion {
    questionNumber: string | null;
    stemLines: string[];
    options: DraftOption[];
  }

  const blocks: DraftQuestion[] = [];
  let current: DraftQuestion | null = null;

  for (const line of lines) {
    const chunks = splitLineIntoOptionChunks(line);
    let handledAsOption = false;

    for (const chunk of chunks) {
      const optMatch = chunk.text.match(OPTION_LINE_PREFIX_RE);
      if (optMatch) {
        const label = optMatch[1].toUpperCase() as AnswerLetter;
        const optText = optMatch[2].trim();
        // Skip false option-like lines before any question stem unless it's clearly A.
        if (!current) {
          if (label === 'A') {
            current = { questionNumber: null, stemLines: [], options: [] };
            blocks.push(current);
          } else {
            continue;
          }
        }
        // If we already have >= 3 options and label restarts at 'A', start a new question
        if (label === 'A' && current.options.length >= 2) {
          current = { questionNumber: null, stemLines: [], options: [] };
          blocks.push(current);
        }
        current.options.push({ label, optionText: optText, spans: chunk.spans });
        handledAsOption = true;
      }
    }

    if (handledAsOption) continue;

    if (isLikelyHeadingLine(line.text)) {
      if (current && current.options.length >= 2) {
        current = null;
      }
      continue;
    }

    const qMatch = line.text.match(QUESTION_START_RE);
    const looksLikeNewQuestion =
      Boolean(qMatch) &&
      line.text.length >= 8 &&
      !/^\d{1,3}\s*[:.\-–—)=]\s*[A-E](?:\s*[,;+/&\s-]\s*[A-E]){0,4}$/i.test(line.text.trim());

    if (looksLikeNewQuestion && qMatch) {
      current = {
        questionNumber: qMatch[1],
        stemLines: [qMatch[2]?.trim() || line.text],
        options: [],
      };
      blocks.push(current);
    } else if (current) {
      if (current.options.length === 0) {
        current.stemLines.push(line.text);
      } else {
        // Multi-line continuation of last option
        const lastOpt = current.options[current.options.length - 1];
        if (line.text.length <= 160 && !/\?$/.test(line.text)) {
          lastOpt.optionText = `${lastOpt.optionText} ${line.text}`.trim();
          lastOpt.spans.push(...line.spans);
        }
      }
    }
  }

  const candidates: RgbQuestionKeyCandidate[] = [];
  const rejectedBlocks: RgbPageExtractionResult['rejectedBlocks'] = [];

  for (const blk of blocks) {
    if (blk.options.length < 2) continue;
    // Deduplicate option labels (keep first occurrence in block)
    const seenLabels = new Set<AnswerLetter>();
    const uniqueOpts: DraftOption[] = [];
    for (const o of blk.options) {
      if (!seenLabels.has(o.label)) {
        seenLabels.add(o.label);
        uniqueOpts.push(o);
      }
    }
    if (uniqueOpts.length < 2) continue;

    // Measure color distribution per option (separating prefix label vs option prose)
    const optStats = uniqueOpts.map((opt) => {
      const charCountsByHex = new Map<string, number>();
      let proseAccentChars = 0;
      let proseTotalChars = 0;
      let prefixAccentHex: string | null = null;
      let highlightHex: string | null = null;
      let seenPrefix = false;

      for (const s of opt.spans) {
        if (s.highlightHex && !isNearWhiteHex(s.highlightHex)) {
          highlightHex = s.highlightHex;
        }
        const trimmed = s.str.replace(/\s+/g, '');
        if (!trimmed || isNearWhiteHex(s.colorHex)) continue;
        const isPrefixChunk =
          !seenPrefix && /^[A-E][.)\-–—:]?$/.test(trimmed);
        if (isPrefixChunk) {
          seenPrefix = true;
          if (isChromaticAccentHex(s.colorHex, dominantBodyColorHex)) {
            prefixAccentHex = s.colorHex;
          }
          continue;
        }
        seenPrefix = true;
        proseTotalChars += trimmed.length;
        charCountsByHex.set(s.colorHex, (charCountsByHex.get(s.colorHex) ?? 0) + trimmed.length);
        if (isChromaticAccentHex(s.colorHex, dominantBodyColorHex)) {
          proseAccentChars += trimmed.length;
        }
      }

      const domOptHex = findDominantColor(charCountsByHex, dominantBodyColorHex);
      const proseAccentRatio = proseTotalChars > 0 ? proseAccentChars / proseTotalChars : 0;
      const accentFromProse =
        isChromaticAccentHex(domOptHex, dominantBodyColorHex) && proseAccentRatio >= 0.45
          ? domOptHex
          : null;

      return {
        label: opt.label,
        optionText: opt.optionText,
        domOptHex,
        accentFromProse,
        proseAccentRatio,
        prefixAccentHex,
        highlightHex,
      };
    });

    // Check highlight rectangles first (strongest visual signal when only 1..N-1 options highlighted)
    const highlightedOpts = optStats.filter((o) => o.highlightHex !== null);
    if (highlightedOpts.length > 0 && highlightedOpts.length < optStats.length) {
      const hlColors = new Set(highlightedOpts.map((o) => o.highlightHex!));
      const primaryHl = highlightedOpts[0].highlightHex!;
      if (hlColors.size === 1) {
        candidates.push({
          pageNumber: input.pageNumber,
          questionNumber: blk.questionNumber,
          stem: blk.stemLines.join(' ').trim(),
          allOptions: optStats.map((o) => ({
            label: o.label,
            optionText: o.optionText,
            dominantColorHex: o.highlightHex ?? o.domOptHex,
          })),
          selectedLetters: normalizeLettersArray(highlightedOpts.map((o) => o.label)),
          accentColorHex: primaryHl,
          dominantOptionColorHex: dominantBodyColorHex,
          evidence: highlightedOpts.map((o) => ({
            label: o.label,
            optionText: o.optionText,
            colorHex: o.highlightHex!,
            source: 'highlight_rect',
            coloredCharRatio: 1,
          })),
          confidence: 'high',
          reason: `Surlignage PDF ${primaryHl} appliqué à ${highlightedOpts.length}/${optStats.length} option(s).`,
        });
        continue;
      }
    }

    // Check option prose fill colors
    const proseColoredOpts = optStats.filter((o) => o.accentFromProse !== null);
    if (proseColoredOpts.length === 0) {
      // Reject prefix-only color cues as ambiguous/decorative unless caller wants inspection
      const prefixColored = optStats.filter((o) => o.prefixAccentHex !== null);
      if (prefixColored.length > 0 && prefixColored.length < optStats.length) {
        rejectedBlocks.push({
          pageNumber: input.pageNumber,
          questionNumber: blk.questionNumber,
          reason: 'prefix_only_color',
          sample: prefixColored.map((o) => `${o.label}:${o.prefixAccentHex}`).join(', '),
        });
      }
      continue;
    }

    // Guard: ALL options colored the same accent color -> decorative styling, NOT an answer key!
    if (proseColoredOpts.length === optStats.length) {
      rejectedBlocks.push({
        pageNumber: input.pageNumber,
        questionNumber: blk.questionNumber,
        reason: 'all_options_colored',
        sample: `Toutes les ${optStats.length} options colorées (${proseColoredOpts[0].accentFromProse})`,
      });
      continue;
    }

    // Group colored options by distinct accent color (tolerance ~35 RGB units)
    const accentClusters: Array<{ hex: string; opts: typeof proseColoredOpts }> = [];
    for (const o of proseColoredOpts) {
      const hex = o.accentFromProse!;
      const existing = accentClusters.find((c) => colorDistanceRgb(c.hex, hex) <= 35);
      if (existing) existing.opts.push(o);
      else accentClusters.push({ hex, opts: [o] });
    }

    if (accentClusters.length > 1) {
      rejectedBlocks.push({
        pageNumber: input.pageNumber,
        questionNumber: blk.questionNumber,
        reason: 'conflicting_colors',
        sample: accentClusters.map((c) => `${c.hex}(${c.opts.map((o) => o.label).join(',')})`).join(' vs '),
      });
      candidates.push({
        pageNumber: input.pageNumber,
        questionNumber: blk.questionNumber,
        stem: blk.stemLines.join(' ').trim(),
        allOptions: optStats.map((o) => ({
          label: o.label,
          optionText: o.optionText,
          dominantColorHex: o.domOptHex,
        })),
        selectedLetters: [],
        accentColorHex: accentClusters[0].hex,
        dominantOptionColorHex: dominantBodyColorHex,
        evidence: proseColoredOpts.map((o) => ({
          label: o.label,
          optionText: o.optionText,
          colorHex: o.accentFromProse!,
          source: 'text_color',
          coloredCharRatio: Number(o.proseAccentRatio.toFixed(2)),
        })),
        confidence: 'ambiguous',
        reason: `Plusieurs couleurs distinctes sur les options (${accentClusters.map((c) => c.hex).join(' vs ')}).`,
      });
      continue;
    }

    const cluster = accentClusters[0];
    // High confidence when minority accent color marks 1..(N-1) full option texts cleanly
    const allHighRatio = cluster.opts.every((o) => o.proseAccentRatio >= 0.65);
    const hasHighContrast = isChromaticAccentHex(cluster.hex, dominantBodyColorHex);

    candidates.push({
      pageNumber: input.pageNumber,
      questionNumber: blk.questionNumber,
      stem: blk.stemLines.join(' ').trim(),
      allOptions: optStats.map((o) => ({
        label: o.label,
        optionText: o.optionText,
        dominantColorHex: o.domOptHex,
      })),
      selectedLetters: normalizeLettersArray(cluster.opts.map((o) => o.label)),
      accentColorHex: cluster.hex,
      dominantOptionColorHex: dominantBodyColorHex,
      evidence: cluster.opts.map((o) => ({
        label: o.label,
        optionText: o.optionText,
        colorHex: o.accentFromProse!,
        source: 'text_color',
        coloredCharRatio: Number(o.proseAccentRatio.toFixed(2)),
      })),
      confidence: allHighRatio && hasHighContrast ? 'high' : 'ambiguous',
      reason: `Couleur ${cluster.hex} (corps ${dominantBodyColorHex}) sur ${cluster.opts.length}/${optStats.length} option(s).`,
    });
  }

  return {
    dominantBodyColorHex,
    candidates,
    rejectedBlocks,
  };
}

// ============================================================================
// CHANNEL B — SECTION-SCOPED TRAILING GRIDS WITH ANTI-ALL-A GUARD
// ============================================================================

export interface TrailingGridEntry {
  questionNumber: string;
  letters: AnswerLetter[];
  pageNumber: number;
  sectionTitle: string | null;
  sectionTokens: string[];
  subExamSignature?: string | null;
  rawSnippet: string;
  blockId?: string;
  hasExplicitHeader?: boolean;
  isUntitled?: boolean;
}

export interface TrailingGridBlockSummary {
  blockId: string;
  pageNumber: number;
  sectionTitle: string | null;
  sectionTokens: string[];
  subExamSignature: string | null;
  questionNumbers: string[];
  minQ: number | null;
  maxQ: number | null;
  entryCount: number;
  hasExplicitHeader: boolean;
  isUntitled: boolean;
  samplePairs?: string[];
  surroundingTextAbove?: string;
  surroundingTextBelow?: string;
  entries?: Array<{ questionNumber: string; letters: AnswerLetter[]; rawSnippet: string }>;
  skippedEntriesCount?: number;
  resolvedBlockLabel?: string | null;
  resolvedScopeSource?:
    | 'manual_mapping'
    | 'section_heading'
    | 'nearest_page_block'
    | 'unique_q_range'
    | 'single_block_pdf'
    | null;
  isPersistedBinding?: boolean;
  isIgnored?: boolean;
}

export interface RejectedGridBlock {
  pageNumber: number;
  reason: 'uniform_single_letter_false_positive' | 'prose_option_lines';
  dominantLetter: string | null;
  dominantRatio: number;
  entryCount: number;
  samplePairs: string[];
  detail: string;
}

export interface TrailingGridExtractionResult {
  validGridPages: number[];
  entries: TrailingGridEntry[];
  gridBlocks?: TrailingGridBlockSummary[];
  rejectedBlocks: RejectedGridBlock[];
  hasMultipleDistinctSections: boolean;
}

const GRID_EXPLICIT_HEADER_RE =
  /\b(?:corrig[eé]\s*(?:type|officiel)?|grille\s+de\s+correction|tableau\s+des?\s+r[eé]ponses?|[eé]l[eé]ments?\s+de\s+r[eé]ponse|correction\s*type|bar[eè]me\s*\/?\s*corrig[eé]|r[eé]ponses?\s*(?:exactes?|correctes?|justes?)?\s*:)\b/i;

const SECTION_HEADING_RE =
  /^(?:(?:chapitre|partie|section|cours|s[eé]rie|td|emd|examen|rattrapage|contr[oô]le|structure\s+des?|m[eé]tabolisme\s+des?|g[eé]n[eé]ralit[eé]s\s+sur|biosynth[eè]se\s+des?)\s*[^\n]{2,80}|(?:les\s+)?(?:glucides|lipides|prot[eé]ines|acides\s+amin[eé]s|peptides|enzymologie|enzymes|m[eé]tabolisme|glycolyse|bio[eé]nerg[eé]tique|acides\s+nucl[eé]iques|vitamines|lipoprot[eé]ines|cycle\s+de\s+krebs)[^\n]{0,60})$/i;

const GENERIC_EXAM_SECTION_TOKENS = new Set([
  'medecine',
  'pharmacie',
  'dentaire',
  'chirurgie',
  'faculte',
  'universite',
  'emd',
  'examen',
  'exam',
  'rattrapage',
  'controle',
  'cours',
  'serie',
  'qcm',
  'qcs',
  'qroc',
  'corrige',
  'correction',
  'type',
  'officiel',
  'module',
  'biochimie',
  'biologie',
  'chimie',
  'physique',
  'annee',
  'semestre',
  'chapitre',
  'partie',
  'section',
  'classe',
  'classes',
  'classee',
  'classees',
  'tizi',
  'ouzou',
  'alger',
  'oran',
  'constantine',
  'setif',
  'blida',
  'annaba',
  'pdf',
  'doc',
  'sujet',
  'grille',
  'reponse',
  'reponses',
  'les',
  'des',
  'sur',
  'par',
  'pour',
  'avec',
  'sans',
  'dans',
  'aux',
  'structure',
  'generalites',
  'notion',
  'notions',
  'introduction',
]);

export function filterDistinctiveSectionTokens(tokens: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of tokens) {
    const t = normalizeForensicText(raw).trim();
    if (!t || t.length < 3) continue;
    if (GENERIC_EXAM_SECTION_TOKENS.has(t)) continue;
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/**
 * Extracts normalized sub-exam signatures like "emd1-2022", "rattrapage-2021",
 * "controle-2023", "examen-2020" from a section heading or sourceQuestionRef.
 */
export function extractSubExamSignature(rawText: string | null | undefined): string | null {
  if (!rawText) return null;
  const norm = normalizeForensicText(rawText)
    .replace(/[-_./]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const yearMatch = norm.match(/\b(20[12]\d)\b/);
  const year = yearMatch?.[1] ?? null;

  const emdMatch = norm.match(/\bemd\s*([1-4])\b/);
  if (emdMatch && year) return `emd${emdMatch[1]}-${year}`;
  if (emdMatch) return `emd${emdMatch[1]}`;

  if (/\brattrapage\b|\bratt\b/.test(norm)) {
    return year ? `rattrapage-${year}` : 'rattrapage';
  }
  if (/\bcontrole\b|\binterro\b/.test(norm)) {
    const numMatch = norm.match(/\b(?:controle|interro)\s*([1-4])\b/);
    return year
      ? `controle${numMatch?.[1] ?? ''}-${year}`
      : `controle${numMatch?.[1] ?? ''}`;
  }
  if (/\bexamen\b|\bfinal\b/.test(norm)) {
    const sesMatch = norm.match(/\b(?:session|s)\s*([12])\b/);
    return year ? `examen${sesMatch?.[1] ?? ''}-${year}` : 'examen';
  }
  return null;
}

// Matches multi-column pairs like "Q01: B  Q10: A,C,E", "01-AB", "03-BCD", "01- ACD", "04-BD", "02-BCE"
// Strictly skips slash-variants (e.g. "28-ACE/AC/E") and hyphen-separated out-of-A-E lists ("31-A-E-G-H-J").
const GRID_PAIR_TOKEN_RE =
  /(?:^|[\s;|•·\t])(?:Q\s*|N\s*[°o]\s*)?(\d{1,3})\s*(?:[:.\-–—)=]+|\s+)\s*([A-E]{1,5}|[A-E](?:\s*[,;+&\s]\s*[A-E]){0,4})(?=\s|$|[;|•·\t])/gi;

const GRID_SKIPPED_COMPLEX_TOKEN_RE =
  /(?:^|[\s;|•·\t])(?:Q\s*|N\s*[°o]\s*)?\d{1,3}\s*[:.\-–—)=]+\s*[A-Za-z]{1,5}(?:\/[A-Za-z]{1,5})+(?=\s|$|[;|•·\t])|(?:^|[\s;|•·\t])(?:Q\s*|N\s*[°o]\s*)?\d{1,3}\s*[:.\-–—)=]+\s*[A-Za-z](?:-[A-Za-z]){2,}(?=\s|$|[;|•·\t])|(?:^|[\s;|•·\t])(?:Q\s*|N\s*[°o]\s*)?\d{1,3}\s*[:.\-–—)=]+\s*(?=[A-Z]{2,5}(?:\s|$|[;|•·\t]))[A-Z]*[F-Z][A-Z]*(?=\s|$|[;|•·\t])/g;

function countSkippedComplexGridTokens(line: string): number {
  GRID_SKIPPED_COMPLEX_TOKEN_RE.lastIndex = 0;
  return Array.from(line.matchAll(GRID_SKIPPED_COMPLEX_TOKEN_RE)).length;
}

function isProseOptionLine(line: string): boolean {
  const t = line.trim();
  // Starts with A./B)/C- followed by a word >= 4 letters -> real MCQ option prose, NOT a grid row!
  if (/^[A-E]\s*[.)\-–—]\s+[A-Za-zÀ-ÿ]{3,}/.test(t)) return true;
  // Contains lowercase French prose sentences longer than 28 chars after removing valid/skipped key tokens
  const strippedKeys = t
    .replace(GRID_SKIPPED_COMPLEX_TOKEN_RE, '')
    .replace(GRID_PAIR_TOKEN_RE, '')
    .replace(/[^a-zA-ZÀ-ÿ]/g, '');
  if (strippedKeys.length >= 28) return true;
  return false;
}

function isPureGridRow(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > 220) return false;
  if (isProseOptionLine(t)) return false;

  GRID_PAIR_TOKEN_RE.lastIndex = 0;
  const matches = Array.from(t.matchAll(GRID_PAIR_TOKEN_RE));
  const skippedCount = countSkippedComplexGridTokens(t);
  if (matches.length === 0 && skippedCount === 0) return false;

  // Measure how much of the line is actually key tokens vs unrelated prose
  const residue = t
    .replace(GRID_SKIPPED_COMPLEX_TOKEN_RE, ' ')
    .replace(GRID_PAIR_TOKEN_RE, ' ')
    .replace(/[|•·;:,.\-–—()[\]/\s]/g, '');
  // Allow tiny headers like "R", "CT", or "QCM" residue, reject real sentences
  return residue.length <= 10;
}

/**
 * Parses stacked grid pairs where one line is question numbers ("Q01 Q02 Q03")
 * and the next line is answer letters ("B  A,C  E").
 */
function parseStackedHeaderAndAnswerRow(
  headerLine: string,
  answerLine: string,
  pageNumber: number,
  sectionTitle: string | null,
  sectionTokens: string[]
): TrailingGridEntry[] {
  const qNums = headerLine
    .trim()
    .split(/\s+/)
    .map((tok) => tok.match(/^(?:Q|N°?)?(\d{1,3})$/i)?.[1] ?? null);
  const ansTokens = answerLine
    .trim()
    .split(/\s+/)
    .map((tok) => {
      const cleaned = tok.toUpperCase().replace(/[^A-E,+/]/g, '');
      if (!/^[A-E](?:[,+/][A-E]){0,4}$/.test(cleaned)) return null;
      return normalizeLettersArray(cleaned);
    });
  if (qNums.length < 3 || qNums.length !== ansTokens.length) return [];
  if (qNums.some((q) => !q) || ansTokens.some((a) => !a || a.length === 0)) return [];

  const subExamSignature = extractSubExamSignature(sectionTitle);
  return qNums.map((q, i) => ({
    questionNumber: q!,
    letters: ansTokens[i]!,
    pageNumber,
    sectionTitle,
    sectionTokens,
    subExamSignature,
    rawSnippet: `Q${q}:${ansTokens[i]!.join(',')}`,
  }));
}

export function extractTrailingAnswerGridsWithGuards(
  pageTexts: ReadonlyArray<string>
): TrailingGridExtractionResult {
  const validGridPages: number[] = [];
  const allEntries: TrailingGridEntry[] = [];
  const gridBlocks: TrailingGridBlockSummary[] = [];
  const rejectedBlocks: RejectedGridBlock[] = [];
  const distinctSections = new Set<string>();

  // Track the most recent non-empty sub-exam/section heading seen on a preceding page
  // so an untitled grid at the top of the next page (e.g. QCM tizi p.14) can carry context.
  let carryOverHeadingTitle: string | null = null;
  let carryOverHeadingTokens: string[] = [];
  let carryOverHeadingPage = -1;

  for (let i = 0; i < pageTexts.length; i += 1) {
    const rawPage = pageTexts[i] ?? '';
    if (rawPage.trim().length < 10) continue;
    const pNum = i + 1;
    const lines = rawPage.split(/\r?\n/);

    let currentSectionTitle: string | null = null;
    let currentSectionTokens: string[] = [];
    let inheritedFromPrevPage = false;
    let explicitHeaderSeen = false;
    let proseLinesOnPage = 0;
    let pagePureGridLines = 0;

    // Group entries into section-scoped blocks on this page so each block gets anti-all-A checked
    const sectionBlocks: Array<{
      blockIndex: number;
      sectionTitle: string | null;
      sectionTokens: string[];
      inheritedFromPrevPage: boolean;
      hasExplicitHeader: boolean;
      entries: TrailingGridEntry[];
      seenKeys: Set<string>;
      skippedEntriesCount: number;
      hadProseNearby: boolean;
      firstLineIdx: number;
      lastLineIdx: number;
    }> = [];

    const ensureBlock = (
      secTitle: string | null,
      secTokens: string[],
      expHdr: boolean,
      inherited: boolean,
      lineIdx: number
    ) => {
      const last = sectionBlocks[sectionBlocks.length - 1];
      if (last && last.sectionTitle === secTitle) {
        if (expHdr) last.hasExplicitHeader = true;
        last.lastLineIdx = Math.max(last.lastLineIdx, lineIdx);
        return last;
      }
      const b = {
        blockIndex: sectionBlocks.length + 1,
        sectionTitle: secTitle,
        sectionTokens: secTokens,
        inheritedFromPrevPage: inherited,
        hasExplicitHeader: expHdr,
        entries: [] as TrailingGridEntry[],
        seenKeys: new Set<string>(),
        skippedEntriesCount: 0,
        hadProseNearby: false,
        firstLineIdx: lineIdx,
        lastLineIdx: lineIdx,
      };
      sectionBlocks.push(b);
      return b;
    };

    for (let li = 0; li < lines.length; li += 1) {
      const trimmed = lines[li].trim();
      if (!trimmed) continue;

      if (GRID_EXPLICIT_HEADER_RE.test(trimmed)) {
        explicitHeaderSeen = true;
        // Check if header itself carries a section hint like "Corrigé Glucides"
        const afterColon = trimmed
          .replace(GRID_EXPLICIT_HEADER_RE, '')
          .replace(/^[:\-\s]+/, '')
          .trim();
        if (
          afterColon.length >= 4 &&
          afterColon.length <= 60 &&
          !/[A-E]\s*[:.]/.test(afterColon)
        ) {
          currentSectionTitle = afterColon;
          currentSectionTokens = tokenizeForensicText(afterColon);
          inheritedFromPrevPage = false;
          carryOverHeadingTitle = currentSectionTitle;
          carryOverHeadingTokens = currentSectionTokens;
          carryOverHeadingPage = pNum;
        }
        ensureBlock(currentSectionTitle, currentSectionTokens, true, inheritedFromPrevPage, li);
        continue;
      }

      if (
        trimmed.length <= 80 &&
        !isPureGridRow(trimmed) &&
        !/\bwithout\s+ct\b/i.test(trimmed) &&
        SECTION_HEADING_RE.test(trimmed)
      ) {
        currentSectionTitle = trimmed;
        currentSectionTokens = tokenizeForensicText(trimmed);
        inheritedFromPrevPage = false;
        carryOverHeadingTitle = currentSectionTitle;
        carryOverHeadingTokens = currentSectionTokens;
        carryOverHeadingPage = pNum;
        continue;
      }

      // Check stacked grid format: row of Q numbers + row of letters
      if (li + 1 < lines.length) {
        const stacked = parseStackedHeaderAndAnswerRow(
          trimmed,
          lines[li + 1].trim(),
          pNum,
          currentSectionTitle,
          currentSectionTokens
        );
        if (stacked.length >= 3) {
          pagePureGridLines += 2;
          const useTitle =
            currentSectionTitle ??
            (carryOverHeadingPage >= pNum - 1 ? carryOverHeadingTitle : null);
          const useTokens = currentSectionTitle
            ? currentSectionTokens
            : carryOverHeadingPage >= pNum - 1
              ? carryOverHeadingTokens
              : [];
          const isInherited = !currentSectionTitle && Boolean(useTitle);
          const blk = ensureBlock(useTitle, useTokens, explicitHeaderSeen, isInherited, li);
          blk.lastLineIdx = Math.max(blk.lastLineIdx, li + 1);
          const blockId = `p${pNum}-b${blk.blockIndex}`;
          for (const entry of stacked) {
            const k = `${entry.questionNumber}:${entry.letters.join(',')}`;
            if (!blk.seenKeys.has(k)) {
              blk.seenKeys.add(k);
              blk.entries.push({
                ...entry,
                sectionTitle: useTitle,
                sectionTokens: useTokens,
                subExamSignature: extractSubExamSignature(useTitle),
                blockId,
                hasExplicitHeader: blk.hasExplicitHeader,
                isUntitled: !useTitle || isInherited,
              });
            }
          }
          li += 1;
          continue;
        }
      }

      if (isProseOptionLine(trimmed)) {
        proseLinesOnPage += 1;
        if (sectionBlocks.length > 0) {
          sectionBlocks[sectionBlocks.length - 1].hadProseNearby = true;
        }
        continue;
      }

      if (!isPureGridRow(trimmed)) {
        continue;
      }

      pagePureGridLines += 1;
      const useTitle =
        currentSectionTitle ??
        (carryOverHeadingPage >= pNum - 1 ? carryOverHeadingTitle : null);
      const useTokens = currentSectionTitle
        ? currentSectionTokens
        : carryOverHeadingPage >= pNum - 1
          ? carryOverHeadingTokens
          : [];
      const isInherited = !currentSectionTitle && Boolean(useTitle);
      const blk = ensureBlock(useTitle, useTokens, explicitHeaderSeen, isInherited, li);
      const blockId = `p${pNum}-b${blk.blockIndex}`;
      const skippedOnLine = countSkippedComplexGridTokens(trimmed);
      if (skippedOnLine > 0) {
        blk.skippedEntriesCount += skippedOnLine;
      }

      // Strip skipped slash-variant / out-of-range tokens before extracting valid pairs
      const sanitizedLine = trimmed.replace(GRID_SKIPPED_COMPLEX_TOKEN_RE, ' ');
      GRID_PAIR_TOKEN_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = GRID_PAIR_TOKEN_RE.exec(sanitizedLine)) !== null) {
        const qNum = match[1];
        const letters = normalizeLettersArray(match[2]);
        if (!qNum || letters.length === 0 || letters.length > 5) continue;
        const k = `${qNum}:${letters.join(',')}`;
        if (blk.seenKeys.has(k)) continue;
        blk.seenKeys.add(k);
        blk.entries.push({
          questionNumber: qNum,
          letters,
          pageNumber: pNum,
          sectionTitle: useTitle,
          sectionTokens: useTokens,
          subExamSignature: extractSubExamSignature(useTitle),
          rawSnippet: trimmed.slice(0, 120),
          blockId,
          hasExplicitHeader: blk.hasExplicitHeader,
          isUntitled: !useTitle || isInherited,
        });
      }
    }

    let pageHasValidGrid = false;
    for (const blk of sectionBlocks) {
      if (blk.entries.length < 3 && !(blk.hasExplicitHeader && blk.entries.length >= 2)) {
        continue;
      }

      // Compute uniform single-letter ratio (Mandatory Anti-All-A Guard!)
      const singleLetterCounts = new Map<string, number>();
      for (const e of blk.entries) {
        const sig = e.letters.join(',');
        singleLetterCounts.set(sig, (singleLetterCounts.get(sig) ?? 0) + 1);
      }
      let dominantSig = '';
      let dominantCount = 0;
      for (const [sig, cnt] of singleLetterCounts.entries()) {
        if (cnt > dominantCount) {
          dominantCount = cnt;
          dominantSig = sig;
        }
      }
      const dominantRatio = blk.entries.length > 0 ? dominantCount / blk.entries.length : 0;
      const isSingleLetterDominant = dominantSig.length === 1;
      const samplePairs = blk.entries
        .slice(0, 8)
        .map((e) => `Q${e.questionNumber}:${e.letters.join(',')}`);

      // Guard 1: Prose-heavy page (many A./B./C. option sentences) without an explicit header
      if (!blk.hasExplicitHeader && proseLinesOnPage >= Math.max(4, pagePureGridLines * 2)) {
        rejectedBlocks.push({
          pageNumber: pNum,
          reason: 'prose_option_lines',
          dominantLetter: isSingleLetterDominant ? dominantSig : null,
          dominantRatio: Number(dominantRatio.toFixed(2)),
          entryCount: blk.entries.length,
          samplePairs,
          detail: `Rejeté (p.${pNum}) : page majoritairement composée d'options de questions (${proseLinesOnPage} lignes de texte), pas d'une grille.`,
        });
        continue;
      }

      // Guard 2: Mandatory Anti-All-A / uniform single-letter guard (>= 85% same single letter)
      if (
        blk.entries.length >= 4 &&
        isSingleLetterDominant &&
        dominantRatio >= 0.85 &&
        !(blk.hasExplicitHeader && !blk.hadProseNearby && proseLinesOnPage === 0)
      ) {
        rejectedBlocks.push({
          pageNumber: pNum,
          reason: 'uniform_single_letter_false_positive',
          dominantLetter: dominantSig,
          dominantRatio: Number(dominantRatio.toFixed(2)),
          entryCount: blk.entries.length,
          samplePairs,
          detail: `Faux positif rejeté (p.${pNum}) : ${Math.round(dominantRatio * 100)}% des entrées valent « ${dominantSig} » (signature typique du début d'option ${dominantSig})).`,
        });
        continue;
      }

      pageHasValidGrid = true;
      const effectiveSectionTitle = blk.sectionTitle;
      if (effectiveSectionTitle && !blk.inheritedFromPrevPage) {
        distinctSections.add(normalizeForensicText(effectiveSectionTitle));
      }
      const blockId = `p${pNum}-b${blk.blockIndex}`;
      const qNums = Array.from(
        new Set(blk.entries.map((e) => String(parseInt(e.questionNumber, 10))))
      );
      const numericQs = qNums.map((n) => parseInt(n, 10)).filter(Number.isFinite);
      const aboveLines: string[] = [];
      for (let idx = blk.firstLineIdx - 1; idx >= 0 && aboveLines.length < 2; idx -= 1) {
        const cand = lines[idx]?.trim() ?? '';
        if (cand && !isPureGridRow(cand)) aboveLines.unshift(cand);
      }
      const prevPageTail =
        aboveLines.length === 0 && i > 0
          ? (pageTexts[i - 1] ?? '')
              .split(/\r?\n/)
              .map((l) => l.trim())
              .filter((l) => l.length >= 3 && !isPureGridRow(l))
              .slice(-2)
          : [];
      const belowLines: string[] = [];
      for (let idx = blk.lastLineIdx + 1; idx < lines.length && belowLines.length < 2; idx += 1) {
        const cand = lines[idx]?.trim() ?? '';
        if (cand && !isPureGridRow(cand)) belowLines.push(cand);
      }
      const surroundingTextAbove = (aboveLines.length > 0 ? aboveLines : prevPageTail)
        .join(' · ')
        .slice(0, 180);
      const surroundingTextBelow = belowLines.join(' · ').slice(0, 180);
      const blockSamplePairs = blk.entries
        .slice(0, 10)
        .map((e) => `Q${String(e.questionNumber).padStart(2, '0')}:${e.letters.join(',')}`);
      gridBlocks.push({
        blockId,
        pageNumber: pNum,
        sectionTitle: effectiveSectionTitle,
        sectionTokens: blk.sectionTokens,
        subExamSignature: extractSubExamSignature(effectiveSectionTitle),
        questionNumbers: qNums,
        minQ: numericQs.length > 0 ? Math.min(...numericQs) : null,
        maxQ: numericQs.length > 0 ? Math.max(...numericQs) : null,
        entryCount: blk.entries.length,
        hasExplicitHeader: blk.hasExplicitHeader,
        isUntitled: !effectiveSectionTitle || blk.inheritedFromPrevPage,
        samplePairs: blockSamplePairs,
        surroundingTextAbove,
        surroundingTextBelow,
        entries: blk.entries.map((e) => ({
          questionNumber: String(parseInt(e.questionNumber, 10)),
          letters: e.letters,
          rawSnippet: e.rawSnippet,
        })),
        skippedEntriesCount: blk.skippedEntriesCount,
      });
      allEntries.push(...blk.entries);
    }

    if (pageHasValidGrid) validGridPages.push(pNum);
  }

  return {
    validGridPages,
    entries: allEntries,
    gridBlocks,
    rejectedBlocks,
    hasMultipleDistinctSections: distinctSections.size >= 2,
  };
}

// ============================================================================
// QUESTION MATCHING, CROSS-VERIFICATION & EXTRA QCS SAFETY CHECK
// ============================================================================

export type KeyRecoveryCategory =
  | 'official_consensus'
  | 'rgb_only_high'
  | 'grid_only_high'
  | 'key_conflict'
  | 'ambiguous_blocked'
  | 'no_key_found';

export interface RecoverableQuestionInput {
  id: string;
  questionType: 'QCM' | 'QCS' | string;
  status: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  sourcePageNumber: number | null;
  sourceDriveFileId: string | null;
  options: Array<{ label: string; optionText: string; isCorrect: boolean }>;
  /** Phase 9.18: True when an in_review item already holds a valid, section-bound official key. */
  alreadyKeyedValid?: boolean;
}

export interface KeyRecoveryMatchResult {
  questionId: string;
  questionType: 'QCM' | 'QCS';
  status: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  category: KeyRecoveryCategory;
  recommendedLetters: AnswerLetter[];
  gridLetters: AnswerLetter[] | null;
  gridPageNumber: number | null;
  gridSectionTitle: string | null;
  /** Phase 9.18: Normalized slug written into `[pdf_grid:pXX:<section>]`. */
  gridSectionSlug?: string | null;
  gridSnippet: string | null;
  rgbLetters: AnswerLetter[] | null;
  rgbPageNumber: number | null;
  rgbHex: string | null;
  rgbOptionSamples: Array<{ label: AnswerLetter; optionText: string; colorHex: string }>;
  typeMismatchMultiKey: boolean;
  reason: string;
  currentCorrectLabels: string[];
}

export function extractQuestionNumberFromRef(ref: string | null | undefined): string | null {
  if (!ref) return null;
  const m = ref.match(/(?:#|[-_\s])Q(\d{1,3})\b/i);
  if (m?.[1]) return String(parseInt(m[1], 10));
  const m2 = ref.match(/\bQ(\d{1,3})$/i);
  return m2?.[1] ? String(parseInt(m2[1], 10)) : null;
}

export function extractSectionHintFromRef(ref: string | null | undefined): string[] {
  if (!ref) return [];
  const afterHash = ref.includes('#') ? (ref.split('#')[1] ?? '') : ref;
  const cleaned = afterHash.replace(/[-_\s]*Q\d{1,3}\b/i, '');
  return tokenizeForensicText(cleaned);
}

function tokenJaccard(aTokens: ReadonlyArray<string>, bTokens: ReadonlyArray<string>): number {
  const a = new Set(aTokens);
  const b = new Set(bTokens);
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter += 1;
  const union = new Set([...a, ...b]).size;
  return union === 0 ? 0 : inter / union;
}

export function normalizeSectionSlug(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ascii = raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return ascii.length > 0 ? ascii : null;
}

export function extractSectionSlugFromProvenanceTag(
  explanation: string | null | undefined
): string | null {
  if (!explanation) return null;
  // Matches [pdf_grid:p22:les-acides-amines-peptid]
  const gridMatch = explanation.match(/\[pdf_grid:p\d+:([a-z0-9_-]{2,64})\]/i);
  if (gridMatch?.[1]) return normalizeSectionSlug(gridMatch[1]);
  // Matches [pdf_consensus:grid_p22_les-acides-amines-peptid+rgb_...]
  const consMatch = explanation.match(/\[pdf_consensus:grid_p\d+_([a-z0-9_-]{2,64})\+rgb_/i);
  if (consMatch?.[1]) return normalizeSectionSlug(consMatch[1]);
  return null;
}

export function isUnscopedOrMismatchedGridExplanation(input: {
  explanation: string | null | undefined;
  sourceQuestionRef: string | null | undefined;
  isMultiBlockSource: boolean;
}): {
  isFlagged: boolean;
  reason: 'unscoped_legacy_grid' | 'mismatched_section_grid' | null;
  taggedSlug: string | null;
  questionSlug: string | null;
} {
  const exp = (input.explanation ?? '').trim();
  const hasGridTag = /\[pdf_grid:[^\]]+\]/i.test(exp);
  const hasConsensusGridTag = /\[pdf_consensus:grid_p\d+[^\]]*\]/i.test(exp);
  if (!hasGridTag && !hasConsensusGridTag) {
    return { isFlagged: false, reason: null, taggedSlug: null, questionSlug: null };
  }
  const taggedSlug = extractSectionSlugFromProvenanceTag(exp);
  const questionSlug = normalizeSectionSlug(extractQuestionBlockKey(input.sourceQuestionRef));

  if (taggedSlug) {
    if (questionSlug && questionSlug !== 'default' && taggedSlug !== questionSlug) {
      return {
        isFlagged: true,
        reason: 'mismatched_section_grid',
        taggedSlug,
        questionSlug,
      };
    }
    return { isFlagged: false, reason: null, taggedSlug, questionSlug };
  }

  // Legacy unscoped [pdf_grid:pXX] tag on a multi-block PDF is flagged unless legacy "section « ... »" exists
  if (hasGridTag && input.isMultiBlockSource && !/section\s*«/i.test(exp)) {
    return {
      isFlagged: true,
      reason: 'unscoped_legacy_grid',
      taggedSlug: null,
      questionSlug,
    };
  }

  return { isFlagged: false, reason: null, taggedSlug: null, questionSlug };
}

export function formatOfficialKeyProvenanceTag(params: {
  category: KeyRecoveryCategory;
  gridPageNumber?: number | null;
  gridSectionSlug?: string | null;
  rgbHex?: string | null;
  rgbPageNumber?: number | null;
}): string {
  const slug = normalizeSectionSlug(params.gridSectionSlug);
  if (
    params.category === 'official_consensus' &&
    params.gridPageNumber &&
    params.rgbHex &&
    params.rgbPageNumber
  ) {
    const gridPart = slug ? `grid_p${params.gridPageNumber}_${slug}` : `grid_p${params.gridPageNumber}`;
    return `[pdf_consensus:${gridPart}+rgb_${params.rgbHex}_p${params.rgbPageNumber}]`;
  }
  if (params.rgbHex && params.rgbPageNumber) {
    return `[pdf_rgb:${params.rgbHex}:p${params.rgbPageNumber}]`;
  }
  if (params.gridPageNumber) {
    return slug
      ? `[pdf_grid:p${params.gridPageNumber}:${slug}]`
      : `[pdf_grid:p${params.gridPageNumber}]`;
  }
  return '[pdf_recovered_key]';
}

export interface FileChannelDiagnostics {
  rgbHighCount: number;
  rgbAmbiguousCount: number;
  rgbRejectedCount: number;
  rgbSamplePairs: string[];
  /** Phase 9.18: True when zero colored/highlight options were detected in this PDF. */
  rgbEmptyHint?: boolean;
  gridValidEntryCount: number;
  gridRejectedBlockCount: number;
  gridSamplePairs: string[];
  /** Phase 9.17: Actual matched-question counts per channel so totals align with Appliquées. */
  matchedConsensusCount?: number;
  matchedFromRgbTotalCount?: number;
  matchedFromGridTotalCount?: number;
  scopedGridBlockCount?: number;
  unresolvedGridBlockCount?: number;
  genuineConflictCount: number;
  ambiguousBlockedCount: number;
  subExamTieCount: number;
  incompatibleSectionSkippedCount: number;
  recommendedTrustSource: 'consensus' | 'rgb' | 'grid' | 'manual_review' | 'none';
  summaryNote: string;
}

export const STALE_UNEXTRACTED_EXPLANATION_RE =
  /^\s*(?:\[answer_key_needs_verification\]\s*)?Corrig[eé]\s+non\s+d[eé]tect[eé]\s+automatiquement\s+lors\s+de\s+l[’']extraction\s*[—–-]\s*v[eé]rifier\s+les\s+bonnes\s+propositions\s+avant\s+publication\.?\s*(?:\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]\s*)*$/i;

export function isStaleUnextractedExplanationPlaceholder(
  text: string | null | undefined
): boolean {
  if (!text) return false;
  return STALE_UNEXTRACTED_EXPLANATION_RE.test(text.trim());
}

export function formatOfficialKeySourceLabelFr(params: {
  category: KeyRecoveryCategory;
  gridPageNumber?: number | null;
  gridSectionSlug?: string | null;
  rgbHex?: string | null;
  rgbPageNumber?: number | null;
}): string {
  const slug = normalizeSectionSlug(params.gridSectionSlug);
  const secPart = slug ? `section « ${slug} » · ` : '';
  if (
    params.category === 'official_consensus' &&
    params.gridPageNumber &&
    params.rgbPageNumber
  ) {
    return `consensus ${secPart}grille p.${params.gridPageNumber} + couleur ${params.rgbHex ?? ''} p.${params.rgbPageNumber}`.replace(/\s+/g, ' ').trim();
  }
  if (params.rgbPageNumber && params.rgbHex) {
    return `couleur ${params.rgbHex} p.${params.rgbPageNumber}`;
  }
  if (params.rgbPageNumber) {
    return `couleur p.${params.rgbPageNumber}`;
  }
  if (params.gridPageNumber) {
    return `${secPart}grille p.${params.gridPageNumber}`;
  }
  return 'PDF officiel';
}

export function buildExplanationAfterOfficialKeyRecovery(params: {
  currentExplanation: string | null | undefined;
  category: KeyRecoveryCategory;
  gridPageNumber?: number | null;
  gridSectionSlug?: string | null;
  rgbHex?: string | null;
  rgbPageNumber?: number | null;
}): string {
  const provenanceTag = formatOfficialKeyProvenanceTag({
    category: params.category,
    gridPageNumber: params.gridPageNumber,
    gridSectionSlug: params.gridSectionSlug,
    rgbHex: params.rgbHex,
    rgbPageNumber: params.rgbPageNumber,
  });

  const raw = (params.currentExplanation ?? '').trim();
  if (!raw || isStaleUnextractedExplanationPlaceholder(raw)) {
    const sourceLabel = formatOfficialKeySourceLabelFr(params);
    return `Corrigé officiel vérifié automatiquement depuis le PDF (source : ${sourceLabel}). ${provenanceTag}`;
  }

  const cleaned = raw
    .replace(/\[answer_key_needs_verification\]\s*/gi, '')
    .replace(/\[pdf_(?:consensus|rgb|grid|recovered_key)[^\]]*\]\s*/gi, '')
    .trim();

  if (!cleaned || isStaleUnextractedExplanationPlaceholder(cleaned)) {
    const sourceLabel = formatOfficialKeySourceLabelFr(params);
    return `Corrigé officiel vérifié automatiquement depuis le PDF (source : ${sourceLabel}). ${provenanceTag}`;
  }

  return `${cleaned} ${provenanceTag}`;
}

export function computeFileChannelDiagnostics(input: {
  rgbCandidates: ReadonlyArray<RgbQuestionKeyCandidate>;
  rgbRejectedCount: number;
  gridResult: TrailingGridExtractionResult;
  matchedItems: ReadonlyArray<KeyRecoveryMatchResult>;
}): FileChannelDiagnostics {
  const rgbHigh = input.rgbCandidates.filter(
    (c) => c.confidence === 'high' && c.selectedLetters.length > 0
  );
  const rgbAmbiguous = input.rgbCandidates.filter((c) => c.confidence === 'ambiguous');

  const rgbSamplePairs = rgbHigh.slice(0, 10).map((c) => {
    const qLbl = c.questionNumber ? `Q${c.questionNumber}` : 'Q?';
    return `${qLbl}:${c.selectedLetters.join(',')} (p.${c.pageNumber}, ${c.accentColorHex})`;
  });

  const resolvedLabelByBlockId = new Map<string, string>();
  for (const gb of input.gridResult.gridBlocks ?? []) {
    const label = gb.resolvedBlockLabel ?? gb.sectionTitle;
    if (label) resolvedLabelByBlockId.set(gb.blockId, label);
  }
  const scopedGridBlockCount = (input.gridResult.gridBlocks ?? []).filter(
    (gb) => Boolean(gb.resolvedBlockLabel) || !gb.isUntitled
  ).length;
  const unresolvedGridBlockCount = Math.max(
    0,
    (input.gridResult.gridBlocks?.length ?? 0) - scopedGridBlockCount
  );

  const gridSamplePairs = input.gridResult.entries.slice(0, 10).map((e) => {
    const resolvedSec = (e.blockId ? resolvedLabelByBlockId.get(e.blockId) : null) ?? e.sectionTitle;
    const sec = resolvedSec ? ` · ${resolvedSec.slice(0, 26)}` : '';
    return `Q${e.questionNumber}:${e.letters.join(',')} (p.${e.pageNumber}${sec})`;
  });

  const genuineConflictCount = input.matchedItems.filter(
    (i) => i.category === 'key_conflict'
  ).length;
  const ambiguousBlockedCount = input.matchedItems.filter(
    (i) => i.category === 'ambiguous_blocked'
  ).length;
  const consensusCount = input.matchedItems.filter(
    (i) => i.category === 'official_consensus'
  ).length;
  const matchedFromRgbTotalCount = input.matchedItems.filter(
    (i) => i.category === 'rgb_only_high' || i.category === 'official_consensus'
  ).length;
  const matchedFromGridTotalCount = input.matchedItems.filter(
    (i) => i.category === 'grid_only_high' || i.category === 'official_consensus'
  ).length;
  const subExamTieCount = input.matchedItems.filter((i) =>
    i.reason.includes('Plusieurs grilles contiennent Q') ||
    i.reason.includes('bloc de grille rattachable à')
  ).length;
  const incompatibleSectionSkippedCount = input.matchedItems.filter((i) =>
    i.reason.includes('sous-examen distinct') ||
    i.reason.includes('chapitre/section distinct')
  ).length;

  let recommendedTrustSource: FileChannelDiagnostics['recommendedTrustSource'] = 'none';
  let summaryNote = 'Aucune source déterministe claire détectée dans ce PDF.';

  if (consensusCount > 0 && consensusCount >= genuineConflictCount) {
    recommendedTrustSource = 'consensus';
    summaryNote = `Consensus fort (${consensusCount} accord(s) Couleur = Grille contre ${genuineConflictCount} vrai(s) conflit(s)).`;
  } else if (rgbHigh.length > 0 && input.gridResult.entries.length === 0) {
    recommendedTrustSource = 'rgb';
    summaryNote = `Seule la source Couleur (${rgbHigh.length} bloc(s) haute confiance, ${matchedFromRgbTotalCount} appariée(s)) est disponible.`;
  } else if (input.gridResult.entries.length > 0 && rgbHigh.length === 0) {
    recommendedTrustSource = 'grid';
    summaryNote = `Source Grille (${input.gridResult.entries.length} entrée(s) PDF, ${matchedFromGridTotalCount} appariée(s)) ; aucune couleur détectée dans ce PDF.`;
  } else if (genuineConflictCount > 0 && subExamTieCount > 0) {
    recommendedTrustSource = 'manual_review';
    summaryNote = `${genuineConflictCount} vrai(s) conflit(s) Couleur vs Grille et ${subExamTieCount} ambiguïté(s) multi-sous-examens — vérifiez les échantillons avant choix global.`;
  } else if (rgbHigh.length > 0 && input.gridResult.entries.length > 0) {
    if (genuineConflictCount > 0) {
      recommendedTrustSource = 'manual_review';
      summaryNote = `Couleur (${rgbHigh.length} PDF / ${matchedFromRgbTotalCount} appariée(s)) et Grille (${input.gridResult.entries.length} PDF / ${matchedFromGridTotalCount} appariée(s)) divergent sur ${genuineConflictCount} question(s) — comparer l'échantillon PDF.`;
    } else if (rgbAmbiguous.length === 0 && input.gridResult.hasMultipleDistinctSections) {
      recommendedTrustSource = 'rgb';
      summaryNote = `La source Couleur (${rgbHigh.length} blocs directs sur les options) évite les collisions de numérotation inter-examens.`;
    } else {
      recommendedTrustSource = 'grid';
      summaryNote = `Grille exploitable (${input.gridResult.entries.length} entrées PDF / ${matchedFromGridTotalCount} appariée(s)) ; source Couleur (${rgbHigh.length} PDF / ${matchedFromRgbTotalCount} appariée(s)).`;
    }
  } else if (ambiguousBlockedCount > 0) {
    recommendedTrustSource = 'manual_review';
    summaryNote = `${ambiguousBlockedCount} question(s) ambiguë(s) (section incertaine ou couleur partielle) — aucun conflit binaire confirmé.`;
  }

  return {
    rgbHighCount: rgbHigh.length,
    rgbAmbiguousCount: rgbAmbiguous.length,
    rgbRejectedCount: input.rgbRejectedCount,
    rgbSamplePairs,
    rgbEmptyHint: rgbHigh.length === 0 && rgbAmbiguous.length === 0,
    gridValidEntryCount: input.gridResult.entries.length,
    gridRejectedBlockCount: input.gridResult.rejectedBlocks.length,
    gridSamplePairs,
    matchedConsensusCount: consensusCount,
    matchedFromRgbTotalCount,
    matchedFromGridTotalCount,
    scopedGridBlockCount,
    unresolvedGridBlockCount,
    genuineConflictCount,
    ambiguousBlockedCount,
    subExamTieCount,
    incompatibleSectionSkippedCount,
    recommendedTrustSource,
    summaryNote,
  };
}

export function extractQuestionBlockKey(ref: string | null | undefined): string {
  if (!ref) return 'default';
  const afterHash = ref.includes('#') ? (ref.split('#')[1] ?? '') : ref;
  const cleaned = afterHash
    .replace(/[-_\s]*Q\d{1,3}\b.*$/i, '')
    .replace(/^[-_\s]+|[-_\s]+$/g, '')
    .trim();
  return cleaned || 'default';
}

interface QuestionBlockProfile {
  key: string;
  label: string;
  subExamSignature: string | null;
  distinctiveTokens: string[];
  qNumbers: Set<string>;
  minQ: number | null;
  maxQ: number | null;
  minPage: number | null;
  maxPage: number | null;
  count: number;
}

export interface GridBlockManualMapping {
  sectionSlug: string | null;
  status: 'bound' | 'ignored';
}

export function reconcileRecoveredKeysForQuestions(input: {
  questions: ReadonlyArray<RecoverableQuestionInput>;
  rgbCandidates: ReadonlyArray<RgbQuestionKeyCandidate>;
  gridResult: TrailingGridExtractionResult;
  manualBlockMappings?: Readonly<Record<string, GridBlockManualMapping>>;
}): KeyRecoveryMatchResult[] {
  const results: KeyRecoveryMatchResult[] = [];

  // Build question-block profiles (sub-exams OR chapters like "structure-des-glucides", "rattrapage-2023-medecine")
  const blockMap = new Map<string, QuestionBlockProfile>();
  const distinctSubExamRefs = new Set<string>();

  for (const q of input.questions) {
    const blockKey = extractQuestionBlockKey(q.sourceQuestionRef);
    const qNumFromRef = extractQuestionNumberFromRef(q.sourceQuestionRef);
    const qAfterHash = q.sourceQuestionRef?.includes('#')
      ? (q.sourceQuestionRef.split('#')[1] ?? '')
      : '';
    const sig = extractSubExamSignature(qAfterHash);
    if (sig) distinctSubExamRefs.add(sig);

    let blk = blockMap.get(blockKey);
    if (!blk) {
      const secTokens = filterDistinctiveSectionTokens(
        extractSectionHintFromRef(q.sourceQuestionRef)
      );
      blk = {
        key: blockKey,
        label: blockKey,
        subExamSignature: sig,
        distinctiveTokens: secTokens,
        qNumbers: new Set<string>(),
        minQ: null,
        maxQ: null,
        minPage: null,
        maxPage: null,
        count: 0,
      };
      blockMap.set(blockKey, blk);
    }
    blk.count += 1;
    if (qNumFromRef) {
      blk.qNumbers.add(qNumFromRef);
      const n = parseInt(qNumFromRef, 10);
      if (Number.isFinite(n)) {
        blk.minQ = blk.minQ === null ? n : Math.min(blk.minQ, n);
        blk.maxQ = blk.maxQ === null ? n : Math.max(blk.maxQ, n);
      }
    }
    if (q.sourcePageNumber !== null && Number.isFinite(q.sourcePageNumber) && q.sourcePageNumber > 0) {
      blk.minPage = blk.minPage === null ? q.sourcePageNumber : Math.min(blk.minPage, q.sourcePageNumber);
      blk.maxPage = blk.maxPage === null ? q.sourcePageNumber : Math.max(blk.maxPage, q.sourcePageNumber);
    }
  }

  const questionBlocks = Array.from(blockMap.values());
  const hasMultipleQuestionSubExams = distinctSubExamRefs.size >= 2;

  // Detect multi-chapter/multi-section collision even without "emd"/"rattrapage" keywords
  let hasOverlappingQNumbersAcrossBlocks = false;
  if (questionBlocks.length >= 2) {
    const qOwnerCount = new Map<string, number>();
    for (const blk of questionBlocks) {
      for (const qn of blk.qNumbers) {
        qOwnerCount.set(qn, (qOwnerCount.get(qn) ?? 0) + 1);
      }
    }
    for (const cnt of qOwnerCount.values()) {
      if (cnt >= 2) {
        hasOverlappingQNumbersAcrossBlocks = true;
        break;
      }
    }
  }
  const isMultiBlockCollisionRisk =
    hasMultipleQuestionSubExams ||
    (questionBlocks.length >= 2 && hasOverlappingQNumbersAcrossBlocks);

  // Build effective grid block summaries (supports tests passing gridResult without gridBlocks)
  const effectiveGridBlocks: TrailingGridBlockSummary[] =
    input.gridResult.gridBlocks && input.gridResult.gridBlocks.length > 0
      ? input.gridResult.gridBlocks
      : (() => {
          const map = new Map<string, TrailingGridEntry[]>();
          for (const e of input.gridResult.entries) {
            const bid = e.blockId ?? `p${e.pageNumber}-${e.sectionTitle ?? 'untitled'}`;
            const arr = map.get(bid) ?? [];
            arr.push(e);
            map.set(bid, arr);
          }
          return Array.from(map.entries()).map(([blockId, entries]) => {
            const first = entries[0];
            const qNums = Array.from(
              new Set(entries.map((e) => String(parseInt(e.questionNumber, 10))))
            );
            const numericQs = qNums.map((n) => parseInt(n, 10)).filter(Number.isFinite);
            return {
              blockId,
              pageNumber: first.pageNumber,
              sectionTitle: first.sectionTitle,
              sectionTokens: first.sectionTokens,
              subExamSignature:
                first.subExamSignature ?? extractSubExamSignature(first.sectionTitle),
              questionNumbers: qNums,
              minQ: numericQs.length > 0 ? Math.min(...numericQs) : null,
              maxQ: numericQs.length > 0 ? Math.max(...numericQs) : null,
              entryCount: entries.length,
              hasExplicitHeader: Boolean(first.hasExplicitHeader),
              isUntitled: first.isUntitled ?? !first.sectionTitle,
            };
          });
        })();

  // Deterministic block binding: gridBlockId -> { blockKey, label, scopeSource }
  const boundGridBlockMap = new Map<
    string,
    {
      blockKey: string;
      label: string;
      scopeSource: NonNullable<TrailingGridBlockSummary['resolvedScopeSource']>;
    }
  >();

  // Track which page numbers are occupied by each block with known pages
  const blocksWithPages = questionBlocks.filter(
    (b) => b.minPage !== null && b.maxPage !== null
  );

  const ignoredGridBlockIds = new Set<string>();
  const manualMappings = input.manualBlockMappings ?? {};

  for (const gb of effectiveGridBlocks) {
    gb.resolvedBlockLabel = null;
    gb.resolvedScopeSource = null;
    gb.isPersistedBinding = false;
    gb.isIgnored = false;

    // Phase 9.18 Case -1: Persisted manual block mapping / ignore decision
    const manual = manualMappings[gb.blockId];
    if (manual?.status === 'ignored') {
      gb.isIgnored = true;
      ignoredGridBlockIds.add(gb.blockId);
      continue;
    }
    if (manual?.status === 'bound' && manual.sectionSlug) {
      const targetSlug = normalizeSectionSlug(manual.sectionSlug);
      const targetBlock = questionBlocks.find(
        (b) => normalizeSectionSlug(b.key) === targetSlug
      );
      if (targetBlock) {
        gb.resolvedBlockLabel = targetBlock.label;
        gb.resolvedScopeSource = 'manual_mapping';
        gb.isPersistedBinding = true;
        boundGridBlockMap.set(gb.blockId, {
          blockKey: targetBlock.key,
          label: targetBlock.label,
          scopeSource: 'manual_mapping',
        });
        continue;
      }
    }

    // Case 0: Single-block PDF (no multi-block collision risk)
    if (!isMultiBlockCollisionRisk && questionBlocks.length === 1) {
      const only = questionBlocks[0];
      gb.resolvedBlockLabel = gb.sectionTitle ?? only.label;
      gb.resolvedScopeSource = 'single_block_pdf';
      boundGridBlockMap.set(gb.blockId, {
        blockKey: only.key,
        label: gb.resolvedBlockLabel,
        scopeSource: 'single_block_pdf',
      });
      continue;
    }

    // CRITICAL TRAP GUARD (Phase 9.18b): NEVER trust headings printed BELOW a CT block
    // (e.g., QCM tizi p.35 has "Rattrapage 2020 Médecine" below CT; p.47 has "11- Correction : Les acides aminés :" below CT).
    // Only tokenize surroundingTextAbove!
    const surroundingTokens = filterDistinctiveSectionTokens(
      tokenizeForensicText(gb.surroundingTextAbove ?? '')
    );

    // Case 1: Explicit non-inherited heading matches a UNIQUE question block by subExamSignature or distinctive tokens
    if (!gb.isUntitled && (gb.subExamSignature || gb.sectionTokens.length > 0)) {
      const gbDistinct = filterDistinctiveSectionTokens(gb.sectionTokens);
      if (gb.subExamSignature) {
        const sigMatches = questionBlocks.filter(
          (b) => b.subExamSignature === gb.subExamSignature
        );
        if (sigMatches.length === 1) {
          const target = sigMatches[0];
          gb.resolvedBlockLabel = gb.sectionTitle ?? target.label;
          gb.resolvedScopeSource = 'section_heading';
          boundGridBlockMap.set(gb.blockId, {
            blockKey: target.key,
            label: gb.resolvedBlockLabel,
            scopeSource: 'section_heading',
          });
          continue;
        }
      }
      if (gbDistinct.length > 0) {
        let bestTokBlk: QuestionBlockProfile | null = null;
        let bestTokOverlap = 0;
        let tokTied = false;
        for (const b of questionBlocks) {
          if (gb.subExamSignature && b.subExamSignature && b.subExamSignature !== gb.subExamSignature) {
            continue;
          }
          const ov = gbDistinct.reduce(
            (acc, tok) => acc + (b.distinctiveTokens.includes(tok) ? 1 : 0),
            0
          );
          if (ov > bestTokOverlap) {
            bestTokOverlap = ov;
            bestTokBlk = b;
            tokTied = false;
          } else if (ov === bestTokOverlap && ov > 0) {
            tokTied = true;
          }
        }
        if (bestTokBlk && bestTokOverlap >= 1 && !tokTied) {
          gb.resolvedBlockLabel = gb.sectionTitle ?? bestTokBlk.label;
          gb.resolvedScopeSource = 'section_heading';
          boundGridBlockMap.set(gb.blockId, {
            blockKey: bestTokBlk.key,
            label: gb.resolvedBlockLabel,
            scopeSource: 'section_heading',
          });
          continue;
        }
      }
    }

    // Case 1b (Phase 9.18): Surrounding text directly above/below uniquely names a chapter/section
    if (surroundingTokens.length > 0) {
      let bestSurBlk: QuestionBlockProfile | null = null;
      let bestSurOverlap = 0;
      let surTied = false;
      for (const b of questionBlocks) {
        if (gb.subExamSignature && b.subExamSignature && b.subExamSignature !== gb.subExamSignature) {
          continue;
        }
        const ov = surroundingTokens.reduce(
          (acc, tok) => acc + (b.distinctiveTokens.includes(tok) ? 1 : 0),
          0
        );
        if (ov > bestSurOverlap) {
          bestSurOverlap = ov;
          bestSurBlk = b;
          surTied = false;
        } else if (ov === bestSurOverlap && ov > 0) {
          surTied = true;
        }
      }
      if (bestSurBlk && bestSurOverlap >= 1 && !surTied) {
        gb.resolvedBlockLabel = bestSurBlk.label;
        gb.resolvedScopeSource = 'section_heading';
        boundGridBlockMap.set(gb.blockId, {
          blockKey: bestSurBlk.key,
          label: bestSurBlk.label,
          scopeSource: 'section_heading',
        });
        continue;
      }
      // If surrounding text names MULTIPLE competing blocks equally, stay strictly AMBIGUOUS (never fall through to Case 2!)
      if (surTied && bestSurOverlap >= 1) {
        continue;
      }
    }

    // Case 2: Nearest-preceding contiguous page block + Q-number range coverage
    // Phase 9.18: Stricter multi-chapter guards so e.g. Biochimie (1) p.22 never leaks onto bioenergetique!
    const gridQs = gb.questionNumbers;
    if (gridQs.length >= 3) {
      const computeCoverage = (b: QuestionBlockProfile) => {
        let matched = 0;
        for (const qn of gridQs) {
          if (b.qNumbers.has(qn)) matched += 1;
        }
        return { matched, ratio: matched / gridQs.length };
      };
      const isMultiChapterPdf = !hasMultipleQuestionSubExams && isMultiBlockCollisionRisk;
      const minRatio = isMultiChapterPdf ? 0.8 : 0.75;
      const maxAllowedGap = isMultiChapterPdf ? 2 : 3;

      const compatibleWithPage = blocksWithPages
        .filter((b) => {
          if (gb.subExamSignature && b.subExamSignature && gb.subExamSignature !== b.subExamSignature) {
            return false;
          }
          if ((b.maxPage ?? 9999) > gb.pageNumber) return false;
          const cov = computeCoverage(b);
          const minMatches = isMultiChapterPdf ? Math.min(4, gridQs.length) : 3;
          return cov.matched >= minMatches && cov.ratio >= minRatio;
        })
        .map((b) => {
          const cov = computeCoverage(b);
          const pageGap = gb.pageNumber - (b.maxPage ?? 0);
          // Count ANY other block that occupies pages between b.maxPage+1 and gb.pageNumber-1
          const interveningBlocks = blocksWithPages.filter((other) => {
            if (other.key === b.key) return false;
            const oMin = other.minPage ?? 0;
            const oMax = other.maxPage ?? 9999;
            return oMax > (b.maxPage ?? 0) && oMin < gb.pageNumber;
          }).length;
          return { block: b, cov, pageGap, interveningBlocks };
        });

      const contiguousCandidates = compatibleWithPage
        .filter((c) => c.interveningBlocks === 0 && c.pageGap <= maxAllowedGap)
        .sort((a, b) => {
          if (a.pageGap !== b.pageGap) return a.pageGap - b.pageGap;
          return b.cov.ratio - a.cov.ratio;
        });

      if (contiguousCandidates.length === 1) {
        const winner = contiguousCandidates[0].block;
        gb.resolvedBlockLabel = winner.label;
        gb.resolvedScopeSource = 'nearest_page_block';
        boundGridBlockMap.set(gb.blockId, {
          blockKey: winner.key,
          label: winner.label,
          scopeSource: 'nearest_page_block',
        });
        continue;
      }

      if (contiguousCandidates.length >= 2) {
        const [first, second] = contiguousCandidates;
        // Bind ONLY if strictly closer with zero tie; otherwise stay AMBIGUOUS (zero guessing!)
        if (first.pageGap < second.pageGap && first.cov.ratio >= second.cov.ratio) {
          gb.resolvedBlockLabel = first.block.label;
          gb.resolvedScopeSource = 'nearest_page_block';
          boundGridBlockMap.set(gb.blockId, {
            blockKey: first.block.key,
            label: first.block.label,
            scopeSource: 'nearest_page_block',
          });
          continue;
        }
        continue;
      }

      // Case 3: Unique Q-number range fallback — STRICTLY DISABLED for untitled grids in multi-block PDFs
      // (prevents a single missing chapter page from leaking p.22 onto another chapter!)
      if (!(isMultiBlockCollisionRisk && gb.isUntitled)) {
        const uniqueRangeCandidates = questionBlocks.filter((b) => {
          if (gb.subExamSignature && b.subExamSignature && gb.subExamSignature !== b.subExamSignature) {
            return false;
          }
          if (b.minPage !== null && b.minPage > gb.pageNumber) return false;
          const cov = computeCoverage(b);
          return cov.matched >= 3 && cov.ratio >= 0.75;
        });
        if (uniqueRangeCandidates.length === 1) {
          const winner = uniqueRangeCandidates[0];
          gb.resolvedBlockLabel = winner.label;
          gb.resolvedScopeSource = 'unique_q_range';
          boundGridBlockMap.set(gb.blockId, {
            blockKey: winner.key,
            label: winner.label,
            scopeSource: 'unique_q_range',
          });
        }
      }
    }
  }

  for (const q of input.questions) {
    const qType = q.questionType === 'QCS' ? 'QCS' : 'QCM';
    const qBlockKey = extractQuestionBlockKey(q.sourceQuestionRef);
    const qTokens = tokenizeForensicText(
      `${q.stem} ${q.options.map((o) => o.optionText).join(' ')}`
    );
    const qNumFromRef = extractQuestionNumberFromRef(q.sourceQuestionRef);
    const qAfterHash = q.sourceQuestionRef?.includes('#')
      ? (q.sourceQuestionRef.split('#')[1] ?? '')
      : (q.sourceQuestionRef ?? '');
    const qSubExamSig = extractSubExamSignature(qAfterHash);
    const qSecTokens = extractSectionHintFromRef(q.sourceQuestionRef);
    const qDistinctSecTokens = filterDistinctiveSectionTokens(qSecTokens);
    const currentCorrectLabels = q.options.filter((o) => o.isCorrect).map((o) => o.label);

    // Match Channel A (RGB colored option block) via strict stem+option token overlap
    let bestRgb: RgbQuestionKeyCandidate | null = null;
    let bestRgbScore = 0;
    for (const cand of input.rgbCandidates) {
      const cTokens = tokenizeForensicText(
        `${cand.stem} ${cand.allOptions.map((o) => o.optionText).join(' ')}`
      );
      const sim = tokenJaccard(qTokens, cTokens);
      if (sim >= 0.45 && sim > bestRgbScore) {
        bestRgbScore = sim;
        bestRgb = cand;
      }
    }

    // Match Channel B (Section / page-range scoped trailing grid entry)
    let matchedGrid: TrailingGridEntry | null = null;
    let matchedGridLabel: string | null = null;
    let gridAmbiguousReason: string | null = null;
    let skippedIncompatibleNote: string | null = null;

    if (qNumFromRef && input.gridResult.entries.length > 0) {
      const sameNum = input.gridResult.entries.filter((e) => {
        const bid = e.blockId ?? `p${e.pageNumber}-${e.sectionTitle ?? 'untitled'}`;
        if (ignoredGridBlockIds.has(bid)) return false;
        return String(parseInt(e.questionNumber, 10)) === qNumFromRef;
      });

      // Helper to resolve entry's effective blockId consistently with effectiveGridBlocks
      const getEntryBlockId = (e: TrailingGridEntry) =>
        e.blockId ?? `p${e.pageNumber}-${e.sectionTitle ?? 'untitled'}`;

      // 1. Prefer grid entries whose blockId is deterministically bound to THIS question block!
      const boundToThisBlock = sameNum.filter((e) => {
        const b = boundGridBlockMap.get(getEntryBlockId(e));
        return b?.blockKey === qBlockKey;
      });

      if (boundToThisBlock.length === 1) {
        matchedGrid = boundToThisBlock[0];
        matchedGridLabel =
          boundGridBlockMap.get(getEntryBlockId(matchedGrid))?.label ??
          matchedGrid.sectionTitle;
      } else if (boundToThisBlock.length > 1) {
        const uniqueLetterSets = new Set(boundToThisBlock.map((e) => e.letters.join(',')));
        if (uniqueLetterSets.size === 1) {
          matchedGrid = boundToThisBlock[0];
          matchedGridLabel =
            boundGridBlockMap.get(getEntryBlockId(matchedGrid))?.label ??
            matchedGrid.sectionTitle;
        } else {
          gridAmbiguousReason = `Plusieurs grilles contiennent Q${qNumFromRef} pour « ${qBlockKey} » avec des réponses divergentes.`;
        }
      } else if (sameNum.length > 0) {
        // Filter out entries explicitly bound to a DIFFERENT question block
        const unboundOrCompatible = sameNum.filter((e) => {
          const b = boundGridBlockMap.get(getEntryBlockId(e));
          return !b || b.blockKey === qBlockKey;
        });

        if (unboundOrCompatible.length === 0) {
          // If the question itself has NO section/block prefix (e.g. "Biochimie#Q3")
          // and multiple conflicting section grids contain Q#, it is genuinely ambiguous!
          const isUnscopedQuestionRef = qBlockKey === 'default' || qBlockKey === 'unscoped';
          const distinctAnswerSets = new Set(sameNum.map((e) => e.letters.join(',')));
          if (isUnscopedQuestionRef && sameNum.length >= 2 && distinctAnswerSets.size >= 2) {
            gridAmbiguousReason = `Q${qNumFromRef} sans section explicite : présent dans ${sameNum.length} grilles distinctes aux réponses divergentes.`;
          } else {
            // Every grid entry for Q# belongs to a DIFFERENT sub-exam / chapter block!
            const otherLabel =
              boundGridBlockMap.get(getEntryBlockId(sameNum[0]))?.label ??
              sameNum[0].sectionTitle ??
              'autre bloc';
            skippedIncompatibleNote = isMultiBlockCollisionRisk && !hasMultipleQuestionSubExams
              ? `Grille ignorée (${otherLabel} ≠ chapitre/section distinct ${qBlockKey}).`
              : `Grille ignorée (${otherLabel} ≠ sous-examen distinct ${qBlockKey}).`;
          }
        } else if (isMultiBlockCollisionRisk) {
          // Hard Guard: in a multi-block PDF, an unbound grid entry MUST NOT be blindly applied!
          // Check whether explicit heading/sub-exam signature still distinguishes uniquely
          const exactSubExamMatches = qSubExamSig
            ? unboundOrCompatible.filter(
                (e) =>
                  !e.isUntitled &&
                  (e.subExamSignature ?? extractSubExamSignature(e.sectionTitle)) === qSubExamSig
              )
            : [];
          if (exactSubExamMatches.length === 1) {
            matchedGrid = exactSubExamMatches[0];
            matchedGridLabel = matchedGrid.sectionTitle;
          } else {
            const anyDistinctOwnerCount = questionBlocks.filter((b) =>
              b.qNumbers.has(qNumFromRef)
            ).length;
            if (anyDistinctOwnerCount >= 2) {
              gridAmbiguousReason = `Q${qNumFromRef} présent dans un bloc de grille rattachable à ${anyDistinctOwnerCount} sous-examens/chapitres sans correspondance unique.`;
            } else {
              skippedIncompatibleNote = `Grille sans en-tête de section ignorée pour sous-examen distinct ${qBlockKey}.`;
            }
          }
        } else if (unboundOrCompatible.length === 1) {
          const entry = unboundOrCompatible[0];
          const entrySubExamSig =
            entry.subExamSignature ?? extractSubExamSignature(entry.sectionTitle);
          if (qSubExamSig && entrySubExamSig && qSubExamSig !== entrySubExamSig) {
            skippedIncompatibleNote = `Grille ignorée (${entrySubExamSig} ≠ sous-examen distinct ${qSubExamSig}).`;
          } else if (
            q.sourcePageNumber !== null &&
            Number.isFinite(q.sourcePageNumber) &&
            q.sourcePageNumber > entry.pageNumber
          ) {
            skippedIncompatibleNote = `Grille ignorée (p.${entry.pageNumber} précède la question p.${q.sourcePageNumber}).`;
          } else {
            matchedGrid = entry;
            matchedGridLabel = entry.sectionTitle;
          }
        } else {
          gridAmbiguousReason = `Plusieurs grilles contiennent Q${qNumFromRef} sans correspondance de section unique.`;
        }
      }
    }

    const rgbHigh = bestRgb && bestRgb.confidence === 'high' && bestRgb.selectedLetters.length > 0;
    const gridOk = matchedGrid && matchedGrid.letters.length > 0;

    let category: KeyRecoveryCategory = 'no_key_found';
    let recommendedLetters: AnswerLetter[] = [];
    let reason = skippedIncompatibleNote ?? 'Aucune clé déterministe détectée dans le PDF.';

    if (rgbHigh && gridOk && bestRgb && matchedGrid) {
      if (areLetterSetsEqual(bestRgb.selectedLetters, matchedGrid.letters)) {
        category = 'official_consensus';
        recommendedLetters = matchedGrid.letters;
        reason = `Consensus confirmé : Grille p.${matchedGrid.pageNumber}${matchedGridLabel ? ` · « ${matchedGridLabel} »` : ''} (${matchedGrid.letters.join(',')}) = Couleur ${bestRgb.accentColorHex} p.${bestRgb.pageNumber}.`;
      } else {
        category = 'key_conflict';
        recommendedLetters = [];
        reason = `Conflit détecté : Grille p.${matchedGrid.pageNumber}${matchedGridLabel ? ` · « ${matchedGridLabel} »` : ''} (${matchedGrid.letters.join(',')}) ≠ Couleur ${bestRgb.accentColorHex} p.${bestRgb.pageNumber} (${bestRgb.selectedLetters.join(',')}).`;
      }
    } else if (rgbHigh && bestRgb) {
      category = 'rgb_only_high';
      recommendedLetters = bestRgb.selectedLetters;
      reason = skippedIncompatibleNote
        ? `${bestRgb.reason} (${skippedIncompatibleNote})`
        : bestRgb.reason;
    } else if (gridOk && matchedGrid) {
      category = 'grid_only_high';
      recommendedLetters = matchedGrid.letters;
      reason = matchedGridLabel
        ? `Grille p.${matchedGrid.pageNumber} · section « ${matchedGridLabel} » (Q${matchedGrid.questionNumber}: ${matchedGrid.letters.join(',')}).`
        : `Grille p.${matchedGrid.pageNumber} (Q${matchedGrid.questionNumber}: ${matchedGrid.letters.join(',')}).`;
    } else if ((bestRgb && bestRgb.confidence === 'ambiguous') || gridAmbiguousReason) {
      // Phase 9.18: Do not inflate Ambigus with already-verified, validly bound in_review rows
      if (q.alreadyKeyedValid) {
        category = 'no_key_found';
        recommendedLetters = [];
        reason = 'Clé officielle déjà vérifiée et rattachée — ignorée du décompte des ambiguïtés.';
      } else {
        category = 'ambiguous_blocked';
        recommendedLetters = [];
        reason = gridAmbiguousReason ?? bestRgb?.reason ?? 'Correspondance ambiguë.';
      }
    }

    // Extra Safety Check: QCS receiving >= 2 official letters MUST NOT be forced single-choice
    const typeMismatchMultiKey = qType === 'QCS' && recommendedLetters.length >= 2;
    const matchedGridBlockId = matchedGrid
      ? (matchedGrid.blockId ?? `p${matchedGrid.pageNumber}-${matchedGrid.sectionTitle ?? 'untitled'}`)
      : null;
    const resolvedBound = matchedGridBlockId ? boundGridBlockMap.get(matchedGridBlockId) : undefined;
    const gridSectionSlug = matchedGrid
      ? normalizeSectionSlug(resolvedBound?.blockKey ?? qBlockKey)
      : null;

    results.push({
      questionId: q.id,
      questionType: qType,
      status: q.status,
      moduleCode: q.moduleCode,
      stem: q.stem,
      sourceQuestionRef: q.sourceQuestionRef,
      category,
      recommendedLetters,
      gridLetters: matchedGrid?.letters ?? null,
      gridPageNumber: matchedGrid?.pageNumber ?? null,
      gridSectionTitle: matchedGridLabel ?? matchedGrid?.sectionTitle ?? null,
      gridSectionSlug,
      gridSnippet: matchedGrid?.rawSnippet ?? null,
      rgbLetters: bestRgb && bestRgb.selectedLetters.length > 0 ? bestRgb.selectedLetters : null,
      rgbPageNumber: bestRgb?.pageNumber ?? null,
      rgbHex: bestRgb?.accentColorHex ?? null,
      rgbOptionSamples:
        bestRgb?.evidence.map((e) => ({
          label: e.label,
          optionText: e.optionText,
          colorHex: e.colorHex,
        })) ?? [],
      typeMismatchMultiKey,
      reason,
      currentCorrectLabels,
    });
  }

  return results;
}

// ============================================================================
// SAFE SOURCE-PAGE REMAP MATCHER (>= 0.45 overlap, zero cross-module conflict)
// ============================================================================

export interface SafeRemapCandidate {
  allowed: boolean;
  suggestedPageNumber: number | null;
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  reason: string;
}

export function findHighConfidenceRemapPage(input: {
  stem: string;
  options?: ReadonlyArray<{ optionText?: string } | string>;
  moduleCode?: string | null;
  moduleTitleFr?: string | null;
  sourceQuestionRef?: string | null;
  currentPageNumber?: number | null;
  fileName?: string | null;
  pageTexts: ReadonlyArray<string>;
  minOverlapRatio?: number;
}): SafeRemapCandidate {
  const minOverlap = input.minOverlapRatio ?? 0.45;
  let bestPage: number | null = null;
  let bestRatio = 0;
  let bestMatched = 0;
  let bestTotal = 0;
  let bestReason = 'Aucune page haute confiance (>= 45%) trouvée.';

  for (let i = 0; i < input.pageTexts.length; i += 1) {
    const pNum = i + 1;
    const text = input.pageTexts[i] ?? '';
    if (text.trim().length < 30) continue;
    const verdict = classifySourcePageMatch({
      stem: input.stem,
      options: input.options,
      moduleCode: input.moduleCode,
      moduleTitleFr: input.moduleTitleFr,
      sourceQuestionRef: input.sourceQuestionRef,
      attachedPageNumber: pNum,
      attachedPageText: text,
      attachedFileName: input.fileName,
    });
    if (verdict.crossDomainConflict) continue;
    if (
      verdict.overlapRatio >= minOverlap &&
      verdict.matchedTokenCount >= 2 &&
      verdict.overlapRatio > bestRatio
    ) {
      bestPage = pNum;
      bestRatio = verdict.overlapRatio;
      bestMatched = verdict.matchedTokenCount;
      bestTotal = verdict.totalQuestionTokens;
      bestReason = `Correspondance forte (${bestMatched}/${bestTotal} mots-clés, ${Math.round(bestRatio * 100)}%).`;
    }
  }

  if (bestPage === null) {
    return {
      allowed: false,
      suggestedPageNumber: null,
      overlapRatio: 0,
      matchedTokenCount: 0,
      totalQuestionTokens: 0,
      reason: bestReason,
    };
  }

  return {
    allowed: bestPage !== input.currentPageNumber,
    suggestedPageNumber: bestPage,
    overlapRatio: bestRatio,
    matchedTokenCount: bestMatched,
    totalQuestionTokens: bestTotal,
    reason: bestReason,
  };
}

// ============================================================================
// DETERMINISTIC GRID-BLOCK SECTION AUTO-SUGGESTER (BACKWARD SCAN + CONTINUATION)
// ============================================================================

export interface GridBlockSuggestionCandidateSection {
  slug: string;
  label: string;
  questionCount: number;
  minPage: number | null;
  maxPage: number | null;
  minQ: number | null;
  maxQ: number | null;
}

export interface GridBlockSuggestion {
  blockId: string;
  pageNumber: number;
  suggestedSectionSlug: string | null;
  suggestionConfidence: 'high' | 'medium' | 'none';
  suggestionEvidenceHeading: string | null;
  suggestionReason: string;
  isContinuationOfPage: number | null;
}

const SUGGESTION_IGNORE_LINE_RE =
  /^(?:ct|corrig[ée]e?\s*type?|page\s*\|\s*\d+|\d+\s*[.):/\-–—]?|why\s*\??)$/i;

const SUGGESTION_OPTION_PROSE_RE =
  /^(?:[A-E]\s*[.)\-–—]\s+|\d+\s*[-.)]\s+(?:quel|quelle|quels|quelles|concernant|a\s+propos|parmi|laquelle|lesquelles)\b)/i;

const SUGGESTION_BOILERPLATE_RE =
  /(?:toutes\s+ces\s+r[ée]ponses|toutes\s+les\s+propositions|aucune\s+(?:de\s+ces|r[ée]ponse)|bon\s+courage|bonne\s+chance|qcm\s+without\s+ct)/i;

const SUGGESTION_ARABIC_RE = /[\u0600-\u06FF]/;

function isLikelyCourseOrExamHeading(line: string): boolean {
  const t = line.trim();
  if (t.length < 4 || t.length > 95) return false;
  if (SUGGESTION_IGNORE_LINE_RE.test(t)) return false;
  if (SUGGESTION_ARABIC_RE.test(t)) return false;
  if (SUGGESTION_BOILERPLATE_RE.test(t)) return false;
  if (SUGGESTION_OPTION_PROSE_RE.test(t)) return false;
  if (isPureGridRow(t)) return false;
  // Reject lines ending with '?' or ':' followed by long options
  if (/\?$/.test(t)) return false;
  // Reject lines starting with option markers like "E- Toutes..."
  if (/^[A-E]\s*[-–—.)]\s+[A-Za-zÀ-ÿ]{3,}/.test(t)) return false;
  // Accept explicit headings or lines containing a recognizable sub-exam signature or concise title
  if (SECTION_HEADING_RE.test(t)) return true;
  if (extractSubExamSignature(t)) return true;
  // Short title-like lines (no sentence-ending period in middle, <= 10 words)
  const words = t.split(/\s+/).filter(Boolean);
  if (words.length >= 1 && words.length <= 10 && !/^\d{1,3}\s*[-–—.)]\s/.test(t)) {
    return true;
  }
  return false;
}

function findGridStartLineIndex(
  lines: ReadonlyArray<string>,
  gb: TrailingGridBlockSummary
): number {
  const firstQ = gb.entries?.[0]?.questionNumber ?? null;
  for (let idx = 0; idx < lines.length; idx += 1) {
    const trimmed = (lines[idx] ?? '').trim();
    if (!trimmed) continue;
    if (isPureGridRow(trimmed)) {
      if (!firstQ || new RegExp(`(?:^|[\\s;|•·\\t])(?:Q\\s*)?0*${firstQ}\\s*[:.\\-–—)=]`, 'i').test(trimmed)) {
        return idx;
      }
      return idx;
    }
    if (/^(?:ct|corrig[ée]e?\s*type?)\b/i.test(trimmed)) {
      return idx;
    }
  }
  return lines.length;
}

function scoreHeadingAgainstSections(
  headingLine: string,
  gb: TrailingGridBlockSummary,
  sectionProfiles: ReadonlyArray<{
    sec: GridBlockSuggestionCandidateSection;
    slug: string;
    subExamSignature: string | null;
    distinctiveTokens: string[];
  }>
): {
  winner: (typeof sectionProfiles)[number] | null;
  confidence: 'high' | 'medium' | 'none';
  matchedTokens: number;
  exactSigMatch: boolean;
  isStrongHeading: boolean;
  score: number;
  runnerUpScore: number;
} {
  const sig = extractSubExamSignature(headingLine);
  const headingTokens = filterDistinctiveSectionTokens(tokenizeForensicText(headingLine));
  if (!sig && headingTokens.length === 0) {
    return {
      winner: null,
      confidence: 'none',
      matchedTokens: 0,
      exactSigMatch: false,
      isStrongHeading: false,
      score: 0,
      runnerUpScore: 0,
    };
  }

  const isStrongHeading = SECTION_HEADING_RE.test(headingLine) || Boolean(sig);
  const scored: Array<{
    profile: (typeof sectionProfiles)[number];
    score: number;
    matchedTokens: number;
    exactSigMatch: boolean;
    qRangeCompatible: boolean;
  }> = [];

  for (const prof of sectionProfiles) {
    // Hard guard: never match conflicting sub-exam signatures (e.g. emd1-2022 vs rattrapage-2023)
    if (sig && prof.subExamSignature && sig !== prof.subExamSignature) {
      continue;
    }
    const exactSigMatch = Boolean(sig && prof.subExamSignature && sig === prof.subExamSignature);
    let matchedTokens = 0;
    for (const tok of headingTokens) {
      if (prof.distinctiveTokens.includes(tok)) matchedTokens += 1;
    }
    if (!exactSigMatch && matchedTokens === 0) continue;

    let score = 0;
    if (exactSigMatch) score += 10;
    score += matchedTokens * 3;
    if (isStrongHeading) score += 1;

    // Check Q-number range plausibility (never overrides a conflicting signature)
    let qRangeCompatible = true;
    if (
      gb.minQ !== null &&
      gb.maxQ !== null &&
      prof.sec.minQ !== null &&
      prof.sec.maxQ !== null
    ) {
      if (gb.minQ > prof.sec.maxQ + 5 || gb.maxQ < prof.sec.minQ - 5) {
        qRangeCompatible = false;
      } else {
        score += 1;
      }
    }
    scored.push({ profile: prof, score, matchedTokens, exactSigMatch, qRangeCompatible });
  }

  if (scored.length === 0) {
    return {
      winner: null,
      confidence: 'none',
      matchedTokens: 0,
      exactSigMatch: false,
      isStrongHeading,
      score: 0,
      runnerUpScore: 0,
    };
  }

  scored.sort((a, b) => b.score - a.score || b.matchedTokens - a.matchedTokens);
  const top = scored[0];
  const second = scored[1];
  const runnerUpScore = second?.score ?? 0;

  // Ambiguous tie -> never guess
  if (second && top.score - second.score < 3) {
    return {
      winner: null,
      confidence: 'none',
      matchedTokens: top.matchedTokens,
      exactSigMatch: top.exactSigMatch,
      isStrongHeading,
      score: top.score,
      runnerUpScore,
    };
  }

  const meetsHigh =
    top.qRangeCompatible &&
    (top.exactSigMatch ||
      top.matchedTokens >= 2 ||
      (isStrongHeading && top.matchedTokens >= 1 && !second));

  return {
    winner: top.profile,
    confidence: meetsHigh ? 'high' : 'medium',
    matchedTokens: top.matchedTokens,
    exactSigMatch: top.exactSigMatch,
    isStrongHeading,
    score: top.score,
    runnerUpScore,
  };
}

/**
 * Deterministic section auto-suggester for unmapped grid blocks.
 * Rules:
 * 1. Continuation rule: if block is on page prev.page + 1 and starts at prev.maxQ + 1
 *    with no explicit new heading above it, inherit prev's exact section slug.
 * 2. Strict backward scan: inspect ONLY lines strictly BEFORE the CT/grid block
 *    (walking backwards up to 12 pages and stopping at any previous grid block page).
 *    NEVER inspects `surroundingTextBelow` (protects against p.35 / p.47 traps).
 * 3. Ambiguous ties always return 'none' (zero guessing).
 */
export function suggestSectionsForUnmappedGridBlocks(input: {
  gridBlocks: ReadonlyArray<TrailingGridBlockSummary>;
  pageTexts: ReadonlyArray<string>;
  candidateSections: ReadonlyArray<GridBlockSuggestionCandidateSection>;
}): Map<string, GridBlockSuggestion> {
  const results = new Map<string, GridBlockSuggestion>();
  if (input.gridBlocks.length === 0 || input.candidateSections.length === 0) {
    return results;
  }

  const sectionProfiles = input.candidateSections.map((sec) => {
    const rawCombined = `${sec.slug} ${sec.label}`.replace(/[-_]+/g, ' ');
    return {
      sec,
      slug: normalizeSectionSlug(sec.slug) ?? sec.slug,
      subExamSignature: extractSubExamSignature(rawCombined),
      distinctiveTokens: filterDistinctiveSectionTokens(tokenizeForensicText(rawCombined)),
    };
  });

  const sortedBlocks = [...input.gridBlocks].sort(
    (a, b) => a.pageNumber - b.pageNumber || a.blockId.localeCompare(b.blockId)
  );

  // Track resolved/suggested slug per blockId so continuations chain deterministically
  const effectiveTargetByBlock = new Map<
    string,
    { slug: string; confidence: 'high' | 'medium'; heading: string | null }
  >();

  for (let bi = 0; bi < sortedBlocks.length; bi += 1) {
    const gb = sortedBlocks[bi];
    const prevBlock = bi > 0 ? sortedBlocks[bi - 1] : null;

    // Seed already-resolved blocks so a continuation on the next page can inherit them
    if (gb.resolvedScopeSource && gb.resolvedBlockLabel) {
      const resolvedSlug = normalizeSectionSlug(gb.resolvedBlockLabel);
      const matched = sectionProfiles.find(
        (p) =>
          p.slug === resolvedSlug ||
          normalizeSectionSlug(p.sec.label) === resolvedSlug
      );
      if (matched) {
        effectiveTargetByBlock.set(gb.blockId, {
          slug: matched.slug,
          confidence: 'high',
          heading: gb.sectionTitle ?? gb.resolvedBlockLabel,
        });
      }
      continue;
    }

    if (gb.isIgnored) continue;

    // Lines strictly ABOVE this block on gb.pageNumber (stop at first CT / grid row)
    const currentPageLines = (input.pageTexts[gb.pageNumber - 1] ?? '').split(/\r?\n/);
    const gridStartIdx = findGridStartLineIndex(currentPageLines, gb);
    const samePageAboveLines = currentPageLines
      .slice(0, gridStartIdx)
      .map((l) => l.trim())
      .filter(Boolean);

    // Check if there is an explicit new section/exam heading right above this block on its own page
    const hasNewHeadingOnSamePage = samePageAboveLines.some(
      (line) =>
        isLikelyCourseOrExamHeading(line) &&
        (SECTION_HEADING_RE.test(line) || Boolean(extractSubExamSignature(line)))
    );

    // Rule 1: Continuation check (e.g., QCM tizi p.15 Q49–Q54 immediately following p.14 Q4–Q48)
    const isExactContinuation =
      prevBlock !== null &&
      prevBlock.pageNumber === gb.pageNumber - 1 &&
      prevBlock.maxQ !== null &&
      gb.minQ !== null &&
      gb.minQ === prevBlock.maxQ + 1 &&
      !hasNewHeadingOnSamePage;

    if (isExactContinuation && prevBlock) {
      const prevTarget = effectiveTargetByBlock.get(prevBlock.blockId);
      if (prevTarget) {
        effectiveTargetByBlock.set(gb.blockId, {
          slug: prevTarget.slug,
          confidence: prevTarget.confidence,
          heading: prevTarget.heading,
        });
        results.set(gb.blockId, {
          blockId: gb.blockId,
          pageNumber: gb.pageNumber,
          suggestedSectionSlug: prevTarget.slug,
          suggestionConfidence: prevTarget.confidence,
          suggestionEvidenceHeading: prevTarget.heading,
          suggestionReason: `Suite exacte de la page ${prevBlock.pageNumber} (Q${gb.minQ}–Q${gb.maxQ} après Q${prevBlock.minQ}–Q${prevBlock.maxQ}).`,
          isContinuationOfPage: prevBlock.pageNumber,
        });
        continue;
      }
      results.set(gb.blockId, {
        blockId: gb.blockId,
        pageNumber: gb.pageNumber,
        suggestedSectionSlug: null,
        suggestionConfidence: 'none',
        suggestionEvidenceHeading: null,
        suggestionReason: `Suite de la page ${prevBlock.pageNumber} (Q${gb.minQ}–Q${gb.maxQ} après Q${prevBlock.minQ}–Q${prevBlock.maxQ}) — associer la même section que p.${prevBlock.pageNumber}.`,
        isContinuationOfPage: prevBlock.pageNumber,
      });
      continue;
    }

    // Rule 2: Backward heading scan strictly BEFORE the CT block (up to 12 preceding pages)
    // Stop at any preceding grid block page so headings from older exams cannot leak forward.
    const stopPageInclusive = prevBlock ? prevBlock.pageNumber + 1 : 1;
    const minScanPage = Math.max(stopPageInclusive, gb.pageNumber - 12);

    let bestMatch: ReturnType<typeof scoreHeadingAgainstSections> | null = null;
    let bestHeadingText: string | null = null;
    let bestHeadingPage = gb.pageNumber;

    // 2a. First check same-page lines strictly above CT/grid (from closest to farthest)
    for (let li = samePageAboveLines.length - 1; li >= 0; li -= 1) {
      const line = samePageAboveLines[li];
      if (!isLikelyCourseOrExamHeading(line)) continue;
      const scored = scoreHeadingAgainstSections(line, gb, sectionProfiles);
      if (scored.winner) {
        bestMatch = scored;
        bestHeadingText = line.slice(0, 120);
        bestHeadingPage = gb.pageNumber;
        break;
      }
    }

    // 2b. If nothing on same page above CT, walk backward page-by-page (bottom -> top)
    if (!bestMatch) {
      for (let p = gb.pageNumber - 1; p >= minScanPage; p -= 1) {
        const lines = (input.pageTexts[p - 1] ?? '').split(/\r?\n/);
        for (let li = lines.length - 1; li >= 0; li -= 1) {
          const line = (lines[li] ?? '').trim();
          if (!line || !isLikelyCourseOrExamHeading(line)) continue;
          const scored = scoreHeadingAgainstSections(line, gb, sectionProfiles);
          if (scored.winner) {
            bestMatch = scored;
            bestHeadingText = line.slice(0, 120);
            bestHeadingPage = p;
            break;
          }
        }
        if (bestMatch) break;
      }
    }

    if (bestMatch?.winner && bestHeadingText) {
      effectiveTargetByBlock.set(gb.blockId, {
        slug: bestMatch.winner.slug,
        confidence: bestMatch.confidence === 'high' ? 'high' : 'medium',
        heading: `p.${bestHeadingPage} : ${bestHeadingText}`,
      });
      results.set(gb.blockId, {
        blockId: gb.blockId,
        pageNumber: gb.pageNumber,
        suggestedSectionSlug: bestMatch.winner.slug,
        suggestionConfidence: bestMatch.confidence,
        suggestionEvidenceHeading: `p.${bestHeadingPage} : ${bestHeadingText}`,
        suggestionReason: bestMatch.exactSigMatch
          ? `Signature d'examen exacte trouvée avant CT (p.${bestHeadingPage}).`
          : `Titre de section concordant avant CT (${bestMatch.matchedTokens} mot(s)-clé(s), p.${bestHeadingPage}).`,
        isContinuationOfPage: null,
      });
      continue;
    }

    // Rule 3: Safe medium-confidence page-range hint ONLY when a single candidate section sits immediately before gb.pageNumber with zero ties
    const gridQs = gb.questionNumbers;
    if (gridQs.length >= 3) {
      const pageCandidates = sectionProfiles.filter((prof) => {
        if (prof.sec.maxPage === null || prof.sec.maxPage > gb.pageNumber) return false;
        const gap = gb.pageNumber - prof.sec.maxPage;
        if (gap > 3) return false;
        const hasIntervening = sectionProfiles.some(
          (other) =>
            other.slug !== prof.slug &&
            other.sec.minPage !== null &&
            other.sec.maxPage !== null &&
            other.sec.maxPage > prof.sec.maxPage! &&
            other.sec.minPage < gb.pageNumber
        );
        if (hasIntervening) return false;
        if (prof.sec.minQ !== null && prof.sec.maxQ !== null) {
          const inRange = gridQs.filter((qStr) => {
            const n = parseInt(qStr, 10);
            return Number.isFinite(n) && n >= prof.sec.minQ! && n <= prof.sec.maxQ!;
          }).length;
          return inRange / gridQs.length >= 0.8;
        }
        return false;
      });
      if (pageCandidates.length === 1) {
        const only = pageCandidates[0];
        effectiveTargetByBlock.set(gb.blockId, {
          slug: only.slug,
          confidence: 'medium',
          heading: null,
        });
        results.set(gb.blockId, {
          blockId: gb.blockId,
          pageNumber: gb.pageNumber,
          suggestedSectionSlug: only.slug,
          suggestionConfidence: 'medium',
          suggestionEvidenceHeading: null,
          suggestionReason: `Section contiguë précédente (p.${only.sec.minPage}–${only.sec.maxPage}) sans titre explicite trouvé avant CT.`,
          isContinuationOfPage: null,
        });
        continue;
      }
    }

    results.set(gb.blockId, {
      blockId: gb.blockId,
      pageNumber: gb.pageNumber,
      suggestedSectionSlug: null,
      suggestionConfidence: 'none',
      suggestionEvidenceHeading: null,
      suggestionReason: 'Aucun titre non ambigu trouvé avant CT — vérification manuelle requise.',
      isContinuationOfPage: null,
    });
  }

  return results;
}

