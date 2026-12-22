/**
 * Phase 9.13 Pure Forensic Helpers:
 * - Deterministic source-page text-overlap & cross-module contamination detection
 * - Safe auto-attach threshold gating (prevents blind page attachment like Q26 -> Genetics Page 6)
 * - Answer-key archaeology parser (trailing key tables & styled-cue summaries)
 * - QCM/QCS hygiene scanner (fuzzy near-duplicates, external Medicine/Dentaire provenance,
 *   singular QCM -> QCS candidates, safe OCR typo fixes)
 * - Exact AI QA audit banner sum reconciliation (sum(all buckets) === batchTotal)
 */

export type SourcePageIntegrityVerdict =
  | 'verified_match'
  | 'suspicious_low_overlap'
  | 'confirmed_mismatch'
  | 'no_text_layer_unverified';

export interface TopicDomainProfile {
  domain: string;
  matchedTerms: string[];
}

export interface SourcePageOverlapResult {
  verdict: SourcePageIntegrityVerdict;
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  questionDomains: string[];
  pageDomains: string[];
  crossDomainConflict: boolean;
  reason: string;
  suggestedPageNumber: number | null;
  suggestedPageOverlapRatio: number | null;
}

export interface AutoAttachConfidenceResult {
  allowed: boolean;
  pageNumber: number | null;
  overlapRatio: number;
  matchedTokenCount: number;
  totalQuestionTokens: number;
  crossDomainConflict: boolean;
  reason: string;
}

const MATCH_STOP_WORDS = new Set([
  'dans',
  'pour',
  'avec',
  'sans',
  'sous',
  'sur',
  'par',
  'est',
  'sont',
  'les',
  'des',
  'une',
  'aux',
  'ces',
  'cet',
  'cette',
  'qui',
  'que',
  'quoi',
  'quel',
  'quelle',
  'quels',
  'quelles',
  'donner',
  'donnez',
  'nommer',
  'nommez',
  'calculer',
  'calculez',
  'expliquer',
  'expliquez',
  'indiquer',
  'indiquez',
  'completer',
  'completez',
  'definir',
  'definissez',
  'citer',
  'citez',
  'question',
  'exercice',
  'probleme',
  'qroc',
  'qcm',
  'qcs',
  'reponse',
  'reponses',
  'corrige',
  'corriges',
  'proposition',
  'propositions',
  'affirmation',
  'affirmations',
  'exacte',
  'exactes',
  'fausse',
  'fausses',
  'vraie',
  'vraies',
  'vrai',
  'faux',
  'parmi',
  'dessous',
  'suivant',
  'suivante',
  'suivants',
  'suivantes',
  'concernant',
  'propos',
  'page',
  'tout',
  'tous',
  'toute',
  'toutes',
  'plus',
  'moins',
  'etre',
  'avoir',
  'faire',
  'peut',
  'peuvent',
  'entre',
  'vers',
  'comme',
  'donc',
  'mais',
  'elle',
  'elles',
  'leur',
  'leurs',
  'autre',
  'autres',
  'seule',
  'seul',
  'aucun',
  'aucune',
  'chez',
  'apres',
  'avant',
]);

/**
 * Curated pharmacy-curriculum domain fingerprints for deterministic cross-topic
 * contamination detection (e.g., Biochimie "cycle d'urée" attached to Génétique
 * "nucléosomes / chromatine / ARNm / ADN / réplication").
 */
