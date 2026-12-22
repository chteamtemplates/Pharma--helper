import { canonicalizeModuleName, stripAccentsAndNormalize } from './driveDiscoveryHelpers';

import {
  questionRequiresDiagram,
  stripTrailingOptionAnswerCue,
} from './questionDiagramHelpers';

export type ExtractedOptionLabel = 'A' | 'B' | 'C' | 'D' | 'E';
export type ExtractedQuestionType = 'QCS' | 'QCM';
export type ExtractedScoringMode = 'strict' | 'partial';

export interface ExtractedQuestionOption {
  label: ExtractedOptionLabel;
  optionText: string;
  isCorrect: boolean;
}

export interface ExtractedQuestionCandidate {
  questionNumber: number | null;
  sectionHeading: string | null;
  questionType: ExtractedQuestionType;
  scoringMode: ExtractedScoringMode;
  language: 'fr' | 'ar';
  stem: string;
  options: ExtractedQuestionOption[];
  correctLabels: ExtractedOptionLabel[];
  answerKeyNeedsVerification: boolean;
  explanation: string;
  sourceQuestionRef: string;
}

export interface ExtractedQrocCandidate {
  questionNumber: number | null;
  sectionHeading: string | null;
  questionType: 'QROC';
  scoringMode: 'strict';
  language: 'fr' | 'ar';
  stem: string;
  modelAnswer: string;
  keywords: string[];
  answerKeyNeedsVerification: boolean;
  explanation: string;
  sourceQuestionRef: string;
}

export interface PublishedModuleTarget {
  id: string;
  code: string;
  officialCode?: string | null;
  titleFr: string;
  titleAr?: string;
  studyYear: number;
  isActive: boolean;
  isDemoSeed?: boolean;
}

export interface ChapterMatchTarget {
  id: string;
  moduleId: string;
  slug: string;
  titleFr: string;
  titleAr?: string;
  summaryFr?: string;
  chapterKind?: string | null;
  sortOrder?: number;
  isActive?: boolean;
}

const VALID_LABELS: readonly ExtractedOptionLabel[] = ['A', 'B', 'C', 'D', 'E'];

const CANONICAL_Y2_KEY_TO_CODE: Record<string, string> = {
  anglais: 'Y2-ANGLAIS',
  biochimie: 'Y2-BIOCHIMIE',
  biophysique: 'Y2-BIOPHYSIQUE',
  botanique: 'Y2-BOTANIQUE',
  'chimie analytique': 'Y2-CHIMIE-ANALYTIQUE',
  'chimie minerale': 'Y2-CHIMIE-MINERALE',
  'culture generale': 'Y2-CULTURE-GENERALE',
  genetique: 'Y2-GENETIQUE',
  physiopathologie: 'Y2-PHYSIOPATHOLOGIE',
};

const ARABIC_TO_LATIN_LABEL: Record<string, ExtractedOptionLabel> = {
  أ: 'A',
  ا: 'A',
  إ: 'A',
  ب: 'B',
  ج: 'C',
  د: 'D',
  ه: 'E',
  هـ: 'E',
};

const STOP_WORDS = new Set([
  'de',
  'du',
  'des',
  'la',
  'le',
  'les',
  'un',
  'une',
  'et',
  'ou',
  'en',
  'dans',
  'sur',
  'pour',
  'par',
  'avec',
  'sans',
  'aux',
  'au',
  'a',
  'l',
  'd',
  'chapitre',
  'cours',
  'partie',
  'theme',
  'section',
  'emd',
  'td',
  'tp',
  'qcm',
  'qcs',
  'exam',
  'examen',
  'pharmacie',
  'annee',
  'corrige',
  'correction',
  'sujet',
  'rattrapage',
]);

const WIN1252_REVERSE_MAP = new Map<number, number>([
  [0x20ac, 0x80],
  [0x201a, 0x82],
  [0x0192, 0x83],
  [0x201e, 0x84],
  [0x2026, 0x85],
  [0x2020, 0x86],
  [0x2021, 0x87],
  [0x02c6, 0x88],
  [0x2030, 0x89],
  [0x0160, 0x8a],
  [0x2039, 0x8b],
  [0x0152, 0x8c],
  [0x017d, 0x8e],
  [0x2018, 0x91],
  [0x2019, 0x92],
  [0x201c, 0x93],
  [0x201d, 0x94],
  [0x2022, 0x95],
  [0x2013, 0x96],
  [0x2014, 0x97],
  [0x02dc, 0x98],
  [0x2122, 0x99],
  [0x0161, 0x9a],
  [0x203a, 0x9b],
  [0x0153, 0x9c],
  [0x017e, 0x9e],
  [0x0178, 0x9f],
]);

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

const MOJIBAKE_SIGNATURE_RE =
  /(?:Ã[\u0080-\u00BF]|Ã (?=[a-zA-ZÀ-ÿ0-9\s.,;:!?)'"-]|$)|Â[°©®™€±²³µ·¹º»¼½¾¿\u0080-\u00BF\s]|â€[™œ\u0098-\u009F]|â€“|â€”|â‰[¤¥]|Å[“”]|Ãƒ|ï¿½)/;

function toSingleWin1252Byte(ch: string): number | null {
  const code = ch.codePointAt(0);
  if (code === undefined) return null;
  if (code <= 0xff) return code;
  return WIN1252_REVERSE_MAP.get(code) ?? null;
}

function decodeMojibakePass(raw: string): string {
  if (!MOJIBAKE_SIGNATURE_RE.test(raw)) return raw;

  const working = raw
    .replace(/\u00C3 (?=\s)/g, '\u00C3\u00A0')
    .replace(/\u00C3 (?=[a-zA-ZÀ-ÿ0-9.,;:!?)'"-]|$)/g, '\u00C3\u00A0 ')
    .replace(/\u00C2 (?=[%€$°\d\s.,;:!?)'"-]|$)/g, '\u00C2\u00A0');

  let out = '';
  for (let i = 0; i < working.length; ) {
    const ch = working[i] ?? '';
    const b1 = toSingleWin1252Byte(ch);

    if (b1 !== null && b1 >= 0xc2 && b1 <= 0xf4) {
      const seqLen = b1 <= 0xdf ? 2 : b1 <= 0xef ? 3 : 4;
      if (i + seqLen <= working.length) {
        const bytes = new Uint8Array(seqLen);
        bytes[0] = b1;
        let ok = true;
        for (let j = 1; j < seqLen; j += 1) {
          const bj = toSingleWin1252Byte(working[i + j] ?? '');
          if (bj === null || (bj & 0xc0) !== 0x80) {
            ok = false;
            break;
          }
          bytes[j] = bj;
        }
        if (ok) {
          try {
            const decoded = UTF8_FATAL_DECODER.decode(bytes);
            if (!decoded.includes('\uFFFD')) {
              out += decoded;
              i += seqLen;
              continue;
            }
          } catch {
            // Fall through and emit original char
          }
        }
      }
    }

    out += ch;
    i += 1;
  }

  return out;
}

export function repairUtf8Mojibake(text: string): string {
  if (!text) return text;
  let current = text;
  for (let pass = 0; pass < 2; pass += 1) {
    if (!MOJIBAKE_SIGNATURE_RE.test(current)) break;
    const next = decodeMojibakePass(current);
    if (next === current) break;
    current = next;
  }
  return current.replace(/\u00a0/g, ' ');
}

export function hasUtf8Mojibake(text: string): boolean {
  if (!text) return false;
  return /(?:Ã[\u0080-\u00BF]|Ã\s+(?=[a-zA-ZÀ-ÿ0-9.,;:!?)'"-]|$)|Â[°©®™€±²³µ·¹º»¼½¾¿\u0080-\u00BF]|â€™|â€œ|â€|â€“|â€”|Å“|ï¿½)/.test(
    text
  );
}

function cleanLine(raw: string): string {
  return repairUtf8Mojibake(raw)
    .replace(/\u00a0/g, ' ')
    .replace(/\t+/g, '   ')
    .replace(/\s+$/g, '')
    .trim();
}

function isDocumentNoiseFooterLine(line: string): boolean {
  if (!line) return true;
  if (
    /^(?:page\s+\d+(?:\s*(?:sur|de|\/)\s*\d+)?|\d{1,3}\s*\/\s*\d{1,3}|-\s*\d{1,3}\s*-)$/i.test(
      line
    )
  ) {
    return true;
  }
  if (
    /^(?:universit[eé]\s+badji\s+mokhtar|facult[eé]\s+de\s+m[eé]decine|d[eé]partement\s+de\s+pharmacie)\b/i.test(
      line
    ) &&
    line.length <= 120 &&
    !/[?]$/.test(line)
  ) {
    return true;
  }
  if (/^(?:https?:\/\/|www\.)\S+$/i.test(line)) {
    return true;
  }
  return false;
}

function stripTrailingPageFooter(text: string): string {
  return text
    .replace(/\s+\bPage\s+\d+(?:\s*(?:sur|de|\/)\s*\d+)?\s*$/i, '')
    .replace(/\s+-\s*\d{1,3}\s*\/\s*\d{1,3}\s*$/, '')
    .trim();
}

function detectLanguage(text: string, fallback: 'fr' | 'ar' = 'fr'): 'fr' | 'ar' {
  const arabicMatches = text.match(/[\u0600-\u06FF]/g) ?? [];
  const latinMatches = text.match(/[A-Za-z]/g) ?? [];
  if (arabicMatches.length >= 6 && arabicMatches.length > latinMatches.length) {
    return 'ar';
  }
  return fallback;
}

function tokenizeKeywords(raw: string): string[] {
  return stripAccentsAndNormalize(raw)
    .split(/[^a-z0-9\u0600-\u06FF]+/)
    .map((tok) => tok.trim())
    .filter((tok) => tok.length >= 3 && !STOP_WORDS.has(tok));
}

export function resolveTargetY2Module(params: {
  targetModuleCode?: string | null;
  stagingModuleCode?: string | null;
  moduleLabel?: string | null;
  filename?: string;
  availableModules: PublishedModuleTarget[];
}): PublishedModuleTarget | null {
  const activeY2Modules = params.availableModules.filter(
    (m) => m.isActive && (m.studyYear === 2 || m.code.startsWith('Y2-'))
  );
  const pool =
    activeY2Modules.length > 0
      ? activeY2Modules
      : params.availableModules.filter((m) => m.isActive);

  if (pool.length === 0) return null;

  const tryCode = (rawCode: string | null | undefined): PublishedModuleTarget | null => {
    const code = rawCode?.trim();
    if (!code) return null;
    const upper = code.toUpperCase();
    return (
      pool.find(
        (m) =>
          m.code.toUpperCase() === upper ||
          (m.officialCode && m.officialCode.toUpperCase() === upper)
      ) ?? null
    );
  };

  const explicitMatch = tryCode(params.targetModuleCode) ?? tryCode(params.stagingModuleCode);
  if (explicitMatch) return explicitMatch;

  const labelCandidate = params.moduleLabel ? repairUtf8Mojibake(params.moduleLabel).trim() : '';
  if (labelCandidate) {
    const canon = canonicalizeModuleName(labelCandidate);
    const mappedCode = CANONICAL_Y2_KEY_TO_CODE[canon.normalizedKey];
    if (mappedCode) {
      const codeMatch = tryCode(mappedCode);
      if (codeMatch) return codeMatch;
    }

    const normLabel = stripAccentsAndNormalize(labelCandidate);
    const titleMatch = pool.find((m) => {
      const normTitle = stripAccentsAndNormalize(m.titleFr);
      return (
        normTitle === normLabel ||
        normTitle.includes(normLabel) ||
        normLabel.includes(normTitle)
      );
    });
    if (titleMatch) return titleMatch;
  }

  if (params.filename) {
    const normFilename = stripAccentsAndNormalize(repairUtf8Mojibake(params.filename));
    for (const [key, code] of Object.entries(CANONICAL_Y2_KEY_TO_CODE)) {
      if (normFilename.includes(key)) {
        const match = tryCode(code);
        if (match) return match;
      }
    }
  }

  return null;
}

export function matchChapterForTopic(params: {
  sectionHeading: string | null;
  stemText: string;
  filename?: string;
  moduleChapters: ChapterMatchTarget[];
}): ChapterMatchTarget | null {
  const active = params.moduleChapters.filter((c) => c.isActive !== false);
  if (active.length === 0) return null;

  const sorted = [...active].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const preferredFallback = sorted.find((c) => c.chapterKind !== 'parent') ?? sorted[0];

  const headingNorm = params.sectionHeading
    ? stripAccentsAndNormalize(params.sectionHeading)
    : '';
  const headingTokens = new Set(params.sectionHeading ? tokenizeKeywords(params.sectionHeading) : []);
  const stemTokens = new Set(tokenizeKeywords(params.stemText));
  const fileTokens = new Set(params.filename ? tokenizeKeywords(params.filename) : []);

  let bestChapter: ChapterMatchTarget | null = null;
  let bestScore = 0;

  for (const chap of sorted) {
    const chapNorm = stripAccentsAndNormalize(chap.titleFr);
    const chapTokens = tokenizeKeywords(`${chap.titleFr} ${chap.summaryFr ?? ''} ${chap.slug}`);
    if (chapTokens.length === 0 && !chapNorm) continue;

    let score = 0;

    if (headingNorm && chapNorm) {
      if (chapNorm === headingNorm) {
        score += 12;
      } else if (chapNorm.includes(headingNorm) || headingNorm.includes(chapNorm)) {
        score += 7;
      }
    }

    for (const tok of chapTokens) {
      if (headingTokens.has(tok)) score += 3.5;
      if (stemTokens.has(tok)) score += 1.5;
      if (fileTokens.has(tok)) score += 0.8;
    }

    if (score > 0 && chap.chapterKind !== 'parent') {
      score += 0.25;
    }

    if (score > bestScore) {
      bestScore = score;
      bestChapter = chap;
    }
  }

  return bestScore >= 1.5 && bestChapter ? bestChapter : preferredFallback;
}

const ANSWER_CONNECTOR_WORDS = new Set([
  'ET',
  'OU',
  'AND',
  'OR',
  'REP',
  'REPONSE',
  'REPONSES',
  'CORRIGE',
  'CORRECTION',
  'BONNE',
  'BONNES',
  'JUSTE',
  'JUSTES',
  'VRAI',
  'VRAIES',
  'TRUE',
  'CORRECT',
  'CORRECTS',
  'CORRECTE',
  'CORRECTES',
  'QCM',
  'QCS',
  'LA',
  'LE',
  'LES',
  'EST',
  'SONT',
]);

function parseAnswerLabelsFromFragment(fragment: string): ExtractedOptionLabel[] {
  // Strip parenthesized/bracketed prose explanations while keeping bracketed label lists like "[A, C]" or "(A, B, D)"
  const cleaned = fragment
    .replace(/\(([^)]*)\)/g, (_, inner: string) =>
      /^[A-Ea-eأاإبجده\s,;:/\-–—+&|etou]+$/i.test(inner.trim()) ? ` ${inner} ` : ' '
    )
    .replace(/\[([^\]]*)\]/g, (_, inner: string) =>
      /^[A-Ea-eأاإبجده\s,;:/\-–—+&|etou]+$/i.test(inner.trim()) ? ` ${inner} ` : ' '
    )
    .replace(/[[\]()]/g, ' ')
    .trim();

  const labels = new Set<ExtractedOptionLabel>();
  const tokens = cleaned
    .toUpperCase()
    .split(/[\s,;:/\-–—+&|]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const tok of tokens) {
    if (/^[A-E]{1,5}$/.test(tok)) {
      for (const ch of tok) {
        if (VALID_LABELS.includes(ch as ExtractedOptionLabel)) {
          labels.add(ch as ExtractedOptionLabel);
        }
      }
      continue;
    }
    const arabicMapped = ARABIC_TO_LATIN_LABEL[tok];
    if (arabicMapped) {
      labels.add(arabicMapped);
      continue;
    }
    if (ANSWER_CONNECTOR_WORDS.has(tok)) {
      continue;
    }
    // Stop once explanatory French prose starts so letters inside explanations aren't misread
    if (labels.size > 0) {
      break;
    }
  }

  return VALID_LABELS.filter((lbl) => labels.has(lbl));
}

function stripCorrectMarkerFromOptionText(rawText: string): {
  text: string;
  markedCorrect: boolean;
} {
  let text = rawText.trim();
  let markedCorrect = false;

  const leadingCorrectRe =
    /^(?:\(\s*(?:[vV*✓✔]|vrai|juste|correct)\s*\)|\[\s*(?:[xX✓✔*])\s*\]|[✓✔☑*])\s+/i;
  if (leadingCorrectRe.test(text)) {
    markedCorrect = true;
    text = text.replace(leadingCorrectRe, '').trim();
  }

  const leadingFalseRe = /^(?:\(\s*(?:[fF]|faux|false)\s*\)|\[\s*[fF✗✘]\s*\]|[✗✘])\s+/i;
  if (leadingFalseRe.test(text)) {
    text = text.replace(leadingFalseRe, '').trim();
  }

  const trailingCorrectRe =
    /(?:\s+(?:\(\s*(?:[vV*✓✔]|vrai|juste|correct|صح)\s*\)|\[\s*[xX✓✔*]\s*\]|[✓✔☑*])+|\s*\*)$/i;
  if (trailingCorrectRe.test(text)) {
    markedCorrect = true;
    text = text.replace(trailingCorrectRe, '').trim();
  }

  const trailingFalseRe = /(?:\s+(?:\(\s*(?:[fF]|faux|false|خطأ)\s*\)|\[\s*[fF✗✘]\s*\]|[✗✘])+)$/i;
  if (trailingFalseRe.test(text)) {
    text = text.replace(trailingFalseRe, '').trim();
  }

  return {
    text: stripTrailingOptionAnswerCue(stripTrailingPageFooter(text)),
    markedCorrect,
  };
}

function canonicalTopicKey(rawHeading: string | null | undefined): string {
  if (!rawHeading) return '';
  return stripAccentsAndNormalize(rawHeading)
    .replace(
      /^(?:chapitre|partie|theme|section|module|cours|unite|correction|corrige(?:\s+type)?|grille\s+de\s+correction)\s*(?:[ivx\d]+\s*)?(?:[:.\-–—]|\s+du\s+|\s+des\s+|\s+de\s+)?\s*/i,
      ''
    )
    .replace(/[^a-z0-9\u0600-\u06FF\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAnswerKeySectionHeader(line: string): { isHeader: boolean; topicHint: string | null } {
  const norm = stripAccentsAndNormalize(line);
  const directMatch = norm.match(
    /^(?:corrig[eé]s?(?:\s+type|\s+des?\s+qcm|\s+d[eé]taille)?|grille\s+de\s+correction|grille\s+des?\s+r[eé]ponses?|cl[eé]\s+de\s+correction|r[eé]ponses?(?:\s+aux\s+qcm|\s+justes)?|answer\s+key|corrections?(?:\s+type|\s+des?\s+qcm)?)\s*(?:[:\-–—]|\s+([a-z0-9].*))?$/i
  );
  if (directMatch) {
    const afterSep = line.match(/^[^:\-–—]+[:\-–—]\s*(.+)$/)?.[1]?.trim();
    const afterSpace = afterSep || directMatch[1]?.trim() || null;
    // Avoid mistaking an inline single-question line like "Correction : A, C" for a section header
    if (afterSpace && /^[A-Ea-e,\s;\-&+()[\]]{1,25}$/.test(afterSpace)) {
      return { isHeader: false, topicHint: null };
    }
    return {
      isHeader: true,
      topicHint: afterSpace && !/^(?:type|des?\s+qcm|detaille)$/i.test(afterSpace) ? afterSpace : null,
    };
  }

  if (/^(?:الإجابة\s+النموذجية|التصحيح(?:\s+النموذجي)?|سلم\s+التصحيح)\s*[:\-–—]?$/.test(line)) {
    return { isHeader: true, topicHint: null };
  }

  return { isHeader: false, topicHint: null };
}

function parseEndOfDocAnswerKeyLine(
  line: string
): Array<{ num: number; labels: ExtractedOptionLabel[] }> {
  const results: Array<{ num: number; labels: ExtractedOptionLabel[] }> = [];
  const startRe = /(?:^|[\s;|])(?:Q(?:CM|CS)?\s*N?°?\s*)?(\d{1,3})\s*[:.\-–—)=>]+/gi;
  const markers: Array<{ num: number; start: number; bodyStart: number }> = [];

  let match: RegExpExecArray | null;
  while ((match = startRe.exec(line)) !== null) {
    const num = Number(match[1]);
    if (Number.isInteger(num) && num >= 1 && num <= 500) {
      markers.push({
        num,
        start: match.index,
        bodyStart: startRe.lastIndex,
      });
    }
  }

  if (markers.length === 0) return results;

  for (let i = 0; i < markers.length; i += 1) {
    const cur = markers[i];
    const nextStart = i + 1 < markers.length ? markers[i + 1].start : line.length;
    const rawSlice = line.slice(cur.bodyStart, nextStart).replace(/[;|]+$/g, '').trim();
    if (!rawSlice) continue;
    const labels = parseAnswerLabelsFromFragment(rawSlice);
    if (labels.length > 0) {
      results.push({ num: cur.num, labels });
    }
  }

  return results;
}

const OPTION_ITEM_RE =
  /^(?:(?:\(\s*[vV✓✔*]\s*\)|\[\s*[xX✓✔*]\s*\]|[✓✔☑*])\s+)?(?:([A-Ea-eأبجده])\s*[.)\-–—:]\s+|([A-E])[.)\-–—:](?=[A-ZÀ-ÖØ-Ý\u0600-\u06FF]))(.+)$/;

function extractInlineOptionsFromLine(
  line: string
): Array<{ label: ExtractedOptionLabel; rawText: string; leadingMarkedCorrect: boolean }> | null {
  const firstMatch = line.match(OPTION_ITEM_RE);
  if (!firstMatch) return null;

  // Split multi-column options separated by 2+ spaces, sentence punctuation, or tight B-..E- / B)..E) markers
  // while preserving chemistry tokens like "D-glucose", "L-alanine", "B-12", and "C-terminal".
  const splitParts = line.split(
    /(?:\s{2,}|(?<=[.?!:;)])\s+|\s+(?=[B-E](?:-(?=[A-ZÀ-ÖØ-Ý][a-zà-öø-ÿ])|\)(?=[A-ZÀ-ÖØ-Ý])))|(?<=[.?!:;)])(?=[B-E]-(?=[A-ZÀ-ÖØ-Ý][a-zà-öø-ÿ])))(?=(?:(?:\(\s*[vV✓✔*]\s*\)|\[\s*[xX✓✔*]\s*\]|[✓✔☑*])\s+)?(?:[B-Eb-eأبجده]\s*[.)\-–—:]\s+|[B-E][.)\-–—:](?=[A-ZÀ-ÖØ-Ý\u0600-\u06FF])))/
  );
  const parsed: Array<{ label: ExtractedOptionLabel; rawText: string; leadingMarkedCorrect: boolean }> = [];

  for (const part of splitParts) {
    const trimmed = part.trim();
    const m = trimmed.match(OPTION_ITEM_RE);
    if (!m) continue;
    const rawMatchedLabel = m[1] ?? m[2] ?? '';
    const rawBody = m[3] ?? '';
    const prefix = trimmed.slice(0, trimmed.indexOf(rawMatchedLabel));
    const leadingMarkedCorrect = /[vV✓✔☑*xX]/.test(prefix);
    const rawLbl = rawMatchedLabel.toUpperCase();
    const label = VALID_LABELS.includes(rawLbl as ExtractedOptionLabel)
      ? (rawLbl as ExtractedOptionLabel)
      : ARABIC_TO_LATIN_LABEL[rawMatchedLabel];
    if (label && rawBody.trim()) {
      parsed.push({ label, rawText: rawBody.trim(), leadingMarkedCorrect });
    }
  }

  return parsed.length > 0 ? parsed : null;
}

