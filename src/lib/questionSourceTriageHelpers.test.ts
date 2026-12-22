import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildQuestionSourceTriageSummary,
  classifyQuestionSourceHeuristics,
  decideAutoTriageOutcome,
  detectSuspectedExternalPaces,
  enrichQuestionSourceCandidate,
  filterQuestionSourceItems,
  type QuestionSourceRawCandidate,
} from './questionSourceTriageHelpers';

function makeCandidate(overrides: Partial<QuestionSourceRawCandidate> = {}): QuestionSourceRawCandidate {
  return {
    scanId: 'dscan-80f2cb58-827',
    driveFileId: 'drive-file-1',
    name: 'EMD 1 Botanique 2023.pdf',
    mimeType: 'application/pdf',
    pathText: '2eme annee/Promo 2023-2024/Botanique/Examens/EMD 1 Botanique 2023.pdf',
    promoLabel: 'Promo 2023/2024',
    moduleLabel: 'Botanique',
    resourceCategory: 'exam',
    detectedSemester: 1,
    fileSizeBytes: 120_000,
    webViewLink: 'https://drive.google.com/file/d/drive-file-1/view',
    inspectionStatus: 'inspected',
    inspectionNote: '',
    extractedSummary: 'Examen de Botanique pharmaceutique avec corrigé type QCM 1-20.',
    extractedQuestionsCount: 20,
    hasCorrectionCue: true,
    isStagingExerciseResource: false,
    stagingExerciseTitleFr: null,
    stagingExerciseNote: null,
    stagingModuleCode: 'Y2-BOTANIQUE',
    savedTriageStatus: null,
    savedTargetModuleCode: null,
    savedNotes: null,
    triageUpdatedBy: null,
    triageUpdatedAt: null,
    ...overrides,
  };
}

test('detectSuspectedExternalPaces catches PACES/Tutorat/Concours France without false positives on Algerian exams', () => {
  const pacesHit = detectSuspectedExternalPaces({
    name: 'QCM Bioch - Tutorat Santé Lyon.pdf',
    pathText: '2eme annee/Biochimie/Extra/PACES',
    extractedSummary: 'Poly du tutorat PACES UE1 concours médecine France.',
  });
  assert.equal(pacesHit.suspectedExternalPaces, true);
  assert.ok(pacesHit.matches.includes('PACES'));
  assert.ok(pacesHit.matches.includes('Tutorat'));

  const algerianExam = detectSuspectedExternalPaces({
    name: 'EMD 2 Chimie Minérale Annaba 2024.pdf',
    pathText: '2eme annee/Promo 2024-2025/Chimie Minérale/Examens',
    extractedSummary: 'Université Badji Mokhtar Annaba · Faculté de Médecine · Département de Pharmacie.',
  });
  assert.equal(algerianExam.suspectedExternalPaces, false);
  assert.deepEqual(algerianExam.matches, []);
});

test('classifyQuestionSourceHeuristics flags PACES, scanned OCR, and cours/lecture false positives accurately', () => {
  const coursFalsePositive = classifyQuestionSourceHeuristics({
    name: 'Cours 4 Lipides.pdf',
    pathText: '2eme annee/Biochimie/Cours 4 Lipides.pdf',
    extractedSummary: '1. Classification des lipides 2. Acides gras essentiels',
    resourceCategory: 'cours',
    inspectionStatus: 'inspected',
    extractedQuestionsCount: 8,
    hasCorrectionCue: false,
  });
  assert.equal(coursFalsePositive.likelyLectureFalsePositive, true);
  assert.equal(coursFalsePositive.suggestedTriageStatus, 'excluded_lecture_false_positive');

  const lectureFalsePositive = classifyQuestionSourceHeuristics({
    name: 'Lecture 2.pdf',
    pathText: '2eme annee/Biophysique/Lecture 2.pdf',
    extractedSummary: 'Dosimetry lecture outline',
    resourceCategory: 'lecture',
    inspectionStatus: 'inspected',
    extractedQuestionsCount: 4,
    hasCorrectionCue: false,
  });
  assert.equal(lectureFalsePositive.likelyLectureFalsePositive, true);

  const scannedExam = classifyQuestionSourceHeuristics({
    name: 'Emd Botanique de deuxième semestre',
    pathText: '2eme annee/Botanique/Emd Botanique de deuxième semestre',
    extractedSummary: '',
    resourceCategory: 'exam',
    inspectionStatus: 'scanned_pdf_review',
    extractedQuestionsCount: 0,
    hasCorrectionCue: false,
  });
  assert.equal(scannedExam.needsOcr, true);
  assert.equal(scannedExam.suggestedTriageStatus, 'needs_ocr');
});

