export type SortableRevisionType = 'cours' | 'td' | 'tp' | 'exam' | 'qcm_bank';
export type SortableSessionType = 'normale' | 'rattrapage' | null | undefined;

export interface NumericOrderInfo {
  groupNum: number | null;
  subNum: number | null;
  isCorrection: boolean;
}

const frenchNaturalCollator = new Intl.Collator('fr', {
  numeric: true,
  sensitivity: 'base',
});

export function normalizeForClassification(raw: string | null | undefined): string {
  return String(raw ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\bt\s*\.\s*d\.?(?![a-z])/g, ' td ')
    .replace(/\bt\s*\.\s*p\.?(?![a-z])/g, ' tp ')
    .replace(/\be\s*\.\s*m\s*\.\s*d\.?(?![a-z])/g, ' emd ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isCorrectionTitle(raw: string | null | undefined): boolean {
  const norm = normalizeForClassification(raw);
  if (!norm) return false;
  return /\b(corrige|corriges|correction|corrections|solution|solutions|corr|reponses?)\b/.test(
    norm
  );
}

/**
 * Extracts natural chapter/TD/TP numbers from titles and filenames.
 * Prioritizes explicit type tags (e.g. `1-1-TD6-Electrophorese.pdf` -> 6,
 * `Cours 10 - Osmométrie.pdf` -> 10) before falling back to leading digits.
 */
export function extractNumericOrder(
  rawTitle: string | null | undefined,
  resourceType?: SortableRevisionType
): NumericOrderInfo {
  const norm = normalizeForClassification(rawTitle);
  const isCorrection = isCorrectionTitle(rawTitle);
  if (!norm) {
    return { groupNum: null, subNum: null, isCorrection };
  }

  // Type-specific markers take top priority
  if (resourceType === 'td') {
    const m = norm.match(
      /\b(?:td|serie|exo|exos|exercice|exercices)\s*(?:n|no|num|numero)?\s*0*([0-9]{1,3})(?:\s+0*([0-9]{1,2}))?\b/
    );
    if (m) {
      return {
        groupNum: Number(m[1]),
        subNum: m[2] ? Number(m[2]) : null,
        isCorrection,
      };
    }
    const compact = norm.match(/\btd0*([0-9]{1,3})\b/);
    if (compact) {
      return { groupNum: Number(compact[1]), subNum: null, isCorrection };
    }
  }

  if (resourceType === 'tp') {
    const m = norm.match(
      /\b(?:tp|manip|manipulation)\s*(?:n|no|num|numero)?\s*0*([0-9]{1,3})(?:\s+0*([0-9]{1,2}))?\b/
    );
    if (m) {
      return {
        groupNum: Number(m[1]),
        subNum: m[2] ? Number(m[2]) : null,
        isCorrection,
      };
    }
    const compact = norm.match(/\btp0*([0-9]{1,3})\b/);
    if (compact) {
      return { groupNum: Number(compact[1]), subNum: null, isCorrection };
    }
  }

  if (resourceType === 'cours') {
    const m = norm.match(
      /\b(?:chapitre|chap|ch|cours|cour|lecon|lesson|module|partie)\s*(?:n|no|num|numero)?\s*0*([0-9]{1,3})(?:\s+0*([0-9]{1,2}))?\b/
    );
    if (m) {
      return {
        groupNum: Number(m[1]),
        subNum: m[2] ? Number(m[2]) : null,
        isCorrection,
      };
    }
  }

  // Fallback: leading numeric prefix (e.g. `1 - ...`, `1.2 ...`, `10_...`)
  const leading = String(rawTitle ?? '')
    .trim()
    .match(/^0*([0-9]{1,3})(?:[.\-_]0*([0-9]{1,2}))?(?=[\s.\-_):]|$)/);
  if (leading) {
    const main = Number(leading[1]);
    // Ignore 4-digit years
    if (main < 1900) {
      return {
        groupNum: main,
        subNum: leading[2] ? Number(leading[2]) : null,
        isCorrection,
      };
    }
  }

  return { groupNum: null, subNum: null, isCorrection };
}

export function compareNaturalTitle(a: string, b: string): number {
  return frenchNaturalCollator.compare(a, b);
}

export interface SortableRevisionItem {
  title: string;
  chapterOrder?: number | null;
  examYear?: number | null;
  sessionType?: SortableSessionType;
}

export function sortRevisionResourcesByTab<T extends SortableRevisionItem>(
  items: T[],
  tab: SortableRevisionType
): T[] {
  const copy = [...items];

  if (tab === 'exam') {
    copy.sort((a, b) => {
      const ya = typeof a.examYear === 'number' ? a.examYear : -1;
      const yb = typeof b.examYear === 'number' ? b.examYear : -1;
      if (ya !== yb) return yb - ya;

      const rankSession = (s: SortableSessionType) =>
        s === 'normale' ? 0 : s === 'rattrapage' ? 1 : 2;
      const sa = rankSession(a.sessionType);
      const sb = rankSession(b.sessionType);
      if (sa !== sb) return sa - sb;

      const ca = isCorrectionTitle(a.title) ? 1 : 0;
      const cb = isCorrectionTitle(b.title) ? 1 : 0;
      if (ca !== cb) return ca - cb;

      return compareNaturalTitle(a.title, b.title);
    });
    return copy;
  }

  copy.sort((a, b) => {
    const oa = extractNumericOrder(a.title, tab);
    const ob = extractNumericOrder(b.title, tab);

    const numA =
      oa.groupNum !== null
        ? oa.groupNum
        : typeof a.chapterOrder === 'number' && a.chapterOrder > 0
          ? a.chapterOrder
          : Number.POSITIVE_INFINITY;
    const numB =
      ob.groupNum !== null
        ? ob.groupNum
        : typeof b.chapterOrder === 'number' && b.chapterOrder > 0
          ? b.chapterOrder
          : Number.POSITIVE_INFINITY;

    if (numA !== numB) return numA - numB;

    // Pair corrigé right after its matching TD/TP/Cours
    if (tab === 'td' || tab === 'tp') {
      const corrA = oa.isCorrection ? 1 : 0;
      const corrB = ob.isCorrection ? 1 : 0;
      if (corrA !== corrB) return corrA - corrB;
    }

    const subA = oa.subNum !== null ? oa.subNum : Number.POSITIVE_INFINITY;
    const subB = ob.subNum !== null ? ob.subNum : Number.POSITIVE_INFINITY;
    if (subA !== subB) return subA - subB;

    return compareNaturalTitle(a.title, b.title);
  });

  return copy;
}
