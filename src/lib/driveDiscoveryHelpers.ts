export const DEFAULT_YEAR2_DRIVE_FOLDER_URL =
  'https://drive.google.com/drive/folders/15tIXSRNgjMpHVRxhqzojx3XI1k8ygdzR';

export type DriveResourceCategory =
  | 'cours'
  | 'td'
  | 'tp'
  | 'exam'
  | 'correction'
  | 'syllabus'
  | 'other';

export type DriveInspectionStatus =
  | 'pending'
  | 'inspected'
  | 'scanned_pdf_review'
  | 'unsupported_format'
  | 'access_denied'
  | 'error'
  | 'skipped_folder';

export interface DiscoveredFileEvidence {
  driveFileId: string;
  name: string;
  mimeType: string;
  itemKind: 'folder' | 'file';
  pathText: string;
  promoLabel: string | null;
  moduleLabel: string | null;
  resourceCategory: DriveResourceCategory;
  detectedSemester: 1 | 2 | null;
  inspectionStatus: DriveInspectionStatus;
  inspectionNote: string;
  extractedSummary: string;
  extractedChapters: string[];
  extractedTopics: string[];
  extractedQuestionsCount: number;
  hasCorrectionCue: boolean;
  webViewLink: string | null;
  fileSizeBytes: number | null;
}

export interface DiscoveredModulePromoBreakdown {
  promoLabel: string;
  observedFolderNames: string[];
  totalFiles: number;
  inspectedFiles: number;
  unreadableFiles: number;
  coursFiles: number;
  chaptersCount: number;
  resourceCounts: Record<DriveResourceCategory, number>;
}

export interface DiscoveredModuleInventory {
  normalizedKey: string;
  moduleName: string;
  observedAliases: string[];
  promos: string[];
  promoBreakdown: DiscoveredModulePromoBreakdown[];
  detectedSemester: 1 | 2 | null;
  semesterStatus: 's1' | 's2' | 'annual' | 'unconfirmed';
  semesterEvidence: string[];
  semesterConfidence: 'evidence_supported' | 'unconfirmed';
  resourceCounts: Record<DriveResourceCategory, number>;
  totalFiles: number;
  inspectedFiles: number;
  unreadableFiles: number;
  uncertainFilesCount: number;
  missingResourceTypes: Array<'cours' | 'td' | 'tp' | 'exam' | 'correction'>;
  chapters: Array<{
    title: string;
    slug: string;
    sourceFiles: string[];
    promoOrigins?: string[];
  }>;
  topics: string[];
  detectedQuestionsCount: number;
  sourceFiles: Array<{
    driveFileId: string;
    name: string;
    pathText: string;
    category: DriveResourceCategory;
    inspectionStatus: DriveInspectionStatus;
    webViewLink: string | null;
  }>;
  evidenceStatus: 'evidence_supported_unconfirmed';
  classificationReason: string;
  reviewFlags: string[];
  dbComparison: {
    status: 'new_addition' | 'matches_official' | 'correction_needed' | 'replaces_demo_only';
    matchedDbModuleId: string | null;
    matchedDbModuleCode: string | null;
    matchedDbTitle: string | null;
    matchedDbIsDemo: boolean;
    matchedDbVerificationStatus: string | null;
    notes: string[];
  };
}

export interface PromoComparisonSummary {
  promoLabel: string;
  containerKind?: 'explicit_promo' | 'shared_collection' | 'root';
  moduleNames: string[];
  totalFiles: number;
  inspectedFiles: number;
  unreadableFiles: number;
}

export type ExcludedContainerCategory =
  | 'promo'
  | 'year_collection'
  | 'exam_container'
  | 'exam_year_archive'
  | 'reference_books'
  | 'schedule_admin'
  | 'root_archive';

export interface ExcludedContainerSummary {
  folderName: string;
  pathText: string;
  category: ExcludedContainerCategory;
  filesCount: number;
  mappedModulesCount: number;
  reason: string;
}

export interface UncertainClassificationItem {
  driveFileId: string;
  name: string;
  pathText: string;
  promoLabel: string | null;
  tentativeModuleName: string | null;
  uncertainReason: string;
  inspectionStatus: DriveInspectionStatus;
  webViewLink: string | null;
}

export interface ExistingDbModuleSnapshot {
  id: string;
  code: string;
  officialName: string;
  titleFr: string;
  titleAr: string;
  studyYear: number;
  semester: number | null;
  semesterStatus?: 's1' | 's2' | 'annual' | 'unconfirmed';
  universityId: string | null;
  verificationStatus: string;
  isDemoSeed: boolean;
  isActive: boolean;
  chapters: Array<{
    id: string;
    slug: string;
    titleFr: string;
    titleAr: string;
  }>;
}

export interface CurriculumDiscoveryInventory {
  studyYear: number;
  rootFolderId: string;
  rootFolderName: string;
  generatedAt: string;
  totals: {
    promosCount: number;
    modulesCount: number;
    foldersCount: number;
    filesCount: number;
    inspectedFilesCount: number;
    unreadableFilesCount: number;
    chaptersDiscoveredCount: number;
    detectedQuestionsCount: number;
    excludedContainersCount?: number;
    uncertainItemsCount?: number;
  };
  promos: PromoComparisonSummary[];
  excludedContainers: ExcludedContainerSummary[];
  uncertainItems: UncertainClassificationItem[];
  promoDifferences: Array<{
    moduleName: string;
    presentInPromos: string[];
    missingFromPromos: string[];
    variantNotes?: string[];
  }>;
  modules: DiscoveredModuleInventory[];
  currentDbSummary: {
    totalYearModules: number;
    verifiedOfficialCount: number;
    unconfirmedOfficialCount: number;
    demoSeedCount: number;
    otherYearSameNameMatches: Array<{
      dbModuleId: string;
      dbCode: string;
      dbTitle: string;
      dbStudyYear: number;
      discoveredModuleName: string;
      isolatedNote?: string;
    }>;
  };
  diffSummary: {
    proposedAdditions: Array<{
      moduleName: string;
      promos: string[];
      observedAliases?: string[];
      detectedSemester: 1 | 2 | null;
      chaptersCount: number;
      evidenceFilesCount: number;
      classificationReason?: string;
      needsReview?: boolean;
    }>;
    proposedCorrections: Array<{
      moduleName: string;
      dbModuleId: string;
      dbCode: string;
      dbTitle: string;
      reason: string;
    }>;
    duplicates: Array<{
      moduleName: string;
      reason: string;
      promos: string[];
      observedAliases?: string[];
      matchedDbCode: string | null;
    }>;
    missingFromDriveButInDb: Array<{
      dbModuleId: string;
      dbCode: string;
      dbTitle: string;
      isDemoSeed: boolean;
      verificationStatus: string;
    }>;
  };
  unreadableFiles: Array<{
    driveFileId: string;
    name: string;
    pathText: string;
    mimeType: string;
    inspectionStatus: DriveInspectionStatus;
    inspectionNote: string;
    webViewLink: string | null;
  }>;
}

const FOLDER_ID_REGEX = /^[a-zA-Z0-9_-]{10,128}$/;

export function extractDriveFolderId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (FOLDER_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:') return null;
  if (parsed.hostname.toLowerCase() !== 'drive.google.com') return null;
  if (parsed.username || parsed.password || parsed.port) return null;

  const match = parsed.pathname.match(/^\/drive(?:\/u\/\d+)?\/folders\/([a-zA-Z0-9_-]+)\/?$/);
  if (!match || !FOLDER_ID_REGEX.test(match[1])) {
    return null;
  }
  return match[1];
}

