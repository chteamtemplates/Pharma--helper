import test from 'node:test';
import assert from 'node:assert/strict';
import type {
  StagingChapterItem,
  StagingDraftDetailItem,
  StagingManifestItem,
  StagingModuleItem,
} from './api';
import {
  auditPhase6ManifestReversibility,
  computeStagingDraftStats,
  computeStagingModuleStats,
  resolveMergedChapterDestinations,
} from './stagingStats';

function makeChapter(overrides: Partial<StagingChapterItem> & { id: string; slug: string }): StagingChapterItem {
  return {
    draftId: 'draft-1',
    stagingModuleId: 'mod-gen',
    parentStagingChapterId: null,
    chapterKind: 'lecture',
    curationStatus: 'active',
    supersededByChapterId: null,
    resolutionNote: '',
    qualityFlags: [],
    titleFr: overrides.slug,
    titleAr: '',
    status: 'in_review',
    isPublished: false,
    isActive: false,
    sortOrder: 0,
    curationAction: 'kept',
    curationNote: '',
    originalExtractedTitles: [overrides.slug],
    promoOrigins: ['Promo 2024'],
    sourceFileIds: [],
    sourceFilenames: [],
    sourceEvidence: [],
    createdAt: '2026-12-05T00:00:00Z',
    updatedAt: '2026-12-05T00:00:00Z',
    ...overrides,
  };
}

