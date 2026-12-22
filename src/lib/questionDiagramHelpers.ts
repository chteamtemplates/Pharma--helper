export const MISSING_DIAGRAM_MARKER = '[missing_diagram]';
export const NEEDS_VERIFICATION_MARKER = '[answer_key_needs_verification]';
export const MAX_QUESTION_IMAGE_DATA_URL_LENGTH = 2_800_000;
export const MAX_QUESTION_IMAGE_BYTES = 2 * 1024 * 1024;

const MISSING_DIAGRAM_MARKER_RE = /\[missing_diagram\]\s*/gi;
const NEEDS_VERIFICATION_MARKER_RE = /\[answer_key_needs_verification\]\s*/gi;

const SAFE_RASTER_DATA_URL_RE =
  /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_ASSET_PATH_RE = /^\/assets\/[A-Za-z0-9._~!$&'()*+,;=:@/%-]+$/;

export function hasMissingDiagramMarker(explanation: string | null | undefined): boolean {
  if (!explanation) return false;
  return /\[missing_diagram\]/i.test(explanation);
}

export function stripMissingDiagramMarker(explanation: string | null | undefined): string {
  if (!explanation) return '';
  return explanation.replace(MISSING_DIAGRAM_MARKER_RE, '').replace(/\s{2,}/g, ' ').trim();
}

export function prependMissingDiagramMarker(explanation: string | null | undefined): string {
  const cleaned = stripMissingDiagramMarker(explanation);
  return cleaned ? `${MISSING_DIAGRAM_MARKER} ${cleaned}` : MISSING_DIAGRAM_MARKER;
}

export function hasNeedsVerificationMarker(explanation: string | null | undefined): boolean {
  if (!explanation) return false;
  return /\[answer_key_needs_verification\]/i.test(explanation);
}

export function stripNeedsVerificationMarker(explanation: string | null | undefined): string {
  if (!explanation) return '';
  return explanation.replace(NEEDS_VERIFICATION_MARKER_RE, '').replace(/\s{2,}/g, ' ').trim();
}

export function prependNeedsVerificationMarker(explanation: string | null | undefined): string {
  const withoutNeeds = stripNeedsVerificationMarker(explanation);
  if (hasMissingDiagramMarker(withoutNeeds)) {
    const rest = stripMissingDiagramMarker(withoutNeeds);
    return rest
      ? `${MISSING_DIAGRAM_MARKER} ${NEEDS_VERIFICATION_MARKER} ${rest}`
      : `${MISSING_DIAGRAM_MARKER} ${NEEDS_VERIFICATION_MARKER}`;
  }
  return withoutNeeds ? `${NEEDS_VERIFICATION_MARKER} ${withoutNeeds}` : NEEDS_VERIFICATION_MARKER;
}

export function formatCleanQuestionExplanation(explanation: string | null | undefined): string {
  if (!explanation) return '';
  return explanation
    .replace(MISSING_DIAGRAM_MARKER_RE, '')
    .replace(NEEDS_VERIFICATION_MARKER_RE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Strips stray PDF extraction answer-key cues appended at the end of QCM/QCS option lines
 * (e.g. "lactose R :" -> "lactose", "glycogène Rép :" -> "glycogène").
 */
export function stripTrailingOptionAnswerCue(rawText: string): string {
  if (!rawText) return '';
  return rawText
    .replace(/(?:\s+(?:R|R[eé]p\.?|r[eé]p\.?|REP)\s*:)+\s*$/g, '')
    .trim();
}

/**
 * Normalizes minor French/Arabic whitespace, dashes, and accents for deterministic matching.
 */
function normalizeForDiagramCheck(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`´]/g, "'")
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const BENIGN_CI_DESSOUS_OPTION_LIST_RE =
  /\b(?:les|des|aux|ces|vos|parmi\s+les)\s+(?:propositions?|affirmations?|reponses?|assertions?|items?|mentions?|phrases?|combinaisons?|associations?|enonces?|caracteres?|criteres?|proprietes?|conditions?|mots?|termes?)(?:\s+(?:exactes?|fausses?|correctes?|suivantes?|proposees?|donnees?))*\s+ci[\s-]+dessous\b/g;

const BENIGN_PROPOSITION_CI_DESSOUS_RE =
  /\b(?:propositions?|affirmations?|reponses?|assertions?|items?|combinaisons?)\s+ci[\s-]+dessous\b/g;

const STRONG_VISUAL_DEICTIC_RE = /\bci[\s-]+(?:dessous|contre)\b/;

const DIAGRAM_NOUN_PATTERNS: RegExp[] = [
  /\bschemas?\b/,
  /\bdiagrammes?\b/,
  /\bgraphes?\b/,
  /\bgraphiques?\b/,
  /\bcliches?\b/,
  /\bradiographies?\b/,
  /\belectrophoregrammes?\b/,
  /\bchromatogrammes?\b/,
  /\bspectrogrammes?\b/,
  /\b(?:la|cette|une|d'apres\s+la|sur\s+la|voir\s+(?:la\s+)?)\s*figure\b/,
  /\bfigures?\s*(?:\d+|ci[\s-]|suivantes?|annexees?|jointes?|representees?)\b/,
  /\b(?:la|cette|une)\s+courbe\s+(?:ci[\s-]|suivante|representee|donnee|tracee|d'apres)\b/,
  /\b(?:observez|analysez|interpretez|voir|d'apres|sur)\s+(?:la\s+|cette\s+)?courbe\b/,
  /\bcourbes?\s+(?:ci[\s-]|suivantes?|representees?)\b/,
  /\bmolecules?\s+(?:chimiques?\s+)?(?:representees?|suivantes?|dessinees?|illustrees?|ci[\s-])\b/,
  /\bcette\s+molecule\b/,
  /\b(?:structures?|formules?|composes?)\s+(?:chimiques?\s+)?(?:representees?|suivantes?|dessinees?|illustrees?|ci[\s-])\b/,
  /\bcette\s+(?:structure|formule)\b/,
  /\btableaux?\s+(?:ci[\s-]|suivants?|representes?)\b/,
  /\b(?:image|photo|photographie|dessin|illustration|micrographie)\s+(?:ci[\s-]|suivante|representee|annexee)\b/,
  /\b(?:cette|l')\s*(?:image|photographie|illustration|micrographie)\b/,
];

const ARABIC_DIAGRAM_PATTERNS: RegExp[] = [
  /الرسم\s+(?:التالي|ادناه|أدناه|الموضح|المقابل|البياني)/,
  /الشكل\s+(?:التالي|ادناه|أدناه|الموضح|المقابل)/,
  /الجزيئة\s+(?:التالية|ادناه|أدناه|الموضحة|المقابلة)/,
  /البنية\s+(?:التالية|ادناه|أدناه|الموضحة|المقابلة)/,
  /المنحنى\s+(?:التالي|ادناه|أدناه|الموضح|المقابل)/,
  /المخطط\s+(?:التالي|ادناه|أدناه|الموضح|المقابل)/,
  /الصورة\s+(?:التالية|ادناه|أدناه|الموضحة|المقابلة)/,
  /الجدول\s+(?:التالي|ادناه|أدناه)/,
];

const OPTION_DIAGRAM_PATTERNS: RegExp[] = [
  /\bci[\s-]+contre\b/,
  /\b(?:schema|figure|courbe|diagramme|graphe|image|tableau)\s+ci[\s-]+(?:dessous|contre)\b/,
  /\bmolecules?\s+representees?\b/,
  /\bstructures?\s+representees?\b/,
];

const BENIGN_MCQ_OPTION_ENTITY_CI_DESSOUS_RE =
  /\b(?:parmi\s+les\s+(?:molecules?|composes?|substances?|enzymes?|acides?\s+amines?|lipides?|glucides?|oses?|proteines?|medicaments?|hormones?|vitamines?|elements?|ions?|structures?\s+biochimiques?|reactions?|voies?\s+metaboliques?|mecanismes?|pathologies?|facteurs?|agents?|organites?|cellules?|bacteries?|virus|plantes?|especes?|parametres?|methodes?|techniques?)(?:\s+[a-z0-9'-]+){0,4}\s+ci[\s-]+dessous(?:\s+(?:lesquel(?:le)?s?|laquelle|lequel|quel(?:le)?s?))?|ci[\s-]+dessous\s+(?:lesquel(?:le)?s?|laquelle|lequel|quel(?:le)?s?))\b/g;

/**
 * Deterministic check for questions whose stem (or options) explicitly depend on
 * an embedded chemical structure, curve, figure, radiograph, or table that was
 * dropped during text-only PDF extraction.
 */
export function questionRequiresDiagram(
  stem: string,
  options?: Array<{ optionText?: string }> | string[],
  config?: { allowOptionEntityCiDessous?: boolean }
): boolean {
  const normalizedStem = normalizeForDiagramCheck(stem ?? '');
  if (normalizedStem) {
    let stemWithoutBenignLists = normalizedStem
      .replace(BENIGN_CI_DESSOUS_OPTION_LIST_RE, ' ')
      .replace(BENIGN_PROPOSITION_CI_DESSOUS_RE, ' ');

    if (config?.allowOptionEntityCiDessous) {
      stemWithoutBenignLists = stemWithoutBenignLists.replace(
        BENIGN_MCQ_OPTION_ENTITY_CI_DESSOUS_RE,
        ' '
      );
    }

    if (STRONG_VISUAL_DEICTIC_RE.test(stemWithoutBenignLists)) {
      return true;
    }

    const diagramPatternTarget = config?.allowOptionEntityCiDessous
      ? stemWithoutBenignLists
      : normalizedStem;
    for (const pattern of DIAGRAM_NOUN_PATTERNS) {
      if (pattern.test(diagramPatternTarget)) {
        return true;
      }
    }

    for (const arPattern of ARABIC_DIAGRAM_PATTERNS) {
      if (arPattern.test(stem)) {
        return true;
      }
    }
  }

  if (options && options.length > 0) {
    for (const item of options) {
      const optRaw = typeof item === 'string' ? item : (item?.optionText ?? '');
      const normalizedOpt = normalizeForDiagramCheck(optRaw);
      if (!normalizedOpt) continue;
      for (const optPattern of OPTION_DIAGRAM_PATTERNS) {
        if (optPattern.test(normalizedOpt)) {
          return true;
        }
      }
      for (const arPattern of ARABIC_DIAGRAM_PATTERNS) {
        if (arPattern.test(optRaw)) {
          return true;
        }
      }
    }
  }

  return false;
}

export type ImageUrlValidationResult =
  | { valid: true; value: string | null }
  | { valid: false; error: string };

/**
 * Strictly validates an optional question image URL or base64 data URL.
 * Allows ONLY raster data URLs (png/jpeg/jpg/webp/gif), safe relative /assets/... paths,
 * or safe https:// URLs. Rejects javascript:, vbscript:, data:text/html, and SVG payloads.
 */
export function validateSafeQuestionImageUrl(
  raw: string | null | undefined
): ImageUrlValidationResult {
  if (raw === null || raw === undefined) {
    return { valid: true, value: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, value: null };
  }
  if (/[\u0000-\u001F\u007F]/.test(trimmed) || /\s/.test(trimmed)) {
    return {
      valid: false,
      error: 'Image URL must not contain whitespace or control characters.',
    };
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:text/') ||
    lower.includes('image/svg+xml') ||
    lower.startsWith('data:image/svg')
  ) {
    return {
      valid: false,
      error: 'Unsupported or unsafe image format (SVG, HTML, and script URLs are blocked).',
    };
  }

  if (lower.startsWith('data:')) {
    if (!SAFE_RASTER_DATA_URL_RE.test(trimmed)) {
      return {
        valid: false,
        error: 'Only PNG, JPEG, WebP, or GIF base64 data URLs are allowed.',
      };
    }
    if (trimmed.length > MAX_QUESTION_IMAGE_DATA_URL_LENGTH) {
      return {
        valid: false,
        error: 'Attached image exceeds the 2 MB size limit.',
      };
    }
    return { valid: true, value: trimmed };
  }

  if (trimmed.startsWith('/assets/')) {
    if (trimmed.includes('..') || !SAFE_ASSET_PATH_RE.test(trimmed)) {
      return { valid: false, error: 'Invalid /assets/ image path.' };
    }
    return { valid: true, value: trimmed };
  }

  if (lower.startsWith('https://')) {
    if (trimmed.length > 2048) {
      return { valid: false, error: 'Image HTTPS URL is too long.' };
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'https:') {
        return { valid: false, error: 'Image URL must use HTTPS.' };
      }
      return { valid: true, value: trimmed };
    } catch {
      return { valid: false, error: 'Malformed HTTPS image URL.' };
    }
  }

  return {
    valid: false,
    error: 'Image must be an uploaded PNG/JPEG/WebP/GIF image, /assets/ path, or HTTPS URL.',
  };
}