const DOMAIN_FINGERPRINTS: Record<string, ReadonlyArray<string>> = {
  genetique: [
    'nucleosome',
    'nucleosomes',
    'chromatine',
    'histone',
    'histones',
    'arnm',
    'arnt',
    'arnr',
    'adn',
    'polymerase',
    'polymerases',
    'replication',
    'procaryote',
    'procaryotes',
    'eucaryote',
    'transcription',
    'traduction',
    'codon',
    'anticodon',
    'intron',
    'exon',
    'epissage',
    'operon',
    'telomere',
    'chromosome',
    'chromosomes',
    'mitose',
    'meiose',
    'genotype',
    'phenotype',
    'allele',
    'alleles',
    'mutagene',
    'helicase',
    'okazaki',
    'ribosome',
    'nucleotidique',
    'brin',
    'appariement',
  ],
  biochimie_metabolisme: [
    'uree',
    'glycolyse',
    'neoglucogenese',
    'krebs',
    'pyruvate',
    'hexokinase',
    'phosphofructokinase',
    'glucides',
    'glucide',
    'lipides',
    'lipide',
    'cholesterol',
    'triglyceride',
    'phospholipide',
    'lipoproteine',
    'beta oxydation',
    'acides amines',
    'acide amine',
    'peptidique',
    'ornithine',
    'citrulline',
    'argininosuccinate',
    'arginine',
    'carbamyl',
    'ammoniac',
    'catabolisme',
    'anabolisme',
    'enzyme',
    'enzymes',
    'michaelis',
    'lineweaver',
    'glucose',
    'fructose',
    'galactose',
    'maltose',
    'saccharose',
    'lactose',
    'glycogene',
    'ketone',
    'cetonique',
    'acetyle coa',
    'acetyl coa',
    'mitochondriale',
  ],
  chimie_analytique: [
    'chromatographie',
    'spectrophotometrie',
    'spectrometre',
    'beer lambert',
    'absorbance',
    'longueur onde',
    'phmetrie',
    'titrage',
    'dosage',
    'potentiometrie',
    'conductimetrie',
    'polarimetrie',
    'fluorimetrie',
    'elution',
    'electrophorese',
    'electrodes',
    'etalonnage',
    'henderson',
    'tampon',
    'pka',
    'pkb',
  ],
  chimie_minerale: [
    'periodicite',
    'orbitales',
    'ionisation',
    'electronegativite',
    'halogenes',
    'alcalins',
    'alcalino',
    'metaux de transition',
    'complexation',
    'ligand',
    'ligands',
    'cristallin',
    'silicates',
    'azote',
    'phosphore',
    'soufre',
    'oxydoreduction',
    'nernst',
    'redox',
    'solubilite',
    'precipitation',
  ],
  botanique: [
    'angiosperme',
    'angiospermes',
    'gymnosperme',
    'gymnospermes',
    'pteridophyte',
    'bryophyte',
    'chlorophylle',
    'photosynthese',
    'xyleme',
    'phloeme',
    'stomate',
    'stomates',
    'racine',
    'tige',
    'feuille',
    'fleur',
    'etamine',
    'carpelle',
    'inflorescence',
    'cotyledon',
    'dicotyledone',
    'monocotyledone',
    'algue',
    'champignon',
    'mycelium',
    'thalle',
    'sporange',
    'archegone',
    'pollen',
    'ovule',
  ],
  physiopathologie: [
    'asthme',
    'bpco',
    'dyspnee',
    'hypoxie',
    'hypercapnie',
    'insuffisance cardiaque',
    'insuffisance renale',
    'insuffisance respiratoire',
    'coronarienne',
    'infarctus',
    'oedeme',
    'inflammation',
    'hematose',
    'acidose',
    'alcalose',
    'diabete',
    'hypertension',
    'ischemique',
    'anemie',
    'hemostase',
    'thrombose',
    'embolie',
    'choc',
    'diurese',
  ],
  biophysique: [
    'radioactivite',
    'isotope',
    'isotopes',
    'rayonnement',
    'becquerel',
    'sievert',
    'gray',
    'dosimetrie',
    'attenuation',
    'demi vie',
    'optique',
    'refraction',
    'dioptrie',
    'lentille',
    'polarisation',
    'biopotentiel',
    'ultrason',
    'doppler',
    'rmn',
    'osmose',
    'pression osmotique',
    'viscosite',
    'poiseuille',
    'laplace',
  ],
};

export function normalizeForensicText(raw: string | null | undefined): string {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, ' ')
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function tokenizeForensicText(raw: string | null | undefined): string[] {
  const norm = normalizeForensicText(raw);
  if (!norm) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of norm.split(' ')) {
    if (tok.length < 3) continue;
    if (MATCH_STOP_WORDS.has(tok)) continue;
    if (/^\d+$/.test(tok)) continue;
    if (!seen.has(tok)) {
      seen.add(tok);
      out.push(tok);
    }
  }
  return out;
}

export function detectTopicDomains(raw: string | null | undefined): TopicDomainProfile[] {
  const norm = ` ${normalizeForensicText(raw)} `;
  if (norm.trim().length < 3) return [];
  const profiles: TopicDomainProfile[] = [];
  for (const [domain, terms] of Object.entries(DOMAIN_FINGERPRINTS)) {
    const matchedTerms: string[] = [];
    for (const term of terms) {
      const needle = ` ${term} `;
      if (norm.includes(needle)) {
        matchedTerms.push(term);
      }
    }
    if (matchedTerms.length > 0) {
      profiles.push({ domain, matchedTerms });
    }
  }
  profiles.sort((a, b) => b.matchedTerms.length - a.matchedTerms.length);
  return profiles;
}

function mapModuleHintToDomain(moduleCodeOrTitle: string | null | undefined): string | null {
  const norm = normalizeForensicText(moduleCodeOrTitle);
  if (!norm) return null;
  if (norm.includes('genet')) return 'genetique';
  if (norm.includes('bioch')) return 'biochimie_metabolisme';
  if (norm.includes('analyt')) return 'chimie_analytique';
  if (norm.includes('miner')) return 'chimie_minerale';
  if (norm.includes('botan')) return 'botanique';
  if (norm.includes('physiopath')) return 'physiopathologie';
  if (norm.includes('biophys')) return 'biophysique';
  return null;
}

function computeTokenOverlap(
  questionTokens: ReadonlyArray<string>,
  pageNorm: string,
  pageTokenSet: ReadonlySet<string>
): { matchedCount: number; ratio: number } {
  if (questionTokens.length === 0) return { matchedCount: 0, ratio: 0 };
  let matched = 0;
  for (const tok of questionTokens) {
    if (pageTokenSet.has(tok) || (tok.length >= 5 && pageNorm.includes(tok))) {
      matched += 1;
    }
  }
  return {
    matchedCount: matched,
    ratio: Number((matched / questionTokens.length).toFixed(3)),
  };
}

