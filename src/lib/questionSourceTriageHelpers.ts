import { hasColorOrBoldOnlyKeyCue, repairUtf8Mojibake } from './questionSourceExtractor';

export const QUESTION_SOURCE_TRIAGE_STATUSES = [
  'pending_triage',
  'approved_for_extraction',
  'approved_for_qroc',
  'excluded_external_paces',
  'excluded_lecture_false_positive',
  'excluded_no_answer_key',
  'needs_ocr',
] as const;

export type QuestionSourceTriageStatus = (typeof QUESTION_SOURCE_TRIAGE_STATUSES)[number];

export type QuestionSourceCorrectionBucket =
  | 'qcm_extracted'
  | 'qcm_pending'
  | 'qroc_reclassified'
  | 'lecture_noise'
  | 'none';

export type QuestionSourceCueFilter =
  | 'all'
  | 'has_correction_cue'
  | 'qcm_with_key_extracted'
  | 'qcm_with_key_pending'
  | 'qroc_reclassified_cue'
  | 'lecture_cue'
  | 'suspected_paces'
  | 'needs_ocr'
  | 'lecture_false_positive';

export interface QuestionSourceRawCandidate {
  scanId: string;
  driveFileId: string;
  name: string;
  mimeType: string;
  pathText: string;
  promoLabel: string | null;
  moduleLabel: string | null;
  resourceCategory: string;
  detectedSemester: number | null;
  fileSizeBytes: number | null;
  webViewLink: string | null;
  inspectionStatus: string;
  inspectionNote: string;
  extractedSummary: string;
  extractedQuestionsCount: number;
  hasCorrectionCue: boolean;
  isStagingExerciseResource: boolean;
  stagingExerciseTitleFr?: string | null;
  stagingExerciseNote?: string | null;
  stagingModuleCode?: string | null;
  savedTriageStatus?: QuestionSourceTriageStatus | null;
  savedTargetModuleCode?: string | null;
  savedNotes?: string | null;
  triageUpdatedBy?: string | null;
  triageUpdatedAt?: string | null;
  lastExtractedAt?: string | null;
  lastExtractionJobId?: string | null;
  extractedQuestionsInserted?: number;
  extractedDuplicatesSkipped?: number;
  extractedNeedsKeyCount?: number;
  lastExtractionError?: string | null;
}

export interface QuestionSourceHeuristics {
  suspectedExternalPaces: boolean;
  externalPacesMatches: string[];
  hasCorrectionCue: boolean;
  needsOcr: boolean;
  likelyLectureFalsePositive: boolean;
  suggestedTriageStatus: QuestionSourceTriageStatus;
}

export interface QuestionSourceItemDto {
  scanId: string;
  driveFileId: string;
  name: string;
  mimeType: string;
  pathText: string;
  promoLabel: string | null;
  moduleLabel: string | null;
  resourceCategory: string;
  detectedSemester: number | null;
  fileSizeBytes: number | null;
  webViewLink: string | null;
  inspectionStatus: string;
  inspectionNote: string;
  extractedSummary: string;
  extractedQuestionsCount: number;
  hasCorrectionCue: boolean;
  rawCorrectionCue: boolean;
  correctionBucket: QuestionSourceCorrectionBucket;
  needsMultimodalKeyReview: boolean;
  facultyProvenance: string | null;
  promoYear: string | null;
  isLocalCourseFalsePositivePaces: boolean;
  isStagingExerciseResource: boolean;
  stagingExerciseTitleFr: string | null;
  stagingExerciseNote: string | null;
  stagingModuleCode: string | null;
  suspectedExternalPaces: boolean;
  externalPacesMatches: string[];
  needsOcr: boolean;
  likelyLectureFalsePositive: boolean;
  suggestedTriageStatus: QuestionSourceTriageStatus;
  triageStatus: QuestionSourceTriageStatus;
  hasSavedTriageDecision: boolean;
  targetModuleCode: string | null;
  notes: string;
  updatedBy: string | null;
  updatedAt: string | null;
  lastExtractedAt: string | null;
  lastExtractionJobId: string | null;
  extractedQuestionsInserted: number;
  extractedDuplicatesSkipped: number;
  extractedNeedsKeyCount: number;
  lastExtractionError: string;
}

