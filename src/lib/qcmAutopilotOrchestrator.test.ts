import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeAutopilotActionCounts,
  isHighConfidenceAutoApplicableKeyItem,
  runQcmAutopilot,
  type AutopilotDependencies,
  type AutopilotProgressEvent,
} from './qcmAutopilotOrchestrator';
import type {
  KeyRecoveryMatchItemDto,
  OfficialKeyRecoveryPreviewReportDto,
  SafePageRemapPreviewReportDto,
  SourcePageAuditReportDto,
  StaffQueueStats,
} from './api';

function makeKeyItem(
  overrides: Partial<KeyRecoveryMatchItemDto>
): KeyRecoveryMatchItemDto {
  return {
    questionId: 'q-1',
    questionType: 'QCM',
    status: 'in_review',
    moduleCode: 'Y2-BIOCHIMIE',
    stem: 'Question test',
    sourceQuestionRef: 'Biochimie#Q1',
    category: 'official_consensus',
    recommendedLetters: ['A', 'C'],
    gridLetters: ['A', 'C'],
    gridPageNumber: 12,
    gridSectionTitle: 'Glucides',
    gridSnippet: 'Q01:A,C',
    rgbLetters: ['A', 'C'],
    rgbPageNumber: 2,
    rgbHex: '#c00000',
    rgbOptionSamples: [],
    typeMismatchMultiKey: false,
    reason: 'Match',
    currentCorrectLabels: [],
    ...overrides,
  };
}

function makeBaseStats(overrides: Partial<StaffQueueStats> = {}): StaffQueueStats {
  return {
    reviewQueueCount: 405,
    draftCount: 0,
    inReviewCount: 405,
    inReviewVerifiedCount: 120,
    inReviewVerifiedMissingDiagramCount: 2,
    inReviewNeedsKeyCount: 283,
    inReviewMissingDiagramCount: 7,
    flaggedCount: 0,
    publishedCount: 96,
    publishedOfficialCount: 96,
    publishedSansCorrigeCount: 0,
    ...overrides,
  };
}

function makeBaseAudit(
  scope: 'QCM_QCS' | 'QROC'
): SourcePageAuditReportDto {
  return {
    scannedAttachedCount: scope === 'QCM_QCS' ? 10 : 5,
    scannedWithDriveTextCount: scope === 'QCM_QCS' ? 10 : 5,
    driveConnected: true,
    uniqueFilesCount: 2,
    countsByVerdict: {
      verified_match: 8,
      suspicious_low_overlap: 0,
      confirmed_mismatch: scope === 'QCM_QCS' ? 1 : 0,
      no_text_layer_unverified: scope === 'QCM_QCS' ? 1 : 0,
    },
    countsByScope: {
      qcmPublished: 0,
      qcmInReview: 10,
      qrocPublished: 5,
      qrocInReview: 0,
    },
    pdfFetchErrors: [],
    items:
      scope === 'QCM_QCS'
        ? [
            {
              questionId: 'q-mismatch-1',
              questionType: 'QCM',
              status: 'in_review',
              moduleCode: 'Y2-BIOCHIMIE',
              moduleTitleFr: 'Biochimie',
              stem: 'Le cycle urée',
              sourceQuestionRef: 'Bio#Q26',
              sourcePageImageId: 'sp-1',
              sourceDriveFileId: 'drive-1',
              driveFileName: 'Bio.pdf',
              driveModuleLabel: 'Y2-BIOCHIMIE',
              sourcePageNumber: 6,
              verdict: 'confirmed_mismatch',
              overlapRatio: 0.05,
              matchedTokenCount: 1,
              totalQuestionTokens: 20,
              questionDomains: ['biochimie'],
              pageDomains: ['genetique'],
              crossDomainConflict: true,
              reason: 'cross_domain_conflict',
              suggestedPageNumber: null,
              suggestedPageOverlapRatio: null,
              wouldRequireDiagramIfDetached: false,
            },
            {
              questionId: 'q-notext-1',
              questionType: 'QCS',
              status: 'in_review',
              moduleCode: 'Y2-BIOCHIMIE',
              moduleTitleFr: 'Biochimie',
              stem: 'Scan question',
              sourceQuestionRef: 'Bio#Q30',
              sourcePageImageId: 'sp-2',
              sourceDriveFileId: 'drive-1',
              driveFileName: 'Bio.pdf',
              driveModuleLabel: 'Y2-BIOCHIMIE',
              sourcePageNumber: 9,
              verdict: 'no_text_layer_unverified',
              overlapRatio: 0,
              matchedTokenCount: 0,
              totalQuestionTokens: 10,
              questionDomains: [],
              pageDomains: [],
              crossDomainConflict: false,
              reason: 'no_text_layer',
              suggestedPageNumber: null,
              suggestedPageOverlapRatio: null,
              wouldRequireDiagramIfDetached: true,
            },
          ]
        : [],
    mismatches: [],
    suspicious: [],
  };
}

