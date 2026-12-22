/**
 * Normalizes LLM-generated Markdown & KaTeX math strings—including previously cached
 * `ai_solution` responses—so bare LaTeX commands (\text{}, \frac{}, \rightleftharpoons,
 * 10^{...}, \(...\), \[...\]) render reliably via remark-math + rehype-katex without
 * corrupting existing $...$ / $$...$$ blocks or code fences.
 */

const LATEX_COMMAND_TRIGGER_RE =
  /\\(?:text|mathrm|mathbf|mathit|ce|frac|dfrac|tfrac|sqrt|rightleftharpoons|leftrightarrow|rightarrow|leftarrow|longrightarrow|implies|iff|Delta|delta|alpha|beta|gamma|lambda|mu|sigma|omega|Omega|approx|equiv|leq|geq|neq|times|cdot|pm|mp|sum|prod|int|log|ln|exp)\b/;

const BARE_SUPERSUB_TRIGGER_RE = /[A-Za-z0-9\)\]]\s*(?:\^\{|_\{|\^[+\-\dA-Za-z]|_[0-9])/;

function splitProtectedSegments(
  input: string
): Array<{ protected: boolean; text: string }> {
  const segments: Array<{ protected: boolean; text: string }> = [];
  // Matches fenced code blocks, inline code, $$...$$, \[...\], $...$, \(...\)
  const tokenRe =
    /(```[\s\S]*?```|`[^`\n]+`|\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([^\n]*?\\\)|\$(?!\s)([^\n$]|\\\$)+?(?<!\s)\$)/g;

  let lastIdx = 0;
  let match: RegExpExecArray | null;
  while ((match = tokenRe.exec(input)) !== null) {
    if (match.index > lastIdx) {
      segments.push({ protected: false, text: input.slice(lastIdx, match.index) });
    }
    let token = match[0];
    // Convert \[...\] -> $$...$$ and \(...\) -> $...$ cleanly
    if (token.startsWith('\\[') && token.endsWith('\\]')) {
      token = `$$${token.slice(2, -2)}$$`;
    } else if (token.startsWith('\\(') && token.endsWith('\\)')) {
      token = `$${token.slice(2, -2).trim()}$`;
    }
    segments.push({ protected: true, text: token });
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < input.length) {
    segments.push({ protected: false, text: input.slice(lastIdx) });
  }
  return segments;
}

function readBalancedBraces(str: string, openBraceIdx: number): number {
  if (str[openBraceIdx] !== '{') return openBraceIdx;
  let depth = 0;
  for (let i = openBraceIdx; i < str.length; i++) {
    const ch = str[i];
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return str.length;
}

function hasUnwrappedMathSignals(line: string): boolean {
  return LATEX_COMMAND_TRIGGER_RE.test(line) || /10\^\{|\\text\{|\\frac\{|\\rightleftharpoons/.test(line);
}

function isPureMathFormulaLine(trimmedLine: string): boolean {
  if (!trimmedLine || /^#{1,6}\s/.test(trimmedLine) || /^[-*_]{3,}$/.test(trimmedLine)) {
    return false;
  }
  if (!hasUnwrappedMathSignals(trimmedLine)) return false;

  // Strip all braced arguments of \text{...} / \mathrm{...} and LaTeX commands to see
  // if any plain prose words remain outside math commands.
  let stripped = trimmedLine;
  // Remove \cmd{...} iteratively
  for (let pass = 0; pass < 4; pass++) {
    stripped = stripped.replace(/\\(?:text|mathrm|mathbf|mathit|ce)\{[^{}]*\}/g, ' ');
  }
  stripped = stripped
    .replace(/\\[A-Za-z]+/g, ' ')
    .replace(/[{}[\]()_^*+\-=<>/.,:;0-9\s|·⇌→←±≤≥]+/g, ' ')
    .trim();

  if (!stripped) return true;
  // Allow single-letter variables or short chemistry symbols (K, pH, Ka, Kb, Ke, Keq, pKa, C, V, n, R, T)
  const words = stripped.split(/\s+/).filter(Boolean);
  return words.every((w) => /^(?:[A-Za-z]{1,3}|p[KH][a-z]?|Keq|mol|g|L|mL)$/i.test(w));
}

function wrapInlineBareLatexInLine(line: string): string {
  if (!hasUnwrappedMathSignals(line) && !BARE_SUPERSUB_TRIGGER_RE.test(line)) {
    return line;
  }

  // If the entire content (possibly after a list bullet prefix "- " or "1. ") is pure math, wrap cleanly
  const bulletMatch = line.match(/^(\s*(?:[-*+]|\d+\.)\s+)(.+)$/);
  const prefix = bulletMatch ? bulletMatch[1]! : '';
  const body = bulletMatch ? bulletMatch[2]! : line;
  const trimmedBody = body.trim();

  if (!prefix && isPureMathFormulaLine(trimmedBody)) {
    const trailingPunct = trimmedBody.match(/([.;])$/)?.[1] ?? '';
    const core = trailingPunct ? trimmedBody.slice(0, -1).trimEnd() : trimmedBody;
    return `$$${core}$$${trailingPunct}`;
  }
  if (prefix && isPureMathFormulaLine(trimmedBody)) {
    const trailingPunct = trimmedBody.match(/([.;])$/)?.[1] ?? '';
    const core = trailingPunct ? trimmedBody.slice(0, -1).trimEnd() : trimmedBody;
    return `${prefix}$${core}$${trailingPunct}`;
  }

  // Mixed French/Arabic prose + inline bare LaTeX spans: scan brace-balanced math spans
  let result = '';
  let i = 0;

  while (i < line.length) {
    // Check if an optional short math LHS precedes a LaTeX trigger (e.g., "K = \frac{...}{...}")
    const rest = line.slice(i);
    const lhsMatch = rest.match(
      /^([A-Za-z0-9\[\]()_^{}+\-·\s]{1,24}=\s*)(?=\\(?:text|mathrm|frac|dfrac|sqrt|log|ln|Delta)|10\^\{)/
    );

    const isLatexCmdStart =
      rest.startsWith('\\') && /^\\[A-Za-z]+/.test(rest) && LATEX_COMMAND_TRIGGER_RE.test(rest.match(/^\\[A-Za-z]+/)?.[0] ?? '');
    const isPowerStart = /^10\^\{/.test(rest);

    if (lhsMatch || isLatexCmdStart || isPowerStart) {
      let cursor = i;
      if (lhsMatch) {
        // Avoid swallowing leading space if it separates prose word from LHS
        const leadSpaces = lhsMatch[1]!.match(/^\s+/)?.[0] ?? '';
        if (leadSpaces) {
          result += leadSpaces;
          cursor += leadSpaces.length;
        }
      }
      const spanStart = cursor;

      // Greedily consume connected math tokens (commands with balanced {...}, operators, vars, numbers)
      while (cursor < line.length) {
        const sub = line.slice(cursor);
        if (sub.startsWith('\\')) {
          const cmdMatch = sub.match(/^\\[A-Za-z]+/);
          if (!cmdMatch) break;
          cursor += cmdMatch[0].length;
          // Consume chained brace groups like \frac{a}{b} or \text{Acide}
          while (cursor < line.length && line[cursor] === '{') {
            cursor = readBalancedBraces(line, cursor);
          }
          continue;
        }
        if (line[cursor] === '{') {
          cursor = readBalancedBraces(line, cursor);
          continue;
        }
        // Operators, subscripts, superscripts, brackets, short variable names or numbers inside equation
        const opMatch = sub.match(
          /^(?:\s*[+\-=<>/·×^_]\s*|[\[\]()^_]|[0-9]+(?:[.,][0-9]+)?|\s+(?=(?:\\|[+\-=<>/·×]|10\^\{))|(?:[A-Za-z][A-Za-z0-9]{0,4})(?=\s*(?:\\|[_^{}=+\-*/<>]|$|[.,:;)\]])))/
        );
        if (opMatch && opMatch[0].length > 0) {
          cursor += opMatch[0].length;
          continue;
        }
        break;
      }

      // Trim trailing whitespace/punctuation from math span
      let rawSpan = line.slice(spanStart, cursor);
      const trailingSpace = rawSpan.match(/\s+$/)?.[0] ?? '';
      rawSpan = rawSpan.trimEnd();

      if (rawSpan.length > 0 && (hasUnwrappedMathSignals(rawSpan) || /[_^]\{/.test(rawSpan))) {
        result += `$${rawSpan}$${trailingSpace}`;
        i = cursor;
        continue;
      }
    }

    result += line[i];
    i += 1;
  }

  return result;
}

export function normalizeMathMarkdown(raw: string | null | undefined): string {
  if (!raw) return '';
  const input = raw.replace(/\r\n/g, '\n');

  // Step 1: Process only segments outside already-delimited $...$, $$...$$, and code blocks
  const segments = splitProtectedSegments(input);
  const rebuilt = segments
    .map((seg) => {
      if (seg.protected) return seg.text;
      const lines = seg.text.split('\n');
      const normalizedLines: string[] = [];

      for (let idx = 0; idx < lines.length; idx++) {
        const line = lines[idx]!;
        const trimmed = line.trim();

        // Prevent commonmark Setext H2 heading when "---" immediately follows a non-empty text line
        if (/^-{3,}$/.test(trimmed)) {
          const prev = normalizedLines[normalizedLines.length - 1];
          if (prev !== undefined && prev.trim() !== '') {
            normalizedLines.push('');
          }
          normalizedLines.push('---');
          continue;
        }

        normalizedLines.push(wrapInlineBareLatexInLine(line));
      }

      return normalizedLines.join('\n');
    })
    .join('');

  // Collapse 3+ consecutive blank lines down to 2
  return rebuilt.replace(/\n{3,}/g, '\n\n').trim();
}

export function formatSessionDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export interface PracticeRecapItemLike {
  question: { id: string };
  answeredAt?: string | null;
  isCorrect?: boolean | null;
  earnedScore?: number | null;
}

export function extractErrorQuestionIds(items: ReadonlyArray<PracticeRecapItemLike>): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of items) {
    if (!item.answeredAt) continue;
    const isError = !item.isCorrect && (item.earnedScore ?? 0) < 1;
    if (isError && !seen.has(item.question.id)) {
      seen.add(item.question.id);
      result.push(item.question.id);
    }
  }
  return result;
}
