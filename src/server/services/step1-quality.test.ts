import crypto from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { auditLog, settings } from '../db/schema';
import { AUTHORITATIVE_PLATFORM_PHASE, AUTHORITATIVE_PLATFORM_PHASE_SETTING } from '../config/platform';
import { AuthService } from './auth-service';
import { CurriculumError, CurriculumService } from './curriculum-service';
import { QuestionService } from './question-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { FlashcardService } from './flashcard-service';
import { RetentionService } from './retention-service';
import { AnalyticsService } from './analytics-service';
import { AdminControlService } from './admin-control-service';
import { createApiApp } from '../../../server';

async function setupStep1Context(initialTimeIso = '2026-11-27T10:00:00.000Z') {
  const nowProvider = () => new Date(Date.parse(initialTimeIso));
  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const authService = new AuthService(conn.db);
  const curriculumService = new CurriculumService(conn);
  const questionService = new QuestionService(conn);
  const practiceService = new PracticeService(conn.db, nowProvider);
  const examService = new ExamService(conn.db, nowProvider);
  const flashcardService = new FlashcardService(conn.db, nowProvider);
  const retentionService = new RetentionService(conn.db, flashcardService, nowProvider);
  const analyticsService = new AnalyticsService(conn.db, nowProvider);
  const adminControlService = new AdminControlService(conn, { nowProvider });

  return {
    conn,
    authService,
    curriculumService,
    questionService,
    practiceService,
    examService,
    flashcardService,
    retentionService,
    analyticsService,
    adminControlService,
    nowProvider,
  };
}

function collectLeafKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectLeafKeys(v as Record<string, unknown>, full));
    } else {
      keys.push(full);
    }
  }
  return keys.sort();
}

function collectLeafStrings(obj: Record<string, unknown>, prefix = ''): Array<{ path: string; value: string }> {
  const entries: Array<{ path: string; value: string }> = [];
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      entries.push(...collectLeafStrings(v as Record<string, unknown>, full));
    } else if (typeof v === 'string') {
      entries.push({ path: full, value: v });
    }
  }
  return entries;
}

test('Admin analytics aggregates question.review_* and question.flagged_from_report audit events accurately', async () => {
  const ctx = await setupStep1Context('2026-11-27T12:00:00.000Z');
  try {
    const admin = await ctx.authService.claimInitialAdmin({
      username: 'step1_admin',
      fullName: 'Admin Step1',
      password: 'Password123!',
    });

    const todayIso = '2026-11-27T09:00:00.000Z';
    const actionsToInsert = [
      { action: 'question.review_approve', targetId: 'q-1' },
      { action: 'question.review_send_to_review', targetId: 'q-2' },
      { action: 'question.review_flag', targetId: 'q-3' },
      { action: 'question.review_reject', targetId: 'q-4' },
      { action: 'question.review_unpublish', targetId: 'q-5' },
      { action: 'question.flagged_from_report', targetId: 'q-6' },
      { action: 'question.bulk_imported', targetId: 'batch-1' },
    ];

    for (const item of actionsToInsert) {
      await ctx.conn.db
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: admin.id,
          action: item.action,
          targetType: 'question',
          targetId: item.targetId,
          metadataJson: '{}',
          createdAt: todayIso,
        })
        .run();
    }

    const adminAnalytics = await ctx.analyticsService.getAdminAnalytics();
    const todaySeries = adminAnalytics.contentReviewActivity.dailySeriesLast14Days.find(
      (d) => d.date === '2026-11-27'
    );
    assert.ok(todaySeries);
    assert.equal(todaySeries.publishedCount, 1);
    assert.equal(todaySeries.reviewedCount, 1);
    assert.equal(todaySeries.flaggedOrRetiredCount, 4);
    assert.equal(todaySeries.importedCount, 1);

    const actionNames = new Set(adminAnalytics.contentReviewActivity.actionsLast30Days.map((a) => a.action));
    assert.ok(actionNames.has('question.review_approve'));
    assert.ok(actionNames.has('question.flagged_from_report'));
  } finally {
    ctx.conn.close();
  }
});

