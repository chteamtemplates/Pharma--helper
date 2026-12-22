import type {
  AmbiguousGridBlockDto,
  CandidateSectionSummaryDto,
  FileChannelDiagnosticsDto,
  KeyRecoveryCategoryDto,
  KeyRecoveryMatchItemDto,
  OfficialKeyRecoveryPreviewReportDto,
  RejectedGridBlockDto,
  SafePageRemapPreviewReportDto,
  SourcePageAuditReportDto,
  StaffQueueStats,
} from './api';

export type AutopilotStepNumber = 1 | 2 | 3 | 4;

export interface AutopilotProgressEvent {
  step: AutopilotStepNumber;
  totalSteps: 4;
  phase: 'running' | 'done' | 'warning';
  key: 'integrity' | 'remap' | 'keys' | 'summary';
  detail?: string;
}

export interface AutopilotPerFileSummary {
  sourceLabel: string;
  driveFileId: string | null;
  questionCount: number;
  numPages: number;
  /** Actual DB-applied count reconciled from applyOfficialKeyRecovery.details (sum === keys.autoAppliedCount). */
  autoAppliedCount: number;
  /** Candidates sent for auto-apply before DB skipping published/invalid rows. */
  candidateAppliedCount: number;
  skippedCount: number;
  consensusCount: number;
  rgbOnlyCount: number;
  gridOnlyCount: number;
  /** Genuine Couleur vs Grille conflicts ONLY (both channels populated & disagree). */
  conflictCount: number;
  /** Ambiguous/multi-sub-exam or partial-color items needing review (separate from binary conflicts). */
  ambiguousCount: number;
  typeMismatchCount: number;
  /** Raw rejected false-positive grid blocks across PDF pages (NOT unique question count!). */
  rejectedFalsePositivesCount: number;
  noKeyCount: number;
  validGridPages: number[];
  rejectedFalsePositives: RejectedGridBlockDto[];
  channelDiagnostics?: FileChannelDiagnosticsDto;
  ambiguousGridBlocks?: AmbiguousGridBlockDto[];
  candidateSections?: CandidateSectionSummaryDto[];
  error?: string;
}

export interface AutopilotBlockedTypeMismatchItem {
  questionId: string;
  questionType: 'QCS';
  moduleCode: string;
  sourceQuestionRef: string | null;
  stem: string;
  recommendedLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
  category: KeyRecoveryCategoryDto;
  gridPageNumber: number | null;
  gridSectionSlug?: string | null;
  rgbHex: string | null;
  rgbPageNumber: number | null;
  driveFileId: string | null;
  sourceLabel: string;
}

export interface AutopilotBlockedConflictItem {
  questionId: string;
  questionType: 'QCM' | 'QCS';
  moduleCode: string;
  sourceQuestionRef: string | null;
  stem: string;
  category: 'key_conflict' | 'ambiguous_blocked';
  gridLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'> | null;
  gridPageNumber: number | null;
  gridSectionSlug?: string | null;
  gridSnippet: string | null;
  rgbLetters: Array<'A' | 'B' | 'C' | 'D' | 'E'> | null;
  rgbPageNumber: number | null;
  rgbHex: string | null;
  driveFileId: string | null;
  sourceLabel: string;
  reason: string;
}

export interface AutopilotBlockedScanItem {
  questionId: string;
  questionType: 'QCM' | 'QCS' | 'QROC';
  moduleCode: string;
  sourceQuestionRef: string | null;
  stem: string;
  driveFileId: string | null;
  driveFileName: string | null;
  sourcePageNumber: number | null;
  reason: string;
}

export interface AutopilotBlockedBuckets {
  typeMismatchItems: AutopilotBlockedTypeMismatchItem[];
  /** Genuine binary disagreements ONLY (both rgbLetters and gridLetters present & different). */
  conflictItems: AutopilotBlockedConflictItem[];
  /** Ambiguous section/color matches kept strictly separate from binary conflicts. */
  ambiguousItems: AutopilotBlockedConflictItem[];
  scanNoTextItems: AutopilotBlockedScanItem[];
  /** Count of quarantined missing-diagram items reported by queue stats */
  missingDiagramCount: number;
}