/**
 * Deterministic verifier comparing a question (stem + options + module + source ref)
 * against its attached PDF page text (and optional full-PDF pageTexts array to suggest
 * the true page number when offset/mismatched).
 */
export function classifySourcePageMatch(input: {
  stem: string;
  options?: ReadonlyArray<{ optionText?: string } | string>;
  moduleCode?: string | null;
  moduleTitleFr?: string | null;
  sourceQuestionRef?: string | null;
  attachedPageNumber?: number | null;
  attachedPageText: string | null | undefined;
  attachedFileName?: string | null;
  allPageTexts?: ReadonlyArray<string>;
}): SourcePageOverlapResult {
  const rawPageText = (input.attachedPageText ?? '').trim();
  const pageNorm = normalizeForensicText(rawPageText);
  const pageTokens = tokenizeForensicText(rawPageText);
  const pageTokenSet = new Set(pageTokens);

  const optText = (input.options ?? [])
    .map((o) => (typeof o === 'string' ? o : (o?.optionText ?? '')))
    .join(' ');
  const questionTokens = tokenizeForensicText(`${input.stem ?? ''} ${optText}`).slice(0, 28);

  const qDomainProfiles = detectTopicDomains(
    `${input.stem ?? ''} ${optText} ${input.sourceQuestionRef ?? ''}`
  );
  const moduleDomain =
    mapModuleHintToDomain(input.moduleCode) ?? mapModuleHintToDomain(input.moduleTitleFr);
  const qDomains = Array.from(
    new Set([
      ...qDomainProfiles.map((p) => p.domain),
      ...(moduleDomain ? [moduleDomain] : []),
    ])
  );

  // Detect filename-level cross-module mismatch even when page text is absent
  const fileDomains = detectTopicDomains(input.attachedFileName);
  const filenameModuleDomain = mapModuleHintToDomain(input.attachedFileName);
  const effectiveFileDomains = Array.from(
    new Set([
      ...fileDomains.map((p) => p.domain),
      ...(filenameModuleDomain ? [filenameModuleDomain] : []),
    ])
  );

  const pageDomainProfiles = detectTopicDomains(rawPageText);
  const strongPageDomains = pageDomainProfiles
    .filter((p) => p.matchedTerms.length >= 2)
    .map((p) => p.domain);
  const pageDomains = pageDomainProfiles.map((p) => p.domain);

  if (pageNorm.length < 40) {
    // No readable text layer on the attached page: check file-name level conflict only
    const fileConflict = Boolean(
      moduleDomain &&
        effectiveFileDomains.length > 0 &&
        !effectiveFileDomains.includes(moduleDomain)
    );
    if (fileConflict) {
      return {
        verdict: 'confirmed_mismatch',
        overlapRatio: 0,
        matchedTokenCount: 0,
        totalQuestionTokens: questionTokens.length,
        questionDomains: qDomains,
        pageDomains: effectiveFileDomains,
        crossDomainConflict: true,
        reason: `Fichier incohérent avec le module (${moduleDomain} vs ${effectiveFileDomains.join(', ')})`,
        suggestedPageNumber: null,
        suggestedPageOverlapRatio: null,
      };
    }
    return {
      verdict: 'no_text_layer_unverified',
      overlapRatio: 0,
      matchedTokenCount: 0,
      totalQuestionTokens: questionTokens.length,
      questionDomains: qDomains,
      pageDomains: [],
      crossDomainConflict: false,
      reason: 'Page sans couche texte exploitable (scan / image) — vérification visuelle requise.',
      suggestedPageNumber: null,
      suggestedPageOverlapRatio: null,
    };
  }

  const { matchedCount, ratio } = computeTokenOverlap(questionTokens, pageNorm, pageTokenSet);

  // Cross-domain conflict: page strongly belongs to a DIFFERENT domain than question/module
  const crossDomainConflict =
    strongPageDomains.length > 0 &&
    qDomains.length > 0 &&
    !strongPageDomains.some((pd) => qDomains.includes(pd));

  // Optional search across all pages in the same PDF to suggest true page_number
  let suggestedPageNumber: number | null = null;
  let suggestedPageOverlapRatio: number | null = null;
  if (input.allPageTexts && input.allPageTexts.length > 1) {
    let bestPage = -1;
    let bestRatio = ratio;
    let bestMatched = matchedCount;
    for (let i = 0; i < input.allPageTexts.length; i += 1) {
      const pNum = i + 1;
      if (pNum === input.attachedPageNumber) continue;
      const candNorm = normalizeForensicText(input.allPageTexts[i]);
      if (candNorm.length < 25) continue;
      const candSet = new Set(tokenizeForensicText(input.allPageTexts[i]));
      const cand = computeTokenOverlap(questionTokens, candNorm, candSet);
      if (cand.ratio > bestRatio + 0.15 && cand.matchedCount >= 2) {
        bestRatio = cand.ratio;
        bestMatched = cand.matchedCount;
        bestPage = pNum;
      }
    }
    if (bestPage > 0 && bestMatched >= 2) {
      suggestedPageNumber = bestPage;
      suggestedPageOverlapRatio = bestRatio;
    }
  }

  if (crossDomainConflict && ratio < 0.45) {
    const topPageTerms = pageDomainProfiles
      .filter((p) => strongPageDomains.includes(p.domain))
      .flatMap((p) => p.matchedTerms.slice(0, 4))
      .slice(0, 6)
      .join(', ');
    return {
      verdict: 'confirmed_mismatch',
      overlapRatio: ratio,
      matchedTokenCount: matchedCount,
      totalQuestionTokens: questionTokens.length,
      questionDomains: qDomains,
      pageDomains: strongPageDomains,
      crossDomainConflict: true,
      reason: `Contamination inter-modules : question (${qDomains.join(', ')}) vs page (${strongPageDomains.join(', ')} : ${topPageTerms}).`,
      suggestedPageNumber,
      suggestedPageOverlapRatio,
    };
  }

  // Confirmed mismatch on text-rich page when virtually zero overlap
  if (
    pageNorm.length >= 120 &&
    questionTokens.length >= 3 &&
    (matchedCount === 0 || (matchedCount === 1 && ratio < 0.12))
  ) {
    return {
      verdict: 'confirmed_mismatch',
      overlapRatio: ratio,
      matchedTokenCount: matchedCount,
      totalQuestionTokens: questionTokens.length,
      questionDomains: qDomains,
      pageDomains,
      crossDomainConflict,
      reason: `Recouvrement quasi nul (${matchedCount}/${questionTokens.length} mots-clés) sur une page riche en texte.`,
      suggestedPageNumber,
      suggestedPageOverlapRatio,
    };
  }

  // Verified match threshold
  const strongMatch =
    (questionTokens.length >= 3 && ratio >= 0.42 && matchedCount >= 2) ||
    (questionTokens.length > 0 && questionTokens.length < 3 && matchedCount >= 1 && ratio >= 0.5);

  if (strongMatch && !crossDomainConflict) {
    return {
      verdict: 'verified_match',
      overlapRatio: ratio,
      matchedTokenCount: matchedCount,
      totalQuestionTokens: questionTokens.length,
      questionDomains: qDomains,
      pageDomains,
      crossDomainConflict: false,
      reason: `Correspondance vérifiée (${matchedCount}/${questionTokens.length} mots-clés, ${Math.round(ratio * 100)}%).`,
      suggestedPageNumber: null,
      suggestedPageOverlapRatio: null,
    };
  }

  return {
    verdict: 'suspicious_low_overlap',
    overlapRatio: ratio,
    matchedTokenCount: matchedCount,
    totalQuestionTokens: questionTokens.length,
    questionDomains: qDomains,
    pageDomains,
    crossDomainConflict,
    reason: `Correspondance faible (${matchedCount}/${questionTokens.length} mots-clés, ${Math.round(ratio * 100)}%).`,
    suggestedPageNumber,
    suggestedPageOverlapRatio,
  };
}

