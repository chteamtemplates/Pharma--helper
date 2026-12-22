import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { createDatabase, type AppDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { modules, questionOptions, questions, settings, users } from '../db/schema';
import {
  buildExplanationAfterOfficialKeyRecovery,
  computeFileChannelDiagnostics,
  extractTrailingAnswerGridsWithGuards,
  formatOfficialKeyProvenanceTag,
  isUnscopedOrMismatchedGridExplanation,
  reconcileRecoveredKeysForQuestions,
  type RecoverableQuestionInput,
} from '../../lib/officialKeyRecoveryHelpers';
import {
  OfficialKeyRecoveryError,
  OfficialKeyRecoveryService,
} from './official-key-recovery-service';
import { QuestionService } from './question-service';
import { computeAutopilotActionCounts } from '../../lib/qcmAutopilotOrchestrator';

async function createTestFixture() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);

  await conn.db
    .insert(users)
    .values({
      id: 'admin-918',
      username: 'admin-918',
      email: 'admin918@pharma.local',
      passwordHash: 'hash',
      fullName: 'Admin 9.18',
      role: 'admin',
      isActive: true,
    })
    .run();

  await conn.db
    .insert(modules)
    .values({
      id: 'mod-y2-bioch',
      code: 'Y2-BIOCHIMIE',
      studyYear: 2,
      semester: 1,
      titleFr: 'Biochimie',
      titleAr: 'الكيمياء الحيوية',
    })
    .run();

  return { conn, db: conn.db };
}

async function seedMcq(
  db: AppDatabase,
  params: {
    id: string;
    questionType?: 'QCM' | 'QCS';
    status?: 'in_review' | 'published';
    sourceDriveFileId?: string;
    sourceLabel?: string;
    sourceQuestionRef: string;
    sourcePageNumber?: number;
    hasOfficialCorrige?: boolean;
    explanation?: string;
    correctLabels?: Array<'A' | 'B' | 'C' | 'D' | 'E'>;
  }
) {
  const qType = params.questionType ?? 'QCM';
  await db
    .insert(questions)
    .values({
      id: params.id,
      moduleId: 'mod-y2-bioch',
      questionType: qType,
      stem: `Question stem for ${params.id}`,
      explanation: params.explanation ?? '',
      status: params.status ?? 'in_review',
      sourceDriveFileId: params.sourceDriveFileId ?? 'drv-bioch-1',
      sourceQuestionRef: params.sourceQuestionRef,
      sourcePageNumber: params.sourcePageNumber ?? 10,
      hasOfficialCorrige: params.hasOfficialCorrige ?? false,
      version: 1,
    })
    .run();

  const correctSet = new Set(params.correctLabels ?? []);
  for (const label of ['A', 'B', 'C', 'D', 'E'] as const) {
    await db
      .insert(questionOptions)
      .values({
        id: `opt-${params.id}-${label}`,
        questionId: params.id,
        label,
        optionText: `Option ${label}`,
        isCorrect: correctSet.has(label),
        sortOrder: label.charCodeAt(0) - 65,
      })
      .run();
  }
}

function makeOpts() {
  return (['A', 'B', 'C', 'D', 'E'] as const).map((label) => ({
    label,
    optionText: `Option ${label}`,
    isCorrect: false,
  }));
}

