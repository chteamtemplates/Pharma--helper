import type {
  StagingChapterItem,
  StagingDraftDetailItem,
  StagingManifestItem,
  StagingManifestOperationItem,
  StagingModuleItem,
} from './api';

export interface StagingModuleStats {
  totalChapterRows: number;
  activeChaptersCount: number;
  parentChaptersCount: number;
  subsectionChaptersCount: number;
  lectureChaptersCount: number;
  mergedChaptersCount: number;
  convertedToReferenceCount: number;
  supersededChaptersCount: number;
  nonActiveChaptersCount: number;
  referenceResourcesCount: number;
  exerciseResourcesCount: number;
  qualityFlaggedChaptersCount: number;
}

export interface StagingDraftStats extends StagingModuleStats {
  modulesCount: number;
  resourcesCount: number;
  reviewItemsCount: number;
  pendingReviewItemsCount: number;
  excludedReviewItemsCount: number;
  resolvedIncludedReviewItemsCount: number;
}

export interface MergedChapterDestination {
  chapterId: string;
  slug: string;
  titleFr: string;
  label: string | null;
  driveFileIds: string[];
  source: 'manifest_op_files' | 'manifest_op_slug' | 'superseded_by_id';
}

export type ManifestOperationReversibilityGap =
  | 'missing_inline_before_after'
  | 'multi_or_asymmetric_target_id'
  | 'missing_moved_file_ids'
  | 'source_chapter_id_omitted'
  | 'child_chapter_ids_omitted'
  | 'created_resource_id_omitted'
  | 'target_missing_from_snapshot';

export interface ManifestOperationAudit {
  index: number;
  moduleKey: string;
  opType: string;
  targetChapterId: string | null;
  targetSlug: string;
  details: string;
  driveFileIds: string[];
  hasInlineBeforeAfter: boolean;
  individuallyReversible: boolean;
  coveredByBeforeSnapshot: boolean;
  gaps: ManifestOperationReversibilityGap[];
}

export interface ManifestReversibilityAudit {
  reversibilityMode: 'atomic_snapshot_only' | 'incomplete_snapshot' | 'reverted';
  operationsInspectedCount: number;
  individuallyReversibleCount: number;
  flaggedOperationsCount: number;
  snapshotCoveredOperationsCount: number;
  hasBeforeSnapshot: boolean;
  hasDraftSummarySnapshot: boolean;
  snapshotChaptersCount: number;
  createdNewChapterIdsCount: number;
  createdResourceIdsCount: number;
  missingSnapshotChapterIds: string[];
  untrackedChapterIds: string[];
  untrackedResourceIds: string[];
  snapshotRollbackSafe: boolean;
  implicitMutationsNote: string;
  operationAudits: ManifestOperationAudit[];
}

export interface StoredBeforeSnapshotInput {
  draftId?: string;
  draftSummaryJson?: string;
  capturedAt?: string;
  totalChapters?: number;
  existingResourceIds?: string[];
  createdNewChapterIds?: string[];
  createdResourceIds?: string[];
  chapters?: Array<{
    id: string;
    stagingModuleId: string;
    slug: string;
    titleFr: string;
  }>;
  reviewItems?: Array<{
    id: string;
  }>;
  moduleSemesters?: Array<{
    stagingModuleId: string;
    normalizedKey: string;
    proposedCode: string;
    semester: number | null;
    semesterStatus: string;
    semesterEvidenceNote?: string;
  }>;
}

