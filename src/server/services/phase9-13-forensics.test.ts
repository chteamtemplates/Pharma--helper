import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import {
  modules,
  questionOptions,
  questionSourcePages,
  questions,
} from '../db/schema';
import { AuthService } from './auth-service';
import { SourcePageIntegrityService } from './source-page-integrity-service';
import { QcmHygieneService } from './qcm-hygiene-service';
import { detectMissingVisualOrContext } from '../../lib/questionSourceExtractor';
import { hasMissingDiagramMarker } from '../../lib/questionDiagramHelpers';
import {
  classifyPdfAnswerKeyArchaeology,
  classifySourcePageMatch,
  detectAnswerKeyTableInPages,
  detectQcmHygieneIssues,
  reconcileQaAuditSummaryCounts,
  shouldAllowAutoAttachPageMatch,
} from '../../lib/sourcePageIntegrityHelpers';

test('Phase 9.13: source-page verifier catches Biochimie cycle d\'urée vs Génétique Page 6 and blocks auto-attach', () => {
  const geneticsPage6 = `
    9- Les nucléosomes sont constitués d'histones et d'ADN.
    10- Concernant la chromatine : l'hétérochromatine est condensée.
    11- Concernant l'ARNm eucaryote : maturation et épissage.
    12- Concernant les ARN de transfert.
    13- La réplication de l'ADN est semi-conservative.
    14- Concernant les ADN polymérases.
    15- La réplication procaryote débute à l'origine OriC.
  `;

  const biochTruePage = `
    26- Le cycle d'urée :
    A. Se déroule exclusivement dans la mitochondrie hépatique.
    B. Consomme de l'ATP et du carbamyl phosphate.
    C. Fait intervenir l'ornithine et la citrulline.
    D. Permet d'éliminer l'ammoniac toxique sous forme d'urée.
  `;

  const mismatch = classifySourcePageMatch({
    stem: "Le cycle d'urée :",
    options: [
      { optionText: 'Se déroule exclusivement dans le cytosol' },
      { optionText: 'Utilise le carbamyl phosphate' },
      { optionText: 'Produit de la citrulline' },
      { optionText: "Élimine l'ammoniac" },
    ],
    moduleCode: 'Y2-BIOCHIMIE',
    moduleTitleFr: 'Biochimie',
    sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#les-acides-amines-peptid-Q26',
    attachedPageNumber: 6,
    attachedPageText: geneticsPage6,
    allPageTexts: ['Intro', 'p2', 'p3', 'p4', 'p5', geneticsPage6, biochTruePage],
  });

  assert.equal(mismatch.verdict, 'confirmed_mismatch');
  assert.equal(mismatch.crossDomainConflict, true);
  assert.equal(mismatch.suggestedPageNumber, 7);

  // Auto-attach MUST block when only wrong Genetics page exists
  const blocked = shouldAllowAutoAttachPageMatch({
    pageTexts: [geneticsPage6],
    stem: "Le cycle d'urée :",
    options: [
      { optionText: 'Se déroule dans la mitochondrie' },
      { optionText: 'Utilise le carbamyl phosphate' },
      { optionText: 'Produit de la citrulline' },
    ],
    moduleCode: 'Y2-BIOCHIMIE',
    moduleTitleFr: 'Biochimie',
    preferredPage: 1,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.crossDomainConflict, true);

  // Auto-attach MUST allow when the real Biochimie page is present
  const allowed = shouldAllowAutoAttachPageMatch({
    pageTexts: [geneticsPage6, biochTruePage],
    stem: "Le cycle d'urée :",
    options: [
      { optionText: 'Se déroule dans la mitochondrie' },
      { optionText: 'Utilise le carbamyl phosphate' },
      { optionText: 'Produit de la citrulline' },
    ],
    moduleCode: 'Y2-BIOCHIMIE',
    moduleTitleFr: 'Biochimie',
    preferredPage: 1,
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.pageNumber, 2);
});

test('Phase 9.13: ci-dessous false-positive fix keeps explicit visual stems and QROCs strictly flagged', () => {
  // 1. Self-contained MCQ "Parmi les molécules ci-dessous lesquelles..." -> NOT flagged
  const pkMcq = detectMissingVisualOrContext(
    'Parmi les molécules ci-dessous lesquelles sont des activateurs de la Pyruvate Kinase musculaire ou hépatique?',
    ['ATP', 'Fructose 1,6-bisphosphate', 'Alanine', 'Acétyl-CoA', 'AMP'],
    { hasImage: false, questionType: 'QCM' },
    'QCM'
  );
  assert.equal(pkMcq.missing, false);

  // 2. Explicit visual stem "A propos du schéma : CE SUCRE" -> STILL flagged
  const sugarSchema = detectMissingVisualOrContext(
    'A propos du schéma : CE SUCRE',
    ['Glucose', 'Fructose', 'Galactose', 'Mannose'],
    { hasImage: false, questionType: 'QCS' },
    'QCS'
  );
  assert.equal(sugarSchema.missing, true);

  // 3. Explicit curve reference "Sur la courbe ci-dessous, quelle valeur ?" -> STILL flagged
  const curveQ = detectMissingVisualOrContext(
    'Sur la courbe ci-dessous, quelle valeur correspond au Km ?',
    ['0.1 mM', '0.5 mM', '1.0 mM', '2.0 mM'],
    { hasImage: false, questionType: 'QCS' },
    'QCS'
  );
  assert.equal(curveQ.missing, true);

  // 4. QROC naked stem "Nommer ces acides gras" -> STILL flagged
  const qrocNaked = detectMissingVisualOrContext(
    'Nommer ces acides gras',
    [],
    { hasImage: false, questionType: 'QROC' },
    'QROC'
  );
  assert.equal(qrocNaked.missing, true);
});

test('Phase 9.13: answer-key archaeology parses trailing key tables, styled cues, and wrong-file mappings', () => {
  const tableScan = detectAnswerKeyTableInPages([
    '1. Question de biochimie\nA. Option 1\nB. Option 2',
    'Corrigé type\n1: A, C\n2: B\n3: D, E\nQ4: A',
  ]);
  assert.equal(tableScan.found, true);
  assert.deepEqual(tableScan.pageNumbers, [2]);
  assert.equal(tableScan.pairs.length, 4);

  const styledRes = classifyPdfAnswerKeyArchaeology({
    sourceLabel: 'QCM et QCS corrigés en Biochimie (1)',
    fileName: 'QCM et QCS corrigés en Biochimie (1).pdf',
    moduleCode: 'Y2-BIOCHIMIE',
    pageTexts: ['1. Glycolyse : glucose transformé en pyruvate, ATP, fructose, enzyme.'],
    hasBoldStyledOptions: true,
    hasColoredOptionTokens: true,
    hasHighlightAnnotations: false,
    hasUnderlinedOrVectorTicks: false,
  });
  assert.equal(styledRes.classification, 'has_styled_in_text_keys');
  assert.ok(styledRes.styledSignals.includes('bold_font_options'));
  assert.ok(styledRes.styledSignals.includes('rgb_color_options'));

  const wrongFileRes = classifyPdfAnswerKeyArchaeology({
    sourceLabel: 'QCM Biochimie corrigés',
    fileName: 'bioch.pdf',
    moduleCode: 'Y2-BIOCHIMIE',
    pageTexts: [
      'Les nucléosomes, la chromatine, les histones, ARNm, ADN polymérases, réplication procaryote, transcription, traduction, codon, intron.',
    ],
    hasBoldStyledOptions: false,
    hasColoredOptionTokens: false,
    hasHighlightAnnotations: false,
    hasUnderlinedOrVectorTicks: false,
  });
  assert.equal(wrongFileRes.classification, 'wrong_file_mapping');
});

test('Phase 9.13: audit banner sum reconciliation always equals batchTotal (fixes 11 / 15 gap)', () => {
  const results = [
    ...Array.from({ length: 11 }, (_, i) => ({
      questionId: `m-${i}`,
      qaAudit: { status: 'missing_key' },
    })),
    { questionId: 'mt-1', qaAudit: { status: 'merged_or_truncated' } },
    { questionId: 'mt-2', qaAudit: { status: 'merged_or_truncated' } },
    { questionId: 'err-1', qaAudit: null, error: 'Timeout' },
    { questionId: 'err-2', qaAudit: null, error: 'Malformed JSON' },
  ];
  const summary = reconcileQaAuditSummaryCounts({
    results,
    auditedCount: 13,
    failedCount: 2,
    skippedCount: 0,
  });
  assert.equal(summary.batchTotal, 15);
  assert.equal(summary.missingKey, 11);
  assert.equal(summary.merged, 2);
  assert.equal(summary.failedOrSkipped, 2);
  assert.equal(summary.displayedSum, 15);
});

test('Phase 9.13: QCM hygiene detects duplicates, external medecine provenance, singular QCS candidates, and safe OCR typos', () => {
  const report = detectQcmHygieneIssues([
    {
      id: 'q-pk-med',
      questionType: 'QCM',
      status: 'in_review',
      moduleCode: 'Y2-BIOCHIMIE',
      stem: 'Parmi les molécules ci-dessous lesquelles sont des activateurs de la Pyruvate Kinase musculaire ou hépatique?',
      sourceQuestionRef: 'QCM tizi classés par cours#rattrapage-2022-medecine-Q1',
      hasCorrectOption: false,
      verifiedBy: null,
      options: [
        { label: 'A', optionText: 'ATP', isCorrect: false },
        { label: 'B', optionText: 'Fructose 1,6-P', isCorrect: false },
        { label: 'C', optionText: 'Alanine', isCorrect: false },
      ],
    },
    {
      id: 'q-pk-bioch',
      questionType: 'QCM',
      status: 'in_review',
      moduleCode: 'Y2-BIOCHIMIE',
      stem: 'Lesquelles de ces molécules sont des activateurs de la pyruvate kinase de la glycolyse :',
      sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#les-glucides-qcm-Q20',
      hasCorrectOption: false,
      verifiedBy: null,
      options: [
        { label: 'A', optionText: 'ATP', isCorrect: false },
        { label: 'B', optionText: 'Fructose 1,6-P', isCorrect: false },
        { label: 'C', optionText: 'Alanine', isCorrect: false },
      ],
    },
    {
      id: 'q-aa-1',
      questionType: 'QCM',
      status: 'in_review',
      moduleCode: 'Y2-BIOCHIMIE',
      stem: "Lequel parmi ces acides aminés n'est pas dis essentiel :",
      sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#les-acides-amines-peptid-Q1',
      hasCorrectOption: false,
      verifiedBy: null,
      options: [
        { label: 'A', optionText: 'Alanine', isCorrect: false },
        { label: 'B', optionText: 'Valine', isCorrect: false },
        { label: 'C', optionText: 'Leucine', isCorrect: false },
      ],
    },
  ]);

  assert.equal(report.externalFacultyItems.length, 1);
  assert.equal(report.externalFacultyItems[0].provenanceTag, 'medicine_external');

  assert.equal(report.duplicateGroups.length, 1);
  assert.equal(report.duplicateGroups[0].items.length, 2);

  assert.equal(report.qcmToQcsCandidates.length, 1);
  assert.equal(report.qcmToQcsCandidates[0].id, 'q-aa-1');

  assert.equal(report.ocrTypoSuggestions.length, 1);
  assert.equal(
    report.ocrTypoSuggestions[0].suggestedStem,
    "Lequel parmi ces acides aminés n'est pas dit essentiel :"
  );
});

test('Phase 9.13 DB integration: auditSourcePages + safe detach_mismatches + QcmHygieneService apply', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    const auth = new AuthService(conn.db);
    const admin = await auth.claimInitialAdmin({
      username: 'admin913',
      fullName: 'Admin 913',
      password: 'Password123!@#',
    });

    const nowIso = new Date().toISOString();
    await conn.db
      .insert(modules)
      .values({
        id: 'mod-bio-913',
        code: 'Y2-BIOCHIMIE',
        studyYear: 2,
        semester: 1,
        titleFr: 'Biochimie',
        titleAr: 'الكيمياء الحيوية',
        isActive: true,
      })
      .run();

    await conn.db
      .insert(questionSourcePages)
      .values({
        id: 'qsp-gen-p6',
        driveFileId: 'drive-pdf-913',
        pageNumber: 6,
        imageDataUrl: 'data:image/webp;base64,AAAA',
        mimeType: 'image/webp',
        width: 800,
        height: 1100,
        createdAt: nowIso,
      })
      .run();

    await conn.db
      .insert(questions)
      .values([
        {
          id: 'q26-bioch',
          moduleId: 'mod-bio-913',
          questionType: 'QCM',
          status: 'in_review',
          stem: "Le cycle d'urée :",
          explanation: '[NEEDS_VERIFICATION]',
          sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#les-acides-amines-peptid-Q26',
          sourcePageImageId: 'qsp-gen-p6',
          sourceDriveFileId: 'drive-pdf-913',
          sourcePageNumber: 6,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'qroc-naked-wrong',
          moduleId: 'mod-bio-913',
          questionType: 'QROC',
          status: 'published',
          stem: 'Nommer ces acides gras',
          explanation: '',
          sourceQuestionRef: 'TD Lipides#Q1',
          sourcePageImageId: 'qsp-gen-p6',
          sourceDriveFileId: 'drive-pdf-913',
          sourcePageNumber: 6,
          hasOfficialCorrige: false,
          createdAt: nowIso,
          updatedAt: nowIso,
        },
        {
          id: 'q-aa-hygiene',
          moduleId: 'mod-bio-913',
          questionType: 'QCM',
          status: 'in_review',
          stem: "Lequel parmi ces acides aminés n'est pas dis essentiel :",
          explanation: '',
          sourceQuestionRef: 'QCM et QCS corrigés en Biochimie (1)#Q1',
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ])
      .run();

    await conn.db
      .insert(questionOptions)
      .values([
        { id: 'o1', questionId: 'q26-bioch', label: 'A', optionText: 'Mitochondrie', isCorrect: false, sortOrder: 0 },
        { id: 'o2', questionId: 'q26-bioch', label: 'B', optionText: 'Citrulline', isCorrect: false, sortOrder: 1 },
        { id: 'o3', questionId: 'q26-bioch', label: 'C', optionText: 'Ornithine', isCorrect: false, sortOrder: 2 },
        { id: 'o4', questionId: 'q26-bioch', label: 'D', optionText: 'Ammoniac', isCorrect: false, sortOrder: 3 },
      ])
      .run();

    const integrity = new SourcePageIntegrityService(conn);
    const report = await integrity.auditSourcePages({
      pageTextsByDriveFileId: {
        'drive-pdf-913': [
          'p1',
          'p2',
          'p3',
          'p4',
          'p5',
          '9- Les nucléosomes. 10- Concernant la chromatine. 11- ARNm. 13- Réplication ADN polymérases procaryote.',
        ],
      },
    });
    assert.equal(report.scannedAttachedCount, 2);
    assert.equal(report.countsByVerdict.confirmed_mismatch, 2);

    const rem = await integrity.remediateSourcePages(admin.id, {
      mode: 'detach_mismatches',
      confirmedMismatchIds: ['q26-bioch', 'qroc-naked-wrong'],
    });
    assert.equal(rem.detachedCount, 2);
    assert.equal(rem.keptCleanSelfContainedCount, 1);
    assert.equal(rem.reQuarantinedCount, 1);

    const q26After = await conn.db.select().from(questions).where(eq(questions.id, 'q26-bioch')).get();
    assert.equal(q26After?.sourcePageImageId, null);
    assert.equal(hasMissingDiagramMarker(q26After?.explanation), false);

    const qrocAfter = await conn.db.select().from(questions).where(eq(questions.id, 'qroc-naked-wrong')).get();
    assert.equal(qrocAfter?.sourcePageImageId, null);
    assert.equal(qrocAfter?.status, 'in_review');
    assert.equal(hasMissingDiagramMarker(qrocAfter?.explanation), true);

    const hygiene = new QcmHygieneService(conn);
    const hReport = await hygiene.scanQcmHygiene();
    assert.equal(hReport.qcmToQcsCandidates.length, 1);
    assert.equal(hReport.ocrTypoSuggestions.length, 1);

    const applied = await hygiene.applyHygieneFixes(admin.id, {
      retypeToQcsIds: ['q-aa-hygiene'],
      applyTypoFixIds: ['q-aa-hygiene'],
    });
    assert.equal(applied.retypedCount, 1);
    assert.equal(applied.typoFixedCount, 1);

    const qAaAfter = await conn.db.select().from(questions).where(eq(questions.id, 'q-aa-hygiene')).get();
    assert.equal(qAaAfter?.questionType, 'QCS');
    assert.equal(qAaAfter?.status, 'in_review');
    assert.equal(qAaAfter?.stem, "Lequel parmi ces acides aminés n'est pas dit essentiel :");
  } finally {
    await conn.close();
  }
});