export interface AutopilotRunResult {
  status: 'completed' | 'drive_disconnected';
  completedAt: string;
  warnings: string[];
  integrity: {
    qcmScannedCount: number;
    qrocScannedCount: number;
    detachedMismatchesCount: number;
    reQuarantinedCount: number;
    keptCleanSelfContainedCount: number;
  };
  remap: {
    scannedCount: number;
    candidateMovesCount: number;
    remappedCount: number;
    cachedImageCount: number;
    uploadedThumbnailsCount: number;
  };
  keys: {
    filesScannedCount: number;
    questionsEvaluatedCount: number;
    autoAppliedCount: number;
    skippedPublishedCount: number;
    skippedMissingOptionsCount: number;
    blockedQcsMultiKeyCount: number;
    rejectedFalsePositivesTotal: number;
    perFile: AutopilotPerFileSummary[];
  };
  blocked: AutopilotBlockedBuckets;
  stats: StaffQueueStats | null;
  actionCounts: {
    readyOfficialCount: number;
    /** Number of verified in_review items blocked by the Phase 9.18 unscoped/mismatched grid safety gate. */
    unscopedGridBlockedCount: number;
    /** Pre-existing verified in_review items ready to publish BEFORE this run applied new keys. */
    preExistingReadyOfficialCount: number;
    readySansCorrigeCount: number;
    blockedTotalCount: number;
    blockedBreakdown: {
      conflictCount: number;
      ambiguousCount: number;
      typeMismatchCount: number;
      scanNoTextCount: number;
      missingDiagramCount: number;
      sharedOverlapCount: number;
    };
  };
}

export interface AutopilotDependencies {
  getDriveToken: () => string | null;
  auditSourcePages: (params: {
    scope: 'QCM_QCS' | 'QROC';
    status: 'in_review' | 'all';
    googleAccessToken: string;
  }) => Promise<SourcePageAuditReportDto>;
  remediateSourcePages: (params: {
    mode: 'detach_mismatches';
    confirmedMismatchIds: string[];
  }) => Promise<{
    detachedCount: number;
    reQuarantinedCount: number;
    keptCleanSelfContainedCount: number;
  }>;
  previewSafePageRemap: (params: {
    scope: 'QCM_QCS';
    status: 'in_review';
    minOverlapRatio: number;
    googleAccessToken: string;
  }) => Promise<SafePageRemapPreviewReportDto>;
  applySafePageRemap: (params: {
    moves: Array<{
      questionId: string;
      driveFileId: string;
      targetPageNumber: number;
    }>;
  }) => Promise<{
    remappedCount: number;
    updatedWithCachedImageCount: number;
    needsClientRenderTargets: Array<{
      questionId: string;
      driveFileId: string;
      pageNumber: number;
    }>;
  }>;
  renderAndAttachPage?: (params: {
    questionId: string;
    driveFileId: string;
    pageNumber: number;
    googleAccessToken: string;
  }) => Promise<void>;
  previewOfficialKeyRecovery: (params: {
    googleAccessToken: string;
    includePublished: false;
    maxFiles: number;
  }) => Promise<OfficialKeyRecoveryPreviewReportDto>;
  applyOfficialKeyRecovery: (params: {
    allowOverwritePublished: false;
    items: Array<{
      questionId: string;
      letters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
      category: KeyRecoveryCategoryDto;
      gridPageNumber?: number | null;
      gridSectionSlug?: string | null;
      rgbHex?: string | null;
      rgbPageNumber?: number | null;
      retypeToQcm?: boolean;
    }>;
  }) => Promise<{
    appliedCount: number;
    retypedToQcmCount: number;
    skippedPublishedCount: number;
    blockedQcsMultiKeyCount: number;
    skippedMissingOptionsCount: number;
    details?: Array<{
      questionId: string;
      action:
        | 'applied'
        | 'skipped_published'
        | 'blocked_qcs_multi_key'
        | 'skipped_missing_options'
        | 'not_found';
      provenanceTag: string | null;
      retypedToQcm: boolean;
    }>;
  }>;
  fetchQueueStats: () => Promise<StaffQueueStats>;
  onProgress?: (event: AutopilotProgressEvent) => void;
}

