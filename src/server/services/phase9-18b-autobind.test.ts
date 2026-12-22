import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  extractTrailingAnswerGridsWithGuards,
  reconcileRecoveredKeysForQuestions,
  suggestSectionsForUnmappedGridBlocks,
} from '../../lib/officialKeyRecoveryHelpers';

describe('Phase 9.18b — Grid parser hardening & backward-scan auto-suggester', () => {
  it('parses contiguous multi-letter A-E pairs (p.14) and skips slash/out-of-range variants (p.83)', () => {
    const pages = [
      // Page 1: p.14-style CT block
      [
        'CT',
        '01-AB 02-BC 03-BCD 04-A 05-A 06-B 07-A 08-C',
        '21-BDE 22-CDE 23-ACE/AC/E 24-ABCDE/ABCD/E',
      ].join('\n'),
      // Page 2: p.83-style mixed block
      [
        '04- ADE 05- BD',
        '06-A 07-C 08-D 09-E',
        '28- ACE/AC/E 29- ADE 30-BCD/BC/E 31-A-E-G-H-J',
        '11- A-B-G-K-N',
      ].join('\n'),
    ];

    const res = extractTrailingAnswerGridsWithGuards(pages);
    const blocks = res.gridBlocks ?? [];
    assert.equal(blocks.length, 2);

    const b1 = blocks[0];
    const b1Map = new Map((b1.entries ?? []).map((e) => [e.questionNumber, e.letters.join(',')]));
    assert.equal(b1Map.get('1'), 'A,B');
    assert.equal(b1Map.get('2'), 'B,C');
    assert.equal(b1Map.get('3'), 'B,C,D');
    assert.equal(b1Map.get('4'), 'A');
    assert.equal(b1Map.get('21'), 'B,D,E');
    assert.equal(b1Map.get('22'), 'C,D,E');
    assert.equal(b1Map.has('23'), false, 'slash-variant 23-ACE/AC/E must be skipped');
    assert.equal(b1Map.has('24'), false, 'slash-variant 24-ABCDE/ABCD/E must be skipped');
    assert.equal(b1.skippedEntriesCount, 2);

    const b2 = blocks[1];
    const b2Map = new Map((b2.entries ?? []).map((e) => [e.questionNumber, e.letters.join(',')]));
    assert.equal(b2Map.get('4'), 'A,D,E');
    assert.equal(b2Map.get('5'), 'B,D');
    assert.equal(b2Map.get('29'), 'A,D,E');
    assert.equal(b2Map.has('28'), false, '28- ACE/AC/E must be skipped');
    assert.equal(b2Map.has('30'), false, '30-BCD/BC/E must be skipped');
    assert.equal(b2Map.has('31'), false, '31-A-E-G-H-J must be skipped');
    assert.equal(b2Map.has('11'), false, '11- A-B-G-K-N must be skipped');
    assert.equal(b2.skippedEntriesCount, 4);
  });

  it('detects p.15 continuation (Q49-Q54) inheriting exact same section as p.14 (Q4-Q48)', () => {
    const pages = [
      'EMD 1 2022 Médecine\n1- Question glucides\n2- Autre question',
      'CT\n45-A 46-B 47-C 48-D',
      '49-A 50-B 51-C 52-D 53-E 54-A\n55-A-B-D-E-H-K-N-P-Q-R · Why ?',
    ];

    const res = extractTrailingAnswerGridsWithGuards(pages);
    const blocks = res.gridBlocks ?? [];
    assert.equal(blocks.length, 2);
    const p2Block = blocks[0];
    const p3Block = blocks[1];
    assert.equal(p3Block.skippedEntriesCount, 1, '55-A-B-D-E-H-K-N-P-Q-R must be skipped');

    const suggestions = suggestSectionsForUnmappedGridBlocks({
      gridBlocks: blocks,
      pageTexts: pages,
      candidateSections: [
        {
          slug: 'emd-1-2022-medecine',
          label: 'emd-1-2022-medecine',
          questionCount: 54,
          minPage: 1,
          maxPage: 2,
          minQ: 1,
          maxQ: 54,
        },
        {
          slug: 'les-acides-amines',
          label: 'les-acides-amines',
          questionCount: 20,
          minPage: 4,
          maxPage: 6,
          minQ: 1,
          maxQ: 20,
        },
      ],
    });

    const s2 = suggestions.get(p2Block.blockId);
    const s3 = suggestions.get(p3Block.blockId);
    assert.equal(s2?.suggestedSectionSlug, 'emd-1-2022-medecine');
    assert.equal(s2?.suggestionConfidence, 'high');
    assert.equal(s3?.suggestedSectionSlug, 'emd-1-2022-medecine');
    assert.equal(s3?.suggestionConfidence, 'high');
    assert.equal(s3?.isContinuationOfPage, 2);
  });

  it('strictly ignores trap headings printed BELOW CT blocks (p.35 and p.47 patterns)', () => {
    const pages = [
      // Page 1: real preceding course heading
      'Enzymologie clinique\n1- Question enzyme',
      // Page 2: p.35-like trap (below CT says Rattrapage 2020 Médecine)
      [
        'CT',
        '02-A 03-B 04-C 05-D 06-E',
        'QCM Without CT · Rattrapage 2020 Médecine',
      ].join('\n'),
      // Page 3: p.47-like trap (real preceding heading is Les lipides; below CT says Les acides aminés)
      [
        'Les lipides structuraux',
        'CT',
        '03-A 04-B 05-C 06-D 07-E',
        '11- A-B-G-K-N',
        '11- Correction : Les acides aminés :',
      ].join('\n'),
    ];

    const gridRes = extractTrailingAnswerGridsWithGuards(pages);
    const trapBlocks = gridRes.gridBlocks ?? [];
    assert.equal(trapBlocks.length, 2);

    const candidateSections = [
      {
        slug: 'enzymologie',
        label: 'enzymologie',
        questionCount: 10,
        minPage: 1,
        maxPage: 1,
        minQ: 1,
        maxQ: 10,
      },
      {
        slug: 'rattrapage-2020-medecine',
        label: 'rattrapage-2020-medecine',
        questionCount: 10,
        minPage: 5,
        maxPage: 6,
        minQ: 1,
        maxQ: 10,
      },
      {
        slug: 'les-lipides',
        label: 'les-lipides',
        questionCount: 10,
        minPage: 3,
        maxPage: 3,
        minQ: 1,
        maxQ: 10,
      },
      {
        slug: 'les-acides-amines',
        label: 'les-acides-amines',
        questionCount: 10,
        minPage: 7,
        maxPage: 8,
        minQ: 1,
        maxQ: 10,
      },
    ];

    const suggestions = suggestSectionsForUnmappedGridBlocks({
      gridBlocks: trapBlocks,
      pageTexts: pages,
      candidateSections,
    });

    const p2Sug = suggestions.get(trapBlocks[0].blockId);
    const p3Sug = suggestions.get(trapBlocks[1].blockId);
    assert.notEqual(
      p2Sug?.suggestedSectionSlug,
      'rattrapage-2020-medecine',
      'Heading below CT on p.35 pattern must NEVER be chosen'
    );
    assert.equal(p2Sug?.suggestedSectionSlug, 'enzymologie');
    assert.notEqual(
      p3Sug?.suggestedSectionSlug,
      'les-acides-amines',
      'Heading below CT on p.47 pattern must NEVER be chosen'
    );
    assert.equal(p3Sug?.suggestedSectionSlug, 'les-lipides');

    // Also verify reconcileRecoveredKeysForQuestions never binds via surroundingTextBelow
    const matched = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'q-trap-1',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question rattrapage',
          sourceQuestionRef: 'QCM tizi#rattrapage-2020-medecine-Q2',
          sourcePageNumber: 5,
          sourceDriveFileId: 'drive-tizi',
          options: [
            { label: 'A', optionText: 'Opt A', isCorrect: false },
            { label: 'B', optionText: 'Opt B', isCorrect: false },
          ],
        },
        {
          id: 'q-trap-2',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question acides amines',
          sourceQuestionRef: 'QCM tizi#les-acides-amines-Q3',
          sourcePageNumber: 7,
          sourceDriveFileId: 'drive-tizi',
          options: [
            { label: 'A', optionText: 'Opt A', isCorrect: false },
            { label: 'B', optionText: 'Opt B', isCorrect: false },
          ],
        },
      ],
      rgbCandidates: [],
      gridResult: gridRes,
    });
    assert.equal(matched[0].gridLetters, null, 'Trap heading below CT must not bind Q2 to rattrapage-2020');
    assert.equal(matched[1].gridLetters, null, 'Trap heading below CT must not bind Q3 to les-acides-amines');
  });

  it('flags QCS receiving multi-letter QCM tizi keys as typeMismatchMultiKey', () => {
    const pages = ['CT\n01-AB 02-BC 03-BCD'];
    const gridRes = extractTrailingAnswerGridsWithGuards(pages);
    const matched = reconcileRecoveredKeysForQuestions({
      questions: [
        {
          id: 'qcs-multi',
          questionType: 'QCS',
          status: 'in_review',
          moduleCode: 'Y2-BIOCHIMIE',
          stem: 'Question QCS mal typée',
          sourceQuestionRef: 'QCM tizi#glucides-Q1',
          sourcePageNumber: 1,
          sourceDriveFileId: 'drive-tizi',
          options: [
            { label: 'A', optionText: 'Alpha', isCorrect: false },
            { label: 'B', optionText: 'Beta', isCorrect: false },
            { label: 'C', optionText: 'Gamma', isCorrect: false },
          ],
        },
      ],
      rgbCandidates: [],
      gridResult: gridRes,
    });
    assert.deepEqual(matched[0].recommendedLetters, ['A', 'B']);
    assert.equal(matched[0].typeMismatchMultiKey, true);
  });

  it('keeps Biochimie p.58 comma-separated multi-letter keys intact with Arabic text below', () => {
    const pages = [
      'Métabolisme des glucides\n49',
      [
        '49',
        'Q01:B · Q02:C · Q03:E',
        'Q04:A,C,D · Q05:B,E · Q06:A,B',
        'Q07:A · Q08:D · Q09:C · Q10:E',
        'بالتوفيق للجميع',
      ].join('\n'),
    ];
    const gridRes = extractTrailingAnswerGridsWithGuards(pages);
    const bioBlocks = gridRes.gridBlocks ?? [];
    assert.equal(bioBlocks.length, 1);
    const map = new Map(
      (bioBlocks[0].entries ?? []).map((e) => [e.questionNumber, e.letters.join(',')])
    );
    assert.equal(map.get('4'), 'A,C,D');
    assert.equal(map.get('5'), 'B,E');
    assert.equal(map.get('6'), 'A,B');
    assert.equal(map.get('10'), 'E');
    assert.equal(bioBlocks[0].entryCount, 10);
  });
});