const EMBEDDED_BULLET_HEADING_RE =
  /(?:^|\s+)(?:\d{1,3}\s+)?[•▪▫▸►❖➢]\s*([A-ZÀ-ÖØ-Ý\u0600-\u06FF][A-Za-zÀ-ÖØ-öø-ÿ\u0600-\u06FF0-9\s'’\-(),/]{2,90}?)\s*:?\s*$/;

function extractEmbeddedBulletHeading(raw: string): {
  beforeHeading: string;
  heading: string | null;
} {
  const m = raw.match(EMBEDDED_BULLET_HEADING_RE);
  if (!m || !m[1]) {
    return { beforeHeading: raw.trim(), heading: null };
  }
  const heading = m[1].trim();
  if (/^(?:Question|QCM|QCS|R[eé]ponse|R[eé]p|Corrig[eé]|Correction|Explication|Bonne)\b/i.test(heading)) {
    return { beforeHeading: raw.trim(), heading: null };
  }
  const idx = m.index ?? raw.length;
  return {
    beforeHeading: raw.slice(0, idx).trim(),
    heading,
  };
}

function isLikelyGroupAnswerTail(after: string): boolean {
  const { beforeHeading } = extractEmbeddedBulletHeading(after);
  const trimmed = beforeHeading.trim();
  if (!trimmed) return !after.trim();
  if (/^(?:Q(?:CM|CS)?\s*N?°?\s*)?0?\d{1,3}\s*[:.)\-–—]?\s*(?:[A-Ea-e•▪▫▸►❖➢]|$)/.test(trimmed)) {
    return true;
  }
  if (/^[A-Ea-eأاإبجده](?:\s*[,;/&\s+et\-–—]\s*[A-Ea-eأاإبجده]){0,4}\s*$/i.test(trimmed)) {
    return true;
  }
  return false;
}

function isPureCompactAnswerKeyFragment(raw: string): boolean {
  const s = repairUtf8Mojibake(raw)
    .replace(/\bQ(?:CM|CS)?\s*N?°?\s*(?=\d)/gi, '')
    .replace(/(\d{1,3})\s*[:.)\-–—]+\s*/g, '$1 ')
    .replace(/[,;|/]+/g, ' ')
    .trim();
  if (!s) return false;
  const toks = s.split(/\s+/).filter(Boolean);
  return toks.every(
    (tok) =>
      /^[•▪▫▸►❖➢*\-–—]+$/.test(tok) ||
      /^0*\d{1,3}$/.test(tok) ||
      /^([A-Ea-e])\1+$/i.test(tok) ||
      /^[A-Ea-e]{1,5}$/.test(tok) ||
      Boolean(ARABIC_TO_LATIN_LABEL[tok])
  );
}

function splitLineAtGroupAnswerMarker(line: string): {
  beforeMarker: string;
  afterMarker: string;
} | null {
  const m = line.match(
    /(?:^|\s+)((?:R|[Rr][eé]ponses?(?:\s+type)?|[Cc]orrig[eé]s?(?:\s+type)?)\s*:\s*)(.*)$/
  );
  if (!m) return null;
  const markerAndTail = m[1] ?? '';
  const after = (m[2] ?? '').trim();
  const idx = m.index ?? 0;
  const before = line.slice(0, idx).trim();

  // If the line starts with Réponse(s)/Corrigé(s) and does NOT contain numbered compact keys (01 ... 02 ...),
  // let the single-question inline answer parser handle it so explanations remain intact.
  const startsWithVerboseLabel = /^(?:[Rr][eé]ponses?|[Cc]orrig[eé]s?)/.test(markerAndTail);
  if (!before && startsWithVerboseLabel && !/^\s*(?:Q(?:CM|CS)?\s*N?°?\s*)?0?\d{1,3}\s*[:.)\-–—]?\s*[A-Ea-e•▪▫]/.test(after)) {
    return null;
  }

  if (!isLikelyGroupAnswerTail(after)) {
    return null;
  }

  return { beforeMarker: before, afterMarker: after };
}

export function parseCompactGroupAnswerKeyBlock(rawBlock: string): {
  entries: Array<{ num: number; labels: ExtractedOptionLabel[] }>;
  unnumberedLabels: ExtractedOptionLabel[];
} {
  const cleaned = repairUtf8Mojibake(rawBlock)
    .replace(/\bQ(?:CM|CS)?\s*N?°?\s*(?=\d)/gi, '')
    .replace(/(\d{1,3})\s*[:.)\-–—]+\s*/g, '$1 ')
    .replace(/[,;|/]+/g, ' ')
    .trim();

  if (!cleaned) {
    return { entries: [], unnumberedLabels: [] };
  }

  type ParsedTok = {
    letter: ExtractedOptionLabel;
    isExplicitUpper: boolean;
    isLoneLowerB: boolean;
  };

  const rawEntries: Array<{ num: number; tokens: ParsedTok[] }> = [];
  let current: { num: number; tokens: ParsedTok[] } | null = null;

  const rawTokens = cleaned.split(/\s+/).filter(Boolean);
  for (const tok of rawTokens) {
    if (/^[•▪▫▸►❖➢*\-–—]+$/.test(tok)) {
      continue;
    }

    const numMatch = tok.match(/^0*(\d{1,3})$/);
    if (numMatch) {
      const num = Number(numMatch[1]);
      if (Number.isInteger(num) && num >= 1 && num <= 500) {
        if (current) rawEntries.push(current);
        current = { num, tokens: [] };
        continue;
      }
    }

    if (!current) {
      continue;
    }

    const dupMatch = tok.match(/^([A-Ea-e])\1+$/i);
    if (dupMatch?.[1]) {
      const ch = dupMatch[1];
      current.tokens.push({
        letter: ch.toUpperCase() as ExtractedOptionLabel,
        isExplicitUpper: ch === ch.toUpperCase(),
        isLoneLowerB: false,
      });
      continue;
    }

    if (/^[A-E]{1,5}$/.test(tok)) {
      for (const ch of tok) {
        current.tokens.push({
          letter: ch as ExtractedOptionLabel,
          isExplicitUpper: true,
          isLoneLowerB: false,
        });
      }
      continue;
    }

    if (/^[a-e]{1,5}$/.test(tok)) {
      if (tok === 'b') {
        current.tokens.push({
          letter: 'B',
          isExplicitUpper: false,
          isLoneLowerB: true,
        });
      } else {
        for (const ch of tok) {
          current.tokens.push({
            letter: ch.toUpperCase() as ExtractedOptionLabel,
            isExplicitUpper: false,
            isLoneLowerB: false,
          });
        }
      }
      continue;
    }

    const arabicMapped = ARABIC_TO_LATIN_LABEL[tok];
    if (arabicMapped) {
      current.tokens.push({
        letter: arabicMapped,
        isExplicitUpper: true,
        isLoneLowerB: false,
      });
      continue;
    }

    // Stop if prose words begin so trailing document prose does not pollute answer keys
    break;
  }

  if (current) {
    rawEntries.push(current);
  }

  const entries: Array<{ num: number; labels: ExtractedOptionLabel[] }> = [];
  for (const item of rawEntries) {
    if (item.tokens.length === 0) continue;
    const toks = [...item.tokens];
    const hasExplicitUpper = toks.some((t) => t.isExplicitUpper);
    // In OS TEAM two-column PDFs, a Wingdings column bullet often OCRs as trailing lowercase "b"
    // right after uppercase answer sequences ("07 A B C D b 02", "09 Dd A C b 10"), whereas "01 b 07" means B.
    if (hasExplicitUpper && toks.length >= 2 && toks[toks.length - 1]?.isLoneLowerB) {
      toks.pop();
    }
    const labelSet = new Set(toks.map((t) => t.letter));
    const labels = VALID_LABELS.filter((lbl) => labelSet.has(lbl));
    if (labels.length > 0) {
      entries.push({ num: item.num, labels });
    }
  }

  const unnumberedLabels =
    entries.length === 0 ? parseAnswerLabelsFromFragment(cleaned) : [];

  return { entries, unnumberedLabels };
}