/**
 * Hard auto-attach gate used before linking any Drive PDF page to a question.
 * Blocks naive Page 1 fallback, wrong-file bindings, and cross-module pages.
 */
export function shouldAllowAutoAttachPageMatch(input: {
  pageTexts: ReadonlyArray<string>;
  stem: string;
  options?: ReadonlyArray<{ optionText?: string } | string>;
  moduleCode?: string | null;
  moduleTitleFr?: string | null;
  sourceQuestionRef?: string | null;
  preferredPage?: number | null;
  fileName?: string | null;
}): AutoAttachConfidenceResult {
  if (input.pageTexts.length === 0) {
    return {
      allowed: false,
      pageNumber: null,
      overlapRatio: 0,
      matchedTokenCount: 0,
      totalQuestionTokens: 0,
      crossDomainConflict: false,
      reason: 'Aucune page disponible dans le PDF.',
    };
  }

  const optText = (input.options ?? [])
    .map((o) => (typeof o === 'string' ? o : (o?.optionText ?? '')))
    .join(' ');
  const questionTokens = tokenizeForensicText(`${input.stem ?? ''} ${optText}`).slice(0, 28);

  // If preferredPage is provided, test it first — never trust blindly!
  const candidateOrder: number[] = [];
  if (
    input.preferredPage &&
    input.preferredPage >= 1 &&
    input.preferredPage <= input.pageTexts.length
  ) {
    candidateOrder.push(input.preferredPage);
  }
  for (let i = 1; i <= input.pageTexts.length; i += 1) {
    if (i !== input.preferredPage) candidateOrder.push(i);
  }

  let bestPage: number | null = null;
  let bestResult: SourcePageOverlapResult | null = null;

  for (const pNum of candidateOrder) {
    const res = classifySourcePageMatch({
      stem: input.stem,
      options: input.options,
      moduleCode: input.moduleCode,
      moduleTitleFr: input.moduleTitleFr,
      sourceQuestionRef: input.sourceQuestionRef,
      attachedPageNumber: pNum,
      attachedPageText: input.pageTexts[pNum - 1] ?? '',
      attachedFileName: input.fileName,
    });
    if (
      !bestResult ||
      (res.verdict === 'verified_match' && bestResult.verdict !== 'verified_match') ||
      (res.verdict === bestResult.verdict && res.overlapRatio > bestResult.overlapRatio)
    ) {
      bestResult = res;
      bestPage = pNum;
    }
    if (pNum === input.preferredPage && res.verdict === 'verified_match') {
      break;
    }
  }

  if (!bestResult || bestPage === null) {
    return {
      allowed: false,
      pageNumber: null,
      overlapRatio: 0,
      matchedTokenCount: 0,
      totalQuestionTokens: questionTokens.length,
      crossDomainConflict: false,
      reason: 'ambiguous_or_wrong_file',
    };
  }

  // Strictly block cross-module conflicts and low-overlap pages during auto-attach
  if (bestResult.verdict === 'verified_match' && !bestResult.crossDomainConflict) {
    return {
      allowed: true,
      pageNumber: bestPage,
      overlapRatio: bestResult.overlapRatio,
      matchedTokenCount: bestResult.matchedTokenCount,
      totalQuestionTokens: bestResult.totalQuestionTokens,
      crossDomainConflict: false,
      reason: bestResult.reason,
    };
  }

  // Allow single-page scanned PDFs ONLY when filename does not conflict with module
  if (
    input.pageTexts.length === 1 &&
    bestResult.verdict === 'no_text_layer_unverified' &&
    !bestResult.crossDomainConflict
  ) {
    return {
      allowed: true,
      pageNumber: 1,
      overlapRatio: 0,
      matchedTokenCount: 0,
      totalQuestionTokens: questionTokens.length,
      crossDomainConflict: false,
      reason: 'PDF mono-page sans couche texte (aucun conflit de module détecté).',
    };
  }

  return {
    allowed: false,
    pageNumber: null,
    overlapRatio: bestResult.overlapRatio,
    matchedTokenCount: bestResult.matchedTokenCount,
    totalQuestionTokens: bestResult.totalQuestionTokens,
    crossDomainConflict: bestResult.crossDomainConflict,
    reason: bestResult.crossDomainConflict ? bestResult.reason : `ambiguous_or_wrong_file: ${bestResult.reason}`,
  };
}