export interface QuestionSourceTriageSummaryDto {
  scanId: string;
  scanRootFolderName: string;
  studyYear: number;
  totalCandidateFiles: number;
  totalDetectedQuestions: number;
  approvedDetectedQuestionsCount: number;
  filesWithQuestionsCount: number;
  filesWithCorrectionCue: number;
  withCorrectionBreakdown: {
    qcmExtracted: number;
    qcmPending: number;
    qrocReclassified: number;
    lectureNoise: number;
  };
  scannedNeedsOcrCount: number;
  ocrByModule: Array<{ moduleLabel: string; count: number }>;
  suspectedExternalPacesCount: number;
  falsePositivePacesCount: number;
  likelyLectureFalsePositiveCount: number;
  stagingExerciseResourcesCount: number;
  triageCounts: Record<QuestionSourceTriageStatus, number>;
  triageProgressTotal: number;
  availableModules: string[];
  availablePromos: string[];
}

export interface QuestionSourcesResponseDto {
  summary: QuestionSourceTriageSummaryDto;
  items: QuestionSourceItemDto[];
}

export interface AutoTriageOutcomeDto {
  autoCleanedCount: number;
  preservedExistingCount: number;
  breakdownByStatus: Record<QuestionSourceTriageStatus, number>;
}

export interface ExtractedSourceFileResultDto {
  driveFileId: string;
  filename: string;
  moduleCode: string | null;
  status:
    | 'extracted'
    | 'skipped_already_extracted'
    | 'skipped_unmapped_module'
    | 'skipped_reclassified_non_qcm'
    | 'failed';
  insertedCount: number;
  updatedInPlaceCount?: number;
  duplicatesSkippedCount: number;
  needsAnswerKeyCount: number;
  reclassifiedAsNonQcm?: boolean;
  error?: string;
}

export interface AutoTriageAndExtractResponseDto extends QuestionSourcesResponseDto {
  autoTriage: AutoTriageOutcomeDto;
  extraction: {
    jobId: string | null;
    autoTriageOnly: boolean;
    purgeAndReextract: boolean;
    purgeOnly: boolean;
    purgedNoisyQuestionsCount: number;
    purgedOrphanedIngestionItemsCount: number;
    reclassifiedNonQcmFilesCount: number;
    cleanQuestionsUpdatedInPlace: number;
    totalCleanInReviewQuestions: number;
    matchedAnswerKeyCount: number;
    approvedFilesTotal: number;
    approvedFilesProcessed: number;
    filesSkippedAlreadyExtracted: number;
    filesFailedOrSkipped: number;
    newQuestionsInReview: number;
    duplicatesSkipped: number;
    needsAnswerKeyCount: number;
    perFileResults: ExtractedSourceFileResultDto[];
  };
}

export interface QrocRescueAndExtractResponseDto extends QuestionSourcesResponseDto {
  rescue: {
    reclassifiedCount: number;
    alreadyApprovedQrocCount: number;
    reclassifiedDriveFileIds: string[];
    reclassifyOnly: boolean;
  };
  extraction: {
    jobId: string | null;
    requiresDriveOauth: boolean;
    approvedQrocFilesTotal: number;
    approvedQrocFilesProcessed: number;
    batchSize: number;
    batchProcessedCount: number;
    totalExtractedCount: number;
    remainingToExtractCount: number;
    filesSkippedAlreadyExtracted: number;
    filesFailedOrSkipped: number;
    newQrocInReview: number;
    duplicatesSkipped: number;
    needsModelAnswerCount: number;
    companionMatchedCount?: number;
    upgradedExistingQrocsCount?: number;
    perFileResults: ExtractedSourceFileResultDto[];
  };
}

function normalizeForHeuristicMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const PACES_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'PACES', regex: /\bpaces\b/i },
  { label: 'Tutorat', regex: /\btutorat\b/i },
  { label: 'PASS/LAS', regex: /\bpass\s*[/\-&]\s*las\b/i },
  {
    label: 'Concours France',
    regex:
      /\bconcours\b[^.\n]{0,40}\b(?:france|paces|pass|las|tutorat|blanc|medecine|premiere\s+annee|paris|lyon|marseille|montpellier|toulouse|bordeaux|lille|strasbourg|nantes|rennes|nancy|grenoble|nice|reims|rouen|tours|angers|caen|clermont|dijon|poitiers|besancon|limoges|amiens|brest)\b/i,
  },
  {
    label: 'Prépa / Annales France',
    regex:
      /\b(?:medisup|supmedical|diploma|poly\s+(?:du\s+)?tutorat|annales?\s+(?:de\s+)?(?:paris|lyon|montpellier|marseille|bordeaux|toulouse|strasbourg|lille))\b/i,
  },
  {
    label: 'Faculté France (UE)',
    regex:
      /\bue\s*[1-8]\b[^.\n]{0,40}\b(?:paces|tutorat|pass|las|concours|paris|lyon|montpellier|marseille|bordeaux|toulouse|strasbourg|lille)\b/i,
  },
];