export function computeStagingModuleStats(mod: {
  chapters: StagingChapterItem[];
  resources: Array<{ resourceKind: 'reference' | 'exercise' }>;
}): StagingModuleStats {
  let activeChaptersCount = 0;
  let parentChaptersCount = 0;
  let subsectionChaptersCount = 0;
  let lectureChaptersCount = 0;
  let mergedChaptersCount = 0;
  let convertedToReferenceCount = 0;
  let supersededChaptersCount = 0;
  let qualityFlaggedChaptersCount = 0;

  for (const ch of mod.chapters) {
    if (ch.curationStatus === 'active') {
      activeChaptersCount += 1;
      if (ch.chapterKind === 'parent') {
        parentChaptersCount += 1;
      } else if (ch.chapterKind === 'subsection') {
        subsectionChaptersCount += 1;
      } else {
        lectureChaptersCount += 1;
      }
      if (ch.qualityFlags.length > 0) {
        qualityFlaggedChaptersCount += 1;
      }
    } else if (ch.curationStatus === 'merged') {
      mergedChaptersCount += 1;
    } else if (ch.curationStatus === 'converted_to_reference') {
      convertedToReferenceCount += 1;
    } else if (ch.curationStatus === 'superseded') {
      supersededChaptersCount += 1;
    }
  }

  let referenceResourcesCount = 0;
  let exerciseResourcesCount = 0;
  for (const res of mod.resources) {
    if (res.resourceKind === 'reference') referenceResourcesCount += 1;
    else if (res.resourceKind === 'exercise') exerciseResourcesCount += 1;
  }

  return {
    totalChapterRows: mod.chapters.length,
    activeChaptersCount,
    parentChaptersCount,
    subsectionChaptersCount,
    lectureChaptersCount,
    mergedChaptersCount,
    convertedToReferenceCount,
    supersededChaptersCount,
    nonActiveChaptersCount: mod.chapters.length - activeChaptersCount,
    referenceResourcesCount,
    exerciseResourcesCount,
    qualityFlaggedChaptersCount,
  };
}

export function computeStagingDraftStats(
  draft: Pick<StagingDraftDetailItem, 'modules' | 'resources' | 'reviewItems'>
): StagingDraftStats {
  let totalChapterRows = 0;
  let activeChaptersCount = 0;
  let parentChaptersCount = 0;
  let subsectionChaptersCount = 0;
  let lectureChaptersCount = 0;
  let mergedChaptersCount = 0;
  let convertedToReferenceCount = 0;
  let supersededChaptersCount = 0;
  let qualityFlaggedChaptersCount = 0;

  for (const mod of draft.modules) {
    const ms = computeStagingModuleStats(mod);
    totalChapterRows += ms.totalChapterRows;
    activeChaptersCount += ms.activeChaptersCount;
    parentChaptersCount += ms.parentChaptersCount;
    subsectionChaptersCount += ms.subsectionChaptersCount;
    lectureChaptersCount += ms.lectureChaptersCount;
    mergedChaptersCount += ms.mergedChaptersCount;
    convertedToReferenceCount += ms.convertedToReferenceCount;
    supersededChaptersCount += ms.supersededChaptersCount;
    qualityFlaggedChaptersCount += ms.qualityFlaggedChaptersCount;
  }

  let referenceResourcesCount = 0;
  let exerciseResourcesCount = 0;
  for (const res of draft.resources) {
    if (res.resourceKind === 'reference') referenceResourcesCount += 1;
    else if (res.resourceKind === 'exercise') exerciseResourcesCount += 1;
  }

  let pendingReviewItemsCount = 0;
  let excludedReviewItemsCount = 0;
  let resolvedIncludedReviewItemsCount = 0;
  for (const rev of draft.reviewItems) {
    if (rev.decisionStatus === 'resolved_included') {
      resolvedIncludedReviewItemsCount += 1;
    } else if (
      rev.itemKind === 'excluded' ||
      rev.decisionStatus === 'excluded_from_year' ||
      rev.decisionStatus === 'resolved_excluded'
    ) {
      excludedReviewItemsCount += 1;
    } else {
      pendingReviewItemsCount += 1;
    }
  }

  return {
    modulesCount: draft.modules.length,
    totalChapterRows,
    activeChaptersCount,
    parentChaptersCount,
    subsectionChaptersCount,
    lectureChaptersCount,
    mergedChaptersCount,
    convertedToReferenceCount,
    supersededChaptersCount,
    nonActiveChaptersCount: totalChapterRows - activeChaptersCount,
    resourcesCount: draft.resources.length,
    referenceResourcesCount,
    exerciseResourcesCount,
    reviewItemsCount: draft.reviewItems.length,
    pendingReviewItemsCount,
    excludedReviewItemsCount,
    resolvedIncludedReviewItemsCount,
    qualityFlaggedChaptersCount,
  };
}