function isLikelySectionHeading(line: string): string | null {
  if (!line || line.length > 110) return null;
  if (parseAnswerKeySectionHeader(line).isHeader) return null;
  if (/^\d{1,3}\s*[:.\-–—)]/.test(line)) return null;
  if (/^[A-E]\s*[.)\-–—:]\s+/i.test(line)) return null;
  if (/^[A-E][.)\-–—:](?=[A-ZÀ-ÖØ-Ý\u0600-\u06FF])/.test(line)) return null;

  const mdHeading = line.match(/^#{1,4}\s+(.+)$/);
  if (mdHeading?.[1]) return mdHeading[1].trim();

  const chapMatch = line.match(
    /^(?:Chapitre|Partie|Th[eè]me|Module|Section|Unit[eé]|Cours|TD|S[eé]rie)\s*(?:[IVX\d]+)?\s*[:\-–—.]\s*(.+)$/i
  );
  if (chapMatch?.[1]) return chapMatch[1].trim();

  const romanMatch = line.match(/^(?:[IVX]{1,5})\s*[-–—.):]\s*([A-ZÀ-ÖØ-Ý\u0600-\u06FF].{2,80})$/);
  if (romanMatch?.[1]) return romanMatch[1].trim();

  const bulletHeading = line.match(
    /^(?:\d{1,3}\s+)?[•▪▫▸►❖➢\-–—*]\s*([A-ZÀ-ÖØ-Ý\u0600-\u06FF][A-Za-zÀ-ÖØ-öø-ÿ\u0600-\u06FF0-9\s'’\-(),/]{2,85}?)\s*:?\s*$/
  );
  if (
    bulletHeading?.[1] &&
    !/^(?:Question|QCM|QCS|R[eé]ponse|R[eé]p|Corrig[eé]|Correction|Explication|Bonne)\b/i.test(
      bulletHeading[1]
    )
  ) {
    return bulletHeading[1].trim();
  }

  if (
    /^[A-ZÀ-ÖØ-Ý\u0600-\u06FF][A-Za-zÀ-ÖØ-öø-ÿ\u0600-\u06FF0-9\s'’\-()]{3,75}$/.test(line) &&
    !/[?!.;]$/.test(line) &&
    !/^(?:Question|QCM|QCS|R[eé]ponse|R[eé]p|Corrig[eé]|Correction|Explication|Bonne)\b/i.test(
      line
    )
  ) {
    return line;
  }

  return null;
}

const TD_IMPERATIVE_OPTION_RE =
  /^(?:calculer|d[eé]terminer|tracer|justifier|expliquer|donner\s+(?:la|les|le|un|une)|d[eé]duire|montrer\s+que|d[eé]montrer|sch[eé]matiser|interpr[eé]ter|commenter|comparer|citer|nommer|identifier|r[eé]diger|proposer\s+un\s+m[eé]canisme|[eé]crire\s+l['’]?[eé]quation)\b/i;

const LECTURE_NOISE_STEM_RE =
  /(?:\bexercice\s*n?°?\s*\d+\b|^(?:cours|polycopi[eé]|r[eé]sum[eé]\s+du\s+cours|td\s*n?°?\s*\d+|travaux\s+dirig[eé]s)\s*[:\-–—]|^(?:I{1,3}|IV|V)\.\s)/i;

const SWALLOWED_ANSWER_KEY_IN_OPTION_RE =
  /(?:\bR\s*:|\b(?:R[eé]ponses?|Corrig[eé]s?)\s*:)\s*(?:0?\d{1,2}\s+[A-Ea-e•▪▫]|[A-Ea-e](?:\s*,\s*[A-Ea-e])+)/;

function stripDiacriticsLower(value: string): string {
  return repairUtf8Mojibake(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const OPEN_ENDED_GENETIC_TD_PROMPT_RE =
  /(?:\bquestion\s*n\s*[°o]\s*\d*\b|\bquestion\s*n°|\ba\s+l['’]?aide\s+du\s+code\s+genetique\b|\bjustifier\s+cette\s+affirmation\b)/i;

export function isSolutionTdSourceTitle(title: string | null | undefined): boolean {
  const norm = stripDiacriticsLower(title ?? '').trim();
  if (!norm) return false;
  if (/\b(?:qcm|qcs)\b/i.test(norm)) return false;
  return /^(?:\d+\s*[-_.]?\s*)?solution[\s_-]+td\b/i.test(norm);
}

export function hasOpenEndedGeneticTdCue(q: {
  stem: string;
  options: ReadonlyArray<{ label: string; optionText: string; isCorrect?: boolean }>;
  sourceQuestionRef?: string | null;
  sourceTitle?: string | null;
  explanation?: string | null;
}): boolean {
  const hasVerifiedKey =
    q.options.some((o) => Boolean(o.isCorrect)) &&
    !(q.explanation ?? '').includes('[answer_key_needs_verification]');
  if (hasVerifiedKey) {
    return false;
  }

  if (isSolutionTdSourceTitle(q.sourceTitle) || isSolutionTdSourceTitle(q.sourceQuestionRef)) {
    return true;
  }

  const normStem = stripDiacriticsLower(q.stem);
  if (/^\s*(?:\d+\s*[-_.]?\s*)?solution\s+td\b/i.test(normStem) && !/\b(?:qcm|qcs)\b/i.test(normStem)) {
    return true;
  }
  if (OPEN_ENDED_GENETIC_TD_PROMPT_RE.test(normStem)) {
    return true;
  }

  for (const opt of q.options) {
    const normOpt = stripDiacriticsLower(opt.optionText);
    if (OPEN_ENDED_GENETIC_TD_PROMPT_RE.test(normOpt)) {
      return true;
    }
  }

  return false;
}

export function isValidCleanQcmQuestion(q: {
  stem: string;
  options: ReadonlyArray<{ label: string; optionText: string; isCorrect?: boolean }>;
  sourceQuestionRef?: string | null;
  sourceTitle?: string | null;
  explanation?: string | null;
}): { valid: boolean; reason?: string } {
  const stem = q.stem.trim();
  if (stem.length < 8) {
    return { valid: false, reason: 'stem_too_short' };
  }
  if (stem.length > 650) {
    return { valid: false, reason: 'stem_too_long' };
  }
  if (hasUtf8Mojibake(stem) || (q.sourceQuestionRef && hasUtf8Mojibake(q.sourceQuestionRef))) {
    return { valid: false, reason: 'mojibake' };
  }
  if (LECTURE_NOISE_STEM_RE.test(stem)) {
    return { valid: false, reason: 'lecture_or_td_exercise_noise' };
  }
  if (hasOpenEndedGeneticTdCue(q)) {
    return { valid: false, reason: 'open_ended_genetic_td_false_positive' };
  }
  if (stem.split(/[.!?]\s+/).length >= 6 && stem.length > 420) {
    return { valid: false, reason: 'multi_paragraph_lecture_dump' };
  }

  if (q.options.length < 3 || q.options.length > 5) {
    return { valid: false, reason: 'invalid_option_count' };
  }

  const labelSet = new Set(q.options.map((o) => o.label.toUpperCase()));
  if (!labelSet.has('A') || !labelSet.has('B') || !labelSet.has('C')) {
    return { valid: false, reason: 'missing_required_abc_options' };
  }

  let imperativeOptionCount = 0;
  for (const opt of q.options) {
    const optText = opt.optionText.trim();
    if (!optText || optText.length > 420) {
      return { valid: false, reason: 'invalid_option_length' };
    }
    if (hasUtf8Mojibake(optText)) {
      return { valid: false, reason: 'mojibake' };
    }
    if (/\b(?:exercice\s*n?°?\s*\d+|chapitre\s+[ivx\d]+)\b/i.test(optText)) {
      return { valid: false, reason: 'option_contains_exercise_or_chapter_dump' };
    }
    if (SWALLOWED_ANSWER_KEY_IN_OPTION_RE.test(optText)) {
      return { valid: false, reason: 'option_contains_swallowed_answer_key' };
    }
    if (TD_IMPERATIVE_OPTION_RE.test(optText)) {
      imperativeOptionCount += 1;
    }
  }

  if (imperativeOptionCount >= 2) {
    return { valid: false, reason: 'open_ended_td_imperatives' };
  }

  return { valid: true };
}

function lookaheadImmediateOptionA(lines: string[], startIndex: number): boolean {
  for (let k = startIndex; k < Math.min(lines.length, startIndex + 3); k += 1) {
    const probe = lines[k] ?? '';
    if (!probe) continue;
    const inlineOpts = extractInlineOptionsFromLine(probe);
    return Boolean(inlineOpts?.some((o) => o.label === 'A'));
  }
  return false;
}

function lookaheadUpcomingQuestionOptions(
  lines: string[],
  startIndex: number,
  options?: { allowLeadingQuestionLine?: boolean }
): boolean {
  const seenLabels = new Set<string>();
  let skippedLeadingQuestion = false;
  for (let k = startIndex; k < Math.min(lines.length, startIndex + 16); k += 1) {
    const probe = lines[k] ?? '';
    if (!probe) continue;
    const groupSplit = splitLineAtGroupAnswerMarker(probe);
    const effectiveProbe = groupSplit ? groupSplit.beforeMarker : probe;
    const inlineOpts = effectiveProbe ? extractInlineOptionsFromLine(effectiveProbe) : null;
    if (inlineOpts) {
      for (const opt of inlineOpts) seenLabels.add(opt.label);
      if (seenLabels.has('A') && seenLabels.has('B') && seenLabels.has('C')) {
        return true;
      }
      if (groupSplit) break;
      continue;
    }
    if (groupSplit) break;
    if (/^(?:Q(?:CM|CS)?\s*N?°?\s*\d+|\d{1,3}\s*[.)\-])/.test(probe) && seenLabels.size === 0) {
      if (options?.allowLeadingQuestionLine && !skippedLeadingQuestion) {
        skippedLeadingQuestion = true;
        continue;
      }
      // Another numbered item before any option A..C means this was a lecture outline, not a QCM
      return false;
    }
    if (parseAnswerKeySectionHeader(probe).isHeader) {
      break;
    }
  }
  return seenLabels.has('A') && seenLabels.has('B') && seenLabels.has('C');
}

function lookaheadUpcomingAnswerKeyLines(lines: string[], startIndex: number): boolean {
  let checked = 0;
  for (let k = startIndex; k < Math.min(lines.length, startIndex + 6); k += 1) {
    const probe = lines[k] ?? '';
    if (!probe) continue;
    checked += 1;
    if (parseEndOfDocAnswerKeyLine(probe).length > 0) return true;
    if (/^(?:Question|QCM|QCS|Q)\s*N?°?\s*\d+/i.test(probe)) {
      const m = probe.match(/[:\-–—.)]\s*([A-Ea-e,\s;[\]()]+)$/);
      if (m && parseAnswerLabelsFromFragment(m[1] ?? '').length > 0) return true;
    }
    if (checked >= 3) break;
  }
  return false;
}

export function extractQuestionsFromDocumentText(params: {
  text: string;
  filename: string;
  defaultLanguage?: 'fr' | 'ar';
}): {
  questions: ExtractedQuestionCandidate[];
  detectedAnswerKeyEntries: number;
} {
  const defaultLanguage = params.defaultLanguage ?? 'fr';
  const cleanedFilename = repairUtf8Mojibake(params.filename);
  const cleanedLines = repairUtf8Mojibake(params.text)
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((raw) => cleanLine(raw))
    .filter((line) => line.length > 0 && !isDocumentNoiseFooterLine(line));

  // Pass 1: collect mid-section and end-of-document answer-key mappings scoped by topic + global fallback
  const scopedAnswerKeys = new Map<string, Map<number, ExtractedOptionLabel[]>>();
  const globalAnswerKeys = new Map<number, ExtractedOptionLabel[]>();
  const globalCollisions = new Set<number>();

  const recordAnswerKey = (topicKey: string, num: number, labels: ExtractedOptionLabel[]) => {
    const bucketKey = topicKey || '__global__';
    let topicMap = scopedAnswerKeys.get(bucketKey);
    if (!topicMap) {
      topicMap = new Map();
      scopedAnswerKeys.set(bucketKey, topicMap);
    }
    if (!topicMap.has(num)) {
      topicMap.set(num, labels);
    }

    if (!globalAnswerKeys.has(num)) {
      globalAnswerKeys.set(num, labels);
    } else {
      globalCollisions.add(num);
    }
  };

  let inAnswerKeySection = false;
  let lastQuestionTopicKey = '';
  let currentAnswerKeyTopicKey = '';

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const line = cleanedLines[i] ?? '';
    const keyHeader = parseAnswerKeySectionHeader(line);
    if (keyHeader.isHeader) {
      inAnswerKeySection = true;
      currentAnswerKeyTopicKey = keyHeader.topicHint
        ? canonicalTopicKey(keyHeader.topicHint)
        : lastQuestionTopicKey;
      continue;
    }

    if (inAnswerKeySection) {
      // Check if we transitioned into a new chapter of questions after a mid-document correction block
      if (
        (/^(?:QCM|QCS|Question|السؤال)\s*N?°?\s*\d*/i.test(line) ||
          /^\d{1,3}\s*[.)-]\s+.{6,}/.test(line)) &&
        lookaheadUpcomingQuestionOptions(cleanedLines, i + 1)
      ) {
        inAnswerKeySection = false;
        continue;
      }

      const pairs = parseEndOfDocAnswerKeyLine(line);
      if (pairs.length > 0) {
        for (const pair of pairs) {
          recordAnswerKey(currentAnswerKeyTopicKey, pair.num, pair.labels);
        }
        continue;
      }

      const qLineMatch = line.match(
        /^(?:Question|QCM|QCS|Q)\s*N?°?\s*(\d{1,3})\s*[:\-–—.)]?\s*(.+)$/i
      );
      if (qLineMatch) {
        const num = Number(qLineMatch[1]);
        const labels = parseAnswerLabelsFromFragment(qLineMatch[2] ?? '');
        if (Number.isInteger(num) && num >= 1 && num <= 500 && labels.length > 0) {
          recordAnswerKey(currentAnswerKeyTopicKey, num, labels);
          continue;
        }
      }

      const subHeading = isLikelySectionHeading(line);
      if (subHeading) {
        const subKey = canonicalTopicKey(subHeading);
        if (lookaheadUpcomingAnswerKeyLines(cleanedLines, i + 1)) {
          currentAnswerKeyTopicKey = subKey;
          continue;
        }
        if (lookaheadUpcomingQuestionOptions(cleanedLines, i + 1, { allowLeadingQuestionLine: true })) {
          inAnswerKeySection = false;
          lastQuestionTopicKey = subKey;
          continue;
        }
      }
    } else {
      const heading = isLikelySectionHeading(line);
      if (heading) {
        lastQuestionTopicKey = canonicalTopicKey(heading);
      }
    }
  }

  // Pass 2: parse question blocks across ALL sections (skipping mid-doc correction blocks without aborting!)
  interface WorkingQuestion {
    questionNumber: number | null;
    sectionHeading: string | null;
    explicitType: ExtractedQuestionType | null;
    stemLines: string[];
    optionsMap: Map<ExtractedOptionLabel, { text: string; markedCorrect: boolean }>;
    lastOptionLabel: ExtractedOptionLabel | null;
    inlineCorrectLabels: ExtractedOptionLabel[];
    explanationLines: string[];
  }

  const workingList: WorkingQuestion[] = [];
  let currentGroupQuestions: WorkingQuestion[] = [];
  let currentHeading: string | null = null;
  let active: WorkingQuestion | null = null;
  let inAnswerKeySkip = false;
  let inGroupAnswerKeyCapture = false;
  let groupAnswerKeyBuffer: string[] = [];
  let groupAnswerKeyEntriesCount = 0;

  const flushActive = () => {
    if (!active) return;
    if (active.optionsMap.size >= 3 && active.stemLines.join(' ').trim().length >= 8) {
      workingList.push(active);
      currentGroupQuestions.push(active);
    }
    active = null;
  };

  const applyGroupAnswerKeyBuffer = () => {
    if (groupAnswerKeyBuffer.length === 0) {
      inGroupAnswerKeyCapture = false;
      return;
    }
    const rawBlock = groupAnswerKeyBuffer.join(' ').trim();
    groupAnswerKeyBuffer = [];
    inGroupAnswerKeyCapture = false;

    if (!rawBlock || currentGroupQuestions.length === 0) {
      currentGroupQuestions = [];
      return;
    }

    const parsed = parseCompactGroupAnswerKeyBlock(rawBlock);
    if (parsed.entries.length > 0) {
      groupAnswerKeyEntriesCount += parsed.entries.length;
      const byNum = new Map<number, WorkingQuestion[]>();
      const numberedGroupNums: number[] = [];
      for (const q of currentGroupQuestions) {
        if (q.questionNumber !== null) {
          numberedGroupNums.push(q.questionNumber);
          const list = byNum.get(q.questionNumber) ?? [];
          list.push(q);
          byNum.set(q.questionNumber, list);
        }
      }
      const maxEntryNum = parsed.entries.reduce((acc, e) => Math.max(acc, e.num), 0);
      const minGroupNum =
        numberedGroupNums.length > 0 ? Math.min(...numberedGroupNums) : Number.POSITIVE_INFINITY;
      const allowPositionalFallback =
        numberedGroupNums.length === 0 || minGroupNum > maxEntryNum;

      for (const entry of parsed.entries) {
        const directMatches = byNum.get(entry.num);
        if (directMatches && directMatches.length > 0) {
          for (const targetQ of directMatches) {
            targetQ.inlineCorrectLabels.push(...entry.labels);
          }
          continue;
        }
        if (
          allowPositionalFallback &&
          entry.num >= 1 &&
          entry.num <= currentGroupQuestions.length
        ) {
          const fallbackQ = currentGroupQuestions[entry.num - 1];
          if (fallbackQ) {
            fallbackQ.inlineCorrectLabels.push(...entry.labels);
          }
        }
      }
    } else if (parsed.unnumberedLabels.length > 0) {
      groupAnswerKeyEntriesCount += 1;
      const lastQ = currentGroupQuestions[currentGroupQuestions.length - 1];
      if (lastQ) {
        lastQ.inlineCorrectLabels.push(...parsed.unnumberedLabels);
      }
    }

    currentGroupQuestions = [];
  };

  const applyOptionsFragmentToActive = (fragment: string): boolean => {
    if (!active || !fragment.trim()) return false;
    const inlineOpts = extractInlineOptionsFromLine(fragment);
    if (inlineOpts) {
      for (const opt of inlineOpts) {
        const cleanedOpt = stripCorrectMarkerFromOptionText(opt.rawText);
        if (cleanedOpt.text) {
          active.optionsMap.set(opt.label, {
            text: cleanedOpt.text,
            markedCorrect: opt.leadingMarkedCorrect || cleanedOpt.markedCorrect,
          });
          active.lastOptionLabel = opt.label;
        }
      }
      return true;
    }
    if (active.lastOptionLabel && active.optionsMap.size > 0) {
      const prevOpt = active.optionsMap.get(active.lastOptionLabel);
      if (prevOpt) {
        const cleanedCont = stripCorrectMarkerFromOptionText(fragment);
        if (cleanedCont.text) {
          active.optionsMap.set(active.lastOptionLabel, {
            text: `${prevOpt.text} ${cleanedCont.text}`.trim(),
            markedCorrect: prevOpt.markedCorrect || cleanedCont.markedCorrect,
          });
          return true;
        }
      }
    }
    return false;
  };

  for (let i = 0; i < cleanedLines.length; i += 1) {
    const line = cleanedLines[i] ?? '';

    if (inGroupAnswerKeyCapture) {
      const keyHeaderCheck = parseAnswerKeySectionHeader(line);
      const startsExplicitQ =
        /^(?:QCM|QCS|Question|السؤال)\s*N?°?\s*\d*/i.test(line) &&
        lookaheadUpcomingQuestionOptions(cleanedLines, i + 1);
      const startsNumberedQ =
        /^\d{1,3}(?:\s*[.)\-–—]\s+|\s*[.)](?=[A-ZÀ-ÖØ-Ý\u0600-\u06FF]))/.test(line) &&
        lookaheadUpcomingQuestionOptions(cleanedLines, i + 1);

      if (keyHeaderCheck.isHeader || startsExplicitQ || startsNumberedQ) {
        applyGroupAnswerKeyBuffer();
      } else {
        const embedded = extractEmbeddedBulletHeading(line);
        if (embedded.heading && !embedded.beforeHeading) {
          applyGroupAnswerKeyBuffer();
          currentHeading = embedded.heading;
          currentGroupQuestions = [];
          continue;
        }

        const headingCheck =
          !embedded.heading && !lookaheadImmediateOptionA(cleanedLines, i + 1)
            ? isLikelySectionHeading(line)
            : null;
        if (headingCheck) {
          applyGroupAnswerKeyBuffer();
          currentHeading = headingCheck;
          currentGroupQuestions = [];
          continue;
        }

        const sliceToCheck = embedded.heading ? embedded.beforeHeading : line;
        const looksLikeKeyFragment = isPureCompactAnswerKeyFragment(sliceToCheck);

        if (looksLikeKeyFragment) {
          if (sliceToCheck) groupAnswerKeyBuffer.push(sliceToCheck);
          if (embedded.heading) {
            applyGroupAnswerKeyBuffer();
            currentHeading = embedded.heading;
            currentGroupQuestions = [];
          }
          continue;
        }

        // Otherwise end capture cleanly before falling through to regular line parsing
        applyGroupAnswerKeyBuffer();
      }
    }

    const keyHeader = parseAnswerKeySectionHeader(line);
    if (keyHeader.isHeader) {
      flushActive();
      applyGroupAnswerKeyBuffer();
      inAnswerKeySkip = true;
      continue;
    }

    if (inAnswerKeySkip) {
      const isPairLine = parseEndOfDocAnswerKeyLine(line).length > 0;
      if (isPairLine) continue;

      const subHeading = isLikelySectionHeading(line);
      if (subHeading) {
        if (lookaheadUpcomingAnswerKeyLines(cleanedLines, i + 1)) {
          continue;
        }
        if (lookaheadUpcomingQuestionOptions(cleanedLines, i + 1, { allowLeadingQuestionLine: true })) {
          inAnswerKeySkip = false;
          currentHeading = subHeading;
          currentGroupQuestions = [];
          continue;
        }
      }

      const startsQuestionAfterCorrection =
        (/^(?:QCM|QCS|Question|السؤال)\s*N?°?\s*\d*/i.test(line) ||
          /^\d{1,3}\s*[.)-]\s+.{6,}/.test(line)) &&
        lookaheadUpcomingQuestionOptions(cleanedLines, i + 1);

      if (!startsQuestionAfterCorrection) {
        continue;
      }
      inAnswerKeySkip = false;
    }

    // Check explicit Question start ("QCM 1 :", "QCS 2.", "Question 3 :", "Q4)", "السؤال 1:")
    const explicitQMatch = line.match(
      /^(QCM|QCS|Question|Q|السؤال)\s*N?°?\s*(\d{1,3})?\s*[:.\-–—)]*\s*(.*)$/i
    );
    if (explicitQMatch) {
      const marker = (explicitQMatch[1] ?? '').toUpperCase();
      const num = explicitQMatch[2] ? Number(explicitQMatch[2]) : null;
      const remainder = (explicitQMatch[3] ?? '').trim();
      if ((remainder.length > 0 || num !== null) && lookaheadUpcomingQuestionOptions(cleanedLines, i + 1)) {
        flushActive();
        active = {
          questionNumber: num,
          sectionHeading: currentHeading,
          explicitType: marker === 'QCS' ? 'QCS' : marker === 'QCM' ? 'QCM' : null,
          stemLines: remainder ? [remainder] : [],
          optionsMap: new Map(),
          lastOptionLabel: null,
          inlineCorrectLabels: [],
          explanationLines: [],
        };
        continue;
      }
    }

    // Check numbered stem "1. Quel est..." or "1) Quel est..." (require >= 3 upcoming options A, B, C)
    const numberedMatch = line.match(
      /^(\d{1,3})(?:\s*[.)\-–—]\s+|\s*[.)](?=[A-ZÀ-ÖØ-Ý\u0600-\u06FF]))(.+)$/
    );
    if (numberedMatch) {
      const num = Number(numberedMatch[1]);
      const rest = (numberedMatch[2] ?? '').trim();
      const canStartNew =
        !active ||
        active.optionsMap.size >= 3 ||
        (active.optionsMap.size === 0 && active.stemLines.length > 0);
      if (canStartNew && Number.isInteger(num) && num >= 1 && num <= 500 && rest.length >= 6) {
        if (lookaheadUpcomingQuestionOptions(cleanedLines, i + 1)) {
          flushActive();
          const explicitType: ExtractedQuestionType | null = /\bQCS\b/i.test(rest)
            ? 'QCS'
            : /\bQCM\b/i.test(rest)
              ? 'QCM'
              : null;
          active = {
            questionNumber: num,
            sectionHeading: currentHeading,
            explicitType,
            stemLines: [rest],
            optionsMap: new Map(),
            lastOptionLabel: null,
            inlineCorrectLabels: [],
            explanationLines: [],
          };
          continue;
        }
      }
    }

    if (active) {
      // Check for R : / two-column group answer-key marker (inline at end of Option E or standalone after options)
      if (active.optionsMap.size >= 3 || splitLineAtGroupAnswerMarker(line)?.beforeMarker) {
        const groupSplit = splitLineAtGroupAnswerMarker(line);
        if (groupSplit) {
          let hasFollowupKeys = Boolean(groupSplit.afterMarker);
          if (!hasFollowupKeys) {
            for (let k = i + 1; k < Math.min(cleanedLines.length, i + 4); k += 1) {
              const probe = cleanedLines[k] ?? '';
              if (!probe) continue;
              const p = parseCompactGroupAnswerKeyBlock(probe);
              hasFollowupKeys = p.entries.length > 0 || p.unnumberedLabels.length > 0;
              break;
            }
          }

          if (hasFollowupKeys) {
            if (groupSplit.beforeMarker) {
              applyOptionsFragmentToActive(groupSplit.beforeMarker);
            }
            if (active.optionsMap.size >= 3) {
              flushActive();
              const embedded = extractEmbeddedBulletHeading(groupSplit.afterMarker);
              const keyPart = embedded.heading ? embedded.beforeHeading : groupSplit.afterMarker;
              if (keyPart) {
                groupAnswerKeyBuffer.push(keyPart);
              }
              if (embedded.heading) {
                applyGroupAnswerKeyBuffer();
                currentHeading = embedded.heading;
                currentGroupQuestions = [];
              } else {
                inGroupAnswerKeyCapture = true;
              }
              continue;
            }
          }
        }
      }

      // Inline answer line: "Réponse : [A, C]", "Rép. : B", "Corrigé : A - D", "Bonne(s) réponse(s) : ..."
      const inlineAnsMatch = line.match(
        /^(?:Bonne\(?s\)?\s+r[eé]ponse\(?s\)?|R[eé]ponse\(?s\)?(?:\s+juste\(?s\)?|\s+correcte\(?s\)?)?|R[eé]p\.?(?:onse)?|Corrig[eé]|Correction|Cl[eé]|Answer|الإجابة(?:\s+الصحيحة)?|الجواب)\s*[:=\-–—]\s*(.+)$/i
      );
      if (inlineAnsMatch) {
        const labels = parseAnswerLabelsFromFragment(inlineAnsMatch[1] ?? '');
        if (labels.length > 0) {
          active.inlineCorrectLabels.push(...labels);
        }
        const afterDash = (inlineAnsMatch[1] ?? '').split(/(?:\(|—|-|:)\s*/).slice(1).join(' ').trim();
        if (afterDash.length > 10 && !/^[A-Ea-e,\s;[\]()]+$/.test(afterDash)) {
          active.explanationLines.push(afterDash);
        }
        active.lastOptionLabel = null;
        continue;
      }

      // Standalone bracketed/parenthesized answer key line right after options: "[A, C]" or "(A, B)"
      if (active.optionsMap.size >= 3) {
        const bracketKeyMatch = line.match(
          /^(?:\[\s*([A-Ea-eأاإبجده](?:\s*[,;/&\s+et\-–—]\s*[A-Ea-eأاإبجده]){0,4})\s*\]|\(\s*([A-Ea-eأاإبجده](?:\s*[,;/&\s+et\-–—]\s*[A-Ea-eأاإبجده]){0,4})\s*\))$/i
        );
        if (bracketKeyMatch) {
          const labels = parseAnswerLabelsFromFragment(bracketKeyMatch[1] ?? bracketKeyMatch[2] ?? '');
          if (labels.length > 0) {
            active.inlineCorrectLabels.push(...labels);
            active.lastOptionLabel = null;
            continue;
          }
        }
      }

      const explMatch = line.match(
        /^(?:Explication|Justification|Commentaire|Remarque|التعليل|الشرح)\s*[:\-–—]\s*(.+)$/i
      );
      if (explMatch && explMatch[1]?.trim()) {
        active.explanationLines.push(explMatch[1].trim());
        active.lastOptionLabel = null;
        continue;
      }

      const inlineOpts = extractInlineOptionsFromLine(line);
      if (inlineOpts) {
        for (const opt of inlineOpts) {
          const cleanedOpt = stripCorrectMarkerFromOptionText(opt.rawText);
          if (cleanedOpt.text) {
            active.optionsMap.set(opt.label, {
              text: cleanedOpt.text,
              markedCorrect: opt.leadingMarkedCorrect || cleanedOpt.markedCorrect,
            });
            active.lastOptionLabel = opt.label;
          }
        }
        continue;
      }
    }

    if (!active && currentGroupQuestions.length > 0) {
      const standaloneGroupSplit = splitLineAtGroupAnswerMarker(line);
      if (standaloneGroupSplit && !standaloneGroupSplit.beforeMarker) {
        let hasFollowupKeys = Boolean(standaloneGroupSplit.afterMarker);
        if (!hasFollowupKeys) {
          for (let k = i + 1; k < Math.min(cleanedLines.length, i + 4); k += 1) {
            const probe = cleanedLines[k] ?? '';
            if (!probe) continue;
            const p = parseCompactGroupAnswerKeyBlock(probe);
            hasFollowupKeys = p.entries.length > 0 || p.unnumberedLabels.length > 0;
            break;
          }
        }
        if (hasFollowupKeys) {
          const embedded = extractEmbeddedBulletHeading(standaloneGroupSplit.afterMarker);
          const keyPart = embedded.heading
            ? embedded.beforeHeading
            : standaloneGroupSplit.afterMarker;
          if (keyPart) {
            groupAnswerKeyBuffer.push(keyPart);
          }
          if (embedded.heading) {
            applyGroupAnswerKeyBuffer();
            currentHeading = embedded.heading;
            currentGroupQuestions = [];
          } else {
            inGroupAnswerKeyCapture = true;
          }
          continue;
        }
      }
    }

    if (!active || active.optionsMap.size >= 3) {
      const heading = !lookaheadImmediateOptionA(cleanedLines, i + 1)
        ? isLikelySectionHeading(line)
        : null;
      if (heading) {
        flushActive();
        applyGroupAnswerKeyBuffer();
        currentHeading = heading;
        currentGroupQuestions = [];
        continue;
      }
    }

    if (active) {
      if (active.lastOptionLabel && active.optionsMap.size > 0) {
        const prevOpt = active.optionsMap.get(active.lastOptionLabel);
        if (prevOpt) {
          const cleanedCont = stripCorrectMarkerFromOptionText(line);
          active.optionsMap.set(active.lastOptionLabel, {
            text: `${prevOpt.text} ${cleanedCont.text}`.trim(),
            markedCorrect: prevOpt.markedCorrect || cleanedCont.markedCorrect,
          });
        }
      } else if (active.optionsMap.size === 0) {
        active.stemLines.push(line);
      }
    }
  }

  flushActive();
  applyGroupAnswerKeyBuffer();

  const resolveScopedEndKeyLabels = (
    sectionHeading: string | null,
    questionNumber: number | null
  ): ExtractedOptionLabel[] => {
    if (questionNumber === null) return [];
    const topicKey = canonicalTopicKey(sectionHeading);
    if (topicKey) {
      const exactMap = scopedAnswerKeys.get(topicKey);
      if (exactMap?.has(questionNumber)) {
        return exactMap.get(questionNumber) ?? [];
      }
      for (const [candidateTopic, candidateMap] of scopedAnswerKeys.entries()) {
        if (candidateTopic === '__global__' || !candidateTopic) continue;
        if (
          (candidateTopic.includes(topicKey) || topicKey.includes(candidateTopic)) &&
          candidateMap.has(questionNumber)
        ) {
          return candidateMap.get(questionNumber) ?? [];
        }
      }
    }
    if (!globalCollisions.has(questionNumber) || !topicKey) {
      return globalAnswerKeys.get(questionNumber) ?? [];
    }
    return [];
  };

  // Count how many times each questionNumber appears to prevent section-reset ref collisions
  const numberOccurrences = new Map<number, number>();
  for (const w of workingList) {
    if (w.questionNumber !== null) {
      numberOccurrences.set(w.questionNumber, (numberOccurrences.get(w.questionNumber) ?? 0) + 1);
    }
  }

  const questions: ExtractedQuestionCandidate[] = [];
  const baseSlug = cleanedFilename.replace(/\.[^.]+$/, '').slice(0, 72);
  let totalDetectedAnswerKeyEntries = groupAnswerKeyEntriesCount;
  for (const m of scopedAnswerKeys.values()) {
    totalDetectedAnswerKeyEntries += m.size;
  }

  workingList.forEach((w, idx) => {
    const stem = stripTrailingPageFooter(
      w.stemLines
        .join(' ')
        .replace(/^\s*(?:QCM|QCS)\s*\d*\s*[:.\-–—]?\s*/i, '')
        .replace(/\s+/g, ' ')
        .trim()
    );

    const sortedOptions: ExtractedQuestionOption[] = [];
    const markedLabels: ExtractedOptionLabel[] = [];
    for (const label of VALID_LABELS) {
      const entry = w.optionsMap.get(label);
      if (!entry || !entry.text) continue;
      const cleanedOptionText = stripTrailingOptionAnswerCue(entry.text).slice(0, 1000);
      if (!cleanedOptionText) continue;
      if (entry.markedCorrect) markedLabels.push(label);
      sortedOptions.push({
        label,
        optionText: cleanedOptionText,
        isCorrect: false,
      });
    }

    const qNum = w.questionNumber ?? idx + 1;
    const hasCollision =
      w.questionNumber !== null && (numberOccurrences.get(w.questionNumber) ?? 0) > 1;
    const sectionPrefix =
      hasCollision && w.sectionHeading
        ? `${canonicalTopicKey(w.sectionHeading).replace(/\s+/g, '-').slice(0, 24)}-`
        : hasCollision
          ? `S${idx + 1}-`
          : '';
    const sourceQuestionRef = `${baseSlug}#${sectionPrefix}Q${qNum}`.slice(0, 160);

    const existingLabelSet = new Set(sortedOptions.map((o) => o.label));
    const endKeyLabels = resolveScopedEndKeyLabels(w.sectionHeading, w.questionNumber);

    const combinedCorrectSet = new Set<ExtractedOptionLabel>();
    for (const lbl of w.inlineCorrectLabels) {
      if (existingLabelSet.has(lbl)) combinedCorrectSet.add(lbl);
    }
    for (const lbl of markedLabels) {
      if (existingLabelSet.has(lbl)) combinedCorrectSet.add(lbl);
    }
    if (w.inlineCorrectLabels.length === 0) {
      for (const lbl of endKeyLabels) {
        if (existingLabelSet.has(lbl)) combinedCorrectSet.add(lbl);
      }
    }

    const correctLabels = VALID_LABELS.filter((lbl) => combinedCorrectSet.has(lbl));
    const answerKeyNeedsVerification = correctLabels.length === 0;

    const finalizedOptions = sortedOptions.map((o) => ({
      ...o,
      isCorrect: combinedCorrectSet.has(o.label),
    }));

    const baseExplanation = w.explanationLines.join(' ').trim();
    const explanation = answerKeyNeedsVerification
      ? baseExplanation
        ? `[answer_key_needs_verification] ${baseExplanation}`
        : '[answer_key_needs_verification] Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes propositions avant publication.'
      : baseExplanation;

    const validation = isValidCleanQcmQuestion({
      stem,
      options: finalizedOptions,
      sourceQuestionRef,
      sourceTitle: cleanedFilename,
      explanation,
    });
    if (!validation.valid) {
      return;
    }

    const stemSaysQcs =
      w.explicitType === 'QCS' ||
      /\b(?:QCS|choix\s+simple|une\s+seule\s+r[eé]ponse|r[eé]ponse\s+unique)\b/i.test(stem);
    const stemSaysQcm =
      w.explicitType === 'QCM' ||
      /\b(?:QCM|choix\s+multiples?|plusieurs\s+r[eé]ponses)\b/i.test(stem);

    let questionType: ExtractedQuestionType;
    if (correctLabels.length > 1) {
      questionType = 'QCM';
    } else if (stemSaysQcs && !stemSaysQcm) {
      questionType = 'QCS';
    } else if (stemSaysQcm) {
      questionType = 'QCM';
    } else if (correctLabels.length === 1) {
      questionType = 'QCS';
    } else {
      questionType = 'QCM';
    }

    const scoringMode: ExtractedScoringMode = questionType === 'QCS' ? 'strict' : 'partial';

    const lang = detectLanguage(
      `${stem} ${finalizedOptions.map((o) => o.optionText).join(' ')}`,
      defaultLanguage
    );

    questions.push({
      questionNumber: w.questionNumber,
      sectionHeading: w.sectionHeading,
      questionType,
      scoringMode,
      language: lang,
      stem: stem.slice(0, 4000),
      options: finalizedOptions,
      correctLabels,
      answerKeyNeedsVerification,
      explanation: explanation.slice(0, 4000),
      sourceQuestionRef,
    });
  });

  return {
    questions,
    detectedAnswerKeyEntries: totalDetectedAnswerKeyEntries,
  };
}