export function detectSuspectedExternalPaces(params: {
  name: string;
  pathText: string;
  extractedSummary: string;
}): { suspectedExternalPaces: boolean; matches: string[] } {
  const combined = normalizeForHeuristicMatch(
    `${params.name}\n${params.pathText}\n${params.extractedSummary}`
  );
  const matches: string[] = [];
  for (const rule of PACES_PATTERNS) {
    if (rule.regex.test(combined)) {
      matches.push(rule.label);
    }
  }
  return {
    suspectedExternalPaces: matches.length > 0,
    matches,
  };
}

const ALGERIAN_FACULTY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'Annaba', regex: /\b(?:annaba|badji\s+mokhtar|ubma)\b/i },
  { label: 'Tizi Ouzou · UMMTO', regex: /\b(?:ummto|tizi[\s-]+ouzou|mouloud\s+mammeri)\b/i },
  { label: 'Alger', regex: /\b(?:alger|benyoucef\s+benkhedda|fmp\s+alger)\b/i },
  { label: 'Oran', regex: /\b(?:oran|ahmed\s+ben\s+bella)\b/i },
  { label: 'Constantine', regex: /\b(?:constantine|salah\s+boubnider)\b/i },
  { label: 'Sétif', regex: /\b(?:setif|ferhat\s+abbas)\b/i },
  { label: 'Batna', regex: /\bbatna\b/i },
  { label: 'Blida', regex: /\b(?:blida|saad\s+dahlab)\b/i },
  { label: 'Sidi Bel Abbès', regex: /\b(?:sidi\s+bel\s+abbes|djillali\s+liabes)\b/i },
  { label: 'Béjaïa', regex: /\bbejaia\b/i },
  { label: 'Tlemcen', regex: /\b(?:tlemcen|abou\s+bekr\s+belkaid)\b/i },
];

export interface FacultyProvenanceResult {
  facultyLabel: string | null;
  promoYear: string | null;
  isLocalAlgerian: boolean;
}

/**
 * Lightweight faculty / promo provenance parser from Drive paths, filenames,
 * promo labels, and extracted PDF headers.
 */
export function parseFacultyProvenance(params: {
  name: string;
  pathText: string;
  promoLabel?: string | null;
  extractedSummary?: string;
}): FacultyProvenanceResult {
  const combined = normalizeForHeuristicMatch(
    `${params.name}\n${params.pathText}\n${params.promoLabel ?? ''}\n${params.extractedSummary ?? ''}`
  );
  let facultyLabel: string | null = null;
  for (const rule of ALGERIAN_FACULTY_PATTERNS) {
    if (rule.regex.test(combined)) {
      facultyLabel = rule.label;
      break;
    }
  }

  let promoYear: string | null = null;
  const rangeMatch = combined.match(/\b(20\d{2})\s*[\/\-]\s*(20\d{2})\b/);
  if (rangeMatch?.[1] && rangeMatch?.[2]) {
    promoYear = `${rangeMatch[1]}/${rangeMatch[2]}`;
  } else {
    const promoRaw = normalizeForHeuristicMatch(params.promoLabel ?? '');
    const singleMatch =
      promoRaw.match(/\b(20(?:1\d|2\d))\b/) ??
      normalizeForHeuristicMatch(`${params.name} ${params.pathText}`).match(/\b(20(?:1\d|2\d))\b/);
    if (singleMatch?.[1]) {
      promoYear = singleMatch[1];
    }
  }

  const hasLocalDeptCue =
    /\b(?:departement\s+de\s+pharmacie|faculte\s+de\s+medecine|2[eè]me\s+annee\s+pharmacie|2eme\s+annee\s+pharmacie|pr\s+[a-z]\.?\s*[a-z]{3,})\b/i.test(
      combined
    );

  return {
    facultyLabel,
    promoYear,
    isLocalAlgerian: Boolean(facultyLabel || hasLocalDeptCue),
  };
}

const STRONG_FRANCE_EXTERNAL_NAME_PATH_RE =
  /\b(?:paces|pass\s*[/\-&]\s*las|tutorat|medisup|supmedical|diploma|poly\s+(?:du\s+)?tutorat|concours\s+(?:france|blanc|medecine)|paris|lyon|marseille|montpellier|toulouse|bordeaux|lille|strasbourg|nantes|rennes|nancy|grenoble|nice|reims|rouen)\b/i;

/**
 * Identifies local Algerian lecture/course PDFs accidentally placed in
 * `excluded_external_paces` (e.g. `O.G.M.pdf` by `Pr K.OUNASSIA`, `Botanique / cours`).
 */