test('computeStagingDraftStats & computeStagingModuleStats distinguish all categories without summing non-active rows into active lessons', () => {
  const modAnglais: StagingModuleItem = {
    id: 'mod-ang',
    draftId: 'draft-1',
    normalizedKey: 'anglais',
    proposedCode: 'Y2-ANGLAIS',
    officialName: 'Anglais',
    titleFr: 'Anglais',
    titleAr: '',
    studyYear: 2,
    semester: 1,
    semesterStatus: 's1',
    semesterEvidenceNote: 'S1 confirmed',
    status: 'in_review',
    isPublished: false,
    isActive: false,
    sortOrder: 0,
    aliases: [],
    promos: ['Promo 2024'],
    demoMapping: null,
    evidenceSummary: 'STALE PHASE 5 TEXT: 13 raw -> 17 curated',
    activeChaptersCount: 7,
    nonActiveChaptersCount: 1,
    chapters: [
      makeChapter({
        id: 'ang-parent',
        stagingModuleId: 'mod-ang',
        slug: 'redaction-scientifique-en-anglais',
        chapterKind: 'parent',
        titleFr: 'Rédaction scientifique en anglais',
        sourceFileIds: [],
      }),
      makeChapter({
        id: 'ang-sub-1',
        stagingModuleId: 'mod-ang',
        parentStagingChapterId: 'ang-parent',
        chapterKind: 'subsection',
        slug: '1-general-intro',
        sourceFileIds: ['f1'],
        sourceFilenames: ['f1.pdf'],
      }),
      makeChapter({
        id: 'ang-lec-flagged',
        stagingModuleId: 'mod-ang',
        slug: 'pharmaceutical-terminologie',
        qualityFlags: ['scanned_pdf_review'],
        sourceFileIds: ['f2'],
        sourceFilenames: ['f2.pdf'],
      }),
      makeChapter({
        id: 'ang-conv-ref',
        stagingModuleId: 'mod-ang',
        slug: 'articles-a-an',
        curationStatus: 'converted_to_reference',
        sourceFileIds: ['f3'],
        sourceFilenames: ['f3.pdf'],
      }),
    ],
    resources: [
      {
        id: 'res-ref-1',
        draftId: 'draft-1',
        stagingModuleId: 'mod-ang',
        linkedStagingChapterId: null,
        resourceKind: 'reference',
        titleFr: 'Articles ref',
        titleAr: '',
        driveFileId: 'f3',
        filename: 'f3.pdf',
        pathText: '',
        promoLabel: null,
        webViewLink: null,
        inspectionStatus: 'inspected',
        curationNote: '',
        sourceEvidence: {},
        sortOrder: 0,
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
      },
    ],
  };

  const modGen: StagingModuleItem = {
    ...modAnglais,
    id: 'mod-gen',
    normalizedKey: 'genetique',
    proposedCode: 'Y2-GENETIQUE',
    officialName: 'Génétique',
    titleFr: 'Génétique',
    chapters: [
      makeChapter({
        id: 'gen-merged',
        slug: 'genetique-moleculaire',
        curationStatus: 'merged',
        supersededByChapterId: 'gen-struct',
      }),
      makeChapter({
        id: 'gen-struct',
        slug: 'structure-acides-nucleiques',
        qualityFlags: ['html_stub_review'],
        sourceFileIds: ['1xUfWfevIR7RtbULYoOG98nzqkCc1G_fQ'],
        sourceFilenames: ['GM1.pdf'],
      }),
    ],
    resources: [
      {
        id: 'res-ex-1',
        draftId: 'draft-1',
        stagingModuleId: 'mod-gen',
        linkedStagingChapterId: 'gen-struct',
        resourceKind: 'exercise',
        titleFr: 'Exos linkage',
        titleAr: '',
        driveFileId: 'fex1',
        filename: 'ex1.pdf',
        pathText: '',
        promoLabel: null,
        webViewLink: null,
        inspectionStatus: 'inspected',
        curationNote: '',
        sourceEvidence: {},
        sortOrder: 0,
        createdAt: '2026-12-05T00:00:00Z',
        updatedAt: '2026-12-05T00:00:00Z',
      },
    ],
  };

  const modStats = computeStagingModuleStats(modAnglais);
  assert.equal(modStats.totalChapterRows, 4);
  assert.equal(modStats.activeChaptersCount, 3);
  assert.equal(modStats.parentChaptersCount, 1);
  assert.equal(modStats.subsectionChaptersCount, 1);
  assert.equal(modStats.lectureChaptersCount, 1);
  assert.equal(modStats.convertedToReferenceCount, 1);
  assert.equal(modStats.mergedChaptersCount, 0);
  assert.equal(modStats.referenceResourcesCount, 1);
  assert.equal(modStats.exerciseResourcesCount, 0);
  assert.equal(modStats.qualityFlaggedChaptersCount, 1);

  const draftStats = computeStagingDraftStats({
    modules: [modAnglais, modGen],
    resources: [...modAnglais.resources, ...modGen.resources],
    reviewItems: [
      {
        id: 'rev-excl',
        draftId: 'draft-1',
        itemKind: 'excluded',
        decisionStatus: 'excluded_from_year',
        driveFileId: 'irc',
        filename: '7-irc.pptx',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: 'Physiopathologie',
        inspectionStatus: 'unsupported_format',
        webViewLink: null,
        reason: 'Year 3',
        evidence: {},
      },
      {
        id: 'rev-pend',
        draftId: 'draft-1',
        itemKind: 'uncertain',
        decisionStatus: 'pending_manual_review',
        driveFileId: 'u1',
        filename: 'uncertain.pdf',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: null,
        inspectionStatus: 'inspected',
        webViewLink: null,
        reason: 'Uncertain',
        evidence: {},
      },
    ],
  } as Pick<StagingDraftDetailItem, 'modules' | 'resources' | 'reviewItems'>);

  assert.equal(draftStats.modulesCount, 2);
  assert.equal(draftStats.totalChapterRows, 6);
  assert.equal(draftStats.activeChaptersCount, 4);
  assert.equal(draftStats.mergedChaptersCount, 1);
  assert.equal(draftStats.convertedToReferenceCount, 1);
  assert.equal(draftStats.referenceResourcesCount, 1);
  assert.equal(draftStats.exerciseResourcesCount, 1);
  assert.equal(draftStats.reviewItemsCount, 2);
  assert.equal(draftStats.pendingReviewItemsCount, 1);
  assert.equal(draftStats.excludedReviewItemsCount, 1);
  assert.equal(draftStats.qualityFlaggedChaptersCount, 2);
});