/**
 * Computes conservative normalized token Jaccard similarity between two filenames
 * (used to block loose bidirectional substring matches like "corriges" matching unrelated PDFs).
 */
export function computeFilenameSimilarity(nameA: string, nameB: string): number {
  const tokensA = new Set(tokenizeForensicText(nameA));
  const tokensB = new Set(tokenizeForensicText(nameB));
  if (tokensA.size === 0 || tokensB.size === 0) return 0;
  let intersection = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) intersection += 1;
  }
  const union = new Set([...tokensA, ...tokensB]).size;
  return union === 0 ? 0 : Number((intersection / union).toFixed(3));
}

export interface DetectedAnswerKeyPair {
  questionNumber: string;
  letters: string;
  pageNumber: number;
}

export interface AnswerKeyTableScanResult {
  found: boolean;
  pageNumbers: number[];
  headerMatched: boolean;
  pairs: DetectedAnswerKeyPair[];
  samplePairs: string[];
}

const KEY_TABLE_HEADER_RE =
  /\b(?:corrig[eé]\s*(?:type|officiel)?|grille\s+de\s+correction|tableau\s+des?\s+r[eé]ponses?|[eé]l[eé]ments?\s+de\s+r[eé]ponse|r[eé]ponses?\s*(?:exactes?|correctes?|justes?)?\s*[:\-]|correction\s*[:\-]?)\b/i;

const KEY_PAIR_LINE_RE =
  /(?:^|[\s;|•·,])(?:Q\s*|N\s*[°o]\s*)?(\d{1,3})\s*(?:[:.\-–—)=]+|\s+)\s*([A-E](?:\s*[,;+/&\s-]\s*[A-E]){0,4})(?=\s|$|[;|•·,])/gi;

/**
 * Deterministically detects trailing/embedded QCM/QCS answer grids or key tables
 * (e.g., `1: A, C`, `Q2: B`, `Corrigé type`, `Grille`).
 */
export function detectAnswerKeyTableInPages(
  pageTexts: ReadonlyArray<string>
): AnswerKeyTableScanResult {
  const pageNumbers: number[] = [];
  const pairs: DetectedAnswerKeyPair[] = [];
  let headerMatched = false;

  for (let i = 0; i < pageTexts.length; i += 1) {
    const raw = pageTexts[i] ?? '';
    if (raw.trim().length < 8) continue;
    const pNum = i + 1;
    const hasHeader = KEY_TABLE_HEADER_RE.test(raw);
    if (hasHeader) headerMatched = true;

    const pagePairs: DetectedAnswerKeyPair[] = [];
    const seenOnPage = new Set<string>();

    // Scan lines carefully to avoid matching ordinary sentences
    const lines = raw.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.length > 180) continue;
      // Skip lines that look like full option texts (e.g. "A. L'enzyme est...")
      if (/^[A-E]\s*[.)]\s+[A-Za-zÀ-ÿ]{4,}/.test(trimmed)) continue;

      KEY_PAIR_LINE_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = KEY_PAIR_LINE_RE.exec(trimmed)) !== null) {
        const qNum = match[1];
        const lettersRaw = match[2].toUpperCase().replace(/[^A-E]+/g, '');
        if (!qNum || !lettersRaw || lettersRaw.length > 5) continue;
        // Deduplicate letters while preserving order
        const uniqueLetters = Array.from(new Set(lettersRaw.split(''))).join(',');
        const key = `${qNum}:${uniqueLetters}`;
        if (seenOnPage.has(key)) continue;
        seenOnPage.add(key);
        pagePairs.push({ questionNumber: qNum, letters: uniqueLetters, pageNumber: pNum });
      }
    }

    // Require >= 3 answer pairs on a page (or >= 2 when an explicit header is present)
    if (pagePairs.length >= 3 || (hasHeader && pagePairs.length >= 2)) {
      pageNumbers.push(pNum);
      pairs.push(...pagePairs);
    }
  }

  return {
    found: pageNumbers.length > 0 && pairs.length >= 2,
    pageNumbers,
    headerMatched,
    pairs: pairs.slice(0, 200),
    samplePairs: pairs.slice(0, 8).map((p) => `Q${p.questionNumber}:${p.letters} (p.${p.pageNumber})`),
  };
}

