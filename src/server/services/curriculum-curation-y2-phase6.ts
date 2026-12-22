import crypto from 'node:crypto';
import type {
  CuratedSourceEvidenceEntry,
  CurationAction,
} from './curriculum-curation-y2';
import type { SemesterStatus } from './curriculum-service';

export const PHASE6_MANIFEST_KEY = 'phase6-y2-high-confidence-curation';
export const PHASE6_MANIFEST_PHASE = 'phase6_y2_curation';

export type StagingChapterKind = 'parent' | 'lecture' | 'subsection';
export type StagingCurationStatus = 'active' | 'merged' | 'converted_to_reference' | 'superseded';
export type StagingResourceKind = 'reference' | 'exercise';

export interface Phase6ChapterInput {
  id: string;
  draftId: string;
  stagingModuleId: string;
  moduleKey: string;
  parentStagingChapterId: string | null;
  chapterKind: StagingChapterKind;
  curationStatus: StagingCurationStatus;
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: string[];
  slug: string;
  titleFr: string;
  titleAr: string;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: CuratedSourceEvidenceEntry[];
}

export interface Phase6ModuleInput {
  id: string;
  normalizedKey: string;
  proposedCode: string;
  titleFr: string;
  semesterStatus: SemesterStatus;
  chapters: Phase6ChapterInput[];
}

export interface Phase6DriveItemInput {
  driveFileId: string;
  name: string;
  mimeType: string;
  pathText: string;
  promoLabel: string | null;
  inspectionStatus: string;
  detectedSemester: 1 | 2 | null;
  extractedSummary: string;
  webViewLink: string | null;
}

export interface Phase6ResourceInsertSpec {
  id: string;
  draftId: string;
  stagingModuleId: string;
  linkedStagingChapterId: string | null;
  resourceKind: StagingResourceKind;
  titleFr: string;
  titleAr: string;
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  webViewLink: string | null;
  inspectionStatus: string;
  curationNote: string;
  sourceEvidence: Record<string, unknown>;
  sortOrder: number;
}

export interface Phase6ChapterInsertSpec {
  id: string;
  draftId: string;
  stagingModuleId: string;
  parentStagingChapterId: string | null;
  chapterKind: StagingChapterKind;
  curationStatus: StagingCurationStatus;
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: string[];
  slug: string;
  titleFr: string;
  titleAr: string;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: CuratedSourceEvidenceEntry[];
}

export interface Phase6ChapterUpdateSpec {
  id: string;
  parentStagingChapterId: string | null;
  chapterKind: StagingChapterKind;
  curationStatus: StagingCurationStatus;
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: string[];
  titleFr: string;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: string[];
  promoOrigins: string[];
  sourceFileIds: string[];
  sourceFilenames: string[];
  sourceEvidence: CuratedSourceEvidenceEntry[];
}

export interface Phase6ManifestOperation {
  moduleKey: string;
  opType:
    | 'create_chapter'
    | 'rename_chapter'
    | 'set_hierarchy'
    | 'split_chapter_sources'
    | 'move_source_file'
    | 'attach_missed_source'
    | 'deduplicate_source_file'
    | 'merge_chapter'
    | 'convert_to_reference'
    | 'detach_to_exercise'
    | 'attach_reference_resource'
    | 'attach_manual_review_source'
    | 'attach_exercise_resource'
    | 'resolve_review_excluded'
    | 'flag_quality'
    | 'set_module_semester';
  targetChapterId: string | null;
  targetSlug: string;
  details: string;
  driveFileIds?: string[];
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
}

export interface Phase6ModuleSummaryEntry {
  normalizedKey: string;
  titleFr: string;
  semesterStatus: SemesterStatus;
  beforeChaptersCount: number;
  activeChaptersCount: number;
  parentChaptersCount: number;
  subsectionChaptersCount: number;
  mergedChaptersCount: number;
  convertedToReferenceCount: number;
  referenceResourcesCount: number;
  exerciseResourcesCount: number;
  flaggedChaptersCount: number;
}

export interface Phase6ComputationResult {
  beforeSnapshot: {
    draftId: string;
    capturedAt: string;
    totalChapters: number;
    chapters: Array<{
      id: string;
      stagingModuleId: string;
      parentStagingChapterId: string | null;
      chapterKind: StagingChapterKind;
      curationStatus: StagingCurationStatus;
      supersededByChapterId: string | null;
      resolutionNote: string;
      qualityFlags: string[];
      slug: string;
      titleFr: string;
      sortOrder: number;
      curationAction: CurationAction;
      curationNote: string;
      originalExtractedTitles: string[];
      promoOrigins: string[];
      sourceFileIds: string[];
      sourceFilenames: string[];
      sourceEvidence: CuratedSourceEvidenceEntry[];
    }>;
  };
  newChapters: Phase6ChapterInsertSpec[];
  chapterUpdates: Phase6ChapterUpdateSpec[];
  resources: Phase6ResourceInsertSpec[];
  operations: Phase6ManifestOperation[];
  summary: {
    phase: string;
    manifestKey: string;
    modulesCount: number;
    beforeChaptersCount: number;
    totalChapterRowsAfter: number;
    activeChaptersCount: number;
    mergedChaptersCount: number;
    convertedToReferenceCount: number;
    newChaptersCreatedCount: number;
    referenceResourcesCount: number;
    exerciseResourcesCount: number;
    flaggedChaptersCount: number;
    moduleBreakdown: Phase6ModuleSummaryEntry[];
  };
}

interface MutableChapterState {
  id: string;
  isNew: boolean;
  draftId: string;
  stagingModuleId: string;
  moduleKey: string;
  parentStagingChapterId: string | null;
  chapterKind: StagingChapterKind;
  curationStatus: StagingCurationStatus;
  supersededByChapterId: string | null;
  resolutionNote: string;
  qualityFlags: Set<string>;
  slug: string;
  titleFr: string;
  titleAr: string;
  sortOrder: number;
  curationAction: CurationAction;
  curationNote: string;
  originalExtractedTitles: Set<string>;
  promoOrigins: Set<string>;
  evidenceByFileId: Map<string, CuratedSourceEvidenceEntry>;
}

const BIOCH_GLUCIDES_METABOLIC_IDS = new Set([
  '1NjbUasDtz7Lc7TgunS9e5m8kQZTv454G',
  '1ZgfaO0ga-VfJ-zE8UFt1vzzdPdDvYD48',
  '1XMBVsHwrXLObKR6j0n_LypqQVAWT55lS',
]);

const BIOCH_PROTEINS_STRUCTURAL_IDS = new Set([
  '1eoWYFCM3_aAoke99_TetdrYBdjamZCrE',
  '1K8Ws3XfxSZA8aVNPkHmJcuGN8c4b6RYL',
]);

const BIOCH_AA_METABOLIC_MOVE_ID = '1odx_ahkVtgZ9iij_3L09cret5H81smES';
const BIOCH_DUP_LIPID_ID = '1YoQGVzy3JvkhvTBv4S2O9ho6RpPYwi8a';
const BIOCH_TD_BIOENERGETIQUE_ID = '1G41RlsHzrqR9OG8jQvuLcJNIT9xwpVBR';
const BIOCH_UNSUPPORTED_CC_ID = '1xt_BwM90tnAwU5YsnquGt0X2ntTZx3WK';
const BIOCH_SCANNED_ENZY_ID = '1i_P6lytEuO6DaFWMJarWk-7VaIZLnbIV';

const BP_EX_STATIQUE_ID = '1ApXnBpsu6oPlbTul2vjx4gmPuDXI1vLO';
const BP_STUB_DIFFUSION_ID = '1FL1lLaDAvWQKi3j1EFUDNdtnr_-Rl21r';
const BP_EX_SURFACE_ID = '1AyAsN80S4L0wR84G4iuWldywg2AmcML3';
const BP_EX_IR_ID = '123gBjHaJcXWyfC-bxBp18xz-CYZ7uWIK';
const BP_EX_FLUO_ID = '128jKQGr4fygMuqFITvNiori3YQRJj5kr';
const BP_EX_DOSI_ID = '1w5v3O1aBys3VLJLD7WLyTU03jUCMJG7k';

