import { hasArabicText } from '../../lib/bidi';

export type StudioArtifactType = 'mindmap' | 'flashcards' | 'quiz' | 'summary';
export type StudioArtifactLanguage = 'mix' | 'fr' | 'ar' | 'en';

export const MIN_MIX_RETRY_BUDGET_MS = 12_000;
export const MIX_ITEM_COMPLIANCE_THRESHOLD = 0.7;

/**
 * Resolves the effective generation language from the request payload without
 * ever silently flattening `'mix'` to `'fr'`.
 */
export function resolveGenerationLanguage(input: {
  explanationLang?: StudioArtifactLanguage;
  language?: StudioArtifactLanguage;
}): StudioArtifactLanguage {
  return input.explanationLang ?? input.language ?? 'mix';
}

/**
 * Builds strict, field-separated language instructions for Study Studio prompts.
 * In `'mix'` mode, French scientific terminology and French quiz stems/options are
 * strictly separated from MANDATORY Modern Standard Arabic explanation prose.
 */
export function buildLanguageInstruction(
  type: StudioArtifactType,
  language: StudioArtifactLanguage
): string {
  if (language === 'mix') {
    if (type === 'quiz') {
      return [
        'Language rule (STRICT BILINGUAL MIX MODE — Algerian pharmacy students):',
        '- "question" and "options": write in clear, precise academic FRENCH with exact French accents and diacritics (é, è, ê, à, ç, e.g., "Glycéraldéhyde", "Sédoheptulose", "cétonique", "isomérisation").',
        '- "sourceQuote": copy verbatim from the provided source text (keep its original language).',
        '- "explanation": MANDATORY Modern Standard Arabic prose explaining why the correct option is right AND briefly clarifying why the key wrong options (distractors) are incorrect. Keep ALL scientific, chemical, pharmacological, medical, and biological terms, molecule names, classes, mechanisms, units, and formulas in exact FRENCH/Latin (e.g., "aldose", "cétone", "Haworth", "C6H12O6", "β-bloquant"). DO NOT write a 100% French explanation — Arabic explanation prose is strictly required in EVERY question.',
        '- GOOD "explanation" example: "الإجابة الصحيحة هي aldose لأن الـ glucose يحتوي على مجموعة aldéhyde في C1 (C6H12O6) ويتحول في شكل Haworth إلى حلقة pyranose. أما الخيار cétone فهو خاطئ لأنه يميز الـ fructose (مجموعة cétone في C2)، وdisaccharide غير صحيح لأن الـ glucose يتكون من وحدة سكرية واحدة فقط (ose simple)."',
        '- BAD "explanation" example (FORBIDDEN — 100% French): "La bonne réponse est aldose car le glucose possède une fonction aldéhyde en C1."',
      ].join('\n');
    }

    if (type === 'flashcards') {
      return [
        'Language rule (STRICT BILINGUAL MIX MODE — Algerian pharmacy students):',
        '- "front" and "tag": write in clear, concise academic FRENCH with exact accents/diacritics (e.g., "Glycéraldéhyde", "Sédoheptulose", "cétonique").',
        '- "back": MANDATORY Modern Standard Arabic explanation prose (never 100% French), keeping ALL scientific/chemical/pharmacological terms, drug classes, mechanisms, formulas, and units in exact FRENCH/Latin (e.g., "La biodisponibilité", "Cycle de Krebs", "C6H12O6", "aldose").',
      ].join('\n');
    }

    if (type === 'summary') {
      return [
        'Language rule (STRICT BILINGUAL MIX MODE — Algerian pharmacy students):',
        '- "hookTitle", "storyIntro", "bigPicture", "keyTakeaways", and "whyItMatters": MANDATORY clear, warm Modern Standard Arabic prose (never 100% French).',
        '- Keep ALL scientific, chemical, pharmacological, and medical terms, molecule names, mechanisms, formulas, and units in exact FRENCH/Latin inside the Arabic sentences (e.g., "La biodisponibilité", "L\'osmolarité", "Cycle de Krebs", "β-bloquant", "Haworth", "C6H12O6").',
      ].join('\n');
    }

    return [
      'Language rule (STRICT BILINGUAL MIX MODE — Algerian pharmacy students):',
      '- Keep main scientific branch headings in exact FRENCH with proper diacritics ("Glycéraldéhyde", "Cycle de Krebs", "Haworth").',
      '- Add concise Arabic cue words/clarifications on sub-branches or leaf bullets where helpful (keep every node short: 2–6 words max, never full paragraphs).',
    ].join('\n');
  }

  if (language === 'ar') {
    return 'Language rule: Write all explanations and prose in clear Modern Standard Arabic. Keep standard technical symbols, chemical formulas, and drug names accurate.';
  }
  if (language === 'en') {
    return 'Language rule: Write everything in clear, precise academic English suitable for university pharmacy exams. Do not mix in French or Arabic unless referencing an exact proper term from the source.';
  }
  return 'Language rule: Write everything in clear, precise academic French with accurate spelling and diacritics (é, è, ê, à, ç, e.g., "Glycéraldéhyde", "Sédoheptulose", "cétonique") suitable for university pharmacy exams. Do not mix in English or Arabic.';
}