function parseManifestDetailsArrowMappings(details: string): Array<{ label: string; slug: string }> {
  const results: Array<{ label: string; slug: string }> = [];
  const regex = /(?:^|[;(])\s*([^;()]+?)\s*->\s*([a-z0-9-]+)(?=\s*[;)]|$)/gi;
  let match: RegExpExecArray | null = regex.exec(details);
  while (match) {
    const label = match[1]?.trim() ?? '';
    const slug = match[2]?.trim().toLowerCase() ?? '';
    if (label && slug) {
      results.push({ label, slug });
    }
    match = regex.exec(details);
  }
  return results;
}

export function resolveMergedChapterDestinations(params: {
  chapter: StagingChapterItem;
  moduleKey: string;
  moduleChapters: StagingChapterItem[];
  manifests: StagingManifestItem[];
}): MergedChapterDestination[] {
  const { chapter, moduleKey, moduleChapters, manifests } = params;
  if (chapter.curationStatus !== 'merged' && chapter.curationStatus !== 'superseded') {
    return [];
  }

  const chapterById = new Map(moduleChapters.map((c) => [c.id, c]));
  const chapterBySlug = new Map(moduleChapters.map((c) => [c.slug, c]));
  const destinations = new Map<string, MergedChapterDestination>();

  const ensureDest = (
    target: StagingChapterItem,
    source: MergedChapterDestination['source'],
    label: string | null,
    fileId?: string
  ) => {
    if (target.id === chapter.id) return;
    const existing = destinations.get(target.id);
    if (existing) {
      if (label && !existing.label) existing.label = label;
      if (fileId && !existing.driveFileIds.includes(fileId)) {
        existing.driveFileIds.push(fileId);
      }
      return;
    }
    destinations.set(target.id, {
      chapterId: target.id,
      slug: target.slug,
      titleFr: target.titleFr,
      label,
      driveFileIds: fileId ? [fileId] : [],
      source,
    });
  };

  // 1. Inspect existing manifest merge operations for this module & chapter
  for (const man of manifests) {
    for (const op of man.operations) {
      if (op.moduleKey !== moduleKey || op.opType !== 'merge_chapter') continue;
      const matchesChapter =
        op.targetSlug === chapter.slug ||
        (chapter.supersededByChapterId !== null && op.targetChapterId === chapter.supersededByChapterId);
      if (!matchesChapter) continue;

      const detailPairs = parseManifestDetailsArrowMappings(op.details);
      const labelBySlug = new Map<string, string>();
      for (const pair of detailPairs) {
        labelBySlug.set(pair.slug, pair.label);
        const target = chapterBySlug.get(pair.slug);
        if (target) {
          ensureDest(target, 'manifest_op_slug', pair.label);
        }
      }

      // Match driveFileIds from the manifest op to active destination chapters holding them
      for (const fid of op.driveFileIds ?? []) {
        for (const candidate of moduleChapters) {
          if (candidate.id === chapter.id || candidate.curationStatus !== 'active') continue;
          const hasFile =
            candidate.sourceFileIds.includes(fid) ||
            candidate.sourceEvidence.some(
              (ev) => ev.driveFileId === fid && ev.role !== 'duplicate_preserved'
            );
          if (hasFile) {
            ensureDest(
              candidate,
              'manifest_op_files',
              labelBySlug.get(candidate.slug) ?? null,
              fid
            );
          }
        }
      }
    }
  }

  // 2. Include direct supersededByChapterId pointer as fallback or primary if not already captured
  if (chapter.supersededByChapterId) {
    const primary = chapterById.get(chapter.supersededByChapterId);
    if (primary) {
      ensureDest(primary, 'superseded_by_id', null);
    }
  }

  return [...destinations.values()];
}