function stripEmojisAndDecorations(value: string): string {
  return value
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}☆★]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function fixCommonMojibake(value: string): string {
  return value
    .replace(/A\u0303©|Ã©/g, 'é')
    .replace(/A\u0303¨|Ã¨/g, 'è')
    .replace(/A\u0303\u00a0|A\u0303 |Ã\u00a0|Ã /g, 'à ')
    .replace(/A\u0303¢|Ã¢/g, 'â')
    .replace(/A\u0303®|Ã®/g, 'î')
    .replace(/A\u0303´|Ã´/g, 'ô')
    .replace(/A\u0303»|Ã»/g, 'û')
    .replace(/A\u0303§|Ã§/g, 'ç')
    .replace(/\u00a0/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim();
}

export function stripAccentsAndNormalize(value: string): string {
  return stripEmojisAndDecorations(fixCommonMojibake(value))
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['’`]/g, ' ')
    .replace(/[_\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function slugifyIdentifier(raw: string, maxLen = 56): string {
  const ascii = stripAccentsAndNormalize(raw)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (ascii.length >= 2) {
    return ascii.slice(0, maxLen).replace(/-+$/g, '');
  }
  let hash = 0;
  for (let i = 0; i < raw.length; i += 1) {
    hash = (hash * 31 + raw.charCodeAt(i)) >>> 0;
  }
  return `item-${hash.toString(16)}`;
}

export function splitPathSegmentsFromPathText(pathText: string): string[] {
  return pathText
    .split(/\s+\/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function isPromoFolderName(name: string): boolean {
  const norm = stripAccentsAndNormalize(name);
  if (/(?:promo|promotion|cohorte|batch)(?:\b|\d)/i.test(norm)) return true;
  if (/^p\s*[-_]?\s*(?:20\d{2}|\d{2})$/i.test(norm)) return true;
  if (/^20\d{2}\s*[-/]\s*20\d{2}$/.test(norm)) return true;
  if (/^(20\d{2})$/.test(norm)) return true;
  return false;
}

export function isTopLevelPromoOrCollectionFolder(name: string): {
  isContainer: boolean;
  kind: 'explicit_promo' | 'shared_collection' | null;
} {
  const norm = stripAccentsAndNormalize(name);
  if (!norm) return { isContainer: false, kind: null };
  if (/(?:promo|promotion|cohorte|batch)(?:\b|\d)/i.test(norm)) {
    return { isContainer: true, kind: 'explicit_promo' };
  }
  if (/^p\s*[-_]?\s*(?:20\d{2}|\d{2})$/i.test(norm)) {
    return { isContainer: true, kind: 'explicit_promo' };
  }
  if (/^(?:19|20)\d{2}(?:\s*[-/]\s*(?:19|20)\d{2})?$/.test(norm)) {
    return { isContainer: true, kind: 'explicit_promo' };
  }
  if (
    /\b(?:\d+\s*(?:ere|eme|e|nd|rd|th)?\s*(?:annee|year)|annee\s+pharmacie|year\s+pharmacy)\b/i.test(
      norm
    )
  ) {
    return { isContainer: true, kind: 'shared_collection' };
  }
  return { isContainer: false, kind: null };
}

export function classifyOrganizationalFolder(name: string): ExcludedContainerCategory | 'semester' | 'resource' | null {
  const norm = stripAccentsAndNormalize(name);
  if (!norm) return null;

  if (isSemesterFolderName(name)) {
    return 'semester';
  }
  if (/^(?:livres?|books?|ouvrages?|bibliographie|manuels?)$/i.test(norm)) {
    return 'reference_books';
  }
  if (/^(?:emploi(?:\s*[-_a-z0-9]+)?|planning|affichage|horaires?)$/i.test(norm)) {
    return 'schedule_admin';
  }
  if (/^(?:19|20)\d{2}(?:\s*[-/]\s*(?:19|20)\d{2})?$/.test(norm) || /^\d{1,2}$/.test(norm)) {
    return 'exam_year_archive';
  }
  if (
    /^(?:emd(?:\s*\d+)?(?:\s*(?:19|20)\d{2})?|emd\s*\d+\s*e?m?e?\s*annee|emd\s*s[12]|exam(?:en)?s?|annales?|rattrapage|sujets?|micro[\s-]*int[eé]rrogations?|controles?)$/i.test(
      norm
    )
  ) {
    return 'exam_container';
  }
  if (isResourceSubfolderName(name)) {
    return 'resource';
  }
  if (
    /^(?:french\s+version|english\s+version|version\s+francaise|version\s+anglaise|cours\s+en\s+diapo|cour\s+en\s+diapo|solutions?\s+des\s+tds?|corrig[eé]s?\s+(?:de\s+)?tds?|r[eé]sum[eé]s?(?:\s+du\s+tp)?|expos[eé]s?|1\s*\.\s*structurale|2\s*\.\s*metabolique)$/i.test(
      norm
    )
  ) {
    return 'resource';
  }
  return null;
}

export function classifyResourceCategory(segmentOrFilename: string): DriveResourceCategory {
  const norm = stripAccentsAndNormalize(segmentOrFilename).replace(/[.-]+/g, ' ');
  if (/\b(corrig[a-z]*|correction[a-z]*|corr|answer[a-z]*|cle|bareme|solution[a-z]*)\b/.test(norm)) {
    return 'correction';
  }
  if (/\b(exam[a-z]*|emd\d*|rattrapage[a-z]*|ratt|controle[a-z]*|epreuve[a-z]*|qcm|qcs|sujet[a-z]*|annale[a-z]*|micro\s*int[eé]rrog[a-z]*)\b/.test(norm)) {
    return 'exam';
  }
  if (/\b(tp|travaux pratiques|manipulation[a-z]*|manip[a-z]*)\b/.test(norm)) {
    return 'tp';
  }
  if (/\b(td|tds|travaux diriges|exo[a-z]*|exercic[a-z]*|serie[a-z]*|fiche td)\b/.test(norm)) {
    return 'td';
  }
  if (/\b(syllabus|programme|emploi|descriptif|maquette|plan du cours|planning)\b/.test(norm)) {
    return 'syllabus';
  }
  if (/\b(cours?|cour|cm|support[a-z]*|polycopie[a-z]*|diapo[a-z]*|slides?|chapitr[a-z]*|chap|lecture[a-z]*)\b/.test(norm)) {
    return 'cours';
  }
  return 'other';
}

export function isResourceSubfolderName(name: string): boolean {
  const norm = stripAccentsAndNormalize(name);
  if (
    /^(cours?|cour|cm|td|tds|tp|tps|exam|examens?|emd\d*|rattrapage|corriges?|corrections?|sujets?|annales?|syllabus|programme|s1|s2|semestre\s*[12]|sem\s*[12]|ressources?|documents?|pdf|slides?|diapo|resumes?|exposes?|french version|english version|micro[\s-]*interrogations?)$/i.test(
      norm
    )
  ) {
    return true;
  }
  return (
    classifyResourceCategory(name) !== 'other' &&
    norm.split(' ').length <= 4 &&
    !/\b(chimie|biochimie|botanique|botany|physiologie|physiopath|anatomie|biophysique|biophysic|genetique|microbiologie|parasitologie|hematologie|immunologie|pharmacologie|galenique|toxicologie|histologie|anglais|culture)\b/.test(
      norm
    )
  );
}

export function isSemesterFolderName(name: string): 1 | 2 | null {
  const norm = stripAccentsAndNormalize(name);
  if (/^(s1|sem\s*1|semestre\s*1|semester\s*1|premier semestre|1er semestre)$/.test(norm)) {
    return 1;
  }
  if (/^(s2|sem\s*2|semestre\s*2|semester\s*2|deuxieme semestre|2eme semestre|2e semestre)$/.test(norm)) {
    return 2;
  }
  return null;
}

export function detectSemesterEvidence(text: string): 1 | 2 | null {
  const norm = stripAccentsAndNormalize(text);
  const hasS1 =
    /\b(s1|semestre\s*1|sem\s*1|1er semestre|premier semestre)\b/.test(norm) ||
    /السداسي\s*(الأول|1)/.test(text);
  const hasS2 =
    /\b(s2|semestre\s*2|sem\s*2|2eme semestre|2e semestre|deuxieme semestre)\b/.test(norm) ||
    /السداسي\s*(الثاني|2)/.test(text);

  if (hasS1 && !hasS2) return 1;
  if (hasS2 && !hasS1) return 2;
  return null;
}

export function cleanModuleFolderName(raw: string): string {
  return stripEmojisAndDecorations(fixCommonMojibake(raw))
    .replace(/^\s*(?:\d{1,2}\s*[-._)]\s*)/, '')
    .replace(/\s*\b(?:s1|s2|semestre\s*[12])\b\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const CANONICAL_MODULE_MAP: Array<{
  pattern: RegExp;
  key: string;
  label: string;
}> = [
  {
    pattern: /^(?:analytique|analytic|chimie\s+analytique(?:\s+pharmaceutique)?)$/i,
    key: 'chimie analytique',
    label: 'Chimie analytique',
  },
  {
    pattern: /^(?:anglais|english)$/i,
    key: 'anglais',
    label: 'Anglais',
  },
  {
    pattern: /^(?:biochimie(?:\s+structurale(?:\s+et\s+metabolique)?)?)$/i,
    key: 'biochimie',
    label: 'Biochimie',
  },
  {
    pattern: /^(?:biophysique(?:\s+pharmaceutique)?|biophysic)$/i,
    key: 'biophysique',
    label: 'Biophysique',
  },
  {
    pattern: /^(?:botanique(?:\s+(?:medicale?|pharmaceutique))?|botany)$/i,
    key: 'botanique',
    label: 'Botanique',
  },
  {
    pattern: /^(?:minerale?|chimie\s+minerale(?:\s+pharmaceutique)?)$/i,
    key: 'chimie minerale',
    label: 'Chimie minérale',
  },
  {
    pattern: /^(?:culture(?:\s+generale)?|sante\s+et\s+culture)$/i,
    key: 'culture generale',
    label: 'Culture générale',
  },
  {
    pattern: /^(?:genetique|genetics)$/i,
    key: 'genetique',
    label: 'Génétique',
  },
  {
    pattern: /^(?:physiopath(?:ologie)?|pathophysiology)$/i,
    key: 'physiopathologie',
    label: 'Physiopathologie',
  },
];

export function canonicalizeModuleName(rawName: string): {
  normalizedKey: string;
  canonicalName: string;
} {
  const cleaned = cleanModuleFolderName(rawName);
  const norm = stripAccentsAndNormalize(cleaned);
  for (const entry of CANONICAL_MODULE_MAP) {
    if (entry.pattern.test(norm)) {
      return {
        normalizedKey: entry.key,
        canonicalName: entry.label,
      };
    }
  }
  return {
    normalizedKey: norm,
    canonicalName: cleaned || rawName.trim(),
  };
}

export function inferModuleFromFilenameOnly(filename: string): string | null {
  const norm = stripAccentsAndNormalize(filename);
  if (/\b(?:biochimie|bioch\s*struct|biochstructurale)\b/i.test(norm)) return 'Biochimie';
  if (/\b(?:botanique|botany)\b/i.test(norm)) return 'Botanique';
  if (/\b(?:chimie\s+minerale|minerale)\b/i.test(norm)) return 'Chimie minérale';
  if (/\b(?:chimie\s+analytique|analytique)\b/i.test(norm)) return 'Chimie analytique';
  if (/\b(?:biophysique|biophysic)\b/i.test(norm)) return 'Biophysique';
  if (/\b(?:physiopathologie|physiopath)\b/i.test(norm)) return 'Physiopathologie';
  if (/\b(?:genetique)\b/i.test(norm)) return 'Génétique';
  if (/\b(?:culture\s+generale)\b/i.test(norm)) return 'Culture générale';
  if (/\b(?:anglais)\b/i.test(norm)) return 'Anglais';
  return null;
}

export function inferHierarchyFromPath(
  pathSegments: string[],
  itemName: string
): {
  promoLabel: string | null;
  promoKind: 'explicit_promo' | 'shared_collection' | null;
  moduleLabel: string | null;
  resourceCategory: DriveResourceCategory;
  detectedSemester: 1 | 2 | null;
  insideExcludedContainer: ExcludedContainerCategory | null;
} {
  // pathSegments[0] is the root year folder (e.g., "2ème année pharmacie").
  // Remaining folder segments represent subfolders inside the year folder.
  const folderSegments = pathSegments.slice(1);
  let promoLabel: string | null = null;
  let promoKind: 'explicit_promo' | 'shared_collection' | null = null;
  let moduleLabel: string | null = null;
  let detectedSemester: 1 | 2 | null = null;
  let folderCategory: DriveResourceCategory = 'other';
  let insideExcludedContainer: ExcludedContainerCategory | null = null;

  for (let i = 0; i < folderSegments.length; i += 1) {
    const seg = folderSegments[i];
    const semFromFolder = isSemesterFolderName(seg) ?? detectSemesterEvidence(seg);
    if (semFromFolder && !detectedSemester) {
      detectedSemester = semFromFolder;
    }

    // Only Depth 1 (i === 0) or explicit promo keywords represent Promo / Year-level collections.
    // Never classify nested exam years like EMD/2020, EMD/2021, EMD/2022 as Promos.
    if (i === 0 && !promoLabel) {
      const top = isTopLevelPromoOrCollectionFolder(seg);
      if (top.isContainer) {
        promoLabel = seg.replace(/\s+/g, ' ').trim();
        promoKind = top.kind;
        continue;
      }
    }

    const orgKind = classifyOrganizationalFolder(seg);
    if (orgKind === 'semester') {
      continue;
    }

    if (orgKind !== null) {
      if (!moduleLabel && orgKind !== 'resource') {
        insideExcludedContainer = orgKind;
      }
      if (orgKind === 'exam_container' && folderCategory === 'other') {
        folderCategory = 'exam';
      } else if (orgKind === 'schedule_admin' && folderCategory === 'other') {
        folderCategory = 'syllabus';
      } else {
        const cat = classifyResourceCategory(seg);
        if (cat !== 'other' && folderCategory === 'other') {
          folderCategory = cat;
        }
      }
      continue;
    }

    if (!moduleLabel) {
      moduleLabel = cleanModuleFolderName(seg);
      continue;
    }

    const cat = classifyResourceCategory(seg);
    if (cat !== 'other' && folderCategory === 'other') {
      folderCategory = cat;
    }
  }

  const fileCategory = classifyResourceCategory(itemName);
  const resourceCategory =
    fileCategory !== 'other'
      ? fileCategory
      : folderCategory !== 'other'
        ? folderCategory
        : 'other';

  if (!detectedSemester) {
    detectedSemester = detectSemesterEvidence(itemName);
  }

  return {
    promoLabel,
    promoKind,
    moduleLabel,
    resourceCategory,
    detectedSemester,
    insideExcludedContainer,
  };
}

const OUTLINE_NOISE_SECTION_RE =
  /^(?:definition|definitions|introduction|generalites|rappel(?:\s+physiologique)?|classification|objectif[s]?|principe|mecanisme[s]?|proprietes(?:\s+(?:physiques|chimiques|generales|biologiques))?|etat\s+naturel(?:\s+et\s+preparation)?|preparation|caracterisation|diagnostic(?:\s+(?:positif|differentiel))?|traitement|strategie\s+therapeutique|examen\s+clinique|complications|etiologies|physiopathologie|conclusion|annexe[s]?|applications(?:\s+analytiques)?|usage[s]?|regulation|source[s]?|bilan(?:\s+energetique)?|methodes(?:\s+d\s+etude)?|techniques(?:\s+de)?|origine|morphologie|reproduction|appareil\s+(?:vegetatif|reproducteur)|facteur[s]?\s+de\s+risque|mesures|resume|plan\s+du\s+cours|reactifs|materiel(?:\s+necessaire)?|annotation|conservation|but\s+de\s+la\s+manipulation|mode\s+operatoire|expressions?|calcul(?:\s+de)?|signification|autres\s+symptomes|dyspnee|solvant|solute|solution)\b/i;

export function isPdfSectionHeadingOrNoise(rawCandidate: string): boolean {
  const cleaned = fixCommonMojibake(rawCandidate).trim();
  if (!cleaned || cleaned.length < 3 || cleaned.length > 105) return true;
  if (/[<>]/.test(cleaned) || /tblPr|tableStyleId/i.test(cleaned)) return true;
  if (/[?]|={1,}/.test(cleaned)) return true;
  if (/\.{3,}\s*p?\d*\s*$/i.test(cleaned) || /\bp\.?\s*\d{1,3}\b/i.test(cleaned)) return true;
  if (/^(?:chapitre|chapter|cours?|part(?:ie)?|groupe)\s*(?:\d+|[ivx]+)?$/i.test(cleaned)) {
    return true;
  }

  // Roman numeral outline sections (e.g., "I. Définition", "II. Physiopathologie", "IV. TRAITEMENT")
  if (/^[IVX]{1,4}\s*[.):\-–]\s+/i.test(cleaned)) {
    return true;
  }
  // Parenthesized numbering ("1) Solvant", "2) Métabolisme de l'eau") is almost always an outline/exercise item
  if (/^\d{1,2}\s*\)\s+/.test(cleaned)) {
    return true;
  }
  // Sentences / questions / lab instructions
  if (/[:,;]\s*$/.test(cleaned) && cleaned.length < 48) {
    const stripped = stripAccentsAndNormalize(
      cleaned.replace(/^\d{1,2}(?:\.\d+)?\s*[-–.]\s*/, '')
    );
    if (OUTLINE_NOISE_SECTION_RE.test(stripped)) {
      return true;
    }
  }
  // Verb/question fragments or outline bullets like "1- Définition", "3- Calculer...", "2. Préparation"
  const afterNum = cleaned.replace(/^\d{1,2}(?:\.\d+)?\s*[-–.]\s*/, '').trim();
  const afterNumNorm = stripAccentsAndNormalize(afterNum);
  if (/^\d/.test(cleaned)) {
    if (OUTLINE_NOISE_SECTION_RE.test(afterNumNorm)) return true;
    if (
      /^(?:calculer|donner|preciser|determiner|trouver|citer|specifier|comment|pourquoi|quelle?|quel|est[- ]il|sous l action|sachant que|on forme|introduire|tourner|poser|mesurer|verifier|mettre en|faire|noter|observer|la |le |les |un |une |des )/i.test(
        afterNumNorm
      ) &&
      afterNumNorm.length > 38
    ) {
      return true;
    }
    if (/^[a-zà-öø-ÿ]/.test(afterNum) && afterNum.length > 35) return true;
  }

  return false;
}

export function cleanCourseFilenameToChapterTitle(rawFilename: string): string | null {
  let base = fixCommonMojibake(rawFilename)
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!base || /^(?:img|fb_img|dsc|scan|photo|\d{8}|\d{6,})/i.test(base)) {
    return null;
  }

  base = stripEmojisAndDecorations(base)
    .replace(/^copie\s+de\s+/i, '')
    .replace(/\((?:r[eé]par[eé]|converti|bilingual|\d+)\)/gi, ' ')
    .replace(/\b(?:20\d{2}\s*[-/]\s*20\d{2}|20\d{6}|20\d{2})\b/g, ' ')
    .replace(/\b(?:21\.22|22\.23|23\.24|24\.25|24-25|23-24|21-22)\s*(?:pdf)?\b/gi, ' ')
    .replace(/\b(?:2[eè]me?\s*(?:ann[eé]e)?(?:\s+pharma(?:cie)?)?|pdf\d*|ppt|pptx|docx?|converti|en|fr|bilingual)\b/gi, ' ')
    .replace(/\b(?:dr|pr|mrs|mr)\.?\s+[a-zà-öø-ÿ_-]+/gi, ' ')
    .replace(/^\s*(?:\d{1,2}(?:\.\d+)?\s*[-–.)]\s*)/, '')
    .replace(/^\s*\d{1,2}\s+(?=[A-ZÀ-ÖØ-Þa-zà-öø-ÿ]{3,})/u, '')
    .replace(
      /^\s*(?:chapitre|chapter|cours?|cour)\s*(?:n[°o]?\s*)?(?:\d+|[ivx]+)?\s*[:.\-–]?\s*(?:d['’]|de\s+|des\s+|du\s+)?/i,
      ''
    )
    .replace(/^\s*[¹²³]\s*/, '')
    .replace(/\s*[¹²³]\s*/g, ' ')
    .replace(/\s+\d{1,2}\s*$/, '')
    .replace(/[-–:.\s]+$/g, '')
    .replace(/^[-–:.\s]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!base || base.length < 3) return null;

  const norm = stripAccentsAndNormalize(base);
  if (
    /^(?:chapitre|chapter|cours?|cour|groupe|annexe?|td|tp|emd|s1|s2|p|notes?|unites?|classification|anglais|english lesson|biophysique coure?|introduction|genetique(?:\s+s[12])?|derniere seance(?:\s+s[12])?|phar)$/i.test(
      norm
    )
  ) {
    return null;
  }
  if (/^(?:groupe\s*(?:iii|iv|v|vi|vii|\d+)|chapitre\s*\d+|cours?\s*\d+)$/i.test(norm)) {
    return null;
  }
  if (
    /\b(?:annexe?|planches?|planchage|croquis|sch[eé]mas?|sh[eé]ma|lexique|exemple d|exemples?|r[eé]sum[eé]s?\s+de|exos?\s+du|notes\s+importantes|suite\s+du\s+cours)\b/i.test(
      norm
    )
  ) {
    return null;
  }
  if (/^\d*\s*[-–]?\s*application\b/i.test(norm)) {
    return null;
  }
  return base.charAt(0).toUpperCase() + base.slice(1);
}

const BILINGUAL_CHAPTER_SYNONYMS: Array<[RegExp, string]> = [
  [/\b(?:carbohydrates?\d*|glucides?|structure des glucides?)\b/i, 'glucides'],
  [/^(?:chapitre\s*\d+\s*[:.\-–]?\s*)?(?:lipids?(?:\s+structure)?|lipides?|structure des lipides?)$/i, 'lipides'],
  [/\b(?:acides?\s+gras|fatty acid metabolism|beta oxidation of fatty acids)\b/i, 'acides-gras-et-beta-oxydation'],
  [/\b(?:acides?\s*amines?|acideamine|amino acids?|structure aa)\b/i, 'acides-amines'],
  [/\b(?:peptides? et proteines?|structure des proteines?|structure of proteins?|metabolisme des proteines?|metabolisme des proteins?)\b/i, 'proteines-et-metabolisme'],
  [/\b(?:bioenergetique\d*|la bioenergetique\d*)\b/i, 'bioenergetique'],
  [/\b(?:chaine respiratoire|la chaine respiratoire)\b/i, 'chaine-respiratoire'],
  [/\b(?:cycle de krebs|le cycle de krebs)\b/i, 'cycle-de-krebs'],
  [/\b(?:enzymologie|enzymes?|cour\d*\s*enzymo\w*)\b/i, 'enzymologie'],
  [/\b(?:glycolyse|metabolisme des glucides?)\b/i, 'metabolisme-des-glucides-glycolyse'],
  [/\b(?:neoglucogenese|gluconeogenese)\b/i, 'neoglucogenese'],
  [/\b(?:metabolisme du glycogene)\b/i, 'metabolisme-du-glycogene'],
  [/\b(?:voie des pentoses? phosphates?)\b/i, 'voie-des-pentoses-phosphates'],
  [/\b(?:metabolisme des lipides?)\b/i, 'metabolisme-des-lipides'],
  [/\b(?:metabolisme des phospholipides?|gpl|glycerophospholipides?)\b/i, 'glycerophospholipides'],
  [/\b(?:metabolisme des sphingolipides?|sphingolipides?)\b/i, 'sphingolipides'],
  [/\b(?:ketone bodies|corps cetoniques)\b/i, 'corps-cetoniques'],
  [/\b(?:solutions?\s+(?:and|et)\s+solvents?)\b/i, 'solutions-et-solvants'],
  [/\b(?:acid(?:es?)?\s*[-]?\s*bas(?:e|es?)\s*(?:theories?)?|theories?\s+acide\s*[-]?\s*base)\b/i, 'theories-acide-base'],
  [/\b(?:alkali metals|metaux alcalins|groupe 1)\b/i, 'metaux-alcalins'],
  [/\b(?:alkaline earth metals|metaux alcalinoterreux|groupe ii\s*a?|groupe 2)\b/i, 'metaux-alcalinoterreux'],
  [/\b(?:mendelian genetics|genetique mendelienne)\b/i, 'genetique-mendelienne'],
  [/\b(?:recombinaison(?:s)?\s+(?:genetiques?|intrachromosomique))\b/i, 'recombinaisons-genetiques'],
  [/\b(?:cytogenetique(?:\s+humaine)?)\b/i, 'cytogenetique'],
  [/\b(?:general information on fungi|generalites?\s+(?:sur\s+les\s+)?champignons|introduction a la mycologie|les champignons)\b/i, 'generalites-champignons'],
  [/\b(?:lower fungi|champignons inferieurs)\b/i, 'champignons-inferieurs'],
  [/\b(?:ascomycota|ascomycetes|champignons superieurs)\b/i, 'ascomycetes'],
  [/\b(?:basidiomycota|basidiomycetes|basidio)\b/i, 'basidiomycetes'],
  [/\b(?:mycetismes?)\b/i, 'mycetismes'],
  [/\b(?:mycotoxicoses?|mycotoxines?|botanique[- ]mycotoxines?)\b/i, 'mycotoxines-et-mycotoxicoses'],
  [/\b(?:o\s*g\s*m|ogm)\b/i, 'ogm'],
  [/\b(?:asteridae|asteridees?)\b/i, 'asteridees'],
  [/\b(?:rosidae|rosidees?)\b/i, 'rosidees'],
  [/\b(?:dico[- ]?archaiques)\b/i, 'dicotyledones-archaiques'],
  [/\b(?:aracees?|liliidees?|lilidees?)\b/i, 'monocotyledones-liliidees'],
  [/\b(?:diffusion(?:\s+phenomena)?|phenomene[s]?\s+de\s+diffusion)\b/i, 'diffusion'],
  [/\b(?:osmometrie|osmometry|osmose)\b/i, 'osmometrie'],
  [/\b(?:viscosite|viscom[eé]trie|ecoulement d un liquide|visco[- ]?\d*[- ]?ph)\b/i, 'viscosimetrie'],
  [/\b(?:phenomenes?\s+de\s+surface|tension superficielle)\b/i, 'phenomenes-de-surface'],
  [/\b(?:radioelements?|utilisation des radioelements)\b/i, 'radioelements'],
  [/\b(?:spectro(?:scopie|metrie)?\s*atomique)\b/i, 'spectrometrie-atomique'],
  [/\b(?:spectro(?:scopie)?\s*moleculaire)\b/i, 'spectroscopie-moleculaire'],
  [/\b(?:dosimetrie)\b/i, 'dosimetrie'],
  [/\b(?:macromolecules?)\b/i, 'macromolecules-et-colloides'],
  [/\b(?:electrophorese)\b/i, 'electrophorese'],
  [/\b(?:oedeme aigu pulmonaire|acute pulmonary edema|oap)\b/i, 'oedeme-aigu-pulmonaire'],
  [/\b(?:insuffisance cardiaque|heart failure)\b/i, 'insuffisance-cardiaque'],
  [/\b(?:insuffisance hepatique|hepatocellular failure|affection hep)\b/i, 'insuffisance-hepatique'],
  [/\b(?:insuffisance renale aigue)\b/i, 'insuffisance-renale-aigue'],
  [/\b(?:dysnatremies?)\b/i, 'dysnatremies'],
  [/\b(?:desequilibres? acido[- ]basiques?|desequilibres? a[- ]b)\b/i, 'desequilibres-acido-basiques'],
  [/\b(?:polyradiculoneuritis|myasthenie|prn)\b/i, 'polyradiculonevrite-et-myasthenie'],
  [/\b(?:pathophysiology of allergy|asthme)\b/i, 'asthme-et-allergie'],
  [/\b(?:solutions? tampons?)\b/i, 'solutions-tampons'],
  [/\b(?:neutrali[sd]ation acido[- ]basique|neutrali[sd]ation acide[- ]base|neutralisation)\b/i, 'neutralisation-acide-base'],
  [/\b(?:complexo(?:metrie)?|reactions? de complexation)\b/i, 'complexometrie'],
  [/\b(?:ph des solutions? aqueuses?|expression du ph)\b/i, 'ph-solutions-aqueuses'],
  [/\b(?:ph\s+(?:de\s+)?meme nature)\b/i, 'ph-meme-nature'],
  [/\b(?:ph\s+(?:de\s+)?nature differente)\b/i, 'ph-nature-differente'],
];

export function canonicalChapterKey(title: string): string {
  const fullNorm = stripAccentsAndNormalize(title)
    .replace(/([a-z]{4,})\d+$/g, '$1')
    .replace(/\s+\bph$/i, '')
    .trim();
  const norm = fullNorm
    .replace(/\b(?:les|la|le|l|des|du|de|d|the|of|and|et|cours?|suite|partie)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (const [pattern, key] of BILINGUAL_CHAPTER_SYNONYMS) {
    if (pattern.test(fullNorm) || pattern.test(norm)) {
      return key;
    }
  }
  return slugifyIdentifier(norm || fullNorm, 48);
}

function isCourseChapterSourceFile(
  item: DiscoveredFileEvidence,
  pathSegments: string[],
  effectiveCategory: DriveResourceCategory
): boolean {
  if (item.itemKind !== 'file') return false;
  if (/\.(?:jpg|jpeg|png|gif|webp|heic|zip|rar|7z)$/i.test(item.name)) return false;

  const folderSegments = pathSegments.slice(1, -1);
  // Exclude files inside Livres, TD, TP, EMD, Micro interrogation, Résumés, Solutions, Exposés, Emploi
  for (const seg of folderSegments) {
    const org = classifyOrganizationalFolder(seg);
    if (
      org === 'exam_container' ||
      org === 'exam_year_archive' ||
      org === 'reference_books' ||
      org === 'schedule_admin'
    ) {
      // Wait: in "2ème année ☆ / EMD1 / Biochimie / Cours / ...", the parent of the file is "Cours"!
      // Only reject if there is NO "Cours" folder after the container OR if the file itself is exam/td/tp/book
      continue;
    }
    const segCat = classifyResourceCategory(seg);
    const segNorm = stripAccentsAndNormalize(seg);
    if (
      segCat === 'td' ||
      segCat === 'tp' ||
      segCat === 'exam' ||
      segCat === 'correction' ||
      segCat === 'syllabus' ||
      /\b(?:resumes?|exposes?)\b/i.test(segNorm)
    ) {
      return false;
    }
  }

  // If file is inside Livres or Micro interrogation or emploi, NEVER use it as a chapter source
  if (
    folderSegments.some((seg) => {
      const org = classifyOrganizationalFolder(seg);
      return org === 'reference_books' || org === 'schedule_admin';
    })
  ) {
    return false;
  }

  if (effectiveCategory === 'td' || effectiveCategory === 'tp' || effectiveCategory === 'exam' || effectiveCategory === 'correction' || effectiveCategory === 'syllabus') {
    return false;
  }

  const fileNorm = stripAccentsAndNormalize(item.name);
  if (/\b(?:annexe|qcm|livre|book|fiche d evolution|feuille de reponse)\b/i.test(fileNorm)) {
    return false;
  }

  const hasCoursFolder = folderSegments.some(
    (seg) => classifyResourceCategory(seg) === 'cours'
  );
  if (hasCoursFolder || effectiveCategory === 'cours') {
    return true;
  }

  // Direct files inside Module or Module/S1/S2 (when not in TD/TP/EMD/Livres)
  const inExamContainer = folderSegments.some(
    (seg) =>
      classifyOrganizationalFolder(seg) === 'exam_container' ||
      classifyOrganizationalFolder(seg) === 'exam_year_archive'
  );
  if (inExamContainer) {
    return false;
  }

  return effectiveCategory === 'other';
}

function extractTitleFromSummaryForGenericFile(summary: string): string | null {
  if (!summary) return null;
  const parts = fixCommonMojibake(summary)
    .split('|')
    .map((p) => p.trim())
    .filter((p) => p.length >= 5 && !/[<>]|tblPr/i.test(p));

  for (let i = 0; i < parts.length; i += 1) {
    const p = parts[i];
    const pNorm = stripAccentsAndNormalize(p);
    if (
      /^(?:universite|republique|ministere|faculte|departement|plan du cours|intitule du cours|cours|chimie|biochimie|biophysique|botanique|genetique|physiopathologie|dr\b|figure\s*\d+|sous\s+classe|petit\s+lexique)/i.test(
        pNorm
      )
    ) {
      if (/^intitule du cours$/i.test(pNorm) && parts[i + 1]) {
        return parts[i + 1].replace(/^etude\s+/i, 'Étude ').slice(0, 90);
      }
      continue;
    }
    if (/^(?:chapter|chapitre)\s*\d+$/i.test(pNorm) && parts[i + 1]) {
      return parts[i + 1].slice(0, 90);
    }
    if (/[:;]$/.test(p) || //.test(p) || p.split(/\s+/).every((w) => w.length <= 2)) {
      continue;
    }
    if (!isPdfSectionHeadingOrNoise(p) && p.length <= 85) {
      return p;
    }
  }
  return null;
}

function isSupplementaryOrExcludedCourseFilename(rawFilename: string): boolean {
  const norm = stripAccentsAndNormalize(fixCommonMojibake(rawFilename).replace(/\.[a-z0-9]{2,5}$/i, ''));
  return /\b(?:annexe?|planches?|planchage|croquis|sch[eé]mas?|sh[eé]ma|lexique|exemple|application|r[eé]sum[eé]|exos?|notes?\s+importantes|notes?)\b/i.test(
    norm
  );
}

export function resolveReliableChaptersForCourseFile(
  item: DiscoveredFileEvidence,
  pathSegments: string[],
  effectiveCategory: DriveResourceCategory
): { chapters: string[]; needsGenericReview: boolean } {
  if (!isCourseChapterSourceFile(item, pathSegments, effectiveCategory)) {
    return { chapters: [], needsGenericReview: false };
  }
  if (isSupplementaryOrExcludedCourseFilename(item.name)) {
    return { chapters: [], needsGenericReview: false };
  }

  // 1. Check explicit multi-chapter declarations in extractedChapters (e.g. "Chapitre 1 : ...", "Chapitre 2 : ...")
  const explicitChapters: string[] = [];
  const seenExplicit = new Set<string>();
  for (const rawChap of item.extractedChapters) {
    const cleaned = fixCommonMojibake(rawChap).trim();
    if (isPdfSectionHeadingOrNoise(cleaned)) continue;
    const isTopLevelDecl = /^(?:chapitre|chapter|cours?|lecon|leçon|unite|unité)\s*(?:n[°o]?\s*)?(?:\d+|[ivx]+)\s*[:.\-–]\s*\S{3,}/i.test(
      cleaned
    );
    if (isTopLevelDecl) {
      const k = canonicalChapterKey(cleaned);
      if (!seenExplicit.has(k)) {
        seenExplicit.add(k);
        explicitChapters.push(cleaned);
      }
    }
  }

  if (explicitChapters.length >= 1) {
    return { chapters: explicitChapters, needsGenericReview: false };
  }

  // 2. Otherwise treat the course lecture document as ONE chapter, deriving clean topic from filename or summary
  const fromFilename = cleanCourseFilenameToChapterTitle(item.name);
  if (fromFilename) {
    return { chapters: [fromFilename], needsGenericReview: false };
  }

  const fromSummary = extractTitleFromSummaryForGenericFile(item.extractedSummary);
  if (fromSummary) {
    return { chapters: [fromSummary], needsGenericReview: false };
  }

  return { chapters: [], needsGenericReview: true };
}

export function analyzeExtractedDocumentText(
  text: string,
  filename: string
): {
  summary: string;
  chapters: string[];
  topics: string[];
  detectedSemester: 1 | 2 | null;
  questionsCount: number;
  hasCorrectionCue: boolean;
} {
  const lines = text
    .split(/\r?\n/)
    .map((line) => fixCommonMojibake(line))
    .filter((line) => line.length >= 3);

  const chapterCandidates: string[] = [];
  const seenChapters = new Set<string>();
  const topicCandidates: string[] = [];
  const seenTopics = new Set<string>();
  const fileCategory = classifyResourceCategory(filename);

  for (const line of lines.slice(0, 450)) {
    if (line.length > 140) continue;
    const strippedPrefix = line
      .replace(/^(?:semestre|sem\.?|s)\s*[12]\s*[-–:|]\s*/i, '')
      .trim();
    const candidateLine = strippedPrefix.length >= 4 ? strippedPrefix : line;

    const isExplicitTopLevelChapter =
      (/^(?:chapitre|chapter|cours?|lecon|leçon|unite|unité)\s*(?:n[°o]?\s*)?(?:\d+|[ivx]+)\s*[:.\-–]\s*\S{3,}/i.test(
        candidateLine
      ) ||
        /^(?:الفصل|المحور|الدرس)\s+\d+/u.test(candidateLine)) &&
      !isPdfSectionHeadingOrNoise(candidateLine);

    if (isExplicitTopLevelChapter && !seenChapters.has(candidateLine.toLowerCase())) {
      const cleaned = candidateLine.replace(/\s*[.·_]{3,}\s*\d*\s*$/, '').trim();
      if (cleaned.length >= 4 && cleaned.length <= 120) {
        seenChapters.add(cleaned.toLowerCase());
        chapterCandidates.push(cleaned);
      }
    } else if (
      line.length >= 5 &&
      line.length <= 80 &&
      /^(?:[-•*]|\d+[a-z]?[.)])\s+/.test(line)
    ) {
      const cleaned = line.replace(/^(?:[-•*]|\d+[a-z]?[.)])\s+/, '').trim();
      if (cleaned.length >= 4 && !seenTopics.has(cleaned.toLowerCase())) {
        seenTopics.add(cleaned.toLowerCase());
        topicCandidates.push(cleaned);
      }
    }
  }

  // Fallback chapter name from cleaned course filename if no explicit chapter headers were found
  if (chapterCandidates.length === 0 && fileCategory === 'cours') {
    const cleanBase = cleanCourseFilenameToChapterTitle(filename);
    if (cleanBase) {
      chapterCandidates.push(cleanBase);
    }
  }

  const sampleText = lines.slice(0, 200).join('\n');
  const questionMatches =
    text.match(/(?:^|\n)\s*(?:Q(?:CM|CS)?\s*\d+|Question\s*\d+|السؤال\s*\d+|\d+\s*[.)]\s+[^\n]{8,}\?)/gi) ??
    [];
  const hasCorrectionCue =
    /\b(corrig[eé]|correction|r[eé]ponse(?:s)?\s+juste(?:s)?|bar[eè]me|solution)\b/i.test(
      `${filename}\n${sampleText}`
    ) || /(?:الإجابة\s+الصحيحة|التصحيح)/.test(`${filename}\n${sampleText}`);

  const detectedSemester = detectSemesterEvidence(`${filename}\n${lines.slice(0, 40).join('\n')}`);
  const summary = lines.slice(0, 12).join(' | ').slice(0, 1200);

  return {
    summary,
    chapters: chapterCandidates.slice(0, 25),
    topics: topicCandidates.slice(0, 30),
    detectedSemester,
    questionsCount: questionMatches.length,
    hasCorrectionCue,
  };
}

function moduleSimilarityScore(discoveredNorm: string, dbCandidate: ExistingDbModuleSnapshot): number {
  const candidates = [dbCandidate.officialName, dbCandidate.titleFr, dbCandidate.titleAr]
    .map(stripAccentsAndNormalize)
    .filter((v) => v.length >= 2);

  let best = 0;
  for (const cand of candidates) {
    if (cand === discoveredNorm) return 1;

    const aTokens = new Set(discoveredNorm.split(' ').filter((t) => t.length >= 3));
    const bTokens = new Set(cand.split(' ').filter((t) => t.length >= 3));
    if (aTokens.size === 0 || bTokens.size === 0) continue;

    let overlap = 0;
    for (const token of aTokens) {
      if (bTokens.has(token)) overlap += 1;
    }
    const union = new Set([...aTokens, ...bTokens]).size;
    const jaccard = union > 0 ? overlap / union : 0;
    const minCoverage = overlap / Math.min(aTokens.size, bTokens.size);

    // Head-word match ("biochimie" -> "biochimie structurale et metabolique") is allowed at lower Jaccard (>= 0.30),
    // whereas trailing modifier overlap ("analytique" inside "toxicologie clinique et analytique") is rejected.
    const isHeadMatch =
      cand.startsWith(`${discoveredNorm} `) || discoveredNorm.startsWith(`${cand} `);
    if (
      (cand.includes(discoveredNorm) || discoveredNorm.includes(cand)) &&
      minCoverage === 1 &&
      (jaccard >= 0.45 || (isHeadMatch && jaccard >= 0.3))
    ) {
      best = Math.max(best, 0.85);
      continue;
    }

    best = Math.max(best, jaccard);
  }
  return best;
}

export function buildCurriculumInventoryComparison(params: {
  studyYear: number;
  rootFolderId: string;
  rootFolderName: string;
  items: DiscoveredFileEvidence[];
  dbModules: ExistingDbModuleSnapshot[];
  generatedAt?: string;
}): CurriculumDiscoveryInventory {
  const folders = params.items.filter((i) => i.itemKind === 'folder');
  const files = params.items.filter((i) => i.itemKind === 'file');

  const promoMap = new Map<
    string,
    {
      containerKind: 'explicit_promo' | 'shared_collection' | 'root';
      modules: Set<string>;
      totalFiles: number;
      inspectedFiles: number;
      unreadableFiles: number;
    }
  >();

  const excludedContainerMap = new Map<
    string,
    {
      folderName: string;
      pathText: string;
      category: ExcludedContainerCategory;
      fileIds: Set<string>;
      mappedModules: Set<string>;
      reason: string;
    }
  >();

  const uncertainItems: UncertainClassificationItem[] = [];

  interface MutableModuleAcc {
    normalizedKey: string;
    canonicalName: string;
    observedAliases: Map<string, string>;
    promos: Set<string>;
    promoBreakdown: Map<
      string,
      {
        observedFolderNames: Map<string, string>;
        totalFiles: number;
        inspectedFiles: number;
        unreadableFiles: number;
        coursFiles: number;
        chapterKeys: Set<string>;
        resourceCounts: Record<DriveResourceCategory, number>;
      }
    >;
    s1Evidence: Set<string>;
    s2Evidence: Set<string>;
    resourceCounts: Record<DriveResourceCategory, number>;
    totalFiles: number;
    inspectedFiles: number;
    unreadableFiles: number;
    uncertainFilesCount: number;
    genericCourseFilesCount: number;
    filenameInferredFilesCount: number;
    chapters: Map<
      string,
      { title: string; slug: string; sourceFiles: Set<string>; promoOrigins: Set<string> }
    >;
    topics: Set<string>;
    detectedQuestionsCount: number;
    sourceFiles: DiscoveredModuleInventory['sourceFiles'];
  }

  const moduleMap = new Map<string, MutableModuleAcc>();

  function ensureModuleAcc(canonicalName: string, normalizedKey: string): MutableModuleAcc {
    if (!moduleMap.has(normalizedKey)) {
      moduleMap.set(normalizedKey, {
        normalizedKey,
        canonicalName,
        observedAliases: new Map(),
        promos: new Set(),
        promoBreakdown: new Map(),
        s1Evidence: new Set(),
        s2Evidence: new Set(),
        resourceCounts: {
          cours: 0,
          td: 0,
          tp: 0,
          exam: 0,
          correction: 0,
          syllabus: 0,
          other: 0,
        },
        totalFiles: 0,
        inspectedFiles: 0,
        unreadableFiles: 0,
        uncertainFilesCount: 0,
        genericCourseFilesCount: 0,
        filenameInferredFilesCount: 0,
        chapters: new Map(),
        topics: new Set(),
        detectedQuestionsCount: 0,
        sourceFiles: [],
      });
    }
    return moduleMap.get(normalizedKey)!;
  }

  function recordExcludedContainer(entry: {
    key: string;
    folderName: string;
    pathText: string;
    category: ExcludedContainerCategory;
    reason: string;
    mappedModule?: string | null;
    fileId?: string | null;
  }) {
    if (!excludedContainerMap.has(entry.key)) {
      excludedContainerMap.set(entry.key, {
        folderName: entry.folderName,
        pathText: entry.pathText,
        category: entry.category,
        fileIds: new Set(),
        mappedModules: new Set(),
        reason: entry.reason,
      });
    }
    const rec = excludedContainerMap.get(entry.key)!;
    if (entry.fileId) rec.fileIds.add(entry.fileId);
    if (entry.mappedModule) rec.mappedModules.add(entry.mappedModule);
  }

  for (const item of params.items) {
    const pathSegments = splitPathSegmentsFromPathText(item.pathText);
    const effectiveSegs =
      pathSegments.length > 0 ? pathSegments : [params.rootFolderName, item.name];
    const folderSegsForItem =
      item.itemKind === 'folder' ? effectiveSegs : effectiveSegs.slice(0, -1);

    const inferred = inferHierarchyFromPath(folderSegsForItem, item.name);
    const promo = inferred.promoLabel ?? item.promoLabel ?? 'Racine (sans promo explicite)';
    const promoKind: 'explicit_promo' | 'shared_collection' | 'root' =
      inferred.promoKind ?? (promo === 'Racine (sans promo explicite)' ? 'root' : 'explicit_promo');

    if (!promoMap.has(promo)) {
      promoMap.set(promo, {
        containerKind: promoKind,
        modules: new Set(),
        totalFiles: 0,
        inspectedFiles: 0,
        unreadableFiles: 0,
      });
    }
    const promoEntry = promoMap.get(promo)!;

    // Record Depth-1 Promo/Collection containers explicitly as excluded from modules
    if (effectiveSegs.length >= 2 && promo !== 'Racine (sans promo explicite)') {
      const topName = effectiveSegs[1];
      const topCheck = isTopLevelPromoOrCollectionFolder(topName);
      if (topCheck.isContainer) {
        recordExcludedContainer({
          key: `top:${topName}`,
          folderName: topName,
          pathText: `${effectiveSegs[0]} / ${topName}`,
          category: topCheck.kind === 'shared_collection' ? 'year_collection' : 'promo',
          reason:
            topCheck.kind === 'shared_collection'
              ? 'Academic-year / shared Drive collection folder, not a module'
              : 'Promo / cohort container folder, not an academic module',
          fileId: item.itemKind === 'file' ? item.driveFileId : null,
        });
      }
    }

    // Record organizational containers (EMD, EMD1/2, Livres, 2020/2021/2022, emploi-SecA/B, root .zip)
    const subfolderSegs = effectiveSegs.slice(1, item.itemKind === 'folder' ? undefined : -1);
    for (let idx = 0; idx < subfolderSegs.length; idx += 1) {
      const seg = subfolderSegs[idx];
      if (idx === 0 && isTopLevelPromoOrCollectionFolder(seg).isContainer) continue;
      const org = classifyOrganizationalFolder(seg);
      if (
        org === 'exam_container' ||
        org === 'exam_year_archive' ||
        org === 'reference_books' ||
        org === 'schedule_admin'
      ) {
        const containerPath = [effectiveSegs[0], ...subfolderSegs.slice(0, idx + 1)].join(' / ');
        const reasonByCat: Record<string, string> = {
          exam_container: 'Exam / assessment container folder (child subfolders hold modules)',
          exam_year_archive: 'Nested exam year archive folder (not a separate Promo or module)',
          reference_books: 'Reference books / QCM library container (not an academic module)',
          schedule_admin: 'Schedule / administrative document (not an academic module)',
        };
        recordExcludedContainer({
          key: `org:${containerPath}`,
          folderName: seg,
          pathText: containerPath,
          category: org,
          reason: reasonByCat[org],
          fileId: item.itemKind === 'file' ? item.driveFileId : null,
        });
      }
    }

    if (item.itemKind === 'file' && effectiveSegs.length <= 2) {
      recordExcludedContainer({
        key: `rootfile:${item.driveFileId}`,
        folderName: item.name,
        pathText: item.pathText,
        category: 'root_archive',
        reason: 'Root-level archive or standalone file outside Promo/Module folders',
        fileId: item.driveFileId,
      });
    }

    // Determine canonical module (strictly from folder hierarchy first; never invent fake modules)
    let rawModuleName = inferred.moduleLabel;
    let filenameInferredOnly = false;

    if (!rawModuleName && item.itemKind === 'file') {
      if (
        inferred.insideExcludedContainer === 'exam_container' ||
        inferred.insideExcludedContainer === 'exam_year_archive'
      ) {
        const tentative = inferModuleFromFilenameOnly(item.name);
        uncertainItems.push({
          driveFileId: item.driveFileId,
          name: item.name,
          pathText: item.pathText,
          promoLabel: promo === 'Racine (sans promo explicite)' ? null : promo,
          tentativeModuleName: tentative,
          uncertainReason: tentative
            ? `Inside exam container without module subfolder; tentatively inferred as "${tentative}" from filename (requires human review)`
            : 'Inside exam container without module subfolder or identifiable module name (requires human review)',
          inspectionStatus: item.inspectionStatus,
          webViewLink: item.webViewLink,
        });
        if (tentative) {
          rawModuleName = tentative;
          filenameInferredOnly = true;
        }
      } else if (inferred.insideExcludedContainer === 'schedule_admin') {
        recordExcludedContainer({
          key: `org:${[effectiveSegs[0], ...subfolderSegs].join(' / ')}`,
          folderName: item.name,
          pathText: item.pathText,
          category: 'schedule_admin',
          reason: 'Schedule / administrative document (emploi), excluded from academic modules',
          fileId: item.driveFileId,
        });
      }
    }

    if (item.itemKind === 'file') {
      promoEntry.totalFiles += 1;
      if (item.inspectionStatus === 'inspected') {
        promoEntry.inspectedFiles += 1;
      } else if (
        item.inspectionStatus === 'scanned_pdf_review' ||
        item.inspectionStatus === 'unsupported_format' ||
        item.inspectionStatus === 'access_denied' ||
        item.inspectionStatus === 'error'
      ) {
        promoEntry.unreadableFiles += 1;
      }
    }

    if (!rawModuleName) continue;

    const canonical = canonicalizeModuleName(rawModuleName);
    if (!canonical.normalizedKey) continue;

    // Link mapped module back onto excluded containers in its ancestor path
    for (let idx = 0; idx < subfolderSegs.length; idx += 1) {
      const seg = subfolderSegs[idx];
      if (idx === 0 && isTopLevelPromoOrCollectionFolder(seg).isContainer) {
        recordExcludedContainer({
          key: `top:${seg}`,
          folderName: seg,
          pathText: `${effectiveSegs[0]} / ${seg}`,
          category:
            isTopLevelPromoOrCollectionFolder(seg).kind === 'shared_collection'
              ? 'year_collection'
              : 'promo',
          reason: '',
          mappedModule: canonical.canonicalName,
        });
        continue;
      }
      const org = classifyOrganizationalFolder(seg);
      if (
        org === 'exam_container' ||
        org === 'exam_year_archive' ||
        org === 'reference_books'
      ) {
        const containerPath = [effectiveSegs[0], ...subfolderSegs.slice(0, idx + 1)].join(' / ');
        recordExcludedContainer({
          key: `org:${containerPath}`,
          folderName: seg,
          pathText: containerPath,
          category: org,
          reason: '',
          mappedModule: canonical.canonicalName,
        });
      }
    }

    promoEntry.modules.add(canonical.canonicalName);

    const modAcc = ensureModuleAcc(canonical.canonicalName, canonical.normalizedKey);
    const cleanedAlias = cleanModuleFolderName(rawModuleName);
    if (cleanedAlias && !filenameInferredOnly) {
      const aliasKey = stripAccentsAndNormalize(cleanedAlias);
      const prevAlias = modAcc.observedAliases.get(aliasKey);
      if (!prevAlias || (/^[a-z]/.test(prevAlias) && /^[A-ZÀ-Ö]/.test(cleanedAlias))) {
        modAcc.observedAliases.set(aliasKey, cleanedAlias);
      }
    }
    if (promo !== 'Racine (sans promo explicite)') {
      modAcc.promos.add(promo);
    }

    if (!modAcc.promoBreakdown.has(promo)) {
      modAcc.promoBreakdown.set(promo, {
        observedFolderNames: new Map(),
        totalFiles: 0,
        inspectedFiles: 0,
        unreadableFiles: 0,
        coursFiles: 0,
        chapterKeys: new Set(),
        resourceCounts: {
          cours: 0,
          td: 0,
          tp: 0,
          exam: 0,
          correction: 0,
          syllabus: 0,
          other: 0,
        },
      });
    }
    const pBreak = modAcc.promoBreakdown.get(promo)!;
    if (cleanedAlias && !filenameInferredOnly) {
      const aliasKey = stripAccentsAndNormalize(cleanedAlias);
      const prevPb = pBreak.observedFolderNames.get(aliasKey);
      if (!prevPb || (/^[a-z]/.test(prevPb) && /^[A-ZÀ-Ö]/.test(cleanedAlias))) {
        pBreak.observedFolderNames.set(aliasKey, cleanedAlias);
      }
    }

    const effectiveSem = inferred.detectedSemester ?? item.detectedSemester;
    if (effectiveSem === 1) {
      modAcc.s1Evidence.add(item.pathText);
    } else if (effectiveSem === 2) {
      modAcc.s2Evidence.add(item.pathText);
    }

    if (item.itemKind === 'file') {
      const effectiveCat =
        inferred.resourceCategory !== 'other' ? inferred.resourceCategory : item.resourceCategory;

      modAcc.totalFiles += 1;
      modAcc.resourceCounts[effectiveCat] += 1;
      pBreak.totalFiles += 1;
      pBreak.resourceCounts[effectiveCat] += 1;

      if (effectiveCat === 'cours') {
        pBreak.coursFiles += 1;
      }

      if (filenameInferredOnly) {
        modAcc.uncertainFilesCount += 1;
        modAcc.filenameInferredFilesCount += 1;
      }

      if (item.inspectionStatus === 'inspected') {
        modAcc.inspectedFiles += 1;
        pBreak.inspectedFiles += 1;
      } else if (
        item.inspectionStatus === 'scanned_pdf_review' ||
        item.inspectionStatus === 'unsupported_format' ||
        item.inspectionStatus === 'access_denied' ||
        item.inspectionStatus === 'error'
      ) {
        modAcc.unreadableFiles += 1;
        pBreak.unreadableFiles += 1;
      }

      if (item.hasCorrectionCue && effectiveCat !== 'correction') {
        modAcc.resourceCounts.correction += 1;
        pBreak.resourceCounts.correction += 1;
      }

      modAcc.detectedQuestionsCount += item.extractedQuestionsCount;

      const resolvedChaps = resolveReliableChaptersForCourseFile(
        item,
        effectiveSegs,
        effectiveCat
      );
      if (resolvedChaps.needsGenericReview) {
        modAcc.uncertainFilesCount += 1;
        modAcc.genericCourseFilesCount += 1;
        uncertainItems.push({
          driveFileId: item.driveFileId,
          name: item.name,
          pathText: item.pathText,
          promoLabel: promo === 'Racine (sans promo explicite)' ? null : promo,
          tentativeModuleName: canonical.canonicalName,
          uncertainReason:
            'Generic numbered course file without extractable chapter title — manual review needed',
          inspectionStatus: item.inspectionStatus,
          webViewLink: item.webViewLink,
        });
      }

      for (const chapTitle of resolvedChaps.chapters) {
        const chapKey = canonicalChapterKey(chapTitle);
        if (!modAcc.chapters.has(chapKey)) {
          modAcc.chapters.set(chapKey, {
            title: chapTitle,
            slug: chapKey,
            sourceFiles: new Set(),
            promoOrigins: new Set(),
          });
        }
        const chapEntry = modAcc.chapters.get(chapKey)!;
        chapEntry.sourceFiles.add(item.name);
        if (promo !== 'Racine (sans promo explicite)') {
          chapEntry.promoOrigins.add(promo);
        }
        pBreak.chapterKeys.add(chapKey);
      }

      for (const topic of item.extractedTopics) {
        modAcc.topics.add(topic);
      }

      modAcc.sourceFiles.push({
        driveFileId: item.driveFileId,
        name: item.name,
        pathText: item.pathText,
        category: effectiveCat,
        inspectionStatus: item.inspectionStatus,
        webViewLink: item.webViewLink,
      });
    }
  }

  const targetYearDbModules = params.dbModules.filter((m) => m.studyYear === params.studyYear);
  const otherYearDbModules = params.dbModules.filter((m) => m.studyYear !== params.studyYear);

  const matchedDbIdsInYear = new Set<string>();
  const otherYearSameNameMatches: CurriculumDiscoveryInventory['currentDbSummary']['otherYearSameNameMatches'] =
    [];
  const proposedAdditions: CurriculumDiscoveryInventory['diffSummary']['proposedAdditions'] = [];
  const proposedCorrections: CurriculumDiscoveryInventory['diffSummary']['proposedCorrections'] =
    [];
  const duplicates: CurriculumDiscoveryInventory['diffSummary']['duplicates'] = [];

  const discoveredModules: DiscoveredModuleInventory[] = [];

  for (const acc of moduleMap.values()) {
    const canonicalName = acc.canonicalName;
    const observedAliases = Array.from(acc.observedAliases.values()).sort((a, b) =>
      a.localeCompare(b, 'fr')
    );

    let detectedSemester: 1 | 2 | null = null;
    let semesterStatus: 's1' | 's2' | 'annual' | 'unconfirmed' = 'unconfirmed';
    const semesterEvidence: string[] = [];
    const reviewFlags: string[] = [];
    if (acc.s1Evidence.size > 0 && acc.s2Evidence.size === 0) {
      detectedSemester = 1;
      semesterStatus = 's1';
      semesterEvidence.push(...Array.from(acc.s1Evidence).slice(0, 5));
    } else if (acc.s2Evidence.size > 0 && acc.s1Evidence.size === 0) {
      detectedSemester = 2;
      semesterStatus = 's2';
      semesterEvidence.push(...Array.from(acc.s2Evidence).slice(0, 5));
    } else if (acc.s1Evidence.size > 0 && acc.s2Evidence.size > 0) {
      semesterStatus = 'unconfirmed';
      reviewFlags.push('multi_semester_evidence_unconfirmed');
      semesterEvidence.push(
        `Course files appear across both S1 (${acc.s1Evidence.size} cues) and S2 (${acc.s2Evidence.size} cues) — presence of files in both semesters does NOT confirm official annual status; semester remains unconfirmed pending authoritative curriculum evidence`
      );
    } else {
      semesterStatus = 'unconfirmed';
      reviewFlags.push('no_explicit_semester_evidence');
    }

    if (acc.genericCourseFilesCount > 0) {
      reviewFlags.push('generic_numbered_course_files');
    }
    if (acc.filenameInferredFilesCount > 0) {
      reviewFlags.push('filename_inferred_files');
    }

    const missingResourceTypes: DiscoveredModuleInventory['missingResourceTypes'] = [];
    if (acc.resourceCounts.cours === 0) missingResourceTypes.push('cours');
    if (acc.resourceCounts.td === 0) missingResourceTypes.push('td');
    if (acc.resourceCounts.tp === 0) missingResourceTypes.push('tp');
    if (acc.resourceCounts.exam === 0) missingResourceTypes.push('exam');
    if (acc.resourceCounts.correction === 0) missingResourceTypes.push('correction');

    // Compare strictly against DB modules in target study year (never match Y1/Y5 records to Y2)
    let bestOfficialMatch: { mod: ExistingDbModuleSnapshot; score: number } | null = null;
    let bestDemoMatch: { mod: ExistingDbModuleSnapshot; score: number } | null = null;

    for (const dbMod of targetYearDbModules) {
      const score = moduleSimilarityScore(acc.normalizedKey, dbMod);
      if (score < 0.65) continue;
      if (!dbMod.isDemoSeed) {
        if (!bestOfficialMatch || score > bestOfficialMatch.score) {
          bestOfficialMatch = { mod: dbMod, score };
        }
      } else {
        if (!bestDemoMatch || score > bestDemoMatch.score) {
          bestDemoMatch = { mod: dbMod, score };
        }
      }
    }

    // Track ONLY strict exact/near-exact other-year matches as isolated informational notes (never auto-matched to Y2)
    for (const otherMod of otherYearDbModules) {
      const score = moduleSimilarityScore(acc.normalizedKey, otherMod);
      if (score >= 0.85) {
        otherYearSameNameMatches.push({
          dbModuleId: otherMod.id,
          dbCode: otherMod.code,
          dbTitle: otherMod.officialName || otherMod.titleFr || otherMod.titleAr,
          dbStudyYear: otherMod.studyYear,
          discoveredModuleName: canonicalName,
          isolatedNote: `Isolated to Y${otherMod.studyYear}; not matched or merged into Y${params.studyYear}`,
        });
      }
    }

    let dbComparison: DiscoveredModuleInventory['dbComparison'];
    const promosArr = Array.from(acc.promos).sort();
    const promoBreakdown: DiscoveredModulePromoBreakdown[] = Array.from(acc.promoBreakdown.entries())
      .map(([promoLabel, pb]) => ({
        promoLabel,
        observedFolderNames: Array.from(pb.observedFolderNames.values()).sort(),
        totalFiles: pb.totalFiles,
        inspectedFiles: pb.inspectedFiles,
        unreadableFiles: pb.unreadableFiles,
        coursFiles: pb.coursFiles,
        chaptersCount: pb.chapterKeys.size,
        resourceCounts: pb.resourceCounts,
      }))
      .sort((a, b) => a.promoLabel.localeCompare(b.promoLabel, 'fr'));

    const aliasSummary =
      observedAliases.length > 1
        ? ` (consolidated aliases: ${observedAliases.join(', ')})`
        : '';
    const classificationReason =
      `Verified module folder across ${promosArr.length || 1} promo/collection(s) with ${acc.totalFiles} files (${acc.resourceCounts.cours} cours, ${acc.chapters.size} deduplicated chapters)${aliasSummary}.`;

    if (bestOfficialMatch) {
      const matched = bestOfficialMatch.mod;
      matchedDbIdsInYear.add(matched.id);
      const notes: string[] = [];
      const exactTitle =
        stripAccentsAndNormalize(matched.officialName || matched.titleFr || matched.titleAr) ===
        acc.normalizedKey;

      if (!exactTitle) {
        notes.push(
          `Existing DB title "${matched.titleFr || matched.officialName}" differs from Drive folder "${canonicalName}"`
        );
      }
      if (detectedSemester && matched.semester !== detectedSemester) {
        notes.push(
          `Existing DB semester S${matched.semester} differs from Drive evidence S${detectedSemester}`
        );
      }
      const existingChapterSlugs = new Set(matched.chapters.map((c) => c.slug));
      const newChaptersCount = Array.from(acc.chapters.keys()).filter(
        (slug) => !existingChapterSlugs.has(slug)
      ).length;
      if (newChaptersCount > 0) {
        notes.push(`${newChaptersCount} newly discovered chapters missing in DB`);
      }

      const needsCorrection = notes.length > 0;
      dbComparison = {
        status: needsCorrection ? 'correction_needed' : 'matches_official',
        matchedDbModuleId: matched.id,
        matchedDbModuleCode: matched.code,
        matchedDbTitle: matched.officialName || matched.titleFr || matched.titleAr,
        matchedDbIsDemo: false,
        matchedDbVerificationStatus: matched.verificationStatus,
        notes,
      };

      if (needsCorrection) {
        proposedCorrections.push({
          moduleName: canonicalName,
          dbModuleId: matched.id,
          dbCode: matched.code,
          dbTitle: matched.officialName || matched.titleFr || matched.titleAr,
          reason: notes.join('; '),
        });
      } else {
        duplicates.push({
          moduleName: canonicalName,
          reason: 'Already exists in official curriculum database',
          promos: promosArr,
          observedAliases,
          matchedDbCode: matched.code,
        });
      }
    } else if (bestDemoMatch) {
      const demo = bestDemoMatch.mod;
      matchedDbIdsInYear.add(demo.id);
      dbComparison = {
        status: 'replaces_demo_only',
        matchedDbModuleId: demo.id,
        matchedDbModuleCode: demo.code,
        matchedDbTitle: demo.titleFr || demo.titleAr,
        matchedDbIsDemo: true,
        matchedDbVerificationStatus: demo.verificationStatus,
        notes: [
          `Only synthetic DEMO record "${demo.code}" exists in Y${params.studyYear} DB; Drive provides real evidence for an official entry`,
        ],
      };
      proposedAdditions.push({
        moduleName: canonicalName,
        promos: promosArr,
        observedAliases,
        detectedSemester,
        chaptersCount: acc.chapters.size,
        evidenceFilesCount: acc.totalFiles,
        classificationReason,
        needsReview: reviewFlags.length > 0,
      });
    } else {
      dbComparison = {
        status: 'new_addition',
        matchedDbModuleId: null,
        matchedDbModuleCode: null,
        matchedDbTitle: null,
        matchedDbIsDemo: false,
        matchedDbVerificationStatus: null,
        notes: [`Not present in Pharma-Helper official database for Year ${params.studyYear}`],
      };
      proposedAdditions.push({
        moduleName: canonicalName,
        promos: promosArr,
        observedAliases,
        detectedSemester,
        chaptersCount: acc.chapters.size,
        evidenceFilesCount: acc.totalFiles,
        classificationReason,
        needsReview: reviewFlags.length > 0,
      });
    }

    if (promosArr.length > 1 || observedAliases.length > 1) {
      duplicates.push({
        moduleName: canonicalName,
        reason:
          observedAliases.length > 1
            ? `Consolidated ${observedAliases.length} naming variants (${observedAliases.join(', ')}) across ${promosArr.length} Promos/collections`
            : `Appears across ${promosArr.length} Promos/collections (consolidated with per-Promo provenance)`,
        promos: promosArr,
        observedAliases,
        matchedDbCode: dbComparison.matchedDbModuleCode,
      });
    }

    discoveredModules.push({
      normalizedKey: acc.normalizedKey,
      moduleName: canonicalName,
      observedAliases,
      promos: promosArr,
      promoBreakdown,
      detectedSemester,
      semesterStatus,
      semesterEvidence,
      semesterConfidence: detectedSemester ? 'evidence_supported' : 'unconfirmed',
      resourceCounts: acc.resourceCounts,
      totalFiles: acc.totalFiles,
      inspectedFiles: acc.inspectedFiles,
      unreadableFiles: acc.unreadableFiles,
      uncertainFilesCount: acc.uncertainFilesCount,
      missingResourceTypes,
      chapters: Array.from(acc.chapters.values()).map((c) => ({
        title: c.title,
        slug: c.slug,
        sourceFiles: Array.from(c.sourceFiles).slice(0, 12),
        promoOrigins: Array.from(c.promoOrigins).sort(),
      })),
      topics: Array.from(acc.topics).slice(0, 40),
      detectedQuestionsCount: acc.detectedQuestionsCount,
      sourceFiles: acc.sourceFiles.slice(0, 120),
      evidenceStatus: 'evidence_supported_unconfirmed',
      classificationReason,
      reviewFlags,
      dbComparison,
    });
  }

  discoveredModules.sort((a, b) => a.moduleName.localeCompare(b.moduleName, 'fr'));

  const promosList: PromoComparisonSummary[] = Array.from(promoMap.entries())
    .map(([promoLabel, info]) => ({
      promoLabel,
      containerKind: info.containerKind,
      moduleNames: Array.from(info.modules).sort((a, b) => a.localeCompare(b, 'fr')),
      totalFiles: info.totalFiles,
      inspectedFiles: info.inspectedFiles,
      unreadableFiles: info.unreadableFiles,
    }))
    .sort((a, b) => a.promoLabel.localeCompare(b.promoLabel, 'fr'));

  const explicitPromos = promosList.filter(
    (p) => p.promoLabel !== 'Racine (sans promo explicite)'
  );
  const promoDifferences: CurriculumDiscoveryInventory['promoDifferences'] = [];
  if (explicitPromos.length > 1) {
    for (const mod of discoveredModules) {
      const present = mod.promos;
      const missing = explicitPromos
        .map((p) => p.promoLabel)
        .filter((promoName) => !present.includes(promoName));
      const variantNotes = mod.promoBreakdown
        .filter(
          (pb) =>
            pb.observedFolderNames.length > 0 &&
            pb.observedFolderNames.some((n) => n !== mod.moduleName)
        )
        .map((pb) => `${pb.promoLabel}: "${pb.observedFolderNames.join(', ')}"`);
      if ((missing.length > 0 && present.length > 0) || variantNotes.length > 0) {
        promoDifferences.push({
          moduleName: mod.moduleName,
          presentInPromos: present,
          missingFromPromos: missing,
          variantNotes,
        });
      }
    }
  }

  const excludedContainers: ExcludedContainerSummary[] = Array.from(
    excludedContainerMap.values()
  )
    .map((e) => ({
      folderName: e.folderName,
      pathText: e.pathText,
      category: e.category,
      filesCount: e.fileIds.size,
      mappedModulesCount: e.mappedModules.size,
      reason: e.reason,
    }))
    .sort((a, b) => a.pathText.localeCompare(b.pathText, 'fr'));

  const missingFromDriveButInDb = targetYearDbModules
    .filter((m) => !matchedDbIdsInYear.has(m.id))
    .map((m) => ({
      dbModuleId: m.id,
      dbCode: m.code,
      dbTitle: m.officialName || m.titleFr || m.titleAr,
      isDemoSeed: m.isDemoSeed,
      verificationStatus: m.verificationStatus,
    }));

  const unreadableFiles = files
    .filter((f) => f.inspectionStatus !== 'inspected')
    .map((f) => ({
      driveFileId: f.driveFileId,
      name: f.name,
      pathText: f.pathText,
      mimeType: f.mimeType,
      inspectionStatus: f.inspectionStatus,
      inspectionNote: f.inspectionNote,
      webViewLink: f.webViewLink,
    }));

  const totalChaptersDiscovered = discoveredModules.reduce(
    (sum, m) => sum + m.chapters.length,
    0
  );
  const totalQuestionsDetected = discoveredModules.reduce(
    (sum, m) => sum + m.detectedQuestionsCount,
    0
  );

  return {
    studyYear: params.studyYear,
    rootFolderId: params.rootFolderId,
    rootFolderName: params.rootFolderName,
    generatedAt: params.generatedAt ?? new Date().toISOString(),
    totals: {
      promosCount: explicitPromos.length > 0 ? explicitPromos.length : promosList.length,
      modulesCount: discoveredModules.length,
      foldersCount: folders.length,
      filesCount: files.length,
      inspectedFilesCount: files.filter((f) => f.inspectionStatus === 'inspected').length,
      unreadableFilesCount: unreadableFiles.length,
      chaptersDiscoveredCount: totalChaptersDiscovered,
      detectedQuestionsCount: totalQuestionsDetected,
      excludedContainersCount: excludedContainers.length,
      uncertainItemsCount: uncertainItems.length,
    },
    promos: promosList,
    excludedContainers,
    uncertainItems,
    promoDifferences,
    modules: discoveredModules,
    currentDbSummary: {
      totalYearModules: targetYearDbModules.length,
      verifiedOfficialCount: targetYearDbModules.filter(
        (m) => !m.isDemoSeed && m.verificationStatus === 'verified'
      ).length,
      unconfirmedOfficialCount: targetYearDbModules.filter(
        (m) => !m.isDemoSeed && m.verificationStatus !== 'verified'
      ).length,
      demoSeedCount: targetYearDbModules.filter((m) => m.isDemoSeed).length,
      otherYearSameNameMatches,
    },
    diffSummary: {
      proposedAdditions,
      proposedCorrections,
      duplicates,
      missingFromDriveButInDb,
    },
    unreadableFiles,
  };
}
