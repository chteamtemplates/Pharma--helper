import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLanguageInstruction,
  buildMixComplianceRetryPrompt,
  buildQuizQualityRules,
  checkMixCompliance,
  resolveGenerationLanguage,
} from './study-studio-mix-quality';

test('resolveGenerationLanguage preserves mix and never flattens to fr', () => {
  assert.equal(resolveGenerationLanguage({ explanationLang: 'mix', language: 'fr' }), 'mix');
  assert.equal(resolveGenerationLanguage({ language: 'mix' }), 'mix');
  assert.equal(resolveGenerationLanguage({}), 'mix');
  assert.equal(resolveGenerationLanguage({ explanationLang: 'ar' }), 'ar');
  assert.equal(resolveGenerationLanguage({ language: 'en' }), 'en');
  assert.equal(resolveGenerationLanguage({ language: 'fr' }), 'fr');
});

test('buildLanguageInstruction enforces Arabic explanations with French terms in mix mode for all tools', () => {
  const quizMix = buildLanguageInstruction('quiz', 'mix');
  assert.match(quizMix, /"question" and "options"/);
  assert.match(quizMix, /FRENCH/i);
  assert.match(quizMix, /MANDATORY Modern Standard Arabic prose/);
  assert.match(quizMix, /GOOD "explanation" example/);
  assert.match(quizMix, /BAD "explanation" example/);
  assert.match(quizMix, /[\u0600-\u06FF]/, 'Mix quiz example must include actual Arabic text');
  assert.match(quizMix, /Glycéraldéhyde/);

  const flashcardsMix = buildLanguageInstruction('flashcards', 'mix');
  assert.match(flashcardsMix, /"back"/);
  assert.match(flashcardsMix, /MANDATORY Modern Standard Arabic explanation prose/);

  const summaryMix = buildLanguageInstruction('summary', 'mix');
  assert.match(summaryMix, /"storyIntro"/);
  assert.match(summaryMix, /MANDATORY clear, warm Modern Standard Arabic prose/);

  const mindmapMix = buildLanguageInstruction('mindmap', 'mix');
  assert.match(mindmapMix, /FRENCH/);
  assert.match(mindmapMix, /Arabic/);
});

test('buildQuizQualityRules forbids stem giveaways, requires distractor explanations, and enforces French diacritics', () => {
  const rules = buildQuizQualityRules(10, 'Difficulty level: MEDIUM');
  assert.match(rules, /EXACTLY 10/);
  assert.match(rules, /Strict grounding/);
  assert.match(rules, /sourceQuote/);
  assert.match(rules, /No stem-to-answer giveaways/);
  assert.match(rules, /key wrong options \(distractors\)/);
  assert.match(rules, /Glycéraldéhyde/);
  assert.match(rules, /Sédoheptulose/);
});

test('checkMixCompliance flags pure-French quiz explanations and passes proper Mix Arabic+French explanations', () => {
  const pureFrenchQuiz = {
    questions: [
      { explanation: 'La bonne réponse est aldose car le glucose possède une fonction aldéhyde en C1.' },
      { explanation: 'Le fructose est un cétose avec une fonction cétone en C2.' },
      { explanation: 'La liaison osidique relie deux oses simples.' },
    ],
  };
  const failRes = checkMixCompliance('quiz', 'mix', pureFrenchQuiz);
  assert.equal(failRes.applicable, true);
  assert.equal(failRes.compliant, false);
  assert.equal(failRes.shouldRetry, true);
  assert.equal(failRes.arabicCount, 0);
  assert.equal(failRes.checkedCount, 3);

  const properMixQuiz = {
    questions: [
      {
        explanation:
          'الإجابة الصحيحة هي aldose لأن الـ glucose يحتوي على مجموعة aldéhyde في C1 (C6H12O6)، بينما الـ fructose هو cétone.',
      },
      {
        explanation:
          'شكل Haworth يمثل البنية الحلقية للـ glucose. الخيار Fischer يمثل الشكل الخطي فقط.',
      },
      {
        explanation:
          'الرابطة osidique تربط وحدتين من الـ oses لتكوين disaccharide.',
      },
    ],
  };
  const passRes = checkMixCompliance('quiz', 'mix', properMixQuiz);
  assert.equal(passRes.applicable, true);
  assert.equal(passRes.compliant, true);
  assert.equal(passRes.shouldRetry, false);
  assert.equal(passRes.arabicCount, 3);
  assert.equal(passRes.complianceRatio, 1);

  // Non-mix languages are never flagged
  assert.equal(checkMixCompliance('quiz', 'fr', pureFrenchQuiz).applicable, false);
  assert.equal(checkMixCompliance('quiz', 'fr', pureFrenchQuiz).compliant, true);

  // Flashcards & summary checks
  assert.equal(
    checkMixCompliance('flashcards', 'mix', { cards: [{ back: 'Une définition purement française.' }] })
      .compliant,
    false
  );
  assert.equal(
    checkMixCompliance('flashcards', 'mix', {
      cards: [{ back: 'الـ aldose هو سكر أحادي يحتوي على مجموعة aldéhyde.' }],
    }).compliant,
    true
  );
  assert.equal(
    checkMixCompliance('summary', 'mix', {
      storyIntro: 'Un résumé purement français.',
      bigPicture: 'Une vue globale en français.',
      whyItMatters: 'Important pour lexamen.',
      keyTakeaways: ['Point 1 en français.'],
    }).compliant,
    false
  );
  assert.equal(
    checkMixCompliance('summary', 'mix', {
      storyIntro: 'في هذا الدرس نستكشف بنية les glucides وأهميتها.',
      bigPicture: 'ترتبط les oses معاً عبر روابط osidiques.',
      whyItMatters: 'فهم هذه المفاهيم أساسي في biochimie.',
      keyTakeaways: ['الـ glucose هو aldose أساسي.'],
    }).compliant,
    true
  );

  // Mindmap logs warning without wasting a retry
  const mmFail = checkMixCompliance('mindmap', 'mix', { markdown: '# Glucides\n## Aldoses' });
  assert.equal(mmFail.compliant, false);
  assert.equal(mmFail.shouldRetry, false);

  // Retry prompt clearly reports ratio and repeats mandate
  const retryPrompt = buildMixComplianceRetryPrompt('BASE_PROMPT', 'quiz', failRes);
  assert.match(retryPrompt, /0\/3/);
  assert.match(retryPrompt, /CRITICAL CORRECTION \(MIX COMPLIANCE RETRY\)/);
  assert.match(retryPrompt, /BASE_PROMPT/);
});
