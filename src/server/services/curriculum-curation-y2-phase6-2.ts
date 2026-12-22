import crypto from 'node:crypto';
import type { CuratedSourceEvidenceEntry, CurationAction } from './curriculum-curation-y2';
import type {
  Phase6ChapterInput,
  Phase6ChapterInsertSpec,
  Phase6ChapterUpdateSpec,
  Phase6DriveItemInput,
  Phase6ManifestOperation,
  Phase6ModuleInput,
  Phase6ResourceInsertSpec,
  StagingChapterKind,
  StagingCurationStatus,
} from './curriculum-curation-y2-phase6';

export const PHASE6_2_MANIFEST_KEY = 'phase6-2-y2-manual-review';
export const PHASE6_2_MANIFEST_PHASE = 'phase6_2_manual_review';

export type StagingReviewDecisionStatus =
  | 'excluded_from_year'
  | 'pending_manual_review'
  | 'resolved_included'
  | 'resolved_excluded';

export interface Phase6_2ReviewItemInput {
  id: string;
  draftId: string;
  itemKind: 'excluded' | 'uncertain';
  decisionStatus: StagingReviewDecisionStatus;
  driveFileId: string;
  filename: string;
  pathText: string;
  promoLabel: string | null;
  tentativeModuleName: string | null;
  inspectionStatus: string;
  webViewLink: string | null;
  reason: string;
  evidence: Record<string, unknown>;
}

export interface Phase6_2ReviewItemUpdateSpec {
  id: string;
  decisionStatus: StagingReviewDecisionStatus;
  reason: string;
  evidence: Record<string, unknown>;
}

export interface Phase6_2ResourceInput {
  id: string;
  stagingModuleId: string;
  driveFileId: string;
  resourceKind: 'reference' | 'exercise';
}

export interface Phase6_2ModuleSummaryEntry {
  normalizedKey: string;
  titleFr: string;
  activeChaptersCount: number;
  addedChaptersCount: number;
  updatedChaptersCount: number;
  addedReferenceResourcesCount: number;
  addedExerciseResourcesCount: number;
  flaggedChaptersCount: number;
}

export interface Phase6_2ComputationResult {
  beforeSnapshot: {
    draftId: string;
    capturedAt: string;
    totalChapters: number;
    existingResourceIds: string[];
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
    reviewItems: Array<{
      id: string;
      itemKind: 'excluded' | 'uncertain';
      decisionStatus: StagingReviewDecisionStatus;
      reason: string;
      evidenceJson: string;
    }>;
  };
  newChapters: Phase6ChapterInsertSpec[];
  chapterUpdates: Phase6ChapterUpdateSpec[];
  newResources: Phase6ResourceInsertSpec[];
  reviewItemUpdates: Phase6_2ReviewItemUpdateSpec[];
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
    updatedChaptersCount: number;
    addedReferenceResourcesCount: number;
    addedExerciseResourcesCount: number;
    totalReferenceResourcesAfter: number;
    totalExerciseResourcesAfter: number;
    flaggedChaptersCount: number;
    resolvedIncludedCount: number;
    resolvedExcludedCount: number;
    pendingManualReviewCount: number;
    totalExcludedCount: number;
    keptPendingDriveFileId: string;
    moduleBreakdown: Phase6_2ModuleSummaryEntry[];
  };
}

// Verified Google Drive file IDs from the 14 pending manual review items
export const P62_CM_GROUPE_13_ID = '1XRF0vNuCiiwZ3ka9IW2DmhDVbnR62ykU';
export const P62_BOT_EMD_EXAM_ID = '165MBPNVQ7RTKWIHKtvf46ZLH3t9z7nC1';
export const P62_BIOCH_BLANK_GRID_ID = '1Too8exkkrX162MpREaChsFM0SnW3MzsG';
export const P62_GEN_INTRO_NOTEBOOK_ID = '1X_mv7nQKuqxJO21uwty3RXdOPpyYemtI';
export const P62_GEN_LINKAGE_S1_ID = '1YI0fCNo3wvVkawu6HI8JlyU0P1jHx3uc';
export const P62_GEN_POLYALLEL_S2_ID = '1ySgSUEMx45BuWI_FG1HDzxlzVGdvoYFG';
export const P62_GEN_UMMTO_HUMAN_ID = '1jxJxtNcE_sZfTxkKLQfpjsecl92Ldh7j';
export const P62_GEN_BLANK_FICHE_ID = '11_PM5FDPPsyTcvPBQKjfHwy9dOTROCOq';
export const P62_BP_CHAP2_COLLIGATIVES_ID = '1Q-qw-sQbo5ETqudWGnBrIoFkVGInZEjY';
export const P62_BP_CHAP3_TENSION_SURF_ID = '18xim1sAjt6eR-Jt8n12X_NQh_ofYMGGw';
export const P62_BP_IMG_SEDIMENTATION_ID = '1fEkMuQPBhxra3qiQxwtamjUdMHpEVuAS';
export const P62_BP_UNITES_PRESSION_ID = '1f6FUJ4coZhAkcwsBZ4hX18qyMYiMMAZT';
export const P62_BP_CHAP9_BROKEN_HTML_ID = '1fsgHVyN0yrXxZLA5feBOtEmyqsn9hsoV';
export const P62_BP_COURE8_KEEP_PENDING_ID = '1fvtF3caixWU4v93jbHPO95cXuaLoFd6f';

