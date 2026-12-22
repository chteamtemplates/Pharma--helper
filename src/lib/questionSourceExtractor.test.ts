import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalCompanionExamKey,
  detectMissingVisualOrContext,
  extractCompanionQrocAnswerEntries,
  extractQrocQuestionsFromText,
  extractQuestionsFromDocumentText,
  findBestCompanionAnswerSource,
  hasStrictLegacyQrocPromptCue,
  isCompanionAnswerKeyFilename,
  isLegacyQrocLectureFalsePositive,
  isMismatchedTdGlucidesQroc,
  isQuarantinedTdGlucidesDraftQroc,
  isValidCleanQrocQuestion,
  matchChapterForTopic,
  matchCompanionAnswerForQuestion,
  resolveTargetY2Module,
  type ChapterMatchTarget,
  type PublishedModuleTarget,
} from './questionSourceExtractor';
import { isRecoverableQrocTriageCandidate } from './questionSourceTriageHelpers';
import { scoreQrocSelfGrade, validateQuestionOptions } from '../server/services/scoring-service';

test('resolveTargetY2Module prioritizes targetModuleCode override then maps Year 2 moduleLabel', () => {
  const modules: PublishedModuleTarget[] = [
    {
      id: 'mod-y2-bioch',
      code: 'Y2-BIOCHIMIE',
      titleFr: 'Biochimie',
      studyYear: 2,
      isActive: true,
    },
    {
      id: 'mod-y2-bot',
      code: 'Y2-BOTANIQUE',
      titleFr: 'Botanique',
      studyYear: 2,
      isActive: true,
    },
    {
      id: 'mod-y2-demo',
      code: 'Y2-BIOCH-META',
      titleFr: 'Biochimie métabolique (Démo)',
      studyYear: 2,
      isActive: false,
      isDemoSeed: true,
    },
  ];

  assert.equal(
    resolveTargetY2Module({
      targetModuleCode: 'Y2-BOTANIQUE',
      moduleLabel: 'Biochimie',
      availableModules: modules,
    })?.id,
    'mod-y2-bot'
  );

  assert.equal(
    resolveTargetY2Module({
      targetModuleCode: null,
      moduleLabel: 'Biochimie structurale',
      availableModules: modules,
    })?.id,
    'mod-y2-bioch'
  );
});

test('matchChapterForTopic matches French section headings and falls back cleanly', () => {
  const chapters: ChapterMatchTarget[] = [
    {
      id: 'ch-parent',
      moduleId: 'mod-y2-bioch',
      slug: 'biochimie-structurale',
      titleFr: 'Biochimie Structurale',
      chapterKind: 'parent',
      sortOrder: 1,
      isActive: true,
    },
    {
      id: 'ch-enzymo',
      moduleId: 'mod-y2-bioch',
      slug: 'enzymologie-cinetique',
      titleFr: 'Enzymologie et cinétique michaelienne',
      chapterKind: 'lecture',
      sortOrder: 2,
      isActive: true,
    },
    {
      id: 'ch-glucides',
      moduleId: 'mod-y2-bioch',
      slug: 'metabolisme-glucides',
      titleFr: 'Métabolisme des glucides',
      chapterKind: 'lecture',
      sortOrder: 3,
      isActive: true,
    },
  ];

  assert.equal(
    matchChapterForTopic({
      sectionHeading: 'Chapitre II : Enzymologie',
      stemText: 'Concernant la constante de Michaelis Km :',
      moduleChapters: chapters,
    })?.id,
    'ch-enzymo'
  );

  // Unknown topic falls back to first non-parent active chapter
  assert.equal(
    matchChapterForTopic({
      sectionHeading: null,
      stemText: 'Question générale sans mot clé chapitre',
      moduleChapters: chapters,
    })?.id,
    'ch-enzymo'
  );
});

test('extractQuestionsFromDocumentText extracts QCM/QCS with inline keys, end-of-doc keys, and flags unverified keys', () => {
  const sampleDoc = `
Chapitre 1 : Enzymologie

QCS 1 : Quelle enzyme catalyse la phosphorylation du glucose en glucose-6-phosphate dans le foie ?
A. Phosphofructokinase-1
B. Glucokinase (V)
C. Pyruvate kinase
D. Lactate déshydrogénase
E. Aldolase
Explication : La glucokinase (hexokinase IV) est spécifique du foie et des cellules bêta.

2. Concernant la régulation allostérique de la PFK-1 :
A. Activée par le fructose-2,6-bisphosphate
B. Inhibée par de fortes concentrations d'ATP
C. Activée par le citrate
D. Activée par l'AMP
Réponse : A, B, D

Chapitre 2 : Métabolisme des glucides

QCM 3 : À propos de la néoglucogenèse hépatique :
A. Elle utilise la pyruvate carboxylase mitochondriale
B. Elle contourne toutes les réactions réversibles
C. Elle est stimulée par le glucagon
D. Elle consomme du NADH

QCM 4 : Quel organe est exclusivement glucodépendant en jeûne prolongé précoce ?
A. Le myocarde
B. Les hématies
C. Le tissu adipeux
D. Le rein

Corrigé type
3: A, C
`;

  const res = extractQuestionsFromDocumentText({
    text: sampleDoc,
    filename: 'EMD1 Biochimie 2024 Corrigé.pdf',
  });

  assert.equal(res.questions.length, 4);
  assert.equal(res.detectedAnswerKeyEntries, 1);

  const q1 = res.questions[0];
  assert.equal(q1.questionType, 'QCS');
  assert.equal(q1.scoringMode, 'strict');
  assert.equal(q1.sectionHeading, 'Enzymologie');
  assert.deepEqual(q1.correctLabels, ['B']);
  assert.equal(q1.answerKeyNeedsVerification, false);
  assert.equal(q1.options.find((o) => o.label === 'B')?.optionText, 'Glucokinase');

  const q2 = res.questions[1];
  assert.equal(q2.questionType, 'QCM');
  assert.equal(q2.scoringMode, 'partial');
  assert.deepEqual(q2.correctLabels, ['A', 'B', 'D']);
  assert.equal(q2.answerKeyNeedsVerification, false);

  const q3 = res.questions[2];
  assert.equal(q3.questionType, 'QCM');
  assert.equal(q3.sectionHeading, 'Métabolisme des glucides');
  assert.deepEqual(q3.correctLabels, ['A', 'C']);
  assert.equal(q3.answerKeyNeedsVerification, false);

  const q4 = res.questions[3];
  assert.equal(q4.questionType, 'QCM');
  assert.deepEqual(q4.correctLabels, []);
  assert.equal(q4.answerKeyNeedsVerification, true);
  assert.ok(q4.explanation.includes('answer_key_needs_verification'));
});

