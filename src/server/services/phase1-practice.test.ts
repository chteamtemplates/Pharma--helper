import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { auditLog, chapters, ingestionItems, ingestionJobs, modules, sources } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionError, QuestionService, computeQuestionContentHash } from './question-service';
import { ImporterService, parseCsvRecords } from './importer-service';
import { PracticeError, PracticeService } from './practice-service';
import {
  ScoringError,
  scoreQuestion,
  scoreQuestionPartial,
  scoreQuestionStrict,
  validateQuestionOptions,
  validateStudentSelection,
} from './scoring-service';
import { createApiApp } from '../../../server';

async function setupPhase1Context() {
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);
  const auth = new AuthService(conn.db);
  const questionService = new QuestionService(conn);
  const importerService = new ImporterService(conn.db);
  const practiceService = new PracticeService(conn.db);

  const pharmacoMod = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.code, 'Y3-PHARMACO-GEN'))
    .get();
  const galeniqueMod = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.code, 'Y3-GALENIQUE'))
    .get();
  const chimMod = await conn.db
    .select()
    .from(modules)
    .where(eq(modules.code, 'Y1-CHIM-GEN'))
    .get();

  assert.ok(pharmacoMod);
  assert.ok(galeniqueMod);
  assert.ok(chimMod);

  const admeChap = (
    await conn.db
      .select()
      .from(chapters)
      .where(eq(chapters.moduleId, pharmacoMod.id))
      .all()
  ).find((c) => c.slug === 'pharmacocinetique-adme');
  assert.ok(admeChap);

  return {
    conn,
    auth,
    questionService,
    importerService,
    practiceService,
    pharmacoMod,
    galeniqueMod,
    chimMod,
    admeChap,
  };
}

test('QCS and QCM option validation & student selection rules', () => {
  // QCS must have exactly 1 correct option
  assert.doesNotThrow(() =>
    validateQuestionOptions('QCS', [
      { label: 'A', optionText: 'Opt A', isCorrect: false },
      { label: 'B', optionText: 'Opt B', isCorrect: true },
      { label: 'C', optionText: 'Opt C', isCorrect: false },
    ])
  );

  assert.throws(
    () =>
      validateQuestionOptions('QCS', [
        { label: 'A', optionText: 'Opt A', isCorrect: true },
        { label: 'B', optionText: 'Opt B', isCorrect: true },
      ]),
    (err: unknown) => err instanceof ScoringError && err.code === 'INVALID_QCS_CORRECT_COUNT'
  );

  assert.throws(
    () =>
      validateQuestionOptions('QCS', [
        { label: 'A', optionText: 'Opt A', isCorrect: false },
        { label: 'B', optionText: 'Opt B', isCorrect: false },
      ]),
    (err: unknown) => err instanceof ScoringError && err.code === 'INVALID_QCS_CORRECT_COUNT'
  );

  // QCM allows multiple correct options (>= 1), rejects 0 correct
  assert.doesNotThrow(() =>
    validateQuestionOptions('QCM', [
      { label: 'A', optionText: 'Opt A', isCorrect: true },
      { label: 'B', optionText: 'Opt B', isCorrect: false },
      { label: 'C', optionText: 'Opt C', isCorrect: true },
      { label: 'D', optionText: 'Opt D', isCorrect: false },
      { label: 'E', optionText: 'Opt E', isCorrect: true },
    ])
  );

  assert.throws(
    () =>
      validateQuestionOptions('QCM', [
        { label: 'A', optionText: 'Opt A', isCorrect: false },
        { label: 'B', optionText: 'Opt B', isCorrect: false },
      ]),
    (err: unknown) => err instanceof ScoringError && err.code === 'INVALID_QCM_CORRECT_COUNT'
  );

  // Student QCS cannot select multiple options
  assert.throws(
    () => validateStudentSelection('QCS', ['A', 'B'], ['A', 'B', 'C', 'D']),
    (err: unknown) => err instanceof ScoringError && err.code === 'INVALID_QCS_SELECTION'
  );

  // Student selection normalizes labels and rejects unknown options
  assert.deepEqual(validateStudentSelection('QCM', ['c', 'a', 'c'], ['A', 'B', 'C', 'D']), [
    'A',
    'C',
  ]);
  assert.throws(
    () => validateStudentSelection('QCM', ['E'], ['A', 'B', 'C', 'D']),
    (err: unknown) => err instanceof ScoringError && err.code === 'UNKNOWN_OPTION_LABEL'
  );
});

