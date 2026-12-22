import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatCleanQuestionExplanation,
  hasMissingDiagramMarker,
  MAX_QUESTION_IMAGE_DATA_URL_LENGTH,
  prependMissingDiagramMarker,
  questionRequiresDiagram,
  stripMissingDiagramMarker,
  stripTrailingOptionAnswerCue,
  validateSafeQuestionImageUrl,
} from './questionDiagramHelpers';

test('questionRequiresDiagram detects FR & AR diagram prompts without false positives on propositions ci-dessous', () => {
  // True positives (French)
  assert.equal(
    questionRequiresDiagram(
      'Concernant la molécule ci-dessous, indiquez-la (les) proposition(s) exacte(s) :'
    ),
    true
  );
  assert.equal(
    questionRequiresDiagram('À propos du schéma ci-contre, quel est le mécanisme illustré ?'),
    true
  );
  assert.equal(
    questionRequiresDiagram('Analysez la courbe suivante de cinétique enzymatique :'),
    true
  );
  assert.equal(
    questionRequiresDiagram('La figure 2 montre une électrophorèse des protéines sériques.'),
    true
  );
  assert.equal(
    questionRequiresDiagram('Indiquez la proposition juste :', [
      { optionText: 'La structure représentée est un dipeptide' },
    ]),
    true
  );

  // True positives (Arabic)
  assert.equal(questionRequiresDiagram('ادرس الشكل التالي ثم حدد الإجابة الصحيحة:'), true);
  assert.equal(questionRequiresDiagram('فيما يخص الجزيئة الموضحة أدناه:'), true);

  // False-positive guards
  assert.equal(
    questionRequiresDiagram('Indiquez les propositions ci-dessous qui sont exactes :'),
    false
  );
  assert.equal(
    questionRequiresDiagram('Choisissez parmi les réponses exactes ci-dessous :'),
    false
  );
  assert.equal(
    questionRequiresDiagram('Parmi les affirmations proposées ci-dessous concernant les lipides :'),
    false
  );
  assert.equal(
    questionRequiresDiagram('Définir la valeur du Km selon le modèle de Michaelis-Menten.'),
    false
  );
});

test('stripTrailingOptionAnswerCue removes stray R : / Rép : suffixes safely', () => {
  assert.equal(stripTrailingOptionAnswerCue('lactose R :'), 'lactose');
  assert.equal(stripTrailingOptionAnswerCue('glycogène Rép :  '), 'glycogène');
  assert.equal(stripTrailingOptionAnswerCue('D-glucose R : R :'), 'D-glucose');
  assert.equal(stripTrailingOptionAnswerCue('Réactif de Biuret (R: positif)'), 'Réactif de Biuret (R: positif)');
});

test('validateSafeQuestionImageUrl allows raster data URLs /assets HTTPS and blocks SVG/XSS/oversized payloads', () => {
  const validPng =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.deepEqual(validateSafeQuestionImageUrl(validPng), { valid: true, value: validPng });
  assert.deepEqual(validateSafeQuestionImageUrl('/assets/biochem/maltose.png'), {
    valid: true,
    value: '/assets/biochem/maltose.png',
  });
  assert.deepEqual(validateSafeQuestionImageUrl('https://cdn.example.org/fig1.webp'), {
    valid: true,
    value: 'https://cdn.example.org/fig1.webp',
  });
  assert.deepEqual(validateSafeQuestionImageUrl(null), { valid: true, value: null });
  assert.deepEqual(validateSafeQuestionImageUrl('   '), { valid: true, value: null });

  assert.equal(validateSafeQuestionImageUrl('data:image/svg+xml;base64,PHN2Zz4=').valid, false);
  assert.equal(validateSafeQuestionImageUrl('javascript:alert(1)').valid, false);
  assert.equal(validateSafeQuestionImageUrl('data:text/html,<script>alert(1)</script>').valid, false);
  assert.equal(
    validateSafeQuestionImageUrl(`data:image/png;base64,${'A'.repeat(MAX_QUESTION_IMAGE_DATA_URL_LENGTH)}`).valid,
    false
  );
});

test('explanation marker helpers prepend/strip cleanly without leaking internal tags', () => {
  const marked = prependMissingDiagramMarker('[answer_key_needs_verification] Source EMD 2023');
  assert.equal(hasMissingDiagramMarker(marked), true);
  assert.equal(formatCleanQuestionExplanation(marked), 'Source EMD 2023');
  assert.equal(stripMissingDiagramMarker(marked), '[answer_key_needs_verification] Source EMD 2023');
});