function makeBaseRemap(): SafePageRemapPreviewReportDto {
  return {
    driveConnected: true,
    scannedCount: 10,
    candidateMoves: [
      {
        questionId: 'q-remap-1',
        questionType: 'QCM',
        status: 'in_review',
        moduleCode: 'Y2-BIOCHIMIE',
        stem: 'Cycle de Krebs',
        sourceQuestionRef: 'Bio#Q12',
        driveFileId: 'drive-1',
        driveFileName: 'Bio.pdf',
        currentPageNumber: 6,
        suggestedPageNumber: 3,
        overlapRatio: 0.72,
        matchedTokenCount: 13,
        totalQuestionTokens: 18,
        hasCachedImage: false,
        sourceVerdict: 'confirmed_mismatch',
        reason: 'high_overlap',
      },
    ],
    noTextLayerItems: [],
    unmatchedCount: 0,
  };
}

function makeBaseRecovery(): OfficialKeyRecoveryPreviewReportDto {
  return {
    driveConnected: true,
    totalFilesScanned: 3,
    totalQuestionsEvaluated: 5,
    totals: {
      officialConsensus: 1,
      rgbOnlyHigh: 1,
      gridOnlyHigh: 1,
      keyConflict: 1,
      ambiguousBlocked: 0,
      rejectedFalsePositives: 2,
      typeMismatchMultiKey: 1,
      noKeyFound: 0,
    },
    files: [
      {
        sourceLabel: 'Biochimie',
        driveFileId: 'drive-bio',
        driveFileName: 'Biochimie.pdf',
        moduleCode: 'Y2-BIOCHIMIE',
        numPages: 12,
        questionCount: 4,
        validGridPages: [12],
        rejectedFalsePositives: [
          {
            pageNumber: 9,
            reason: 'uniform_single_letter_false_positive',
            dominantLetter: 'A',
            dominantRatio: 1,
            entryCount: 6,
            samplePairs: ['Q3:A', 'Q7:A'],
            detail: 'Rejected all-A match',
          },
        ],
        rgbCandidateCount: 3,
        rgbRejectedCount: 0,
        dominantBodyColorHex: '#000000',
        counts: {
          officialConsensus: 1,
          rgbOnlyHigh: 1,
          gridOnlyHigh: 1,
          keyConflict: 1,
          ambiguousBlocked: 0,
          rejectedFalsePositives: 1,
          typeMismatchMultiKey: 1,
          noKeyFound: 0,
        },
        items: [
          makeKeyItem({
            questionId: 'q-ok-consensus',
            category: 'official_consensus',
            recommendedLetters: ['A', 'C'],
          }),
          makeKeyItem({
            questionId: 'q-ok-rgb',
            category: 'rgb_only_high',
            questionType: 'QCS',
            recommendedLetters: ['B'],
          }),
          makeKeyItem({
            questionId: 'q-blocked-qcs-multi',
            category: 'grid_only_high',
            questionType: 'QCS',
            recommendedLetters: ['A', 'D'],
            typeMismatchMultiKey: true,
          }),
          makeKeyItem({
            questionId: 'q-blocked-conflict',
            category: 'key_conflict',
            questionType: 'QCM',
            recommendedLetters: [],
            gridLetters: ['C', 'E'],
            rgbLetters: ['B', 'E'],
          }),
        ],
      },
    ],
  };
}