test('Strict scoring remains binary 1/0 and QCS remains strictly single-answer', () => {
  assert.deepEqual(scoreQuestionStrict(['A', 'C'], ['C', 'A']), {
    isCorrect: true,
    earnedScore: 1,
    maxScore: 1,
  });
  assert.deepEqual(scoreQuestionStrict(['A', 'C'], ['A']), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });
  assert.deepEqual(scoreQuestionStrict(['A', 'C'], ['A', 'B', 'C']), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });
  assert.deepEqual(scoreQuestionStrict(['A', 'C'], []), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });

  // Strict mode on QCM via scoreQuestion preserves exact-match-only 1/0
  assert.deepEqual(scoreQuestion('strict', 'QCM', ['A', 'C'], ['A'], 4), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });

  // QCS with partial flag delegates to strict binary 1/0
  assert.deepEqual(scoreQuestion('partial', 'QCS', ['B'], ['B'], 4), {
    isCorrect: true,
    earnedScore: 1,
    maxScore: 1,
  });
  assert.deepEqual(scoreQuestion('partial', 'QCS', ['B'], ['A'], 4), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });
});

test('Approved partial-credit QCM formula satisfies all edge cases and precision rules', () => {
  // 1. Selecting no options -> 0
  assert.deepEqual(scoreQuestionPartial(['A', 'C'], [], 4), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });

  // 2. Selecting all correct options and no incorrect options -> full credit (1)
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'C'], ['C', 'A'], 4), {
    isCorrect: true,
    earnedScore: 1,
    maxScore: 1,
  });

  // 3. Selecting every option when W > 0 -> must equal 0 (C/C - W/W = 0)
  for (const [correct, total] of [
    [['A'], 2],
    [['A', 'C'], 4],
    [['A', 'B', 'D'], 5],
    [['A', 'B', 'C', 'D'], 5],
  ] as Array<[Array<'A' | 'B' | 'C' | 'D' | 'E'>, number]>) {
    const allLabels = (['A', 'B', 'C', 'D', 'E'] as const).slice(0, total);
    const res = scoreQuestion('partial', 'QCM', correct, allLabels, total);
    assert.equal(res.isCorrect, false);
    assert.equal(res.earnedScore, 0);
  }

  // 4. Clamping negative values to 0 when (w / W) > (c / C)
  // C=2 ({A, C}), W=2 ({B, D}): picking 1 wrong ({B}) -> 0 - 0.5 -> clamped to 0
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'C'], ['B'], 4), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });
  // C=3 ({A, B, D}), W=2 ({C, E}): picking {A, C} -> 1/3 - 1/2 = -1/6 -> clamped to 0
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'B', 'D'], ['A', 'C'], 5), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });

  // 5. Exact worked fractional examples (>= 4 decimal places precision)
  // 4 options, C=2 ({A, C}), W=2 ({B, D}):
  // {A} -> 1/2 - 0 = 0.5
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'C'], ['A'], 4), {
    isCorrect: false,
    earnedScore: 0.5,
    maxScore: 1,
  });
  // {A, B} -> 1/2 - 1/2 = 0
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'C'], ['A', 'B'], 4), {
    isCorrect: false,
    earnedScore: 0,
    maxScore: 1,
  });
  // {A, B, C} -> 2/2 - 1/2 = 0.5
  assert.deepEqual(scoreQuestion('partial', 'QCM', ['A', 'C'], ['A', 'B', 'C'], 4), {
    isCorrect: false,
    earnedScore: 0.5,
    maxScore: 1,
  });

  // 5 options, C=3 ({A, B, D}), W=2 ({C, E}):
  // {A} -> 1/3 = 0.333333
  const oneOfThree = scoreQuestion('partial', 'QCM', ['A', 'B', 'D'], ['A'], 5);
  assert.equal(oneOfThree.isCorrect, false);
  assert.equal(oneOfThree.earnedScore, 0.333333);

  // {A, B} -> 2/3 = 0.666667
  const twoOfThree = scoreQuestion('partial', 'QCM', ['A', 'B', 'D'], ['A', 'B'], 5);
  assert.equal(twoOfThree.isCorrect, false);
  assert.equal(twoOfThree.earnedScore, 0.666667);

  // {A, B, C} -> 2/3 - 1/2 = 1/6 = 0.166667
  const twoMinusOne = scoreQuestion('partial', 'QCM', ['A', 'B', 'D'], ['A', 'B', 'C'], 5);
  assert.equal(twoMinusOne.isCorrect, false);
  assert.equal(twoMinusOne.earnedScore, 0.166667);

  // 6. W = 0 case (all options correct): no incorrect-option penalty
  const allCorrectPartial = scoreQuestion('partial', 'QCM', ['A', 'B', 'C', 'D'], ['A', 'C'], 4);
  assert.equal(allCorrectPartial.isCorrect, false);
  assert.equal(allCorrectPartial.earnedScore, 0.5);

  const allCorrectFull = scoreQuestion(
    'partial',
    'QCM',
    ['A', 'B', 'C', 'D'],
    ['A', 'B', 'C', 'D'],
    4
  );
  assert.equal(allCorrectFull.isCorrect, true);
  assert.equal(allCorrectFull.earnedScore, 1);

  const allCorrectEmpty = scoreQuestion('partial', 'QCM', ['A', 'B', 'C'], [], 3);
  assert.equal(allCorrectEmpty.isCorrect, false);
  assert.equal(allCorrectEmpty.earnedScore, 0);
});