// ============================================================================
// DEDICATED QROC EXTRACTION ENGINE (PHASE 9.1)
// ============================================================================

const QROC_EXPLICIT_ANSWER_MARKER_RE =
  /^(?:R[eé]ponse(?:\s+attendue|\s+type)?|R[eé]p|Corrig[eé](?:[\s-]+type)?|Correction(?:\s+type)?|Solution|[EÉ]l[eé]ments?\s+de\s+r[eé]ponse|Bar[eè]me(?:\s*\([^)]{1,24}\))?|الإجابة|الجواب)\s*[:\-–—]\s*(.*)$/i;

const QROC_PROSE_R_MARKER_RE = /^R\s*[:\-–—]\s*(.+)$/;

const QROC_EXPLANATION_MARKER_RE =
  /^(?:Justification|Explication|Remarque|Commentaire|Note|التعليل|الشرح)\s*[:\-–—]\s*(.*)$/i;

const QROC_KEYWORDS_MARKER_RE =
  /^(?:Mots[- ]cl[eé]s?|Points?\s+cl[eé]s?|Keywords?|الكلمات\s+المفتاحية)\s*[:\-–—]\s*(.+)$/i;

const QROC_ANSWER_SECTION_HEADER_RE =
  /^(?:[IVX\d]+\s*[.)\-–—:]?\s*)?(?:CORRIG[EÉ](?:[\s-]+TYPE)?|SOLUTIONS?(?:\s+DU\s+TD)?|CORRECTION(?:\s+TYPE)?|[EÉ]L[EÉ]MENTS?\s+DE\s+R[EÉ]PONSE|R[EÉ]PONSES?(?:\s+ATTENDUES?|\s+TYPES?)?|BAR[EÈ]ME(?:\s+DE\s+CORRECTION)?|GRILLE\s+DE\s+CORRECTION|الإجابات|الحلول)(?:\s+(?:DE\s+L['’]?|DU\s+|DES\s+)?(?:(?:EXERCICE|PROBL[EÈ]ME|EXO)\s*(?:N\s*[°o]\s*)?(\d{1,3}|[IVX]{1,6}))|\s*\(\s*(?:EXERCICE|PROBL[EÈ]ME|EXO)\s*(?:N\s*[°o]\s*)?(\d{1,3}|[IVX]{1,6})\s*\))?\s*[:\-–—]?\s*(.*)$/i;

const QROC_EXERCISE_HEADER_RE =
  /^(?:Exercice|Probl[eè]me|Exo)\s*(?:n\s*[°o]\s*)?(\d{1,3}|[IVX]{1,6})(?:\s*\([^)]{1,30}\))?(?:\s*[:.\-–—)]\s*(.*)|\s+[-–—]\s*(.*)|\s+(.*)|$)/i;

const QROC_QUESTION_START_RE =
  /^(?:(?:Question|Quest\.?|QROC|Q|سؤال)\s*(?:n\s*[°o]\s*)?(\d{1,3})\s*(?:[:.\-–—)]|\s*[-–—])|(\d{1,3})\s*(?:[:.\-–—)]|\s*[-–—])(?=\s+\S|\s*[A-Za-zÀ-ÿ\u0370-\u03FF\u0600-\u06FF]))\s*(.+)$/i;

