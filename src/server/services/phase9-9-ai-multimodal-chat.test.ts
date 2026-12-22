import test from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { createDatabase } from '../db/client';
import { runMigrations } from '../db/migrate';
import { seedDatabase } from '../db/seed';
import { modules } from '../db/schema';
import { AuthService } from './auth-service';
import { QuestionService } from './question-service';
import {
  AiTutorError,
  AiTutorService,
  parseStudentImageDataUrl,
  type AiInputPart,
} from './ai-tutor-service';
import { createApiApp } from '../../../server';

const SAMPLE_VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('Phase 9.9 parseStudentImageDataUrl validates allowed formats and rejects malformed/oversized inputs', () => {
  assert.equal(parseStudentImageDataUrl(null), null);
  assert.equal(parseStudentImageDataUrl('   '), null);

  const parsed = parseStudentImageDataUrl(SAMPLE_VALID_PNG_DATA_URL);
  assert.ok(parsed);
  assert.equal(parsed.mimeType, 'image/png');
  assert.ok(parsed.data.length > 32);

  // image/jpg normalizes to image/jpeg
  const jpegParsed = parseStudentImageDataUrl(
    'data:image/jpg;base64,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
  );
  assert.equal(jpegParsed?.mimeType, 'image/jpeg');

  assert.throws(
    () => parseStudentImageDataUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),
    (err: unknown) => err instanceof AiTutorError && err.code === 'INVALID_IMAGE_FORMAT'
  );

  assert.throws(
    () => parseStudentImageDataUrl(`data:image/png;base64,${'A'.repeat(2_900_000)}`),
    (err: unknown) => err instanceof AiTutorError && err.code === 'IMAGE_TOO_LARGE'
  );
});

test('Phase 9.9 AiTutorService supports multimodal attempt image grading and askFollowUp without mutating canonical ai_solution', async () => {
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
      username: 'phase99.admin',
      fullName: 'Phase 9.9 Admin',
      password: 'AdminPassword12345',
    });

    const mod = await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).get();
    assert.ok(mod);

    const qs = new QuestionService(conn);
    const qroc = await qs.createQuestion(admin.id, {
      moduleId: mod.id,
      questionType: 'QROC',
      language: 'fr',
      stem: 'Écrire la constante d’équilibre K de la réaction acide-base Acide₁ + Base₂ ⇌ Base₁ + Acide₂.',
      modelAnswer: '',
      explanation: '[answer_key_needs_verification]',
      difficulty: 2,
      initialStatus: 'in_review',
    });
    await qs.promoteUnverifiedQrocsToSansCorrigePool(admin.id);

    const calls: Array<{ system_instruction: string; input: string | AiInputPart[] }> = [];
    const aiTutor = new AiTutorService(conn.db, async (params) => {
      calls.push({ system_instruction: params.system_instruction, input: params.input });
      if (Array.isArray(params.input)) {
        return '### 5. Analyse de votre réponse\nVotre croquis est juste : $$K = 10^{\\text{pK}_{a2} - \\text{pK}_{a1}}$$.';
      }
      if (params.input.includes('Question de suivi')) {
        return 'Pour obtenir $K$, on multiplie numérateur et dénominateur par $[\\text{H}_3\\text{O}^+]$.';
      }
      return '### 1. Rappel du cours\n$$K = \\frac{[\\text{Base}_1][\\text{Acide}_2]}{[\\text{Acide}_1][\\text{Base}_2]}$$';
    });

    // 1. Canonical solve caches canonical ai_solution and enforces KaTeX instructions
    const canonical = await aiTutor.solveQuestion({ questionId: qroc.id });
    assert.equal(canonical.cached, false);
    assert.ok(calls[0]!.system_instruction.includes('KaTeX'));

    // 2. Multimodal image attempt sends [text, image] parts and does NOT overwrite canonical ai_solution
    const imageEval = await aiTutor.solveQuestion({
      questionId: qroc.id,
      studentAttempt: 'Voici mon croquis de la constante K.',
      studentAttemptImageDataUrl: SAMPLE_VALID_PNG_DATA_URL,
    });
    assert.equal(imageEval.cached, false);
    assert.ok(Array.isArray(calls[1]!.input));
    const parts = calls[1]!.input as AiInputPart[];
    assert.equal(parts[0]!.type, 'text');
    assert.equal(parts[1]!.type, 'image');
    assert.ok(imageEval.solution.includes('Votre croquis est juste'));

    // Canonical solution remains unchanged when requested again
    const canonicalAgain = await aiTutor.solveQuestion({ questionId: qroc.id });
    assert.equal(canonicalAgain.cached, true);
    assert.equal(canonicalAgain.solution, canonical.solution);

    // 3. Follow-up Q&A works and leaves canonical ai_solution untouched
    const followUp = await aiTutor.askFollowUp({
      questionId: qroc.id,
      message: 'Pourquoi passe-t-on aux pKa ?',
      history: [{ role: 'user', content: 'Salut' }],
      canonicalSolution: canonical.solution,
    });
    assert.ok(followUp.reply.includes('H}_3'));

    const canonicalStillCached = await aiTutor.solveQuestion({ questionId: qroc.id });
    assert.equal(canonicalStillCached.cached, true);
    assert.equal(canonicalStillCached.solution, canonical.solution);
  } finally {
    await conn.close();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
  }
});