export type AnswerKeyArchaeologyClassification =
  | 'has_trailing_key_table'
  | 'has_styled_in_text_keys'
  | 'wrong_file_mapping'
  | 'questions_only_no_key'
  | 'scanned_needs_vision';

export function classifyPdfAnswerKeyArchaeology(input: {
  sourceLabel: string;
  fileName: string;
  moduleCode?: string | null;
  pageTexts: ReadonlyArray<string>;
  hasBoldStyledOptions: boolean;
  hasColoredOptionTokens: boolean;
  hasHighlightAnnotations: boolean;
  hasUnderlinedOrVectorTicks: boolean;
  styledSamples?: string[];
}): {
  classification: AnswerKeyArchaeologyClassification;
  keyTable: AnswerKeyTableScanResult;
  styledSignals: string[];
  wrongFileReason: string | null;
} {
  const joined = input.pageTexts.join('\n').trim();
  const keyTable = detectAnswerKeyTableInPages(input.pageTexts);

  const styledSignals: string[] = [];
  if (input.hasBoldStyledOptions) styledSignals.push('bold_font_options');
  if (input.hasColoredOptionTokens) styledSignals.push('rgb_color_options');
  if (input.hasHighlightAnnotations) styledSignals.push('highlight_annotations');
  if (input.hasUnderlinedOrVectorTicks) styledSignals.push('underline_or_vector_ticks');

  if (normalizeForensicText(joined).length < 50) {
    return {
      classification: 'scanned_needs_vision',
      keyTable,
      styledSignals,
      wrongFileReason: null,
    };
  }

  // Check if the PDF's actual topic clearly contradicts the source label / module
  const expectedDomain =
    mapModuleHintToDomain(input.moduleCode) ?? mapModuleHintToDomain(input.sourceLabel);
  const actualProfiles = detectTopicDomains(joined).filter((p) => p.matchedTerms.length >= 4);
  if (
    expectedDomain &&
    actualProfiles.length > 0 &&
    !actualProfiles.some((p) => p.domain === expectedDomain)
  ) {
    return {
      classification: 'wrong_file_mapping',
      keyTable,
      styledSignals,
      wrongFileReason: `Contenu détecté (${actualProfiles[0].domain}: ${actualProfiles[0].matchedTerms.slice(0, 4).join(', ')}) ≠ module attendu (${expectedDomain}).`,
    };
  }

  if (keyTable.found) {
    return {
      classification: 'has_trailing_key_table',
      keyTable,
      styledSignals,
      wrongFileReason: null,
    };
  }

  if (styledSignals.length > 0) {
    return {
      classification: 'has_styled_in_text_keys',
      keyTable,
      styledSignals,
      wrongFileReason: null,
    };
  }

  return {
    classification: 'questions_only_no_key',
    keyTable,
    styledSignals,
    wrongFileReason: null,
  };
}

export interface QaAuditBannerSummaryCounts {
  batchTotal: number;
  aligned: number;
  missingKey: number;
  misaligned: number;
  merged: number;
  formatting: number;
  failedOrSkipped: number;
  other: number;
  displayedSum: number;
}

/**
 * Guarantees `displayedSum === batchTotal` on BOTH QCM/QCS and QROC AI QA audit banners
 * so zero items (e.g. `merged_or_truncated` or failed/skipped items) are silently omitted.
 */