test('Duplicate detection via content_hash normalizes whitespace and casing', async () => {
  const ctx = await setupPhase1Context();
  try {
    const modUser = await ctx.auth.claimInitialAdmin({
      username: 'admin.test',
      password: 'StrongPassword123',
      fullName: 'Dr Admin',
      studyYear: 6,
    });

    const hash1 = computeQuestionContentHash({
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCS',
      language: 'fr',
      stem: '  Quelle est la   clairance ? ',
      options: [
        { label: 'A', optionText: 'CL = Dose / AUC' },
        { label: 'B', optionText: 'CL = Vd * t1/2' },
      ],
    });
    const hash2 = computeQuestionContentHash({
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCS',
      language: 'fr',
      stem: 'quelle est la clairance ?',
      options: [
        { label: 'B', optionText: 'cl = vd * t1/2' },
        { label: 'A', optionText: 'cl = dose / auc' },
      ],
    });
    assert.equal(hash1, hash2);

    await ctx.questionService.createQuestion(modUser.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      language: 'fr',
      stem: 'Quelle est la clairance rénale ?',
      explanation: 'Définition synthétique.',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'CL = Dose / AUC', isCorrect: true },
        { label: 'B', optionText: 'CL = Vd * Cmax', isCorrect: false },
      ],
    });

    await assert.rejects(
      () =>
        ctx.questionService.createQuestion(modUser.id, {
          moduleId: ctx.pharmacoMod.id,
          questionType: 'QCS',
          language: 'fr',
          stem: '  quelle  est la clairance rénale ? ',
          explanation: 'Doublon.',
          difficulty: 2,
          options: [
            { label: 'A', optionText: 'cl = dose / auc', isCorrect: true },
            { label: 'B', optionText: 'cl = vd * cmax', isCorrect: false },
          ],
        }),
      (err: unknown) => err instanceof QuestionError && err.code === 'DUPLICATE_QUESTION'
    );
  } finally {
    ctx.conn.close();
  }
});