export function isHighConfidenceAutoApplicableKeyItem(
  item: KeyRecoveryMatchItemDto
): boolean {
  if (
    item.category !== 'official_consensus' &&
    item.category !== 'rgb_only_high' &&
    item.category !== 'grid_only_high'
  ) {
    return false;
  }
  if (!item.recommendedLetters || item.recommendedLetters.length === 0) {
    return false;
  }
  // Safety guard: never auto-apply >= 2 letters to a QCS item without explicit admin retype
  if (item.questionType === 'QCS' && item.recommendedLetters.length >= 2) {
    return false;
  }
  return true;
}

export function computeAutopilotActionCounts(
  stats: StaffQueueStats | null,
  blocked: AutopilotBlockedBuckets,
  newlyAppliedKeysCount = 0
): {
  readyOfficialCount: number;
  unscopedGridBlockedCount: number;
  preExistingReadyOfficialCount: number;
  readySansCorrigeCount: number;
  blockedTotalCount: number;
  blockedBreakdown: {
    conflictCount: number;
    ambiguousCount: number;
    typeMismatchCount: number;
    scanNoTextCount: number;
    missingDiagramCount: number;
    sharedOverlapCount: number;
  };
} {
  const readyOfficialCount = Math.max(0, stats?.inReviewVerifiedCount ?? 0);
  const unscopedGridBlockedCount = Math.max(0, stats?.inReviewUnscopedGridCount ?? 0);
  const preExistingReadyOfficialCount = Math.max(0, readyOfficialCount - newlyAppliedKeysCount);
  const inReviewNeedsKeyCount = Math.max(0, stats?.inReviewNeedsKeyCount ?? 0);
  const totalMissingDiagram = Math.max(
    0,
    stats?.inReviewMissingDiagramCount ?? blocked.missingDiagramCount ?? 0
  );
  const verifiedMissingDiagram = Math.max(
    0,
    stats?.inReviewVerifiedMissingDiagramCount ?? 0
  );
  const unkeyedMissingDiagram = Math.max(0, totalMissingDiagram - verifiedMissingDiagram);
  const readySansCorrigeCount = Math.max(0, inReviewNeedsKeyCount - unkeyedMissingDiagram);

  // Mutually exclusive primary bucket assignment (priority: typeMismatch > conflict > ambiguous > scanNoText)
  // so sub-counts ALWAYS sum to blockedTotalCount without double-counting overlapping items.
  const seenIds = new Set<string>();
  let typeMismatchCount = 0;
  let conflictCount = 0;
  let ambiguousCount = 0;
  let scanNoTextCount = 0;
  let rawSum = 0;

  for (const it of blocked.typeMismatchItems) {
    rawSum += 1;
    if (!seenIds.has(it.questionId)) {
      seenIds.add(it.questionId);
      typeMismatchCount += 1;
    }
  }
  for (const it of blocked.conflictItems) {
    rawSum += 1;
    if (!seenIds.has(it.questionId)) {
      seenIds.add(it.questionId);
      conflictCount += 1;
    }
  }
  for (const it of blocked.ambiguousItems) {
    rawSum += 1;
    if (!seenIds.has(it.questionId)) {
      seenIds.add(it.questionId);
      ambiguousCount += 1;
    }
  }
  for (const it of blocked.scanNoTextItems) {
    rawSum += 1;
    if (!seenIds.has(it.questionId)) {
      seenIds.add(it.questionId);
      scanNoTextCount += 1;
    }
  }

  const sharedOverlapCount = Math.max(0, rawSum - seenIds.size);
  const missingDiagramCount = Math.max(0, blocked.missingDiagramCount);
  const blockedTotalCount = seenIds.size + missingDiagramCount;

  return {
    readyOfficialCount,
    unscopedGridBlockedCount,
    preExistingReadyOfficialCount,
    readySansCorrigeCount,
    blockedTotalCount,
    blockedBreakdown: {
      conflictCount,
      ambiguousCount,
      typeMismatchCount,
      scanNoTextCount,
      missingDiagramCount,
      sharedOverlapCount,
    },
  };
}