test('enrichQuestionSourceCandidate preserves heuristics while respecting saved triage decisions', () => {
  const unsavedPaces = enrichQuestionSourceCandidate(
    makeCandidate({
      driveFileId: 'paces-1',
      name: 'Annales PACES Paris.pdf',
      extractedSummary: 'Annales de Paris PACES QCM',
      savedTriageStatus: null,
    })
  );
  assert.equal(unsavedPaces.suspectedExternalPaces, true);
  assert.equal(unsavedPaces.suggestedTriageStatus, 'excluded_external_paces');
  assert.equal(unsavedPaces.triageStatus, 'pending_triage');
  assert.equal(unsavedPaces.hasSavedTriageDecision, false);

  const overridden = enrichQuestionSourceCandidate(
    makeCandidate({
      driveFileId: 'paces-2',
      name: 'Annales PACES Paris.pdf',
      extractedSummary: 'Annales de Paris PACES QCM',
      savedTriageStatus: 'approved_for_extraction',
      savedTargetModuleCode: 'Y2-BIOCHIMIE',
      savedNotes: 'Validé manuellement',
    })
  );
  assert.equal(overridden.suspectedExternalPaces, true);
  assert.equal(overridden.triageStatus, 'approved_for_extraction');
  assert.equal(overridden.hasSavedTriageDecision, true);
  assert.equal(overridden.targetModuleCode, 'Y2-BIOCHIMIE');
  assert.equal(overridden.notes, 'Validé manuellement');
});