test('extractQuestionsFromDocumentText supports Arabic pharmacy QCM/QCS and inline options', () => {
  const arabicDoc = `
القسم: الكيمياء التحليلية
السؤال 1: ما هي وحدة التركيز المولي في النظام الدولي؟
A. مول/لتر   B. مول/كغ   C. غرام/لتر   D. مليغرام/مل
الإجابة الصحيحة: A
`;

  const res = extractQuestionsFromDocumentText({
    text: arabicDoc,
    filename: 'TD Chimie Analytique AR.docx',
  });

  assert.equal(res.questions.length, 1);
  assert.equal(res.questions[0].language, 'ar');
  assert.equal(res.questions[0].questionType, 'QCS');
  assert.deepEqual(res.questions[0].correctLabels, ['A']);
  assert.equal(res.questions[0].options.length, 4);
});

test('Phase 8.3 repairUtf8Mojibake repairs French mojibake cleanly without corrupting valid UTF-8 or Arabic', async () => {
  const { repairUtf8Mojibake, hasUtf8Mojibake } = await import('./questionSourceExtractor');

  const broken = '1-TD NÂ°1 Les acides aminÃ©s : Ã©tude Ã  lâ€™Ã©tat dâ€™Ã©quilibre';
  assert.equal(hasUtf8Mojibake(broken), true);
  const fixed = repairUtf8Mojibake(broken);
  assert.equal(fixed, '1-TD N°1 Les acides aminés : étude à l’état d’équilibre');
  assert.equal(hasUtf8Mojibake(fixed), false);

  const mixedArabic = 'الكيمياء الحيوية — Biochimie structurale (éèàçù)';
  assert.equal(repairUtf8Mojibake(mixedArabic), mixedArabic);
  assert.equal(hasUtf8Mojibake(mixedArabic), false);
});

test('Phase 8.3 rejects lecture paragraphs, 2-option open-ended TDs, footer noise, and protects D-glucose hyphens', () => {
  const lectureAndTdDoc = `
Cours Réactions de complexation
Université Badji Mokhtar Annaba
Page 1 / 12

1. Généralités sur la formation des complexes en solution aqueuse :
a. Définition d'un ligand monodentate et polydentate
b. Constante globale de stabilité beta

2. ${'Voici un long paragraphe descriptif de cours magistral expliquant les équilibres de complexation et les courbes de titrage complexométrique par EDTA en milieu tamponné ammoniacal sans aucune proposition de choix multiple réelle. '.repeat(4)}
A. Première remarque descriptive de cours
B. Deuxième remarque descriptive de cours
C. Troisième remarque descriptive de cours

Page 2 / 12

1-TD NÂ°1 Les acides aminÃ©s
Exercice n° 1 : Étude de la D-alanine et du D-glucose en solution
1. À pH = 7, on étudie un mélange équimolaire :
A. Calculer le pHi de la glycine
B. Tracer la courbe de titration acido-basique
C. Déduire la charge nette à pH = 11
`;

  const res = extractQuestionsFromDocumentText({
    text: lectureAndTdDoc,
    filename: 'Cours Réactions de complexation & 1-TD NÂ°1 Les acides aminÃ©s.pdf',
  });

  assert.equal(res.questions.length, 0);

  // Legitimate 3-option QCS containing "D-glucose" inside stem & options must not misparse D- as option D
  const validWithDGlucose = `
QCS 1 : Concernant la configuration du D-glucose en solution aqueuse :
A. Le D-glucose adopte majoritairement la forme pyranose
B. Le D-glucose est toujours non réducteur
C. Le D-glucose ne possède aucun carbone asymétrique
Rép. : A
`;
  const validRes = extractQuestionsFromDocumentText({
    text: validWithDGlucose,
    filename: 'QCM Biochimie.pdf',
  });
  assert.equal(validRes.questions.length, 1);
  assert.equal(validRes.questions[0].options.length, 3);
  assert.deepEqual(validRes.questions[0].correctLabels, ['A']);
  assert.ok(validRes.questions[0].stem.includes('D-glucose'));
});