test('CSV and JSON bulk importer validates rows, detects duplicates, preserves provenance, and stages strictly as in_review', async () => {
  const ctx = await setupPhase1Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'chief.mod',
      password: 'StrongPassword123',
      fullName: 'Chief Moderator',
      studyYear: 6,
    });

    // Test RFC-4180 semicolon parsing with quoted delimiters
    const semicolonParsed = parseCsvRecords(
      'a;b;c\n"un;deux";trois;"quatre"'
    );
    assert.equal(semicolonParsed.length, 1);
    assert.deepEqual(semicolonParsed[0], { a: 'un;deux', b: 'trois', c: 'quatre' });

    const csvPayload = [
      'module_code,chapter_slug,question_type,language,stem,option_a,option_b,option_c,option_d,correct_options,explanation,difficulty,source_question_ref',
      'Y3-PHARMACO-GEN,pharmacocinetique-adme,QCS,fr,"[Test] Biodisponibilité absolue ?",CL,F,Vd,T1/2,B,"F = AUC_po / AUC_iv",2,ref-1',
      // Duplicate inside the same CSV batch
      'Y3-PHARMACO-GEN,pharmacocinetique-adme,QCS,fr,"[Test]   biodisponibilité absolue ?",cl,f,vd,t1/2,B,"Doublon",2,ref-1-dup',
      // Invalid QCS with 2 correct options
      'Y3-PHARMACO-GEN,pharmacocinetique-adme,QCS,fr,"[Test] Invalid QCS",Opt A,Opt B,Opt C,,"A,B","Bad QCS",3,ref-bad',
      // Valid QCM
      'Y3-GALENIQUE,comprimes-enrobage,QCM,fr,"[Test] Contrôles des comprimés :",Dureté,Friabilité,Ébullition,Désagrégation,"A,B,D","Pharmacopée",3,ref-2',
    ].join('\n');

    const preview = await ctx.importerService.previewImport({
      format: 'csv',
      content: csvPayload,
      sourceName: 'Annales Test 2026',
      licenseStatus: 'university_authorized',
    });

    assert.equal(preview.totalRows, 4);
    assert.equal(preview.validCount, 2);
    assert.equal(preview.duplicateCount, 1);
    assert.equal(preview.invalidCount, 1);
    assert.equal(preview.items[2].status, 'invalid');

    const commit = await ctx.importerService.commitImport(admin.id, {
      format: 'csv',
      content: csvPayload,
      sourceName: 'Annales Test 2026',
      licenseStatus: 'university_authorized',
    });

    assert.equal(commit.importedCount, 2);
    assert.equal(commit.publishedCount, 0);

    // Check provenance rows (sources, ingestion_jobs, ingestion_items)
    const jobRow = await ctx.conn.db
      .select()
      .from(ingestionJobs)
      .where(eq(ingestionJobs.id, commit.jobId))
      .get();
    assert.ok(jobRow);
    assert.equal(jobRow.status, 'completed');
    const summary = JSON.parse(jobRow.summaryJson) as {
      totalRows: number;
      validCount: number;
      duplicateCount: number;
      invalidCount: number;
    };
    assert.equal(summary.totalRows, 4);
    assert.equal(summary.validCount, 2);
    assert.equal(summary.duplicateCount, 1);
    assert.equal(summary.invalidCount, 1);

    const jobItems = await ctx.conn.db
      .select()
      .from(ingestionItems)
      .where(eq(ingestionItems.jobId, commit.jobId))
      .all();
    assert.equal(jobItems.length, 2);
    assert.ok(
      jobItems.every((item) => {
        const payload = JSON.parse(item.rawPayloadJson) as { questionId?: string };
        return item.reviewStatus === 'pending' && Boolean(payload.questionId);
      })
    );

    const sourceRows = await ctx.conn.db.select().from(sources).all();
    assert.equal(sourceRows.length, 1);
    assert.equal(sourceRows[0].name, 'Annales Test 2026');

    // Imported questions MUST NOT be visible in student practice pool yet
    const student = await ctx.auth.registerStudent({
      username: 'sara.y3',
      password: 'StrongPassword123',
      fullName: 'Sara Student',
      studyYear: 3,
    });
    const studentPoolBeforeApproval = await ctx.practiceService.listPracticePool(student.id, {});
    assert.equal(studentPoolBeforeApproval.totalMatching, 0);

    // JSON import (including labeled options object format & DB duplicate detection)
    const jsonPayload = JSON.stringify([
      // DB duplicate of ref-1
      {
        module_code: 'Y3-PHARMACO-GEN',
        question_type: 'QCS',
        stem: '[Test] Biodisponibilité absolue ?',
        options: { A: 'CL', B: 'F', C: 'Vd', D: 'T1/2' },
        correct_options: 'B',
      },
      // New Arabic QCS question
      {
        module_code: 'Y1-CHIM-GEN',
        chapter_slug: 'equilibres-acido-basiques',
        question_type: 'QCS',
        language: 'ar',
        stem: '[اختبار] ما هي معادلة هندرسون هاسلبالخ؟',
        options: [
          { label: 'A', optionText: 'pH = pKa + log([A-]/[HA])', isCorrect: true },
          { label: 'B', optionText: 'pH = pKa - log([A-]/[HA])', isCorrect: false },
        ],
        explanation: 'علاقة الحمض الضعيف والقاعدة المرافقة.',
        difficulty: 1,
      },
    ]);

    const jsonCommit = await ctx.importerService.commitImport(admin.id, {
      format: 'json',
      content: jsonPayload,
    });
    assert.equal(jsonCommit.importedCount, 1);
    assert.equal(jsonCommit.duplicateCount, 1);
    assert.equal(jsonCommit.publishedCount, 0);

    // FTS5 search in staff queue works
    const ftsMatches = await ctx.questionService.listQuestionsForStaff({
      search: 'Biodisponibilité',
    });
    assert.equal(ftsMatches.length, 1);
    assert.equal(ftsMatches[0].status, 'in_review');
  } finally {
    ctx.conn.close();
  }
});

