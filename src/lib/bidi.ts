const ARABIC_SCRIPT_RE =
  /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

/**
 * Matches inline Latin / scientific / formula / unit / code runs inside Arabic/Mix prose
 * so they can be wrapped with `<bdi dir="ltr">` without disturbing surrounding Arabic RTL flow.
 *
 * Examples captured cleanly as single isolated LTR runs:
 * - "glucose"
 * - "6 atomes de carbone (aldose / C6H12O6)"
 * - "Haworth"
 * - "C1–C5"
 * - "PH-1234"
 * - "12.5 Mo" / "Mo/MB"
 * - "α-D-glucopyranose" / "β"
 * - "pH = pKa + log([A-]/[HA])"
 */
const LTR_WORD_CORE = '[A-Za-zÀ-ÖØ-öø-ÿα-ωΑ-Ωμ0-9]';
const LTR_WORD_TAIL = '[A-Za-zÀ-ÖØ-öø-ÿα-ωΑ-Ωμ0-9_./+\\-–—=<>:%°()[\\]×·\'"’]';
const LTR_ISOLATE_RUN_RE = new RegExp(
  `(?:\\(${LTR_WORD_CORE}|${LTR_WORD_CORE})${LTR_WORD_TAIL}*(?:[ \\t]+(?:[/+\\-–—=<>×·→]+|\\(${LTR_WORD_CORE}${LTR_WORD_TAIL}*|${LTR_WORD_CORE}${LTR_WORD_TAIL}*))*`,
  'g'
);

const CONTAINS_LATIN_OR_FORMULA_RE =
  /[A-Za-zÀ-ÖØ-öø-ÿα-ωΑ-Ωμ]|[0-9][A-Za-z_./+\-–—=]|PH-\d+|C\d+[–-]\d+/;

export interface BidiRun {
  text: string;
  isolateLtr: boolean;
}

/**
 * Returns true when text actually contains Arabic script characters.
 */
export function hasArabicText(text: string | null | undefined): boolean {
  if (!text) return false;
  return ARABIC_SCRIPT_RE.test(text);
}

const LATIN_LETTER_RE = /[A-Za-zÀ-ÖØ-öø-ÿ]/;
const PARENTHETICAL_SEGMENT_RE = /\([^()]*\)/g;

/**
 * Removes parenthesized segments so a mostly-French/English stem that only embeds
 * a tiny parenthetical Arabic hint (e.g. `Glucides (سكريات) ?`) is not flipped RTL.
 * Any Mix Arabic explanation has Arabic words outside parentheses and always stays RTL.
 */
function stripParentheticalSegments(text: string): string {
  let current = text;
  let next = current.replace(PARENTHETICAL_SEGMENT_RE, ' ');
  while (next !== current) {
    current = next;
    next = current.replace(PARENTHETICAL_SEGMENT_RE, ' ');
  }
  return current;
}

/**
 * Detects block text direction from actual content rather than a mode flag.
 * - Pure French/English/Latin text (including scientific terms, formulas, units) -> 'ltr'
 * - Mostly-French/English stem with only a tiny parenthetical Arabic hint -> 'ltr'
 * - Any text containing Arabic script outside parentheses (including Mix explanations
 *   heavily loaded with Latin scientific terms like aldose, C6H12O6, Haworth, C1–C5, Mo/MB) -> 'rtl'
 * - Entirely parenthesized Arabic text (no Latin text outside parentheses) -> 'rtl'
 */
export function detectTextDirection(
  text: string | null | undefined,
  fallback: 'ltr' | 'rtl' = 'ltr'
): 'ltr' | 'rtl' {
  if (!text || !text.trim()) return fallback;
  if (!hasArabicText(text)) return 'ltr';
  const outsideParens = stripParentheticalSegments(text);
  if (hasArabicText(outsideParens)) return 'rtl';
  return LATIN_LETTER_RE.test(outsideParens) ? 'ltr' : 'rtl';
}

/**
 * Trims trailing sentence punctuation from a matched LTR candidate run so
 * RTL sentence punctuation (`.`, `،`, `؛`, `:`, `!`, `?`, `؟`) stays in RTL flow.
 */
function splitTrailingSentencePunctuation(segment: string): {
  core: string;
  trailing: string;
} {
  let end = segment.length;
  while (end > 0 && /[.,;:!?؟،؛\s]/.test(segment[end - 1])) {
    end -= 1;
  }
  // Balance a trailing closing parenthesis if it belongs to the run itself
  if (end < segment.length && segment[end] === ')' && !segment.slice(0, end).includes('(')) {
    end += 1;
  }
  let core = segment.slice(0, end);
  let trailing = segment.slice(end);

  // If the core starts with '(' without a matching ')' inside, keep '(' in RTL context
  while (core.startsWith('(') && !core.includes(')')) {
    core = core.slice(1);
    return { core, trailing };
  }
  // If the core ends with unmatched ')' (no '(' inside), move ')' to trailing RTL context
  while (core.endsWith(')') && !core.includes('(')) {
    core = core.slice(0, -1);
    trailing = ')' + trailing;
  }

  return { core, trailing };
}

/**
 * Splits a string into pure-data bidi runs for safe React rendering (zero HTML injection).
 * - For LTR strings (no Arabic script), returns a single `{ text, isolateLtr: false }` run.
 * - For RTL / Mix strings, wraps contiguous Latin/scientific/formula/unit/code runs
 *   in `{ text, isolateLtr: true }` so the UI can isolate them with `<bdi dir="ltr">`.
 */
export function splitBidiRuns(text: string | null | undefined): BidiRun[] {
  if (!text) return [];
  if (!hasArabicText(text)) {
    return [{ text, isolateLtr: false }];
  }

  const runs: BidiRun[] = [];
  let lastIndex = 0;

  // Match parenthesized Latin/formula expressions or contiguous Latin/formula phrases
  LTR_ISOLATE_RUN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = LTR_ISOLATE_RUN_RE.exec(text)) !== null) {
    const raw = match[0];
    if (!raw) {
      LTR_ISOLATE_RUN_RE.lastIndex += 1;
      continue;
    }
    // Skip matches that contain Arabic characters or are only standalone numbers/punctuation
    if (ARABIC_SCRIPT_RE.test(raw) || !CONTAINS_LATIN_OR_FORMULA_RE.test(raw)) {
      continue;
    }

    const start = match.index;
    const { core, trailing } = splitTrailingSentencePunctuation(raw);
    const leadingOffset = raw.startsWith('(') && !core.startsWith('(') ? 1 : 0;
    const coreStart = start + leadingOffset;
    const coreEnd = coreStart + core.length;

    if (!core || !CONTAINS_LATIN_OR_FORMULA_RE.test(core)) {
      continue;
    }

    if (coreStart > lastIndex) {
      runs.push({ text: text.slice(lastIndex, coreStart), isolateLtr: false });
    }
    runs.push({ text: core, isolateLtr: true });
    lastIndex = coreEnd;

    if (trailing && coreEnd + trailing.length > lastIndex) {
      // Leave trailing punctuation to be merged into the next RTL run naturally
    }
  }

  if (lastIndex < text.length) {
    runs.push({ text: text.slice(lastIndex), isolateLtr: false });
  }

  return runs;
}