test('resolveMergedChapterDestinations resolves all three actual destinations for Génétique moléculaire from manifest ops & source provenance', () => {
  const genMol = makeChapter({
    id: 'chap-gen-mol',
    slug: 'genetique-moleculaire',
    titleFr: 'Génétique moléculaire',
    curationStatus: 'merged',
    supersededByChapterId: 'chap-struct',
    resolutionNote:
      'Chapitre générique dissous de manière réversible : Génétique Moléculaire 1 -> Structure et rôles des acides nucléiques, GM 2 -> Réplication de l’ADN, GM 3 -> La transcription.',
  });
  const structAn = makeChapter({
    id: 'chap-struct',
    slug: 'structure-acides-nucleiques',
    titleFr: 'Structure et rôles des acides nucléiques',
    sourceFileIds: ['1xUfWfevIR7RtbULYoOG98nzqkCc1G_fQ'],
    sourceFilenames: ['Genetique Moleculaire 1.pdf'],
  });
  const replAdn = makeChapter({
    id: 'chap-repl',
    slug: 'replication-adn',
    titleFr: "Réplication de l'ADN",
    sourceFileIds: ['1-fUCbPEfZs-GKo1PhICgmEk7_40Ee1Gi'],
    sourceFilenames: ['Genetique Moleculaire 2.pdf'],
  });
  const transcr = makeChapter({
    id: 'chap-trans',
    slug: 'transcription',
    titleFr: 'La transcription',
    sourceFileIds: ['1-rL67CED8tNn4EZuImKMlrMGvK7O11tY'],
    sourceFilenames: ['Genetique Moleculaire 3.pdf'],
  });

  const manifest: StagingManifestItem = {
    id: 'sman-1',
    draftId: 'draft-1',
    manifestKey: 'phase6-y2-high-confidence-curation',
    phase: 'phase6_y2_curation',
    status: 'applied',
    actorUserId: null,
    summary: {},
    operationsCount: 1,
    operations: [
      {
        moduleKey: 'genetique',
        opType: 'merge_chapter',
        targetChapterId: 'chap-struct',
        targetSlug: 'genetique-moleculaire',
        details:
          'Dissolved genetique-moleculaire and redistributed files (Génétique Moléculaire 1 -> structure-acides-nucleiques; Génétique Moléculaire 2 -> replication-adn; Génétique Moléculaire 3 -> transcription).',
        driveFileIds: [
          '1xUfWfevIR7RtbULYoOG98nzqkCc1G_fQ',
          '1-fUCbPEfZs-GKo1PhICgmEk7_40Ee1Gi',
          '1-rL67CED8tNn4EZuImKMlrMGvK7O11tY',
        ],
      },
    ],
    afterSummary: {},
    createdAt: '2026-12-05T00:00:00Z',
    revertedAt: null,
    revertedBy: null,
  };

  const dests = resolveMergedChapterDestinations({
    chapter: genMol,
    moduleKey: 'genetique',
    moduleChapters: [genMol, structAn, replAdn, transcr],
    manifests: [manifest],
  });

  assert.equal(dests.length, 3);
  assert.deepEqual(
    dests.map((d) => d.slug),
    ['structure-acides-nucleiques', 'replication-adn', 'transcription']
  );
  assert.deepEqual(
    dests.map((d) => d.label),
    ['Génétique Moléculaire 1', 'Génétique Moléculaire 2', 'Génétique Moléculaire 3']
  );
});