test('Practice engine protects answer privacy, grades server-side, tracks history, bookmarks, filters, and mistake lifecycle', async () => {
  const ctx = await setupPhase1Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'admin.chief',
      password: 'StrongPassword123',
      fullName: 'Admin Chief',
      studyYear: 6,
    });
    const student = await ctx.auth.registerStudent({
      username: 'karim.y3',
      password: 'StrongPassword123',
      fullName: 'Karim Y3',
      studyYear: 3,
    });

    const q1 = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      chapterId: ctx.admeChap.id,
      questionType: 'QCS',
      language: 'fr',
      stem: '[Synthétique] Paramètre ADME représentant le volume apparent :',
      explanation: 'Le volume de distribution Vd relie la quantité de médicament à sa concentration plasmatique.',
      difficulty: 2,
      sourceQuestionRef: 'EXAM-2024-Q1',
      options: [
        { label: 'A', optionText: 'Clairance', isCorrect: false },
        { label: 'B', optionText: 'Volume de distribution (Vd)', isCorrect: true },
        { label: 'C', optionText: 'Biodisponibilité', isCorrect: false },
        { label: 'D', optionText: 'Constante ke', isCorrect: false },
      ],
    });

    const q2 = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCM',
      language: 'fr',
      stem: '[Synthétique] Voies entérales d’administration :',
      explanation: 'Les voies orale et rectale appartiennent aux voies entérales.',
      difficulty: 4,
      options: [
        { label: 'A', optionText: 'Voie orale (per os)', isCorrect: true },
        { label: 'B', optionText: 'Voie intraveineuse', isCorrect: false },
        { label: 'C', optionText: 'Voie rectale', isCorrect: true },
        { label: 'D', optionText: 'Voie intramusculaire', isCorrect: false },
      ],
    });

    const q3Draft = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.chimMod.id,
      questionType: 'QCS',
      language: 'fr',
      stem: '[Synthétique] Question non publiée Y1 :',
      explanation: 'Doit rester cachée.',
      difficulty: 1,
      options: [
        { label: 'A', optionText: 'Oui', isCorrect: true },
        { label: 'B', optionText: 'Non', isCorrect: false },
      ],
    });

    // Cannot practice unpublished questions directly
    await assert.rejects(
      () =>
        ctx.practiceService.startPracticeAttempt(student.id, {
          questionIds: [q1.id, q3Draft.id],
        }),
      (err: unknown) => err instanceof PracticeError && err.statusCode === 404
    );

    // Approve q1 and q2; keep q3Draft in_review
    const approved1 = await ctx.questionService.reviewQuestion(admin.id, q1.id, {
      decision: 'approve',
      note: 'Verified key',
    });
    assert.equal(approved1.status, 'published');
    await ctx.questionService.reviewQuestion(admin.id, q2.id, { decision: 'approve' });

    // Audit log recorded review decisions
    const logs = await ctx.conn.db.select().from(auditLog).all();
    assert.ok(logs.some((l) => l.action === 'question.review_approve' && l.targetId === q1.id));

    // Pool filtering checks (year, chapter, type, difficulty)
    const poolAll = await ctx.practiceService.listPracticePool(student.id, { studyYear: 3 });
    assert.equal(poolAll.totalMatching, 2);

    // PRIVACY CHECK: listPracticePool never includes isCorrect, correctLabels, or explanation
    const serializedPool = JSON.stringify(poolAll);
    assert.equal(serializedPool.includes('isCorrect'), false);
    assert.equal(serializedPool.includes('correctLabels'), false);
    assert.equal(serializedPool.includes('explanation'), false);
    assert.equal(serializedPool.includes('concentration plasmatique'), false);

    assert.equal(
      (
        await ctx.practiceService.listPracticePool(student.id, {
          studyYear: 3,
          chapterId: ctx.admeChap.id,
        })
      ).totalMatching,
      1
    );
    assert.equal(
      (
        await ctx.practiceService.listPracticePool(student.id, {
          studyYear: 3,
          questionType: 'QCM',
          difficulty: 4,
        })
      ).totalMatching,
      1
    );

    // Start attempt
    const started = await ctx.practiceService.startPracticeAttempt(student.id, {
      studyYear: 3,
      questionType: 'all',
    });
    assert.equal(started.attempt.status, 'in_progress');
    assert.equal(started.items.length, 2);

    // PRIVACY CHECK: unanswered attempt items never leak correct answers or explanations
    const serializedStarted = JSON.stringify(started);
    assert.equal(serializedStarted.includes('correctLabels'), false);
    assert.equal(serializedStarted.includes('concentration plasmatique'), false);
    assert.equal(serializedStarted.includes('voies entérales'), false);
    assert.equal(started.items[0].isCorrect, null);

    // Submit WRONG answer for q1 (QCS)
    const ans1 = await ctx.practiceService.submitPracticeAnswer(student.id, started.attempt.id, {
      questionId: q1.id,
      selectedLabels: ['A'],
    });
    assert.equal(ans1.isCorrect, false);
    assert.equal(ans1.earnedScore, 0);
    assert.deepEqual(ans1.correctLabels, ['B']);
    assert.ok(ans1.explanation.includes('volume de distribution'));
    assert.equal(ans1.attempt.status, 'in_progress');
    assert.equal(ans1.attempt.answeredCount, 1);
    assert.equal(ans1.attempt.correctCount, 0);

    // Check partial privacy in getAttemptDetail: q1 reveals answer/explanation, q2 still hidden
    const midDetail = await ctx.practiceService.getAttemptDetail(student.id, started.attempt.id);
    const midQ1 = midDetail.items.find((i) => i.question.id === q1.id)!;
    const midQ2 = midDetail.items.find((i) => i.question.id === q2.id)!;
    assert.deepEqual(midQ1.correctLabels, ['B']);
    assert.equal(midQ2.correctLabels, undefined);
    assert.equal(midQ2.explanation, undefined);

    // Submit RIGHT answer for q2 (QCM) -> auto-submits attempt since all 2 answered
    const ans2 = await ctx.practiceService.submitPracticeAnswer(student.id, started.attempt.id, {
      questionId: q2.id,
      selectedLabels: ['C', 'A'],
    });
    assert.equal(ans2.isCorrect, true);
    assert.equal(ans2.earnedScore, 1);
    assert.equal(ans2.attempt.status, 'submitted');
    assert.equal(ans2.attempt.scorePercent, 50);

    // Bookmarks lifecycle
    await ctx.practiceService.addBookmark(student.id, { questionId: q2.id, note: 'À retenir' });
    await ctx.practiceService.addBookmark(student.id, { questionId: q2.id, note: 'Updated note' });
    const bookmarksList = await ctx.practiceService.listBookmarkedQuestions(student.id);
    assert.equal(bookmarksList.length, 1);
    assert.equal(bookmarksList[0].note, 'Updated note');
    assert.equal(JSON.stringify(bookmarksList).includes('correctLabels'), false);
    assert.equal(
      (await ctx.practiceService.listPracticePool(student.id, { filter: 'bookmarked' })).totalMatching,
      1
    );

    // Incorrect list & Retry Incorrect lifecycle (open -> learning -> mastered)
    const incorrectBefore = await ctx.practiceService.listIncorrectQuestions(student.id);
    assert.equal(incorrectBefore.length, 1);
    assert.equal(incorrectBefore[0].question.id, q1.id);
    assert.equal(incorrectBefore[0].mistakeStatus, 'open');

    // Retry 1: answer q1 correctly -> transitions to 'learning' (consecutiveCorrect = 1)
    const retry1 = await ctx.practiceService.startPracticeAttempt(student.id, { filter: 'incorrect' });
    assert.equal(retry1.items.length, 1);
    await ctx.practiceService.submitPracticeAnswer(student.id, retry1.attempt.id, {
      questionId: q1.id,
      selectedLabels: ['B'],
    });
    const incorrectMid = await ctx.practiceService.listIncorrectQuestions(student.id);
    assert.equal(incorrectMid.length, 1);
    assert.equal(incorrectMid[0].mistakeStatus, 'learning');
    assert.equal(incorrectMid[0].consecutiveCorrect, 1);

    // Retry 2: answer q1 correctly again -> transitions to 'mastered' and leaves active incorrect list
    const retry2 = await ctx.practiceService.startPracticeAttempt(student.id, { filter: 'incorrect' });
    await ctx.practiceService.submitPracticeAnswer(student.id, retry2.attempt.id, {
      questionId: q1.id,
      selectedLabels: ['B'],
    });
    const incorrectAfter = await ctx.practiceService.listIncorrectQuestions(student.id);
    assert.equal(incorrectAfter.length, 0);

    // Unseen filter is now 0 since both q1 and q2 were answered
    assert.equal(
      (
        await ctx.practiceService.listPracticePool(student.id, { studyYear: 3, filter: 'unseen' })
      ).totalMatching,
      0
    );

    // Practice history lists all 3 attempts newest first
    const history = await ctx.practiceService.listPracticeHistory(student.id);
    assert.equal(history.length, 3);

    // Remove bookmark
    await ctx.practiceService.removeBookmark(student.id, q2.id);
    assert.equal((await ctx.practiceService.listBookmarkedQuestions(student.id)).length, 0);
  } finally {
    ctx.conn.close();
  }
});

