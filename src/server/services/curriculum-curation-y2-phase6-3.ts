import crypto from 'node:crypto';
import type { CuratedSourceEvidenceEntry, CurationAction } from './curriculum-curation-y2';
import type {
  Phase6ChapterInput,
  Phase6ChapterInsertSpec,
  Phase6ChapterUpdateSpec,
  Phase6DriveItemInput,
  Phase6ManifestOperation,
  Phase6ModuleInput,
  StagingChapterKind,
  StagingCurationStatus,
} from './curriculum-curation-y2-phase6';
import type {
  Phase6_2ModuleSummaryEntry,
  Phase6_2ResourceInput,
  Phase6_2ReviewItemInput,
  Phase6_2ReviewItemUpdateSpec,
  StagingReviewDecisionStatus,
} from './curriculum-curation-y2-phase6-2';

export const PHASE6_3_MANIFEST_KEY = 'phase6-3-y2-dosimetrie-review';
export const PHASE6_3_MANIFEST_PHASE = 'phase6_3_dosimetrie_review';

// Final pending manual review item (15 / 15): 127-page photographed lecture in Y2-BIOPHYSIQUE
export const P63_BP_COURE8_DRIVE_ID = '1fvtF3caixWU4v93jbHPO95cXuaLoFd6f';
export const P63_BP_COURE8_FILENAME = 'Biophysique coure 8.pdf';
export const P63_BP_COURE8_DEFAULT_PROMO = 'Promo 2024/2025';
export const P63_BP_COURE8_EXTRACTED_TITLE = 'Chapitre IX : LA DOSIMETRIE et GAMMA';

export interface Phase6_3ComputationResult {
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
  reviewItemUpdates: Phase6_2ReviewItemUpdateSpec[];
  operations: Phase6ManifestOperation[];
  targetChapterId: string;
  targetChapterSlug: string;
  createdNewChapter: boolean;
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
    totalReferenceResourcesAfter: number;
    totalExerciseResourcesAfter: number;
    flaggedChaptersCount: number;
    resolvedIncludedCount: number;
    resolvedExcludedCount: number;
    pendingManualReviewCount: number;
    totalExcludedCount: number;
    resolvedDriveFileId: string;
    targetChapterId: string;
    targetChapterSlug: string;
    createdNewChapter: boolean;
    moduleBreakdown: Phase6_2ModuleSummaryEntry[];
  };
}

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

function buildCoure8EvidenceEntry(
  rev: Phase6_2ReviewItemInput,
  driveItemsById: Map<string, Phase6DriveItemInput>
): CuratedSourceEvidenceEntry {
  const drive = driveItemsById.get(rev.driveFileId);
  const rawSem =
    drive?.detectedSemester ??
    (rev.evidence && (rev.evidence.detectedSemester === 1 || rev.evidence.detectedSemester === 2)
      ? rev.evidence.detectedSemester
      : 2);
  return {
    driveFileId: rev.driveFileId,
    filename: drive?.name ?? rev.filename ?? P63_BP_COURE8_FILENAME,
    pathText: drive?.pathText ?? rev.pathText,
    promoLabel: drive?.promoLabel ?? rev.promoLabel ?? P63_BP_COURE8_DEFAULT_PROMO,
    webViewLink: drive?.webViewLink ?? rev.webViewLink ?? null,
    inspectionStatus: drive?.inspectionStatus ?? rev.inspectionStatus ?? 'scanned_pdf_review',
    detectedSemester: rawSem,
    role: 'primary',
  };
}

