import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import {
  driveDiscoveryItems,
  driveDiscoveryScans,
  modules,
  questionOptions,
  questionSourcePages,
  questions,
  users,
} from '../db/schema';
import {
  buildExplanationAfterOfficialKeyRecovery,
  computeFileChannelDiagnostics,
  extractRgbColoredOptionKeysFromPage,
  extractSubExamSignature,
  extractTrailingAnswerGridsWithGuards,
  filterDistinctiveSectionTokens,
  isStaleUnextractedExplanationPlaceholder,
  reconcileRecoveredKeysForQuestions,
} from '../../lib/officialKeyRecoveryHelpers';
import { OfficialKeyRecoveryService } from './official-key-recovery-service';
import { SourcePageIntegrityService } from './source-page-integrity-service';
import { runQcmAutopilot } from '../../lib/qcmAutopilotOrchestrator';

describe('Phase 9.16 — QCM tizi Conflicts, Remap Caching, Counter Reconciliation & Stale Placeholders', () => {
  it('excludes generic exam tokens and matches sub-exam signatures (rattrapage-2021 vs emd1-2022)', () => {
    assert.equal(extractSubExamSignature('rattrapage-2021-medecine-Q1'), 'rattrapage-2021');
    assert.equal(extractSubExamSignature('emd-1-2022-medecine-Q14'), 'emd1-2022');
    assert.equal(extractSubExamSignature('EMD 2 2023'), 'emd2-2023');

    const distinctive = filterDistinctiveSectionTokens([
      'rattrapage',
      'medecine',
      'cours',
      'biochimie',
      'glucides',
      '2021',
    ]);
    assert.deepEqual(distinctive, ['glucides', '2021']);

    // Two distinct sub-exam grids in one PDF with overlapping Q1/Q2
    const gridPage = [
      'Corrigé type',
      'Rattrapage 2021 medecine',
      'Q1: A  Q2: B  Q3: C',
      'EMD 1 2022 medecine',
      'Q1: D  Q2: E  Q3: A',
    ].join('\n');
    const gridResult = extractTrailingAnswerGridsWithGuards([gridPage]);
    assert.equal(gridResult.hasMultipleDistinctSections, true);

    const rgbRes = extractRgbColoredOptionKeysFromPage({
      pageNumber: 3,
      dominantBodyColorOverride: '#000000',
      spans: [
        { str: '1- Concernant le glucose aldohexose réducteur :', x: 40, y: 740, colorHex: '#000000' },
        { str: 'A. Est un aldohexose', x: 40, y: 720, colorHex: '#008000' },
        { str: 'B. Est un pentose', x: 40, y: 700, colorHex: '#000000' },
        { str: 'C. Est un lipide', x: 40, y: 680, colorHex: '#000000' },
      ],
    });

    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'q-ratt-1',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant le glucose aldohexose réducteur :',
          sourceQuestionRef: 'QCM tizi classée par cours#rattrapage-2021-medecine-Q1',
          sourcePageNumber: 3,
          sourceDriveFileId: 'drv-tizi',
          options: [
            { label: 'A', optionText: 'Est un aldohexose', isCorrect: false },
            { label: 'B', optionText: 'Est un pentose', isCorrect: false },
            { label: 'C', optionText: 'Est un lipide', isCorrect: false },
          ],
        },
        {
          id: 'q-emd1-1',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question EMD 1 2022 :',
          sourceQuestionRef: 'QCM tizi classée par cours#emd-1-2022-medecine-Q1',
          sourcePageNumber: 5,
          sourceDriveFileId: 'drv-tizi',
          options: [
            { label: 'A', optionText: 'Opt A', isCorrect: false },
            { label: 'B', optionText: 'Opt B', isCorrect: false },
            { label: 'C', optionText: 'Opt C', isCorrect: false },
            { label: 'D', optionText: 'Opt D', isCorrect: false },
          ],
        },
        {
          // Question from a DIFFERENT sub-exam (rattrapage-2020) that has NO grid entry ->
          // must NOT get falsely blocked by rattrapage-2021 / emd1-2022 collisions!
          id: 'q-ratt-2020-rgb-only',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant le glucose aldohexose réducteur :',
          sourceQuestionRef: 'QCM tizi classée par cours#rattrapage-2020-medecine-Q1',
          sourcePageNumber: 3,
          sourceDriveFileId: 'drv-tizi',
          options: [
            { label: 'A', optionText: 'Est un aldohexose', isCorrect: false },
            { label: 'B', optionText: 'Est un pentose', isCorrect: false },
            { label: 'C', optionText: 'Est un lipide', isCorrect: false },
          ],
        },
      ],
      rgbCandidates: rgbRes.candidates,
      gridResult,
    });

    const ratt2021 = reconciled.find((r) => r.questionId === 'q-ratt-1');
    const emd1 = reconciled.find((r) => r.questionId === 'q-emd1-1');
    const ratt2020 = reconciled.find((r) => r.questionId === 'q-ratt-2020-rgb-only');

    assert.equal(ratt2021?.category, 'official_consensus');
    assert.deepEqual(ratt2021?.recommendedLetters, ['A']);
    assert.equal(emd1?.category, 'grid_only_high');
    assert.deepEqual(emd1?.recommendedLetters, ['D']);
    assert.equal(ratt2020?.category, 'rgb_only_high');
    assert.deepEqual(ratt2020?.recommendedLetters, ['A']);

    const diag = computeFileChannelDiagnostics({
      rgbCandidates: rgbRes.candidates,
      rgbRejectedCount: 0,
      gridResult,
      matchedItems: reconciled,
    });
    assert.equal(diag.recommendedTrustSource, 'consensus');
    assert.ok(diag.rgbSamplePairs.length >= 1 && diag.rgbSamplePairs.length <= 10);
    assert.ok(diag.gridSamplePairs.length >= 1 && diag.gridSamplePairs.length <= 10);
  });

  it('replaces stale unextracted explanation placeholder (curly & ASCII apostrophe) while preserving real authored explanations', () => {
    const staleCurly =
      '[answer_key_needs_verification] Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes propositions avant publication.';
    const staleAscii =
      "Corrigé non détecté automatiquement lors de l'extraction - vérifier les bonnes propositions avant publication. [pdf_rgb:#008000:p2]";
    const realAuthored =
      '[answer_key_needs_verification] La pyruvate kinase catalyse la dernière étape de la glycolyse.';

    assert.equal(isStaleUnextractedExplanationPlaceholder(staleCurly), true);
    assert.equal(isStaleUnextractedExplanationPlaceholder(staleAscii), true);
    assert.equal(isStaleUnextractedExplanationPlaceholder(realAuthored), false);

    const replaced = buildExplanationAfterOfficialKeyRecovery({
      currentExplanation: staleCurly,
      category: 'official_consensus',
      gridPageNumber: 12,
      rgbHex: '#008000',
      rgbPageNumber: 3,
    });
    assert.ok(replaced.includes('Corrigé officiel vérifié automatiquement depuis le PDF'));
    assert.ok(replaced.includes('consensus grille p.12 + couleur #008000 p.3'));
    assert.ok(!replaced.includes('non détecté automatiquement'));
    assert.ok(replaced.includes('[pdf_consensus:grid_p12+rgb_#008000_p3]'));

    const preserved = buildExplanationAfterOfficialKeyRecovery({
      currentExplanation: realAuthored,
      category: 'grid_only_high',
      gridPageNumber: 14,
    });
    assert.ok(preserved.startsWith('La pyruvate kinase catalyse'));
    assert.ok(preserved.includes('[pdf_grid:p14]'));
    assert.ok(!preserved.includes('[answer_key_needs_verification]'));
  });

  it('cleanupStalePlaceholderExplanationsOnKeyedInReview only touches keyed in_review stale placeholders', async () => {
    const conn = await createDatabase(':memory:');
    await runMigrations(conn);

    await conn.db
      .insert(modules)
      .values({
        id: 'm1',
        code: 'Y2-BIOCHIMIE',
        studyYear: 2,
        semester: 1,
        titleFr: 'Biochimie',
        titleAr: 'الكيمياء الحيوية',
      })
      .run();

    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q-keyed-stale',
          moduleId: 'm1',
          questionType: 'QCM',
          stem: 'Q1',
          explanation:
            'Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes propositions avant publication. [pdf_grid:p12]',
          status: 'in_review',
          hasOfficialCorrige: true,
        },
        {
          id: 'q-unkeyed-stale',
          moduleId: 'm1',
          questionType: 'QCM',
          stem: 'Q2',
          explanation:
            'Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes propositions avant publication.',
          status: 'in_review',
          hasOfficialCorrige: false,
        },
        {
          id: 'q-published-stale',
          moduleId: 'm1',
          questionType: 'QCM',
          stem: 'Q3',
          explanation:
            'Corrigé non détecté automatiquement lors de l’extraction — vérifier les bonnes propositions avant publication. [pdf_grid:p12]',
          status: 'published',
          hasOfficialCorrige: true,
        },
        {
          id: 'q-keyed-real',
          moduleId: 'm1',
          questionType: 'QCM',
          stem: 'Q4',
          explanation: 'Explication pédagogique réelle. [pdf_grid:p12]',
          status: 'in_review',
          hasOfficialCorrige: true,
        },
      ])
      .run();

    const svc = new OfficialKeyRecoveryService(conn);
    const res = await svc.cleanupStalePlaceholderExplanationsOnKeyedInReview(null);
    assert.equal(res.updatedCount, 1);

    const rows = await conn.db.select().from(questions).all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    assert.ok(byId.get('q-keyed-stale')?.explanation.includes('Corrigé officiel vérifié automatiquement'));
    assert.ok(byId.get('q-keyed-stale')?.explanation.includes('[pdf_grid:p12]'));
    assert.ok(byId.get('q-unkeyed-stale')?.explanation.includes('non détecté automatiquement'));
    assert.ok(byId.get('q-published-stale')?.explanation.includes('non détecté automatiquement'));
    assert.equal(byId.get('q-keyed-real')?.explanation, 'Explication pédagogique réelle. [pdf_grid:p12]');

    // Idempotent second run updates 0 rows
    const res2 = await svc.cleanupStalePlaceholderExplanationsOnKeyedInReview(null);
    assert.equal(res2.updatedCount, 0);

    await conn.close();
  });

  it('previewSafePageRemap fetches Drive PDF at most once and applySafePageRemap batches >50 moves cleanly', async () => {
    const conn = await createDatabase(':memory:');
    await runMigrations(conn);

    await conn.db
      .insert(users)
      .values({
        id: 'u-admin',
        username: 'admin-r',
        email: 'admin-r@test.local',
        passwordHash: 'h',
        fullName: 'Admin R',
        role: 'admin',
      })
      .run();
    await conn.db
      .insert(modules)
      .values({
        id: 'm1',
        code: 'Y2-BIOCHIMIE',
        studyYear: 2,
        semester: 1,
        titleFr: 'Biochimie',
        titleAr: 'الكيمياء الحيوية',
      })
      .run();
    await conn.db
      .insert(driveDiscoveryScans)
      .values({
        id: 's1',
        rootFolderId: 'rf1',
        rootFolderUrl: 'https://drive.google.com/drive/folders/rf1',
        studyYear: 2,
        status: 'completed',
      })
      .run();
    await conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: 'd1',
        scanId: 's1',
        driveFileId: 'drv-one',
        name: 'Biochimie.pdf',
        mimeType: 'application/pdf',
        itemKind: 'file',
        pathText: 'Y2/Biochimie.pdf',
        moduleLabel: 'Y2-BIOCHIMIE',
      })
      .run();
    await conn.db
      .insert(questionSourcePages)
      .values({
        id: 'sp-1',
        driveFileId: 'drv-one',
        pageNumber: 1,
        imageDataUrl: 'data:image/webp;base64,AA==',
        mimeType: 'image/webp',
        width: 400,
        height: 500,
      })
      .run();

    // Create 60 questions to exercise batched transactions (> 50 batch size)
    const qValues = Array.from({ length: 60 }, (_, idx) => ({
      id: `q-batch-${idx}`,
      moduleId: 'm1',
      questionType: 'QCM' as const,
      stem: `Lipoprotéines HDL LDL cholestérol transport inverse ${idx}`,
      explanation: 'test',
      status: 'in_review' as const,
      hasOfficialCorrige: false,
      sourceDriveFileId: 'drv-one',
      sourcePageImageId: idx === 0 ? 'sp-1' : null,
      sourcePageNumber: idx === 0 ? 1 : null,
    }));
    await conn.db.insert(questions).values(qValues).run();

    let fetchCalls = 0;
    const fakeFetch = (async () => {
      fetchCalls += 1;
      // Return a 500 so test checks single-fetch caching without needing a binary PDF fixture
      return new Response('boom', { status: 502 });
    }) as typeof fetch;

    const svc = new SourcePageIntegrityService(conn, fakeFetch);
    const preview = await svc.previewSafePageRemap({
      googleAccessToken: 'tok',
      scope: 'QCM_QCS',
      status: 'in_review',
    });
    assert.equal(fetchCalls, 1, 'Drive PDF must be downloaded at most once per previewSafePageRemap');
    assert.equal(preview.candidateMoves.length, 0);

    const applyRes = await svc.applySafePageRemap('u-admin', {
      moves: qValues.map((q) => ({
        questionId: q.id,
        driveFileId: 'drv-one',
        targetPageNumber: 1,
      })),
    });
    assert.equal(applyRes.remappedCount, 60);
    assert.equal(applyRes.updatedWithCachedImageCount, 60);
    assert.equal(applyRes.needsClientRenderTargets.length, 0);

    await conn.close();
  });

  it('reconciles per-file actualAppliedCount strictly to top KPI and splits conflict vs ambiguous buckets', async () => {
    const result = await runQcmAutopilot({
      getDriveToken: () => 'tok',
      auditSourcePages: async () => ({
        scannedAttachedCount: 0,
        scannedWithDriveTextCount: 0,
        driveConnected: true,
        uniqueFilesCount: 0,
        countsByVerdict: {
          verified_match: 0,
          suspicious_low_overlap: 0,
          confirmed_mismatch: 0,
          no_text_layer_unverified: 0,
        },
        countsByScope: { qcmPublished: 0, qcmInReview: 0, qrocPublished: 0, qrocInReview: 0 },
        pdfFetchErrors: [],
        items: [],
        mismatches: [],
        suspicious: [],
      }),
      remediateSourcePages: async () => ({
        detachedCount: 0,
        reQuarantinedCount: 0,
        keptCleanSelfContainedCount: 0,
      }),
      previewSafePageRemap: async () => ({
        driveConnected: true,
        scannedCount: 0,
        candidateMoves: [],
        noTextLayerItems: [],
        unmatchedCount: 0,
      }),
      applySafePageRemap: async () => ({
        remappedCount: 0,
        updatedWithCachedImageCount: 0,
        needsClientRenderTargets: [],
      }),
      previewOfficialKeyRecovery: async () => ({
        driveConnected: true,
        totalFilesScanned: 2,
        totalQuestionsEvaluated: 5,
        totals: {
          officialConsensus: 0,
          rgbOnlyHigh: 1,
          gridOnlyHigh: 2,
          keyConflict: 1,
          ambiguousBlocked: 1,
          rejectedFalsePositives: 0,
          typeMismatchMultiKey: 0,
          noKeyFound: 0,
        },
        files: [
          {
            sourceLabel: 'File A',
            driveFileId: 'drv-a',
            driveFileName: 'A.pdf',
            moduleCode: 'Y2-BIOCHIMIE',
            numPages: 5,
            questionCount: 3,
            validGridPages: [5],
            rejectedFalsePositives: [],
            rgbCandidateCount: 1,
            rgbRejectedCount: 0,
            dominantBodyColorHex: '#000000',
            counts: {
              officialConsensus: 0,
              rgbOnlyHigh: 1,
              gridOnlyHigh: 1,
              keyConflict: 1,
              ambiguousBlocked: 0,
              rejectedFalsePositives: 0,
              typeMismatchMultiKey: 0,
              noKeyFound: 0,
            },
            items: [
              {
                questionId: 'a-1',
                questionType: 'QCM',
                status: 'in_review',
                moduleCode: 'Y2-BIOCHIMIE',
                stem: 'A1',
                sourceQuestionRef: 'A#Q1',
                category: 'rgb_only_high',
                recommendedLetters: ['A'],
                gridLetters: null,
                gridPageNumber: null,
                gridSectionTitle: null,
                gridSnippet: null,
                rgbLetters: ['A'],
                rgbPageNumber: 1,
                rgbHex: '#008000',
                rgbOptionSamples: [],
                typeMismatchMultiKey: false,
                reason: 'ok',
                currentCorrectLabels: [],
              },
              {
                questionId: 'a-2-skip',
                questionType: 'QCM',
                status: 'in_review',
                moduleCode: 'Y2-BIOCHIMIE',
                stem: 'A2',
                sourceQuestionRef: 'A#Q2',
                category: 'grid_only_high',
                recommendedLetters: ['B'],
                gridLetters: ['B'],
                gridPageNumber: 5,
                gridSectionTitle: null,
                gridSnippet: null,
                rgbLetters: null,
                rgbPageNumber: null,
                rgbHex: null,
                rgbOptionSamples: [],
                typeMismatchMultiKey: false,
                reason: 'ok',
                currentCorrectLabels: [],
              },
              {
                questionId: 'a-3-conflict',
                questionType: 'QCM',
                status: 'in_review',
                moduleCode: 'Y2-BIOCHIMIE',
                stem: 'A3',
                sourceQuestionRef: 'A#Q3',
                category: 'key_conflict',
                recommendedLetters: [],
                gridLetters: ['C'],
                gridPageNumber: 5,
                gridSectionTitle: null,
                gridSnippet: null,
                rgbLetters: ['A'],
                rgbPageNumber: 2,
                rgbHex: '#C00000',
                rgbOptionSamples: [],
                typeMismatchMultiKey: false,
                reason: 'conflict',
                currentCorrectLabels: [],
              },
            ],
          },
          {
            sourceLabel: 'File B',
            driveFileId: 'drv-b',
            driveFileName: 'B.pdf',
            moduleCode: 'Y2-BIOCHIMIE',
            numPages: 5,
            questionCount: 2,
            validGridPages: [],
            rejectedFalsePositives: [],
            rgbCandidateCount: 0,
            rgbRejectedCount: 0,
            dominantBodyColorHex: '#000000',
            counts: {
              officialConsensus: 0,
              rgbOnlyHigh: 0,
              gridOnlyHigh: 1,
              keyConflict: 0,
              ambiguousBlocked: 1,
              rejectedFalsePositives: 0,
              typeMismatchMultiKey: 0,
              noKeyFound: 0,
            },
            items: [
              {
                questionId: 'b-1',
                questionType: 'QCS',
                status: 'in_review',
                moduleCode: 'Y2-BIOCHIMIE',
                stem: 'B1',
                sourceQuestionRef: 'B#Q1',
                category: 'grid_only_high',
                recommendedLetters: ['D'],
                gridLetters: ['D'],
                gridPageNumber: 4,
                gridSectionTitle: null,
                gridSnippet: null,
                rgbLetters: null,
                rgbPageNumber: null,
                rgbHex: null,
                rgbOptionSamples: [],
                typeMismatchMultiKey: false,
                reason: 'ok',
                currentCorrectLabels: [],
              },
              {
                questionId: 'b-2-ambig',
                questionType: 'QCM',
                status: 'in_review',
                moduleCode: 'Y2-BIOCHIMIE',
                stem: 'B2',
                sourceQuestionRef: 'B#Q2',
                category: 'ambiguous_blocked',
                recommendedLetters: [],
                gridLetters: null,
                gridPageNumber: null,
                gridSectionTitle: null,
                gridSnippet: null,
                rgbLetters: null,
                rgbPageNumber: null,
                rgbHex: null,
                rgbOptionSamples: [],
                typeMismatchMultiKey: false,
                reason: 'ambig section',
                currentCorrectLabels: [],
              },
            ],
          },
        ],
      }),
      applyOfficialKeyRecovery: async () => ({
        appliedCount: 2,
        retypedToQcmCount: 0,
        skippedPublishedCount: 0,
        blockedQcsMultiKeyCount: 0,
        skippedMissingOptionsCount: 1,
        details: [
          { questionId: 'a-1', action: 'applied', provenanceTag: '[pdf_rgb:#008000:p1]', retypedToQcm: false },
          { questionId: 'a-2-skip', action: 'skipped_missing_options', provenanceTag: null, retypedToQcm: false },
          { questionId: 'b-1', action: 'applied', provenanceTag: '[pdf_grid:p4]', retypedToQcm: false },
        ],
      }),
      fetchQueueStats: async () => ({
        reviewQueueCount: 5,
        draftCount: 0,
        inReviewCount: 5,
        inReviewVerifiedCount: 3, // 2 newly applied + 1 pre-existing!
        inReviewVerifiedMissingDiagramCount: 0,
        inReviewNeedsKeyCount: 2,
        inReviewMissingDiagramCount: 1,
        flaggedCount: 0,
        publishedCount: 0,
        publishedOfficialCount: 0,
        publishedSansCorrigeCount: 0,
      }),
    });

    const sumPerFileApplied = result.keys.perFile.reduce((acc, f) => acc + f.autoAppliedCount, 0);
    assert.equal(sumPerFileApplied, 2);
    assert.equal(result.keys.autoAppliedCount, 2);
    assert.equal(result.keys.perFile[0]?.autoAppliedCount, 1);
    assert.equal(result.keys.perFile[0]?.skippedCount, 1);
    assert.equal(result.keys.perFile[1]?.autoAppliedCount, 1);
    assert.equal(result.actionCounts.readyOfficialCount, 3);
    assert.equal(result.actionCounts.preExistingReadyOfficialCount, 1);
    assert.equal(result.blocked.conflictItems.length, 1);
    assert.equal(result.blocked.ambiguousItems.length, 1);
    assert.equal(result.actionCounts.blockedBreakdown.conflictCount, 1);
    assert.equal(result.actionCounts.blockedBreakdown.ambiguousCount, 1);
    assert.equal(result.actionCounts.blockedBreakdown.missingDiagramCount, 1);
    assert.equal(result.actionCounts.blockedTotalCount, 3);
  });
});