test('HTTP RBAC & privacy: students receive 403 on staff routes while moderators can review and publish', async () => {
  const ctx = await setupPhase1Context();
  const { app } = await createApiApp(ctx.conn);
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // 1. Claim admin & create session cookie
    const claimRes = await fetch(`${baseUrl}/api/auth/claim-admin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'admin.http',
        password: 'StrongPassword123',
        fullName: 'HTTP Admin',
        studyYear: 6,
      }),
    });
    assert.equal(claimRes.status, 201);
    const adminCookie = claimRes.headers.get('set-cookie')!.split(';')[0];

    // 2. Register student A (promoted to moderator) and student B (remains student)
    const modReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'mod.http',
        password: 'StrongPassword123',
        fullName: 'Moderator HTTP',
        studyYear: 5,
      }),
    });
    assert.equal(modReg.status, 201);
    const modCookie = modReg.headers.get('set-cookie')!.split(';')[0];
    const modBody = (await modReg.json()) as { user: { id: string } };

    const promoteRes = await fetch(`${baseUrl}/api/admin/users/${modBody.user.id}/role`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        cookie: adminCookie,
        origin: baseUrl,
      },
      body: JSON.stringify({ role: 'moderator' }),
    });
    assert.equal(promoteRes.status, 200);

    // Re-login moderator after role change (role change revokes prior sessions)
    const modLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: 'mod.http', password: 'StrongPassword123' }),
    });
    assert.equal(modLogin.status, 200);
    const activeModCookie = modLogin.headers.get('set-cookie')!.split(';')[0];

    const stuReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: baseUrl },
      body: JSON.stringify({
        username: 'stu.http',
        password: 'StrongPassword123',
        fullName: 'Student HTTP',
        studyYear: 3,
      }),
    });
    assert.equal(stuReg.status, 201);
    const studentCookie = stuReg.headers.get('set-cookie')!.split(';')[0];

    // Student MUST receive 403 on all staff question & import endpoints
    const forbiddenGet = await fetch(`${baseUrl}/api/staff/questions`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(forbiddenGet.status, 403);

    const forbiddenImport = await fetch(`${baseUrl}/api/staff/questions/import/preview`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: studentCookie, origin: baseUrl },
      body: JSON.stringify({ format: 'json', content: '[]' }),
    });
    assert.equal(forbiddenImport.status, 403);

    // Moderator CANNOT access admin-only user management
    const modForbiddenAdmin = await fetch(`${baseUrl}/api/admin/users`, {
      headers: { cookie: activeModCookie },
    });
    assert.equal(modForbiddenAdmin.status, 403);

    // Moderator creates a question -> starts as in_review -> NOT visible to student
    const createQRes = await fetch(`${baseUrl}/api/staff/questions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: activeModCookie, origin: baseUrl },
      body: JSON.stringify({
        moduleId: ctx.pharmacoMod.id,
        questionType: 'QCS',
        language: 'fr',
        stem: '[HTTP] Question test RBAC ?',
        explanation: 'Explication cachée avant validation.',
        difficulty: 2,
        options: [
          { label: 'A', optionText: 'Choix A', isCorrect: true },
          { label: 'B', optionText: 'Choix B', isCorrect: false },
        ],
      }),
    });
    assert.equal(createQRes.status, 201);
    const createdBody = (await createQRes.json()) as { question: { id: string; status: string } };
    assert.equal(createdBody.question.status, 'draft');

    // Student cannot approve question (403)
    const studentApproveAttempt = await fetch(
      `${baseUrl}/api/staff/questions/${createdBody.question.id}/review`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: studentCookie, origin: baseUrl },
        body: JSON.stringify({ decision: 'approve' }),
      }
    );
    assert.equal(studentApproveAttempt.status, 403);

    // Student pool is still 0
    const poolBefore = (await (
      await fetch(`${baseUrl}/api/practice/questions?year=3`, {
        headers: { cookie: studentCookie },
      })
    ).json()) as { totalMatching: number };
    assert.equal(poolBefore.totalMatching, 0);

    // Moderator approves & publishes question
    const modApprove = await fetch(
      `${baseUrl}/api/staff/questions/${createdBody.question.id}/review`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: activeModCookie, origin: baseUrl },
        body: JSON.stringify({ decision: 'approve' }),
      }
    );
    assert.equal(modApprove.status, 200);

    // Student sees 1 question without answer or explanation leaked
    const poolAfterRes = await fetch(`${baseUrl}/api/practice/questions?year=3`, {
      headers: { cookie: studentCookie },
    });
    assert.equal(poolAfterRes.status, 200);
    const poolAfterText = await poolAfterRes.text();
    assert.equal(poolAfterText.includes('Explication cachée avant validation'), false);
    assert.equal(poolAfterText.includes('isCorrect'), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.conn.close();
  }
});