function createEmptyResult(
  status: 'completed' | 'drive_disconnected'
): AutopilotRunResult {
  const blocked: AutopilotBlockedBuckets = {
    typeMismatchItems: [],
    conflictItems: [],
    ambiguousItems: [],
    scanNoTextItems: [],
    missingDiagramCount: 0,
  };
  return {
    status,
    completedAt: new Date().toISOString(),
    warnings: [],
    integrity: {
      qcmScannedCount: 0,
      qrocScannedCount: 0,
      detachedMismatchesCount: 0,
      reQuarantinedCount: 0,
      keptCleanSelfContainedCount: 0,
    },
    remap: {
      scannedCount: 0,
      candidateMovesCount: 0,
      remappedCount: 0,
      cachedImageCount: 0,
      uploadedThumbnailsCount: 0,
    },
    keys: {
      filesScannedCount: 0,
      questionsEvaluatedCount: 0,
      autoAppliedCount: 0,
      skippedPublishedCount: 0,
      skippedMissingOptionsCount: 0,
      blockedQcsMultiKeyCount: 0,
      rejectedFalsePositivesTotal: 0,
      perFile: [],
    },
    blocked,
    stats: null,
    actionCounts: {
      readyOfficialCount: 0,
      unscopedGridBlockedCount: 0,
      preExistingReadyOfficialCount: 0,
      readySansCorrigeCount: 0,
      blockedTotalCount: 0,
      blockedBreakdown: {
        conflictCount: 0,
        ambiguousCount: 0,
        typeMismatchCount: 0,
        scanNoTextCount: 0,
        missingDiagramCount: 0,
        sharedOverlapCount: 0,
      },
    },
  };
}