const BOT_MOVE_CH_INF_IDS = [
  '158BfwGIHvLcsfLRhc83E-RUmAxc7JzT7',
  '17XINYmqGCneFF99q8eOksuu7zSJPr_qw',
];
const BOT_MOVE_ASCO_IDS = [
  '1QDNVg3c7TMb8PmlTqE1Mlu7Kv4s7q3NT',
  '1UDbTb2Aqq0VK_bP2O2e2aLfiFWEpow0w',
];
const BOT_ATTACH_GEN_CHAMP_ID = '1wEbLDNA0xpnnGnTJNsrCWpVO3t9-bIs7';
const BOT_ATTACH_CH_INF_ID = '1RbJChEbC2j3BSlBoPQah5qsUeF7QVKQe';
const BOT_REF_RESOURCES: Array<{
  driveFileId: string;
  linkedSlug: string | null;
  titleFr: string;
  curationNote: string;
}> = [
  {
    driveFileId: '1qU2qefaDIYNBHL-adwOVOXamC-bRrmND',
    linkedSlug: null,
    titleFr: 'Lexique illustré de botanique pharmaceutique',
    curationNote: 'Document lexique de référence rattaché au module Botanique.',
  },
  {
    driveFileId: '18ta7B9JsI8KvklI7Cza413Y3VfOwz8UN',
    linkedSlug: 'lichens',
    titleFr: 'Planches botaniques : les lichens',
    curationNote: 'Planches iconographiques de référence rattachées au chapitre Les lichens.',
  },
  {
    driveFileId: '1Qai_rH3uXKBsYRR-jsX8rX3tAFgRC10M',
    linkedSlug: 'classe-monocotyledones',
    titleFr: 'Planches botaniques : Monocotylédones',
    curationNote:
      'Planches iconographiques de référence rattachées à la classe des Monocotylédones.',
  },
  {
    driveFileId: '19kGZxiPxRzZ1PFV6SXJjAQH0j7g9fKW9',
    linkedSlug: 'rosidees',
    titleFr: 'Annexe planches : Rosidées (2023–2024)',
    curationNote: 'Planches annexes de référence rattachées à la sous-classe des Rosidées.',
  },
  {
    driveFileId: '1t4sU5X1zti1EX5m9k4ochvpSzj4GlU-l',
    linkedSlug: 'rosidees',
    titleFr: 'Annexe planches : Rosidées (2021–2022)',
    curationNote: 'Planches annexes de référence rattachées à la sous-classe des Rosidées.',
  },
  {
    driveFileId: '1hYJIO3jhLEEcVx0KE-vtyXSacd_sRwTw',
    linkedSlug: 'classe-eudicots',
    titleFr: 'Schémas botaniques : Dicotylédones / Eudicots',
    curationNote:
      'Schémas de référence rattachés au chapitre Sous-classe des Eudicots / Dicotylédones archaïques.',
  },
];

const CA_MOVE_NEUT_IDS = [
  '1CDuT9KAj0cDKd6aFe9d5cVSRrUgSTGKz',
  '1UZ2pfFhUGsYx9z-PZFNlnG4p98EzGgr0',
  '1czONEaVgQt2Syq4Pg6fOpNC3TB8_I-3L',
];
const CA_ATTACH_REDOX_APP_ID = '1bbo460KE260imZllNkJuv2THtO1wplja';

const CM_SCANNED_CARBONATE_ID = '1GtZYAQuZ9FfuKT2ZyLhSxwdWF02wQ87Z';
const CM_REF_ANNEXE_NACL_ID = '1TIJwk1cVholfzco9neXAR4XqhOAhpUB4';

const GEN_REDISTRIBUTION_MAP: Array<{ driveFileId: string; targetSlug: string; label: string }> = [
  {
    driveFileId: '1xUfWfevIR7RtbULYoOG98nzqkCc1G_fQ',
    targetSlug: 'structure-acides-nucleiques',
    label: 'Génétique Moléculaire 1',
  },
  {
    driveFileId: '1-fUCbPEfZs-GKo1PhICgmEk7_40Ee1Gi',
    targetSlug: 'replication-adn',
    label: 'Génétique Moléculaire 2',
  },
  {
    driveFileId: '1-rL67CED8tNn4EZuImKMlrMGvK7O11tY',
    targetSlug: 'transcription',
    label: 'Génétique Moléculaire 3',
  },
];
const GEN_DUP_CHRO_REMOVE_ID = '1ZJBalCsvP89f66CtodeXPKe9fAF06Y-m';
const GEN_DUP_CHRO_KEEP_ID = '1Qs8rDXa_VP0e7X9g4XzTS437tKovxUrb';
const GEN_EX_LINKAGE_ID = '1TFnHQV2fuxsXCBIanDqmzgDGtJ6PtODu';
const GEN_HTML_STUB_IDS = new Set([
  '1fJdRq3ripsVV-9JmOiFEE--KFzy8qdgC',
  '1Bc-KrEsBJWRHmAvPI60mjxXmqaZzEyqn',
]);

const PHYSIO_ASTHME_IDS = new Set([
  '150RWMuGPrxYQFI45gbu0EF-YcP4SntKa',
  '15Pp-hr-hEDZ6ifi0OXRd1v8sztOEgDR5',
]);
const PHYSIO_ALLERGIE_ONLY_IDS = new Set([
  '16e9vIdgwPJBpc-sJPQ621Huesn-tBwhl',
  '1Hit7SHvuV2pFY3JP2H7OshdZDsDalFZY',
]);
const PHYSIO_COMPOSITE_OEDEME_ALLERGIE_IDS = new Set([
  '16lVro9OiNYedM42Tv6S2YnIMkXuMm7Vb',
  '1fkr7T8sxy9gAhDyjqPHQxqWlXlF05Bsu',
]);

function resolveCanonicalEvidence(
  raw: CuratedSourceEvidenceEntry,
  driveItemsById: Map<string, Phase6DriveItemInput>,
  roleOverride?: CuratedSourceEvidenceEntry['role']
): CuratedSourceEvidenceEntry {
  const drive = driveItemsById.get(raw.driveFileId);
  if (!drive) {
    return roleOverride ? { ...raw, role: roleOverride } : { ...raw };
  }
  return {
    driveFileId: drive.driveFileId,
    filename: drive.name,
    pathText: drive.pathText,
    promoLabel: drive.promoLabel ?? raw.promoLabel ?? null,
    webViewLink: drive.webViewLink ?? raw.webViewLink ?? null,
    inspectionStatus: drive.inspectionStatus,
    detectedSemester: drive.detectedSemester ?? raw.detectedSemester ?? null,
    role: roleOverride ?? raw.role,
  };
}

function makeEvidenceFromDriveItem(
  drive: Phase6DriveItemInput,
  role: CuratedSourceEvidenceEntry['role'] = 'primary'
): CuratedSourceEvidenceEntry {
  return {
    driveFileId: drive.driveFileId,
    filename: drive.name,
    pathText: drive.pathText,
    promoLabel: drive.promoLabel ?? null,
    webViewLink: drive.webViewLink ?? null,
    inspectionStatus: drive.inspectionStatus,
    detectedSemester: drive.detectedSemester ?? null,
    role,
  };
}