export function isLikelyLocalCourseFalsePositivePaces(item: {
  name: string;
  pathText: string;
  resourceCategory: string;
  promoLabel?: string | null;
  extractedSummary: string;
  triageStatus?: QuestionSourceTriageStatus;
  suspectedExternalPaces?: boolean;
}): boolean {
  if (item.triageStatus && item.triageStatus !== 'excluded_external_paces') {
    return false;
  }
  const nameAndPathNorm = normalizeForHeuristicMatch(`${item.name}\n${item.pathText}`);
  if (STRONG_FRANCE_EXTERNAL_NAME_PATH_RE.test(nameAndPathNorm)) {
    return false;
  }
  const cat = item.resourceCategory.trim().toLowerCase();
  const isCourseFile =
    cat === 'cours' ||
    cat === 'lecture' ||
    /\b(?:cours|diapo|chapitre|polycopie)\b/i.test(nameAndPathNorm);
  if (!isCourseFile) {
    return false;
  }
  const provenance = parseFacultyProvenance({
    name: item.name,
    pathText: item.pathText,
    promoLabel: item.promoLabel,
    extractedSummary: item.extractedSummary,
  });
  const summaryNorm = normalizeForHeuristicMatch(item.extractedSummary);
  const hasRealFrenchSummaryCue =
    /\b(?:tutorat\s+(?:sante|lyon|paris|marseille|montpellier|bordeaux|toulouse|lille)|medisup|supmedical|pass\s*[/\-&]\s*las|concours\s+france)\b/i.test(
      summaryNorm
    );
  if (hasRealFrenchSummaryCue) {
    return false;
  }
  return provenance.isLocalAlgerian || /\b(?:botanique\s+medicale|pr\s+[a-z]\.?\s*[a-z]{3,})\b/i.test(summaryNorm);
}

function isSolutionTdOpenName(name?: string): boolean {
  if (!name) return false;
  const norm = normalizeForHeuristicMatch(name).trim();
  if (/\b(?:qcm|qcs)\b/i.test(norm)) return false;
  return /^(?:\d+\s*[-_.]?\s*)?solution[\s_-]+td\b/i.test(norm);
}

export function classifyQuestionSourceHeuristics(params: {
  name: string;
  pathText: string;
  extractedSummary: string;
  resourceCategory: string;
  inspectionStatus: string;
  extractedQuestionsCount: number;
  hasCorrectionCue: boolean;
}): QuestionSourceHeuristics {
  const paces = detectSuspectedExternalPaces({
    name: params.name,
    pathText: params.pathText,
    extractedSummary: params.extractedSummary,
  });
  const needsOcr = params.inspectionStatus === 'scanned_pdf_review';
  const normalizedCat = params.resourceCategory.trim().toLowerCase();
  const likelyLectureFalsePositive =
    ((normalizedCat === 'lecture' || normalizedCat === 'cours') &&
      params.extractedQuestionsCount > 0) ||
    isSolutionTdOpenName(params.name);

  let suggestedTriageStatus: QuestionSourceTriageStatus = 'pending_triage';
  if (paces.suspectedExternalPaces) {
    suggestedTriageStatus = 'excluded_external_paces';
  } else if (needsOcr) {
    suggestedTriageStatus = 'needs_ocr';
  } else if (likelyLectureFalsePositive) {
    suggestedTriageStatus = 'excluded_lecture_false_positive';
  }

  return {
    suspectedExternalPaces: paces.suspectedExternalPaces,
    externalPacesMatches: paces.matches,
    hasCorrectionCue: Boolean(params.hasCorrectionCue),
    needsOcr,
    likelyLectureFalsePositive,
    suggestedTriageStatus,
  };
}

/**
 * Pure classifier identifying non-PACES excluded TD / EMD / Rattrapage / Solution / Exercice / QROC
 * candidate files that should be rescued into 'approved_for_qroc' instead of being discarded
 * by the strict 3–5 option QCM/QCS parser.
 */