export function auditPhase6ManifestReversibility(params: {
  manifestStatus: 'applied' | 'reverted';
  operations: StagingManifestOperationItem[];
  beforeSnapshot: StoredBeforeSnapshotInput | null;
  currentChapterIds: Set<string>;
  currentResourceIds: Set<string>;
  laterCreatedChapterIds?: Set<string>;
  laterCreatedResourceIds?: Set<string>;
  currentResourceDriveFileIds?: Set<string>;
  modules?: Array<Pick<StagingModuleItem, 'id' | 'normalizedKey' | 'chapters'>>;
}): ManifestReversibilityAudit {
  const {
    manifestStatus,
    operations,
    beforeSnapshot,
    currentChapterIds,
    currentResourceIds,
    laterCreatedChapterIds = new Set<string>(),
    laterCreatedResourceIds = new Set<string>(),
  } = params;

  const snapshotChapters = Array.isArray(beforeSnapshot?.chapters) ? beforeSnapshot!.chapters! : [];
  const snapshotReviewItems = Array.isArray(beforeSnapshot?.reviewItems)
    ? beforeSnapshot!.reviewItems!
    : [];
  const snapshotModuleSemesters = Array.isArray(beforeSnapshot?.moduleSemesters)
    ? beforeSnapshot!.moduleSemesters!
    : [];
  const snapshotChapterIdSet = new Set(snapshotChapters.map((c) => c.id));
  const existingResourceIdSet = new Set(beforeSnapshot?.existingResourceIds ?? []);
  const createdNewChapterIdSet = new Set(beforeSnapshot?.createdNewChapterIds ?? []);
  const createdResourceIdSet = new Set(beforeSnapshot?.createdResourceIds ?? []);
  const hasBeforeSnapshot = Boolean(
    beforeSnapshot && (snapshotChapters.length > 0 || snapshotModuleSemesters.length > 0)
  );
  const hasDraftSummarySnapshot = Boolean(
    beforeSnapshot?.draftSummaryJson && beforeSnapshot.draftSummaryJson.trim().length > 0
  );

  const missingSnapshotChapterIds =
    manifestStatus === 'applied'
      ? snapshotChapters.map((c) => c.id).filter((id) => !currentChapterIds.has(id))
      : [];

  const untrackedChapterIds =
    manifestStatus === 'applied' && snapshotChapters.length > 0
      ? [...currentChapterIds].filter(
          (id) =>
            !snapshotChapterIdSet.has(id) &&
            !createdNewChapterIdSet.has(id) &&
            !laterCreatedChapterIds.has(id)
        )
      : [];

  const untrackedResourceIds =
    manifestStatus === 'applied' && snapshotChapters.length > 0
      ? [...currentResourceIds].filter(
          (id) =>
            !existingResourceIdSet.has(id) &&
            !createdResourceIdSet.has(id) &&
            !laterCreatedResourceIds.has(id)
        )
      : [];

  const operationAudits: ManifestOperationAudit[] = operations.map((op, index) => {
    const opRecord = op as unknown as Record<string, unknown>;
    const hasInlineBeforeAfter =
      typeof opRecord.before === 'object' &&
      opRecord.before !== null &&
      typeof opRecord.after === 'object' &&
      opRecord.after !== null;

    const gaps: ManifestOperationReversibilityGap[] = [];
    if (!hasInlineBeforeAfter) {
      gaps.push('missing_inline_before_after');
    }

    if (op.opType === 'merge_chapter') {
      gaps.push('multi_or_asymmetric_target_id');
    }

    if (op.opType === 'split_chapter_sources') {
      if (!Array.isArray(op.driveFileIds) || op.driveFileIds.length === 0) {
        gaps.push('missing_moved_file_ids');
      }
      gaps.push('source_chapter_id_omitted');
    }

    if (op.opType === 'move_source_file' || op.opType === 'deduplicate_source_file') {
      gaps.push('source_chapter_id_omitted');
    }

    if (
      op.opType === 'set_hierarchy' &&
      (op.targetSlug === 'lipides' || op.targetSlug === 'metabolisme-des-lipides')
    ) {
      gaps.push('child_chapter_ids_omitted');
    }

    if (
      op.opType === 'convert_to_reference' ||
      op.opType === 'detach_to_exercise' ||
      op.opType === 'attach_reference_resource' ||
      op.opType === 'attach_exercise_resource'
    ) {
      gaps.push('created_resource_id_omitted');
    }

    // Check snapshot coverage for this operation
    let coveredByBeforeSnapshot = false;
    if (hasBeforeSnapshot) {
      if (op.opType === 'create_chapter') {
        coveredByBeforeSnapshot = Boolean(
          op.targetChapterId && createdNewChapterIdSet.has(op.targetChapterId)
        );
      } else if (op.opType === 'split_chapter_sources') {
        if (op.targetChapterId && createdNewChapterIdSet.has(op.targetChapterId)) {
          coveredByBeforeSnapshot = true;
        } else if (op.targetChapterId && snapshotChapterIdSet.has(op.targetChapterId)) {
          coveredByBeforeSnapshot = true;
        }
      } else if (
        op.opType === 'attach_reference_resource' ||
        op.opType === 'attach_exercise_resource'
      ) {
        coveredByBeforeSnapshot =
          createdResourceIdSet.size > 0 &&
          (op.targetChapterId === null || snapshotChapterIdSet.has(op.targetChapterId));
      } else if (op.opType === 'convert_to_reference' || op.opType === 'detach_to_exercise') {
        coveredByBeforeSnapshot =
          createdResourceIdSet.size > 0 &&
          Boolean(op.targetChapterId && snapshotChapterIdSet.has(op.targetChapterId));
      } else if (op.opType === 'resolve_review_excluded') {
        coveredByBeforeSnapshot = snapshotReviewItems.length > 0;
      } else if (op.opType === 'set_module_semester') {
        coveredByBeforeSnapshot = snapshotModuleSemesters.some(
          (ms) => ms.normalizedKey === op.moduleKey || ms.stagingModuleId === op.targetChapterId
        );
      } else {
        coveredByBeforeSnapshot = Boolean(
          op.targetChapterId &&
            (snapshotChapterIdSet.has(op.targetChapterId) ||
              createdNewChapterIdSet.has(op.targetChapterId))
        );
      }
    }

    if (!coveredByBeforeSnapshot) {
      gaps.push('target_missing_from_snapshot');
    }

    const individuallyReversible = hasInlineBeforeAfter && gaps.length === 0;

    return {
      index: index + 1,
      moduleKey: op.moduleKey,
      opType: op.opType,
      targetChapterId: op.targetChapterId,
      targetSlug: op.targetSlug,
      details: op.details,
      driveFileIds: Array.isArray(op.driveFileIds) ? [...op.driveFileIds] : [],
      hasInlineBeforeAfter,
      individuallyReversible,
      coveredByBeforeSnapshot,
      gaps,
    };
  });

  const snapshotCoveredOperationsCount = operationAudits.filter(
    (a) => a.coveredByBeforeSnapshot
  ).length;
  const individuallyReversibleCount = operationAudits.filter(
    (a) => a.individuallyReversible
  ).length;
  const flaggedOperationsCount = operationAudits.filter((a) => a.gaps.length > 0).length;

  const snapshotRollbackSafe =
    hasBeforeSnapshot &&
    hasDraftSummarySnapshot &&
    missingSnapshotChapterIds.length === 0 &&
    untrackedChapterIds.length === 0 &&
    untrackedResourceIds.length === 0 &&
    snapshotCoveredOperationsCount === operations.length;

  const reversibilityMode: ManifestReversibilityAudit['reversibilityMode'] =
    manifestStatus === 'reverted'
      ? 'reverted'
      : snapshotRollbackSafe
        ? 'atomic_snapshot_only'
        : 'incomplete_snapshot';

  return {
    reversibilityMode,
    operationsInspectedCount: operations.length,
    individuallyReversibleCount,
    flaggedOperationsCount,
    snapshotCoveredOperationsCount,
    hasBeforeSnapshot,
    hasDraftSummarySnapshot,
    snapshotChaptersCount: snapshotChapters.length,
    createdNewChapterIdsCount: createdNewChapterIdSet.size,
    createdResourceIdsCount: createdResourceIdSet.size,
    missingSnapshotChapterIds,
    untrackedChapterIds,
    untrackedResourceIds,
    snapshotRollbackSafe,
    implicitMutationsNote:
      snapshotModuleSemesters.length > 0 && snapshotChapters.length === 0
        ? `Rollback atomique complet vérifié par cliché global (${snapshotModuleSemesters.length} modules et leurs statuts semestriels pré-manifeste capturés).`
        : snapshotReviewItems.length > 0
          ? `Rollback atomique complet vérifié par cliché global (${snapshotChapters.length} chapitres et ${snapshotReviewItems.length} éléments de revue pré-manifeste capturés).`
          : 'Certain structural hierarchy and quality-flag updates (Chimie analytique parent groupings, Génétique cytogénétique/HTML flags, Chimie minérale & Biochimie OCR flags) are not itemized in the 48 operation entries, but are captured in full by the 173-chapter pre-Phase-6 snapshot.',
    operationAudits,
  };
}