interface MutableChapterState {
  id: string;
  isNew: boolean;
  dirty: boolean;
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

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildEvidenceEntry(
  rev: Phase6_2ReviewItemInput,
  driveItemsById: Map<string, Phase6DriveItemInput>,
  role: CuratedSourceEvidenceEntry['role'] = 'primary'
): CuratedSourceEvidenceEntry {
  const drive = driveItemsById.get(rev.driveFileId);
  const rawSem =
    drive?.detectedSemester ??
    (rev.evidence && (rev.evidence.detectedSemester === 1 || rev.evidence.detectedSemester === 2)
      ? rev.evidence.detectedSemester
      : null);
  return {
    driveFileId: rev.driveFileId,
    filename: drive?.name ?? rev.filename,
    pathText: drive?.pathText ?? rev.pathText,
    promoLabel: drive?.promoLabel ?? rev.promoLabel ?? null,
    webViewLink: drive?.webViewLink ?? rev.webViewLink ?? null,
    inspectionStatus: drive?.inspectionStatus ?? rev.inspectionStatus,
    detectedSemester: rawSem,
    role,
  };
}

export function buildPhase6_2Year2Curation(params: {
  draftId: string;
  modules: Phase6ModuleInput[];
  existingResources: Phase6_2ResourceInput[];
  reviewItems: Phase6_2ReviewItemInput[];
  driveItems: Phase6DriveItemInput[];
}): Phase6_2ComputationResult {
  const { draftId, modules, existingResources, reviewItems, driveItems } = params;
  const driveItemsById = new Map<string, Phase6DriveItemInput>(
    driveItems.map((d) => [d.driveFileId, d])
  );
  const reviewByFileId = new Map<string, Phase6_2ReviewItemInput>(
    reviewItems.map((r) => [r.driveFileId, r])
  );

  const allExistingChapters: Phase6ChapterInput[] = modules.flatMap((m) => m.chapters);

  const beforeSnapshot: Phase6_2ComputationResult['beforeSnapshot'] = {
    draftId,
    capturedAt: new Date().toISOString(),
    totalChapters: allExistingChapters.length,
    existingResourceIds: existingResources.map((r) => r.id),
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
    reviewItems: reviewItems.map((r) => ({
      id: r.id,
      itemKind: r.itemKind,
      decisionStatus: r.decisionStatus,
      reason: r.reason,
      evidenceJson: JSON.stringify(r.evidence ?? {}),
    })),
  };

  const moduleByKey = new Map<string, Phase6ModuleInput>();
  const modChaptersMap = new Map<string, MutableChapterState[]>();
  const chapterByKeySlug = new Map<string, MutableChapterState>();

  for (const mod of modules) {
    moduleByKey.set(mod.normalizedKey, mod);
    const states: MutableChapterState[] = [];
    for (const ch of mod.chapters) {
      const evMap = new Map<string, CuratedSourceEvidenceEntry>();
      for (const ev of ch.sourceEvidence) {
        if (!evMap.has(ev.driveFileId)) {
          evMap.set(ev.driveFileId, { ...ev });
        }
      }
      for (let i = 0; i < ch.sourceFileIds.length; i += 1) {
        const fid = ch.sourceFileIds[i]!;
        if (evMap.has(fid)) continue;
        const drive = driveItemsById.get(fid);
        evMap.set(fid, {
          driveFileId: fid,
          filename: drive?.name ?? ch.sourceFilenames[i] ?? fid,
          pathText: drive?.pathText ?? '',
          promoLabel: drive?.promoLabel ?? null,
          webViewLink: drive?.webViewLink ?? null,
          inspectionStatus: drive?.inspectionStatus ?? 'inspected',
          detectedSemester: drive?.detectedSemester ?? null,
          role: 'primary',
        });
      }

      const st: MutableChapterState = {
        id: ch.id,
        isNew: false,
        dirty: false,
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
  const newResources: Phase6ResourceInsertSpec[] = [];
  const reviewItemUpdates: Phase6_2ReviewItemUpdateSpec[] = [];
  const existingResDedupeSet = new Set(
    existingResources.map((r) => `${r.stagingModuleId}::${r.driveFileId}::${r.resourceKind}`)
  );

  const requireModule = (moduleKey: string): Phase6ModuleInput => {
    const mod = moduleByKey.get(moduleKey);
    if (!mod) {
      throw new Error(`Required module "${moduleKey}" not found in draft ${draftId}`);
    }
    return mod;
  };

  const requireReviewItem = (driveFileId: string): Phase6_2ReviewItemInput => {
    const rev = reviewByFileId.get(driveFileId);
    if (!rev) {
      throw new Error(`Expected review item "${driveFileId}" was not found in draft ${draftId}`);
    }
    return rev;
  };

  const findActiveChapter = (
    moduleKey: string,
    candidateSlugs: string[],
    titleKeywords: string[] = []
  ): MutableChapterState | null => {
    for (const slug of candidateSlugs) {
      const found = chapterByKeySlug.get(`${moduleKey}::${slug}`);
      if (found && found.curationStatus === 'active') return found;
    }
    const list = modChaptersMap.get(moduleKey) ?? [];
    for (const kw of titleKeywords) {
      const normKw = normalizeText(kw);
      const match = list.find(
        (c) => c.curationStatus === 'active' && normalizeText(c.titleFr).includes(normKw)
      );
      if (match) return match;
    }
    return null;
  };

  const createActiveChapter = (params: {
    moduleKey: string;
    slug: string;
    titleFr: string;
    curationNote: string;
    resolutionNote: string;
    sortOrder: number;
  }): MutableChapterState => {
    const mod = requireModule(params.moduleKey);
    const existing = chapterByKeySlug.get(`${params.moduleKey}::${params.slug}`);
    if (existing) {
      return existing;
    }
    const st: MutableChapterState = {
      id: `schap-${crypto.randomUUID().slice(0, 12)}`,
      isNew: true,
      dirty: true,
      draftId,
      stagingModuleId: mod.id,
      moduleKey: params.moduleKey,
      parentStagingChapterId: null,
      chapterKind: 'lecture',
      curationStatus: 'active',
      supersededByChapterId: null,
      resolutionNote: params.resolutionNote,
      qualityFlags: new Set(),
      slug: params.slug,
      titleFr: params.titleFr,
      titleAr: '',
      sortOrder: params.sortOrder,
      curationAction: 'normalized',
      curationNote: params.curationNote,
      originalExtractedTitles: new Set([params.titleFr]),
      promoOrigins: new Set(),
      evidenceByFileId: new Map(),
    };
    modChaptersMap.get(params.moduleKey)!.push(st);
    chapterByKeySlug.set(`${params.moduleKey}::${params.slug}`, st);
    return st;
  };

  const attachReviewEvidenceToChapter = (params: {
    chapter: MutableChapterState;
    rev: Phase6_2ReviewItemInput;
    extractedTitle?: string;
    qualityFlag?: string;
    resolutionNoteAddition: string;
    role?: CuratedSourceEvidenceEntry['role'];
  }) => {
    const { chapter, rev, extractedTitle, qualityFlag, resolutionNoteAddition, role } = params;
    const ev = buildEvidenceEntry(rev, driveItemsById, role ?? 'primary');
    if (!chapter.evidenceByFileId.has(ev.driveFileId)) {
      chapter.evidenceByFileId.set(ev.driveFileId, ev);
    }
    if (ev.promoLabel) {
      chapter.promoOrigins.add(ev.promoLabel);
    }
    if (extractedTitle) {
      chapter.originalExtractedTitles.add(extractedTitle);
    }
    if (qualityFlag) {
      chapter.qualityFlags.add(qualityFlag);
    }
    chapter.resolutionNote = chapter.resolutionNote
      ? `${chapter.resolutionNote} | ${resolutionNoteAddition}`
      : resolutionNoteAddition;
    chapter.dirty = true;
  };

  const addResourceIfAbsent = (params: {
    moduleKey: string;
    linkedChapterId: string | null;
    resourceKind: 'reference' | 'exercise';
    titleFr: string;
    curationNote: string;
    rev: Phase6_2ReviewItemInput;
    extraEvidence?: Record<string, unknown>;
  }): Phase6ResourceInsertSpec => {
    const mod = requireModule(params.moduleKey);
    const dedupeKey = `${mod.id}::${params.rev.driveFileId}::${params.resourceKind}`;
    const drive = driveItemsById.get(params.rev.driveFileId);
    const existingCount =
      existingResources.filter((r) => r.stagingModuleId === mod.id).length +
      newResources.filter((r) => r.stagingModuleId === mod.id).length;

    const spec: Phase6ResourceInsertSpec = {
      id: `sres-${crypto.randomUUID().slice(0, 12)}`,
      draftId,
      stagingModuleId: mod.id,
      linkedStagingChapterId: params.linkedChapterId,
      resourceKind: params.resourceKind,
      titleFr: params.titleFr,
      titleAr: '',
      driveFileId: params.rev.driveFileId,
      filename: drive?.name ?? params.rev.filename,
      pathText: drive?.pathText ?? params.rev.pathText,
      promoLabel: drive?.promoLabel ?? params.rev.promoLabel ?? null,
      webViewLink: drive?.webViewLink ?? params.rev.webViewLink ?? null,
      inspectionStatus: drive?.inspectionStatus ?? params.rev.inspectionStatus,
      curationNote: params.curationNote,
      sourceEvidence: {
        detectedSemester: drive?.detectedSemester ?? null,
        extractedSummary: drive?.extractedSummary ?? '',
        resolvedFromReviewItemId: params.rev.id,
        ...(params.extraEvidence ?? {}),
      },
      sortOrder: existingCount,
    };
    if (!existingResDedupeSet.has(dedupeKey)) {
      existingResDedupeSet.add(dedupeKey);
      newResources.push(spec);
    }
    return spec;
  };

  const markReviewResolved = (params: {
    rev: Phase6_2ReviewItemInput;
    decisionStatus: 'resolved_included' | 'resolved_excluded';
    reason: string;
    resolutionMeta: Record<string, unknown>;
  }) => {
    reviewItemUpdates.push({
      id: params.rev.id,
      decisionStatus: params.decisionStatus,
      reason: params.reason,
      evidence: {
        ...params.rev.evidence,
        phase6_2Resolution: {
          previousDecisionStatus: params.rev.decisionStatus,
          previousReason: params.rev.reason,
          decisionStatus: params.decisionStatus,
          ...params.resolutionMeta,
        },
      },
    });
  };

  // ==========================================================================
  // A) Y2-CHIMIE-MINERALE
  // ==========================================================================
  {
    const rev = requireReviewItem(P62_CM_GROUPE_13_ID);
    const target =
      findActiveChapter(
        'chimie minerale',
        ['elements-groupe-13-terreux'],
        ['elements du groupe 13', 'groupe 13']
      ) ?? null;
    if (!target) {
      throw new Error('Expected chapter "elements-groupe-13-terreux" missing in Y2-CHIMIE-MINERALE');
    }
    attachReviewEvidenceToChapter({
      chapter: target,
      rev,
      extractedTitle: 'Éléments groupe 13 (Dr. BENLATRACHE.H)',
      resolutionNoteAddition:
        'Phase 6.2 : provenance du cours vérifié « 5-groupe 13 .pdf » (Éléments groupe 13, Dr. BENLATRACHE.H) rattachée.',
    });
    markReviewResolved({
      rev,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus) : Cours vérifié « Éléments groupe 13 » (Dr. BENLATRACHE.H) rattaché au chapitre « Groupe III (13) : Éléments du groupe 13 (Les terreux) ».',
      resolutionMeta: {
        targetModuleKey: 'chimie minerale',
        targetChapterId: target.id,
        targetChapterSlug: target.slug,
      },
    });
    operations.push({
      moduleKey: 'chimie minerale',
      opType: 'attach_manual_review_source',
      targetChapterId: target.id,
      targetSlug: target.slug,
      details:
        'Attached verified lecture 5-groupe 13 .pdf (Éléments groupe 13, Dr. BENLATRACHE.H) into elements-groupe-13-terreux and resolved review item.',
      driveFileIds: [rev.driveFileId],
    });
  }

  // ==========================================================================
  // B) Y2-BOTANIQUE
  // ==========================================================================
  {
    const rev = requireReviewItem(P62_BOT_EMD_EXAM_ID);
    const createdRes = addResourceIfAbsent({
      moduleKey: 'botanique',
      linkedChapterId: null,
      resourceKind: 'exercise',
      titleFr: 'Examen E.M.D II — Botanique Pharmaceutique (Annaba, 30 juin 2021)',
      curationNote:
        'Examen scanné de 38 pages (« E.M.D II Botanique Pharmaceutique », Annaba 30 juin 2021, Promo 2019, annotations étudiantes manuscrites sans corrigé officiel) classé en ressource d’exercice/examen ; extraction des questions différée.',
      rev,
      extraEvidence: {
        resourceClassification: 'exam_exercise_deferred_extraction',
        pagesCount: 38,
        faculty: 'Annaba',
        examDate: '2021-06-30',
        hasOfficialKey: false,
      },
    });
    markReviewResolved({
      rev,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus en ressource exercice/examen) : E.M.D II Botanique Pharmaceutique (38 pages scannées, Annaba juin 2021, Promo 2019, sans corrigé officiel) classé dans Y2-BOTANIQUE sans extraction immédiate des questions.',
      resolutionMeta: {
        targetModuleKey: 'botanique',
        targetResourceId: createdRes.id,
        resourceKind: 'exercise',
      },
    });
    operations.push({
      moduleKey: 'botanique',
      opType: 'attach_exercise_resource',
      targetChapterId: null,
      targetSlug: 'y2-botanique-emd-ii-2021',
      details:
        'Classified Emd Botanique de deuxième semestre (38-page scanned EMD II exam without official key) as exercise resource in Y2-BOTANIQUE; question extraction deferred.',
      driveFileIds: [rev.driveFileId],
    });
  }

  // ==========================================================================
  // C) Y2-BIOCHIMIE
  // ==========================================================================
  {
    const rev = requireReviewItem(P62_BIOCH_BLANK_GRID_ID);
    markReviewResolved({
      rev,
      decisionStatus: 'resolved_excluded',
      reason:
        'Exclu (Phase 6.2 — Feuille de réponse vierge) : « Feuille de Réponse — Qroc n° 1 Structure des glucides » (Dr L. ABDESSEMED-OUAR) est une grille de réponse étudiante vierge sans contenu de cours ni d’examen.',
      resolutionMeta: {
        targetModuleKey: 'biochimie',
        exclusionCategory: 'blank_student_answer_grid',
      },
    });
    operations.push({
      moduleKey: 'biochimie',
      opType: 'resolve_review_excluded',
      targetChapterId: null,
      targetSlug: rev.filename,
      details:
        'Marked feuille de reponse biochstructurale(biochimie) Mrs L.docx as resolved_excluded (blank QROC student answer sheet without course or exam content).',
      driveFileIds: [rev.driveFileId],
    });
  }

  // ==========================================================================
  // D) Y2-GENETIQUE
  // ==========================================================================
  {
    // 1-Introduction.pdf -> Create or attach active introductory support chapter with ocr_required
    const revIntro = requireReviewItem(P62_GEN_INTRO_NOTEBOOK_ID);
    let introChap = findActiveChapter(
      'genetique',
      ['introduction-a-la-genetique-notes-manuscrites', 'introduction-genetique'],
      ['introduction a la genetique']
    );
    const introExisted = Boolean(introChap);
    if (!introChap) {
      introChap = createActiveChapter({
        moduleKey: 'genetique',
        slug: 'introduction-a-la-genetique-notes-manuscrites',
        titleFr: 'Introduction à la génétique (notes manuscrites)',
        curationNote:
          'Support introductif manuscrit vérifié en Phase 6.2 (« Cours 01 : Introduction — Mitose et méiose, caryotype, génome », 9 pages).',
        resolutionNote:
          'Phase 6.2 : cahier manuscrit de 9 pages (« Cours 01 : Introduction — Mitose et méiose, caryotype, génome ») rattaché avec drapeau ocr_required.',
        sortOrder: -1,
      });
    }
    attachReviewEvidenceToChapter({
      chapter: introChap,
      rev: revIntro,
      extractedTitle: 'Cours 01 : Introduction — Mitose et méiose, caryotype, génome',
      qualityFlag: 'ocr_required',
      resolutionNoteAddition: introExisted
        ? 'Phase 6.2 : cahier manuscrit 1-Introduction.pdf (9 p.) rattaché avec ocr_required.'
        : '',
    });
    markReviewResolved({
      rev: revIntro,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus avec ocr_required) : Cahier manuscrit 9 pages (« Cours 01 : Introduction — Mitose et méiose, caryotype, génome ») ajouté comme chapitre introductif actif « Introduction à la génétique (notes manuscrites) ».',
      resolutionMeta: {
        targetModuleKey: 'genetique',
        targetChapterId: introChap.id,
        targetChapterSlug: introChap.slug,
        qualityFlagsAdded: ['ocr_required'],
      },
    });
    operations.push({
      moduleKey: 'genetique',
      opType: introExisted ? 'attach_manual_review_source' : 'create_chapter',
      targetChapterId: introChap.id,
      targetSlug: introChap.slug,
      details:
        'Created/attached active introductory chapter Introduction à la génétique (notes manuscrites) from 1-Introduction.pdf (9-page handwritten notebook) with ocr_required.',
      driveFileIds: [revIntro.driveFileId],
    });

    // Dernière séance S1 -> Recombinaisons génétiques et linkage
    const revLinkage = requireReviewItem(P62_GEN_LINKAGE_S1_ID);
    const linkageChap = findActiveChapter(
      'genetique',
      ['recombinaisons-genetiques-et-linkage'],
      ['recombinaisons genetiques et linkage']
    );
    if (!linkageChap) {
      throw new Error(
        'Expected chapter "recombinaisons-genetiques-et-linkage" missing in Y2-GENETIQUE'
      );
    }
    attachReviewEvidenceToChapter({
      chapter: linkageChap,
      rev: revLinkage,
      extractedTitle: 'Dernière séance S1 (gènes liés, crossing-over, test-cross, cartographie)',
      qualityFlag: 'ocr_required',
      resolutionNoteAddition:
        'Phase 6.2 : notes manuscrites 5 pages « Dernière séance S1 » (gènes liés, crossing-over, test-cross, cartographie) rattachées avec ocr_required.',
    });
    markReviewResolved({
      rev: revLinkage,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus avec ocr_required) : Cahier manuscrit 5 pages (gènes liés, crossing-over, test-cross, cartographie chromosomique) rattaché à « Recombinaisons génétiques et linkage ».',
      resolutionMeta: {
        targetModuleKey: 'genetique',
        targetChapterId: linkageChap.id,
        targetChapterSlug: linkageChap.slug,
        qualityFlagsAdded: ['ocr_required'],
      },
    });
    operations.push({
      moduleKey: 'genetique',
      opType: 'attach_manual_review_source',
      targetChapterId: linkageChap.id,
      targetSlug: linkageChap.slug,
      details:
        'Attached 5-page handwritten notebook Dernière séance S1 into recombinaisons-genetiques-et-linkage with ocr_required.',
      driveFileIds: [revLinkage.driveFileId],
    });

    // 1-Cours de génétique S2 .pdf -> Exceptions aux lois de Mendel
    const revPoly = requireReviewItem(P62_GEN_POLYALLEL_S2_ID);
    const mendelExcChap = findActiveChapter(
      'genetique',
      ['exceptions-lois-mendel'],
      ['exceptions aux lois de mendel']
    );
    if (!mendelExcChap) {
      throw new Error('Expected chapter "exceptions-lois-mendel" missing in Y2-GENETIQUE');
    }
    attachReviewEvidenceToChapter({
      chapter: mendelExcChap,
      rev: revPoly,
      extractedTitle: 'Polyallélisme et groupes sanguins ABO (notes manuscrites)',
      qualityFlag: 'ocr_required',
      resolutionNoteAddition:
        'Phase 6.2 : cahier manuscrit 32 pages « 1-Cours de génétique S2 .pdf » (Polyallélisme, groupes ABO) rattaché avec ocr_required.',
    });
    markReviewResolved({
      rev: revPoly,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus avec ocr_required) : Cahier manuscrit 32 pages (« Polyallélisme », groupes sanguins ABO) rattaché à « Exceptions aux lois de Mendel ».',
      resolutionMeta: {
        targetModuleKey: 'genetique',
        targetChapterId: mendelExcChap.id,
        targetChapterSlug: mendelExcChap.slug,
        qualityFlagsAdded: ['ocr_required'],
      },
    });
    operations.push({
      moduleKey: 'genetique',
      opType: 'attach_manual_review_source',
      targetChapterId: mendelExcChap.id,
      targetSlug: mendelExcChap.slug,
      details:
        'Attached 32-page handwritten notebook 1-Cours de génétique S2 .pdf (Polyallélisme, ABO) into exceptions-lois-mendel with ocr_required.',
      driveFileIds: [revPoly.driveFileId],
    });