test('Phase 8.3 parses multi-section OS TEAM QCM/QCS compilations with inline, mid-section, and end-of-doc answer keys + (F)/(Faux) cleanup', () => {
  const osTeamCompilation = `
Enzymologie
1. Concernant la cinétique michaelienne des enzymes allostériques ou classiques :
A. La constante Km correspond à la vitesse maximale (F)
B. L'inhibition compétitive augmente le Km apparent (V)
C. La Vmax reste inchangée en inhibition compétitive
D. L'enzyme est consommée définitivement (Faux)

2. À propos des coenzymes d'oxydoréduction :
A. Le NAD+ est un coenzyme nicotinamidique
B. Le FAD dérive de la riboflavine
C. L'hème contient un atome de magnésium
Réponse : [A, B]

Correction Enzymologie :
1- B, C

Bioénergétique
1. Concernant la chaîne respiratoire mitochondriale :
✓ A. Le complexe I est une NADH déshydrogénase
B. Le complexe IV réduit l'O2 en H2O (Vrai)
C. L'ATP synthase fonctionne dans le cytosol (F)
D. Le cyanure active la cytochrome c oxydase

2. À propos de la phosphorylation oxydative :
A. Le découplant DNP augmente la synthèse d'ATP
B. Le gradient électrochimique de protons est moteur
C. L'oligomycine inhibe la sous-unité F0 de l'ATP synthase
Bonne(s) réponse(s) : B, C

Acides nucléiques
1. Concernant la structure de la double hélice d'ADN :
A. Les bases A et T sont unies par deux liaisons hydrogène
B. Les deux brins sont parallèles
C. Le désoxyribose est dépourvu d'hydroxyle en 2'
D. L'uracile remplace la thymine dans l'ADN

Glucides
1. Parmi les oses suivants, lesquels sont des cétohexoses ?
A. Fructose
B. Glucose
C. Galactose
D. Sorbose
Corrigé : A - D

Lipides
1. Concernant les acides gras polyinsaturés essentiels :
A. L'acide linoléique appartient à la série oméga-6
B. L'acide alpha-linolénique appartient à la série oméga-3
C. L'acide palmitique possède deux doubles liaisons
[A, B]

Acides aminÃ©s
1. À propos des acides aminés aromatiques absorbant à 280 nm :
A. La phénylalanine
B. La tyrosine
C. Le tryptophane
D. La sérine

Correction
Acides nucléiques
1:[A, C]

Acides aminés
1- A, B, C
`;

  const res = extractQuestionsFromDocumentText({
    text: osTeamCompilation,
    filename: 'QCM et QCS corrigÃ©s en Biochimie (1).pdf',
  });

  assert.equal(res.questions.length, 8);

  // Verify every single question across all 6 OS TEAM sections has a matched answer key
  for (const q of res.questions) {
    assert.equal(q.answerKeyNeedsVerification, false, `Missing key on ${q.sourceQuestionRef}`);
    assert.ok(q.options.length >= 3);
    assert.ok(!q.sourceQuestionRef.includes('Ã'));
  }

  // Enzymologie Q1 merged (V) on B + mid-section correction (B, C), and stripped (F)/(Faux) cleanly
  assert.deepEqual(res.questions[0].correctLabels, ['B', 'C']);
  assert.equal(
    res.questions[0].options.find((o) => o.label === 'A')?.optionText,
    'La constante Km correspond à la vitesse maximale'
  );
  assert.equal(
    res.questions[0].options.find((o) => o.label === 'D')?.optionText,
    "L'enzyme est consommée définitivement"
  );

  // Enzymologie Q2 inline bracketed [A, B]
  assert.deepEqual(res.questions[1].correctLabels, ['A', 'B']);

  // Bioénergétique Q1 (Pass 2 did NOT abort on mid-section Correction Enzymologie!)
  assert.equal(res.questions[2].sectionHeading, 'Bioénergétique');
  assert.deepEqual(res.questions[2].correctLabels, ['A', 'B']);

  // Bioénergétique Q2 Bonne(s) réponse(s)
  assert.deepEqual(res.questions[3].correctLabels, ['B', 'C']);

  // Acides nucléiques Q1 matched via end-of-doc section subheading + bracket syntax 1:[A, C]
  assert.equal(res.questions[4].sectionHeading, 'Acides nucléiques');
  assert.deepEqual(res.questions[4].correctLabels, ['A', 'C']);

  // Glucides Q1 Corrigé : A - D
  assert.equal(res.questions[5].sectionHeading, 'Glucides');
  assert.deepEqual(res.questions[5].correctLabels, ['A', 'D']);

  // Lipides Q1 inline [A, B]
  assert.equal(res.questions[6].sectionHeading, 'Lipides');
  assert.deepEqual(res.questions[6].correctLabels, ['A', 'B']);

  // Acides aminés Q1 matched via end-of-doc section subheading + 1- A, B, C
  assert.equal(res.questions[7].sectionHeading, 'Acides aminés');
  assert.deepEqual(res.questions[7].correctLabels, ['A', 'B', 'C']);
});

test('Phase 8.4 splits mid-line A-..E- and A)..E) options while preserving D-glucose, L-alanine, and chemistry R : prose', () => {
  const doc = `
QCM 1 : Concernant les phospholipides membranaires et le D-glucose :
A- Ils contiennent du D-glucose lié par liaison N-osidique. C-Ce sont des molécules amphipathiques.
B- Leur pôle hydrophile contient un radical R : la chaîne latérale est polaire. D-Elles traversent la bicouche sans transporteur.
E- Aucune proposition n'est juste
R : C, E
`;

  const res = extractQuestionsFromDocumentText({
    text: doc,
    filename: 'Biochimie Lipides.pdf',
  });

  assert.equal(res.questions.length, 1);
  const q = res.questions[0];
  assert.equal(q.options.length, 5);
  assert.equal(
    q.options.find((o) => o.label === 'A')?.optionText,
    'Ils contiennent du D-glucose lié par liaison N-osidique.'
  );
  assert.equal(
    q.options.find((o) => o.label === 'B')?.optionText,
    'Leur pôle hydrophile contient un radical R : la chaîne latérale est polaire.'
  );
  assert.equal(
    q.options.find((o) => o.label === 'C')?.optionText,
    'Ce sont des molécules amphipathiques.'
  );
  assert.equal(
    q.options.find((o) => o.label === 'D')?.optionText,
    'Elles traversent la bicouche sans transporteur.'
  );
  assert.equal(
    q.options.find((o) => o.label === 'E')?.optionText,
    "Aucune proposition n'est juste"
  );
  assert.deepEqual(q.correctLabels, ['C', 'E']);
  assert.equal(q.answerKeyNeedsVerification, false);

  const parenDoc = `
QCS 1 : Concernant les glucides simples :
A) Le D-glucose est un aldohexose. B)Le D-fructose est un cétohexose.
C) Le saccharose est réducteur.

QCS 2 : Parmi ces affirmations sur la L-alanine et la vitamine B-12 :
A) La L-alanine est un acide aminé aliphatique. B)La vitamine B-12 contient du cobalt.
C) Le complexe B-12 est hydrosoluble. D)Toutes les réponses précédentes sont fausses.
R :
01 A B
02 C
`;
  const parenRes = extractQuestionsFromDocumentText({
    text: parenDoc,
    filename: 'Biochimie Paren.pdf',
  });
  assert.equal(parenRes.questions.length, 2);
  assert.equal(parenRes.questions[0].options.length, 3);
  assert.deepEqual(parenRes.questions[0].correctLabels, ['A', 'B']);
  assert.equal(parenRes.questions[1].options.length, 4);
  assert.equal(
    parenRes.questions[1].options.find((o) => o.label === 'B')?.optionText,
    'La vitamine B-12 contient du cobalt.'
  );
  assert.deepEqual(parenRes.questions[1].correctLabels, ['C']);
});