test('drive-disconnected guard stops immediately without API calls', async () => {
  let apiCalls = 0;
  const deps: AutopilotDependencies = {
    getDriveToken: () => null,
    auditSourcePages: async () => {
      apiCalls += 1;
      return makeBaseAudit('QCM_QCS');
    },
    remediateSourcePages: async () => {
      apiCalls += 1;
      return { detachedCount: 0, reQuarantinedCount: 0, keptCleanSelfContainedCount: 0 };
    },
    previewSafePageRemap: async () => {
      apiCalls += 1;
      return makeBaseRemap();
    },
    applySafePageRemap: async () => {
      apiCalls += 1;
      return { remappedCount: 0, updatedWithCachedImageCount: 0, needsClientRenderTargets: [] };
    },
    previewOfficialKeyRecovery: async () => {
      apiCalls += 1;
      return makeBaseRecovery();
    },
    applyOfficialKeyRecovery: async () => {
      apiCalls += 1;
      return {
        appliedCount: 0,
        retypedToQcmCount: 0,
        skippedPublishedCount: 0,
        blockedQcsMultiKeyCount: 0,
        skippedMissingOptionsCount: 0,
      };
    },
    fetchQueueStats: async () => {
      apiCalls += 1;
      return makeBaseStats();
    },
  };

  const result = await runQcmAutopilot(deps);
  assert.equal(result.status, 'drive_disconnected');
  assert.equal(apiCalls, 0);
});