test('Partial-credit QCM scoring persists 4+ decimal precision and keeps attempt history consistent', async () => {
  const ctx = await setupPhase1Context();
  try {
    const admin = await ctx.auth.claimInitialAdmin({
      username: 'partial.admin',
      password: 'StrongPassword123',
      fullName: 'Partial Admin',
      studyYear: 6,
    });
    const student = await ctx.auth.registerStudent({
      username: 'partial.student',
      password: 'StrongPassword123',
      fullName: 'Partial Student',
      studyYear: 3,
    });

    // Q1: Partial QCM with 5 options (C=3: A,B,D; W=2: C,E)
    const qPartial = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCM',
      scoringMode: 'partial',
      language: 'fr',
      stem: '[Synthétique] QCM notation partielle (5 propositions) :',
      explanation: 'Les bonnes réponses sont A, B et D.',
      difficulty: 3,
      options: [
        { label: 'A', optionText: 'Option A', isCorrect: true },
        { label: 'B', optionText: 'Option B', isCorrect: true },
        { label: 'C', optionText: 'Option C', isCorrect: false },
        { label: 'D', optionText: 'Option D', isCorrect: true },
        { label: 'E', optionText: 'Option E', isCorrect: false },
      ],
    });
    assert.equal(qPartial.scoringMode, 'partial');
    await ctx.questionService.reviewQuestion(admin.id, qPartial.id, { decision: 'approve' });

    // Q2: Strict QCM (C=2: A,C; W=2: B,D)
    const qStrict = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCM',
      scoringMode: 'strict',
      language: 'fr',
      stem: '[Synthétique] QCM notation stricte :',
      explanation: 'Les bonnes réponses sont A et C.',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Opt A', isCorrect: true },
        { label: 'B', optionText: 'Opt B', isCorrect: false },
        { label: 'C', optionText: 'Opt C', isCorrect: true },
        { label: 'D', optionText: 'Opt D', isCorrect: false },
      ],
    });
    await ctx.questionService.reviewQuestion(admin.id, qStrict.id, { decision: 'approve' });

    // Q3: QCS created with 'partial' request must normalize to 'strict'
    const qQcs = await ctx.questionService.createQuestion(admin.id, {
      moduleId: ctx.pharmacoMod.id,
      questionType: 'QCS',
      scoringMode: 'partial',
      language: 'fr',
      stem: '[Synthétique] QCS toujours strict :',
      explanation: 'Réponse B.',
      difficulty: 1,
      options: [
        { label: 'A', optionText: 'Faux', isCorrect: false },
        { label: 'B', optionText: 'Vrai', isCorrect: true },
      ],
    });
    assert.equal(qQcs.scoringMode, 'strict');
    await ctx.questionService.reviewQuestion(admin.id, qQcs.id, { decision: 'approve' });

    // Start mixed attempt
    const started = await ctx.practiceService.startPracticeAttempt(student.id, {
      questionIds: [qPartial.id, qStrict.id, qQcs.id],
    });

    // Submit Q1 (partial): select A, B, C -> 2/3 - 1/2 = 1/6 = 0.166667
    const r1 = await ctx.practiceService.submitPracticeAnswer(student.id, started.attempt.id, {
      questionId: qPartial.id,
      selectedLabels: ['A', 'B', 'C'],
    });
    assert.equal(r1.isCorrect, false);
    assert.equal(r1.earnedScore, 0.166667);
    assert.equal(r1.attempt.earnedPoints, 0.166667);
    assert.equal(r1.attempt.scorePercent, 16.6667);

    // Submit Q2 (strict): select A only -> 0
    const r2 = await ctx.practiceService.submitPracticeAnswer(student.id, started.attempt.id, {
      questionId: qStrict.id,
      selectedLabels: ['A'],
    });
    assert.equal(r2.isCorrect, false);
    assert.equal(r2.earnedScore, 0);
    assert.equal(r2.attempt.earnedPoints, 0.166667);

    // Submit Q3 (QCS): select B -> 1
    const r3 = await ctx.practiceService.submitPracticeAnswer(student.id, started.attempt.id, {
      questionId: qQcs.id,
      selectedLabels: ['B'],
    });
    assert.equal(r3.isCorrect, true);
    assert.equal(r3.earnedScore, 1);
    assert.equal(r3.attempt.status, 'submitted');
    assert.equal(r3.attempt.correctCount, 1);
    assert.equal(r3.attempt.earnedPoints, 1.166667);
    // (1.166667 / 3) * 100 = 38.8889
    assert.equal(r3.attempt.scorePercent, 38.8889);

    // History and attempt detail must match submitted calculation
    const history = await ctx.practiceService.listPracticeHistory(student.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].earnedPoints, 1.166667);
    assert.equal(history[0].scorePercent, 38.8889);
    assert.equal(history[0].correctCount, 1);

    const detail = await ctx.practiceService.getAttemptDetail(student.id, started.attempt.id);
    assert.equal(detail.attempt.earnedPoints, 1.166667);
    assert.equal(detail.attempt.scorePercent, 38.8889);
    assert.equal(detail.items[0].earnedScore, 0.166667);
    assert.equal(detail.items[1].earnedScore, 0);
    assert.equal(detail.items[2].earnedScore, 1);

    // Partial-credit (< 1) question is still tracked in mistakes until answered 100% correctly
    const mistakes = await ctx.practiceService.listIncorrectQuestions(student.id);
    assert.equal(mistakes.length, 2);
  } finally {
    ctx.conn.close();
  }
});