export function isRecoverableQrocTriageCandidate(item: {
  triageStatus: QuestionSourceTriageStatus;
  name: string;
  mimeType?: string;
  pathText: string;
  resourceCategory: string;
  inspectionStatus: string;
  suspectedExternalPaces: boolean;
  needsOcr?: boolean;
}): boolean {
  if (
    item.triageStatus !== 'excluded_lecture_false_positive' &&
    item.triageStatus !== 'excluded_no_answer_key'
  ) {
    return false;
  }
  if (item.suspectedExternalPaces || item.needsOcr || item.inspectionStatus === 'scanned_pdf_review') {
    return false;
  }

  const normName = normalizeForHeuristicMatch(item.name);
  const normPath = normalizeForHeuristicMatch(item.pathText);
  const cat = item.resourceCategory.trim().toLowerCase();

  // Never rescue PowerPoint / lecture slide decks (`diapo`, `.ppt`, `.pptx`) as QROC sources
  if (
    /\bdiapo(?:s|sitifs?|sitives?)?\b|\.(?:ppt|pptx)\b/i.test(`${normName} ${normPath}`) ||
    (item.mimeType && /(?:powerpoint|presentation)/i.test(item.mimeType))
  ) {
    return false;
  }

  // Explicit QROC or TD/Solution/EMD/Rattrapage/Exercice indicator in filename
  const hasExplicitFileCue =
    /\b(?:qroc|td|tp|emd|rattrapage|corrige|correction|solution|exercice|exercices|sujet|examen|devoir|controle)\b/i.test(
      normName
    );
  const startsWithPureLecture = /^(?:\d+\s*[-_.]?\s*)?(?:cours|chapitre|resume|fiche\s+de\s+cours)\b/i.test(
    normName
  );
  const hasPureMcqOnlyCue =
    /\b(?:qcm|qcs)\b/i.test(normName) &&
    !/\b(?:qroc|td|solution|exercice|rattrapage|emd)\b/i.test(normName);

  if (hasPureMcqOnlyCue) {
    return false;
  }
  if (startsWithPureLecture && !hasExplicitFileCue) {
    return false;
  }
  if (hasExplicitFileCue) {
    return true;
  }

  if (
    ['td', 'exam', 'exercise', 'correction'].includes(cat) &&
    !/\b(?:cours|diapo|polycopie)\b/i.test(`${normName} ${normPath}`)
  ) {
    return true;
  }

  return false;
}

export function shouldSkipUnextractableQrocSource(item: {
  name: string;
  mimeType?: string;
  pathText?: string;
  triageStatus?: QuestionSourceTriageStatus;
  needsOcr?: boolean;
  inspectionStatus?: string;
  inspectionNote?: string;
}): { skip: boolean; reason: string } {
  const combinedLabel = `${item.name ?? ''} ${item.pathText ?? ''}`;
  if (
    /\bdiapo(?:s|sitifs?|sitives?)?\b|\.(?:ppt|pptx)\b/i.test(combinedLabel) ||
    (item.mimeType && /(?:powerpoint|presentation)/i.test(item.mimeType))
  ) {
    return {
      skip: true,
      reason: 'Skipped lecture slide deck (diapo/PPT).',
    };
  }

  const normStatus = (item.inspectionStatus ?? '').trim().toLowerCase();
  const isKnownOcrStatus =
    Boolean(item.needsOcr) ||
    item.triageStatus === 'needs_ocr' ||
    [
      'scanned_pdf_review',
      'ocr_required',
      'excluded_ocr_required',
      'unsupported_ppt',
      'unsupported_format',
      'html_stub_review',
      'zero_text',
    ].includes(normStatus);

  const hasOcrOrZeroTextNote =
    /(?:scanned\s*pdf|image[- ]only|ocr[_\s-]?required|excluded_ocr_required|no extractable text|zero[- ]?text|aucun texte|corrupted html stub)/i.test(
      item.inspectionNote ?? ''
    );

  if (isKnownOcrStatus || hasOcrOrZeroTextNote) {
    return {
      skip: true,
      reason: 'Skipped image-only/OCR-required or zero-text source before Drive download.',
    };
  }

  return { skip: false, reason: '' };
}

export function decideAutoTriageOutcome(item: {
  name?: string;
  suspectedExternalPaces: boolean;
  inspectionStatus: string;
  extractedQuestionsCount: number;
  resourceCategory: string;
  hasCorrectionCue: boolean;
}): { triageStatus: QuestionSourceTriageStatus; note: string } {
  if (item.suspectedExternalPaces) {
    return { triageStatus: 'excluded_external_paces', note: 'auto_triage_paces' };
  }
  if (item.inspectionStatus === 'scanned_pdf_review') {
    return { triageStatus: 'needs_ocr', note: 'auto_triage_scanned_pdf' };
  }
  if ((item.extractedQuestionsCount ?? 0) === 0) {
    return {
      triageStatus: 'excluded_lecture_false_positive',
      note: 'auto_triage_zero_detections',
    };
  }
  if (isSolutionTdOpenName(item.name)) {
    return {
      triageStatus: 'excluded_lecture_false_positive',
      note: 'auto_triage_open_td_solution',
    };
  }
  const cat = item.resourceCategory.trim().toLowerCase();
  if ((cat === 'cours' || cat === 'lecture') && !item.hasCorrectionCue) {
    return {
      triageStatus: 'excluded_lecture_false_positive',
      note: 'auto_triage_lecture_false_positive',
    };
  }
  if (
    item.extractedQuestionsCount > 0 &&
    item.hasCorrectionCue &&
    (cat === 'exam' || cat === 'td' || cat === 'exercise' || cat === 'correction')
  ) {
    return {
      triageStatus: 'approved_for_extraction',
      note: 'auto_triage_verified_exam_cue',
    };
  }
  return {
    triageStatus: 'excluded_no_answer_key',
    note: 'auto_triage_no_correction_cue',
  };
}