test('Demo seed modules stay faculty-agnostic and curriculum/practice/exams filter cleanly by semester & university scope', async () => {
  const ctx = await setupStep1Context();
  try {
    const admin = await ctx.authService.claimInitialAdmin({
      username: 'curr_admin',
      fullName: 'Curriculum Admin',
      password: 'Password123!',
    });

    const univRows = await ctx.curriculumService.listUniversities();
    assert.ok(univRows.length >= 2);
    const algerUniv = univRows.find((u) => u.code === 'UNIV-ALGER') ?? univRows[0];
    const oranUniv = univRows.find((u) => u.code === 'UNIV-ORAN') ?? univRows[1];

    // 1. All seeded demo modules must have universityId === null and reject assignment
    const allInitialModules = await ctx.curriculumService.listCurriculum(undefined, true);
    const demoModules = allInitialModules.filter((m) => m.isDemoSeed);
    assert.ok(demoModules.length > 0);
    for (const m of demoModules) {
      assert.equal(m.universityId, null);
    }

    await assert.rejects(
      () => ctx.curriculumService.updateModule(admin.id, demoModules[0].id, { universityId: algerUniv.id }),
      (err: unknown) => err instanceof CurriculumError && err.statusCode === 400
    );

    // 2. Create real non-demo faculty-specific & common-core modules
    const algerMod = await ctx.curriculumService.createModule(admin.id, {
      code: 'Y3-ALG-GALEN',
      studyYear: 3,
      semester: 2,
      universityId: algerUniv.id,
      titleFr: 'Pharmacie Galénique Spécifique Alger',
      titleAr: 'الصيدلة الصيدلانية الخاصة بالجزائر',
      descriptionFr: 'Module spécifique Alger S2',
      descriptionAr: 'مقياس خاص بالجزائر السداسي الثاني',
      coefficient: 2,
    });
    assert.equal(algerMod.universityId, algerUniv.id);
    assert.equal(algerMod.semester, 2);
    assert.equal(algerMod.isDemoSeed, false);

    const commonMod = await ctx.curriculumService.createModule(admin.id, {
      code: 'Y3-NAT-TOX',
      studyYear: 3,
      semester: 2,
      universityId: null,
      titleFr: 'Toxicologie Tronc Commun S2',
      titleAr: 'علم السموم جذع مشترك س2',
      descriptionFr: 'Tronc commun S2',
      descriptionAr: 'جذع مشترك السداسي الثاني',
      coefficient: 2,
    });

    // 3. Compatible vs specific vs all filters on CurriculumService
    const algerCompatible = await ctx.curriculumService.listCurriculum(3, false, {
      semester: 2,
      universityId: algerUniv.id,
      universityScope: 'compatible',
    });
    assert.ok(algerCompatible.some((m) => m.id === algerMod.id));
    assert.ok(algerCompatible.some((m) => m.id === commonMod.id));

    const algerSpecific = await ctx.curriculumService.listCurriculum(3, false, {
      semester: 2,
      universityId: algerUniv.id,
      universityScope: 'specific',
    });
    assert.deepEqual(
      algerSpecific.map((m) => m.id),
      [algerMod.id]
    );

    const oranSpecific = await ctx.curriculumService.listCurriculum(3, false, {
      semester: 2,
      universityId: oranUniv.id,
      universityScope: 'specific',
    });
    assert.equal(oranSpecific.length, 0);

    // FTS search respects semester + universityScope
    const ftsOran = await ctx.curriculumService.searchCurriculumFts('Spécifique Alger', 3, {
      semester: 2,
      universityId: oranUniv.id,
      universityScope: 'compatible',
    });
    assert.equal(ftsOran.modules.length, 0);

    const ftsAlger = await ctx.curriculumService.searchCurriculumFts('Spécifique Alger', 3, {
      semester: 2,
      universityId: algerUniv.id,
      universityScope: 'specific',
    });
    assert.equal(ftsAlger.modules.length, 1);

    // 4. Create published questions in both modules and test PracticeService & ExamService filters
    const qAlgerCreated = await ctx.questionService.createQuestion(admin.id, {
      moduleId: algerMod.id,
      chapterId: null,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question spécifique Alger S2',
      explanation: 'Explication Alger',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Juste', isCorrect: true },
        { label: 'B', optionText: 'Faux', isCorrect: false },
      ],
    });
    const qAlger = await ctx.questionService.reviewQuestion(admin.id, qAlgerCreated.id, { decision: 'approve' });

    const qCommonCreated = await ctx.questionService.createQuestion(admin.id, {
      moduleId: commonMod.id,
      chapterId: null,
      questionType: 'QCS',
      scoringMode: 'strict',
      language: 'fr',
      stem: 'Question nationale Tronc Commun S2',
      explanation: 'Explication nationale',
      difficulty: 2,
      options: [
        { label: 'A', optionText: 'Juste', isCorrect: true },
        { label: 'B', optionText: 'Faux', isCorrect: false },
      ],
    });
    const qCommon = await ctx.questionService.reviewQuestion(admin.id, qCommonCreated.id, { decision: 'approve' });

    const studentAlger = await ctx.authService.registerStudent({
      username: 'student_alger_s1',
      fullName: 'Étudiant Alger',
      password: 'Password123!',
      studyYear: 3,
      universityId: algerUniv.id,
    });

    const practiceSpecific = await ctx.practiceService.listPracticePool(studentAlger.id, {
      studyYear: 3,
      semester: 2,
      universityId: algerUniv.id,
      universityScope: 'specific',
    });
    assert.deepEqual(
      practiceSpecific.questions.map((q) => q.id),
      [qAlger.id]
    );

    const practiceCompatibleOran = await ctx.practiceService.listPracticePool(studentAlger.id, {
      studyYear: 3,
      semester: 2,
      universityId: oranUniv.id,
      universityScope: 'compatible',
    });
    assert.deepEqual(
      practiceCompatibleOran.questions.map((q) => q.id),
      [qCommon.id]
    );

    const examSetAlger = await ctx.examService.createExamSet(admin.id, {
      moduleId: algerMod.id,
      universityId: algerUniv.id,
      titleFr: 'Examen Galénique Alger',
      titleAr: 'امتحان الصيدلة الجزائر',
      durationMinutes: 30,
      scoringMode: 'strict',
      questionIds: [qAlger.id],
    });
    await ctx.examService.publishExamSet(admin.id, examSetAlger.id, { isPublished: true });

    const examSetsOranSpecific = await ctx.examService.listExamSets(
      { includeUnpublished: false, studyYear: 3, semester: 2, universityId: oranUniv.id, universityScope: 'specific' }
    );
    assert.equal(examSetsOranSpecific.length, 0);

    const examSetsAlgerSpecific = await ctx.examService.listExamSets(
      { includeUnpublished: false, studyYear: 3, semester: 2, universityId: algerUniv.id, universityScope: 'specific' }
    );
    assert.equal(examSetsAlgerSpecific.length, 1);
    assert.equal(examSetsAlgerSpecific[0].effectiveUniversityId, algerUniv.id);
    assert.equal(examSetsAlgerSpecific[0].semester, 2);
  } finally {
    ctx.conn.close();
  }
});