export function buildPhase6_3DosimetrieReview(params: {
  draftId: string;
  modules: Phase6ModuleInput[];
  existingResources: Phase6_2ResourceInput[];
  reviewItems: Phase6_2ReviewItemInput[];
  driveItems: Phase6DriveItemInput[];
}): Phase6_3ComputationResult {
  const { draftId, modules, existingResources, reviewItems, driveItems } = params;
  const driveItemsById = new Map<string, Phase6DriveItemInput>(
    driveItems.map((d) => [d.driveFileId, d])
  );
  const reviewByFileId = new Map<string, Phase6_2ReviewItemInput>(
    reviewItems.map((r) => [r.driveFileId, r])
  );

  const allExistingChapters: Phase6ChapterInput[] = modules.flatMap((m) => m.chapters);

  const beforeSnapshot: Phase6_3ComputationResult['beforeSnapshot'] = {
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

  const bpMod = moduleByKey.get('biophysique');
  if (!bpMod) {
    throw new Error(`Required module "biophysique" not found in draft ${draftId}`);
  }
  const rev = reviewByFileId.get(P63_BP_COURE8_DRIVE_ID);
  if (!rev) {
    throw new Error(
      `Expected review item "${P63_BP_COURE8_DRIVE_ID}" (${P63_BP_COURE8_FILENAME}) not found in draft ${draftId}`
    );
  }

  const bpStates = modChaptersMap.get('biophysique') ?? [];
  let targetChapter: MutableChapterState | null =
    chapterByKeySlug.get('biophysique::dosimetrie') ??
    bpStates.find(
      (c) =>
        c.curationStatus === 'active' &&
        (c.slug.includes('dosimetrie') || normalizeText(c.titleFr).includes('dosimetrie'))
    ) ??
    null;

  if (targetChapter && targetChapter.curationStatus !== 'active') {
    targetChapter =
      bpStates.find(
        (c) =>
          c.curationStatus === 'active' &&
          (c.slug.includes('dosimetrie') || normalizeText(c.titleFr).includes('dosimetrie'))
      ) ?? null;
  }

  const ev = buildCoure8EvidenceEntry(rev, driveItemsById);
  const createdNewChapter = !targetChapter;

  if (!targetChapter) {
    const bpMaxSort = bpStates.reduce((mx, s) => Math.max(mx, s.sortOrder), -1);
    targetChapter = {
      id: `schap-${crypto.randomUUID().slice(0, 12)}`,
      isNew: true,
      dirty: true,
      draftId,
      stagingModuleId: bpMod.id,
      moduleKey: 'biophysique',
      parentStagingChapterId: null,
      chapterKind: 'lecture',
      curationStatus: 'active',
      supersededByChapterId: null,
      resolutionNote:
        'Phase 6.3 : cours vérifié de 127 pages « Biophysique coure 8.pdf » (Chapitre IX : LA DOSIMETRIE et GAMMA, S2 · Promo 2024/2025, diapositives photographiées) classé comme chapitre actif avec drapeau ocr_required.',
      qualityFlags: new Set(['ocr_required']),
      slug: 'la-dosimetrie-et-les-rayonnements-gamma',
      titleFr: 'La dosimétrie et les rayonnements gamma',
      titleAr: '',
      sortOrder: bpMaxSort + 1,
      curationAction: 'normalized',
      curationNote:
        'Chapitre créé en Phase 6.3 à partir du support vérifié de 127 pages « Biophysique coure 8.pdf » (« Chapitre IX : LA DOSIMETRIE et GAMMA »).',
      originalExtractedTitles: new Set([
        'La dosimétrie et les rayonnements gamma',
        P63_BP_COURE8_EXTRACTED_TITLE,
      ]),
      promoOrigins: new Set(ev.promoLabel ? [ev.promoLabel] : []),
      evidenceByFileId: new Map([[ev.driveFileId, ev]]),
    };
    bpStates.push(targetChapter);
    chapterByKeySlug.set(`biophysique::${targetChapter.slug}`, targetChapter);
  } else {
    if (!targetChapter.evidenceByFileId.has(ev.driveFileId)) {
      targetChapter.evidenceByFileId.set(ev.driveFileId, ev);
    }
    if (ev.promoLabel) {
      targetChapter.promoOrigins.add(ev.promoLabel);
    }
    targetChapter.originalExtractedTitles.add(P63_BP_COURE8_EXTRACTED_TITLE);
    targetChapter.qualityFlags.add('ocr_required');
    const addition =
      'Phase 6.3 : cours vérifié de 127 pages « Biophysique coure 8.pdf » (« Chapitre IX : LA DOSIMETRIE et GAMMA », S2 · Promo 2024/2025, diapositives photographiées) rattaché avec drapeau ocr_required.';
    targetChapter.resolutionNote = targetChapter.resolutionNote
      ? `${targetChapter.resolutionNote} | ${addition}`
      : addition;
    targetChapter.dirty = true;
  }

  const reviewItemUpdates: Phase6_2ReviewItemUpdateSpec[] = [
    {
      id: rev.id,
      decisionStatus: 'resolved_included',
      reason: `Résolu (Phase 6.3 — Inclus avec ocr_required) : Cours vérifié de 127 pages « ${P63_BP_COURE8_EXTRACTED_TITLE} » (${ev.filename}, S2 · ${ev.promoLabel ?? P63_BP_COURE8_DEFAULT_PROMO}, diapositives photographiées) rattaché au chapitre « ${targetChapter.titleFr} » de Y2-BIOPHYSIQUE.`,
      evidence: {
        ...rev.evidence,
        phase6_3Resolution: {
          previousDecisionStatus: rev.decisionStatus,
          previousReason: rev.reason,
          decisionStatus: 'resolved_included',
          targetModuleKey: 'biophysique',
          targetChapterId: targetChapter.id,
          targetChapterSlug: targetChapter.slug,
          createdNewChapter,
          qualityFlagsAdded: ['ocr_required'],
          pagesCount: 127,
          detectedSemester: ev.detectedSemester,
          promoLabel: ev.promoLabel,
          extractedLectureTitle: P63_BP_COURE8_EXTRACTED_TITLE,
        },
      },
    },
  ];

  const operations: Phase6ManifestOperation[] = [
    {
      moduleKey: 'biophysique',
      opType: createdNewChapter ? 'create_chapter' : 'attach_manual_review_source',
      targetChapterId: targetChapter.id,
      targetSlug: targetChapter.slug,
      details: createdNewChapter
        ? `Created active lecture chapter "${targetChapter.titleFr}" from 127-page photographed slides "${ev.filename}" (${P63_BP_COURE8_EXTRACTED_TITLE}, S2 · ${ev.promoLabel ?? P63_BP_COURE8_DEFAULT_PROMO}) with ocr_required.`
        : `Attached verified 127-page photographed slides "${ev.filename}" (${P63_BP_COURE8_EXTRACTED_TITLE}, S2 · ${ev.promoLabel ?? P63_BP_COURE8_DEFAULT_PROMO}) into existing chapter "${targetChapter.titleFr}" (${targetChapter.slug}) with ocr_required and resolved final pending manual review item (15/15).`,
      driveFileIds: [rev.driveFileId],
    },
  ];

  // Finalize outputs: deterministic sortOrder, index-aligned arrays, module stats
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
        (entry) => entry.role !== 'duplicate_preserved'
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

    moduleBreakdown.push({
      normalizedKey: mod.normalizedKey,
      titleFr: mod.titleFr,
      activeChaptersCount,
      addedChaptersCount,
      updatedChaptersCount,
      addedReferenceResourcesCount: 0,
      addedExerciseResourcesCount: 0,
      flaggedChaptersCount,
    });
  }

  const updatedReviewMap = new Map(reviewItemUpdates.map((u) => [u.id, u.decisionStatus]));
  let resolvedIncludedCount = 0;
  let resolvedExcludedCount = 0;
  let pendingManualReviewCount = 0;
  let totalExcludedCount = 0;

  for (const r of reviewItems) {
    const finalStatus = updatedReviewMap.get(r.id) ?? r.decisionStatus;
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
  const totalReferenceResourcesAfter = existingResources.filter(
    (r) => r.resourceKind === 'reference'
  ).length;
  const totalExerciseResourcesAfter = existingResources.filter(
    (r) => r.resourceKind === 'exercise'
  ).length;

  return {
    beforeSnapshot,
    newChapters,
    chapterUpdates,
    reviewItemUpdates,
    operations,
    targetChapterId: targetChapter.id,
    targetChapterSlug: targetChapter.slug,
    createdNewChapter,
    summary: {
      phase: PHASE6_3_MANIFEST_PHASE,
      manifestKey: PHASE6_3_MANIFEST_KEY,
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
      totalReferenceResourcesAfter,
      totalExerciseResourcesAfter,
      flaggedChaptersCount: moduleBreakdown.reduce((s, m) => s + m.flaggedChaptersCount, 0),
      resolvedIncludedCount,
      resolvedExcludedCount,
      pendingManualReviewCount,
      totalExcludedCount,
      resolvedDriveFileId: P63_BP_COURE8_DRIVE_ID,
      targetChapterId: targetChapter.id,
      targetChapterSlug: targetChapter.slug,
      createdNewChapter,
      moduleBreakdown,
    },
  };
}