const QROC_UNNUMBERED_QUESTION_START_RE =
  /^(?:Question|QROC|سؤال)\s*[:\-–—]\s*(.+)$/i;

const QROC_LECTURE_SLIDE_NOISE_RE =
  /\b(?:conna[îi]tre\s+les\s+m[eé]canismes|objectifs?\s+p[eé]dagogiques?|objectifs?\s+du\s+cours|plan\s+du\s+cours|sommaire\s+du\s+cours|savoir\s+identifier|ma[îi]triser\s+les\s+notions|pr[eé]requis\s+du\s+cours|comp[eé]tences\s+vis[eé]es|chapitre\s+\d+\s*:?\s*objectifs?)\b/i;

const QROC_PROMPT_CUE_RE =
  /(?:[?؟]|\b(?:quel(?:le)?s?|pourquoi|comment|combien|qu['’]est[- ]ce|est[- ](?:il|elle)|sont[- ](?:ils|elles)|peut[- ]on|vrai\s+ou\s+faux|calcul(?:er|ez)|d[eé]termin(?:er|ez)|donn(?:er|ez)|cit(?:er|ez)|d[eé]cri(?:re|vez)|expliqu(?:er|ez)|justifi(?:er|ez)|d[eé]fin(?:ir|issez)|compl[eé]t(?:er|ez)|[eé]cri(?:re|vez)|compar(?:er|ez)|pr[eé]cis(?:er|ez)|identifi(?:er|ez)|indiqu(?:er|ez)|nomm(?:er|ez)|d[eé]dui(?:re|sez)|interpr[eé]t(?:er|ez)|class(?:er|ez)|sch[eé]matis(?:er|ez)|trac(?:er|ez)|[eé]quilibr(?:er|ez)|r[eé]sum(?:er|ez)|propos(?:er|ez)|analys(?:er|ez)|d[eé]montr(?:er|ez)|montr(?:er|ez)|trouv(?:er|ez)|discut(?:er|ez)|r[eé]pondr(?:e|ez)|soulign(?:er|ez)|entour(?:er|ez)|coch(?:er|ez)|v[eé]rifi(?:er|ez)|convert(?:ir|issez)|exprim(?:er|ez)|repr[eé]sent(?:er|ez)|formul(?:er|ez)|[eé]num[eé]r(?:er|ez)|list(?:er|ez)|classifi(?:er|ez)|caract[eé]ris(?:er|ez)|distingu(?:er|ez))\b|(?:ماذا|ما\s+هي|ما\s+هو|كيف|لماذا|أين|متى|كم|هل|اذكر|عرّف|عرف|اشرح|علل|احسب|استنتج|قارن|فسر|حدد|بيّن|وضح|صنف|سمّ))/i;

const QROC_CONTEXT_DEPENDENT_START_RE =
  /^(?:quelles?\s+sont\s+vos\s+conclusions|donne[zr]\s+(?:la\s+structure|le\s+nom|l['’][eé]quation|les\s+conclusions|les\s+r[eé]sultats)|calcul(?:er|ez)|d[eé]termin(?:er|ez)|d[eé]dui(?:re|sez)|en\s+d[eé]duire|expliqu(?:er|ez)|justifi(?:er|ez)|interpr[eé]t(?:er|ez)|compar(?:er|ez)|pr[eé]cis(?:er|ez)|identifi(?:er|ez)|indiqu(?:er|ez)|nomm(?:er|ez)|[eé]cri(?:re|vez)|cit(?:er|ez)|sont[- ]ils|sont[- ]elles|est[- ]il|est[- ]elle|peut[- ]on|quel(?:le)?s?\s+(?:est|sont)|pourquoi|comment|combien)\b/i;

const QROC_ANAPHORIC_REFERENCE_RE =
  /\b(?:ce\s+(?:glucide|sucre|compos[eé]|polym[eè]re|disaccharide|holoside|pentaholoside|oside|m[eé]lange|r[eé]actif|d[eé]riv[eé]|couple|syst[eè]me)|cette\s+(?:solution|mol[eé]cule|r[eé]action|cha[îi]ne|structure|hydrolyse|m[eé]thylation|oxydation|r[eé]duction)|ces\s+(?:oses|sucres|glucides|compos[eé]s|solutions|r[eé]sultats)|l['’]un\s+d['’]eux|du\s+m[eê]me\s+compos[eé])\b/i;

function parseExerciseOrdinal(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const trimmed = raw.trim().toUpperCase();
  if (/^\d{1,3}$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return n >= 1 && n <= 300 ? n : null;
  }
  const romanMap: Record<string, number> = {
    I: 1,
    V: 5,
    X: 10,
    L: 50,
    C: 100,
  };
  let total = 0;
  let prev = 0;
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const val = romanMap[trimmed[i] ?? ''] ?? 0;
    if (!val) return null;
    if (val < prev) total -= val;
    else {
      total += val;
      prev = val;
    }
  }
  return total >= 1 && total <= 50 ? total : null;
}

function parseQrocExerciseHeader(line: string): {
  exerciseNumber: number;
  label: string;
  introText: string;
} | null {
  const m = line.match(QROC_EXERCISE_HEADER_RE);
  if (!m) return null;
  const exerciseNumber = parseExerciseOrdinal(m[1]);
  if (exerciseNumber === null) return null;
  const introText = (m[2] ?? m[3] ?? m[4] ?? '').replace(/\s+/g, ' ').trim();
  // Guard against false matches like "Exercice 2024" or long prose that accidentally starts with "Exo ..."
  if (exerciseNumber >= 1900) return null;
  const keywordMatch = line.match(/^(Exercice|Probl[eè]me|Exo)/i);
  const keyword = keywordMatch?.[1] ?? 'Exercice';
  const normalizedLabel = /^Probl/i.test(keyword)
    ? `Problème ${exerciseNumber}`
    : `Exercice ${exerciseNumber}`;
  return {
    exerciseNumber,
    label: normalizedLabel,
    introText,
  };
}

function parseQrocAnswerSectionHeader(line: string): {
  isHeader: boolean;
  exerciseNumber: number | null;
  remainder: string;
} {
  const m = line.match(QROC_ANSWER_SECTION_HEADER_RE);
  if (!m) {
    return { isHeader: false, exerciseNumber: null, remainder: '' };
  }
  const remainder = (m[3] ?? '').trim();
  const exerciseNumber = parseExerciseOrdinal(m[1] ?? m[2]);
  // Reject prose sentences like "Correction des erreurs lors de la réplication de l'ADN..."
  if (remainder.length > 0 && !parseQrocExerciseHeader(remainder) && !parseQrocQuestionStart(remainder)) {
    return { isHeader: false, exerciseNumber: null, remainder: '' };
  }
  return {
    isHeader: true,
    exerciseNumber,
    remainder,
  };
}

export function capExerciseContext(raw: string, maxChars = 400): string {
  const normalized = raw.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= Math.floor(maxChars * 0.65) ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[,;:\s]+$/, '')}…`;
}

function shouldPrependExerciseContext(subStem: string, cappedContext: string): boolean {
  if (!cappedContext) return false;
  const normSub = subStem.replace(/\s+/g, ' ').trim();
  if (!normSub) return false;
  const probe = cappedContext.slice(0, Math.min(36, cappedContext.length)).toLowerCase();
  if (probe.length >= 12 && normSub.toLowerCase().includes(probe)) {
    return false;
  }
  if (normSub.length < 60) return true;
  if (/^[a-zàâäéèêëîïôöùûüç]/.test(normSub)) return true;
  if (QROC_CONTEXT_DEPENDENT_START_RE.test(normSub)) return true;
  if (QROC_ANAPHORIC_REFERENCE_RE.test(normSub)) return true;
  return false;
}

export function hasLectureSlideNoiseCue(stem: string): boolean {
  return QROC_LECTURE_SLIDE_NOISE_RE.test(stem);
}

export function hasQrocQuestionOrPromptCue(stem: string): boolean {
  return QROC_PROMPT_CUE_RE.test(stem);
}

/**
 * Pure detector for Phase 9.3 startup quarantine of `TD 2 Glucides 2025` QROC items
 * whose model answer (`Exercice 4`) collided onto `Exercice 1..3` stems via per-exercise `1., 2., 3.` numbering.
 */
export function isMismatchedTdGlucidesQroc(params: {
  questionType: string;
  status: string;
  stem: string;
  modelAnswer: string | null | undefined;
  sourceTitle?: string | null;
  sourceQuestionRef?: string | null;
  explanation?: string | null;
}): boolean {
  if (params.questionType !== 'QROC' || params.status !== 'published') {
    return false;
  }
  const sourceContext = stripDiacriticsLower(
    `${params.sourceTitle ?? ''} ${params.sourceQuestionRef ?? ''} ${params.explanation ?? ''}`
  );
  const isTdGlucidesSource = /\btd\b[^.\n]{0,30}\bglucides?\b|\bglucides?\b[^.\n]{0,30}\b2025\b/.test(
    sourceContext
  );
  if (!isTdGlucidesSource) {
    return false;
  }

  const normAnswer = stripDiacriticsLower(params.modelAnswer ?? '').replace(/[’`]/g, "'");
  const normStem = stripDiacriticsLower(params.stem ?? '').replace(/[’`]/g, "'");

  const hasCollidedPentaholosideAnswer =
    normAnswer.includes('ce glucide est-il reducteur') ||
    normAnswer.includes('conclusions sur la structure des aldoses');

  const hasPolarimetryOrStructureStem =
    normStem.includes("calculer l'angle") ||
    normStem.includes('sont-ils optiquement actifs') ||
    normStem.includes('polysaccharide') ||
    normStem.includes('donnez le nom et la structure');

  return hasCollidedPentaholosideAnswer && hasPolarimetryOrStructureStem;
}

const QROC_STOP_WORDS = new Set([
  ...STOP_WORDS,
  'donc',
  'car',
  'mais',
  'puis',
  'elle',
  'elles',
  'il',
  'ils',
  'nous',
  'vous',
  'qui',
  'que',
  'quoi',
  'dont',
  'cette',
  'ces',
  'cet',
  'sont',
  'etre',
  'avoir',
  'fait',
  'entre',
  'vers',
  'sous',
  'tout',
  'tous',
  'toute',
  'toutes',
  'plus',
  'moins',
  'tres',
  'bien',
  'ainsi',
  'comme',
  'lors',
  'apres',
  'avant',
  'chez',
  'selon',
  'niveau',
  'permet',
  'permettent',
  'reponse',
  'corrige',
  'solution',
  'question',
]);

export function extractQrocKeywords(modelAnswer: string, _stem?: string): string[] {
  const cleaned = repairUtf8Mojibake(modelAnswer).trim();
  if (!cleaned) return [];

  const seen = new Set<string>();
  const keywords: string[] = [];
  const pushKeyword = (kw: string) => {
    const trimmed = kw.replace(/\s+/g, ' ').trim().replace(/^[.,;:!?()[\]"'«»]+|[.,;:!?()[\]"'«»]+$/g, '');
    if (trimmed.length < 2 || trimmed.length > 60) return;
    const key = stripDiacriticsLower(trimmed);
    if (!key || QROC_STOP_WORDS.has(key) || /^\d+$/.test(key)) return;
    if (seen.has(key)) return;
    seen.add(key);
    keywords.push(trimmed);
  };

  // 1. Prioritize scientific acronyms / codons / enzymes / chemical symbols (e.g. AUG, ADN, ARN, ATP, Km, Vmax)
  const acronymMatches = cleaned.match(/\b[A-Z][A-Z0-9\-]{1,12}\b/g) ?? [];
  for (const tok of acronymMatches) {
    if (keywords.length >= 6) break;
    pushKeyword(tok);
  }

  // 2. Meaningful domain tokens (French accented/latin or Arabic words >= 5 chars)
  const tokens = cleaned.split(/[\s,;:()[\]{}/"'«»]+/g);
  for (const rawTok of tokens) {
    if (keywords.length >= 6) break;
    if (rawTok.length < 5) continue;
    pushKeyword(rawTok);
  }

  return keywords.slice(0, 6);
}

export function isValidCleanQrocQuestion(q: {
  stem: string;
  modelAnswer?: string | null;
  sourceQuestionRef?: string | null;
}): { valid: boolean; reason?: string } {
  const stem = q.stem.trim();
  if (stem.length < 10) {
    return { valid: false, reason: 'qroc_stem_too_short' };
  }
  if (stem.length > 4000) {
    return { valid: false, reason: 'qroc_stem_too_long' };
  }
  if (hasUtf8Mojibake(stem) || (q.sourceQuestionRef && hasUtf8Mojibake(q.sourceQuestionRef))) {
    return { valid: false, reason: 'mojibake' };
  }
  // Reject bare document headers or page footer noise
  if (
    /^(?:page\s+\d+|universit[eé]\s+badji\s+mokhtar|facult[eé]\s+de\s+m[eé]decine|d[eé]partement\s+de\s+pharmacie|ann[eé]e\s+universitaire)/i.test(
      stem
    )
  ) {
    return { valid: false, reason: 'header_footer_noise' };
  }
  // Reject lines that are pure MCQ option labels A. B. C. without real prompt text
  if (/^[A-E]\s*[.)\-:]\s+/i.test(stem)) {
    return { valid: false, reason: 'raw_option_line' };
  }
  // Reject lecture slide (diapo) learning objectives, outlines, or declarative bullet summaries
  if (hasLectureSlideNoiseCue(stem)) {
    return { valid: false, reason: 'lecture_slide_noise' };
  }
  if (!hasQrocQuestionOrPromptCue(stem)) {
    return { valid: false, reason: 'non_question_declarative_slide' };
  }
  return { valid: true };
}

function parseQrocQuestionStart(
  line: string,
  options?: { allowLowercaseLetterSubQuestion?: boolean }
): {
  questionNumber: number | null;
  stem: string;
  isExerciseHeader: boolean;
} | null {
  if (/^[A-E]\s*[.)\-–—:]\s+/.test(line)) return null;

  const numbered = line.match(QROC_QUESTION_START_RE);
  if (numbered) {
    const rawNum = numbered[1] ?? numbered[2];
    const num = rawNum ? Number.parseInt(rawNum, 10) : null;
    const rest = (numbered[3] ?? '').trim();
    if (!rest || (num !== null && (num <= 0 || num > 300))) return null;
    // Ignore year-like starts ("2023 - ...", "2024 : ...")
    if (num !== null && num >= 1900 && num <= 2100) return null;
    return {
      questionNumber: num,
      stem: rest,
      isExerciseHeader: false,
    };
  }

  if (options?.allowLowercaseLetterSubQuestion) {
    const letterMatch = line.match(/^([a-d])\s*[.)\-–—]\s+(.+)$/);
    if (letterMatch?.[1] && letterMatch[2]) {
      const idx = letterMatch[1].charCodeAt(0) - 'a'.charCodeAt(0) + 1;
      return {
        questionNumber: idx,
        stem: letterMatch[2].trim(),
        isExerciseHeader: false,
      };
    }
  }

  const unnumbered = line.match(QROC_UNNUMBERED_QUESTION_START_RE);
  if (unnumbered?.[1]) {
    return {
      questionNumber: null,
      stem: unnumbered[1].trim(),
      isExerciseHeader: false,
    };
  }
  return null;
}

function parseInlineQrocAnswerMarker(line: string): string | null {
  const explicit = line.match(QROC_EXPLICIT_ANSWER_MARKER_RE);
  if (explicit) {
    const rest = (explicit[1] ?? '').trim();
    // Do not mistake a standalone point weight ("Barème : 2 pts") for an entire model answer
    if (/^Bar[eè]me\b/i.test(line) && /^\d+(?:[.,]\d+)?\s*(?:\/\s*\d+\s*)?(?:pts?|points?)?$/i.test(rest)) {
      return null;
    }
    return rest;
  }
  const proseR = line.match(QROC_PROSE_R_MARKER_RE);
  if (proseR?.[1]) {
    const after = proseR[1].trim();
    // Distinguish prose answer from OS TEAM "R : 01 A 02 B C" QCM answer key table
    if (!/^\d{1,2}\s+[A-Ea-e]\b/.test(after) && after.length >= 4) {
      return after;
    }
  }
  return null;
}

function lookaheadUpcomingExerciseQuestions(lines: string[], startIndex: number): boolean {
  let seenQuestionPrompt = false;
  for (let i = startIndex; i < Math.min(lines.length, startIndex + 6); i += 1) {
    const probe = lines[i] ?? '';
    if (!probe) continue;
    if (parseQrocAnswerSectionHeader(probe).isHeader) break;
    if (parseInlineQrocAnswerMarker(probe) !== null) return false;
    const qStart = parseQrocQuestionStart(probe);
    if (qStart && (qStart.stem.includes('?') || qStart.stem.includes('؟') || hasQrocQuestionOrPromptCue(qStart.stem))) {
      seenQuestionPrompt = true;
      break;
    }
  }
  return seenQuestionPrompt;
}

export function extractQrocQuestionsFromText(params: {
  text: string;
  filename: string;
  defaultLanguage?: 'fr' | 'ar';
}): {
  questions: ExtractedQrocCandidate[];
  detectedModelAnswersCount: number;
} {
  const defaultLanguage = params.defaultLanguage ?? 'fr';
  const cleanedFilename = repairUtf8Mojibake(params.filename);
  const repairedText = repairUtf8Mojibake(params.text);

  const lines = repairedText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => stripTrailingPageFooter(line.replace(/\s+/g, ' ').trim()))
    .filter((line) => line.length > 0 && !isDocumentNoiseFooterLine(line));

  type WorkingQroc = {
    exerciseNumber: number | null;
    questionNumber: number | null;
    sectionHeading: string | null;
    stemLines: string[];
    answerLines: string[];
    explanationLines: string[];
    explicitKeywords: string[];
    optionLinesCount: number;
    phase: 'stem' | 'answer' | 'explanation';
  };

  type EndAnswerEntry = { answerLines: string[]; keywords: string[] };

  const workingList: WorkingQroc[] = [];
  const scopedEndAnswerMap = new Map<string, EndAnswerEntry>();
  const unscopedEndAnswerMap = new Map<number, EndAnswerEntry>();
  const unscopedCollisionNums = new Set<number>();
  const seenExerciseNumbers = new Set<number>();

  let currentHeading: string | null = null;
  let currentExerciseNumber: number | null = null;
  let currentExerciseContextLines: string[] = [];
  let collectingExerciseContext = false;
  let active: WorkingQroc | null = null;

  let inEndAnswerSection = false;
  let activeEndExerciseNumber: number | null = null;
  let activeEndNum: number | null = null;
  let activeEndStandaloneKey: string | null = null;

  const flushActive = () => {
    if (!active) return;
    // Skip if block looks purely like a 3–5 option A–E QCM with no model answer
    if (active.optionLinesCount >= 3 && active.answerLines.length === 0) {
      active = null;
      return;
    }
    workingList.push(active);
    active = null;
  };

  const promoteStandaloneExerciseIfPrompt = () => {
    if (!collectingExerciseContext || currentExerciseNumber === null) {
      collectingExerciseContext = false;
      return;
    }
    collectingExerciseContext = false;
    const rawContext = currentExerciseContextLines.join(' ').replace(/\s+/g, ' ').trim();
    if (rawContext && hasQrocQuestionOrPromptCue(rawContext) && !hasLectureSlideNoiseCue(rawContext)) {
      workingList.push({
        exerciseNumber: currentExerciseNumber,
        questionNumber: 1,
        sectionHeading: currentHeading,
        stemLines: [rawContext],
        answerLines: [],
        explanationLines: [],
        explicitKeywords: [],
        optionLinesCount: 0,
        phase: 'stem',
      });
    }
  };

  const recordScopedEndAnswer = (key: string, firstText: string) => {
    scopedEndAnswerMap.set(key, {
      answerLines: firstText ? [firstText] : [],
      keywords: [],
    });
  };

  const getActiveEndAnswerEntry = (): EndAnswerEntry | undefined => {
    if (activeEndExerciseNumber !== null && activeEndNum !== null) {
      return scopedEndAnswerMap.get(`ex${activeEndExerciseNumber}-q${activeEndNum}`);
    }
    if (activeEndStandaloneKey) {
      return scopedEndAnswerMap.get(activeEndStandaloneKey);
    }
    if (activeEndNum !== null && activeEndExerciseNumber === null) {
      return unscopedEndAnswerMap.get(activeEndNum);
    }
    return undefined;
  };

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx] ?? '';
    const answerHeader = parseQrocAnswerSectionHeader(line);
    if (answerHeader.isHeader) {
      flushActive();
      promoteStandaloneExerciseIfPrompt();
      inEndAnswerSection = true;
      activeEndExerciseNumber = answerHeader.exerciseNumber;
      activeEndNum = null;
      activeEndStandaloneKey = null;
      if (answerHeader.remainder) {
        const remEx = parseQrocExerciseHeader(answerHeader.remainder);
        if (remEx) {
          activeEndExerciseNumber = remEx.exerciseNumber;
        } else {
          const remQ = parseQrocQuestionStart(answerHeader.remainder, {
            allowLowercaseLetterSubQuestion: activeEndExerciseNumber !== null,
          });
          if (remQ && remQ.questionNumber !== null) {
            activeEndNum = remQ.questionNumber;
            const inlineAns = parseInlineQrocAnswerMarker(remQ.stem);
            const firstText = inlineAns !== null ? inlineAns : remQ.stem;
            if (activeEndExerciseNumber !== null) {
              recordScopedEndAnswer(`ex${activeEndExerciseNumber}-q${activeEndNum}`, firstText);
            } else {
              if (unscopedEndAnswerMap.has(activeEndNum)) {
                unscopedCollisionNums.add(activeEndNum);
              }
              unscopedEndAnswerMap.set(activeEndNum, {
                answerLines: firstText ? [firstText] : [],
                keywords: [],
              });
            }
          }
        }
      }
      continue;
    }

    if (inEndAnswerSection) {
      const endExHeader = parseQrocExerciseHeader(line);
      if (endExHeader) {
        // Detect mid-document transition back from an exercise-local CORRIGÉ to the next unseen Exercice
        if (
          !seenExerciseNumbers.has(endExHeader.exerciseNumber) &&
          lookaheadUpcomingExerciseQuestions(lines, lineIdx + 1)
        ) {
          inEndAnswerSection = false;
          activeEndExerciseNumber = null;
          activeEndNum = null;
          activeEndStandaloneKey = null;
          currentExerciseNumber = endExHeader.exerciseNumber;
          seenExerciseNumbers.add(endExHeader.exerciseNumber);
          currentHeading = endExHeader.label;
          currentExerciseContextLines = endExHeader.introText ? [endExHeader.introText] : [];
          collectingExerciseContext = true;
          continue;
        }

        activeEndExerciseNumber = endExHeader.exerciseNumber;
        activeEndNum = null;
        activeEndStandaloneKey = null;
        if (endExHeader.introText) {
          const nestedSub = parseQrocQuestionStart(endExHeader.introText, {
            allowLowercaseLetterSubQuestion: true,
          });
          if (nestedSub && nestedSub.questionNumber !== null) {
            activeEndNum = nestedSub.questionNumber;
            const inlineAns = parseInlineQrocAnswerMarker(nestedSub.stem);
            const firstText = inlineAns !== null ? inlineAns : nestedSub.stem;
            recordScopedEndAnswer(`ex${activeEndExerciseNumber}-q${activeEndNum}`, firstText);
          } else {
            const inlineAns = parseInlineQrocAnswerMarker(endExHeader.introText);
            const firstText = inlineAns !== null ? inlineAns : endExHeader.introText;
            activeEndStandaloneKey = `ex${activeEndExerciseNumber}-standalone`;
            recordScopedEndAnswer(activeEndStandaloneKey, firstText);
          }
        }
        continue;
      }

      const kwMatch = line.match(QROC_KEYWORDS_MARKER_RE);
      if (kwMatch?.[1]) {
        const entry = getActiveEndAnswerEntry();
        if (entry) {
          entry.keywords.push(
            ...kwMatch[1]
              .split(/[,;|]+/g)
              .map((s) => s.trim())
              .filter(Boolean)
          );
        }
        continue;
      }

      const start = parseQrocQuestionStart(line, {
        allowLowercaseLetterSubQuestion: activeEndExerciseNumber !== null,
      });
      if (start && start.questionNumber !== null) {
        activeEndNum = start.questionNumber;
        activeEndStandaloneKey = null;
        const inlineAns = parseInlineQrocAnswerMarker(start.stem);
        const firstText = inlineAns !== null ? inlineAns : start.stem;
        if (activeEndExerciseNumber !== null) {
          recordScopedEndAnswer(`ex${activeEndExerciseNumber}-q${activeEndNum}`, firstText);
        } else {
          if (unscopedEndAnswerMap.has(activeEndNum)) {
            unscopedCollisionNums.add(activeEndNum);
          }
          unscopedEndAnswerMap.set(activeEndNum, {
            answerLines: firstText ? [firstText] : [],
            keywords: [],
          });
        }
        continue;
      }

      const inlineAns = parseInlineQrocAnswerMarker(line);
      if (inlineAns !== null) {
        const entry = getActiveEndAnswerEntry();
        if (entry && inlineAns) entry.answerLines.push(inlineAns);
        continue;
      }

      const entry = getActiveEndAnswerEntry();
      if (entry) {
        entry.answerLines.push(line);
      }
      continue;
    }

    const exHeader = parseQrocExerciseHeader(line);
    if (exHeader) {
      flushActive();
      promoteStandaloneExerciseIfPrompt();
      currentExerciseNumber = exHeader.exerciseNumber;
      seenExerciseNumbers.add(exHeader.exerciseNumber);
      currentHeading = exHeader.label;
      currentExerciseContextLines = [];

      // Support "Exercice 1 : 1. Calculer l'angle..." on one line
      const inlineSub = exHeader.introText
        ? parseQrocQuestionStart(exHeader.introText, { allowLowercaseLetterSubQuestion: false })
        : null;
      if (inlineSub) {
        collectingExerciseContext = false;
        active = {
          exerciseNumber: currentExerciseNumber,
          questionNumber: inlineSub.questionNumber,
          sectionHeading: currentHeading,
          stemLines: [inlineSub.stem],
          answerLines: [],
          explanationLines: [],
          explicitKeywords: [],
          optionLinesCount: 0,
          phase: 'stem',
        };
      } else {
        if (exHeader.introText) {
          currentExerciseContextLines.push(exHeader.introText);
        }
        collectingExerciseContext = true;
      }
      continue;
    }

    const activeStemEndedWithColon =
      active !== null &&
      active.answerLines.length === 0 &&
      active.stemLines.join(' ').trim().endsWith(':');

    const qStart = parseQrocQuestionStart(line, {
      allowLowercaseLetterSubQuestion:
        currentExerciseNumber !== null &&
        (collectingExerciseContext ||
          (active !== null && !activeStemEndedWithColon && active.optionLinesCount === 0)),
    });
    if (qStart) {
      flushActive();
      collectingExerciseContext = false;

      const rawContext = currentExerciseContextLines.join(' ').replace(/\s+/g, ' ').trim();
      const cappedContext =
        currentExerciseNumber !== null ? capExerciseContext(rawContext, 400) : '';
      const stemText = shouldPrependExerciseContext(qStart.stem, cappedContext)
        ? `${cappedContext} — ${qStart.stem}`
        : qStart.stem;

      active = {
        exerciseNumber: currentExerciseNumber,
        questionNumber: qStart.questionNumber,
        sectionHeading: currentHeading,
        stemLines: [stemText],
        answerLines: [],
        explanationLines: [],
        explicitKeywords: [],
        optionLinesCount: 0,
        phase: 'stem',
      };
      continue;
    }

    if (collectingExerciseContext) {
      const inlineAns = parseInlineQrocAnswerMarker(line);
      if (inlineAns !== null && currentExerciseContextLines.length > 0) {
        const rawContext = currentExerciseContextLines.join(' ').replace(/\s+/g, ' ').trim();
        collectingExerciseContext = false;
        active = {
          exerciseNumber: currentExerciseNumber,
          questionNumber: 1,
          sectionHeading: currentHeading,
          stemLines: [rawContext],
          answerLines: inlineAns ? [inlineAns] : [],
          explanationLines: [],
          explicitKeywords: [],
          optionLinesCount: 0,
          phase: 'answer',
        };
        continue;
      }
      currentExerciseContextLines.push(line);
      continue;
    }

    // Check inline answer / explanation / keywords markers within an active QROC block
    if (active) {
      const kwMatch = line.match(QROC_KEYWORDS_MARKER_RE);
      if (kwMatch?.[1]) {
        active.explicitKeywords.push(
          ...kwMatch[1]
            .split(/[,;|]+/g)
            .map((s) => s.trim())
            .filter(Boolean)
        );
        continue;
      }

      const ansMarker = parseInlineQrocAnswerMarker(line);
      if (ansMarker !== null) {
        active.phase = 'answer';
        if (ansMarker) active.answerLines.push(ansMarker);
        continue;
      }

      const expMarker = line.match(QROC_EXPLANATION_MARKER_RE);
      if (expMarker) {
        active.phase = 'explanation';
        if (expMarker[1]?.trim()) active.explanationLines.push(expMarker[1].trim());
        continue;
      }

      // Track if this block is actually an A-E QCM
      if (/^[A-E]\s*[.)\-–—:]\s+\S/i.test(line)) {
        active.optionLinesCount += 1;
      }

      const heading: string | null =
        active.answerLines.length > 0 ? isLikelySectionHeading(line) : null;
      if (heading) {
        flushActive();
        currentHeading = heading;
        currentExerciseNumber = null;
        currentExerciseContextLines = [];
        collectingExerciseContext = false;
        continue;
      }

      if (active.phase === 'answer') {
        active.answerLines.push(line);
      } else if (active.phase === 'explanation') {
        active.explanationLines.push(line);
      } else {
        active.stemLines.push(line);
      }
      continue;
    }

    const heading = isLikelySectionHeading(line);
    if (heading) {
      currentHeading = heading;
      currentExerciseNumber = null;
      currentExerciseContextLines = [];
      collectingExerciseContext = false;
    }
  }

  flushActive();
  promoteStandaloneExerciseIfPrompt();

  const numberOccurrences = new Map<number, number>();
  const scopedKeyOccurrences = new Map<string, number>();
  for (const w of workingList) {
    if (w.questionNumber !== null) {
      numberOccurrences.set(w.questionNumber, (numberOccurrences.get(w.questionNumber) ?? 0) + 1);
    }
    if (w.exerciseNumber !== null && w.questionNumber !== null) {
      const k = `ex${w.exerciseNumber}-q${w.questionNumber}`;
      scopedKeyOccurrences.set(k, (scopedKeyOccurrences.get(k) ?? 0) + 1);
    }
  }

  const baseSlug = cleanedFilename.replace(/\.[^.]+$/, '').slice(0, 72);
  const questions: ExtractedQrocCandidate[] = [];
  let detectedModelAnswersCount = 0;

  workingList.forEach((w, idx) => {
    const stem = stripTrailingPageFooter(w.stemLines.join(' ').replace(/\s+/g, ' ').trim());

    let endMatch: EndAnswerEntry | undefined;
    if (w.exerciseNumber !== null && w.questionNumber !== null) {
      const scopedKey = `ex${w.exerciseNumber}-q${w.questionNumber}`;
      endMatch = scopedEndAnswerMap.get(scopedKey);
      if (
        !endMatch &&
        w.questionNumber === 1 &&
        scopedEndAnswerMap.has(`ex${w.exerciseNumber}-standalone`)
      ) {
        endMatch = scopedEndAnswerMap.get(`ex${w.exerciseNumber}-standalone`);
      }
      // Strictly ONLY fall back to unscoped endAnswerMap when there is NO cross-exercise collision
      if (
        !endMatch &&
        scopedEndAnswerMap.size === 0 &&
        (numberOccurrences.get(w.questionNumber) ?? 0) === 1 &&
        !unscopedCollisionNums.has(w.questionNumber)
      ) {
        endMatch = unscopedEndAnswerMap.get(w.questionNumber);
      }
    } else if (w.exerciseNumber !== null) {
      endMatch =
        scopedEndAnswerMap.get(`ex${w.exerciseNumber}-standalone`) ??
        scopedEndAnswerMap.get(`ex${w.exerciseNumber}-q1`);
    } else if (w.questionNumber !== null) {
      const noCollision =
        (numberOccurrences.get(w.questionNumber) ?? 0) === 1 &&
        !unscopedCollisionNums.has(w.questionNumber);
      if (noCollision) {
        endMatch = unscopedEndAnswerMap.get(w.questionNumber);
      }
    }

    const rawAnswerLines =
      w.answerLines.length > 0 ? w.answerLines : (endMatch?.answerLines ?? []);
    const modelAnswer = stripTrailingPageFooter(
      rawAnswerLines.join(' ').replace(/\s+/g, ' ').trim()
    ).slice(0, 4000);

    const qNum = w.questionNumber ?? idx + 1;
    let sourceQuestionRef: string;
    if (w.exerciseNumber !== null) {
      const scopedKey = `ex${w.exerciseNumber}-q${qNum}`;
      const hasScopedDup = (scopedKeyOccurrences.get(scopedKey) ?? 0) > 1;
      sourceQuestionRef = `${baseSlug}#QROC-ex${w.exerciseNumber}-q${qNum}${hasScopedDup ? `-s${idx + 1}` : ''}`.slice(
        0,
        160
      );
    } else {
      const hasCollision =
        w.questionNumber !== null && (numberOccurrences.get(w.questionNumber) ?? 0) > 1;
      const sectionPrefix =
        hasCollision && w.sectionHeading
          ? `${canonicalTopicKey(w.sectionHeading).replace(/\s+/g, '-').slice(0, 24)}-`
          : hasCollision
            ? `S${idx + 1}-`
            : '';
      sourceQuestionRef = `${baseSlug}#QROC-${sectionPrefix}Q${qNum}`.slice(0, 160);
    }

    const validation = isValidCleanQrocQuestion({
      stem,
      modelAnswer,
      sourceQuestionRef,
    });
    if (!validation.valid) {
      return;
    }

    const answerKeyNeedsVerification = modelAnswer.length === 0;
    if (!answerKeyNeedsVerification) {
      detectedModelAnswersCount += 1;
    }

    const explicitKws = [
      ...w.explicitKeywords,
      ...(endMatch?.keywords ?? []),
    ];
    const keywords =
      explicitKws.length > 0
        ? Array.from(new Set(explicitKws.map((k) => k.trim()).filter(Boolean))).slice(0, 12)
        : extractQrocKeywords(modelAnswer, stem);

    const baseExplanation = w.explanationLines.join(' ').replace(/\s+/g, ' ').trim();
    const explanation = answerKeyNeedsVerification
      ? baseExplanation
        ? `[answer_key_needs_verification] ${baseExplanation}`
        : '[answer_key_needs_verification] Corrigé type non détecté automatiquement lors de l’extraction — renseigner la réponse attendue avant publication.'
      : baseExplanation;

    const lang = detectLanguage(`${stem} ${modelAnswer}`, defaultLanguage);

    questions.push({
      questionNumber: w.questionNumber,
      sectionHeading: w.sectionHeading,
      questionType: 'QROC',
      scoringMode: 'strict',
      language: lang,
      stem: stem.slice(0, 4000),
      modelAnswer,
      keywords,
      answerKeyNeedsVerification,
      explanation: explanation.slice(0, 4000),
      sourceQuestionRef,
    });
  });

  return {
    questions,
    detectedModelAnswersCount,
  };
}

