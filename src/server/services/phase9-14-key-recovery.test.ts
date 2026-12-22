import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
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
import { eq } from 'drizzle-orm';
import {
  extractRgbColoredOptionKeysFromPage,
  extractTrailingAnswerGridsWithGuards,
  findHighConfidenceRemapPage,
  reconcileRecoveredKeysForQuestions,
  type ColoredTextSpan,
} from '../../lib/officialKeyRecoveryHelpers';
import { OfficialKeyRecoveryService } from './official-key-recovery-service';
import { SourcePageIntegrityService } from './source-page-integrity-service';

describe('Phase 9.14 — Zero-AI Official Key Recovery & Safe Page Re-Mapping', () => {
  it('Anti-all-A guard rejects prose-start false positives (p.9/p.19) while accepting 2-column Biochimie p.12 grid', () => {
    const pages = [
      // Page 1: fake all-A list with prose lines nearby
      [
        '1- Question glucides',
        'A. Proposition longue alpha de biochimie',
        'B. Proposition longue beta de biochimie',
        'Q3: A',
        'Q7: A',
        'Q9: A',
        'Q10: A',
        'Q13: A',
        'Q14: A',
        'A. Encore une phrase longue',
        'B. Une autre phrase longue',
      ].join('\n'),
      // Page 2: genuine 2-column Biochimie p.12 answer grid
      [
        'Corrigé type Biochimie',
        'Q01:B   Q10:A,C,E',
        'Q02:A,C,D   Q11:A,C,E',
        'Q03:C,E   Q12:D,E',
        'Q04:A   Q13:B,D',
      ].join('\n'),
    ];

    const res = extractTrailingAnswerGridsWithGuards(pages);
    assert.deepEqual(res.validGridPages, [2]);
    assert.ok(res.rejectedBlocks.length >= 1);
    assert.equal(res.rejectedBlocks[0].pageNumber, 1);

    const q1 = res.entries.find((e) => e.questionNumber === '01' || e.questionNumber === '1');
    const q10 = res.entries.find((e) => e.questionNumber === '10');
    const q11 = res.entries.find((e) => e.questionNumber === '11');
    assert.deepEqual(q1?.letters, ['B']);
    assert.deepEqual(q10?.letters, ['A', 'C', 'E']);
    assert.deepEqual(q11?.letters, ['A', 'C', 'E']);

    // Even WITHOUT prose lines, a pure >= 85% single-letter list without an explicit header is rejected
    const allANoHeader = extractTrailingAnswerGridsWithGuards([
      ['Q3: A', 'Q7: A', 'Q9: A', 'Q10: A', 'Q13: A', 'Q14: A'].join('\n'),
    ]);
    assert.deepEqual(allANoHeader.validGridPages, []);
    assert.equal(allANoHeader.rejectedBlocks[0]?.reason, 'uniform_single_letter_false_positive');
    assert.equal(allANoHeader.rejectedBlocks[0]?.dominantLetter, 'A');
  });

  it('Section-scoped grid matching prevents Glucides Q3 colliding with Lipides Q3', () => {
    const gridPage = [
      'Corrigé type',
      'Glucides',
      'Q1: A  Q2: B  Q3: C,E',
      'Lipides',
      'Q1: D  Q2: A  Q3: B,D',
    ].join('\n');
    const gridResult = extractTrailingAnswerGridsWithGuards([gridPage]);
    assert.equal(gridResult.hasMultipleDistinctSections, true);

    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'q-gluc-3',
          questionType: 'QCM',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant la glycolyse :',
          sourceQuestionRef: 'Biochimie#les-glucides-Q3',
          sourcePageNumber: 2,
          sourceDriveFileId: 'drv-bioch',
          options: [
            { label: 'A', optionText: 'opt A', isCorrect: false },
            { label: 'B', optionText: 'opt B', isCorrect: false },
            { label: 'C', optionText: 'opt C', isCorrect: false },
            { label: 'D', optionText: 'opt D', isCorrect: false },
            { label: 'E', optionText: 'opt E', isCorrect: false },
          ],
        },
        {
          id: 'q-lip-3',
          questionType: 'QCM',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant la beta-oxydation :',
          sourceQuestionRef: 'Biochimie#les-lipides-Q3',
          sourcePageNumber: 5,
          sourceDriveFileId: 'drv-bioch',
          options: [
            { label: 'A', optionText: 'opt A', isCorrect: false },
            { label: 'B', optionText: 'opt B', isCorrect: false },
            { label: 'C', optionText: 'opt C', isCorrect: false },
            { label: 'D', optionText: 'opt D', isCorrect: false },
            { label: 'E', optionText: 'opt E', isCorrect: false },
          ],
        },
        {
          id: 'q-ambig-3',
          questionType: 'QCM',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question sans section :',
          sourceQuestionRef: 'Biochimie#Q3',
          sourcePageNumber: 1,
          sourceDriveFileId: 'drv-bioch',
          options: [],
        },
      ],
      rgbCandidates: [],
      gridResult,
    });

    const gluc = reconciled.find((r) => r.questionId === 'q-gluc-3');
    const lip = reconciled.find((r) => r.questionId === 'q-lip-3');
    const ambig = reconciled.find((r) => r.questionId === 'q-ambig-3');
    assert.deepEqual(gluc?.recommendedLetters, ['C', 'E']);
    assert.deepEqual(lip?.recommendedLetters, ['B', 'D']);
    assert.equal(ambig?.category, 'ambiguous_blocked');
  });

  it('rgb_color_options distinguishes minority accent options from colored headings and all-colored questions', () => {
    const spans: ColoredTextSpan[] = [
      // Colored chapter heading (must NOT trigger)
      { str: 'CHAPITRE II : LES GLUCIDES', x: 40, y: 780, colorHex: '#0055CC' },
      // Question 1: dominant black body + ONLY B and D colored green (#008000) -> HIGH confidence
      { str: '1- Concernant le glucose :', x: 40, y: 740, colorHex: '#000000' },
      { str: 'A. Est un cétohexose', x: 40, y: 720, colorHex: '#000000' },
      { str: 'B. Est un aldohexose', x: 40, y: 700, colorHex: '#008000' },
      { str: 'C. Possède 5 carbones', x: 40, y: 680, colorHex: '#000000' },
      { str: 'D. Est réducteur', x: 40, y: 660, colorHex: '#008000' },
      // Question 2: ALL options colored blue -> REJECTED decorative styling
      { str: '2- Les acides aminés :', x: 40, y: 620, colorHex: '#000000' },
      { str: 'A. Possèdent une fonction amine', x: 40, y: 600, colorHex: '#0044AA' },
      { str: 'B. Possèdent une fonction acide', x: 40, y: 580, colorHex: '#0044AA' },
      { str: 'C. Sont amphotères', x: 40, y: 560, colorHex: '#0044AA' },
    ];

    const res = extractRgbColoredOptionKeysFromPage({
      pageNumber: 3,
      spans,
      dominantBodyColorOverride: '#000000',
    });

    assert.equal(res.candidates.length, 1);
    assert.equal(res.candidates[0].confidence, 'high');
    assert.deepEqual(res.candidates[0].selectedLetters, ['B', 'D']);
    assert.equal(res.candidates[0].accentColorHex, '#008000');
    assert.ok(res.rejectedBlocks.some((b) => b.reason === 'all_options_colored'));
  });

  it('reconciles official_consensus vs key_conflict and flags QCS multi-key mismatch', () => {
    const gridResult = extractTrailingAnswerGridsWithGuards([
      ['Corrigé type', 'Q1: B,D', 'Q2: A', 'Q3: B,C', 'Q4: D'].join('\n'),
    ]);
    const rgbRes = extractRgbColoredOptionKeysFromPage({
      pageNumber: 1,
      dominantBodyColorOverride: '#000000',
      spans: [
        { str: '1- Concernant le glucose aldohexose :', x: 40, y: 740, colorHex: '#000000' },
        { str: 'A. Cétohexose', x: 40, y: 720, colorHex: '#000000' },
        { str: 'B. Aldohexose', x: 40, y: 700, colorHex: '#008000' },
        { str: 'C. Pentose', x: 40, y: 680, colorHex: '#000000' },
        { str: 'D. Réducteur', x: 40, y: 660, colorHex: '#008000' },

        { str: '2- Concernant le fructose cétohexose :', x: 40, y: 620, colorHex: '#000000' },
        { str: 'A. Aldose', x: 40, y: 600, colorHex: '#000000' },
        { str: 'B. Cétose', x: 40, y: 580, colorHex: '#008000' },
        { str: 'C. Disaccharide', x: 40, y: 560, colorHex: '#000000' },
      ],
    });

    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'q1',
          questionType: 'QCM',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant le glucose aldohexose :',
          sourceQuestionRef: 'Biochimie#Q1',
          sourcePageNumber: 1,
          sourceDriveFileId: 'drv-1',
          options: [
            { label: 'A', optionText: 'Cétohexose', isCorrect: false },
            { label: 'B', optionText: 'Aldohexose', isCorrect: false },
            { label: 'C', optionText: 'Pentose', isCorrect: false },
            { label: 'D', optionText: 'Réducteur', isCorrect: false },
          ],
        },
        {
          id: 'q2',
          questionType: 'QCM',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Concernant le fructose cétohexose :',
          sourceQuestionRef: 'Biochimie#Q2',
          sourcePageNumber: 1,
          sourceDriveFileId: 'drv-1',
          options: [
            { label: 'A', optionText: 'Aldose', isCorrect: false },
            { label: 'B', optionText: 'Cétose', isCorrect: false },
            { label: 'C', optionText: 'Disaccharide', isCorrect: false },
          ],
        },
        {
          id: 'q3-qcs',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question mal typée QCS :',
          sourceQuestionRef: 'Biochimie#Q3',
          sourcePageNumber: 2,
          sourceDriveFileId: 'drv-1',
          options: [
            { label: 'A', optionText: 'Opt A', isCorrect: false },
            { label: 'B', optionText: 'Opt B', isCorrect: false },
            { label: 'C', optionText: 'Opt C', isCorrect: false },
          ],
        },
      ],
      rgbCandidates: rgbRes.candidates,
      gridResult,
    });

    assert.equal(reconciled[0].category, 'official_consensus');
    assert.deepEqual(reconciled[0].recommendedLetters, ['B', 'D']);
    assert.equal(reconciled[1].category, 'key_conflict');
    assert.equal(reconciled[2].category, 'grid_only_high');
    assert.equal(reconciled[2].typeMismatchMultiKey, true);
  });

  it('safe remap guard blocks cross-module Genetics pages and finds true Biochimie page (>= 0.45)', () => {
    const pages = [
      'Page 1 : Réplication de l ADN, nucléosomes, chromatine, ARNm, ARN polymérase procaryote',
      'Page 2 : Les lipoprotéines HDL LDL chylomicrons transport inverse du cholestérol apoprotéine A1',
    ];
    const hit = findHighConfidenceRemapPage({
      stem: 'Concernant les lipoprotéines HDL et le transport inverse du cholestérol :',
      options: [{ optionText: 'Implique apoprotéine A1' }, { optionText: 'Différent des chylomicrons' }],
      moduleCode: 'Y2-BIOCHIMIE',
      moduleTitleFr: 'Biochimie',
      currentPageNumber: 1,
      fileName: 'Biochimie.pdf',
      pageTexts: pages,
      minOverlapRatio: 0.45,
    });
    assert.equal(hit.allowed, true);
    assert.equal(hit.suggestedPageNumber, 2);
    assert.ok(hit.overlapRatio >= 0.45);

    const blockedCrossModule = findHighConfidenceRemapPage({
      stem: 'Concernant les lipoprotéines HDL et le cholestérol :',
      moduleCode: 'Y2-BIOCHIMIE',
      moduleTitleFr: 'Biochimie',
      currentPageNumber: 1,
      fileName: 'Biochimie.pdf',
      pageTexts: [pages[0]],
      minOverlapRatio: 0.45,
    });
    assert.equal(blockedCrossModule.allowed, false);
  });

  it('end-to-end DB integration: preview/apply official keys (QCS multi-key block + retype + published protection) and safe page remap', async () => {
    const conn = await createDatabase(':memory:');
    await runMigrations(conn);

    await conn.db
      .insert(users)
      .values({
        id: 'admin-1',
        username: 'admin-qa',
        email: 'admin@test.local',
        passwordHash: 'hash',
        fullName: 'Admin QA',
        role: 'admin',
      })
      .run();

    await conn.db
      .insert(modules)
      .values({
        id: 'mod-bioch',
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
        id: 'scan-1',
        rootFolderId: 'root-1',
        rootFolderUrl: 'https://drive.google.com/drive/folders/root-1',
        studyYear: 2,
        status: 'completed',
      })
      .run();

    await conn.db
      .insert(driveDiscoveryItems)
      .values({
        id: 'ddi-bioch',
        scanId: 'scan-1',
        driveFileId: 'drv-bioch',
        name: 'Biochimie.pdf',
        mimeType: 'application/pdf',
        itemKind: 'file',
        pathText: 'Y2/Biochimie/Biochimie.pdf',
        moduleLabel: 'Y2-BIOCHIMIE',
      })
      .run();

    await conn.db
      .insert(questionSourcePages)
      .values([
        {
          id: 'sp-p1',
          driveFileId: 'drv-bioch',
          pageNumber: 1,
          imageDataUrl: 'data:image/webp;base64,AA==',
          mimeType: 'image/webp',
          width: 800,
          height: 1000,
        },
        {
          id: 'sp-p2',
          driveFileId: 'drv-bioch',
          pageNumber: 2,
          imageDataUrl: 'data:image/webp;base64,BB==',
          mimeType: 'image/webp',
          width: 800,
          height: 1000,
        },
        {
          id: 'sp-p3-scan',
          driveFileId: 'drv-bioch',
          pageNumber: 3,
          imageDataUrl: 'data:image/webp;base64,CC==',
          mimeType: 'image/webp',
          width: 800,
          height: 1000,
        },
      ])
      .run();

    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q-cons',
          moduleId: 'mod-bioch',
          questionType: 'QCS',
          stem: 'Concernant le glucose aldohexose réducteur :',
          explanation: '[answer_key_needs_verification] En attente',
          status: 'in_review',
          hasOfficialCorrige: false,
          sourceDriveFileId: 'drv-bioch',
          sourcePageImageId: 'sp-p1',
          sourcePageNumber: 1,
          sourceQuestionRef: 'Biochimie#Q1',
        },
        {
          id: 'q-pub',
          moduleId: 'mod-bioch',
          questionType: 'QCM',
          stem: 'Déjà publiée Q2 :',
          explanation: 'Clé officielle existante',
          status: 'published',
          hasOfficialCorrige: true,
          sourceDriveFileId: 'drv-bioch',
          sourcePageImageId: 'sp-p2',
          sourcePageNumber: 2,
          sourceQuestionRef: 'Biochimie#Q2',
        },
        {
          id: 'q-scan',
          moduleId: 'mod-bioch',
          questionType: 'QCM',
          stem: 'Question scannée sans couche texte :',
          explanation: '',
          status: 'in_review',
          hasOfficialCorrige: false,
          sourceDriveFileId: 'drv-bioch',
          sourcePageImageId: 'sp-p3-scan',
          sourcePageNumber: 3,
          sourceQuestionRef: 'Biochimie#Q3',
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'o1a', questionId: 'q-cons', label: 'A', optionText: 'Pentose', isCorrect: false, sortOrder: 0 },
        { id: 'o1b', questionId: 'q-cons', label: 'B', optionText: 'Aldohexose', isCorrect: false, sortOrder: 1 },
        { id: 'o1c', questionId: 'q-cons', label: 'C', optionText: 'Réducteur', isCorrect: false, sortOrder: 2 },
        { id: 'o2a', questionId: 'q-pub', label: 'A', optionText: 'Vrai', isCorrect: true, sortOrder: 0 },
        { id: 'o2b', questionId: 'q-pub', label: 'B', optionText: 'Faux', isCorrect: false, sortOrder: 1 },
      ])
      .run();

    const recoverySvc = new OfficialKeyRecoveryService(conn);
    const preview = await recoverySvc.previewOfficialKeyRecovery({
      preExtractedByDriveFileId: {
        'drv-bioch': {
          pageTexts: [
            'Page 1 : nucléosomes chromatine ARNm ADN polymérase réplication procaryote',
            'Page 2 : Concernant le glucose aldohexose réducteur pentose\nCorrigé type\nQ1: B,C\nQ2: B\nQ3: A',
            '',
          ],
          pageSpans: [
            [],
            [
              { str: '1- Concernant le glucose aldohexose réducteur :', x: 40, y: 740, colorHex: '#000000' },
              { str: 'A. Pentose', x: 40, y: 720, colorHex: '#000000' },
              { str: 'B. Aldohexose', x: 40, y: 700, colorHex: '#008000' },
              { str: 'C. Réducteur', x: 40, y: 680, colorHex: '#008000' },
            ],
            [],
          ],
        },
      },
    });

    const qConsItem = preview.files[0]?.items.find((i) => i.questionId === 'q-cons');
    assert.equal(qConsItem?.category, 'official_consensus');
    assert.equal(qConsItem?.typeMismatchMultiKey, true);

    // 1. Applying WITHOUT retypeToQcm MUST block QCS multi-key, and MUST skip published question
    const blockedRes = await recoverySvc.applyOfficialKeyRecovery('admin-1', {
      allowOverwritePublished: false,
      items: [
        { questionId: 'q-cons', letters: ['B', 'C'], category: 'official_consensus', gridPageNumber: 2, rgbHex: '#008000', rgbPageNumber: 2 },
        { questionId: 'q-pub', letters: ['B'], category: 'grid_only_high', gridPageNumber: 2 },
      ],
    });
    assert.equal(blockedRes.appliedCount, 0);
    assert.equal(blockedRes.blockedQcsMultiKeyCount, 1);
    assert.equal(blockedRes.skippedPublishedCount, 1);

    // 2. Applying WITH retypeToQcm: true succeeds, keeps status = 'in_review', strips marker, adds provenance
    const appliedRes = await recoverySvc.applyOfficialKeyRecovery('admin-1', {
      items: [
        {
          questionId: 'q-cons',
          letters: ['B', 'C'],
          category: 'official_consensus',
          gridPageNumber: 2,
          rgbHex: '#008000',
          rgbPageNumber: 2,
          retypeToQcm: true,
        },
      ],
    });
    assert.equal(appliedRes.appliedCount, 1);
    assert.equal(appliedRes.retypedToQcmCount, 1);

    const updatedQ = await conn.db.select().from(questions).where(eq(questions.id, 'q-cons')).get();
    assert.equal(updatedQ?.questionType, 'QCM');
    assert.equal(updatedQ?.status, 'in_review'); // never auto-published!
    assert.equal(updatedQ?.hasOfficialCorrige, true);
    assert.ok(!updatedQ?.explanation.includes('[answer_key_needs_verification]'));
    assert.ok(updatedQ?.explanation.includes('[pdf_consensus:grid_p2_default+rgb_#008000_p2]'));

    // 3. Safe remap preview finds p.1 -> p.2 move for q-cons AND surfaces q-scan no-text-layer item
    const integritySvc = new SourcePageIntegrityService(conn);
    const remapPreview = await integritySvc.previewSafePageRemap({
      scope: 'QCM_QCS',
      pageTextsByDriveFileId: {
        'drv-bioch': [
          'Page 1 : nucléosomes chromatine ARNm ADN polymérase réplication procaryote',
          'Page 2 : Concernant le glucose aldohexose réducteur pentose',
          '',
        ],
      },
    });
    assert.ok(remapPreview.candidateMoves.some((m) => m.questionId === 'q-cons' && m.suggestedPageNumber === 2));
    assert.ok(remapPreview.noTextLayerItems.some((it) => it.questionId === 'q-scan'));

    const remapApplied = await integritySvc.applySafePageRemap('admin-1', {
      moves: [{ questionId: 'q-cons', driveFileId: 'drv-bioch', targetPageNumber: 2 }],
    });
    assert.equal(remapApplied.remappedCount, 1);
    assert.equal(remapApplied.updatedWithCachedImageCount, 1);

    await conn.close();
  });
});