function computeCorrectionBucket(params: {
  rawCorrectionCue: boolean;
  triageStatus: QuestionSourceTriageStatus;
  resourceCategory: string;
  name: string;
  extractedQuestionsInserted: number;
  lastExtractedAt: string | null;
}): QuestionSourceCorrectionBucket {
  if (!params.rawCorrectionCue) return 'none';
  if (params.triageStatus === 'approved_for_qroc') {
    return 'qroc_reclassified';
  }
  const cat = params.resourceCategory.trim().toLowerCase();
  const normName = normalizeForHeuristicMatch(params.name);
  const explicitMcqInName = /\b(?:qcm|qcs)\b/i.test(normName);
  if (
    params.triageStatus === 'excluded_lecture_false_positive' ||
    ((cat === 'cours' || cat === 'lecture') && !explicitMcqInName) ||
    isSolutionTdOpenName(params.name)
  ) {
    return 'lecture_noise';
  }
  if (params.extractedQuestionsInserted > 0 || Boolean(params.lastExtractedAt)) {
    return 'qcm_extracted';
  }
  return 'qcm_pending';
}

export function enrichQuestionSourceCandidate(
  raw: QuestionSourceRawCandidate
): QuestionSourceItemDto {
  const displayName = repairUtf8Mojibake(raw.name);
  const displayPath = repairUtf8Mojibake(raw.pathText);
  const displayPromo = raw.promoLabel ? repairUtf8Mojibake(raw.promoLabel) : null;
  const displayModule = raw.moduleLabel ? repairUtf8Mojibake(raw.moduleLabel) : null;
  const displaySummary = repairUtf8Mojibake(raw.extractedSummary);
  const displayNote = repairUtf8Mojibake(raw.inspectionNote);
  const displayStagingTitle = raw.stagingExerciseTitleFr
    ? repairUtf8Mojibake(raw.stagingExerciseTitleFr)
    : null;
  const displayStagingNote = raw.stagingExerciseNote
    ? repairUtf8Mojibake(raw.stagingExerciseNote)
    : null;

  const heuristics = classifyQuestionSourceHeuristics({
    name: displayName,
    pathText: displayPath,
    extractedSummary: displaySummary,
    resourceCategory: raw.resourceCategory,
    inspectionStatus: raw.inspectionStatus,
    extractedQuestionsCount: raw.extractedQuestionsCount,
    hasCorrectionCue: raw.hasCorrectionCue,
  });

  const savedStatus = raw.savedTriageStatus ?? null;
  const hasSavedTriageDecision = Boolean(savedStatus);
  const effectiveStatus: QuestionSourceTriageStatus = savedStatus ?? 'pending_triage';
  const rawCorrectionCue = Boolean(raw.hasCorrectionCue);
  const correctionBucket = computeCorrectionBucket({
    rawCorrectionCue,
    triageStatus: effectiveStatus,
    resourceCategory: raw.resourceCategory,
    name: displayName,
    extractedQuestionsInserted: raw.extractedQuestionsInserted ?? 0,
    lastExtractedAt: raw.lastExtractedAt ?? null,
  });
  const effectiveHasCorrectionCue =
    rawCorrectionCue &&
    correctionBucket !== 'lecture_noise' &&
    correctionBucket !== 'qroc_reclassified';
  const provenance = parseFacultyProvenance({
    name: displayName,
    pathText: displayPath,
    promoLabel: displayPromo,
    extractedSummary: displaySummary,
  });
  const isLocalCourseFalsePositivePaces = isLikelyLocalCourseFalsePositivePaces({
    name: displayName,
    pathText: displayPath,
    resourceCategory: raw.resourceCategory,
    promoLabel: displayPromo,
    extractedSummary: displaySummary,
    triageStatus: effectiveStatus,
    suspectedExternalPaces: heuristics.suspectedExternalPaces,
  });
  const needsMultimodalKeyReview = hasColorOrBoldOnlyKeyCue(`${displaySummary}\n${displayNote}`);

  return {
    scanId: raw.scanId,
    driveFileId: raw.driveFileId,
    name: displayName,
    mimeType: raw.mimeType,
    pathText: displayPath,
    promoLabel: displayPromo,
    moduleLabel: displayModule,
    resourceCategory: raw.resourceCategory,
    detectedSemester: raw.detectedSemester,
    fileSizeBytes: raw.fileSizeBytes,
    webViewLink: raw.webViewLink,
    inspectionStatus: raw.inspectionStatus,
    inspectionNote: displayNote,
    extractedSummary: displaySummary,
    extractedQuestionsCount: raw.extractedQuestionsCount,
    hasCorrectionCue: effectiveHasCorrectionCue,
    rawCorrectionCue,
    correctionBucket,
    needsMultimodalKeyReview,
    facultyProvenance: provenance.facultyLabel,
    promoYear: provenance.promoYear,
    isLocalCourseFalsePositivePaces,
    isStagingExerciseResource: raw.isStagingExerciseResource,
    stagingExerciseTitleFr: displayStagingTitle,
    stagingExerciseNote: displayStagingNote,
    stagingModuleCode: raw.stagingModuleCode ?? null,
    suspectedExternalPaces: heuristics.suspectedExternalPaces,
    externalPacesMatches: heuristics.externalPacesMatches,
    needsOcr: heuristics.needsOcr,
    likelyLectureFalsePositive: heuristics.likelyLectureFalsePositive,
    suggestedTriageStatus: heuristics.suggestedTriageStatus,
    triageStatus: effectiveStatus,
    hasSavedTriageDecision,
    targetModuleCode: raw.savedTargetModuleCode ?? raw.stagingModuleCode ?? null,
    notes: raw.savedNotes ? repairUtf8Mojibake(raw.savedNotes) : '',
    updatedBy: raw.triageUpdatedBy ?? null,
    updatedAt: raw.triageUpdatedAt ?? null,
    lastExtractedAt: raw.lastExtractedAt ?? null,
    lastExtractionJobId: raw.lastExtractionJobId ?? null,
    extractedQuestionsInserted: raw.extractedQuestionsInserted ?? 0,
    extractedDuplicatesSkipped: raw.extractedDuplicatesSkipped ?? 0,
    extractedNeedsKeyCount: raw.extractedNeedsKeyCount ?? 0,
    lastExtractionError: raw.lastExtractionError ? repairUtf8Mojibake(raw.lastExtractionError) : '',
  };
}

