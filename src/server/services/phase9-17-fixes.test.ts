import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { auditLog, modules, questionOptions, questions, users } from '../db/schema';
import {
  extractRgbColoredOptionKeysFromPage,
  extractTrailingAnswerGridsWithGuards,
  reconcileRecoveredKeysForQuestions,
} from '../../lib/officialKeyRecoveryHelpers';
import {
  OfficialKeyRecoveryService,
  extractPdfPagesWithColorsFromBuffer,
} from './official-key-recovery-service';
import { computeAutopilotActionCounts } from '../../lib/qcmAutopilotOrchestrator';

function buildMinimalPdf(contentStream: string): Uint8Array {
  const objs = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
    '4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    `5 0 obj << /Length ${Buffer.byteLength(contentStream)} >> stream\n${contentStream}\nendstream endobj`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const o of objs) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${o}\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf));
}

describe('Phase 9.17 — PDFjs 6.x RGB/Highlight Extraction, QCM tizi Grid Scoping, Multi-Chapter Guard, Pre-Verified Audit & Mutually Exclusive Counts', () => {
  it('extracts RGB text color (Float32Array Tm), highlight rect (constructPath bbox), and TJ spaced colored options without inverting black body text', async () => {
    // Test 1: RGB colored answer option with Tm matrix
    const rgbStream = [
      'BT /F1 12 Tf',
      '0 0 0 rg 1 0 0 1 50 700 Tm (1. Enzyme cle de la glycolyse :) Tj',
      '0 0 0 rg 1 0 0 1 60 680 Tm (A. Hexokinase) Tj',
      '0 0.5 0 rg 1 0 0 1 60 660 Tm (B. Phosphofructokinase-1) Tj',
      '0 0 0 rg 1 0 0 1 60 640 Tm (C. Pyruvate kinase) Tj',
      'ET',
    ].join('\n');
    const rgbParsed = await extractPdfPagesWithColorsFromBuffer(buildMinimalPdf(rgbStream));
    const rgbResult = extractRgbColoredOptionKeysFromPage({
      pageNumber: 1,
      spans: rgbParsed.pageSpans[0],
    });
    assert.equal(rgbResult.dominantBodyColorHex, '#000000');
    assert.equal(rgbResult.candidates.length, 1);
    assert.deepEqual(rgbResult.candidates[0]?.selectedLetters, ['B']);
    assert.equal(rgbResult.candidates[0]?.accentColorHex, '#008000');
    assert.equal(rgbResult.candidates[0]?.confidence, 'high');

    // Test 2: Yellow highlight rectangle via constructPath bbox
    const hlStream = [
      '1 1 0 rg 55 654 220 18 re f',
      'BT /F1 12 Tf',
      '0 0 0 rg 1 0 0 1 50 700 Tm (1. Coenzyme de la glycolyse :) Tj',
      '0 0 0 rg 1 0 0 1 60 680 Tm (A. FAD) Tj',
      '0 0 0 rg 1 0 0 1 60 660 Tm (B. NAD+) Tj',
      '0 0 0 rg 1 0 0 1 60 640 Tm (C. CoA) Tj',
      'ET',
    ].join('\n');
    const hlParsed = await extractPdfPagesWithColorsFromBuffer(buildMinimalPdf(hlStream));
    const hlResult = extractRgbColoredOptionKeysFromPage({
      pageNumber: 1,
      spans: hlParsed.pageSpans[0],
    });
    assert.equal(hlResult.candidates.length, 1);
    assert.deepEqual(hlResult.candidates[0]?.selectedLetters, ['B']);
    assert.equal(hlResult.candidates[0]?.accentColorHex, '#FFFF00');
    assert.equal(hlResult.candidates[0]?.evidence[0]?.source, 'highlight_rect');
    assert.equal(hlResult.candidates[0]?.confidence, 'high');

    // Test 3: TJ spaced text with long green stem + 1 long red option + 2 short black options
    const tjStream = [
      'BT /F1 12 Tf',
      '0 0.5 0 rg 1 0 0 1 50 700 Tm [(1.) -20 (Question) -20 (sur) -20 (les) -20 (glucides) -20 (et) -20 (enzymes) -20 (importantes) -20 (de) -20 (la) -20 (glycolyse) -20 (cellulaire)] TJ',
      '0 0 0 rg 1 0 0 1 60 675 Tm [(A.) -20 (Hexo)] TJ',
      '1 0 0 rg 1 0 0 1 60 655 Tm [(B.) -20 (Phosphofructokinase-1) -20 (activee) -20 (par) -20 (F2,6BP)] TJ',
      '0 0 0 rg 1 0 0 1 60 635 Tm [(C.) -20 (ATP)] TJ',
      'ET',
    ].join('\n');
    const tjParsed = await extractPdfPagesWithColorsFromBuffer(buildMinimalPdf(tjStream));
    const tjResult = extractRgbColoredOptionKeysFromPage({
      pageNumber: 1,
      spans: tjParsed.pageSpans[0],
    });
    assert.equal(tjResult.dominantBodyColorHex, '#000000');
    assert.equal(tjResult.candidates.length, 1);
    assert.deepEqual(tjResult.candidates[0]?.selectedLetters, ['B']);
    assert.equal(tjResult.candidates[0]?.accentColorHex, '#FF0000');
    assert.equal(tjResult.candidates[0]?.confidence, 'high');
  });

  it('binds untitled QCM tizi trailing grid (p.14) deterministically to its immediately preceding contiguous sub-exam block and leaves ambiguous ties blocked', () => {
    const pageTexts = Array.from({ length: 13 }, (_, idx) => `Page ${idx + 1} questions`);
    // Page 14 has an untitled trailing answer grid matching Q1..Q6
    pageTexts.push(
      [
        'Corrigé type',
        'Q01:A  Q02:B  Q03:C  Q04:A  Q05:D  Q06:E',
      ].join('\n')
    );
    const gridResult = extractTrailingAnswerGridsWithGuards(pageTexts);
    assert.equal(gridResult.entries.length, 6);
    assert.ok((gridResult.gridBlocks?.length ?? 0) >= 1);
    assert.equal(gridResult.gridBlocks?.[0]?.isUntitled, true);

    const makeQ = (
      id: string,
      prefix: string,
      num: number,
      page: number,
      qType: 'QCS' | 'QCM' = 'QCS'
    ) => ({
      id,
      questionType: qType,
      status: 'in_review' as const,
      moduleCode: 'Y2-BIOCHIMIE',
      stem: `Question ${prefix} ${num}`,
      sourceQuestionRef: `QCM tizi classée par cours#${prefix}-Q${num}`,
      sourcePageNumber: page,
      sourceDriveFileId: 'drv-tizi',
      options: ['A', 'B', 'C', 'D', 'E'].map((label) => ({
        label,
        optionText: `Opt ${label}`,
        isCorrect: false,
      })),
    });

    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        // Earlier sub-exam block (pp.1-3)
        ...Array.from({ length: 6 }, (_, i) =>
          makeQ(`emd-${i + 1}`, 'emd-1-2022-medecine', i + 1, i < 3 ? 1 : 2)
        ),
        // Immediately preceding sub-exam block (pp.11-13) right before p.14 grid
        ...Array.from({ length: 6 }, (_, i) =>
          makeQ(`ratt-${i + 1}`, 'rattrapage-2023-medecine', i + 1, i < 3 ? 11 : 13)
        ),
      ],
      rgbCandidates: [],
      gridResult,
    });

    const byId = new Map(reconciled.map((r) => [r.questionId, r]));
    // rattrapage-2023-medecine (pp.11-13) must receive the p.14 grid cleanly
    assert.equal(byId.get('ratt-1')?.category, 'grid_only_high');
    assert.deepEqual(byId.get('ratt-1')?.recommendedLetters, ['A']);
    assert.equal(byId.get('ratt-5')?.category, 'grid_only_high');
    assert.deepEqual(byId.get('ratt-5')?.recommendedLetters, ['D']);
    // Earlier emd-1-2022-medecine block (pp.1-2) must NOT receive p.14's grid!
    assert.notEqual(byId.get('emd-1')?.category, 'grid_only_high');
    assert.notEqual(byId.get('emd-1')?.category, 'official_consensus');

    // Ambiguous tie case: two blocks on the exact same page gap with identical Q1..Q4 range
    const tieGrid = extractTrailingAnswerGridsWithGuards([
      'Page 1',
      'Corrigé type\nQ1:A Q2:B Q3:C Q4:D',
    ]);
    const tieReconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        ...Array.from({ length: 4 }, (_, i) => makeQ(`blkA-${i + 1}`, 'alpha', i + 1, 1)),
        ...Array.from({ length: 4 }, (_, i) => makeQ(`blkB-${i + 1}`, 'beta', i + 1, 1)),
      ],
      rgbCandidates: [],
      gridResult: tieGrid,
    });
    for (const r of tieReconciled) {
      assert.equal(r.category, 'ambiguous_blocked');
    }
  });

  it('prevents cross-chapter multiplication of a single untitled 10-entry grid across overlapping Q1..Q10 chapters', () => {
    const pageTexts = [
      'Glucides',
      'Lipides',
      'Proteines',
      'Corrigé type\nQ01:A Q02:B Q03:C Q04:D Q05:E Q06:A Q07:C Q08:B Q09:D Q10:E',
    ];
    const gridResult = extractTrailingAnswerGridsWithGuards(pageTexts);

    const makeChapterQ = (chapter: string, num: number, page: number) => ({
      id: `${chapter}-${num}`,
      questionType: 'QCS' as const,
      status: 'in_review' as const,
      moduleCode: 'Y2-BIOCHIMIE',
      stem: `Question ${chapter} ${num}`,
      sourceQuestionRef: `Biochimie#${chapter}-Q${num}`,
      sourcePageNumber: page,
      sourceDriveFileId: 'drv-bio',
      options: ['A', 'B', 'C', 'D', 'E'].map((label) => ({
        label,
        optionText: `Opt ${label}`,
        isCorrect: false,
      })),
    });

    // All three chapters share Q1..Q10, and are on pages 1..3 far from any unique single-chapter binding
    // Wait: proteines is immediately before page 4 with pageGap=1, so ONLY proteines (at most 1 block)
    // may ever match — glucides and lipides must NEVER receive proteines' grid!
    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        ...Array.from({ length: 10 }, (_, i) => makeChapterQ('glucides', i + 1, 1)),
        ...Array.from({ length: 10 }, (_, i) => makeChapterQ('lipides', i + 1, 2)),
        ...Array.from({ length: 10 }, (_, i) => makeChapterQ('proteines', i + 1, 3)),
      ],
      rgbCandidates: [],
      gridResult,
    });

    const glucidesApplied = reconciled.filter(
      (r) => r.questionId.startsWith('glucides-') && r.category === 'grid_only_high'
    );
    const lipidesApplied = reconciled.filter(
      (r) => r.questionId.startsWith('lipides-') && r.category === 'grid_only_high'
    );
    const totalApplied = reconciled.filter((r) => r.category === 'grid_only_high');

    assert.equal(glucidesApplied.length, 0, 'Glucides must not receive another chapter grid');
    assert.equal(lipidesApplied.length, 0, 'Lipides must not receive another chapter grid');
    assert.ok(totalApplied.length <= 10, 'One 10-entry grid must never multiply across chapters');
  });

  it('keeps anti-all-A and QCS multi-key guards active on scoped grids', () => {
    // All-A grid without explicit header is rejected
    const allANoHeader = extractTrailingAnswerGridsWithGuards([
      'Page 1',
      'Rattrapage 2023\nQ1:A Q2:A Q3:A Q4:A Q5:A Q6:A',
    ]);
    assert.equal(allANoHeader.entries.length, 0);
    assert.ok(allANoHeader.rejectedBlocks.length >= 1);

    // All-A match even with header word is rejected when prose option lines appear nearby
    const allAWithProse = extractTrailingAnswerGridsWithGuards([
      'Page 1',
      'Corrigé type\nA. Option prose une longue phrase de biochimie\nQ1:A Q2:A Q3:A Q4:A Q5:A Q6:A',
    ]);
    assert.equal(allAWithProse.entries.length, 0);
    assert.ok(allAWithProse.rejectedBlocks.length >= 1);

    // Multi-letter entry on QCS gets flagged typeMismatchMultiKey
    const multiGrid = extractTrailingAnswerGridsWithGuards([
      'Page 1',
      'Corrigé type\nQ1:A,C Q2:B Q3:D Q4:E',
    ]);
    const reconciled = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'qcs-multi',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Q1',
          sourceQuestionRef: 'Bio#single-Q1',
          sourcePageNumber: 1,
          sourceDriveFileId: 'drv-1',
          options: ['A', 'B', 'C', 'D', 'E'].map((label) => ({
            label,
            optionText: label,
            isCorrect: false,
          })),
        },
      ],
      rgbCandidates: [],
      gridResult: multiGrid,
    });
    assert.equal(reconciled[0]?.typeMismatchMultiKey, true);
  });

  it('audits pre-verified in_review keys with exact IDs and safely clears only in_review stale unscoped keys', async () => {
    const conn = await createDatabase(':memory:');
    await runMigrations(conn);

    await conn.db
      .insert(users)
      .values({
        id: 'u-admin',
        username: 'admin-p917',
        email: 'admin-p917@test.local',
        passwordHash: 'h',
        fullName: 'Admin P917',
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
      .insert(questions)
      .values([
        {
          id: 'q-stale-unscoped',
          moduleId: 'm1',
          questionType: 'QCS',
          stem: 'Unscoped grid question',
          sourceQuestionRef: 'Biochimie#glucides-Q1',
          sourcePageNumber: 2,
          explanation: 'Corrigé officiel vérifié automatiquement depuis le PDF (grille p.12). [pdf_grid:p12]',
          status: 'in_review',
          hasOfficialCorrige: true,
        },
        {
          id: 'q-scoped-ok',
          moduleId: 'm1',
          questionType: 'QCS',
          stem: 'Scoped grid question',
          sourceQuestionRef: 'Biochimie#lipides-Q2',
          sourcePageNumber: 4,
          explanation: 'Corrigé officiel vérifié automatiquement depuis le PDF (section « lipides » grille p.12). [pdf_grid:p12]',
          status: 'in_review',
          hasOfficialCorrige: true,
        },
        {
          id: 'q-published-protected',
          moduleId: 'm1',
          questionType: 'QCS',
          stem: 'Published question',
          sourceQuestionRef: 'Biochimie#glucides-Q3',
          sourcePageNumber: 2,
          explanation: 'Corrigé officiel. [pdf_grid:p12]',
          status: 'published',
          hasOfficialCorrige: true,
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'o1', questionId: 'q-stale-unscoped', label: 'A', optionText: 'Opt A', isCorrect: true, sortOrder: 0 },
        { id: 'o2', questionId: 'q-stale-unscoped', label: 'B', optionText: 'Opt B', isCorrect: false, sortOrder: 1 },
        { id: 'o3', questionId: 'q-scoped-ok', label: 'A', optionText: 'Opt A', isCorrect: false, sortOrder: 0 },
        { id: 'o4', questionId: 'q-scoped-ok', label: 'B', optionText: 'Opt B', isCorrect: true, sortOrder: 1 },
        { id: 'o5', questionId: 'q-published-protected', label: 'A', optionText: 'Opt A', isCorrect: true, sortOrder: 0 },
      ])
      .run();

    const svc = new OfficialKeyRecoveryService(conn);
    const audit = await svc.auditPreVerifiedInReviewKeys();
    assert.equal(audit.totalPreVerifiedCount, 2);
    assert.equal(audit.byProvenance.pdfGrid, 2);

    const staleItem = audit.items.find((i) => i.questionId === 'q-stale-unscoped');
    const scopedItem = audit.items.find((i) => i.questionId === 'q-scoped-ok');
    assert.equal(staleItem?.isSuspiciousUnscopedGrid, true);
    assert.deepEqual(staleItem?.correctLabels, ['A']);
    assert.equal(scopedItem?.isSuspiciousUnscopedGrid, false);

    // Attempt to clear both the stale in_review item and the published protected item
    const clearRes = await svc.clearStaleUnscopedInReviewKeys('u-admin', {
      questionIds: ['q-stale-unscoped', 'q-published-protected'],
      reason: 'Phase 9.17 test',
    });
    assert.equal(clearRes.clearedCount, 1);
    assert.equal(clearRes.skippedPublishedCount, 1);
    assert.deepEqual(clearRes.clearedIds, ['q-stale-unscoped']);

    const staleAfter = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-stale-unscoped'))
      .get();
    assert.equal(staleAfter?.hasOfficialCorrige, false);
    assert.ok(staleAfter?.explanation.includes('[answer_key_needs_verification]'));

    const staleOpts = await conn.db
      .select()
      .from(questionOptions)
      .where(eq(questionOptions.questionId, 'q-stale-unscoped'))
      .all();
    assert.equal(staleOpts.every((o) => !o.isCorrect), true);

    const pubAfter = await conn.db
      .select()
      .from(questions)
      .where(eq(questions.id, 'q-published-protected'))
      .get();
    assert.equal(pubAfter?.hasOfficialCorrige, true);
    assert.equal(pubAfter?.status, 'published');

    const logs = await conn.db.select().from(auditLog).all();
    assert.ok(logs.length >= 1);

    await conn.close();
  });

  it('computes mutually exclusive blocked breakdown counts with sharedOverlapCount', () => {
    const counts = computeAutopilotActionCounts(
      {
        reviewQueueCount: 200,
        draftCount: 0,
        inReviewCount: 200,
        inReviewVerifiedCount: 10,
        inReviewVerifiedMissingDiagramCount: 0,
        inReviewNeedsKeyCount: 190,
        inReviewMissingDiagramCount: 0,
        flaggedCount: 0,
        publishedCount: 0,
        publishedOfficialCount: 0,
        publishedSansCorrigeCount: 0,
      },
      {
        typeMismatchItems: [],
        conflictItems: [],
        ambiguousItems: [
          {
            questionId: 'shared-1',
            questionType: 'QCS',
            moduleCode: 'Y2-BIO',
            sourceQuestionRef: 'Tizi#Q1',
            stem: 's',
            category: 'ambiguous_blocked',
            gridLetters: null,
            gridPageNumber: 14,
            gridSnippet: null,
            rgbLetters: null,
            rgbHex: null,
            rgbPageNumber: null,
            driveFileId: 'd1',
            sourceLabel: 'Tizi',
            reason: 'ambig',
          },
          {
            questionId: 'ambig-only',
            questionType: 'QCS',
            moduleCode: 'Y2-BIO',
            sourceQuestionRef: 'Tizi#Q2',
            stem: 's',
            category: 'ambiguous_blocked',
            gridLetters: null,
            gridPageNumber: 14,
            gridSnippet: null,
            rgbLetters: null,
            rgbHex: null,
            rgbPageNumber: null,
            driveFileId: 'd1',
            sourceLabel: 'Tizi',
            reason: 'ambig',
          },
        ],
        scanNoTextItems: [
          {
            questionId: 'shared-1',
            questionType: 'QCS',
            moduleCode: 'Y2-BIO',
            sourceQuestionRef: 'Tizi#Q1',
            stem: 's',
            driveFileId: 'd1',
            driveFileName: 'Tizi.pdf',
            sourcePageNumber: 14,
            reason: 'no_text',
          },
        ],
        missingDiagramCount: 0,
      }
    );

    const b = counts.blockedBreakdown;
    const sum =
      b.typeMismatchCount +
      b.conflictCount +
      b.ambiguousCount +
      b.scanNoTextCount +
      b.missingDiagramCount;
    assert.equal(sum, counts.blockedTotalCount);
    assert.equal(counts.blockedTotalCount, 2);
    assert.equal(b.ambiguousCount, 2);
    assert.equal(b.scanNoTextCount, 0);
    assert.equal(b.sharedOverlapCount, 1);
  });
});