// ============================================================================
// PHASE 9.5 / 9.6: LEGACY LECTURE QROC PURGE & COMPANION CORRIGÉ-TYPE PAIRING
// ============================================================================

const QROC_PROTECTED_TD_EXAM_FILE_RE =
  /\b(?:td\d*|emd\d*|examen\d*|examens|exam\d*|rattrapage\d*|serie\d*|series|exercice\d*|exercices|exo\d*)\b/i;

const QROC_PURE_LECTURE_SOURCE_CUES_RE =
  /\b(?:cours|coure|polycopie|diapo(?:s|sitifs?|sitives?)?|physiopathologie\s+de|insuffisance)\b/i;

const QROC_STRICT_LEGACY_FR_PROMPT_RE =
  /\b(?:definir|definissez|definition|citer|citez|expliquer|expliquez|calculer|calculez|donner|donnez|indiquer|indiquez|comparer|comparez|decrire|decrivez|justifier|justifiez|interpreter|interpretez|preciser|precisez|enumerer|enumerez|classer|classez|quel|quelle|quels|quelles|pourquoi|comment|combien|determiner|determinez|etablir|etablissez|proposer|proposez)\b/i;

const QROC_STRICT_LEGACY_AR_PROMPT_RE =
  /(?:^|[^\p{L}\p{N}_])(?:حدد|اذكر|اشرح|احسب|عرف|ما\s+هي|ما\s+هو|كيف|لماذا)(?=$|[^\p{L}\p{N}_])/u;