test('Retention dashboard exposes accurate revisionAvailability when pool is empty vs populated', async () => {
  const ctx = await setupStep1Context();
  try {
    const student = await ctx.authService.registerStudent({
      username: 'rev_student',
      fullName: 'Revision Student',
      password: 'Password123!',
      studyYear: 3,
    });

    const emptyDash = await ctx.retentionService.getLearningDashboard(student.id);
    assert.equal(emptyDash.revisionAvailability.dueFlashcardsCount, 0);
    assert.equal(emptyDash.revisionAvailability.dueMistakesCount, 0);
    assert.equal(emptyDash.revisionAvailability.publishedQuestionsCount, 0);
    assert.equal(emptyDash.revisionAvailability.totalAvailableCount, 0);
    assert.equal(emptyDash.revisionAvailability.canStartSession, false);

    // Create personal deck + 1 flashcard -> availability becomes true
    const deck = await ctx.flashcardService.createDeck(
      student.id,
      {
        titleFr: 'Mon paquet Pharmacie',
        descriptionFr: 'Fiches perso',
      },
      { isOfficial: false }
    );
    await ctx.flashcardService.createFlashcard(student.id, deck.id, {
      frontText: 'Demie-vie plasmatique ?',
      backText: 'Temps nécessaire pour réduire de moitié la concentration plasmatique.',
      language: 'fr',
    });

    const populatedDash = await ctx.retentionService.getLearningDashboard(student.id);
    assert.equal(populatedDash.revisionAvailability.dueFlashcardsCount, 1);
    assert.equal(populatedDash.revisionAvailability.canStartSession, true);
  } finally {
    ctx.conn.close();
  }
});