export function buildPhase6Year2Curation(params: {
  draftId: string;
  modules: Phase6ModuleInput[];
  driveItems: Phase6DriveItemInput[];
}): Phase6ComputationResult {
  const { draftId, modules, driveItems } = params;
  const driveItemsById = new Map<string, Phase6DriveItemInput>(
    driveItems.map((d) => [d.driveFileId, d])
  );

  const allExistingChapters = modules.flatMap((m) => m.chapters);
  const beforeSnapshot = {
    draftId,
    capturedAt: new Date().toISOString(),
    totalChapters: allExistingChapters.length,
    chapters: allExistingChapters.map((c) => ({
      id: c.id,
      stagingModuleId: c.stagingModuleId,
      parentStagingChapterId: c.parentStagingChapterId,
      chapterKind: c.chapterKind,
      curationStatus: c.curationStatus,
      supersededByChapterId: c.supersededByChapterId,
      resolutionNote: c.resolutionNote,
      qualityFlags: [...c.qualityFlags],
      slug: c.slug,
      titleFr: c.titleFr,
      sortOrder: c.sortOrder,
      curationAction: c.curationAction,
      curationNote: c.curationNote,
      originalExtractedTitles: [...c.originalExtractedTitles],
      promoOrigins: [...c.promoOrigins],
      sourceFileIds: [...c.sourceFileIds],
      sourceFilenames: [...c.sourceFilenames],
      sourceEvidence: c.sourceEvidence.map((e) => ({ ...e })),
    })),
  };

  // Build mutable chapter states keyed by `${moduleKey}::${slug}` and `id`
  const moduleByKey = new Map<string, Phase6ModuleInput>();
  const modChaptersMap = new Map<string, MutableChapterState[]>();
  const chapterByKeySlug = new Map<string, MutableChapterState>();

  for (const mod of modules) {
    moduleByKey.set(mod.normalizedKey, mod);
    const states: MutableChapterState[] = [];
    for (const ch of mod.chapters) {
      const evMap = new Map<string, CuratedSourceEvidenceEntry>();
      // Build evidence map with canonical Drive resolution so file IDs & filenames stay strictly index-aligned
      for (const ev of ch.sourceEvidence) {
        const resolved = resolveCanonicalEvidence(ev, driveItemsById);
        if (!evMap.has(resolved.driveFileId)) {
          evMap.set(resolved.driveFileId, resolved);
        }
      }
      // Fallback for any file ID in sourceFileIds missing from sourceEvidence
      for (let i = 0; i < ch.sourceFileIds.length; i += 1) {
        const fid = ch.sourceFileIds[i]!;
        if (evMap.has(fid)) continue;
        const drive = driveItemsById.get(fid);
        if (drive) {
          evMap.set(fid, makeEvidenceFromDriveItem(drive, 'primary'));
        } else {
          evMap.set(fid, {
            driveFileId: fid,
            filename: ch.sourceFilenames[i] ?? fid,
            pathText: '',
            promoLabel: null,
            webViewLink: null,
            inspectionStatus: 'inspected',
            detectedSemester: null,
            role: 'primary',
          });
        }
      }

      const st: MutableChapterState = {
        id: ch.id,
        isNew: false,
        draftId: ch.draftId,
        stagingModuleId: ch.stagingModuleId,
        moduleKey: mod.normalizedKey,
        parentStagingChapterId: ch.parentStagingChapterId ?? null,
        chapterKind: ch.chapterKind ?? 'lecture',
        curationStatus: ch.curationStatus ?? 'active',
        supersededByChapterId: ch.supersededByChapterId ?? null,
        resolutionNote: ch.resolutionNote ?? '',
        qualityFlags: new Set(ch.qualityFlags ?? []),
        slug: ch.slug,
        titleFr: ch.titleFr,
        titleAr: ch.titleAr,
        sortOrder: ch.sortOrder,
        curationAction: ch.curationAction,
        curationNote: ch.curationNote,
        originalExtractedTitles: new Set(ch.originalExtractedTitles),
        promoOrigins: new Set(ch.promoOrigins),
        evidenceByFileId: evMap,
      };
      states.push(st);
      chapterByKeySlug.set(`${mod.normalizedKey}::${ch.slug}`, st);
    }
    modChaptersMap.set(mod.normalizedKey, states);
  }

  const operations: Phase6ManifestOperation[] = [];
  const resources: Phase6ResourceInsertSpec[] = [];
  const resourceDedupeSet = new Set<string>();

  const addResource = (spec: Omit<Phase6ResourceInsertSpec, 'id'>) => {
    const dedupeKey = `${spec.stagingModuleId}::${spec.driveFileId}::${spec.resourceKind}`;
    if (resourceDedupeSet.has(dedupeKey)) return;
    resourceDedupeSet.add(dedupeKey);
    resources.push({
      id: `sres-${crypto.randomUUID().slice(0, 12)}`,
      ...spec,
    });
  };

  const createNewChapter = (params: {
    moduleKey: string;
    slug: string;
    titleFr: string;
    chapterKind: StagingChapterKind;
    sortOrder: number;
    curationAction: CurationAction;
    curationNote: string;
    resolutionNote: string;
    parentStagingChapterId?: string | null;
  }): MutableChapterState => {
    const mod = moduleByKey.get(params.moduleKey);
    if (!mod) {
      throw new Error(`Missing module "${params.moduleKey}" for Phase 6 new chapter "${params.slug}"`);
    }
    const existing = chapterByKeySlug.get(`${params.moduleKey}::${params.slug}`);
    if (existing) {
      return existing;
    }
    const newState: MutableChapterState = {
      id: `schap-${crypto.randomUUID().slice(0, 12)}`,
      isNew: true,
      draftId,
      stagingModuleId: mod.id,
      moduleKey: params.moduleKey,
      parentStagingChapterId: params.parentStagingChapterId ?? null,
      chapterKind: params.chapterKind,
      curationStatus: 'active',
      supersededByChapterId: null,
      resolutionNote: params.resolutionNote,
      qualityFlags: new Set(),
      slug: params.slug,
      titleFr: params.titleFr,
      titleAr: '',
      sortOrder: params.sortOrder,
      curationAction: params.curationAction,
      curationNote: params.curationNote,
      originalExtractedTitles: new Set([params.titleFr]),
      promoOrigins: new Set(),
      evidenceByFileId: new Map(),
    };
    modChaptersMap.get(params.moduleKey)!.push(newState);
    chapterByKeySlug.set(`${params.moduleKey}::${params.slug}`, newState);
    return newState;
  };

  const moveEvidenceIds = (
    from: MutableChapterState,
    to: MutableChapterState,
    driveFileIds: string[]
  ): string[] => {
    const moved: string[] = [];
    for (const fid of driveFileIds) {
      const ev = from.evidenceByFileId.get(fid);
      if (!ev) continue;
      from.evidenceByFileId.delete(fid);
      if (!to.evidenceByFileId.has(fid)) {
        to.evidenceByFileId.set(fid, ev);
        if (ev.promoLabel) to.promoOrigins.add(ev.promoLabel);
      }
      moved.push(fid);
    }
    return moved;
  };

  const detachToResource = (params: {
    chapter: MutableChapterState;
    driveFileId: string;
    resourceKind: StagingResourceKind;
    titleFr: string;
    curationNote: string;
    linkToChapter: boolean;
    keepChapterActive?: boolean;
  }): boolean => {
    const ev = params.chapter.evidenceByFileId.get(params.driveFileId);
    const drive = driveItemsById.get(params.driveFileId);
    if (!ev && !drive) return false;
    if (ev && !params.keepChapterActive) {
      // Remove from active lecture files when detaching an exercise from a lecture chapter
      params.chapter.evidenceByFileId.delete(params.driveFileId);
    }
    const filename = drive?.name ?? ev?.filename ?? params.driveFileId;
    const pathText = drive?.pathText ?? ev?.pathText ?? '';
    const promoLabel = drive?.promoLabel ?? ev?.promoLabel ?? null;
    const webViewLink = drive?.webViewLink ?? ev?.webViewLink ?? null;
    const inspectionStatus = drive?.inspectionStatus ?? ev?.inspectionStatus ?? 'inspected';
    addResource({
      draftId,
      stagingModuleId: params.chapter.stagingModuleId,
      linkedStagingChapterId: params.linkToChapter ? params.chapter.id : null,
      resourceKind: params.resourceKind,
      titleFr: params.titleFr,
      titleAr: '',
      driveFileId: params.driveFileId,
      filename,
      pathText,
      promoLabel,
      webViewLink,
      inspectionStatus,
      curationNote: params.curationNote,
      sourceEvidence: {
        sourceChapterId: params.chapter.id,
        sourceChapterSlug: params.chapter.slug,
        detectedSemester: drive?.detectedSemester ?? ev?.detectedSemester ?? null,
        extractedSummary: drive?.extractedSummary ?? '',
      },
      sortOrder: resources.filter((r) => r.stagingModuleId === params.chapter.stagingModuleId).length,
    });
    return true;
  };

  const mergeChapterInto = (
    source: MutableChapterState,
    target: MutableChapterState,
    note: string
  ) => {
    for (const [fid, ev] of source.evidenceByFileId.entries()) {
      if (!target.evidenceByFileId.has(fid)) {
        target.evidenceByFileId.set(fid, ev);
      }
      if (ev.promoLabel) target.promoOrigins.add(ev.promoLabel);
    }
    for (const title of source.originalExtractedTitles) {
      target.originalExtractedTitles.add(title);
    }
    for (const promo of source.promoOrigins) {
      target.promoOrigins.add(promo);
    }
    target.curationAction = 'deduplicated';
    source.curationStatus = 'merged';
    source.supersededByChapterId = target.id;
    source.parentStagingChapterId = null;
    source.resolutionNote = note;
  };

  const requireChapter = (moduleKey: string, slug: string): MutableChapterState => {
    const ch = chapterByKeySlug.get(`${moduleKey}::${slug}`);
    if (!ch) {
      throw new Error(`Expected staging chapter "${moduleKey}::${slug}" was not found in draft ${draftId}`);
    }
    return ch;
  };

  // ==========================================================================
  // 1. ANGLAIS
  // ==========================================================================
  if (moduleByKey.has('anglais')) {
    const angIntroTerm = requireChapter('anglais', 'an-introduction-to-pharmacologie-terminologie');
    angIntroTerm.qualityFlags.add('scanned_pdf_review');
    angIntroTerm.resolutionNote =
      'PDF scanné (1Ff3q6CYkwLVbihoj-58bSAJhpuVJN5m4) en attente d’OCR ; maintenu distinct de Pharmaceutical Terminology.';
    operations.push({
      moduleKey: 'anglais',
      opType: 'flag_quality',
      targetChapterId: angIntroTerm.id,
      targetSlug: angIntroTerm.slug,
      details: 'Kept unresolved scanned terminology handout separate.',
      driveFileIds: [...angIntroTerm.evidenceByFileId.keys()],
    });

    const angPharmaTerm = requireChapter('anglais', 'pharmaceutical-terminologie');
    angPharmaTerm.qualityFlags.add('scanned_pdf_review');
    angPharmaTerm.resolutionNote =
      'PDF scanné (1F_jpSUEkU43M_dZaN0z9tu6Fm9BJbsG-) en attente d’OCR ; maintenu distinct de An Introduction to Pharmacology and Terminology.';
    operations.push({
      moduleKey: 'anglais',
      opType: 'flag_quality',
      targetChapterId: angPharmaTerm.id,
      targetSlug: angPharmaTerm.slug,
      details: 'Kept unresolved scanned terminology handout separate.',
      driveFileIds: [...angPharmaTerm.evidenceByFileId.keys()],
    });

    // Convert 3 grammar/reference handouts to reference resources
    const angRefSpecs = [
      {
        slug: 'articles-a-an',
        titleFr: 'Articles (a, an, the) — Fiche de grammaire',
        note: 'Fiche de grammaire convertie en ressource de référence (source Drive préservée).',
      },
      {
        slug: 'pharmacy-abreviations',
        titleFr: 'Pharmacy Abbreviations — Fiche de référence',
        note: 'Liste d’abréviations convertie en ressource de référence (source Drive préservée).',
      },
      {
        slug: 'simple-compound-complex-sentences',
        titleFr: 'Simple, Compound, and Complex Sentences — Fiche de grammaire',
        note: 'Fiche de syntaxe anglaise convertie en ressource de référence (source Drive préservée).',
      },
    ];
    for (const refSpec of angRefSpecs) {
      const ch = requireChapter('anglais', refSpec.slug);
      ch.curationStatus = 'converted_to_reference';
      ch.resolutionNote = refSpec.note;
      const convertedIds: string[] = [];
      for (const fid of [...ch.evidenceByFileId.keys()]) {
        detachToResource({
          chapter: ch,
          driveFileId: fid,
          resourceKind: 'reference',
          titleFr: refSpec.titleFr,
          curationNote: refSpec.note,
          linkToChapter: false,
          keepChapterActive: true,
        });
        convertedIds.push(fid);
      }
      operations.push({
        moduleKey: 'anglais',
        opType: 'convert_to_reference',
        targetChapterId: ch.id,
        targetSlug: ch.slug,
        details: refSpec.note,
        driveFileIds: convertedIds,
      });
    }

    // Rename Anglais pharmaceutique to reflect verified plant/metabolite English content
    const angPharm = requireChapter('anglais', 'anglais-pharmaceutique');
    angPharm.titleFr = 'Anglais pharmaceutique : botanique et métabolites végétaux';
    angPharm.curationAction = 'normalized';
    angPharm.curationNote =
      'Intitulé précisé selon le contenu vérifié du support (botanique pharmaceutique et métabolites végétaux).';
    operations.push({
      moduleKey: 'anglais',
      opType: 'rename_chapter',
      targetChapterId: angPharm.id,
      targetSlug: angPharm.slug,
      details: 'Renamed Anglais pharmaceutique to Anglais pharmaceutique : botanique et métabolites végétaux.',
      driveFileIds: [...angPharm.evidenceByFileId.keys()],
    });

    // Group 5 Scientific Writing units under parent chapter
    const swParent = createNewChapter({
      moduleKey: 'anglais',
      slug: 'redaction-scientifique-en-anglais',
      titleFr: 'Rédaction scientifique en anglais (Scientific Writing)',
      chapterKind: 'parent',
      sortOrder: 7.5,
      curationAction: 'normalized',
      curationNote: 'Regroupement hiérarchique des 5 unités de rédaction scientifique en anglais.',
      resolutionNote: 'Parent créé en Phase 6 pour structurer les 5 unités Scientific Writing.',
    });
    operations.push({
      moduleKey: 'anglais',
      opType: 'create_chapter',
      targetChapterId: swParent.id,
      targetSlug: swParent.slug,
      details: 'Created Scientific Writing parent chapter.',
    });

    const swChildSlugs = [
      '1-general-intro-eng-french',
      '2-intr-eng-french',
      'mat-eng-french',
      'resu-eng-french',
      'unit-4-discussion-conclusion-eng',
    ];
    for (const slug of swChildSlugs) {
      const child = requireChapter('anglais', slug);
      child.parentStagingChapterId = swParent.id;
      child.chapterKind = 'subsection';
      operations.push({
        moduleKey: 'anglais',
        opType: 'set_hierarchy',
        targetChapterId: child.id,
        targetSlug: child.slug,
        details: `Nested under ${swParent.slug}.`,
      });
    }
  }

  // ==========================================================================
  // 2. BIOCHIMIE
  // ==========================================================================
  if (moduleByKey.has('biochimie')) {
    const glucides = requireChapter('biochimie', 'glucides');
    const neogluc = requireChapter('biochimie', 'neoglucogenese');
    glucides.titleFr = 'Structure des glucides';
    glucides.curationAction = 'normalized';
    glucides.curationNote =
      'Séparation structure/métabolisme : conservation des supports de chimie structurale des glucides.';

    const metGlucides = createNewChapter({
      moduleKey: 'biochimie',
      slug: 'metabolisme-des-glucides',
      titleFr: 'Métabolisme des glucides',
      chapterKind: 'parent',
      sortOrder: glucides.sortOrder + 0.5,
      curationAction: 'normalized',
      curationNote:
        'Chapitre parent regroupant les supports métaboliques des glucides et la néoglucogenèse.',
      resolutionNote:
        'Séparé de Structure des glucides (Phase 6) pour isoler glycolyse/métabolisme glucidique et néoglucogenèse.',
    });
    const movedGlucIds = moveEvidenceIds(glucides, metGlucides, [...BIOCH_GLUCIDES_METABOLIC_IDS]);
    neogluc.parentStagingChapterId = metGlucides.id;
    neogluc.chapterKind = 'subsection';
    operations.push({
      moduleKey: 'biochimie',
      opType: 'split_chapter_sources',
      targetChapterId: metGlucides.id,
      targetSlug: metGlucides.slug,
      details: `Split carbohydrate metabolism (${movedGlucIds.length} files moved) and nested neoglucogenese.`,
      driveFileIds: movedGlucIds,
    });

    // Lipid structure parent + subchapters
    const lipides = requireChapter('biochimie', 'lipides');
    lipides.chapterKind = 'parent';
    lipides.titleFr = 'Structure des lipides';
    for (const subSlug of ['2-lipides-simples', '3-lipides-complexes-hetero-lipides', 'sphingolipides']) {
      const sub = requireChapter('biochimie', subSlug);
      sub.parentStagingChapterId = lipides.id;
      sub.chapterKind = 'subsection';
    }
    operations.push({
      moduleKey: 'biochimie',
      opType: 'set_hierarchy',
      targetChapterId: lipides.id,
      targetSlug: lipides.slug,
      details: 'Structured Lipides parent with 3 structural subchapters.',
    });

    // Lipid metabolism parent + subchapters + deduplicate cours AG pdf.pdf
    const metLipides = requireChapter('biochimie', 'metabolisme-des-lipides');
    metLipides.chapterKind = 'parent';
    const agBeta = requireChapter('biochimie', 'acides-gras-et-beta-oxydation');
    agBeta.parentStagingChapterId = metLipides.id;
    agBeta.chapterKind = 'subsection';
    if (agBeta.evidenceByFileId.has(BIOCH_DUP_LIPID_ID)) {
      const dupEv = agBeta.evidenceByFileId.get(BIOCH_DUP_LIPID_ID)!;
      if (!lipides.evidenceByFileId.has(BIOCH_DUP_LIPID_ID)) {
        lipides.evidenceByFileId.set(BIOCH_DUP_LIPID_ID, dupEv);
        if (dupEv.promoLabel) lipides.promoOrigins.add(dupEv.promoLabel);
      }
      agBeta.evidenceByFileId.delete(BIOCH_DUP_LIPID_ID);
      agBeta.resolutionNote =
        'Doublon structurel cours AG pdf.pdf (1YoQGVzy3JvkhvTBv4S2O9ho6RpPYwi8a) délié de ce chapitre métabolique et conservé uniquement dans Structure des lipides.';
      operations.push({
        moduleKey: 'biochimie',
        opType: 'deduplicate_source_file',
        targetChapterId: agBeta.id,
        targetSlug: agBeta.slug,
        details: 'Unlinked duplicate structural lipid file 1YoQGVzy3JvkhvTBv4S2O9ho6RpPYwi8a (kept on Structure des lipides).',
        driveFileIds: [BIOCH_DUP_LIPID_ID],
      });
    }

    const chol = requireChapter('biochimie', 'cholesterol');
    chol.parentStagingChapterId = metLipides.id;
    chol.chapterKind = 'subsection';

    const cc = requireChapter('biochimie', 'corps-cetoniques');
    cc.parentStagingChapterId = metLipides.id;
    cc.chapterKind = 'subsection';
    if (cc.evidenceByFileId.has(BIOCH_UNSUPPORTED_CC_ID)) {
      cc.qualityFlags.add('unsupported_ppt');
      cc.resolutionNote =
        'Ancien format .ppt non extrait (1xt_BwM90tnAwU5YsnquGt0X2ntTZx3WK) ; conservé en attente de conversion sans suppression.';
    }
    operations.push({
      moduleKey: 'biochimie',
      opType: 'set_hierarchy',
      targetChapterId: metLipides.id,
      targetSlug: metLipides.slug,
      details: 'Structured Métabolisme des lipides parent with 3 metabolic subchapters.',
    });

    // Separate Amino Acid structure, Protein structure, and Amino Acid/Protein metabolism
    const aa = requireChapter('biochimie', 'acides-amines');
    const protMet = requireChapter('biochimie', 'proteines-et-metabolisme');
    aa.titleFr = 'Structure des acides aminés';
    aa.curationAction = 'normalized';
    aa.curationNote =
      'Séparation structure/métabolisme : conservation des supports structuraux des acides aminés.';

    const movedAaMetIds = moveEvidenceIds(aa, protMet, [BIOCH_AA_METABOLIC_MOVE_ID]);
    if (movedAaMetIds.length > 0) {
      operations.push({
        moduleKey: 'biochimie',
        opType: 'move_source_file',
        targetChapterId: protMet.id,
        targetSlug: protMet.slug,
        details: 'Moved confirmed amino acid metabolism file (1-General Amino Acid Metabolism.pdf) from Structure des acides aminés.',
        driveFileIds: movedAaMetIds,
      });
    }

    const structProt = createNewChapter({
      moduleKey: 'biochimie',
      slug: 'structure-des-proteines',
      titleFr: 'Structure des protéines',
      chapterKind: 'lecture',
      sortOrder: aa.sortOrder + 0.5,
      curationAction: 'normalized',
      curationNote: 'Chapitre structural séparé du métabolisme des protéines et des acides aminés.',
      resolutionNote:
        'Créé en Phase 6 pour isoler les supports de structure des protéines du chapitre métabolique.',
    });
    const movedProtStructIds = moveEvidenceIds(protMet, structProt, [
      ...BIOCH_PROTEINS_STRUCTURAL_IDS,
    ]);
    protMet.titleFr = 'Métabolisme des protéines et des acides aminés';
    protMet.curationAction = 'normalized';
    protMet.curationNote =
      'Regroupement exclusif des supports métaboliques des protéines et des acides aminés.';
    operations.push({
      moduleKey: 'biochimie',
      opType: 'split_chapter_sources',
      targetChapterId: structProt.id,
      targetSlug: structProt.slug,
      details: `Separated Structure des protéines (${movedProtStructIds.length} files moved) from Métabolisme des protéines et des acides aminés.`,
      driveFileIds: movedProtStructIds,
    });

    // Enzymologie kept pending OCR
    const enzymo = requireChapter('biochimie', 'enzymologie');
    if (enzymo.evidenceByFileId.has(BIOCH_SCANNED_ENZY_ID) || enzymo.evidenceByFileId.size > 0) {
      for (const ev of enzymo.evidenceByFileId.values()) {
        if (ev.driveFileId === BIOCH_SCANNED_ENZY_ID || ev.inspectionStatus === 'scanned_pdf_review') {
          enzymo.qualityFlags.add('scanned_pdf_review');
        }
      }
      enzymo.qualityFlags.add('scanned_pdf_review');
      enzymo.resolutionNote =
        'Support scanné (1i_P6lytEuO6DaFWMJarWk-7VaIZLnbIV) conservé en attente d’OCR.';
    }

    // Detach Bioénergétique TD into exercise resources
    const bioener = requireChapter('biochimie', 'bioenergetique');
    if (
      detachToResource({
        chapter: bioener,
        driveFileId: BIOCH_TD_BIOENERGETIQUE_ID,
        resourceKind: 'exercise',
        titleFr: 'Travaux dirigés de Biochimie N°9 — Bioénergétique',
        curationNote: 'TD détaché du cours magistral vers les ressources d’exercices.',
        linkToChapter: true,
      })
    ) {
      operations.push({
        moduleKey: 'biochimie',
        opType: 'detach_to_exercise',
        targetChapterId: bioener.id,
        targetSlug: bioener.slug,
        details: 'Detached Bioénergétique TD into exercise resources.',
        driveFileIds: [BIOCH_TD_BIOENERGETIQUE_ID],
      });
    }
  }

  // ==========================================================================
  // 3. BIOPHYSIQUE
  // ==========================================================================
  if (moduleByKey.has('biophysique')) {
    const statique = requireChapter('biophysique', 'statique-des-fluides-et-surfaces');
    statique.titleFr = 'Rappels : statique des fluides';
    statique.curationAction = 'normalized';
    statique.curationNote =
      'Intitulé aligné sur le contenu réel (statique des fluides), exercices détachés.';
    if (
      detachToResource({
        chapter: statique,
        driveFileId: BP_EX_STATIQUE_ID,
        resourceKind: 'exercise',
        titleFr: 'Exercices — Statique des fluides',
        curationNote: 'Série d’exercices détachée vers les ressources d’exercices.',
        linkToChapter: true,
      })
    ) {
      operations.push({
        moduleKey: 'biophysique',
        opType: 'detach_to_exercise',
        targetChapterId: statique.id,
        targetSlug: statique.slug,
        details: 'Detached exercise file from Statique des fluides.',
        driveFileIds: [BP_EX_STATIQUE_ID],
      });
    }

    const diff = requireChapter('biophysique', 'diffusion');
    const stubEv = diff.evidenceByFileId.get(BP_STUB_DIFFUSION_ID);
    if (stubEv) {
      diff.evidenceByFileId.set(
        BP_STUB_DIFFUSION_ID,
        resolveCanonicalEvidence(stubEv, driveItemsById, 'stub_preserved')
      );
      diff.qualityFlags.add('stub_easy_pdf_preserved');
      diff.resolutionNote =
        'Fichier stub « Easy PDF » (1FL1lLaDAvWQKi3j1EFUDNdtnr_-Rl21r) marqué stub_preserved ; contenu du chapitre intact.';
      operations.push({
        moduleKey: 'biophysique',
        opType: 'flag_quality',
        targetChapterId: diff.id,
        targetSlug: diff.slug,
        details: 'Marked Easy PDF stub as stub_preserved without deletion.',
        driveFileIds: [BP_STUB_DIFFUSION_ID],
      });
    }

    const bpExerciseSpecs = [
      {
        slug: 'phenomenes-de-surface',
        driveFileId: BP_EX_SURFACE_ID,
        titleFr: 'Exercices — Phénomènes de surface',
      },
      {
        slug: 'spectro-ir',
        driveFileId: BP_EX_IR_ID,
        titleFr: 'Exercices — Spectroscopie infrarouge (IR)',
      },
      {
        slug: 'fluorescence',
        driveFileId: BP_EX_FLUO_ID,
        titleFr: 'Exercices — Fluorescence',
      },
      {
        slug: 'dosimetrie',
        driveFileId: BP_EX_DOSI_ID,
        titleFr: 'Exercices — Dosimétrie X et gamma',
      },
    ];
    for (const ex of bpExerciseSpecs) {
      const ch = requireChapter('biophysique', ex.slug);
      if (
        detachToResource({
          chapter: ch,
          driveFileId: ex.driveFileId,
          resourceKind: 'exercise',
          titleFr: ex.titleFr,
          curationNote: 'Support d’exercices détaché du chapitre de cours vers les ressources d’exercices.',
          linkToChapter: true,
        })
      ) {
        operations.push({
          moduleKey: 'biophysique',
          opType: 'detach_to_exercise',
          targetChapterId: ch.id,
          targetSlug: ch.slug,
          details: `Detached ${ex.titleFr}.`,
          driveFileIds: [ex.driveFileId],
        });
      }
    }

    // Merge Spectrophotométrie -> Spectroscopie moléculaire (UV-Visible)
    const spectroPhoto = requireChapter('biophysique', 'spectrophotometrie');
    const spectroMol = requireChapter('biophysique', 'spectroscopie-moleculaire');
    spectroMol.titleFr = 'Spectroscopie moléculaire (UV-Visible)';
    spectroMol.curationNote =
      'Regroupement de Spectroscopie moléculaire et Spectrophotométrie (UV-Visible) avec conservation de toutes les sources.';
    mergeChapterInto(
      spectroPhoto,
      spectroMol,
      'Fusionné de manière réversible dans Spectroscopie moléculaire (UV-Visible) ; provenance Drive conservée.'
    );
    operations.push({
      moduleKey: 'biophysique',
      opType: 'merge_chapter',
      targetChapterId: spectroMol.id,
      targetSlug: spectroPhoto.slug,
      details: 'Reversibly merged spectrophotometrie into spectroscopie-moleculaire.',
      driveFileIds: [...spectroMol.evidenceByFileId.keys()],
    });
  }

  // ==========================================================================
  // 4. BOTANIQUE
  // ==========================================================================
  if (moduleByKey.has('botanique')) {
    const genChamp = requireChapter('botanique', 'generalites-champignons');
    const champInf = requireChapter('botanique', 'champignons-inferieurs');
    const asco = requireChapter('botanique', 'ascomycetes');

    const movedInf = moveEvidenceIds(genChamp, champInf, BOT_MOVE_CH_INF_IDS);
    if (movedInf.length > 0) {
      operations.push({
        moduleKey: 'botanique',
        opType: 'move_source_file',
        targetChapterId: champInf.id,
        targetSlug: champInf.slug,
        details: 'Moved misattached lower fungi files out of generalites-champignons.',
        driveFileIds: movedInf,
      });
    }

    const movedAsco = moveEvidenceIds(genChamp, asco, BOT_MOVE_ASCO_IDS);
    if (movedAsco.length > 0) {
      operations.push({
        moduleKey: 'botanique',
        opType: 'move_source_file',
        targetChapterId: asco.id,
        targetSlug: asco.slug,
        details: 'Moved misattached Ascomycetes files out of generalites-champignons.',
        driveFileIds: movedAsco,
      });
    }

    // Attach missed inspected Heilung FR files from drive_discovery_items
    const missedGen = driveItemsById.get(BOT_ATTACH_GEN_CHAMP_ID);
    if (missedGen && !genChamp.evidenceByFileId.has(missedGen.driveFileId)) {
      genChamp.evidenceByFileId.set(missedGen.driveFileId, makeEvidenceFromDriveItem(missedGen, 'primary'));
      if (missedGen.promoLabel) genChamp.promoOrigins.add(missedGen.promoLabel);
      operations.push({
        moduleKey: 'botanique',
        opType: 'attach_missed_source',
        targetChapterId: genChamp.id,
        targetSlug: genChamp.slug,
        details: 'Attached verified missed Heilung FR general mycology file.',
        driveFileIds: [missedGen.driveFileId],
      });
    }

    const missedInf = driveItemsById.get(BOT_ATTACH_CH_INF_ID);
    if (missedInf && !champInf.evidenceByFileId.has(missedInf.driveFileId)) {
      champInf.evidenceByFileId.set(missedInf.driveFileId, makeEvidenceFromDriveItem(missedInf, 'primary'));
      if (missedInf.promoLabel) champInf.promoOrigins.add(missedInf.promoLabel);
      operations.push({
        moduleKey: 'botanique',
        opType: 'attach_missed_source',
        targetChapterId: champInf.id,
        targetSlug: champInf.slug,
        details: 'Attached verified missed Heilung FR lower fungi file.',
        driveFileIds: [missedInf.driveFileId],
      });
    }

    // Mycology hierarchy
    genChamp.chapterKind = 'parent';
    const mycoSubs = [
      'champignons-inferieurs',
      'chytridiomycota',
      'mucoromycota',
      'ascomycetes',
      'basidiomycetes',
      'lichens',
      'mycotoxines-et-mycotoxicoses',
      'mycetismes',
    ];
    for (const s of mycoSubs) {
      const sub = requireChapter('botanique', s);
      sub.parentStagingChapterId = genChamp.id;
      sub.chapterKind = 'subsection';
    }

    // Angiosperms hierarchy + Eudicots/Dicotylédones archaïques merge
    const systAngio = requireChapter('botanique', 'introduction-systematique-angiospermes');
    systAngio.chapterKind = 'parent';

    const mono = requireChapter('botanique', 'classe-monocotyledones');
    mono.parentStagingChapterId = systAngio.id;
    mono.chapterKind = 'subsection';
    for (const s of ['monocotyledones-liliidees', 'commelinidees']) {
      const sub = requireChapter('botanique', s);
      sub.parentStagingChapterId = mono.id;
      sub.chapterKind = 'subsection';
    }

    const eudicots = requireChapter('botanique', 'classe-eudicots');
    const dicoArch = requireChapter('botanique', 'dicotyledones-archaiques');
    eudicots.titleFr = 'Sous-classe des Eudicots / Dicotylédones archaïques';
    eudicots.parentStagingChapterId = systAngio.id;
    eudicots.chapterKind = 'subsection';
    eudicots.curationNote =
      'Regroupement de Classe des Eudicots et Dicotylédones archaïques avec conservation de toutes les sources.';
    mergeChapterInto(
      dicoArch,
      eudicots,
      'Fusionné de manière réversible dans Sous-classe des Eudicots / Dicotylédones archaïques.'
    );
    operations.push({
      moduleKey: 'botanique',
      opType: 'merge_chapter',
      targetChapterId: eudicots.id,
      targetSlug: dicoArch.slug,
      details: 'Merged dicotyledones-archaiques into classe-eudicots.',
      driveFileIds: [...eudicots.evidenceByFileId.keys()],
    });

    const rosidees = requireChapter('botanique', 'rosidees');
    rosidees.parentStagingChapterId = systAngio.id;
    rosidees.chapterKind = 'subsection';
    for (const s of ['fabidees', 'malvidees']) {
      const sub = requireChapter('botanique', s);
      sub.parentStagingChapterId = rosidees.id;
      sub.chapterKind = 'subsection';
    }

    const asteridees = requireChapter('botanique', 'asteridees');
    asteridees.parentStagingChapterId = systAngio.id;
    asteridees.chapterKind = 'subsection';
    for (const s of ['1-apiacees', '2-asteracees']) {
      const sub = requireChapter('botanique', s);
      sub.parentStagingChapterId = asteridees.id;
      sub.chapterKind = 'subsection';
    }

    // Verified botanical reference lexicon & plates
    const botMod = moduleByKey.get('botanique')!;
    for (const ref of BOT_REF_RESOURCES) {
      const drive = driveItemsById.get(ref.driveFileId);
      if (!drive) continue;
      const linkedChap = ref.linkedSlug ? requireChapter('botanique', ref.linkedSlug) : null;
      addResource({
        draftId,
        stagingModuleId: botMod.id,
        linkedStagingChapterId: linkedChap ? linkedChap.id : null,
        resourceKind: 'reference',
        titleFr: ref.titleFr,
        titleAr: '',
        driveFileId: drive.driveFileId,
        filename: drive.name,
        pathText: drive.pathText,
        promoLabel: drive.promoLabel ?? null,
        webViewLink: drive.webViewLink ?? null,
        inspectionStatus: drive.inspectionStatus,
        curationNote: ref.curationNote,
        sourceEvidence: {
          detectedSemester: drive.detectedSemester,
          extractedSummary: drive.extractedSummary,
        },
        sortOrder: resources.filter((r) => r.stagingModuleId === botMod.id).length,
      });
      operations.push({
        moduleKey: 'botanique',
        opType: 'attach_reference_resource',
        targetChapterId: linkedChap ? linkedChap.id : null,
        targetSlug: ref.linkedSlug ?? 'module-level',
        details: `Attached verified reference resource ${drive.name}.`,
        driveFileIds: [drive.driveFileId],
      });
    }
  }

  // ==========================================================================
  // 5. CHIMIE ANALYTIQUE
  // ==========================================================================
  if (moduleByKey.has('chimie analytique')) {
    const theo = requireChapter('chimie analytique', 'theories-acide-base');
    const neut = requireChapter('chimie analytique', 'neutralisation-acide-base');
    theo.titleFr = 'Théories acide-base (protométrie en milieu aqueux)';
    theo.curationAction = 'normalized';
    theo.curationNote =
      'Intitulé recentré sur les théories acide-base et la protométrie en milieu aqueux ; courbes de titration déplacées vers Neutralisation.';

    const movedNeutIds = moveEvidenceIds(theo, neut, CA_MOVE_NEUT_IDS);
    if (movedNeutIds.length > 0) {
      operations.push({
        moduleKey: 'chimie analytique',
        opType: 'move_source_file',
        targetChapterId: neut.id,
        targetSlug: neut.slug,
        details: 'Moved misattached titration/neutralization files from theories-acide-base.',
        driveFileIds: movedNeutIds,
      });
    }

    // Attach missed redox file to mangani-ceri-chromi-synthese
    const mcc = requireChapter('chimie analytique', 'mangani-ceri-chromi-synthese');
    const missedRedox = driveItemsById.get(CA_ATTACH_REDOX_APP_ID);
    if (missedRedox && !mcc.evidenceByFileId.has(missedRedox.driveFileId)) {
      mcc.evidenceByFileId.set(missedRedox.driveFileId, makeEvidenceFromDriveItem(missedRedox, 'primary'));
      if (missedRedox.promoLabel) mcc.promoOrigins.add(missedRedox.promoLabel);
      operations.push({
        moduleKey: 'chimie analytique',
        opType: 'attach_missed_source',
        targetChapterId: mcc.id,
        targetSlug: mcc.slug,
        details: 'Attached missed inspected file 2 - Application des methodes Red-ox.',
        driveFileIds: [missedRedox.driveFileId],
      });
    }

    // Parent/subsection groupings
    mcc.chapterKind = 'parent';
    for (const s of ['manganimetrie', 'cerimetrie', 'chromimetrie']) {
      const sub = requireChapter('chimie analytique', s);
      sub.parentStagingChapterId = mcc.id;
      sub.chapterKind = 'subsection';
    }

    const halo = requireChapter('chimie analytique', 'halogenometrie');
    halo.chapterKind = 'parent';
    for (const s of ['chlorometrie', 'bromometrie', 'iodometrie']) {
      const sub = requireChapter('chimie analytique', s);
      sub.parentStagingChapterId = halo.id;
      sub.chapterKind = 'subsection';
    }

    const ell = requireChapter('chimie analytique', 'extraction-liquide-liquide');
    ell.chapterKind = 'parent';
    for (const s of [
      'applications-extraction-liquide-liquide',
      'etude-quantitative-extraction-par-un-solvant-non',
    ]) {
      const sub = requireChapter('chimie analytique', s);
      sub.parentStagingChapterId = ell.id;
      sub.chapterKind = 'subsection';
    }

    // Keep Précipitation vs Précipitation et solubilité explicitly separated
    const prec = requireChapter('chimie analytique', 'precipitation');
    const precSol = requireChapter('chimie analytique', 'precipitation-solubilite');
    precSol.qualityFlags.add('scanned_pdf_review');
    precSol.resolutionNote =
      'Support scanné (1VVISLy8wCG9vMrIo0xYCu9qfZRvRasPd) en attente d’OCR ; maintenu séparé de Réactions de précipitation (confiance moyenne).';
    prec.resolutionNote =
      'Maintenu distinct de Précipitation et solubilité tant que le PDF scanné n’est pas vérifié par OCR.';
  }

  // ==========================================================================
  // 6. CHIMIE MINÉRALE
  // ==========================================================================
  if (moduleByKey.has('chimie minerale')) {
    const carb = requireChapter('chimie minerale', 'carbonate-bicarbonate');
    if (carb.evidenceByFileId.has(CM_SCANNED_CARBONATE_ID) || carb.evidenceByFileId.size > 0) {
      carb.qualityFlags.add('scanned_pdf_review');
      carb.resolutionNote =
        'Support scanné (1GtZYAQuZ9FfuKT2ZyLhSxwdWF02wQ87Z) conservé en attente d’OCR.';
    }

    const cmMod = moduleByKey.get('chimie minerale')!;
    const naclAnnex = driveItemsById.get(CM_REF_ANNEXE_NACL_ID);
    if (naclAnnex) {
      const alcalins = requireChapter('chimie minerale', 'metaux-alcalins');
      addResource({
        draftId,
        stagingModuleId: cmMod.id,
        linkedStagingChapterId: alcalins.id,
        resourceKind: 'reference',
        titleFr: 'Annexe pharmacopée européenne (Ph. Eur. 2020) — Chlorure de sodium',
        titleAr: '',
        driveFileId: naclAnnex.driveFileId,
        filename: naclAnnex.name,
        pathText: naclAnnex.pathText,
        promoLabel: naclAnnex.promoLabel ?? null,
        webViewLink: naclAnnex.webViewLink ?? null,
        inspectionStatus: naclAnnex.inspectionStatus,
        curationNote:
          'Annexe monographique Ph. Eur. 2020 rattachée en ressource de référence (métaux alcalins / NaCl).',
        sourceEvidence: {
          detectedSemester: naclAnnex.detectedSemester,
          extractedSummary: naclAnnex.extractedSummary,
        },
        sortOrder: resources.filter((r) => r.stagingModuleId === cmMod.id).length,
      });
      operations.push({
        moduleKey: 'chimie minerale',
        opType: 'attach_reference_resource',
        targetChapterId: alcalins.id,
        targetSlug: alcalins.slug,
        details: 'Attached Ph. Eur. 2020 NaCl monograph annex as reference resource.',
        driveFileIds: [naclAnnex.driveFileId],
      });
    }
  }

  // ==========================================================================
  // 7. CULTURE GÉNÉRALE
  // ==========================================================================
  if (moduleByKey.has('culture generale')) {
    const cgRefSpecs = [
      {
        slug: 'politique-publique-medicament-algerie',
        titleFr: 'La politique publique du médicament en Algérie — Document de référence',
        note: 'Document de politique pharmaceutique converti en ressource de référence (source Drive préservée).',
      },
      {
        slug: 'industrie-medicament-algerie',
        titleFr: 'L’industrie du médicament en Algérie : état des lieux et contraintes — Référence',
        note: 'Dossier sectoriel converti en ressource de référence (source Drive préservée).',
      },
      {
        slug: 'pharmacien-officine-communication',
        titleFr: 'Le pharmacien d’officine : guide de communication — Référence',
        note: 'Guide pratique officinal converti en ressource de référence (source Drive préservée).',
      },
    ];
    for (const refSpec of cgRefSpecs) {
      const ch = requireChapter('culture generale', refSpec.slug);
      ch.curationStatus = 'converted_to_reference';
      ch.resolutionNote = refSpec.note;
      const convertedIds: string[] = [];
      for (const fid of [...ch.evidenceByFileId.keys()]) {
        detachToResource({
          chapter: ch,
          driveFileId: fid,
          resourceKind: 'reference',
          titleFr: refSpec.titleFr,
          curationNote: refSpec.note,
          linkToChapter: false,
          keepChapterActive: true,
        });
        convertedIds.push(fid);
      }
      operations.push({
        moduleKey: 'culture generale',
        opType: 'convert_to_reference',
        targetChapterId: ch.id,
        targetSlug: ch.slug,
        details: refSpec.note,
        driveFileIds: convertedIds,
      });
    }
  }

  // ==========================================================================
  // 8. GÉNÉTIQUE
  // ==========================================================================
  if (moduleByKey.has('genetique')) {
    const genMol = requireChapter('genetique', 'genetique-moleculaire');
    const structAn = requireChapter('genetique', 'structure-acides-nucleiques');
    const movedSummary: string[] = [];
    for (const item of GEN_REDISTRIBUTION_MAP) {
      const target = requireChapter('genetique', item.targetSlug);
      const moved = moveEvidenceIds(genMol, target, [item.driveFileId]);
      if (moved.length > 0) {
        movedSummary.push(`${item.label} -> ${target.slug}`);
      }
    }
    genMol.curationStatus = 'merged';
    genMol.supersededByChapterId = structAn.id;
    genMol.resolutionNote =
      'Chapitre générique dissous de manière réversible : Génétique Moléculaire 1 -> Structure et rôles des acides nucléiques, GM 2 -> Réplication de l’ADN, GM 3 -> La transcription.';
    operations.push({
      moduleKey: 'genetique',
      opType: 'merge_chapter',
      targetChapterId: structAn.id,
      targetSlug: genMol.slug,
      details: `Dissolved genetique-moleculaire and redistributed files (${movedSummary.join('; ') || 'provenance preserved'}).`,
      driveFileIds: GEN_REDISTRIBUTION_MAP.map((x) => x.driveFileId),
    });

    // Deduplicate identical 802930-byte Cours 8 pdf.pdf in chromatine-chromosomes
    const chro = requireChapter('genetique', 'chromatine-chromosomes');
    const dupChroEv = chro.evidenceByFileId.get(GEN_DUP_CHRO_REMOVE_ID);
    if (dupChroEv && chro.evidenceByFileId.has(GEN_DUP_CHRO_KEEP_ID)) {
      chro.evidenceByFileId.set(
        GEN_DUP_CHRO_REMOVE_ID,
        resolveCanonicalEvidence(dupChroEv, driveItemsById, 'duplicate_preserved')
      );
      chro.curationAction = 'deduplicated';
      chro.resolutionNote =
        'Doublon exact Cours 8 pdf.pdf (1ZJBalCsvP89f66CtodeXPKe9fAF06Y-m) marqué duplicate_preserved ; copie active unique 1Qs8rDXa_VP0e7X9g4XzTS437tKovxUrb.';
      operations.push({
        moduleKey: 'genetique',
        opType: 'deduplicate_source_file',
        targetChapterId: chro.id,
        targetSlug: chro.slug,
        details: 'Marked exact Cours 8 duplicate file as duplicate_preserved.',
        driveFileIds: [GEN_DUP_CHRO_REMOVE_ID, GEN_DUP_CHRO_KEEP_ID],
      });
    }

    // Cytogénétique parent -> anomalies chromosomiques subsection
    const cyto = requireChapter('genetique', 'cytogenetique');
    const anom = requireChapter('genetique', 'anomalies-chromosomiques');
    cyto.chapterKind = 'parent';
    anom.parentStagingChapterId = cyto.id;
    anom.chapterKind = 'subsection';

    // Detach 2-4-2exos du cour .pdf from linkage chapter
    const linkage = requireChapter('genetique', 'recombinaisons-genetiques-et-linkage');
    if (
      detachToResource({
        chapter: linkage,
        driveFileId: GEN_EX_LINKAGE_ID,
        resourceKind: 'exercise',
        titleFr: 'Exercices de génétique — Linkage et recombinaisons',
        curationNote: 'Exercices de cours détachés vers les ressources d’exercices (résumé de linkage conservé).',
        linkToChapter: true,
      })
    ) {
      operations.push({
        moduleKey: 'genetique',
        opType: 'detach_to_exercise',
        targetChapterId: linkage.id,
        targetSlug: linkage.slug,
        details: 'Detached 2-4-2exos du cour .pdf into exercise resources.',
        driveFileIds: [GEN_EX_LINKAGE_ID],
      });
    }

    // Flag HTML stubs & unreadable/scanned sources cleanly without merging
    for (const gChap of modChaptersMap.get('genetique') ?? []) {
      for (const ev of gChap.evidenceByFileId.values()) {
        if (GEN_HTML_STUB_IDS.has(ev.driveFileId) || ev.filename.toLowerCase().endsWith('.html')) {
          gChap.qualityFlags.add('html_stub_review');
        }
        if (ev.inspectionStatus === 'scanned_pdf_review') {
          gChap.qualityFlags.add('scanned_pdf_review');
        } else if (
          ev.inspectionStatus !== 'inspected' &&
          ev.role !== 'duplicate_preserved'
        ) {
          gChap.qualityFlags.add('unreadable_source_review');
        }
      }
      if (gChap.qualityFlags.size > 0 && !gChap.resolutionNote) {
        gChap.resolutionNote =
          'Source non lisible / HTML stub ou scannée signalée pour remplacement ou OCR ; aucune fusion effectuée.';
      }
    }
  }

  // ==========================================================================
  // 9. PHYSIOPATHOLOGIE
  // ==========================================================================
  if (moduleByKey.has('physiopathologie')) {
    // Merge circulation coronaire -> insuffisance coronaire
    const circCor = requireChapter('physiopathologie', 'physiopathologie-circulation-coronaire');
    const insCor = requireChapter('physiopathologie', 'insuffisance-coronaire');
    insCor.titleFr = 'Insuffisance coronaire (Physiopathologie de la circulation coronaire)';
    insCor.curationNote =
      'Regroupement de Physiopathologie de la circulation coronaire et Insuffisance coronaire.';
    mergeChapterInto(
      circCor,
      insCor,
      'Fusionné de manière réversible dans Insuffisance coronaire ; provenance Drive préservée.'
    );
    operations.push({
      moduleKey: 'physiopathologie',
      opType: 'merge_chapter',
      targetChapterId: insCor.id,
      targetSlug: circCor.slug,
      details: 'Merged physiopathologie-circulation-coronaire into insuffisance-coronaire.',
      driveFileIds: [...insCor.evidenceByFileId.keys()],
    });

    // Separate Asthme, Allergie, and Œdèmes cleanly
    const asthmeChap = requireChapter('physiopathologie', 'asthme-et-allergie');
    const allergieChap = requireChapter('physiopathologie', 'oedeme-allergie');
    const oedemesChap = requireChapter('physiopathologie', 'physiopathologie-des-oedemes');

    asthmeChap.titleFr = "Physiopathologie de l'asthme";
    asthmeChap.curationAction = 'normalized';
    asthmeChap.curationNote =
      'Séparation Asthme / Allergie / Œdèmes : chapitre dédié à la physiopathologie de l’asthme.';

    allergieChap.titleFr = "Physiopathologie de l'allergie";
    allergieChap.curationAction = 'normalized';
    allergieChap.curationNote =
      'Séparation Asthme / Allergie / Œdèmes : chapitre dédié à la physiopathologie de l’allergie (avec renvoi des supports mixtes Œdèmes & Allergie).';

    oedemesChap.titleFr = 'Physiopathologie des œdèmes';
    oedemesChap.curationAction = 'normalized';

    // Inspect each source file across Asthme & Allergie to route purely to Asthme vs Allergie vs composite
    for (const fid of [...asthmeChap.evidenceByFileId.keys()]) {
      const ev = asthmeChap.evidenceByFileId.get(fid)!;
      const drive = driveItemsById.get(fid);
      const summaryLower = (drive?.extractedSummary ?? '').toLowerCase();
      const nameLower = ev.filename.toLowerCase();
      const isPureAllergy =
        PHYSIO_ALLERGIE_ONLY_IDS.has(fid) ||
        (nameLower.includes('allerg') && !nameLower.includes('asthm'));
      const isAsthmaFile =
        (PHYSIO_ASTHME_IDS.has(fid) || (nameLower.includes('asthm') && !nameLower.includes('allerg'))) &&
        !(summaryLower.includes('allergy') && !summaryLower.includes('asthme') && !summaryLower.includes('asthma'));

      if (isPureAllergy || !isAsthmaFile) {
        moveEvidenceIds(asthmeChap, allergieChap, [fid]);
      }
    }

    // Move any pure asthma file that might have sat in allergieChap back to asthmeChap
    for (const fid of [...allergieChap.evidenceByFileId.keys()]) {
      const ev = allergieChap.evidenceByFileId.get(fid)!;
      const nameLower = ev.filename.toLowerCase();
      if (nameLower.includes('asthm') && !nameLower.includes('allerg')) {
        moveEvidenceIds(allergieChap, asthmeChap, [fid]);
      }
    }

    // Cross-link composite Oedème+Allergie files between Allergie and Œdèmes without losing provenance
    for (const fid of [...allergieChap.evidenceByFileId.keys(), ...oedemesChap.evidenceByFileId.keys()]) {
      const ev = allergieChap.evidenceByFileId.get(fid) ?? oedemesChap.evidenceByFileId.get(fid);
      if (!ev) continue;
      const nameLower = ev.filename.toLowerCase();
      const isComposite =
        PHYSIO_COMPOSITE_OEDEME_ALLERGIE_IDS.has(fid) ||
        ((nameLower.includes('oed') || nameLower.includes('œd')) && nameLower.includes('allerg'));
      if (isComposite) {
        const crossEv = resolveCanonicalEvidence(ev, driveItemsById, 'composite_cross_linked');
        allergieChap.evidenceByFileId.set(fid, crossEv);
        oedemesChap.evidenceByFileId.set(fid, crossEv);
        allergieChap.qualityFlags.add('composite_cross_linked');
        oedemesChap.qualityFlags.add('composite_cross_linked');
      }
    }

    operations.push({
      moduleKey: 'physiopathologie',
      opType: 'split_chapter_sources',
      targetChapterId: allergieChap.id,
      targetSlug: 'asthme-allergie-oedemes',
      details:
        'Separated Asthme, Allergie, and Œdèmes chapters with composite Oedème/Allergie cross-linking.',
    });
  }

  // ==========================================================================
  // Finalize outputs: index-aligned arrays, quality scan across all modules,
  // clean display ordering, and per-module summary counts.
  // ==========================================================================
  const newChapters: Phase6ChapterInsertSpec[] = [];
  const chapterUpdates: Phase6ChapterUpdateSpec[] = [];
  const moduleBreakdown: Phase6ModuleSummaryEntry[] = [];

  for (const mod of modules) {
    const states = modChaptersMap.get(mod.normalizedKey) ?? [];
    // Sort deterministically by sortOrder (tie-break by id) and re-index sortOrder cleanly
    states.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

    let activeChaptersCount = 0;
    let parentChaptersCount = 0;
    let subsectionChaptersCount = 0;
    let mergedChaptersCount = 0;
    let convertedToReferenceCount = 0;
    let flaggedChaptersCount = 0;

    states.forEach((st, idx) => {
      st.sortOrder = idx;

      // Also auto-propagate scanned_pdf_review / unsupported_ppt flags if active evidence has them
      if (st.curationStatus === 'active') {
        for (const ev of st.evidenceByFileId.values()) {
          if (ev.role === 'duplicate_preserved' || ev.role === 'stub_preserved') continue;
          if (ev.inspectionStatus === 'scanned_pdf_review') {
            st.qualityFlags.add('scanned_pdf_review');
          } else if (ev.inspectionStatus === 'unsupported_format' && ev.filename.toLowerCase().endsWith('.ppt')) {
            st.qualityFlags.add('unsupported_ppt');
          }
        }
      }

      const activeEntries = [...st.evidenceByFileId.values()].filter(
        (ev) => ev.role !== 'duplicate_preserved'
      );
      const allEntries = [...st.evidenceByFileId.values()].sort((a, b) =>
        a.driveFileId.localeCompare(b.driveFileId)
      );
      const activeIds = activeEntries
        .map((e) => e.driveFileId)
        .sort((a, b) => a.localeCompare(b));
      const activeById = new Map(activeEntries.map((e) => [e.driveFileId, e]));
      const alignedFilenames = activeIds.map((fid) => activeById.get(fid)!.filename);

      const flags = [...st.qualityFlags].sort();
      const promoOrigins = [...st.promoOrigins].sort();
      const originalTitles = [...st.originalExtractedTitles];

      if (st.curationStatus === 'active') {
        activeChaptersCount += 1;
        if (st.chapterKind === 'parent') parentChaptersCount += 1;
        if (st.chapterKind === 'subsection') subsectionChaptersCount += 1;
        if (flags.length > 0) flaggedChaptersCount += 1;
      } else if (st.curationStatus === 'merged') {
        mergedChaptersCount += 1;
      } else if (st.curationStatus === 'converted_to_reference') {
        convertedToReferenceCount += 1;
      }

      if (st.isNew) {
        newChapters.push({
          id: st.id,
          draftId: st.draftId,
          stagingModuleId: st.stagingModuleId,
          parentStagingChapterId: st.parentStagingChapterId,
          chapterKind: st.chapterKind,
          curationStatus: st.curationStatus,
          supersededByChapterId: st.supersededByChapterId,
          resolutionNote: st.resolutionNote,
          qualityFlags: flags,
          slug: st.slug,
          titleFr: st.titleFr,
          titleAr: st.titleAr,
          sortOrder: st.sortOrder,
          curationAction: st.curationAction,
          curationNote: st.curationNote,
          originalExtractedTitles: originalTitles,
          promoOrigins,
          sourceFileIds: activeIds,
          sourceFilenames: alignedFilenames,
          sourceEvidence: allEntries,
        });
      } else {
        chapterUpdates.push({
          id: st.id,
          parentStagingChapterId: st.parentStagingChapterId,
          chapterKind: st.chapterKind,
          curationStatus: st.curationStatus,
          supersededByChapterId: st.supersededByChapterId,
          resolutionNote: st.resolutionNote,
          qualityFlags: flags,
          titleFr: st.titleFr,
          sortOrder: st.sortOrder,
          curationAction: st.curationAction,
          curationNote: st.curationNote,
          originalExtractedTitles: originalTitles,
          promoOrigins,
          sourceFileIds: activeIds,
          sourceFilenames: alignedFilenames,
          sourceEvidence: allEntries,
        });
      }
    });

    const modRes = resources.filter((r) => r.stagingModuleId === mod.id);
    moduleBreakdown.push({
      normalizedKey: mod.normalizedKey,
      titleFr: mod.titleFr,
      semesterStatus: mod.semesterStatus,
      beforeChaptersCount: mod.chapters.length,
      activeChaptersCount,
      parentChaptersCount,
      subsectionChaptersCount,
      mergedChaptersCount,
      convertedToReferenceCount,
      referenceResourcesCount: modRes.filter((r) => r.resourceKind === 'reference').length,
      exerciseResourcesCount: modRes.filter((r) => r.resourceKind === 'exercise').length,
      flaggedChaptersCount,
    });
  }

  return {
    beforeSnapshot,
    newChapters,
    chapterUpdates,
    resources,
    operations,
    summary: {
      phase: PHASE6_MANIFEST_PHASE,
      manifestKey: PHASE6_MANIFEST_KEY,
      modulesCount: modules.length,
      beforeChaptersCount: allExistingChapters.length,
      totalChapterRowsAfter: allExistingChapters.length + newChapters.length,
      activeChaptersCount: moduleBreakdown.reduce((s, m) => s + m.activeChaptersCount, 0),
      mergedChaptersCount: moduleBreakdown.reduce((s, m) => s + m.mergedChaptersCount, 0),
      convertedToReferenceCount: moduleBreakdown.reduce(
        (s, m) => s + m.convertedToReferenceCount,
        0
      ),
      newChaptersCreatedCount: newChapters.length,
      referenceResourcesCount: resources.filter((r) => r.resourceKind === 'reference').length,
      exerciseResourcesCount: resources.filter((r) => r.resourceKind === 'exercise').length,
      flaggedChaptersCount: moduleBreakdown.reduce((s, m) => s + m.flaggedChaptersCount, 0),
      moduleBreakdown,
    },
  };
}