test('Phase 9.9 HTTP POST /api/questions/:id/ai-chat enforces auth, validates payload, and returns 503 when GEMINI_API_KEY is absent', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.GEMINI_API_KEY;

  const conn = await createDatabase(':memory:');
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const auth = new AuthService(conn);
  const admin = await auth.claimInitialAdmin({
    username: 'phase99.http.admin',
    fullName: 'Phase 9.9 HTTP Admin',
    password: 'AdminPassword12345',
  });
  const student = await auth.registerStudent({
    username: 'phase99.http.student',
    fullName: 'Phase 9.9 HTTP Student',
    password: 'StudentPassword12345',
    studyYear: 2,
  });

  const mod = await conn.db.select().from(modules).where(eq(modules.studyYear, 2)).get();
  assert.ok(mod);
  const qs = new QuestionService(conn);
  const qroc = await qs.createQuestion(admin.id, {
    moduleId: mod.id,
    questionType: 'QROC',
    language: 'fr',
    stem: 'Calculer le pH d’une solution d’acide fort 0.01 M.',
    modelAnswer: 'pH = 2',
    difficulty: 1,
    initialStatus: 'in_review',
  });
  await qs.reviewQuestion(admin.id, qroc.id, { decision: 'approve' });

  const { app } = await createApiApp(conn, { skipStartupReconciliation: true });
  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Unauthenticated rejected
    const unauth = await fetch(`${baseUrl}/api/questions/${qroc.id}/ai-chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ message: 'Expliquer pH = -log(C)' }),
    });
    assert.equal(unauth.status, 401);

    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ username: student.username, password: 'StudentPassword12345' }),
    });
    assert.equal(loginRes.status, 200);
    const cookie = loginRes.headers.get('set-cookie')?.split(';')[0] ?? '';

    // Empty message rejected with 400
    const badBody = await fetch(`${baseUrl}/api/questions/${qroc.id}/ai-chat`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ message: '' }),
    });
    assert.equal(badBody.status, 400);

    // Valid follow-up request returns strict 503 when GEMINI_API_KEY missing
    const noKeyRes = await fetch(`${baseUrl}/api/questions/${qroc.id}/ai-chat`, {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json', origin: baseUrl },
      body: JSON.stringify({ message: 'Comment calculer le pH ?' }),
    });
    assert.equal(noKeyRes.status, 503);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await conn.close();
    if (prevKey !== undefined) process.env.GEMINI_API_KEY = prevKey;
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
  }
});