/**
 * Returns the strict, grounded QCM quality rules block.
 */
export function buildQuizQualityRules(
  targetCount: number,
  difficultyInstruction: string
): string {
  return `Quality rules:
- "questions" length MUST be EXACTLY ${targetCount}.
- ${difficultyInstruction}
- Strict grounding: every fact, option, and answer MUST be strictly supported by the provided source text (zero outside knowledge or hallucinations).
- French accuracy & diacritics: when writing French text, ALWAYS preserve proper accents and spelling (e.g., "Glycéraldéhyde", "Sédoheptulose", "cétonique", "hépatique", "β-bloquant").
- No stem-to-answer giveaways: NEVER place the target classification, keyword, or exact phrase from the correct option inside the question stem so the answer is trivially revealed (for example, do NOT ask for the generic name of "hexoses" while offering an option containing "Hexoses").
- Distractors: each question MUST have EXACTLY 4 distinct options of similar length, register, and scientific category. Wrong options must be realistic and plausible—never silly, absurd, or giveaway options (do NOT use "all of the above" / "none of the above").
- Coverage & uniqueness: no duplicate or near-duplicate questions; distribute questions evenly across the entire source text (beginning, middle, and end).
- "correctIndex" is the 0-based index (0, 1, 2, or 3) of the single correct option; vary the position of correctIndex across questions.
- "explanation" MUST be clear and pedagogically complete: (1) explain why the correct option is right, and (2) briefly clarify why the key wrong options (distractors) are incorrect.
- "sourceQuote" MUST be a short verbatim excerpt copied directly from the source text that proves the correct answer.`;
}

export interface MixComplianceResult {
  applicable: boolean;
  compliant: boolean;
  shouldRetry: boolean;
  checkedCount: number;
  arabicCount: number;
  complianceRatio: number;
  reason?: string;
}

/**
 * Inspects generated `'mix'` output using `hasArabicText` to detect models
 * that silently slipped back into 100% French explanations/prose.
 */