export function hasStrictLegacyQrocPromptCue(stem: string): boolean {
  const clean = repairUtf8Mojibake(stem ?? '').trim();
  if (!clean) return false;
  if (/[?؟]/.test(clean)) return true;
  const normFr = stripDiacriticsLower(clean);
  if (QROC_STRICT_LEGACY_FR_PROMPT_RE.test(normFr)) return true;
  const normAr = clean.replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآ]/g, 'ا');
  return QROC_STRICT_LEGACY_AR_PROMPT_RE.test(normAr);
}

export function isLegacyQrocLectureFalsePositive(params: {
  questionType: string;
  status: string;
  verifiedBy: string | null | undefined;
  stem: string;
  modelAnswer: string | null | undefined;
  explanation: string | null | undefined;
  sourceTitle?: string | null;
  sourceQuestionRef?: string | null;
}): {
  isFalsePositive: boolean;
  reason: 'pure_lecture_source' | 'non_question_declarative' | null;
} {
  if (params.questionType !== 'QROC' || params.status !== 'in_review' || params.verifiedBy) {
    return { isFalsePositive: false, reason: null };
  }

  const hasModelAnswer = Boolean((params.modelAnswer ?? '').trim());
  const needsVerification = (params.explanation ?? '').includes('[answer_key_needs_verification]');
  if (hasModelAnswer && !needsVerification) {
    return { isFalsePositive: false, reason: null };
  }

  const sourceRaw = repairUtf8Mojibake(
    `${params.sourceTitle ?? ''} ${params.sourceQuestionRef ?? ''}`
  );
  const normSource = stripDiacriticsLower(sourceRaw).replace(/[_-]+/g, ' ');

  // Phase 9.6 strict guardrail: NEVER purge items extracted from TD, EMD, Examen, Rattrapage, Série, or Exercice files.
  if (QROC_PROTECTED_TD_EXAM_FILE_RE.test(normSource)) {
    return { isFalsePositive: false, reason: null };
  }

  if (QROC_PURE_LECTURE_SOURCE_CUES_RE.test(normSource)) {
    return { isFalsePositive: true, reason: 'pure_lecture_source' };
  }

  if (!hasStrictLegacyQrocPromptCue(params.stem)) {
    return { isFalsePositive: true, reason: 'non_question_declarative' };
  }

  return { isFalsePositive: false, reason: null };
}

export function isQuarantinedTdGlucidesDraftQroc(params: {
  questionType: string;
  status: string;
  verifiedBy?: string | null | undefined;
  sourceTitle?: string | null;
  sourceQuestionRef?: string | null;
  explanation?: string | null;
}): boolean {
  if (params.questionType !== 'QROC' || params.status !== 'draft') {
    return false;
  }
  const sourceContext = stripDiacriticsLower(
    `${params.sourceTitle ?? ''} ${params.sourceQuestionRef ?? ''} ${params.explanation ?? ''}`
  );
  return (
    /\btd\b[^.\n]{0,30}\bglucides?\b/.test(sourceContext) ||
    /\bglucides?\b[^.\n]{0,30}\b2025\b/.test(sourceContext)
  );
}

const COMPANION_ANSWER_FILENAME_RE =
  /(?:\bcorrig[eé](?:[\s_-]+type)?\b|\bcorrection(?:s)?\b|\bsolution(?:s)?\b|\bbar[eè]me\b|\b[eé]l[eé]ments?\s+de\s+r[eé]ponse\b|\br[eé]ponses?(?:\s+types?|\s+attendues?)?\b)/i;

const COMPANION_WITHOUT_ANSWER_RE = /\bsans\s+corrig[eé]\b|\bsans\s+correction\b/i;

export function isCompanionAnswerKeyFilename(name: string): boolean {
  const norm = stripDiacriticsLower(repairUtf8Mojibake(name));
  if (!norm || COMPANION_WITHOUT_ANSWER_RE.test(norm)) return false;
  return COMPANION_ANSWER_FILENAME_RE.test(norm);
}