export function buildQuestionSourceTriageSummary(params: {
  scanId: string;
  scanRootFolderName: string;
  studyYear: number;
  items: QuestionSourceItemDto[];
  scanTotalDetectedQuestionsOverride?: number;
}): QuestionSourceTriageSummaryDto {
  const triageCounts: Record<QuestionSourceTriageStatus, number> = {
    pending_triage: 0,
    approved_for_extraction: 0,
    approved_for_qroc: 0,
    excluded_external_paces: 0,
    excluded_lecture_false_positive: 0,
    excluded_no_answer_key: 0,
    needs_ocr: 0,
  };

  let totalDetectedQuestions = 0;
  let approvedDetectedQuestionsCount = 0;
  let filesWithQuestionsCount = 0;
  let filesWithCorrectionCue = 0;
  let scannedNeedsOcrCount = 0;
  let suspectedExternalPacesCount = 0;
  let falsePositivePacesCount = 0;
  let likelyLectureFalsePositiveCount = 0;
  let stagingExerciseResourcesCount = 0;
  const withCorrectionBreakdown = {
    qcmExtracted: 0,
    qcmPending: 0,
    qrocReclassified: 0,
    lectureNoise: 0,
  };
  const ocrModuleMap = new Map<string, number>();
  const moduleSet = new Set<string>();
  const promoSet = new Set<string>();

  for (const item of params.items) {
    totalDetectedQuestions += item.extractedQuestionsCount;
    if (item.extractedQuestionsCount > 0) filesWithQuestionsCount += 1;
    if (item.triageStatus === 'approved_for_extraction') {
      approvedDetectedQuestionsCount += item.extractedQuestionsCount;
    }
    if (item.hasCorrectionCue) filesWithCorrectionCue += 1;
    if (item.correctionBucket === 'qcm_extracted') withCorrectionBreakdown.qcmExtracted += 1;
    else if (item.correctionBucket === 'qcm_pending') withCorrectionBreakdown.qcmPending += 1;
    else if (item.correctionBucket === 'qroc_reclassified') {
      withCorrectionBreakdown.qrocReclassified += 1;
    } else if (item.correctionBucket === 'lecture_noise') {
      withCorrectionBreakdown.lectureNoise += 1;
    }

    if (item.needsOcr) {
      scannedNeedsOcrCount += 1;
      const modKey = item.moduleLabel?.trim() || 'Non classé';
      ocrModuleMap.set(modKey, (ocrModuleMap.get(modKey) ?? 0) + 1);
    }
    if (item.suspectedExternalPaces) suspectedExternalPacesCount += 1;
    if (item.isLocalCourseFalsePositivePaces) falsePositivePacesCount += 1;
    if (item.likelyLectureFalsePositive) likelyLectureFalsePositiveCount += 1;
    if (item.isStagingExerciseResource) stagingExerciseResourcesCount += 1;
    triageCounts[item.triageStatus] = (triageCounts[item.triageStatus] ?? 0) + 1;

    if (item.moduleLabel?.trim()) moduleSet.add(item.moduleLabel.trim());
    if (item.promoLabel?.trim()) promoSet.add(item.promoLabel.trim());
  }

  const triageProgressTotal = Object.values(triageCounts).reduce((sum, n) => sum + n, 0);
  const ocrByModule = Array.from(ocrModuleMap.entries())
    .map(([moduleLabel, count]) => ({ moduleLabel, count }))
    .sort((a, b) => b.count - a.count || a.moduleLabel.localeCompare(b.moduleLabel, 'fr'));

  return {
    scanId: params.scanId,
    scanRootFolderName: repairUtf8Mojibake(params.scanRootFolderName),
    studyYear: params.studyYear,
    totalCandidateFiles: params.items.length,
    totalDetectedQuestions:
      typeof params.scanTotalDetectedQuestionsOverride === 'number'
        ? params.scanTotalDetectedQuestionsOverride
        : totalDetectedQuestions,
    approvedDetectedQuestionsCount,
    filesWithQuestionsCount,
    filesWithCorrectionCue,
    withCorrectionBreakdown,
    scannedNeedsOcrCount,
    ocrByModule,
    suspectedExternalPacesCount,
    falsePositivePacesCount,
    likelyLectureFalsePositiveCount,
    stagingExerciseResourcesCount,
    triageCounts,
    triageProgressTotal,
    availableModules: Array.from(moduleSet).sort((a, b) => a.localeCompare(b, 'fr')),
    availablePromos: Array.from(promoSet).sort((a, b) => a.localeCompare(b, 'fr')),
  };
}