test('Phase 8.4 parses OS TEAM R : two-column answer-key blocks, stops before • Section :, and avoids swallowed Option E keys', async () => {
  const { isValidCleanQcmQuestion, parseCompactGroupAnswerKeyBlock } = await import(
    './questionSourceExtractor'
  );

  // Direct check on swallowed R : guard inside isValidCleanQcmQuestion
  assert.equal(
    isValidCleanQcmQuestion({
      stem: 'Question avec corrigé avalé dans E :',
      options: [
        { label: 'A', optionText: 'Option A' },
        { label: 'B', optionText: 'Option B' },
        { label: 'C', optionText: 'Option C' },
        { label: 'E', optionText: "L'acide linoléique R : 01 b 07 A B C D b 02 b 08 A C" },
      ],
    }).reason,
    'option_contains_swallowed_answer_key'
  );

  const directParsed = parseCompactGroupAnswerKeyBlock(
    '01 b 07 A B C D b 02 b 08 A C b 03 C 09 Dd A C b 10 05 C E 11 06 E C D'
  );
  const byNum = new Map(directParsed.entries.map((e) => [e.num, e.labels]));
  assert.deepEqual(byNum.get(1), ['B']);
  assert.deepEqual(byNum.get(2), ['B']);
  assert.deepEqual(byNum.get(3), ['C']);
  assert.deepEqual(byNum.get(5), ['C', 'E']);
  assert.deepEqual(byNum.get(6), ['C', 'D', 'E']);
  assert.deepEqual(byNum.get(7), ['A', 'B', 'C', 'D']);
  assert.deepEqual(byNum.get(8), ['A', 'C']);
  assert.deepEqual(byNum.get(9), ['A', 'C', 'D']);
  assert.equal(byNum.get(10), undefined);
  assert.equal(byNum.get(11), undefined);

  const makeQ = (n: number, customEnd?: string) => `
${n}. Question biochimie lipides numéro ${n} sur les acides gras :
A- Proposition A${n}. C-Ce sont des lipides simples.
B- Proposition B${n}. D-Ils possèdent une fonction acide.
${customEnd ?? `E. L'acide linoléique`}
`;

  const fullDoc = `
• Les acides gras :
${Array.from({ length: 10 }, (_, idx) => makeQ(idx + 1)).join('\n')}
${makeQ(
  11,
  "E. L'acide linoléique R : 01 b 07 A B C D b 02 b 08 A C b 03 C 09 Dd A C b 10 05 C E 11 06 E C D 22 • Les lipides complexes :"
)}
1. Concernant les glycérophospholipides membranaires :
A- Ils dérivent du glycérol-3-phosphate
B- Ils sont exclusivement apolaires
C- Ils forment des bicouches
D- Ils contiennent un acide phosphorique
R :
01 A C D
`;

  const res = extractQuestionsFromDocumentText({
    text: fullDoc,
    filename: 'QCM et QCS corrigés en Biochimie (1).pdf',
  });

  assert.equal(res.questions.length, 12);

  // Group 1 (questions 1..11) in section "Les acides gras"
  const q1 = res.questions[0];
  const q7 = res.questions[6];
  const q9 = res.questions[8];
  const q10 = res.questions[9];
  const q11 = res.questions[10];

  assert.equal(q1.sectionHeading, 'Les acides gras');
  assert.deepEqual(q1.correctLabels, ['B']);
  assert.deepEqual(res.questions[1].correctLabels, ['B']);
  assert.deepEqual(res.questions[2].correctLabels, ['C']);
  assert.deepEqual(res.questions[4].correctLabels, ['C', 'E']);
  assert.deepEqual(res.questions[5].correctLabels, ['C', 'D', 'E']);
  assert.deepEqual(q7.correctLabels, ['A', 'B', 'C', 'D']);
  assert.deepEqual(res.questions[7].correctLabels, ['A', 'C']);
  assert.deepEqual(q9.correctLabels, ['A', 'C', 'D']);
  assert.equal(q10.answerKeyNeedsVerification, true);
  assert.equal(q11.answerKeyNeedsVerification, true);

  // Q11 Option E stripped cleanly of R : ... and all 5 options intact
  assert.equal(q11.options.length, 5);
  assert.equal(q11.options.find((o) => o.label === 'E')?.optionText, "L'acide linoléique");
  assert.equal(q11.options.find((o) => o.label === 'C')?.optionText, 'Ce sont des lipides simples.');

  // Group 2 ("Les lipides complexes") isolated from Group 1 numbering
  const nextSectionQ1 = res.questions[11];
  assert.equal(nextSectionQ1.sectionHeading, 'Les lipides complexes');
  assert.deepEqual(nextSectionQ1.correctLabels, ['A', 'C', 'D']);
  assert.equal(nextSectionQ1.answerKeyNeedsVerification, false);
});

test('Phase 8.5 rejects open-ended Solution td génétique moléculaire prompts without verified keys while preserving verified QCMs', async () => {
  const {
    extractQuestionsFromDocumentText,
    hasOpenEndedGeneticTdCue,
    isValidCleanQcmQuestion,
  } = await import('./questionSourceExtractor');

  const openTdText = `
1. Schéma de traduction d'un ARNm :
A. Question n° 1 : Donner la séquence peptidique.
B. À l'aide du code génétique, traduire ce brin.
C. Justifier cette affirmation.
D. Indiquer le codon stop.
`;
  const res = extractQuestionsFromDocumentText({
    text: openTdText,
    filename: 'Solution td génétique moléculaire.pdf',
  });
  assert.equal(res.questions.length, 0);

  assert.equal(
    isValidCleanQcmQuestion({
      stem: 'Analyser la séquence suivante :',
      options: [
        { label: 'A', optionText: 'Question n° 1 : identifier le promoteur', isCorrect: false },
        { label: 'B', optionText: "À l'aide du code génétique, déduire la protéine", isCorrect: false },
        { label: 'C', optionText: 'Justifier cette affirmation', isCorrect: false },
      ],
      explanation: '[answer_key_needs_verification] Corrigé non détecté',
    }).reason,
    'open_ended_genetic_td_false_positive'
  );

  // Verified QCM is never falsely rejected by open-ended TD heuristics
  assert.equal(
    hasOpenEndedGeneticTdCue({
      stem: 'Concernant le code génétique :',
      options: [
        { label: 'A', optionText: 'Il est redondant (dégénéré)', isCorrect: true },
        { label: 'B', optionText: 'Question n° 1 : faux leurre', isCorrect: false },
        { label: 'C', optionText: 'Il est non chevauchant', isCorrect: true },
      ],
      explanation: 'Le code génétique est redondant et non chevauchant.',
    }),
    false
  );
});

test('Phase 9.1 extractQrocQuestionsFromText parses inline, end-of-doc, and unverified QROC items cleanly', () => {
  const tdText = `
TD N°2 — Génétique moléculaire
Page 1 / 2
Question n° 1 : Quel est le codon initiateur de la traduction chez les eucaryotes et quel acide aminé code-t-il ?
Réponse : Le codon AUG codant pour la méthionine.
Mots-clés : AUG, Méthionine, traduction

2. Définir la notion de dégénérescence du code génétique.
Corrigé : Plusieurs codons synonymes peuvent coder pour un même acide aminé (redondance).

3. Citer deux enzymes impliquées dans la réplication de l'ADN sans corrigé ci-dessous.

Question 4 : Quel est le rôle de la primase ?

Solution
4. Synthèse d'une amorce d'ARN nécessaire à l'initiation de l'ADN polymérase.
`;

  const res = extractQrocQuestionsFromText({
    text: tdText,
    filename: 'Solution td génÃ©tique molÃ©culaire.pdf',
  });

  assert.equal(res.questions.length, 4);
  assert.equal(res.detectedModelAnswersCount, 3);

  assert.equal(res.questions[0].questionType, 'QROC');
  assert.equal(res.questions[0].answerKeyNeedsVerification, false);
  assert.match(res.questions[0].modelAnswer, /AUG/);
  assert.deepEqual(res.questions[0].keywords, ['AUG', 'Méthionine', 'traduction']);
  assert.ok(!res.questions[0].sourceQuestionRef.includes('Ã'));

  assert.equal(res.questions[1].answerKeyNeedsVerification, false);
  assert.match(res.questions[1].modelAnswer, /codons synonymes/i);
  assert.ok(res.questions[1].keywords.length >= 1);

  assert.equal(res.questions[2].answerKeyNeedsVerification, true);
  assert.equal(res.questions[2].modelAnswer, '');
  assert.ok(res.questions[2].explanation.includes('[answer_key_needs_verification]'));

  assert.equal(res.questions[3].answerKeyNeedsVerification, false);
  assert.match(res.questions[3].modelAnswer, /amorce d'ARN/i);
});

test('Phase 9.1 isRecoverableQrocTriageCandidate rescues excluded TD/EMD/Solution files and skips PACES, OCR, and pure Cours', () => {
  assert.equal(
    isRecoverableQrocTriageCandidate({
      triageStatus: 'excluded_lecture_false_positive',
      name: 'Solution td génétique moléculaire.pdf',
      pathText: '2eme annee / Génétique / TD',
      resourceCategory: 'td',
      inspectionStatus: 'inspected',
      suspectedExternalPaces: false,
    }),
    true
  );

  assert.equal(
    isRecoverableQrocTriageCandidate({
      triageStatus: 'excluded_no_answer_key',
      name: 'EMD Biochimie 2022.pdf',
      pathText: '2eme annee / Biochimie / EMD',
      resourceCategory: 'exam',
      inspectionStatus: 'inspected',
      suspectedExternalPaces: false,
    }),
    true
  );

  // Never rescue PACES or scanned OCR or pure lecture notes
  assert.equal(
    isRecoverableQrocTriageCandidate({
      triageStatus: 'excluded_external_paces',
      name: 'Solution TD PACES.pdf',
      pathText: 'PACES',
      resourceCategory: 'td',
      inspectionStatus: 'inspected',
      suspectedExternalPaces: true,
    }),
    false
  );
  assert.equal(
    isRecoverableQrocTriageCandidate({
      triageStatus: 'excluded_lecture_false_positive',
      name: 'Cours Lipides membranaires.pdf',
      pathText: '2eme annee / Biochimie / Cours',
      resourceCategory: 'lecture',
      inspectionStatus: 'inspected',
      suspectedExternalPaces: false,
    }),
    false
  );
});

test('Phase 9.1 QROC scoring-service validation and self-grading (1 / 0.5 / 0)', () => {
  assert.doesNotThrow(() => validateQuestionOptions('QROC', []));
  assert.throws(
    () => validateQuestionOptions('QROC', [{ label: 'A', optionText: 'X', isCorrect: true }]),
    /do not use A–E/
  );

  assert.deepEqual(scoreQrocSelfGrade(1), { isCorrect: true, earnedScore: 1, maxScore: 1 });
  assert.deepEqual(scoreQrocSelfGrade(0.5), { isCorrect: false, earnedScore: 0.5, maxScore: 1 });
  assert.deepEqual(scoreQrocSelfGrade(0), { isCorrect: false, earnedScore: 0, maxScore: 1 });
  assert.throws(() => scoreQrocSelfGrade(0.75), /0, 0.5, or 1/);
});

test('Phase 9.3 extractQrocQuestionsFromText isolates per-exercise numbering (Exercice 1..4) and prevents cross-exercise answer collision', () => {
  const tdGlucidesScopedText = `
TD 2 Glucides 2025

Exercice 1 :
On prépare deux solutions aqueuses d'oses purs A (D-glucose, [α] = +52,7°) et B (D-fructose, [α] = -92°) à 100 g/L dans un tube polarimétrique de 2 dm.
1. Calculer l'angle de rotation optique observé pour chaque solution.
2. Ces deux sucres sont-ils optiquement actifs ?

Exercice 4 :
Soit un pentaholoside hydrolysé par voie acide libérant uniquement du D-glucose et donnant un résultat positif à la liqueur de Fehling.
1. Ce glucide est-il réducteur ?
2. Quelles sont vos conclusions ?

CORRIGÉ
Exercice 1
1. α(A) = +10,54° et α(B) = -18,4°.
2. Oui, les deux solutions possèdent un carbone asymétrique chiral et dévient la lumière polarisée.

Exercice 4
1. Ce glucide est-il réducteur ? Oui, il possède un OH hémiacétalique libre.
2. Conclusions sur la structure des aldoses : présence d'une liaison glycosidique laissant une extrémité réductrice libre.
`;

  const scopedRes = extractQrocQuestionsFromText({
    text: tdGlucidesScopedText,
    filename: 'TD 2 Glucides 2025.pdf',
  });

  assert.equal(scopedRes.questions.length, 4);
  const ex1q1 = scopedRes.questions.find((q) => q.sourceQuestionRef.endsWith('#QROC-ex1-q1'));
  const ex1q2 = scopedRes.questions.find((q) => q.sourceQuestionRef.endsWith('#QROC-ex1-q2'));
  const ex4q1 = scopedRes.questions.find((q) => q.sourceQuestionRef.endsWith('#QROC-ex4-q1'));
  const ex4q2 = scopedRes.questions.find((q) => q.sourceQuestionRef.endsWith('#QROC-ex4-q2'));

  assert.ok(ex1q1);
  assert.ok(ex1q2);
  assert.ok(ex4q1);
  assert.ok(ex4q2);

  // Exercice 1 must keep polarimetry answers and NEVER receive Exercice 4 pentaholoside answers
  assert.match(ex1q1.modelAnswer, /\+10,54°/);
  assert.ok(!ex1q1.modelAnswer.includes('réducteur'));
  assert.match(ex1q2.modelAnswer, /carbone asymétrique/i);
  assert.ok(!ex1q2.modelAnswer.includes('aldoses'));

  // Exercice 4 keeps its own pentaholoside answers
  assert.match(ex4q1.modelAnswer, /OH hémiacétalique/i);
  assert.match(ex4q2.modelAnswer, /Conclusions sur la structure des aldoses/i);

  // Parent exercise context is preserved on short / follow-up sub-questions
  assert.match(ex1q1.stem, /solutions aqueuses d'oses purs/i);
  assert.match(ex1q1.stem, /Calculer l'angle/i);
  assert.match(ex4q2.stem, /pentaholoside/i);
  assert.match(ex4q2.stem, /Quelles sont vos conclusions/i);

  // Now verify: when CORRIGÉ omits "Exercice 4" and gives bare "1., 2." while Exercice 1 & 4 collide,
  // bare 1., 2. MUST NOT cross-match onto Exercice 1..3!
  const tdUnscopedCollisionText = `
TD 2 Glucides 2025

Exercice 1 :
Solution d'ose X (c = 50 g/L, l = 20 cm).
1. Calculer l'angle de déviation.
2. sont-ils optiquement actifs ?

Exercice 4 :
Soit un pentaholoside.
1. Ce glucide est-il réducteur ?
2. Quelles sont vos conclusions ?

CORRIGÉ
1. Ce glucide est-il réducteur ? Oui.
2. Conclusions sur la structure des aldoses : chaîne linéaire.
`;

  const unscopeRes = extractQrocQuestionsFromText({
    text: tdUnscopedCollisionText,
    filename: 'TD 2 Glucides 2025.pdf',
  });
  assert.equal(unscopeRes.questions.length, 4);
  assert.equal(unscopeRes.questions[0]?.answerKeyNeedsVerification, true);
  assert.equal(unscopeRes.questions[0]?.modelAnswer, '');
  assert.equal(unscopeRes.questions[1]?.answerKeyNeedsVerification, true);
  assert.equal(unscopeRes.questions[1]?.modelAnswer, '');
  // Orphan lowercase sub-question also receives parent context
  assert.match(unscopeRes.questions[1]!.stem, /Solution d'ose X/i);
  assert.match(unscopeRes.questions[1]!.stem, /sont-ils optiquement actifs/i);
});

test('Phase 9.3 QROC validator & extractor reject lecture slide (diapo) summaries and cap context at <= 400 chars', () => {
  assert.equal(
    isValidCleanQrocQuestion({
      stem: 'Connaître les mécanismes enzymatiques de la phosphorylation oxydative.',
    }).valid,
    false
  );
  assert.equal(
    isValidCleanQrocQuestion({
      stem: 'Objectifs pédagogiques : comprendre le métabolisme des lipides membranaires.',
    }).valid,
    false
  );
  assert.equal(
    isValidCleanQrocQuestion({
      stem: 'Plan du cours : I. Généralités II. Classification des lipides.',
    }).valid,
    false
  );
  assert.equal(
    isValidCleanQrocQuestion({
      stem: 'Les acides aminés sont des molécules amphotères possédant un groupement amine et carboxyle.',
    }).valid,
    false
  );

  const longScenario = 'On étudie un polysaccharide inconnu isolé à partir de parois bactériennes. '.repeat(10);
  const res = extractQrocQuestionsFromText({
    text: `
Diapo Biochimie
1. Connaître les mécanismes de régulation allostérique des enzymes.
2. Les glucides représentent la source énergétique majeure de la cellule eucaryote.

Problème 1 :
${longScenario}
a) donnez la structure de l'unité répétitive ?
Réponse : Liaison bêta(1->4) entre N-acétylglucosamine et acide N-acétylmuramique.
`,
    filename: 'TD_Polysaccharides.pdf',
  });

  assert.equal(res.questions.length, 1);
  assert.equal(res.questions[0]?.sourceQuestionRef, 'TD_Polysaccharides#QROC-ex1-q1');
  assert.ok(res.questions[0]!.stem.length <= 500);
  assert.match(res.questions[0]!.stem, /donnez la structure/i);
  assert.match(res.questions[0]!.modelAnswer, /N-acétylglucosamine/);

  // Diapo / PPT exclusion from QROC triage rescue
  assert.equal(
    isRecoverableQrocTriageCandidate({
      triageStatus: 'excluded_lecture_false_positive',
      name: 'Diapo TD Lipides.pptx',
      mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      pathText: '2eme annee / Biochimie / Cours',
      resourceCategory: 'td',
      inspectionStatus: 'inspected',
      suspectedExternalPaces: false,
    }),
    false
  );
});

test('Phase 9.3 isMismatchedTdGlucidesQroc detects collided published TD 2 Glucides QROCs without touching valid ones', () => {
  assert.equal(
    isMismatchedTdGlucidesQroc({
      questionType: 'QROC',
      status: 'published',
      stem: "Calculer l'angle de rotation optique de la solution de glucose.",
      modelAnswer: '1. Ce glucide est-il réducteur ? Oui car son carbone anomérique est libre.',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
      sourceQuestionRef: 'TD 2 Glucides 2025#QROC-Q1',
    }),
    true
  );

  assert.equal(
    isMismatchedTdGlucidesQroc({
      questionType: 'QROC',
      status: 'published',
      stem: 'Donnez le nom et la structure du polysaccharide étudié dans l’exercice 2.',
      modelAnswer: 'Conclusions sur la structure des aldoses : série D majoritaire.',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
    }),
    true
  );

  // Valid published Exercice 4 QROC must NOT be flagged
  assert.equal(
    isMismatchedTdGlucidesQroc({
      questionType: 'QROC',
      status: 'published',
      stem: 'Soit un pentaholoside : ce glucide est-il réducteur ?',
      modelAnswer: 'Ce glucide est-il réducteur ? Oui, il réduit la liqueur de Fehling.',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
    }),
    false
  );

  // Already in_review must NOT trigger re-quarantine
  assert.equal(
    isMismatchedTdGlucidesQroc({
      questionType: 'QROC',
      status: 'in_review',
      stem: "Calculer l'angle de rotation optique.",
      modelAnswer: 'Ce glucide est-il réducteur ?',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
    }),
    false
  );
});

test('Phase 9.5 / 9.6 isLegacyQrocLectureFalsePositive and isQuarantinedTdGlucidesDraftQroc tighten lecture purge while protecting TD/EMD/published rows', () => {
  // 1. Declarative lecture dump without model answer -> purged
  assert.deepEqual(
    isLegacyQrocLectureFalsePositive({
      questionType: 'QROC',
      status: 'in_review',
      verifiedBy: null,
      stem: "Physiopathologie de l'asthme et DES BPCO : obstruction bronchique chronique et inflammation.",
      modelAnswer: '',
      explanation: '[answer_key_needs_verification] Corrigé manquant',
      sourceTitle: "Physiopathologie de l'asthme et DES BPCO.pdf",
    }),
    { isFalsePositive: true, reason: 'pure_lecture_source' }
  );

  // 2. Declarative lecture paragraph from unlabelled file even with narrative verbs (caractériser, montrer, identifier) -> purged
  assert.deepEqual(
    isLegacyQrocLectureFalsePositive({
      questionType: 'QROC',
      status: 'in_review',
      verifiedBy: null,
      stem: "L'insuffisance coronarienne se caractérise par un déséquilibre entre apports et besoins en oxygène du myocarde, comme le montre l'ECG.",
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      sourceTitle: 'Cardiologie Chapitre 4.pdf',
    }),
    { isFalsePositive: true, reason: 'non_question_declarative' }
  );

  // 3. Items extracted from TD / EMD / Examen / Rattrapage / Série / Exercice files -> NEVER purged
  for (const protectedTitle of [
    '1 EMD Botanique 24 25.pdf',
    'TD LIPIDES.pdf',
    'S-TD N 08 OXYDOREDUCTION.pdf',
    'Examen Chimie 2024.pdf',
    'Rattrapage Physiopathologie.pdf',
    'Série 3 Biophysique.pdf',
    'Exercice 2 Génétique.pdf',
  ]) {
    assert.deepEqual(
      isLegacyQrocLectureFalsePositive({
        questionType: 'QROC',
        status: 'in_review',
        verifiedBy: null,
        stem: "L'observation montre une bande de migration unique.",
        modelAnswer: '',
        explanation: '[answer_key_needs_verification]',
        sourceTitle: protectedTitle,
      }),
      { isFalsePositive: false, reason: null },
      `Expected ${protectedTitle} to be protected`
    );
  }

  // 4. Strict FR/AR prompt cues (including accented Énumérer / Établir and Arabic cues) -> PRESERVED
  assert.equal(hasStrictLegacyQrocPromptCue('Énumérer les trois étapes de la glycolyse.'), true);
  assert.equal(hasStrictLegacyQrocPromptCue('Établir le bilan énergétique net.'), true);
  assert.equal(hasStrictLegacyQrocPromptCue('اذكر أهم أسباب قصور القلب.'), true);
  assert.equal(hasStrictLegacyQrocPromptCue('ما هي مراحل التنسخ؟'), true);
  assert.equal(hasStrictLegacyQrocPromptCue('Cette voie métabolique permet de montrer la régulation.'), false);

  assert.deepEqual(
    isLegacyQrocLectureFalsePositive({
      questionType: 'QROC',
      status: 'in_review',
      verifiedBy: null,
      stem: "Citer trois critères morphologiques permettant d'identifier les Bryophytes.",
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      sourceTitle: 'Botanique notes.pdf',
    }),
    { isFalsePositive: false, reason: null }
  );

  // 5. Verified or published QROC -> NEVER flagged
  assert.deepEqual(
    isLegacyQrocLectureFalsePositive({
      questionType: 'QROC',
      status: 'published',
      verifiedBy: 'admin-1',
      stem: "Physiopathologie de l'asthme.",
      modelAnswer: 'Inflammation chronique des voies aériennes.',
      explanation: '',
      sourceTitle: "Physiopathologie de l'asthme.pdf",
    }),
    { isFalsePositive: false, reason: null }
  );

  assert.equal(
    isQuarantinedTdGlucidesDraftQroc({
      questionType: 'QROC',
      status: 'draft',
      verifiedBy: 'admin-1',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
    }),
    true
  );
  assert.equal(
    isQuarantinedTdGlucidesDraftQroc({
      questionType: 'QROC',
      status: 'published',
      verifiedBy: 'admin-1',
      sourceTitle: 'TD 2 Glucides 2025.pdf',
    }),
    false
  );
});

test('Phase 9.5 companion corrigé-type filename pairing and answer extraction', () => {
  assert.equal(isCompanionAnswerKeyFilename('1 EMD Botanique 24 25 corrigé type(1).pdf'), true);
  assert.equal(isCompanionAnswerKeyFilename('1 EMD Botanique 24 25.pdf'), false);
  assert.equal(isCompanionAnswerKeyFilename('1 EMD Botanique sans corrigé.pdf'), false);

  assert.equal(
    canonicalCompanionExamKey('1 EMD Botanique 24 25.pdf'),
    canonicalCompanionExamKey('1 EMD Botanique 24 25 corrigé type(1).pdf')
  );

  const candidates = [
    {
      driveFileId: 'subj-1',
      name: '1 EMD Botanique 24 25.pdf',
      pathText: 'Y2 / Botanique / EMD / 1 EMD Botanique 24 25.pdf',
      targetModuleCode: 'Y2-BOTANIQUE',
      moduleLabel: 'Botanique',
    },
    {
      driveFileId: 'corr-1',
      name: '1 EMD Botanique 24 25 corrigé type(1).pdf',
      pathText: 'Y2 / Botanique / EMD / 1 EMD Botanique 24 25 corrigé type(1).pdf',
      targetModuleCode: 'Y2-BOTANIQUE',
      moduleLabel: 'Botanique',
    },
    {
      driveFileId: 'corr-2',
      name: '2 EMD Botanique 24 25 corrigé type.pdf',
      pathText: 'Y2 / Botanique / EMD / 2 EMD Botanique 24 25 corrigé type.pdf',
      targetModuleCode: 'Y2-BOTANIQUE',
      moduleLabel: 'Botanique',
    },
  ];

  const matched = findBestCompanionAnswerSource(candidates[0]!, candidates);
  assert.equal(matched?.driveFileId, 'corr-1');

  const companionText = [
    'CORRIGÉ TYPE 1 EMD BOTANIQUE 2024/2025',
    '1. Quelle est la caractéristique principale des Angiospermes ?',
    'Réponse : Ovules enfermés dans un ovaire formant un fruit après fécondation.',
    'Mots-clés : ovules, ovaire, fruit',
    '2. Le xylème transporte la sève brute des racines vers les feuilles.',
  ].join('\n');

  const answerMap = extractCompanionQrocAnswerEntries({
    text: companionText,
    filename: '1 EMD Botanique 24 25 corrigé type(1).pdf',
  });

  const q1Match = matchCompanionAnswerForQuestion({
    stem: 'Quelle est la caractéristique principale des Angiospermes ?',
    sourceQuestionRef: '1 EMD Botanique 24 25#QROC-Q1',
    companion: answerMap,
  });
  assert.ok(q1Match);
  assert.equal(q1Match.answer.includes('Ovules enfermés dans un ovaire'), true);
  assert.deepEqual(q1Match.keywords, ['ovules', 'ovaire', 'fruit']);

  const q2Match = matchCompanionAnswerForQuestion({
    stem: 'Quel tissu assure le transport de la sève brute ?',
    sourceQuestionRef: '1 EMD Botanique 24 25#QROC-Q2',
    companion: answerMap,
  });
  assert.ok(q2Match);
  assert.equal(q2Match.answer.includes('xylème transporte la sève brute'), true);
});

test('Phase 9.10 detectMissingVisualOrContext catches naked questions without flagging self-contained or image-backed stems', () => {
  // 1. Naked TD LIPIDES stem
  const fattyAcids = detectMissingVisualOrContext('Nommer ces acides gras');
  assert.equal(fattyAcids.missing, true);
  assert.ok(fattyAcids.reason === 'anaphoric_missing_data' || fattyAcids.reason === 'bare_imperative');

  // 2. Naked Chimie Analytique stem with "(sens1 ou 2)" distraction
  const redoxEq = detectMissingVisualOrContext(
    "Compléter les équations de ces réactions et indiquer le sens de l'équilibre qui est favorisé (sens1 ou 2)."
  );
  assert.equal(redoxEq.missing, true);

  // 3. Same question WITH inline chemical formulas -> NOT flagged
  const fattyAcidsInline = detectMissingVisualOrContext(
    'Soient les acides gras suivants : C15H31COOH, C17H35COOH — Nommer ces acides gras'
  );
  assert.equal(fattyAcidsInline.missing, false);

  // 4. QCM option reference "ci-dessous" -> NOT flagged
  const qcmCiDessous = detectMissingVisualOrContext(
    'Indiquez les propositions ci-dessous qui sont exactes :',
    [
      { optionText: 'Le glucose est un aldohexose.' },
      { optionText: 'Le fructose est un cétohexose.' },
    ]
  );
  assert.equal(qcmCiDessous.missing, false);

  // 5. Explicit FR & AR visual references -> flagged
  const frVisual = detectMissingVisualOrContext('Analyser le spectre IR ci-dessus.');
  assert.equal(frVisual.missing, true);
  assert.equal(frVisual.reason, 'visual_ref');

  const arVisual = detectMissingVisualOrContext('فسّر المنحنى التالي مع تحديد نقطة التكافؤ.');
  assert.equal(arVisual.missing, true);
  assert.equal(arVisual.reason, 'visual_ref');

  // 6. Attached sourcePageImageId or imageUrl clears the flag
  assert.equal(
    detectMissingVisualOrContext('Nommer ces acides gras', [], {
      sourcePageImageId: 'spage-123',
    }).missing,
    false
  );
  assert.equal(
    detectMissingVisualOrContext('Analyser le spectre IR ci-dessus.', [], {
      imageUrl: 'data:image/webp;base64,AAAA',
    }).missing,
    false
  );

  // 7. Normal self-contained exam questions -> NOT flagged
  assert.equal(
    detectMissingVisualOrContext(
      "Définir la valeur du Km d'une enzyme Michaelienne et préciser son unité habituelle."
    ).missing,
    false
  );
  assert.equal(
    detectMissingVisualOrContext(
      "Calculer le pH d'une solution aqueuse d'acide éthanoïque 0,1 M (pKa = 4,76)."
    ).missing,
    false
  );
});