test('Platform phase metadata is synchronized at Phase 5 across config, DB settings, system health, and /api/health', async () => {
  const ctx = await setupStep1Context();
  const { app } = await createApiApp(ctx.conn, { nowProvider: ctx.nowProvider });
  const server = app.listen(0);

  try {
    const addr = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    assert.equal(AUTHORITATIVE_PLATFORM_PHASE, 5);

    const settingRow = await ctx.conn.db
      .select()
      .from(settings)
      .where(eq(settings.key, 'platform.phase'))
      .get();
    assert.ok(settingRow);
    assert.deepEqual(JSON.parse(settingRow.valueJson), AUTHORITATIVE_PLATFORM_PHASE_SETTING);

    const sysHealth = await ctx.adminControlService.getSystemHealth();
    assert.equal(sysHealth.phase, 5);

    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; phase: number };
    assert.equal(body.status, 'ok');
    assert.equal(body.phase, 5);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.conn.close();
  }
});

test('FR and AR translation bundles have 100% key parity and student-facing copy contains zero internal jargon', () => {
  const frRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/fr.json'), 'utf8')
  ) as Record<string, unknown>;
  const arRaw = JSON.parse(
    fs.readFileSync(path.resolve(process.cwd(), 'src/i18n/messages/ar.json'), 'utf8')
  ) as Record<string, unknown>;

  const frKeys = collectLeafKeys(frRaw);
  const arKeys = collectLeafKeys(arRaw);
  assert.deepEqual(frKeys, arKeys);

  const studentNamespaces = [
    'brand',
    'nav',
    'common',
    'auth',
    'home',
    'practice',
    'exams',
    'revise',
    'library',
    'analytics',
    'profile',
    'report',
  ];

  const forbiddenPatterns = [
    /\bPhase\s*[0-8]\b/i,
    /\bPhases?\s*[0-8]/i,
    /\bFTS5\b/i,
    /\bts-fsrs\b/i,
    /\bPython\b/i,
    /\bearned_score\b/i,
    /\bArgon2id\b/i,
    /\bSQLite\s+WAL\b/i,
  ];

  for (const [localeName, bundle] of [
    ['fr', frRaw],
    ['ar', arRaw],
  ] as const) {
    for (const ns of studentNamespaces) {
      const section = bundle[ns] as Record<string, unknown>;
      assert.ok(section, `Missing student namespace ${ns} in ${localeName}`);
      for (const item of collectLeafStrings(section, ns)) {
        for (const pattern of forbiddenPatterns) {
          assert.equal(
            pattern.test(item.value),
            false,
            `Forbidden internal string matching ${pattern} found in ${localeName}.${item.path}: "${item.value}"`
          );
        }
      }
    }
  }
});