export async function runQcmAutopilot(
  deps: AutopilotDependencies
): Promise<AutopilotRunResult> {
  const token = deps.getDriveToken();
  if (!token) {
    return createEmptyResult('drive_disconnected');
  }

  const result = createEmptyResult('completed');
  const scanNoTextById = new Map<string, AutopilotBlockedScanItem>();

  // Step 1/4: Integrity scan (QCM_QCS in_review + QROC attached) & safe mismatch detach
  deps.onProgress?.({
    step: 1,
    totalSteps: 4,
    phase: 'running',
    key: 'integrity',
  });

  const confirmedMismatchIds = new Set<string>();
  let step1HadWarning = false;

  try {
    const qcmAudit = await deps.auditSourcePages({
      scope: 'QCM_QCS',
      status: 'in_review',
      googleAccessToken: token,
    });
    result.integrity.qcmScannedCount = qcmAudit.scannedAttachedCount;
    for (const item of qcmAudit.items) {
      if (item.verdict === 'confirmed_mismatch') {
        confirmedMismatchIds.add(item.questionId);
      } else if (item.verdict === 'no_text_layer_unverified') {
        scanNoTextById.set(item.questionId, {
          questionId: item.questionId,
          questionType: item.questionType,
          moduleCode: item.moduleCode,
          sourceQuestionRef: item.sourceQuestionRef,
          stem: item.stem,
          driveFileId: item.sourceDriveFileId,
          driveFileName: item.driveFileName,
          sourcePageNumber: item.sourcePageNumber,
          reason: item.reason,
        });
      }
    }
  } catch (err) {
    step1HadWarning = true;
    result.warnings.push(
      `QCM/QCS integrity scan failed: ${err instanceof Error ? err.message : 'unknown error'}`
    );
  }

  try {
    const qrocAudit = await deps.auditSourcePages({
      scope: 'QROC',
      status: 'all',
      googleAccessToken: token,
    });
    result.integrity.qrocScannedCount = qrocAudit.scannedAttachedCount;
    for (const item of qrocAudit.items) {
      if (item.verdict === 'confirmed_mismatch') {
        confirmedMismatchIds.add(item.questionId);
      } else if (item.verdict === 'no_text_layer_unverified') {
        scanNoTextById.set(item.questionId, {
          questionId: item.questionId,
          questionType: item.questionType,
          moduleCode: item.moduleCode,
          sourceQuestionRef: item.sourceQuestionRef,
          stem: item.stem,
          driveFileId: item.sourceDriveFileId,
          driveFileName: item.driveFileName,
          sourcePageNumber: item.sourcePageNumber,
          reason: item.reason,
        });
      }
    }
  } catch (err) {
    step1HadWarning = true;
    result.warnings.push(
      `QROC integrity scan failed: ${err instanceof Error ? err.message : 'unknown error'}`
    );
  }

  if (confirmedMismatchIds.size > 0) {
    try {
      const detachRes = await deps.remediateSourcePages({
        mode: 'detach_mismatches',
        confirmedMismatchIds: Array.from(confirmedMismatchIds),
      });
      result.integrity.detachedMismatchesCount = detachRes.detachedCount;
      result.integrity.reQuarantinedCount = detachRes.reQuarantinedCount;
      result.integrity.keptCleanSelfContainedCount = detachRes.keptCleanSelfContainedCount;
    } catch (err) {
      step1HadWarning = true;
      result.warnings.push(
        `Detach mismatches failed: ${err instanceof Error ? err.message : 'unknown error'}`
      );
    }
  }

  deps.onProgress?.({
    step: 1,
    totalSteps: 4,
    phase: step1HadWarning ? 'warning' : 'done',
    key: 'integrity',
  });

  // Step 2/4: Safe page re-mapping (>= 0.45 overlap, zero cross-module conflict)
  deps.onProgress?.({
    step: 2,
    totalSteps: 4,
    phase: 'running',
    key: 'remap',
  });

  let step2HadWarning = false;
  try {
    const remapPreview = await deps.previewSafePageRemap({
      scope: 'QCM_QCS',
      status: 'in_review',
      minOverlapRatio: 0.45,
      googleAccessToken: token,
    });
    result.remap.scannedCount = remapPreview.scannedCount;
    result.remap.candidateMovesCount = remapPreview.candidateMoves.length;

    for (const nt of remapPreview.noTextLayerItems) {
      scanNoTextById.set(nt.questionId, {
        questionId: nt.questionId,
        questionType: nt.questionType,
        moduleCode: nt.moduleCode,
        sourceQuestionRef: nt.sourceQuestionRef,
        stem: nt.stem,
        driveFileId: nt.driveFileId,
        driveFileName: nt.driveFileName,
        sourcePageNumber: nt.sourcePageNumber,
        reason: nt.reason,
      });
    }

    if (remapPreview.candidateMoves.length > 0) {
      const appliedRemap = await deps.applySafePageRemap({
        moves: remapPreview.candidateMoves.map((m) => ({
          questionId: m.questionId,
          driveFileId: m.driveFileId,
          targetPageNumber: m.suggestedPageNumber,
        })),
      });
      result.remap.remappedCount = appliedRemap.remappedCount;
      result.remap.cachedImageCount = appliedRemap.updatedWithCachedImageCount;

      if (deps.renderAndAttachPage && appliedRemap.needsClientRenderTargets.length > 0) {
        for (const target of appliedRemap.needsClientRenderTargets) {
          try {
            await deps.renderAndAttachPage({
              questionId: target.questionId,
              driveFileId: target.driveFileId,
              pageNumber: target.pageNumber,
              googleAccessToken: token,
            });
            result.remap.uploadedThumbnailsCount += 1;
          } catch {
            // Best-effort thumbnail render; page link is already safely updated
          }
        }
      }
    }
  } catch (err) {
    step2HadWarning = true;
    result.warnings.push(
      `Safe page remap failed: ${err instanceof Error ? err.message : 'unknown error'}`
    );
  }

  deps.onProgress?.({
    step: 2,
    totalSteps: 4,
    phase: step2HadWarning ? 'warning' : 'done',
    key: 'remap',
  });

  // Step 3/4: Zero-AI official key recovery across all linked Drive PDFs
  deps.onProgress?.({
    step: 3,
    totalSteps: 4,
    phase: 'running',
    key: 'keys',
  });

  let step3HadWarning = false;
  try {
    const recovery = await deps.previewOfficialKeyRecovery({
      googleAccessToken: token,
      includePublished: false,
      maxFiles: 10,
    });
    result.keys.filesScannedCount = recovery.totalFilesScanned;
    result.keys.questionsEvaluatedCount = recovery.totalQuestionsEvaluated;
    result.keys.rejectedFalsePositivesTotal = recovery.totals.rejectedFalsePositives;

    const autoApplyItems: Array<{
      questionId: string;
      letters: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
      category: KeyRecoveryCategoryDto;
      gridPageNumber: number | null;
      gridSectionSlug: string | null;
      rgbHex: string | null;
      rgbPageNumber: number | null;
      retypeToQcm: false;
    }> = [];
    const fileIndexByQuestionId = new Map<string, number>();

    for (const file of recovery.files) {
      const fileIdx = result.keys.perFile.length;
      let fileCandidateAutoCount = 0;
      let fileTypeMismatchCount = 0;
      let fileConflictCount = 0;
      let fileAmbiguousCount = 0;

      for (const item of file.items) {
        if (isHighConfidenceAutoApplicableKeyItem(item)) {
          autoApplyItems.push({
            questionId: item.questionId,
            letters: item.recommendedLetters,
            category: item.category,
            gridPageNumber: item.gridPageNumber,
            gridSectionSlug: item.gridSectionSlug ?? null,
            rgbHex: item.rgbHex,
            rgbPageNumber: item.rgbPageNumber,
            retypeToQcm: false,
          });
          fileIndexByQuestionId.set(item.questionId, fileIdx);
          fileCandidateAutoCount += 1;
        } else if (
          item.typeMismatchMultiKey ||
          (item.questionType === 'QCS' &&
            item.recommendedLetters.length >= 2 &&
            (item.category === 'official_consensus' ||
              item.category === 'rgb_only_high' ||
              item.category === 'grid_only_high'))
        ) {
          fileTypeMismatchCount += 1;
          result.blocked.typeMismatchItems.push({
            questionId: item.questionId,
            questionType: 'QCS',
            moduleCode: item.moduleCode,
            sourceQuestionRef: item.sourceQuestionRef,
            stem: item.stem,
            recommendedLetters: item.recommendedLetters,
            category: item.category,
            gridPageNumber: item.gridPageNumber,
            gridSectionSlug: item.gridSectionSlug ?? null,
            rgbHex: item.rgbHex,
            rgbPageNumber: item.rgbPageNumber,
            driveFileId: file.driveFileId,
            sourceLabel: file.sourceLabel,
          });
        } else if (
          item.category === 'key_conflict' &&
          item.rgbLetters &&
          item.rgbLetters.length > 0 &&
          item.gridLetters &&
          item.gridLetters.length > 0
        ) {
          fileConflictCount += 1;
          result.blocked.conflictItems.push({
            questionId: item.questionId,
            questionType: item.questionType,
            moduleCode: item.moduleCode,
            sourceQuestionRef: item.sourceQuestionRef,
            stem: item.stem,
            category: 'key_conflict',
            gridLetters: item.gridLetters,
            gridPageNumber: item.gridPageNumber,
            gridSectionSlug: item.gridSectionSlug ?? null,
            gridSnippet: item.gridSnippet,
            rgbLetters: item.rgbLetters,
            rgbPageNumber: item.rgbPageNumber,
            rgbHex: item.rgbHex,
            driveFileId: file.driveFileId,
            sourceLabel: file.sourceLabel,
            reason: item.reason,
          });
        } else if (
          item.category === 'ambiguous_blocked' ||
          item.category === 'key_conflict'
        ) {
          fileAmbiguousCount += 1;
          result.blocked.ambiguousItems.push({
            questionId: item.questionId,
            questionType: item.questionType,
            moduleCode: item.moduleCode,
            sourceQuestionRef: item.sourceQuestionRef,
            stem: item.stem,
            category: 'ambiguous_blocked',
            gridLetters: item.gridLetters,
            gridPageNumber: item.gridPageNumber,
            gridSectionSlug: item.gridSectionSlug ?? null,
            gridSnippet: item.gridSnippet,
            rgbLetters: item.rgbLetters,
            rgbPageNumber: item.rgbPageNumber,
            rgbHex: item.rgbHex,
            driveFileId: file.driveFileId,
            sourceLabel: file.sourceLabel,
            reason: item.reason,
          });
        }
      }

      result.keys.perFile.push({
        sourceLabel: file.sourceLabel,
        driveFileId: file.driveFileId,
        questionCount: file.questionCount,
        numPages: file.numPages,
        autoAppliedCount: fileCandidateAutoCount,
        candidateAppliedCount: fileCandidateAutoCount,
        skippedCount: 0,
        consensusCount: file.counts.officialConsensus,
        rgbOnlyCount: file.counts.rgbOnlyHigh,
        gridOnlyCount: file.counts.gridOnlyHigh,
        conflictCount: fileConflictCount,
        ambiguousCount: fileAmbiguousCount,
        typeMismatchCount: fileTypeMismatchCount,
        rejectedFalsePositivesCount: file.counts.rejectedFalsePositives,
        noKeyCount: file.counts.noKeyFound,
        validGridPages: file.validGridPages,
        rejectedFalsePositives: file.rejectedFalsePositives,
        channelDiagnostics: file.channelDiagnostics,
        ambiguousGridBlocks: file.ambiguousGridBlocks,
        candidateSections: file.candidateSections,
        error: file.error,
      });
    }

    if (autoApplyItems.length > 0) {
      const applied = await deps.applyOfficialKeyRecovery({
        allowOverwritePublished: false,
        items: autoApplyItems,
      });
      result.keys.autoAppliedCount = applied.appliedCount;
      result.keys.skippedPublishedCount = applied.skippedPublishedCount;
      result.keys.skippedMissingOptionsCount = applied.skippedMissingOptionsCount;
      result.keys.blockedQcsMultiKeyCount = applied.blockedQcsMultiKeyCount;

      // Reconcile EXACT per-file applied counts from DB details so sum(perFile) === top KPI
      if (applied.details && applied.details.length > 0) {
        for (const f of result.keys.perFile) {
          f.autoAppliedCount = 0;
          f.skippedCount = 0;
        }
        for (const d of applied.details) {
          const idx = fileIndexByQuestionId.get(d.questionId);
          if (idx === undefined) continue;
          const fileSummary = result.keys.perFile[idx];
          if (!fileSummary) continue;
          if (d.action === 'applied') {
            fileSummary.autoAppliedCount += 1;
          } else {
            fileSummary.skippedCount += 1;
          }
        }
      }
    }
  } catch (err) {
    step3HadWarning = true;
    result.warnings.push(
      `Official key recovery failed: ${err instanceof Error ? err.message : 'unknown error'}`
    );
  }

  deps.onProgress?.({
    step: 3,
    totalSteps: 4,
    phase: step3HadWarning ? 'warning' : 'done',
    key: 'keys',
  });

  // Step 4/4: Refresh queue KPI counts & compute final action totals
  deps.onProgress?.({
    step: 4,
    totalSteps: 4,
    phase: 'running',
    key: 'summary',
  });

  let step4HadWarning = false;
  try {
    const freshStats = await deps.fetchQueueStats();
    result.stats = freshStats;
    result.blocked.missingDiagramCount = Math.max(
      0,
      freshStats.inReviewMissingDiagramCount ?? 0
    );
  } catch (err) {
    step4HadWarning = true;
    result.warnings.push(
      `Queue stats refresh failed: ${err instanceof Error ? err.message : 'unknown error'}`
    );
  }

  result.blocked.scanNoTextItems = Array.from(scanNoTextById.values());
  result.actionCounts = computeAutopilotActionCounts(
    result.stats,
    result.blocked,
    result.keys.autoAppliedCount
  );
  result.completedAt = new Date().toISOString();

  deps.onProgress?.({
    step: 4,
    totalSteps: 4,
    phase: step4HadWarning ? 'warning' : 'done',
    key: 'summary',
  });

  return result;
}