export function reconcileQaAuditSummaryCounts(input: {
  results: ReadonlyArray<{ qaAudit?: { status?: string | null } | null; error?: string | null }>;
  auditedCount?: number;
  failedCount?: number;
  skippedCount?: number;
}): QaAuditBannerSummaryCounts {
  let aligned = 0;
  let missingKey = 0;
  let misaligned = 0;
  let merged = 0;
  let formatting = 0;
  let failedOrSkipped = 0;
  let other = 0;

  for (const item of input.results) {
    const st = item.qaAudit?.status;
    if (!st) {
      failedOrSkipped += 1;
      continue;
    }
    switch (st) {
      case 'aligned':
        aligned += 1;
        break;
      case 'missing_key':
        missingKey += 1;
        break;
      case 'misaligned':
        misaligned += 1;
        break;
      case 'merged_or_truncated':
        merged += 1;
        break;
      case 'formatting_issues':
        formatting += 1;
        break;
      default:
        other += 1;
        break;
    }
  }

  const reportedBatchTotal =
    (input.auditedCount ?? 0) + (input.failedCount ?? 0) + (input.skippedCount ?? 0);
  const batchTotal = Math.max(input.results.length, reportedBatchTotal);
  const accounted =
    aligned + missingKey + misaligned + merged + formatting + failedOrSkipped + other;
  if (accounted < batchTotal) {
    failedOrSkipped += batchTotal - accounted;
  }

  const displayedSum =
    aligned + missingKey + misaligned + merged + formatting + failedOrSkipped + other;

  return {
    batchTotal,
    aligned,
    missingKey,
    misaligned,
    merged,
    formatting,
    failedOrSkipped,
    other,
    displayedSum,
  };
}

export interface HygieneQuestionInput {
  id: string;
  questionType: 'QCM' | 'QCS' | 'QROC' | string;
  status: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  hasCorrectOption: boolean;
  verifiedBy: string | null;
  options: Array<{ label: string; optionText: string; isCorrect: boolean }>;
}

export interface HygieneDuplicateGroup {
  key: string;
  similarity: number;
  items: Array<{
    id: string;
    questionType: string;
    status: string;
    moduleCode: string;
    stem: string;
    sourceQuestionRef: string | null;
    provenanceTag: 'pharmacy' | 'medicine_external' | 'dentistry_external' | 'paces_external';
  }>;
}

export interface HygieneExternalFacultyItem {
  id: string;
  sourceQuestionRef: string | null;
  moduleCode: string;
  stem: string;
  status: string;
  provenanceTag: 'medicine_external' | 'dentistry_external' | 'paces_external';
  matchedCue: string;
}

export interface HygieneQcmToQcsCandidate {
  id: string;
  moduleCode: string;
  stem: string;
  sourceQuestionRef: string | null;
  status: string;
  correctCount: number;
  matchedCue: string;
}

export interface HygieneOcrTypoSuggestion {
  id: string;
  moduleCode: string;
  sourceQuestionRef: string | null;
  originalStem: string;
  suggestedStem: string;
  fixesApplied: string[];
}

const EXTERNAL_MEDECINE_RE = /\b(?:m[eé]decine|rattrapage[-_\s]*(?:\d{2,4}[-_\s]*)?m[eé]decine|externat)\b/i;
const EXTERNAL_DENTAIRE_RE = /\b(?:dentaire|odontologie|chirurgie[-_\s]*dentaire)\b/i;
const EXTERNAL_PACES_RE = /\b(?:paces|pass|las|tutorat)\b/i;

export function detectQuestionProvenanceTag(
  sourceQuestionRef: string | null | undefined,
  stem?: string | null
): {
  tag: 'pharmacy' | 'medicine_external' | 'dentistry_external' | 'paces_external';
  matchedCue: string | null;
} {
  const combined = `${sourceQuestionRef ?? ''} ${stem ?? ''}`;
  const paces = combined.match(EXTERNAL_PACES_RE);
  if (paces?.[0]) return { tag: 'paces_external', matchedCue: paces[0] };
  const dent = combined.match(EXTERNAL_DENTAIRE_RE);
  if (dent?.[0]) return { tag: 'dentistry_external', matchedCue: dent[0] };
  const med = combined.match(EXTERNAL_MEDECINE_RE);
  if (med?.[0]) return { tag: 'medicine_external', matchedCue: med[0] };
  return { tag: 'pharmacy', matchedCue: null };
}

const SINGULAR_QCS_PROMPT_RE =
  /^\s*(?:(?:q(?:uestion)?\s*\d+|\d+)\s*[.):\-–—]\s*)?(?:lequel|laquelle|quel\s+est\s+l[e'a]|quelle\s+est\s+l[e'a]|une\s+seule\s+(?:proposition|r[eé]ponse|affirmation)|un\s+seul\s+(?:enonc[eé]|item|choix))\b/i;