    // génétique.pdf -> La génétique humaine
    const revHuman = requireReviewItem(P62_GEN_UMMTO_HUMAN_ID);
    const humanChap = findActiveChapter(
      'genetique',
      ['genetique-humaine'],
      ['genetique humaine']
    );
    if (!humanChap) {
      throw new Error('Expected chapter "genetique-humaine" missing in Y2-GENETIQUE');
    }
    attachReviewEvidenceToChapter({
      chapter: humanChap,
      rev: revHuman,
      extractedTitle: 'Maladies monofactorielles (UMMTO)',
      qualityFlag: 'ocr_required',
      resolutionNoteAddition:
        'Phase 6.2 : fiche scannée UMMTO 1 page « génétique.pdf » (Maladies monofactorielles) rattachée avec ocr_required.',
    });
    markReviewResolved({
      rev: revHuman,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus avec ocr_required) : Document scanné UMMTO 1 page (« Maladies monofactorielles ») rattaché à « La génétique humaine ».',
      resolutionMeta: {
        targetModuleKey: 'genetique',
        targetChapterId: humanChap.id,
        targetChapterSlug: humanChap.slug,
        qualityFlagsAdded: ['ocr_required'],
      },
    });
    operations.push({
      moduleKey: 'genetique',
      opType: 'attach_manual_review_source',
      targetChapterId: humanChap.id,
      targetSlug: humanChap.slug,
      details:
        'Attached 1-page scanned UMMTO handout génétique.pdf (Maladies monofactorielles) into genetique-humaine with ocr_required.',
      driveFileIds: [revHuman.driveFileId],
    });

    // Fiche d’évolution continue (génétique) -> resolved_excluded
    const revBlankGen = requireReviewItem(P62_GEN_BLANK_FICHE_ID);
    markReviewResolved({
      rev: revBlankGen,
      decisionStatus: 'resolved_excluded',
      reason:
        'Exclu (Phase 6.2 — Grille d’évaluation vierge) : « Fiche d’évolution continue (génétique) » (1ère / 2ème micro interrogation) est une feuille de réponse étudiante vierge sans contenu pédagogique.',
      resolutionMeta: {
        targetModuleKey: 'genetique',
        exclusionCategory: 'blank_student_answer_grid',
      },
    });
    operations.push({
      moduleKey: 'genetique',
      opType: 'resolve_review_excluded',
      targetChapterId: null,
      targetSlug: revBlankGen.filename,
      details:
        'Marked Fiche d’évolution continue (génétique) as resolved_excluded (blank micro-interrogation answer grid).',
      driveFileIds: [revBlankGen.driveFileId],
    });
  }

  // ==========================================================================
  // E) Y2-BIOPHYSIQUE
  // ==========================================================================
  {
    const bpStates = modChaptersMap.get('biophysique') ?? [];
    const bpMaxSort = bpStates.reduce((mx, s) => Math.max(mx, s.sortOrder), 0);

    // Chapitre 2 -> Propriétés colligatives
    const revChap2 = requireReviewItem(P62_BP_CHAP2_COLLIGATIVES_ID);
    let colligChap = findActiveChapter(
      'biophysique',
      ['proprietes-colligatives'],
      ['proprietes colligatives']
    );
    const colligExisted = Boolean(colligChap);
    if (!colligChap) {
      colligChap = createActiveChapter({
        moduleKey: 'biophysique',
        slug: 'proprietes-colligatives',
        titleFr: 'Propriétés colligatives',
        curationNote:
          'Chapitre créé en Phase 6.2 à partir du support vérifié lisible « Chapitre 2 » (« I- Propriétés colligatives »).',
        resolutionNote:
          'Phase 6.2 : support vérifié lisible « Chapitre 2 » (I- Propriétés colligatives) rattaché.',
        sortOrder: bpMaxSort + 1,
      });
    }
    attachReviewEvidenceToChapter({
      chapter: colligChap,
      rev: revChap2,
      extractedTitle: 'Chapitre 2 : I- Propriétés colligatives',
      resolutionNoteAddition: colligExisted
        ? 'Phase 6.2 : support vérifié « Chapitre 2 » (I- Propriétés colligatives) rattaché.'
        : '',
    });
    markReviewResolved({
      rev: revChap2,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus) : Cours lisible vérifié (« I- Propriétés colligatives ») rattaché au chapitre « Propriétés colligatives » de Y2-BIOPHYSIQUE.',
      resolutionMeta: {
        targetModuleKey: 'biophysique',
        targetChapterId: colligChap.id,
        targetChapterSlug: colligChap.slug,
      },
    });
    operations.push({
      moduleKey: 'biophysique',
      opType: colligExisted ? 'attach_manual_review_source' : 'create_chapter',
      targetChapterId: colligChap.id,
      targetSlug: colligChap.slug,
      details:
        'Attached verified readable lecture Chapitre 2 (I- Propriétés colligatives) into Y2-BIOPHYSIQUE Propriétés colligatives chapter.',
      driveFileIds: [revChap2.driveFileId],
    });

    // Chapitre 3 -> Tension superficielle
    const revChap3 = requireReviewItem(P62_BP_CHAP3_TENSION_SURF_ID);
    let tensionChap = findActiveChapter(
      'biophysique',
      ['tension-superficielle'],
      ['tension superficielle']
    );
    const tensionExisted = Boolean(tensionChap);
    if (!tensionChap) {
      tensionChap = createActiveChapter({
        moduleKey: 'biophysique',
        slug: 'tension-superficielle',
        titleFr: 'Tension superficielle',
        curationNote:
          'Chapitre créé en Phase 6.2 à partir du support vérifié lisible de 73 pages « Chapitre 3 » (« 1)- Définition : La tension superficielle... »).',
        resolutionNote:
          'Phase 6.2 : support vérifié de 73 pages « Chapitre 3 » (Tension superficielle) rattaché.',
        sortOrder: bpMaxSort + 2,
      });
    }
    attachReviewEvidenceToChapter({
      chapter: tensionChap,
      rev: revChap3,
      extractedTitle: 'Chapitre 3 : La tension superficielle',
      resolutionNoteAddition: tensionExisted
        ? 'Phase 6.2 : support vérifié 73 pages « Chapitre 3 » (Tension superficielle) rattaché.'
        : '',
    });
    markReviewResolved({
      rev: revChap3,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus) : Cours lisible vérifié de 73 pages (« 1)- Définition : La tension superficielle... ») rattaché au chapitre « Tension superficielle » de Y2-BIOPHYSIQUE.',
      resolutionMeta: {
        targetModuleKey: 'biophysique',
        targetChapterId: tensionChap.id,
        targetChapterSlug: tensionChap.slug,
      },
    });
    operations.push({
      moduleKey: 'biophysique',
      opType: tensionExisted ? 'attach_manual_review_source' : 'create_chapter',
      targetChapterId: tensionChap.id,
      targetSlug: tensionChap.slug,
      details:
        'Attached verified 73-page lecture Chapitre 3 (Tension superficielle) into Y2-BIOPHYSIQUE Tension superficielle chapter.',
      driveFileIds: [revChap3.driveFileId],
    });

    // img gris138.pdf -> Sédimentation / Ultracentrifugation with ocr_required
    const revSed = requireReviewItem(P62_BP_IMG_SEDIMENTATION_ID);
    let sedChap = findActiveChapter(
      'biophysique',
      ['sedimentation-ultracentrifugation', 'sedimentation', 'ultracentrifugation'],
      ['sedimentation', 'ultracentrifugation']
    );
    const sedExisted = Boolean(sedChap);
    if (!sedChap) {
      sedChap = createActiveChapter({
        moduleKey: 'biophysique',
        slug: 'sedimentation-ultracentrifugation',
        titleFr: 'Sédimentation et ultracentrifugation',
        curationNote:
          'Chapitre créé en Phase 6.2 pour accueillir le schéma scanné « img gris138.pdf » (forces de sédimentation et ultracentrifugation).',
        resolutionNote:
          'Phase 6.2 : schéma scanné 1 page « img gris138.pdf » (forces de sédimentation / ultracentrifugation) rattaché avec ocr_required.',
        sortOrder: bpMaxSort + 3,
      });
    }
    attachReviewEvidenceToChapter({
      chapter: sedChap,
      rev: revSed,
      extractedTitle: 'Schéma forces de sédimentation / ultracentrifugation (img gris138)',
      qualityFlag: 'ocr_required',
      resolutionNoteAddition: sedExisted
        ? 'Phase 6.2 : schéma scanné 1 page « img gris138.pdf » rattaché avec ocr_required.'
        : '',
    });
    markReviewResolved({
      rev: revSed,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Inclus avec ocr_required) : Schéma scanné 1 page (forces de sédimentation / ultracentrifugation) rattaché à « Sédimentation et ultracentrifugation ».',
      resolutionMeta: {
        targetModuleKey: 'biophysique',
        targetChapterId: sedChap.id,
        targetChapterSlug: sedChap.slug,
        qualityFlagsAdded: ['ocr_required'],
      },
    });
    operations.push({
      moduleKey: 'biophysique',
      opType: sedExisted ? 'attach_manual_review_source' : 'create_chapter',
      targetChapterId: sedChap.id,
      targetSlug: sedChap.slug,
      details:
        'Attached 1-page scanned sedimentation/ultracentrifugation diagram img gris138.pdf into Y2-BIOPHYSIQUE with ocr_required.',
      driveFileIds: [revSed.driveFileId],
    });

    // unités.docx -> reference resource Tableaux des unités de pression et sous-unités
    const revUnites = requireReviewItem(P62_BP_UNITES_PRESSION_ID);
    const statiqueChap = findActiveChapter(
      'biophysique',
      ['statique-des-fluides-et-surfaces'],
      ['statique des fluides']
    );
    const unitesRes = addResourceIfAbsent({
      moduleKey: 'biophysique',
      linkedChapterId: statiqueChap ? statiqueChap.id : null,
      resourceKind: 'reference',
      titleFr: 'Tableaux des unités de pression et sous-unités',
      curationNote:
        'Fiche de référence 1 page convertie en ressource de référence (« unités.docx » : tables Pa, atm, mmHg, Torr, cmH2O, bar).',
      rev: revUnites,
      extraEvidence: {
        pressureUnits: ['Pa', 'atm', 'mmHg', 'Torr', 'cmH2O', 'bar'],
      },
    });
    markReviewResolved({
      rev: revUnites,
      decisionStatus: 'resolved_included',
      reason:
        'Résolu (Phase 6.2 — Converti en ressource de référence) : Tableau de conversion des unités de pression (Pa, atm, mmHg, Torr, cmH2O, bar) classé en « Tableaux des unités de pression et sous-unités » dans Y2-BIOPHYSIQUE.',
      resolutionMeta: {
        targetModuleKey: 'biophysique',
        targetResourceId: unitesRes.id,
        resourceKind: 'reference',
      },
    });
    operations.push({
      moduleKey: 'biophysique',
      opType: 'attach_reference_resource',
      targetChapterId: statiqueChap ? statiqueChap.id : null,
      targetSlug: statiqueChap ? statiqueChap.slug : 'tableaux-unites-pression',
      details:
        'Converted unités.docx (Pa, atm, mmHg, Torr, cmH2O, bar table) into reference resource Tableaux des unités de pression et sous-unités.',
      driveFileIds: [revUnites.driveFileId],
    });

    // chapitre 9 -> resolved_excluded with exact audit note
    const revChap9 = requireReviewItem(P62_BP_CHAP9_BROKEN_HTML_ID);
    const chap9AuditNote =
      'Corrupted HTML stub saved instead of PDF; intended topic was Polarimétrie (needs valid file replacement)';
    markReviewResolved({
      rev: revChap9,
      decisionStatus: 'resolved_excluded',
      reason: chap9AuditNote,
      resolutionMeta: {
        targetModuleKey: 'biophysique',
        exclusionCategory: 'corrupted_drive_viewer_html_stub',
        intendedTopic: 'Polarimétrie',
        auditNote: chap9AuditNote,
      },
    });
    operations.push({
      moduleKey: 'biophysique',
      opType: 'resolve_review_excluded',
      targetChapterId: null,
      targetSlug: revChap9.filename,
      details: chap9AuditNote,
      driveFileIds: [revChap9.driveFileId],
    });

    // Biophysique coure 8.pdf -> verify present & keep strictly pending_manual_review!
    requireReviewItem(P62_BP_COURE8_KEEP_PENDING_ID);
  }

  // ==========================================================================
  // Finalize outputs: deterministic sortOrder, index-aligned arrays, module stats
  // ==========================================================================
  const newChapters: Phase6ChapterInsertSpec[] = [];
  const chapterUpdates: Phase6ChapterUpdateSpec[] = [];
  const moduleBreakdown: Phase6_2ModuleSummaryEntry[] = [];

  for (const mod of modules) {
    const states = modChaptersMap.get(mod.normalizedKey) ?? [];
    states.sort((a, b) => a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));

    let activeChaptersCount = 0;
    let addedChaptersCount = 0;
    let updatedChaptersCount = 0;
    let flaggedChaptersCount = 0;

    states.forEach((st, idx) => {
      if (st.sortOrder !== idx) {
        st.sortOrder = idx;
        st.dirty = true;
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
        if (flags.length > 0) flaggedChaptersCount += 1;
      }

      if (st.isNew) {
        addedChaptersCount += 1;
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
      } else if (st.dirty) {
        updatedChaptersCount += 1;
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

    const modNewRes = newResources.filter((r) => r.stagingModuleId === mod.id);
    moduleBreakdown.push({
      normalizedKey: mod.normalizedKey,
      titleFr: mod.titleFr,
      activeChaptersCount,
      addedChaptersCount,
      updatedChaptersCount,
      addedReferenceResourcesCount: modNewRes.filter((r) => r.resourceKind === 'reference').length,
      addedExerciseResourcesCount: modNewRes.filter((r) => r.resourceKind === 'exercise').length,
      flaggedChaptersCount,
    });
  }

  // Compute post-Phase-6.2 review status breakdown across all reviewItems
  const updatedReviewMap = new Map(reviewItemUpdates.map((u) => [u.id, u.decisionStatus]));
  let resolvedIncludedCount = 0;
  let resolvedExcludedCount = 0;
  let pendingManualReviewCount = 0;
  let totalExcludedCount = 0;

  for (const rev of reviewItems) {
    const finalStatus = updatedReviewMap.get(rev.id) ?? rev.decisionStatus;
    if (finalStatus === 'resolved_included') {
      resolvedIncludedCount += 1;
    } else if (finalStatus === 'resolved_excluded') {
      resolvedExcludedCount += 1;
      totalExcludedCount += 1;
    } else if (finalStatus === 'excluded_from_year') {
      totalExcludedCount += 1;
    } else {
      pendingManualReviewCount += 1;
    }
  }

  const allChaptersFinal = modules.flatMap((m) => modChaptersMap.get(m.normalizedKey) ?? []);
  const totalReferenceResourcesAfter =
    existingResources.filter((r) => r.resourceKind === 'reference').length +
    newResources.filter((r) => r.resourceKind === 'reference').length;
  const totalExerciseResourcesAfter =
    existingResources.filter((r) => r.resourceKind === 'exercise').length +
    newResources.filter((r) => r.resourceKind === 'exercise').length;

  return {
    beforeSnapshot,
    newChapters,
    chapterUpdates,
    newResources,
    reviewItemUpdates,
    operations,
    summary: {
      phase: PHASE6_2_MANIFEST_PHASE,
      manifestKey: PHASE6_2_MANIFEST_KEY,
      modulesCount: modules.length,
      beforeChaptersCount: allExistingChapters.length,
      totalChapterRowsAfter: allChaptersFinal.length,
      activeChaptersCount: allChaptersFinal.filter((c) => c.curationStatus === 'active').length,
      mergedChaptersCount: allChaptersFinal.filter((c) => c.curationStatus === 'merged').length,
      convertedToReferenceCount: allChaptersFinal.filter(
        (c) => c.curationStatus === 'converted_to_reference'
      ).length,
      newChaptersCreatedCount: newChapters.length,
      updatedChaptersCount: chapterUpdates.length,
      addedReferenceResourcesCount: newResources.filter((r) => r.resourceKind === 'reference').length,
      addedExerciseResourcesCount: newResources.filter((r) => r.resourceKind === 'exercise').length,
      totalReferenceResourcesAfter,
      totalExerciseResourcesAfter,
      flaggedChaptersCount: moduleBreakdown.reduce((s, m) => s + m.flaggedChaptersCount, 0),
      resolvedIncludedCount,
      resolvedExcludedCount,
      pendingManualReviewCount,
      totalExcludedCount,
      keptPendingDriveFileId: P62_BP_COURE8_KEEP_PENDING_ID,
      moduleBreakdown,
    },
  };
}