export function checkMixCompliance(
  type: StudioArtifactType,
  language: StudioArtifactLanguage,
  payload: unknown
): MixComplianceResult {
  if (language !== 'mix') {
    return {
      applicable: false,
      compliant: true,
      shouldRetry: false,
      checkedCount: 0,
      arabicCount: 0,
      complianceRatio: 1,
    };
  }

  if (!payload || typeof payload !== 'object') {
    return {
      applicable: true,
      compliant: false,
      shouldRetry: false,
      checkedCount: 0,
      arabicCount: 0,
      complianceRatio: 0,
      reason: 'invalid payload object',
    };
  }

  if (type === 'quiz') {
    const questions = (payload as { questions?: Array<{ explanation?: unknown }> }).questions;
    if (!Array.isArray(questions) || questions.length === 0) {
      return {
        applicable: true,
        compliant: false,
        shouldRetry: false,
        checkedCount: 0,
        arabicCount: 0,
        complianceRatio: 0,
        reason: 'no quiz questions to inspect',
      };
    }
    const checkedCount = questions.length;
    const arabicCount = questions.filter(
      (q) => typeof q?.explanation === 'string' && hasArabicText(q.explanation)
    ).length;
    const complianceRatio = Number((arabicCount / checkedCount).toFixed(2));
    const compliant = arabicCount / checkedCount >= MIX_ITEM_COMPLIANCE_THRESHOLD;
    return {
      applicable: true,
      compliant,
      shouldRetry: !compliant,
      checkedCount,
      arabicCount,
      complianceRatio,
      ...(compliant
        ? {}
        : {
            reason: `Only ${arabicCount}/${checkedCount} quiz explanations contained Arabic prose in mix mode`,
          }),
    };
  }

  if (type === 'flashcards') {
    const cards = (payload as { cards?: Array<{ back?: unknown }> }).cards;
    if (!Array.isArray(cards) || cards.length === 0) {
      return {
        applicable: true,
        compliant: false,
        shouldRetry: false,
        checkedCount: 0,
        arabicCount: 0,
        complianceRatio: 0,
        reason: 'no flashcards to inspect',
      };
    }
    const checkedCount = cards.length;
    const arabicCount = cards.filter(
      (c) => typeof c?.back === 'string' && hasArabicText(c.back)
    ).length;
    const complianceRatio = Number((arabicCount / checkedCount).toFixed(2));
    const compliant = arabicCount / checkedCount >= MIX_ITEM_COMPLIANCE_THRESHOLD;
    return {
      applicable: true,
      compliant,
      shouldRetry: !compliant,
      checkedCount,
      arabicCount,
      complianceRatio,
      ...(compliant
        ? {}
        : {
            reason: `Only ${arabicCount}/${checkedCount} flashcard backs contained Arabic prose in mix mode`,
          }),
    };
  }

  if (type === 'summary') {
    const s = payload as {
      storyIntro?: unknown;
      bigPicture?: unknown;
      whyItMatters?: unknown;
      keyTakeaways?: unknown;
    };
    const fields: string[] = [];
    if (typeof s.storyIntro === 'string') fields.push(s.storyIntro);
    if (typeof s.bigPicture === 'string') fields.push(s.bigPicture);
    if (typeof s.whyItMatters === 'string') fields.push(s.whyItMatters);
    if (Array.isArray(s.keyTakeaways)) {
      for (const item of s.keyTakeaways) {
        if (typeof item === 'string') fields.push(item);
      }
    }
    const checkedCount = fields.length;
    const arabicCount = fields.filter((f) => hasArabicText(f)).length;
    const complianceRatio = checkedCount > 0 ? Number((arabicCount / checkedCount).toFixed(2)) : 0;
    const hasCoreArabic =
      (typeof s.storyIntro === 'string' && hasArabicText(s.storyIntro)) ||
      (typeof s.bigPicture === 'string' && hasArabicText(s.bigPicture));
    const compliant = checkedCount > 0 && hasCoreArabic && arabicCount / checkedCount >= 0.6;
    return {
      applicable: true,
      compliant,
      shouldRetry: !compliant,
      checkedCount,
      arabicCount,
      complianceRatio,
      ...(compliant
        ? {}
        : {
            reason: `Only ${arabicCount}/${checkedCount} summary sections contained Arabic prose in mix mode`,
          }),
    };
  }

  // Mindmap nodes are short scientific keywords (2–6 words), so log informational warning without wasting a retry
  const markdown = (payload as { markdown?: unknown }).markdown;
  const hasArabic = typeof markdown === 'string' && hasArabicText(markdown);
  return {
    applicable: true,
    compliant: hasArabic,
    shouldRetry: false,
    checkedCount: 1,
    arabicCount: hasArabic ? 1 : 0,
    complianceRatio: hasArabic ? 1 : 0,
    ...(hasArabic
      ? {}
      : {
          reason: 'Mindmap markdown contained no Arabic cue labels in mix mode',
        }),
  };
}

/**
 * Appends a strict targeted correction reminder when a model slips into pure French in `'mix'` mode.
 */
export function buildMixComplianceRetryPrompt(
  basePrompt: string,
  type: StudioArtifactType,
  compliance: MixComplianceResult
): string {
  const targetField =
    type === 'quiz'
      ? 'every "explanation" field (while keeping "question" and "options" in properly accented French and "sourceQuote" verbatim from the source)'
      : type === 'flashcards'
        ? 'every "back" field (while keeping "front" and "tag" in properly accented French)'
        : type === 'summary'
          ? '"hookTitle", "storyIntro", "bigPicture", "keyTakeaways", and "whyItMatters"'
          : 'Arabic cue labels alongside French scientific branch names';

  return `${basePrompt}\n\n--- CRITICAL CORRECTION (MIX COMPLIANCE RETRY) ---\nYour previous attempt failed bilingual MIX compliance (${compliance.arabicCount}/${compliance.checkedCount} items contained Arabic prose). Regenerate the FULL JSON response with STRICT Modern Standard Arabic prose in ${targetField}, keeping all scientific terms, molecule names, formulas, and units in exact French/Latin. Do NOT return 100% French explanations. Preserve exact grounding, proper French diacritics, no stem-to-answer giveaways, and key distractor explanations.`;
}