export function canonicalCompanionExamKey(name: string): string {
  let norm = stripDiacriticsLower(repairUtf8Mojibake(name));
  norm = norm.replace(/\.[a-z0-9]{2,5}$/i, '');
  // Remove trailing copy markers like "(1)", "(2)", "copie"
  norm = norm.replace(/\(\s*\d+\s*\)/g, ' ');
  norm = norm.replace(/\b(?:copie|copy|final|vf|v\d+)\b/g, ' ');
  // Strip answer/subject qualifier phrases so "1 EMD Botanique 24 25" == "1 EMD Botanique 24 25 corrigé type(1)"
  norm = norm.replace(
    /\b(?:corrig[eé](?:\s+type)?|correction(?:s)?|solution(?:s)?|bar[eè]me|elements?\s+de\s+reponse|reponses?(?:\s+types?|\s+attendues?)?|sujet|enonce|avec|type|du|de|des|la|le|les|l|d)\b/g,
    ' '
  );
  return norm
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractExamOrdinalSignature(name: string): string | null {
  const norm = stripDiacriticsLower(repairUtf8Mojibake(name));
  const emdMatch = norm.match(/\b(?:emd|td|tp|devoir|controle)\s*(?:n\s*[°o]?\s*)?(\d{1,2})\b/);
  if (emdMatch?.[1]) {
    return `${emdMatch[0].split(/\s+/)[0]}-${emdMatch[1]}`;
  }
  const leadingOrdinal = norm.match(/^\s*(\d{1,2})\s+(?:emd|td|tp|rattrapage)\b/);
  if (leadingOrdinal?.[1]) {
    return `lead-${leadingOrdinal[1]}`;
  }
  return null;
}

function parentFolderOfPath(pathText: string): string {
  const parts = pathText
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return '';
  return stripDiacriticsLower(parts.slice(0, -1).join('/'));
}

export interface CompanionSourceCandidate {
  driveFileId: string;
  name: string;
  pathText: string;
  targetModuleCode?: string | null;
  moduleLabel?: string | null;
}

export function findBestCompanionAnswerSource<
  T extends CompanionSourceCandidate,
>(subjectItem: CompanionSourceCandidate, candidates: readonly T[]): T | null {
  const subjectKey = canonicalCompanionExamKey(subjectItem.name);
  if (!subjectKey || isCompanionAnswerKeyFilename(subjectItem.name)) {
    return null;
  }

  const subjectTokens = new Set(subjectKey.split(' ').filter((t) => t.length >= 2 || /^\d+$/.test(t)));
  if (subjectTokens.size === 0) return null;

  const subjectOrd = extractExamOrdinalSignature(subjectItem.name);
  const subjectFolder = parentFolderOfPath(subjectItem.pathText);
  const subjectMod = stripDiacriticsLower(
    subjectItem.targetModuleCode ?? subjectItem.moduleLabel ?? ''
  );

  let best: { candidate: T; score: number } | null = null;

  for (const cand of candidates) {
    if (cand.driveFileId === subjectItem.driveFileId) continue;
    if (!isCompanionAnswerKeyFilename(cand.name)) continue;

    const candKey = canonicalCompanionExamKey(cand.name);
    if (!candKey) continue;

    const candOrd = extractExamOrdinalSignature(cand.name);
    if (subjectOrd && candOrd && subjectOrd !== candOrd) {
      continue;
    }

    const candFolder = parentFolderOfPath(cand.pathText);
    const candMod = stripDiacriticsLower(cand.targetModuleCode ?? cand.moduleLabel ?? '');
    const sameFolder = Boolean(subjectFolder && candFolder && subjectFolder === candFolder);
    const sameModule = Boolean(subjectMod && candMod && subjectMod === candMod);
    if (!sameFolder && !sameModule) {
      continue;
    }

    let score = 0;
    if (candKey === subjectKey) {
      score = 1.0;
    } else {
      const candTokens = new Set(candKey.split(' ').filter((t) => t.length >= 2 || /^\d+$/.test(t)));
      if (candTokens.size === 0) continue;
      let intersection = 0;
      for (const tok of subjectTokens) {
        if (candTokens.has(tok)) intersection += 1;
      }
      const union = new Set([...subjectTokens, ...candTokens]).size;
      const jaccard = union > 0 ? intersection / union : 0;
      if (jaccard >= 0.72 || (sameFolder && jaccard >= 0.6)) {
        score = jaccard;
      }
    }

    if (score <= 0) continue;
    if (sameFolder) score += 0.15;
    if (sameModule) score += 0.05;

    if (!best || score > best.score) {
      best = { candidate: cand, score };
    }
  }

  return best ? best.candidate : null;
}

export interface CompanionAnswerEntry {
  answer: string;
  keywords: string[];
}

export interface CompanionQrocAnswerMap {
  scoped: Map<string, CompanionAnswerEntry>;
  unscoped: Map<number, CompanionAnswerEntry>;
  collisionNums: Set<number>;
}

export function extractCompanionQrocAnswerEntries(params: {
  text: string;
  filename?: string;
}): CompanionQrocAnswerMap {
  const repairedText = repairUtf8Mojibake(params.text);
  const lines = repairedText
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((line) => stripTrailingPageFooter(line.replace(/\s+/g, ' ').trim()))
    .filter((line) => line.length > 0 && !isDocumentNoiseFooterLine(line));

  const directScoped = new Map<string, { answerLines: string[]; keywords: string[] }>();
  const directUnscoped = new Map<number, { answerLines: string[]; keywords: string[] }>();
  const scoped = new Map<string, { answerLines: string[]; keywords: string[]; explicitMarker: boolean }>();
  const unscoped = new Map<number, { answerLines: string[]; keywords: string[]; explicitMarker: boolean }>();
  const collisionNums = new Set<number>();

  let currentExerciseNumber: number | null = null;
  let activeNum: number | null = null;
  let activeStandaloneKey: string | null = null;

  const getActiveEntry = () => {
    if (currentExerciseNumber !== null && activeNum !== null) {
      return scoped.get(`ex${currentExerciseNumber}-q${activeNum}`);
    }
    if (activeStandaloneKey) {
      return scoped.get(activeStandaloneKey);
    }
    if (activeNum !== null) {
      return unscoped.get(activeNum);
    }
    return undefined;
  };

  const recordAnswerStart = (num: number | null, textPart: string, explicitMarker = false) => {
    const clean = textPart.trim();
    if (currentExerciseNumber !== null && num !== null) {
      activeNum = num;
      activeStandaloneKey = null;
      scoped.set(`ex${currentExerciseNumber}-q${num}`, {
        answerLines: clean ? [clean] : [],
        keywords: [],
        explicitMarker,
      });
      return;
    }
    if (currentExerciseNumber !== null && num === null) {
      activeNum = null;
      activeStandaloneKey = `ex${currentExerciseNumber}-standalone`;
      scoped.set(activeStandaloneKey, {
        answerLines: clean ? [clean] : [],
        keywords: [],
        explicitMarker,
      });
      return;
    }
    if (num !== null) {
      activeNum = num;
      activeStandaloneKey = null;
      if (unscoped.has(num)) {
        collisionNums.add(num);
      }
      unscoped.set(num, {
        answerLines: clean ? [clean] : [],
        keywords: [],
        explicitMarker,
      });
    }
  };

  // First try the primary extractor in case companion file includes full Q&A pairs
  const direct = extractQrocQuestionsFromText({
    text: params.text,
    filename: params.filename ?? 'companion_corrige.pdf',
  });
  for (const dq of direct.questions) {
    if (!dq.modelAnswer.trim()) continue;
    const refEx = dq.sourceQuestionRef.match(/#QROC-ex(\d+)-q(\d+)/i);
    if (refEx?.[1] && refEx?.[2]) {
      directScoped.set(`ex${refEx[1]}-q${refEx[2]}`, {
        answerLines: [dq.modelAnswer],
        keywords: dq.keywords,
      });
    } else if (dq.questionNumber !== null) {
      if (directUnscoped.has(dq.questionNumber)) {
        collisionNums.add(dq.questionNumber);
      } else {
        directUnscoped.set(dq.questionNumber, {
          answerLines: [dq.modelAnswer],
          keywords: dq.keywords,
        });
      }
    }
  }

  for (const line of lines) {
    const ansHeader = parseQrocAnswerSectionHeader(line);
    if (ansHeader.isHeader) {
      if (ansHeader.exerciseNumber !== null) {
        currentExerciseNumber = ansHeader.exerciseNumber;
        activeNum = null;
        activeStandaloneKey = null;
      }
      if (ansHeader.remainder) {
        const remEx = parseQrocExerciseHeader(ansHeader.remainder);
        if (remEx) {
          currentExerciseNumber = remEx.exerciseNumber;
          activeNum = null;
          activeStandaloneKey = null;
        } else {
          const remQ = parseQrocQuestionStart(ansHeader.remainder, {
            allowLowercaseLetterSubQuestion: currentExerciseNumber !== null,
          });
          if (remQ) {
            const inlineAns = parseInlineQrocAnswerMarker(remQ.stem);
            recordAnswerStart(
              remQ.questionNumber,
              inlineAns !== null ? inlineAns : remQ.stem,
              inlineAns !== null
            );
          }
        }
      }
      continue;
    }

    const exHeader = parseQrocExerciseHeader(line);
    if (exHeader) {
      currentExerciseNumber = exHeader.exerciseNumber;
      activeNum = null;
      activeStandaloneKey = null;
      if (exHeader.introText) {
        const nestedSub = parseQrocQuestionStart(exHeader.introText, {
          allowLowercaseLetterSubQuestion: true,
        });
        if (nestedSub) {
          const inlineAns = parseInlineQrocAnswerMarker(nestedSub.stem);
          recordAnswerStart(
            nestedSub.questionNumber,
            inlineAns !== null ? inlineAns : nestedSub.stem,
            inlineAns !== null
          );
        } else {
          const inlineAns = parseInlineQrocAnswerMarker(exHeader.introText);
          recordAnswerStart(
            null,
            inlineAns !== null ? inlineAns : exHeader.introText,
            inlineAns !== null
          );
        }
      }
      continue;
    }

    const kwMatch = line.match(QROC_KEYWORDS_MARKER_RE);
    if (kwMatch?.[1]) {
      const entry = getActiveEntry();
      if (entry) {
        entry.keywords.push(
          ...kwMatch[1]
            .split(/[,;|]+/g)
            .map((s) => s.trim())
            .filter(Boolean)
        );
      }
      continue;
    }

    const qStart = parseQrocQuestionStart(line, {
      allowLowercaseLetterSubQuestion: currentExerciseNumber !== null,
    });
    if (qStart && qStart.questionNumber !== null) {
      const inlineAns = parseInlineQrocAnswerMarker(qStart.stem);
      const isPurePromptLine =
        inlineAns === null &&
        (qStart.stem.trim().endsWith('?') || qStart.stem.trim().endsWith('؟')) &&
        qStart.stem.length <= 220;
      if (inlineAns !== null) {
        recordAnswerStart(qStart.questionNumber, inlineAns, true);
      } else if (isPurePromptLine) {
        // Question line repeated inside corrigé before "Réponse : ..."
        recordAnswerStart(qStart.questionNumber, '', false);
      } else {
        recordAnswerStart(qStart.questionNumber, qStart.stem, false);
      }
      continue;
    }

    const inlineAns = parseInlineQrocAnswerMarker(line);
    if (inlineAns !== null) {
      const entry = getActiveEntry();
      if (entry) {
        if (!entry.explicitMarker && entry.answerLines.length <= 1) {
          entry.answerLines = inlineAns ? [inlineAns] : [];
        } else if (inlineAns) {
          entry.answerLines.push(inlineAns);
        }
        entry.explicitMarker = true;
      } else if (activeNum !== null) {
        recordAnswerStart(activeNum, inlineAns, true);
      }
      continue;
    }

    const entry = getActiveEntry();
    if (entry) {
      entry.answerLines.push(line);
    }
  }

  const finalScoped = new Map<string, CompanionAnswerEntry>();
  for (const [key, val] of scoped.entries()) {
    const answer = stripTrailingPageFooter(val.answerLines.join(' ').replace(/\s+/g, ' ').trim()).slice(
      0,
      4000
    );
    if (answer) {
      finalScoped.set(key, {
        answer,
        keywords:
          val.keywords.length > 0
            ? Array.from(new Set(val.keywords)).slice(0, 12)
            : extractQrocKeywords(answer),
      });
    }
  }
  for (const [key, val] of directScoped.entries()) {
    const answer = stripTrailingPageFooter(val.answerLines.join(' ').replace(/\s+/g, ' ').trim()).slice(
      0,
      4000
    );
    if (answer) {
      finalScoped.set(key, {
        answer,
        keywords:
          val.keywords.length > 0
            ? Array.from(new Set(val.keywords)).slice(0, 12)
            : extractQrocKeywords(answer),
      });
    }
  }

  const finalUnscoped = new Map<number, CompanionAnswerEntry>();
  for (const [num, val] of unscoped.entries()) {
    const answer = stripTrailingPageFooter(val.answerLines.join(' ').replace(/\s+/g, ' ').trim()).slice(
      0,
      4000
    );
    if (answer) {
      finalUnscoped.set(num, {
        answer,
        keywords:
          val.keywords.length > 0
            ? Array.from(new Set(val.keywords)).slice(0, 12)
            : extractQrocKeywords(answer),
      });
    }
  }
  for (const [num, val] of directUnscoped.entries()) {
    if (collisionNums.has(num)) continue;
    const answer = stripTrailingPageFooter(val.answerLines.join(' ').replace(/\s+/g, ' ').trim()).slice(
      0,
      4000
    );
    if (answer) {
      finalUnscoped.set(num, {
        answer,
        keywords:
          val.keywords.length > 0
            ? Array.from(new Set(val.keywords)).slice(0, 12)
            : extractQrocKeywords(answer),
      });
    }
  }

  return {
    scoped: finalScoped,
    unscoped: finalUnscoped,
    collisionNums,
  };
}

export function matchCompanionAnswerForQuestion(params: {
  stem: string;
  sourceQuestionRef: string | null | undefined;
  companion: CompanionQrocAnswerMap;
}): CompanionAnswerEntry | null {
  const ref = params.sourceQuestionRef ?? '';
  const scopedRef = ref.match(/#QROC-ex(\d+)-q(\d+)/i);
  if (scopedRef?.[1] && scopedRef?.[2]) {
    const exNum = Number.parseInt(scopedRef[1], 10);
    const qNum = Number.parseInt(scopedRef[2], 10);
    const exact = params.companion.scoped.get(`ex${exNum}-q${qNum}`);
    if (exact) return exact;
    if (qNum === 1) {
      const standalone = params.companion.scoped.get(`ex${exNum}-standalone`);
      if (standalone) return standalone;
    }
    if (params.companion.scoped.size === 0 && !params.companion.collisionNums.has(qNum)) {
      const fallback = params.companion.unscoped.get(qNum);
      if (fallback) return fallback;
    }
  }

  const refQ = ref.match(/#QROC-(?:[^#\n]*-)?Q(\d+)$/i);
  if (refQ?.[1]) {
    const qNum = Number.parseInt(refQ[1], 10);
    if (!params.companion.collisionNums.has(qNum)) {
      const entry = params.companion.unscoped.get(qNum);
      if (entry) return entry;
    }
  }

  const stemEx = params.stem.match(/\b(?:Exercice|Probl[eè]me)\s*(?:n\s*[°o]\s*)?(\d{1,3})\b/i);
  const stemQ = params.stem.match(/(?:^|\s)(?:Question\s*(?:n\s*[°o]\s*)?|Q)?(\d{1,2})\s*[.):\-–—]\s+/i);
  if (stemEx?.[1] && stemQ?.[1]) {
    const exact = params.companion.scoped.get(`ex${stemEx[1]}-q${stemQ[1]}`);
    if (exact) return exact;
  } else if (stemQ?.[1]) {
    const qNum = Number.parseInt(stemQ[1], 10);
    if (!params.companion.collisionNums.has(qNum)) {
      const entry = params.companion.unscoped.get(qNum);
      if (entry) return entry;
    }
  }

  return null;
}

export type MissingVisualOrContextReason =
  | 'visual_ref'
  | 'anaphoric_missing_data'
  | 'bare_imperative';

export interface MissingVisualOrContextResult {
  missing: boolean;
  reason: MissingVisualOrContextReason | null;
  matchedCue: string | null;
}

export interface MissingVisualOrContextOptions {
  hasImage?: boolean;
  sourcePageImageId?: string | null;
  imageUrl?: string | null;
  sourceQuestionRef?: string | null;
  explanation?: string | null;
  questionType?: 'QCM' | 'QCS' | 'QROC' | string;
}

const OPTION_IMAGE_PLACEHOLDER_RE =
  /^\s*(?:\[\s*(?:image|fig(?:ure)?|sch[eé]ma|courbe|photo|tableau|formule|structure|diagramme|dessin|graphique)\s*\]|\(?\s*voir\s+(?:la\s+|le\s+|l')?(?:figure|sch[eé]ma|courbe|tableau|diagramme|image|photo|dessin)\s*\)?)\s*$/i;

const COLOR_OR_BOLD_ONLY_KEY_RE =
  /\b(?:(?:r[eé]ponses?|propositions?|bonnes?\s+r[eé]ponses?|items?|corrig[eé]s?|corrections?|solutions?)\s+(?:en\s+(?:rouge|vert|bleu|gras|couleur|italique|jaune)|surlign[eé]e?s?|soulign[eé]e?s?|coch[eé]e?s?|entour[eé]e?s?|color[eé]e?s?)|(?:en\s+gras|surlign[eé]e?s?|en\s+rouge|en\s+vert)\s*[:=]\s*(?:r[eé]ponses?|vrai|exacte?s?|correcte?s?))\b/i;

/**
 * Detects PDF text cues indicating that QCM/QCS answer keys rely solely on
 * color, bold, or highlight styling (invisible to text-only extraction) and
 * therefore require multimodal source-page review.
 */
export function hasColorOrBoldOnlyKeyCue(rawText: string | null | undefined): boolean {
  if (!rawText) return false;
  return COLOR_OR_BOLD_ONLY_KEY_RE.test(rawText);
}

const EXTRA_EXPLICIT_VISUAL_REF_RE =
  /\b(?:spectres?(?:\s+(?:rmn|ir|uv|de\s+masse|ci[\s-]|suivants?|donn[eé]s?))?|fig\.\s*\d+|structures?\s+ci[\s-]+dessous|repr[eé]sentations?\s+(?:ci[\s-]|suivantes?|donn[eé]es?|illustr[eé]es?|sch[eé]matiques?)|dessin[eé]?s?\s+(?:ci[\s-]|suivants?|repr[eé]sent[eé]s?))\b/i;

const EXTRA_ARABIC_VISUAL_REF_RE = /(?:أدناه|ادناه|الشكل|الرسم|الجدول|المنحنى|المخطط|الصورة)/;

const BENIGN_CI_DESSOUS_OPTION_PROMPT_RE =
  /\b(?:les|des|aux|ces|vos|parmi\s+les)\s+(?:propositions?|affirmations?|r[eé]ponses?|assertions?|items?|mentions?|phrases?|combinaisons?|associations?|[eé]nonc[eé]s?)(?:\s+(?:exactes?|fausses?|correctes?|suivantes?|propos[eé]es?|donn[eé]es?))*\s+ci[\s-]+dessous\b/gi;

const ANAPHORIC_MISSING_DATA_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\bces\s+acides?\s+gras\b/i, label: 'ces acides gras' },
  { re: /\bces\s+lipides?\b/i, label: 'ces lipides' },
  { re: /\bces\s+glucides?\b/i, label: 'ces glucides' },
  { re: /\bces\s+oses?\b/i, label: 'ces oses' },
  { re: /\bces\s+acides?\s+amin[eé]s?\b/i, label: 'ces acides aminés' },
  { re: /\bces\s+prot[eé]ines?\b/i, label: 'ces protéines' },
  { re: /\bces\s+compos[eé]s?\b/i, label: 'ces composés' },
  { re: /\bces\s+mol[eé]cules?\b/i, label: 'ces molécules' },
  { re: /\bces\s+esp[eè]ces?\b/i, label: 'ces espèces' },
  { re: /\bces\s+solutions?\b/i, label: 'ces solutions' },
  { re: /\bces\s+r[eé]actions?\b/i, label: 'ces réactions' },
  { re: /\bcette\s+r[eé]action\b/i, label: 'cette réaction' },
  { re: /\bces\s+[eé]quations?\b/i, label: 'ces équations' },
  { re: /\b[eé]quations?\s+de\s+ces\b/i, label: 'équations de ces' },
  { re: /\bces\s+structures?\b/i, label: 'ces structures' },
  { re: /\bces\s+formules?\b/i, label: 'ces formules' },
  { re: /\bce\s+m[eé]canisme\b/i, label: 'ce mécanisme' },
  { re: /\bces\s+m[eé]canismes?\b/i, label: 'ces mécanismes' },
  { re: /\bce\s+cycle\b/i, label: 'ce cycle' },
  { re: /\bces\s+r[eé]sultats?\b/i, label: 'ces résultats' },
  { re: /\bces\s+donn[eé]es?\b/i, label: 'ces données' },
  { re: /\bce\s+compos[eé]\b/i, label: 'ce composé' },
  { re: /\bcette\s+mol[eé]cule\b/i, label: 'cette molécule' },
  { re: /\bcette\s+structure\b/i, label: 'cette structure' },
  { re: /\bcette\s+courbe\b/i, label: 'cette courbe' },
  { re: /\bce\s+tableau\b/i, label: 'ce tableau' },
  { re: /\bcet\s+[eé]quilibre\b/i, label: 'cet équilibre' },
  { re: /\bcet\s+ion\b/i, label: 'cet ion' },
  { re: /\bles\s+[eé]quations?\s+suivantes?\b/i, label: 'les équations suivantes' },
  { re: /\bles\s+r[eé]actions?\s+suivantes?\b/i, label: 'les réactions suivantes' },
  { re: /\bles\s+compos[eé]s?\s+suivants?\b/i, label: 'les composés suivants' },
  { re: /\bles\s+acides?\s+gras\s+suivants?\b/i, label: 'les acides gras suivants' },
  { re: /\bles\s+structures?\s+suivantes?\b/i, label: 'les structures suivantes' },
  { re: /\bles\s+courbes?\s+suivantes?\b/i, label: 'les courbes suivantes' },
  { re: /هذه\s+التفاعلات/, label: 'هذه التفاعلات' },
  { re: /هذه\s+الأحماض/, label: 'هذه الأحماض' },
  { re: /هذه\s+الجزيئات/, label: 'هذه الجزيئات' },
  { re: /هذه\s+المركبات/, label: 'هذه المركبات' },
  { re: /المعادلات\s+التالية/, label: 'المعادلات التالية' },
  { re: /(?<!(?:الاختيارات|الاقتراحات|العبارات|الإجابات)\s)التالية/, label: 'التالية' },
];

const BARE_IMPERATIVE_START_RE =
  /^(?:nommer|nommez|donner\s+le\s+nom|donnez\s+le\s+nom|compl[eé]ter|compl[eé]tez|[eé]quilibrer|[eé]quilibrez|indiquer\s+le\s+sens|indiquez\s+le\s+sens|classer\s+ces|classez\s+ces|comparer\s+ces|comparez\s+ces|identifier|identifiez|dessiner|dessinez|repr[eé]senter|repr[eé]sentez|[eé]crire\s+la\s+structure|[eé]crivez\s+la\s+structure|calculer|calculez)\b/i;

const INLINE_CHEM_OR_MATH_RE =
  /(?:→|⇌|↔|->|<=>|=|\+|−|\b(?:COOH|NH2|NH3|CH3|CH2|OH|H2O|H3O|ATP|ADP|NADH|NADPH|pKa|pKb|pH|Km|Vmax)\b|C\d+H\d+|\b[A-Z][a-z]?\d*(?:\s*[+-]|₁|₂|₃|₄|₅|₆|₇|₈|₉)|\b\d+[.,]?\d*\s*(?:mol(?:\/L|\.L-1)?|mmol(?:\/L)?|µmol|g\/L|mg\/L|mg\/dL|g\/mol|kJ|kcal|mL|dL|µL|L|cm|mm|nm|µm|°C|K|Pa|atm|bar|mmHg|M|mM|µM|N|V|mV|S\/m|%|s|min|h|Hz|Da|kDa)\b)/;

function hasInlineChemicalOrMathData(raw: string): boolean {
  if (!raw || !raw.trim()) return false;
  // Strip benign numbering headers like "Exercice 1 :", "Question 2 :", "(sens1 ou 2)"
  const cleaned = raw
    .replace(/\b(?:exercice|probl[eè]me|question|partie|td|tp|s[eé]rie)\s*(?:n\s*[°o]\s*)?\d+\b/gi, ' ')
    .replace(/\(\s*sens\s*\d+(?:\s*(?:ou|et|,|\/)\s*\d+)*\s*\)/gi, ' ');
  return INLINE_CHEM_OR_MATH_RE.test(cleaned);
}

function stripLeadingExercisePrefix(raw: string): string {
  return raw
    .replace(
      /^\s*(?:(?:exercice|probl[eè]me|td|tp|s[eé]rie)\s*(?:n\s*[°o]\s*)?\d+[^:\n—–-]*[:—–-]\s*)?(?:q(?:uestion)?\s*(?:n\s*[°o]\s*)?\d+\s*[.):\-–—]\s*|\d{1,2}\s*[.):\-–—]\s*)?/i,
      ''
    )
    .trim();
}

/**
 * Zero-Naked-Question Gate (Phase 9.10 + Phase 9.12 QCM/QCS precision fix):
 * Pure, deterministic detector identifying questions that reference missing visual
 * supports (diagrams, curves, tables, figures), anaphoric/demonstrative chemistry
 * entities without inline formulas/data, or bare short imperatives without inline data.
 *
 * For QCM/QCS with >= 3 non-empty, non-placeholder text options and NO explicit visual
 * reference, demonstrative phrases referencing the answer choices (e.g. "ces molécules",
 * "ces composés") are NOT flagged as missing diagrams.
 *
 * Returns `{ missing: false, ... }` when an image (`imageUrl` or `sourcePageImageId`)
 * is already attached.
 */
export function detectMissingVisualOrContext(
  stem: string,
  options?: ReadonlyArray<{ optionText?: string } | string>,
  context?: MissingVisualOrContextOptions,
  questionType?: 'QCM' | 'QCS' | 'QROC' | string
): MissingVisualOrContextResult {
  const hasAttachedImage = Boolean(
    context?.hasImage ||
      (context?.imageUrl && context.imageUrl.trim().length > 0) ||
      (context?.sourcePageImageId && context.sourcePageImageId.trim().length > 0)
  );
  if (hasAttachedImage) {
    return { missing: false, reason: null, matchedCue: null };
  }

  const trimmedStem = (stem ?? '').trim();
  if (!trimmedStem) {
    return { missing: false, reason: null, matchedCue: null };
  }

  const optionTexts = (options ?? []).map((o) => (typeof o === 'string' ? o : (o?.optionText ?? '')));

  // Phase 9.12 / 9.13: Detect blank or placeholder image options on QCM/QCS, and avoid
  // false-positive anaphoric / option-list "ci-dessous" flags when >= 3 self-contained
  // text options exist and NO explicit visual noun is present.
  const effectiveTypeRaw = String(questionType ?? context?.questionType ?? '')
    .trim()
    .toUpperCase();
  const isMcq = effectiveTypeRaw === 'QCM' || effectiveTypeRaw === 'QCS';
  const hasPlaceholderOption = isMcq
    ? optionTexts.some((t) => {
        const cleaned = t.trim();
        return cleaned.length > 0 && OPTION_IMAGE_PLACEHOLDER_RE.test(cleaned);
      })
    : false;
  const nonEmptyTextOptions = optionTexts.filter((t) => t.trim().length > 0).length;
  const isSelfContainedMcq = isMcq && !hasPlaceholderOption && nonEmptyTextOptions >= 3;

  // (a) Explicit visual references (FR + AR), reusing questionRequiresDiagram rules
  if (
    questionRequiresDiagram(
      trimmedStem,
      optionTexts.map((optionText) => ({ optionText })),
      { allowOptionEntityCiDessous: isSelfContainedMcq }
    )
  ) {
    return { missing: true, reason: 'visual_ref', matchedCue: 'diagram_ref' };
  }

  const stemWithoutBenignLists = trimmedStem.replace(BENIGN_CI_DESSOUS_OPTION_PROMPT_RE, ' ');
  const extraVisMatch = stemWithoutBenignLists.match(EXTRA_EXPLICIT_VISUAL_REF_RE);
  if (extraVisMatch?.[0]) {
    return { missing: true, reason: 'visual_ref', matchedCue: extraVisMatch[0] };
  }
  const extraArMatch = stemWithoutBenignLists.match(EXTRA_ARABIC_VISUAL_REF_RE);
  if (extraArMatch?.[0]) {
    return { missing: true, reason: 'visual_ref', matchedCue: extraArMatch[0] };
  }

  if (isMcq) {
    if (hasPlaceholderOption) {
      return { missing: true, reason: 'visual_ref', matchedCue: 'option_image_placeholder' };
    }
    if (nonEmptyTextOptions >= 3) {
      return { missing: false, reason: null, matchedCue: null };
    }
  }

  // Check if stem (or options when multi-choice options hold formulas/reactions) contains inline chemical/math data
  const combinedInlineDataCheck =
    hasInlineChemicalOrMathData(trimmedStem) ||
    (optionTexts.length >= 2 && optionTexts.some((t) => hasInlineChemicalOrMathData(t)));

  // (b) Demonstrative/anaphoric missing-data cues when lacking inline chemical/math data
  if (!combinedInlineDataCheck) {
    for (const pattern of ANAPHORIC_MISSING_DATA_PATTERNS) {
      const m = trimmedStem.match(pattern.re);
      if (m) {
        return {
          missing: true,
          reason: 'anaphoric_missing_data',
          matchedCue: pattern.label,
        };
      }
    }
  }

  // (c) Bare imperative stems (< 80 chars) without inline formula/reaction/data values
  const coreStem = stripLeadingExercisePrefix(trimmedStem);
  if (coreStem.length > 0 && coreStem.length < 80 && !hasInlineChemicalOrMathData(coreStem)) {
    const impMatch = coreStem.match(BARE_IMPERATIVE_START_RE);
    if (impMatch?.[0]) {
      return {
        missing: true,
        reason: 'bare_imperative',
        matchedCue: impMatch[0],
      };
    }
  }

  return { missing: false, reason: null, matchedCue: null };
}