describe('Phase 9.18 — Cross-Chapter Grid Isolation, Scoped Provenance, Publish Safety Gate & 1-Click Grid Block Mapper', () => {
  it('prevents cross-chapter Case 3 leakage (bioenergetique vs les-acides-amines-peptid) and binds only via Case 1b surrounding text', () => {
    const pages: string[] = Array.from({ length: 22 }, () => '');
    pages[11] = ['CORRIGE DES GLUCIDES', '1- A', '2- B', '3- C', '4- D', '5- E'].join('\n');
    pages[21] = ['Correction de la serie', '1- B', '2- A,C', '3- C', '4- C', '5- A'].join('\n');

    const gridExtraction = extractTrailingAnswerGridsWithGuards(pages);
    assert.equal(gridExtraction.gridBlocks?.length, 2);

    const qs: RecoverableQuestionInput[] = [
      {
        id: 'q-bioen-1',
        questionType: 'QCM',
        status: 'in_review',
        moduleCode: 'Y2-BIOCHIMIE',
        stem: 'Cycle de Krebs',
        sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q1',
        sourcePageNumber: 18,
        sourceDriveFileId: 'drv-bioch-1',
        options: makeOpts(),
      },
      {
        id: 'q-bioen-3',
        questionType: 'QCM',
        status: 'in_review',
        moduleCode: 'Y2-BIOCHIMIE',
        stem: 'ATP synthase',
        sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q3',
        sourcePageNumber: 18,
        sourceDriveFileId: 'drv-bioch-1',
        options: makeOpts(),
      },
      {
        id: 'q-aa-1',
        questionType: 'QCM',
        status: 'in_review',
        moduleCode: 'Y2-BIOCHIMIE',
        stem: 'Liaison peptidique',
        sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q1',
        sourcePageNumber: 28,
        sourceDriveFileId: 'drv-bioch-1',
        options: makeOpts(),
      },
      {
        id: 'q-aa-3',
        questionType: 'QCM',
        status: 'in_review',
        moduleCode: 'Y2-BIOCHIMIE',
        stem: 'Acide amine basique',
        sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q3',
        sourcePageNumber: 28,
        sourceDriveFileId: 'drv-bioch-1',
        options: makeOpts(),
      },
    ];

    // Without chapter tokens in surrounding text, p.22 MUST stay strictly ambiguous (NO leak to bioenergetique!)
    const resultUnlabeled = reconcileRecoveredKeysForQuestions({
      questions: qs,
      gridResult: gridExtraction,
      rgbCandidates: [],
    });
    for (const item of resultUnlabeled) {
      assert.notEqual(
        item.category,
        'grid_only_high',
        `Expected ${item.questionId} NOT to auto-match untitled multi-block grid p.22`
      );
    }

    // With distinctive chapter text right above p.22 ("Acides amines et peptides"), Case 1b binds ONLY les-acides-amines-peptid
    const pagesWithAboveHeading = [...pages];
    pagesWithAboveHeading[21] = [
      'Exercices Acides Amines et Peptides',
      '1- B',
      '2- A,C',
      '3- C',
      '4- C',
      '5- A',
    ].join('\n');

    const gridWithHeading = extractTrailingAnswerGridsWithGuards(pagesWithAboveHeading);
    const resultWithHeading = reconcileRecoveredKeysForQuestions({
      questions: qs,
      gridResult: gridWithHeading,
      rgbCandidates: [],
    });

    const bioen1 = resultWithHeading.find((r) => r.questionId === 'q-bioen-1');
    const aa1 = resultWithHeading.find((r) => r.questionId === 'q-aa-1');
    assert.notEqual(bioen1?.category, 'grid_only_high');
    assert.equal(aa1?.category, 'grid_only_high');
    assert.deepEqual(aa1?.recommendedLetters, ['B']);
    assert.equal(aa1?.gridSectionSlug, 'les-acides-amines-peptid');

    // Already-keyed valid rows do NOT inflate ambiguous_blocked
    const resultAlreadyKeyed = reconcileRecoveredKeysForQuestions({
      questions: qs.map((q) => ({ ...q, alreadyKeyedValid: true })),
      gridResult: gridExtraction,
      rgbCandidates: [],
    });
    assert.equal(
      resultAlreadyKeyed.filter((r) => r.category === 'ambiguous_blocked').length,
      0
    );

    // Channel diagnostics emits rgbEmptyHint when RGB channel is completely empty
    const diag = computeFileChannelDiagnostics({
      rgbCandidates: [],
      rgbRejectedCount: 0,
      gridResult: gridExtraction,
      matchedItems: resultUnlabeled,
    });
    assert.equal(diag.rgbEmptyHint, true);
  });

  it('formats section-scoped provenance tags and detects legacy or mismatched grid tags cleanly', () => {
    const gridTag = formatOfficialKeyProvenanceTag({
      category: 'grid_only_high',
      gridPageNumber: 22,
      gridSectionSlug: 'les-acides-amines-peptid',
    });
    assert.equal(gridTag, '[pdf_grid:p22:les-acides-amines-peptid]');

    const consensusTag = formatOfficialKeyProvenanceTag({
      category: 'official_consensus',
      gridPageNumber: 22,
      gridSectionSlug: 'les-acides-amines-peptid',
      rgbHex: '#008000',
      rgbPageNumber: 21,
    });
    assert.equal(
      consensusTag,
      '[pdf_consensus:grid_p22_les-acides-amines-peptid+rgb_#008000_p21]'
    );

    const validExp = buildExplanationAfterOfficialKeyRecovery({
      currentExplanation: '',
      category: 'grid_only_high',
      gridPageNumber: 22,
      gridSectionSlug: 'les-acides-amines-peptid',
    });
    assert.equal(
      isUnscopedOrMismatchedGridExplanation({
        explanation: validExp,
        sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q1',
        isMultiBlockSource: true,
      }).isFlagged,
      false
    );

    const legacyCheck = isUnscopedOrMismatchedGridExplanation({
      explanation: '[pdf_grid:p22] Corrigé officiel extrait (source : grille p.22).',
      sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q1',
      isMultiBlockSource: true,
    });
    assert.equal(legacyCheck.isFlagged, true);
    assert.equal(legacyCheck.reason, 'unscoped_legacy_grid');

    const mismatchCheck = isUnscopedOrMismatchedGridExplanation({
      explanation: validExp,
      sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q1',
      isMultiBlockSource: true,
    });
    assert.equal(mismatchCheck.isFlagged, true);
    assert.equal(mismatchCheck.reason, 'mismatched_section_grid');
  });

  it('audits pre-verified keys accurately, explains Autres provenanceReason, and enforces the hard publish safety gate', async () => {
    const { conn, db } = await createTestFixture();
    try {
      await seedMcq(db, {
        id: 'q-ok-scoped-grid',
        sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q1',
        hasOfficialCorrige: true,
        correctLabels: ['B'],
        explanation:
          '[pdf_grid:p22:les-acides-amines-peptid] Corrigé officiel extrait (source : grille p.22 · section « les-acides-amines-peptid »).',
      });
      await seedMcq(db, {
        id: 'q-ok-rgb',
        sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q2',
        hasOfficialCorrige: true,
        correctLabels: ['C'],
        explanation: '[pdf_rgb:#008000:p15] Corrigé officiel extrait (source : couleur option p.15).',
      });
      await seedMcq(db, {
        id: 'q-bad-legacy-grid',
        sourceQuestionRef: 'Biochimie (1)#les-acides-amines-peptid-Q3',
        hasOfficialCorrige: true,
        correctLabels: ['A'],
        explanation: '[pdf_grid:p22] Corrigé officiel extrait (source : grille p.22).',
      });
      await seedMcq(db, {
        id: 'q-bad-mismatch-grid',
        sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q1',
        hasOfficialCorrige: true,
        correctLabels: ['B'],
        explanation:
          '[pdf_grid:p22:les-acides-amines-peptid] Corrigé officiel extrait (source : grille p.22 · section « les-acides-amines-peptid »).',
      });
      await seedMcq(db, {
        id: 'q-other-preexisting',
        sourceQuestionRef: 'Biochimie (1)#bioenergetique-qcm-Q9',
        hasOfficialCorrige: true,
        correctLabels: ['D'],
        explanation: 'Ancien corrigé manuel vérifié par le professeur.',
      });

      const recoverySvc = new OfficialKeyRecoveryService(conn);
      const audit = await recoverySvc.auditPreVerifiedInReviewKeys();
      assert.equal(audit.totalPreVerifiedCount, 5);
      assert.equal(audit.suspiciousUnscopedCount, 2);

      const okScoped = audit.items.find((i) => i.questionId === 'q-ok-scoped-grid');
      assert.equal(okScoped?.isSuspiciousUnscopedGrid, false);

      const badLegacy = audit.items.find((i) => i.questionId === 'q-bad-legacy-grid');
      assert.equal(badLegacy?.isSuspiciousUnscopedGrid, true);
      assert.equal(badLegacy?.unscopedReason, 'unscoped_legacy_grid');

      const badMismatch = audit.items.find((i) => i.questionId === 'q-bad-mismatch-grid');
      assert.equal(badMismatch?.isSuspiciousUnscopedGrid, true);
      assert.equal(badMismatch?.unscopedReason, 'mismatched_section_grid');

      const otherItem = audit.items.find((i) => i.questionId === 'q-other-preexisting');
      assert.equal(otherItem?.provenanceKind, 'other_preexisting');
      assert.ok(otherItem?.provenanceReason.includes('Ancien corrigé manuel'));

      // Check stats & autopilot action counts
      const qService = new QuestionService(conn);
      const stats = await qService.getReviewQueueStats({
        questionType: 'QCM_QCS',
      });
      assert.equal(stats.inReviewVerifiedCount, 5);
      assert.equal(stats.inReviewUnscopedGridCount, 2);

      const actionCounts = computeAutopilotActionCounts(stats, {
        typeMismatchItems: [],
        conflictItems: [],
        ambiguousItems: [],
        scanNoTextItems: [],
        missingDiagramCount: 0,
      });
      assert.equal(actionCounts.unscopedGridBlockedCount, 2);

      // Hard Publish Safety Gate blocks q-bad-legacy-grid & q-bad-mismatch-grid
      const publishRes = await qService.bulkPublishVerifiedQuestions('admin-918', {
        questionType: 'QCM_QCS',
      });
      assert.equal(publishRes.publishedCount, 3);
      assert.equal(publishRes.blockedUnscopedGridCount, 2);

      const legacyRow = await db
        .select()
        .from(questions)
        .where(eq(questions.id, 'q-bad-legacy-grid'))
        .get();
      const mismatchRow = await db
        .select()
        .from(questions)
        .where(eq(questions.id, 'q-bad-mismatch-grid'))
        .get();
      assert.equal(legacyRow?.status, 'in_review');
      assert.equal(mismatchRow?.status, 'in_review');
    } finally {
      conn.close();
    }
  });

  it('persists manual grid block bindings and ignores in settings, obeys anti-all-A, blocks QCS >= 2, and never overwrites published keys', async () => {
    const { conn, db } = await createTestFixture();
    try {
      await seedMcq(db, {
        id: 'q-tizi-1',
        questionType: 'QCM',
        sourceDriveFileId: 'drv-tizi',
        sourceLabel: 'QCM tizi',
        sourceQuestionRef: 'QCM tizi#emd-1-2022-medecine-Q1',
        sourcePageNumber: 4,
      });
      await seedMcq(db, {
        id: 'q-tizi-2-qcs',
        questionType: 'QCS',
        sourceDriveFileId: 'drv-tizi',
        sourceLabel: 'QCM tizi',
        sourceQuestionRef: 'QCM tizi#emd-1-2022-medecine-Q2',
        sourcePageNumber: 4,
      });
      await seedMcq(db, {
        id: 'q-tizi-3-pub',
        questionType: 'QCM',
        status: 'published',
        hasOfficialCorrige: true,
        correctLabels: ['E'],
        sourceDriveFileId: 'drv-tizi',
        sourceLabel: 'QCM tizi',
        sourceQuestionRef: 'QCM tizi#emd-1-2022-medecine-Q3',
        sourcePageNumber: 4,
        explanation: 'Published official key',
      });
      await seedMcq(db, {
        id: 'q-tizi-other-sec',
        questionType: 'QCM',
        sourceDriveFileId: 'drv-tizi',
        sourceLabel: 'QCM tizi',
        sourceQuestionRef: 'QCM tizi#rattrapage-2023-medecine-Q1',
        sourcePageNumber: 9,
      });

      const recoverySvc = new OfficialKeyRecoveryService(conn);

      // 1) Anti-all-A guard refuses binding uniform >= 85% single-letter blocks
      await assert.rejects(
        () =>
          recoverySvc.bindGridBlockAndApply('admin-918', {
            driveFileId: 'drv-tizi',
            blockId: 'p14_b1',
            pageNumber: 14,
            sectionSlug: 'emd-1-2022-medecine',
            entries: [
              { questionNumber: '1', letters: ['A'] },
              { questionNumber: '2', letters: ['A'] },
              { questionNumber: '3', letters: ['A'] },
              { questionNumber: '4', letters: ['A'] },
              { questionNumber: '5', letters: ['A'] },
            ],
          }),
        (err: unknown) => err instanceof OfficialKeyRecoveryError && err.code === 'ANTI_ALL_A_GUARD'
      );

      // 2) Valid binding applies ONLY inside emd-1-2022-medecine
      const bindRes = await recoverySvc.bindGridBlockAndApply('admin-918', {
        driveFileId: 'drv-tizi',
        blockId: 'p14_b1',
        pageNumber: 14,
        sectionSlug: 'emd-1-2022-medecine',
        entries: [
          { questionNumber: '1', letters: ['B'] },
          { questionNumber: '2', letters: ['A', 'C'] },
          { questionNumber: '3', letters: ['D'] },
          { questionNumber: '99', letters: ['E'] },
        ],
      });
      assert.equal(bindRes.appliedCount, 1);
      assert.equal(bindRes.blockedQcsMultiKeyCount, 1);
      assert.equal(bindRes.skippedPublishedCount, 1);
      assert.equal(bindRes.unmatchedEntriesCount, 1);

      const q1 = await db.select().from(questions).where(eq(questions.id, 'q-tizi-1')).get();
      assert.equal(q1?.hasOfficialCorrige, true);
      assert.ok(q1?.explanation.includes('[pdf_grid:p14:emd-1-2022-medecine]'));

      const q3 = await db.select().from(questions).where(eq(questions.id, 'q-tizi-3-pub')).get();
      assert.equal(q3?.explanation, 'Published official key');

      const qOther = await db
        .select()
        .from(questions)
        .where(eq(questions.id, 'q-tizi-other-sec'))
        .get();
      assert.equal(qOther?.hasOfficialCorrige, false);

      // 3) Ignore persists cleanly in settings
      const ignoreRes = await recoverySvc.ignoreGridBlock('admin-918', {
        driveFileId: 'drv-tizi',
        blockId: 'p15_b1',
        pageNumber: 15,
      });
      assert.equal(ignoreRes.ignored, true);

      const savedSetting = await db
        .select()
        .from(settings)
        .where(eq(settings.key, 'phase9_18_grid_block_mappings'))
        .get();
      assert.ok(savedSetting);
      const parsed = JSON.parse(savedSetting.valueJson) as Record<
        string,
        { status: string; sectionSlug: string | null }
      >;
      assert.equal(parsed['drv-tizi::p14_b1']?.status, 'bound');
      assert.equal(parsed['drv-tizi::p14_b1']?.sectionSlug, 'emd-1-2022-medecine');
      assert.equal(parsed['drv-tizi::p15_b1']?.status, 'ignored');

      // 4) reconcileRecoveredKeysForQuestions respects ignored block
      const pages15: string[] = Array.from({ length: 15 }, () => '');
      pages15[14] = ['1- A', '2- B', '3- C', '4- D'].join('\n');
      const gridExtraction = extractTrailingAnswerGridsWithGuards(pages15);
      assert.equal(gridExtraction.gridBlocks?.length, 1);

      const reconciledIgnored = reconcileRecoveredKeysForQuestions({
        questions: [
          {
            id: 'q-tizi-other-sec',
            questionType: 'QCM',
            status: 'in_review',
            moduleCode: 'Y2-BIOCHIMIE',
            stem: 'Test',
            sourceQuestionRef: 'QCM tizi#rattrapage-2023-medecine-Q1',
            sourcePageNumber: 9,
            sourceDriveFileId: 'drv-tizi',
            options: makeOpts(),
          },
        ],
        gridResult: gridExtraction,
        rgbCandidates: [],
        manualBlockMappings: {
          [gridExtraction.gridBlocks![0].blockId]: { status: 'ignored', sectionSlug: null },
        },
      });
      assert.equal(reconciledIgnored[0]?.category, 'no_key_found');
    } finally {
      conn.close();
    }
  });
});