test('auditPhase6ManifestReversibility flags per-operation inline diff absence and validates beforeSnapshot completeness', () => {
  const auditSafe = auditPhase6ManifestReversibility({
    manifestStatus: 'applied',
    operations: [
      {
        moduleKey: 'genetique',
        opType: 'merge_chapter',
        targetChapterId: 'c1',
        targetSlug: 'genetique-moleculaire',
        details: 'Dissolved',
        driveFileIds: ['f1', 'f2', 'f3'],
      },
      {
        moduleKey: 'physiopathologie',
        opType: 'split_chapter_sources',
        targetChapterId: 'c2',
        targetSlug: 'asthme-allergie-oedemes',
        details: 'Separated',
      },
    ],
    beforeSnapshot: {
      draftSummaryJson: '{"ok":true}',
      createdNewChapterIds: ['c3'],
      createdResourceIds: ['r1'],
      chapters: [
        { id: 'c1', stagingModuleId: 'm1', slug: 's1', titleFr: 'T1' },
        { id: 'c2', stagingModuleId: 'm2', slug: 's2', titleFr: 'T2' },
      ],
    },
    currentChapterIds: new Set(['c1', 'c2', 'c3']),
    currentResourceIds: new Set(['r1']),
  });

  assert.equal(auditSafe.reversibilityMode, 'atomic_snapshot_only');
  assert.equal(auditSafe.operationsInspectedCount, 2);
  assert.equal(auditSafe.individuallyReversibleCount, 0);
  assert.equal(auditSafe.snapshotRollbackSafe, true);
  assert.ok(auditSafe.operationAudits[0]!.gaps.includes('missing_inline_before_after'));
  assert.ok(auditSafe.operationAudits[0]!.gaps.includes('multi_or_asymmetric_target_id'));
  assert.ok(auditSafe.operationAudits[1]!.gaps.includes('missing_moved_file_ids'));

  // Drifted/untracked chapter must mark snapshot rollback as unsafe
  const auditDrifted = auditPhase6ManifestReversibility({
    manifestStatus: 'applied',
    operations: [
      {
        moduleKey: 'genetique',
        opType: 'merge_chapter',
        targetChapterId: 'c1',
        targetSlug: 'genetique-moleculaire',
        details: 'Dissolved',
      },
    ],
    beforeSnapshot: {
      draftSummaryJson: '{"ok":true}',
      createdNewChapterIds: [],
      createdResourceIds: [],
      chapters: [{ id: 'c1', stagingModuleId: 'm1', slug: 's1', titleFr: 'T1' }],
    },
    currentChapterIds: new Set(['c1', 'c-untracked']),
    currentResourceIds: new Set(),
  });

  assert.equal(auditDrifted.reversibilityMode, 'incomplete_snapshot');
  assert.equal(auditDrifted.snapshotRollbackSafe, false);
  assert.deepEqual(auditDrifted.untrackedChapterIds, ['c-untracked']);
});