const SAFE_OCR_TYPO_RULES: ReadonlyArray<{ re: RegExp; replacement: string; label: string }> = [
  { re: /\bn'est\s+pas\s+dis\s+(essentiel|vrai|faux|correct|exact)/gi, replacement: "n'est pas dit $1", label: 'dis → dit' },
  { re: /\bdis\s+(essentiel|vrai|faux|correct|exact)\b/gi, replacement: 'dit $1', label: 'dis → dit' },
  { re: /\b([A-Za-zÀ-ÿ]+)\s+,\s+/g, replacement: '$1, ', label: 'espace avant virgule' },
  { re: /\s{2,}/g, replacement: ' ', label: 'espaces multiples' },
  { re: /\bH\s+2\s+O\s+2\b/g, replacement: 'H₂O₂', label: 'H 2 O 2 → H₂O₂' },
  { re: /\bH\s+2\s+O\b/g, replacement: 'H₂O', label: 'H 2 O → H₂O' },
  { re: /\bCO\s+2\b/g, replacement: 'CO₂', label: 'CO 2 → CO₂' },
  { re: /\bNH\s+3\b/g, replacement: 'NH₃', label: 'NH 3 → NH₃' },
];

export function suggestSafeOcrTypoFixes(stem: string): {
  suggestedStem: string;
  fixesApplied: string[];
} {
  let next = stem;
  const fixesApplied: string[] = [];
  for (const rule of SAFE_OCR_TYPO_RULES) {
    const before = next;
    next = next.replace(rule.re, rule.replacement);
    if (next !== before) {
      fixesApplied.push(rule.label);
    }
  }
  return { suggestedStem: next.trim(), fixesApplied };
}

/**
 * Pure deterministic QCM/QCS hygiene scanner (no mutations, no AI calls).
 */
export function detectQcmHygieneIssues(
  rows: ReadonlyArray<HygieneQuestionInput>
): {
  duplicateGroups: HygieneDuplicateGroup[];
  externalFacultyItems: HygieneExternalFacultyItem[];
  qcmToQcsCandidates: HygieneQcmToQcsCandidate[];
  ocrTypoSuggestions: HygieneOcrTypoSuggestion[];
} {
  const mcqRows = rows.filter((r) => r.questionType === 'QCM' || r.questionType === 'QCS');

  const externalFacultyItems: HygieneExternalFacultyItem[] = [];
  const qcmToQcsCandidates: HygieneQcmToQcsCandidate[] = [];
  const ocrTypoSuggestions: HygieneOcrTypoSuggestion[] = [];
  const provenanceById = new Map<
    string,
    'pharmacy' | 'medicine_external' | 'dentistry_external' | 'paces_external'
  >();

  for (const r of mcqRows) {
    const prov = detectQuestionProvenanceTag(r.sourceQuestionRef, r.stem);
    provenanceById.set(r.id, prov.tag);
    if (prov.tag !== 'pharmacy' && prov.matchedCue) {
      externalFacultyItems.push({
        id: r.id,
        sourceQuestionRef: r.sourceQuestionRef,
        moduleCode: r.moduleCode,
        stem: r.stem,
        status: r.status,
        provenanceTag: prov.tag,
        matchedCue: prov.matchedCue,
      });
    }

    if (r.questionType === 'QCM') {
      const correctCount = r.options.filter((o) => o.isCorrect).length;
      const singMatch = r.stem.match(SINGULAR_QCS_PROMPT_RE);
      if (singMatch?.[0] && correctCount <= 1) {
        qcmToQcsCandidates.push({
          id: r.id,
          moduleCode: r.moduleCode,
          stem: r.stem,
          sourceQuestionRef: r.sourceQuestionRef,
          status: r.status,
          correctCount,
          matchedCue: singMatch[0].trim(),
        });
      }
    }

    if (r.status === 'in_review') {
      const typo = suggestSafeOcrTypoFixes(r.stem);
      if (typo.fixesApplied.length > 0 && typo.suggestedStem !== r.stem.trim()) {
        ocrTypoSuggestions.push({
          id: r.id,
          moduleCode: r.moduleCode,
          sourceQuestionRef: r.sourceQuestionRef,
          originalStem: r.stem,
          suggestedStem: typo.suggestedStem,
          fixesApplied: typo.fixesApplied,
        });
      }
    }
  }

  // Fuzzy near-duplicate clustering using token Jaccard overlap >= 0.62 within same module
  const tokenSets = mcqRows.map((r) => ({
    row: r,
    tokens: new Set(tokenizeForensicText(r.stem)),
  }));
  const visited = new Set<string>();
  const duplicateGroups: HygieneDuplicateGroup[] = [];

  for (let i = 0; i < tokenSets.length; i += 1) {
    const a = tokenSets[i];
    if (visited.has(a.row.id) || a.tokens.size < 3) continue;
    const cluster = [a.row];
    let bestSim = 0;

    for (let j = i + 1; j < tokenSets.length; j += 1) {
      const b = tokenSets[j];
      if (visited.has(b.row.id) || b.tokens.size < 3) continue;
      if (a.row.moduleCode !== b.row.moduleCode) continue;

      let inter = 0;
      for (const t of a.tokens) {
        if (b.tokens.has(t)) inter += 1;
      }
      const union = new Set([...a.tokens, ...b.tokens]).size;
      const sim = union > 0 ? inter / union : 0;
      if (sim >= 0.62) {
        cluster.push(b.row);
        if (sim > bestSim) bestSim = sim;
      }
    }

    if (cluster.length >= 2) {
      for (const item of cluster) visited.add(item.id);
      duplicateGroups.push({
        key: `dup-${a.row.id}`,
        similarity: Number(bestSim.toFixed(2)),
        items: cluster.map((item) => ({
          id: item.id,
          questionType: item.questionType,
          status: item.status,
          moduleCode: item.moduleCode,
          stem: item.stem,
          sourceQuestionRef: item.sourceQuestionRef,
          provenanceTag: provenanceById.get(item.id) ?? 'pharmacy',
        })),
      });
    }
  }

  return {
    duplicateGroups,
    externalFacultyItems,
    qcmToQcsCandidates,
    ocrTypoSuggestions,
  };
}