test('buildQuestionSourceTriageSummary and filterQuestionSourceItems aggregate KPIs and filter deterministically', () => {
  const items = [
    enrichQuestionSourceCandidate(
      makeCandidate({
        driveFileId: 'f1',
        name: 'EMD 1 Botanique.pdf',
        moduleLabel: 'Botanique',
        promoLabel: 'Promo 2023/2024',
        extractedQuestionsCount: 300,
        hasCorrectionCue: true,
        savedTriageStatus: 'approved_for_extraction',
      })
    ),
    enrichQuestionSourceCandidate(
      makeCandidate({
        driveFileId: 'f2',
        name: 'Cours PACES Tutorat.pdf',
        moduleLabel: 'Biochimie',
        promoLabel: 'Promo 2024/2025',
        resourceCategory: 'cours',
        extractedQuestionsCount: 200,
        hasCorrectionCue: false,
      })
    ),
    enrichQuestionSourceCandidate(
      makeCandidate({
        driveFileId: 'f3',
        name: 'TD 1 Scanned.pdf',
        moduleLabel: 'Biophysique',
        promoLabel: 'Promo 2024/2025',
        resourceCategory: 'td',
        inspectionStatus: 'scanned_pdf_review',
        extractedQuestionsCount: 76,
        hasCorrectionCue: false,
        isStagingExerciseResource: true,
      })
    ),
  ];

  const summary = buildQuestionSourceTriageSummary({
    scanId: 'dscan-80f2cb58-827',
    scanRootFolderName: '2ème Année Pharmacie',
    studyYear: 2,
    items,
  });

  assert.equal(summary.totalCandidateFiles, 3);
  assert.equal(summary.totalDetectedQuestions, 576);
  assert.equal(summary.approvedDetectedQuestionsCount, 300);
  assert.equal(summary.filesWithCorrectionCue, 1);
  assert.equal(summary.scannedNeedsOcrCount, 1);
  assert.equal(summary.suspectedExternalPacesCount, 1);
  assert.equal(summary.likelyLectureFalsePositiveCount, 1);
  assert.equal(summary.stagingExerciseResourcesCount, 1);
  assert.equal(summary.triageCounts.approved_for_extraction, 1);
  assert.equal(summary.triageCounts.pending_triage, 2);
  assert.deepEqual(summary.availableModules, ['Biochimie', 'Biophysique', 'Botanique']);
  assert.deepEqual(summary.availablePromos, ['Promo 2023/2024', 'Promo 2024/2025']);

  assert.equal(filterQuestionSourceItems(items, { cue: 'suspected_paces' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { cue: 'needs_ocr' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { cue: 'has_correction_cue' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { cue: 'lecture_false_positive' }).length, 1);
  assert.equal(
    filterQuestionSourceItems(items, { triageStatus: 'approved_for_extraction' }).length,
    1
  );
  assert.equal(filterQuestionSourceItems(items, { module: 'Biophysique' }).length, 1);
  assert.equal(filterQuestionSourceItems(items, { search: 'scanned' }).length, 1);
});

test('decideAutoTriageOutcome applies all 6 deterministic rules in strict priority order', () => {
  // 1. PACES overrides everything else
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: true,
      inspectionStatus: 'scanned_pdf_review',
      extractedQuestionsCount: 40,
      resourceCategory: 'exam',
      hasCorrectionCue: true,
    }),
    { triageStatus: 'excluded_external_paces', note: 'auto_triage_paces' }
  );

  // 2. Scanned PDF -> needs_ocr
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: false,
      inspectionStatus: 'scanned_pdf_review',
      extractedQuestionsCount: 0,
      resourceCategory: 'exam',
      hasCorrectionCue: false,
    }),
    { triageStatus: 'needs_ocr', note: 'auto_triage_scanned_pdf' }
  );

  // 3. Zero detections -> excluded_lecture_false_positive
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: false,
      inspectionStatus: 'inspected',
      extractedQuestionsCount: 0,
      resourceCategory: 'exam',
      hasCorrectionCue: true,
    }),
    { triageStatus: 'excluded_lecture_false_positive', note: 'auto_triage_zero_detections' }
  );

  // 4. Lecture/cours without correction cue -> excluded_lecture_false_positive
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: false,
      inspectionStatus: 'inspected',
      extractedQuestionsCount: 8,
      resourceCategory: 'cours',
      hasCorrectionCue: false,
    }),
    { triageStatus: 'excluded_lecture_false_positive', note: 'auto_triage_lecture_false_positive' }
  );
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: false,
      inspectionStatus: 'inspected',
      extractedQuestionsCount: 5,
      resourceCategory: 'lecture',
      hasCorrectionCue: false,
    }),
    { triageStatus: 'excluded_lecture_false_positive', note: 'auto_triage_lecture_false_positive' }
  );

  // 5. Verified exam/td/exercise/correction with detections & correction cue -> approved_for_extraction
  for (const cat of ['exam', 'td', 'exercise', 'correction']) {
    assert.deepEqual(
      decideAutoTriageOutcome({
        suspectedExternalPaces: false,
        inspectionStatus: 'inspected',
        extractedQuestionsCount: 12,
        resourceCategory: cat,
        hasCorrectionCue: true,
      }),
      { triageStatus: 'approved_for_extraction', note: 'auto_triage_verified_exam_cue' }
    );
  }

  // 6. Exam with detections but no correction cue -> excluded_no_answer_key
  assert.deepEqual(
    decideAutoTriageOutcome({
      suspectedExternalPaces: false,
      inspectionStatus: 'inspected',
      extractedQuestionsCount: 15,
      resourceCategory: 'exam',
      hasCorrectionCue: false,
    }),
    { triageStatus: 'excluded_no_answer_key', note: 'auto_triage_no_correction_cue' }
  );
});