test('Phase 6.2 stats distinguish resolved_included, resolved_excluded, and pending_manual_review while multi-manifest reversibility accounts for later manifests', () => {
  const stats = computeStagingDraftStats({
    modules: [],
    resources: [
      {
        id: 'r1',
        draftId: 'draft-1',
        stagingModuleId: 'm1',
        linkedStagingChapterId: null,
        resourceKind: 'reference',
        titleFr: 'Tableaux unités',
        titleAr: '',
        driveFileId: 'f-ref',
        filename: 'unites.docx',
        pathText: '',
        promoLabel: null,
        webViewLink: null,
        inspectionStatus: 'inspected',
        curationNote: '',
        sourceEvidence: {},
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'r2',
        draftId: 'draft-1',
        stagingModuleId: 'm2',
        linkedStagingChapterId: null,
        resourceKind: 'exercise',
        titleFr: 'EMD II',
        titleAr: '',
        driveFileId: 'f-ex',
        filename: 'emd.pdf',
        pathText: '',
        promoLabel: null,
        webViewLink: null,
        inspectionStatus: 'scanned_pdf_review',
        curationNote: '',
        sourceEvidence: {},
        sortOrder: 0,
        createdAt: '',
        updatedAt: '',
      },
    ],
    reviewItems: [
      {
        id: 'rev-1',
        draftId: 'draft-1',
        itemKind: 'excluded',
        decisionStatus: 'excluded_from_year',
        driveFileId: 'd1',
        filename: '7-irc.pptx',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: null,
        inspectionStatus: 'unsupported_format',
        webViewLink: null,
        reason: 'Year 3',
        evidence: {},
      },
      {
        id: 'rev-2',
        draftId: 'draft-1',
        itemKind: 'uncertain',
        decisionStatus: 'resolved_excluded',
        driveFileId: 'd2',
        filename: 'chapitre 9',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: 'Biophysique',
        inspectionStatus: 'unsupported_format',
        webViewLink: null,
        reason: 'Corrupted HTML stub',
        evidence: {},
      },
      {
        id: 'rev-3',
        draftId: 'draft-1',
        itemKind: 'uncertain',
        decisionStatus: 'resolved_included',
        driveFileId: 'd3',
        filename: '5-groupe 13 .pdf',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: 'Chimie minérale',
        inspectionStatus: 'inspected',
        webViewLink: null,
        reason: 'Included',
        evidence: {},
      },
      {
        id: 'rev-4',
        draftId: 'draft-1',
        itemKind: 'uncertain',
        decisionStatus: 'pending_manual_review',
        driveFileId: 'd4',
        filename: 'Biophysique coure 8.pdf',
        pathText: '',
        promoLabel: null,
        tentativeModuleName: 'Biophysique',
        inspectionStatus: 'scanned_pdf_review',
        webViewLink: null,
        reason: 'Keep pending',
        evidence: {},
      },
    ],
  });

  assert.equal(stats.reviewItemsCount, 4);
  assert.equal(stats.pendingReviewItemsCount, 1);
  assert.equal(stats.excludedReviewItemsCount, 2);
  assert.equal(stats.resolvedIncludedReviewItemsCount, 1);
  assert.equal(stats.referenceResourcesCount, 1);
  assert.equal(stats.exerciseResourcesCount, 1);

  // Older Phase 6 manifest stays atomic_snapshot_only when later Phase 6.2 IDs are accounted for
  const phase6Audit = auditPhase6ManifestReversibility({
    manifestStatus: 'applied',
    operations: [
      {
        moduleKey: 'chimie minerale',
        opType: 'flag_quality',
        targetChapterId: 'c1',
        targetSlug: 's1',
        details: 'Flagged',
      },
    ],
    beforeSnapshot: {
      draftSummaryJson: '{"ok":true}',
      createdNewChapterIds: [],
      createdResourceIds: ['r1'],
      chapters: [{ id: 'c1', stagingModuleId: 'm1', slug: 's1', titleFr: 'T1' }],
    },
    currentChapterIds: new Set(['c1', 'c-p62']),
    currentResourceIds: new Set(['r1', 'r-p62']),
    laterCreatedChapterIds: new Set(['c-p62']),
    laterCreatedResourceIds: new Set(['r-p62']),
  });
  assert.equal(phase6Audit.reversibilityMode, 'atomic_snapshot_only');
  assert.equal(phase6Audit.snapshotRollbackSafe, true);
  assert.deepEqual(phase6Audit.untrackedChapterIds, []);
  assert.deepEqual(phase6Audit.untrackedResourceIds, []);

  // Phase 6.2 manifest validates existingResourceIds + createdResourceIds + reviewItems
  const phase6_2Audit = auditPhase6ManifestReversibility({
    manifestStatus: 'applied',
    operations: [
      {
        moduleKey: 'botanique',
        opType: 'attach_exercise_resource',
        targetChapterId: null,
        targetSlug: 'emd',
        details: 'Added exam',
      },
      {
        moduleKey: 'biophysique',
        opType: 'resolve_review_excluded',
        targetChapterId: null,
        targetSlug: 'chapitre 9',
        details: 'Excluded HTML stub',
      },
    ],
    beforeSnapshot: {
      draftSummaryJson: '{"ok":true}',
      existingResourceIds: ['r1'],
      createdNewChapterIds: ['c-p62'],
      createdResourceIds: ['r-p62'],
      chapters: [{ id: 'c1', stagingModuleId: 'm1', slug: 's1', titleFr: 'T1' }],
      reviewItems: [{ id: 'rev-1' }],
    },
    currentChapterIds: new Set(['c1', 'c-p62']),
    currentResourceIds: new Set(['r1', 'r-p62']),
  });
  assert.equal(phase6_2Audit.reversibilityMode, 'atomic_snapshot_only');
  assert.equal(phase6_2Audit.snapshotRollbackSafe, true);

  // Phase 6.3 manifest + 3-manifest chronological audit (all 15 review items resolved: 0 pending, 11 included, 4 excluded)
  const makeTestRes = (id: string, resourceKind: 'reference' | 'exercise') => ({
    id,
    draftId: 'draft-1',
    stagingModuleId: 'm1',
    linkedStagingChapterId: null,
    resourceKind,
    titleFr: id,
    titleAr: '',
    driveFileId: `f-${id}`,
    filename: `${id}.pdf`,
    pathText: '',
    promoLabel: null,
    webViewLink: null,
    inspectionStatus: 'inspected',
    curationNote: '',
    sourceEvidence: {},
    sortOrder: 0,
    createdAt: '',
    updatedAt: '',
  });
  const makeTestRev = (
    id: string,
    itemKind: 'excluded' | 'uncertain',
    decisionStatus: 'resolved_included' | 'resolved_excluded' | 'excluded_from_year'
  ) => ({
    id,
    draftId: 'draft-1',
    itemKind,
    decisionStatus,
    driveFileId: `d-${id}`,
    filename: `${id}.pdf`,
    pathText: '',
    promoLabel: null,
    tentativeModuleName: null,
    inspectionStatus: 'inspected',
    webViewLink: null,
    reason: decisionStatus,
    evidence: {},
    createdAt: '',
    updatedAt: '',
  });
  const p63Stats = computeStagingDraftStats({
    modules: [],
    resources: [makeTestRes('r1', 'reference'), makeTestRes('r2', 'exercise')],
    reviewItems: [
      ...Array.from({ length: 11 }, (_, idx) =>
        makeTestRev(`ri-inc-${idx}`, 'uncertain', 'resolved_included')
      ),
      ...Array.from({ length: 3 }, (_, idx) =>
        makeTestRev(`ri-exc-${idx}`, 'uncertain', 'resolved_excluded')
      ),
      makeTestRev('ri-y3', 'excluded', 'excluded_from_year'),
    ],
  });
  assert.equal(p63Stats.reviewItemsCount, 15);
  assert.equal(p63Stats.pendingReviewItemsCount, 0);
  assert.equal(p63Stats.resolvedIncludedReviewItemsCount, 11);
  assert.equal(p63Stats.excludedReviewItemsCount, 4);

  const phase6_3Audit = auditPhase6ManifestReversibility({
    manifestStatus: 'applied',
    operations: [
      {
        moduleKey: 'biophysique',
        opType: 'attach_manual_review_source',
        targetChapterId: 'c1',
        targetSlug: 'dosimetrie',
        details: 'Attached Biophysique coure 8.pdf with ocr_required',
        driveFileIds: ['1fvtF3caixWU4v93jbHPO95cXuaLoFd6f'],
      },
    ],
    beforeSnapshot: {
      draftSummaryJson: '{"ok":true}',
      existingResourceIds: ['r1', 'r-p62'],
      createdNewChapterIds: [],
      createdResourceIds: [],
      chapters: [
        { id: 'c1', stagingModuleId: 'm1', slug: 'dosimetrie', titleFr: 'Dosimétrie' },
        { id: 'c-p62', stagingModuleId: 'm1', slug: 'tension', titleFr: 'Tension superficielle' },
      ],
      reviewItems: [{ id: 'rev-15' }],
    },
    currentChapterIds: new Set(['c1', 'c-p62']),
    currentResourceIds: new Set(['r1', 'r-p62']),
  });
  assert.equal(phase6_3Audit.reversibilityMode, 'atomic_snapshot_only');
  assert.equal(phase6_3Audit.snapshotRollbackSafe, true);
});