test('full 4-step run detaches mismatches, remaps safely, applies only clean keys, and blocks conflicts & QCS multi-key', async () => {
  const progressEvents: AutopilotProgressEvent[] = [];
  let detachedIds: string[] = [];
  let appliedKeyIds: string[] = [];
  let overwriteFlag: boolean | undefined;
  let renderedTargets = 0;

  const result = await runQcmAutopilot({
    getDriveToken: () => 'tok-123',
    auditSourcePages: async ({ scope }) => makeBaseAudit(scope),
    remediateSourcePages: async ({ confirmedMismatchIds }) => {
      detachedIds = confirmedMismatchIds;
      return {
        detachedCount: confirmedMismatchIds.length,
        reQuarantinedCount: 0,
        keptCleanSelfContainedCount: 1,
      };
    },
    previewSafePageRemap: async () => makeBaseRemap(),
    applySafePageRemap: async ({ moves }) => ({
      remappedCount: moves.length,
      updatedWithCachedImageCount: 0,
      needsClientRenderTargets: moves.map((m) => ({
        questionId: m.questionId,
        driveFileId: m.driveFileId,
        pageNumber: m.targetPageNumber,
      })),
    }),
    renderAndAttachPage: async () => {
      renderedTargets += 1;
    },
    previewOfficialKeyRecovery: async () => makeBaseRecovery(),
    applyOfficialKeyRecovery: async ({ allowOverwritePublished, items }) => {
      overwriteFlag = allowOverwritePublished;
      appliedKeyIds = items.map((i) => i.questionId);
      return {
        appliedCount: items.length,
        retypedToQcmCount: 0,
        skippedPublishedCount: 0,
        blockedQcsMultiKeyCount: 0,
        skippedMissingOptionsCount: 0,
      };
    },
    fetchQueueStats: async () => makeBaseStats(),
    onProgress: (ev) => progressEvents.push(ev),
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.warnings.length, 0);
  assert.deepEqual(detachedIds, ['q-mismatch-1']);
  assert.equal(result.integrity.detachedMismatchesCount, 1);
  assert.equal(result.remap.remappedCount, 1);
  assert.equal(renderedTargets, 1);
  assert.equal(result.remap.uploadedThumbnailsCount, 1);
  assert.equal(overwriteFlag, false);
  // Only consensus + single-key RGB applied; QCS multi-key & conflict strictly excluded
  assert.deepEqual(appliedKeyIds, ['q-ok-consensus', 'q-ok-rgb']);
  assert.equal(result.keys.autoAppliedCount, 2);
  assert.equal(result.keys.rejectedFalsePositivesTotal, 2);
  assert.equal(result.keys.perFile[0]?.rejectedFalsePositivesCount, 1);
  assert.equal(result.blocked.typeMismatchItems.length, 1);
  assert.equal(result.blocked.conflictItems.length, 1);
  assert.equal(result.blocked.scanNoTextItems.length, 1);
  // 1 type mismatch + 1 conflict + 1 scan no text + 7 missing diagram = 10
  assert.equal(result.actionCounts.readyOfficialCount, 120);
  assert.equal(result.actionCounts.readySansCorrigeCount, 278);
  assert.equal(result.actionCounts.blockedTotalCount, 10);
  assert.equal(progressEvents.length, 8);
  assert.deepEqual(
    progressEvents.filter((e) => e.phase === 'done').map((e) => e.step),
    [1, 2, 3, 4]
  );
});

test('partial failures record warnings and continue remaining steps without corrupting state', async () => {
  const result = await runQcmAutopilot({
    getDriveToken: () => 'tok-123',
    auditSourcePages: async ({ scope }) => {
      if (scope === 'QROC') throw new Error('Drive timeout on QROC');
      return makeBaseAudit('QCM_QCS');
    },
    remediateSourcePages: async () => ({
      detachedCount: 1,
      reQuarantinedCount: 1,
      keptCleanSelfContainedCount: 0,
    }),
    previewSafePageRemap: async () => {
      throw new Error('Remap unavailable');
    },
    applySafePageRemap: async () => ({
      remappedCount: 0,
      updatedWithCachedImageCount: 0,
      needsClientRenderTargets: [],
    }),
    previewOfficialKeyRecovery: async () => makeBaseRecovery(),
    applyOfficialKeyRecovery: async ({ items }) => ({
      appliedCount: items.length,
      retypedToQcmCount: 0,
      skippedPublishedCount: 0,
      blockedQcsMultiKeyCount: 0,
      skippedMissingOptionsCount: 0,
    }),
    fetchQueueStats: async () => makeBaseStats(),
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.warnings.length, 2);
  assert.equal(result.integrity.detachedMismatchesCount, 1);
  assert.equal(result.remap.remappedCount, 0);
  assert.equal(result.keys.autoAppliedCount, 2);
  assert.equal(result.actionCounts.readyOfficialCount, 120);
});

test('counter deduplication avoids double counting IDs present in multiple blocked lists', () => {
  const counts = computeAutopilotActionCounts(
    makeBaseStats({
      inReviewVerifiedCount: 50,
      inReviewVerifiedMissingDiagramCount: 1,
      inReviewNeedsKeyCount: 40,
      inReviewMissingDiagramCount: 5,
    }),
    {
      typeMismatchItems: [
        {
          questionId: 'dup-id',
          questionType: 'QCS',
          moduleCode: 'Y2-BIO',
          sourceQuestionRef: null,
          stem: 's',
          recommendedLetters: ['A', 'B'],
          category: 'grid_only_high',
          gridPageNumber: 12,
          rgbHex: null,
          rgbPageNumber: null,
          driveFileId: 'd1',
          sourceLabel: 'Bio',
        },
      ],
      conflictItems: [],
      ambiguousItems: [],
      scanNoTextItems: [
        {
          questionId: 'dup-id',
          questionType: 'QCS',
          moduleCode: 'Y2-BIO',
          sourceQuestionRef: null,
          stem: 's',
          driveFileId: 'd1',
          driveFileName: 'Bio.pdf',
          sourcePageNumber: 9,
          reason: 'no_text',
        },
      ],
      missingDiagramCount: 5,
    }
  );

  // unkeyedMissingDiagram = 5 - 1 = 4 -> readySansCorrige = 40 - 4 = 36
  assert.equal(counts.readyOfficialCount, 50);
  assert.equal(counts.readySansCorrigeCount, 36);
  // unique explicit IDs = 1 ('dup-id') + missingDiagramCount 5 = 6
  assert.equal(counts.blockedTotalCount, 6);
});

test('isHighConfidenceAutoApplicableKeyItem rejects conflicts, empty letters, and QCS multi-key', () => {
  assert.equal(
    isHighConfidenceAutoApplicableKeyItem(
      makeKeyItem({ category: 'official_consensus', recommendedLetters: ['A'] })
    ),
    true
  );
  assert.equal(
    isHighConfidenceAutoApplicableKeyItem(
      makeKeyItem({
        category: 'rgb_only_high',
        questionType: 'QCS',
        recommendedLetters: ['A', 'B'],
      })
    ),
    false
  );
  assert.equal(
    isHighConfidenceAutoApplicableKeyItem(
      makeKeyItem({ category: 'key_conflict', recommendedLetters: ['A'] })
    ),
    false
  );
  assert.equal(
    isHighConfidenceAutoApplicableKeyItem(
      makeKeyItem({ category: 'grid_only_high', recommendedLetters: [] })
    ),
    false
  );
});