export function filterQuestionSourceItems(
  items: QuestionSourceItemDto[],
  filters: {
    module?: string;
    promo?: string;
    cue?: QuestionSourceCueFilter;
    triageStatus?: QuestionSourceTriageStatus | 'all';
    search?: string;
  }
): QuestionSourceItemDto[] {
  const modFilter = filters.module?.trim() ?? '';
  const promoFilter = filters.promo?.trim() ?? '';
  const cueFilter = filters.cue ?? 'all';
  const statusFilter = filters.triageStatus ?? 'all';
  const searchNorm = filters.search ? normalizeForHeuristicMatch(filters.search.trim()) : '';

  return items.filter((item) => {
    if (modFilter && modFilter !== 'all' && (item.moduleLabel ?? '') !== modFilter) {
      return false;
    }
    if (promoFilter && promoFilter !== 'all' && (item.promoLabel ?? '') !== promoFilter) {
      return false;
    }
    if (cueFilter === 'has_correction_cue' && !item.hasCorrectionCue) {
      return false;
    }
    if (cueFilter === 'qcm_with_key_extracted' && item.correctionBucket !== 'qcm_extracted') {
      return false;
    }
    if (cueFilter === 'qcm_with_key_pending' && item.correctionBucket !== 'qcm_pending') {
      return false;
    }
    if (cueFilter === 'qroc_reclassified_cue' && item.correctionBucket !== 'qroc_reclassified') {
      return false;
    }
    if (cueFilter === 'lecture_cue' && item.correctionBucket !== 'lecture_noise') {
      return false;
    }
    if (cueFilter === 'suspected_paces' && !item.suspectedExternalPaces) {
      return false;
    }
    if (cueFilter === 'needs_ocr' && !item.needsOcr) {
      return false;
    }
    if (cueFilter === 'lecture_false_positive' && !item.likelyLectureFalsePositive) {
      return false;
    }
    if (statusFilter !== 'all' && item.triageStatus !== statusFilter) {
      return false;
    }
    if (searchNorm) {
      const hay = normalizeForHeuristicMatch(
        `${item.name} ${item.pathText} ${item.moduleLabel ?? ''} ${item.promoLabel ?? ''} ${item.facultyProvenance ?? ''} ${item.extractedSummary} ${item.notes}`
      );
      if (!hay.includes(searchNorm)) return false;
    }
    return true;
  });
}
