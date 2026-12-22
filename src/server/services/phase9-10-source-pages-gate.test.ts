import test from 'node:test';
import assert from 'node:assert/strict';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { modules, questionSourcePages, questions } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import { SourcePageService } from './source-page-service';
import { PracticeService } from './practice-service';
import { ExamService } from './exam-service';
import { RetentionService } from './retention-service';
import { FlashcardService } from './flashcard-service';
import { AiTutorError, AiTutorService, type AiInputPart } from './ai-tutor-service';

const SAMPLE_VALID_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=';
const SAMPLE_SECONDARY_WEBP_DATA_URL =
  'data:image/webp;base64,UklGRiIAAABXRUJQVlA4TBYAAAAvAAAAAAfQ//73v/+BiOh/AAA=';

test('Phase 9.10 end-to-end: shared source-page dedupe, non-destructive quarantine, hard student/publish gates, and multimodal AI solver', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  try {
    const auth = new AuthService(conn);
    const admin = await auth.claimInitialAdmin({
      username: 'phase910.admin',
      fullName: 'Phase 9.10 Admin',
      password: 'AdminPassword12345',
    });
    const student = await auth.registerStudent({
      username: 'phase910.student',
      fullName: 'Phase 9.10 Student',
      password: 'StudentPassword12345',
      studyYear: 2,
    });

    const mod = await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).get();
    assert.ok(mod);

    const qs = new QuestionService(conn);
    const sourcePages = new SourcePageService(conn.db);
    const practice = new PracticeService(conn);
    const exams = new ExamService(conn);
    const retention = new RetentionService(conn, new FlashcardService(conn));

    // Create 1 valid standalone question + 2 naked questions that will share one PDF page
    const validQ = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: "Calculer le pH d'une solution d'acide éthanoïque 0,1 M (pKa = 4,76).",
      modelAnswer: 'pH = 2,88',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await qs.reviewQuestion(admin.id, validQ.id, { decision: 'approve' });

    const naked1 = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Nommer ces acides gras',
      modelAnswer: 'Acide palmitique et acide oléique',
      explanation: 'Note originale conservée',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    const naked2 = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: "Compléter les équations de ces réactions et indiquer le sens de l'équilibre qui est favorisé (sens1 ou 2).",
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      difficulty: 2,
      initialStatus: 'in_review',
    });

    // Hard publish gate blocks publishing naked question without attached image
    await assert.rejects(
      () => qs.reviewQuestion(admin.id, naked1.id, { decision: 'approve' }),
      /diagram|image|schéma|missing/i
    );

    // Simulate legacy pre-Phase-9.10 published naked rows (bypassing publish gate directly via DB)
    await conn.db
      .update(questions)
      .set({ status: 'published', hasOfficialCorrige: true })
      .where(eq(questions.id, naked1.id));
    await conn.db
      .update(questions)
      .set({
        status: 'published',
        hasOfficialCorrige: false,
        aiSolution: 'Solution IA existante préservée',
      })
      .where(eq(questions.id, naked2.id));

    // Hard Student API Gate MUST hide naked published questions even BEFORE audit runs
    const practiceAttempt = await practice.startPracticeAttempt(student.id, {
      moduleIds: [mod.id],
      questionType: 'QROC',
      questionCount: 10,
    });
    const practiceIds = practiceAttempt.items.map((it) => it.question.id);
    assert.deepEqual(practiceIds, [validQ.id]);

    const examRes = await exams.startRandomExamAttempt(student.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      questionCount: 1,
      durationMinutes: 15,
    });
    const examIds = examRes.items.map((it) => it.question.id);
    assert.deepEqual(examIds, [validQ.id]);

    const revRes = await retention.createRevisionSession(student.id, 2, {
      durationMinutes: 10,
      moduleId: mod.id,
    });
    const revIds = revRes.items
      .map((it) => it.question?.id)
      .filter((id): id is string => Boolean(id));
    assert.ok(revIds.includes(validQ.id));
    assert.equal(revIds.includes(naked1.id), false);
    assert.equal(revIds.includes(naked2.id), false);

    // AI Solver returns strict 422 incomplete_stem for naked question without image
    const aiCalls: Array<{ input: string | AiInputPart[] }> = [];
    const aiTutor = new AiTutorService(conn.db, async (params) => {
      aiCalls.push({ input: params.input });
      return '### 1. Analyse du support\nAcide palmitique ($C_{16:0}$).';
    });

    await assert.rejects(
      () => aiTutor.solveQuestion({ questionId: naked2.id }),
      (err: unknown) =>
        err instanceof AiTutorError &&
        err.statusCode === 422 &&
        err.code === 'incomplete_stem'
    );

    // Non-destructive startup/on-demand quarantine audit
    const audit = await sourcePages.auditAndQuarantineNakedPublishedQuestions(admin.id);
    assert.equal(audit.quarantinedCount, 2);
    assert.equal(audit.officialQuarantinedCount, 1);
    assert.equal(audit.sansCorrigeQuarantinedCount, 1);

    const afterNaked1 = await conn.db.select().from(questions).where(eq(questions.id, naked1.id)).get();
    const afterNaked2 = await conn.db.select().from(questions).where(eq(questions.id, naked2.id)).get();
    assert.equal(afterNaked1?.status, 'in_review');
    assert.ok(afterNaked1?.explanation.includes('[missing_diagram]'));
    assert.equal(afterNaked1?.modelAnswer, 'Acide palmitique et acide oléique');
    assert.equal(afterNaked2?.status, 'in_review');
    assert.equal(afterNaked2?.aiSolution, 'Solution IA existante préservée');
    assert.equal(afterNaked2?.hasOfficialCorrige, false);

    // Attach ONE shared source page image to BOTH naked questions -> deduplicated into 1 row
    const attach1 = await sourcePages.attachSourcePage(admin.id, {
      driveFileId: 'drive-file-td-lipides',
      pageNumber: 1,
      imageDataUrl: SAMPLE_VALID_WEBP_DATA_URL,
      mimeType: 'image/webp',
      width: 1000,
      height: 1400,
      questionIds: [naked1.id, naked2.id],
    });
    assert.equal(attach1.linkedQuestionCount, 2);
    assert.equal(attach1.deduplicated, false);

    // Re-attaching the exact same (driveFileId, pageNumber) reuses the same row
    const attachDup = await sourcePages.attachSourcePage(admin.id, {
      driveFileId: 'drive-file-td-lipides',
      pageNumber: 1,
      imageDataUrl: SAMPLE_VALID_WEBP_DATA_URL,
      mimeType: 'image/webp',
      questionId: naked1.id,
    });
    assert.equal(attachDup.sourcePageId, attach1.sourcePageId);
    assert.equal(attachDup.deduplicated, true);

    const pageRows = await conn.db.select().from(questionSourcePages).all();
    assert.equal(pageRows.length, 1);

    // Attach optional secondary page to naked1
    await sourcePages.attachSourcePage(admin.id, {
      driveFileId: 'drive-file-td-lipides',
      pageNumber: 2,
      imageDataUrl: SAMPLE_SECONDARY_WEBP_DATA_URL,
      mimeType: 'image/webp',
      questionId: naked1.id,
      attachAsSecondary: true,
    });

    // Now naked1 passes the Hard Publish Gate!
    await qs.reviewQuestion(admin.id, naked1.id, { decision: 'approve' });
    const staffNaked1 = (await qs.listQuestionsForStaff({ moduleId: mod.id, status: 'published' })).find(
      (q) => q.id === naked1.id
    );
    assert.ok(staffNaked1);
    assert.equal(staffNaked1.attachedImageUrl, SAMPLE_VALID_WEBP_DATA_URL);
    assert.equal(staffNaked1.secondaryImageUrl, SAMPLE_SECONDARY_WEBP_DATA_URL);

    // Multimodal AI Solver now succeeds and sends the attached source-page image parts!
    await conn.db
      .update(questions)
      .set({ status: 'published', explanation: '', aiSolution: null, aiSolutionUpdatedAt: null })
      .where(eq(questions.id, naked2.id));
    await aiTutor.solveQuestion({ questionId: naked2.id });
    assert.equal(aiCalls.length, 1);
    assert.ok(Array.isArray(aiCalls[0]!.input));
    const sentParts = aiCalls[0]!.input as AiInputPart[];
    assert.equal(sentParts[0]!.type, 'text');
    assert.ok(sentParts.some((p) => p.type === 'image'));

    // Detaching image from published naked1 auto-quarantines it back to in_review
    const detached = await sourcePages.updateQuestionSourcePage(admin.id, naked1.id, {
      action: 'detach',
    });
    assert.equal(detached.quarantinedToInReview, true);
    const recheck = await conn.db.select().from(questions).where(eq(questions.id, naked1.id)).get();
    assert.equal(recheck?.status, 'in_review');
  } finally {
    await conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
  }
});
