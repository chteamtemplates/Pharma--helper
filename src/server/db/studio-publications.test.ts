import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { createApiApp } from '../../../server';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';
import { SESSION_COOKIE_NAME } from '../auth/middleware';
import { RevisionHubService } from '../services/revision-hub-service';
import {
  StudioPublicationService,
  ensurePublicationSchema,
} from '../services/studio-publication-service';

function copyMigrationsBefore(targetName: string): { dir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-pub-mig-'));
  const realDir = getMigrationsDir();
  for (const file of fs.readdirSync(realDir).sort()) {
    if (file.endsWith('.sql') && file < targetName) {
      fs.copyFileSync(path.join(realDir, file), path.join(tmpDir, file));
    }
  }
  return {
    dir: tmpDir,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

function setupLocalMemoryEnv() {
  const prev = {
    DATABASE_PROVIDER: process.env.DATABASE_PROVIDER,
    SQLITE_PATH: process.env.SQLITE_PATH,
    TURSO_DATABASE_URL: process.env.TURSO_DATABASE_URL,
    TURSO_AUTH_TOKEN: process.env.TURSO_AUTH_TOKEN,
  };
  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  return () => {
    if (prev.DATABASE_PROVIDER === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prev.DATABASE_PROVIDER;
    if (prev.SQLITE_PATH === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prev.SQLITE_PATH;
    if (prev.TURSO_DATABASE_URL === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prev.TURSO_DATABASE_URL;
    if (prev.TURSO_AUTH_TOKEN === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prev.TURSO_AUTH_TOKEN;
  };
}

async function seedStudioFixture(conn: Awaited<ReturnType<typeof createDatabase>>) {
  // Ensure lazy Study Studio tables exist (created on-demand by study-studio-routes.ts in prod)
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS "study_sources" (
      "id" text PRIMARY KEY NOT NULL,
      "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE cascade,
      "title" text NOT NULL,
      "module_name" text,
      "source_hash" text NOT NULL,
      "extracted_text" text NOT NULL,
      "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS "study_artifacts" (
      "id" text PRIMARY KEY NOT NULL,
      "source_id" text NOT NULL REFERENCES "study_sources"("id") ON DELETE cascade,
      "type" text NOT NULL CHECK ("type" IN ('mindmap', 'flashcards', 'quiz', 'summary')),
      "language" text NOT NULL CHECK ("language" IN ('fr', 'ar', 'en', 'mix')) DEFAULT 'fr',
      "payload_json" text NOT NULL,
      "created_at" text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    )
  `);

  await conn.execute(
    `INSERT INTO users (id, username, password_hash, full_name, role, study_year, is_active)
     VALUES
       ('u-admin', 'admin.pub', 'hash', 'Admin Pub', 'admin', 2, 1),
       ('u-mod', 'mod.pub', 'hash', 'Mod Pub', 'moderator', 2, 1),
       ('u-stu', 'stu.pub', 'hash', 'Student Pub', 'student', 2, 1)`
  );

  await conn.execute(
    `INSERT INTO modules (id, code, slug, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
     VALUES ('mod-pharm', 'PHARM3', 'pharmacologie', 3, 1, 's1', 'Pharmacologie', 'علم الأدوية', 4, 1, 1)`
  );

  await conn.execute(
    `INSERT INTO revision_resources (id, module_id, type, title, chapter_order, file_url, file_format, is_published)
     VALUES ('res-ch1', 'mod-pharm', 'cours', 'Chapitre 1 — Pharmacocinétique', 1, 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view', 'pdf', 1)`
  );

  await conn.execute(
    `INSERT INTO questions (id, module_id, resource_id, question_type, scoring_mode, language, stem, status)
     VALUES ('q-existing', 'mod-pharm', 'res-ch1', 'QCS', 'strict', 'fr', 'Question existante pré-migration', 'published')`
  );

  await conn.execute(
    `INSERT INTO study_sources (id, user_id, title, module_name, source_hash, extracted_text)
     VALUES ('src-admin-1', 'u-admin', 'Cours Pharmacocinétique', 'Pharmacologie', 'hash-admin-1', 'Contenu source de pharmacocinétique ADME.')`
  );

  const quizPayload = JSON.stringify({
    questions: [
      {
        question: 'Que signifie ADME en pharmacocinétique ?',
        options: [
          'Absorption, Distribution, Métabolisme, Élimination',
          'Activation, Diffusion, Migration, Excrétion',
          'Absorption, Dilution, Médiation, Évaluation',
          'Adsorption, Distribution, Mutation, Élimination',
        ],
        correctIndex: 0,
        explanation: 'ADME décrit les 4 étapes du devenir du médicament dans l’organisme.',
        sourceQuote: 'Pharmacocinétique ADME',
      },
      {
        question: 'Quel organe est le site principal du métabolisme hépatique ?',
        options: ['Rein', 'Foie', 'Poumon', 'Rate'],
        correctIndex: 1,
        explanation: 'Le foie contient les enzymes CYP450 responsables du métabolisme.',
        sourceQuote: 'Métabolisme hépatique CYP450',
      },
      {
        question: 'Question faible à ignorer ?',
        options: ['A', 'B', 'C', 'D'],
        correctIndex: 2,
        explanation: 'Question non sélectionnée par l’admin.',
        sourceQuote: 'Extrait',
      },
    ],
  });

  const summaryPayload = JSON.stringify({
    hookTitle: 'Pharmacocinétique : le voyage du médicament (ADME)',
    storyIntro: 'كل دواء يمر عبر 4 مراحل أساسية تسمى ADME لفهم فعاليته وسميته.',
    bigPicture: 'الامتصاص ثم التوزيع ثم الاستقلاب ثم الإطراح.',
    keyTakeaways: [
      'Biodisponibilité (F) : fraction atteignant la circulation systémique.',
      'Effet de premier passage hépatique via CYP450.',
      'Demi-vie plasmatique (t1/2) détermine l’intervalle posologique.',
    ],
    whyItMatters: 'موضوع متكرر جداً في امتحانات علم الأدوية.',
  });

  await conn.execute(
    `INSERT INTO study_artifacts (id, source_id, type, language, payload_json)
     VALUES
       ('art-quiz-1', 'src-admin-1', 'quiz', 'mix', ?),
       ('art-sum-1', 'src-admin-1', 'summary', 'mix', ?)`,
    [quizPayload, summaryPayload]
  );

  // Second summary owned by admin for replacement test
  const summaryPayload2 = JSON.stringify({
    hookTitle: 'Pharmacocinétique V2 — Version révisée',
    storyIntro: 'نسخة محدّثة من الملخص للطلبة.',
    bigPicture: 'ADME مع التأكيد على الحسابات.',
    keyTakeaways: [
      'Volume de distribution (Vd)',
      'Clairance totale (CL)',
      'Équation t1/2 = 0.693 × Vd / CL',
    ],
    whyItMatters: 'أساسي لحل التمارين الحسابية.',
  });
  await conn.execute(
    `INSERT INTO study_artifacts (id, source_id, type, language, payload_json)
     VALUES ('art-sum-2', 'src-admin-1', 'summary', 'fr', ?)`,
    [summaryPayload2]
  );
}

test('0027_studio_chapter_publications preserves existing data and ensurePublicationSchema is idempotent', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const pre = copyMigrationsBefore('0027_studio_chapter_publications.sql');
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, pre.dir);
    await seedStudioFixture(conn);

    const applied = await runMigrations(conn, getMigrationsDir());
    assert.ok(applied.includes('0027_studio_chapter_publications.sql'));

    // Re-running migrations and schema guard must be completely idempotent
    const appliedAgain = await runMigrations(conn, getMigrationsDir());
    assert.deepEqual(appliedAgain, []);
    await ensurePublicationSchema(conn);

    const existingQ = await conn.queryGet<{ stem: string }>(
      `SELECT stem FROM questions WHERE id = 'q-existing'`
    );
    assert.equal(existingQ?.stem, 'Question existante pré-migration');
  } finally {
    conn.close();
    pre.cleanup();
    restoreEnv();
  }
});

test('StudioPublicationService handles selected/edited QCM publish, duplicate prevention, summary replace, Hub live stats, and safe unpublish', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, getMigrationsDir());
    await seedStudioFixture(conn);

    const pubService = new StudioPublicationService(conn);
    const hubService = new RevisionHubService(conn);

    // Search resources returns live linkedQcmCount (1 existing) and hasPublishedSummary false
    const initialSearch = await pubService.searchResources({ q: 'Pharmacocinétique' });
    assert.equal(initialSearch.resources.length, 1);
    assert.equal(initialSearch.resources[0].linkedQcmCount, 1);
    assert.equal(initialSearch.resources[0].hasPublishedSummary, false);

    // Publish only indices [0, 1] with inline edit on index 1
    const firstPub = await pubService.publishArtifact('art-quiz-1', 'u-admin', {
      resourceId: 'res-ch1',
      selectedIndices: [0, 1],
      editedItems: [
        {
          index: 1,
          question: 'Quel organe assure principalement le métabolisme (CYP450) ?',
          explanation: 'Le foie (CYP450) est l’organe clé du métabolisme.',
        },
      ],
    });
    assert.equal(firstPub.publishedCount, 2);
    assert.equal(firstPub.skippedDuplicates, 0);
    assert.equal(firstPub.linkedQcmCount, 3);

    // Verify edited question and mapping in questions table
    const editedRow = await conn.queryGet<{
      stem: string;
      module_id: string;
      resource_id: string;
      language: string;
      question_type: string;
      status: string;
    }>(
      `SELECT stem, module_id, resource_id, language, question_type, status
       FROM questions WHERE stem LIKE '%CYP450%'`
    );
    assert.equal(editedRow?.module_id, 'mod-pharm');
    assert.equal(editedRow?.resource_id, 'res-ch1');
    assert.equal(editedRow?.language, 'fr'); // 'mix' mapped cleanly to valid CHECK ('fr','ar')
    assert.equal(editedRow?.question_type, 'QCS');
    assert.equal(editedRow?.status, 'published');

    // Duplicate prevention: republishing index 0 must skip it without inserting a duplicate
    const repub = await pubService.publishArtifact('art-quiz-1', 'u-admin', {
      resourceId: 'res-ch1',
      selectedIndices: [0],
    });
    assert.equal(repub.publishedCount, 0);
    assert.equal(repub.skippedDuplicates, 1);
    assert.equal(repub.linkedQcmCount, 3);

    // Before summary publish, student summary read returns null
    const emptySum = await pubService.getPublishedSummaryForResource('res-ch1');
    assert.equal(emptySum.summary, null);

    // Publish summary ('mix')
    const sumPub = await pubService.publishArtifact('art-sum-1', 'u-admin', {
      resourceId: 'res-ch1',
      replaceSummary: true,
    });
    assert.equal(sumPub.hasPublishedSummary, true);
    assert.equal(sumPub.summaryLanguage, 'mix');
    assert.equal(sumPub.replacedExisting, false);

    // RevisionHub detail reflects live linkedQuestionCount = 3, hasPublishedSummary = true, summaryLanguage = 'mix'
    const modDetail = await hubService.getModuleDetailBySlug('u-stu', 'pharmacologie');
    assert.equal(modDetail.resources.cours[0].linkedQuestionCount, 3);
    assert.equal(modDetail.resources.cours[0].hasPublishedSummary, true);
    assert.equal(modDetail.resources.cours[0].summaryLanguage, 'mix');

    // Student reads summary
    const readSum = await pubService.getPublishedSummaryForResource('res-ch1');
    assert.equal(readSum.summary?.language, 'mix');
    assert.equal(readSum.summary?.payload?.hookTitle, 'Pharmacocinétique : le voyage du médicament (ADME)');

    // Reject duplicate summary when replaceSummary = false
    await assert.rejects(
      () =>
        pubService.publishArtifact('art-sum-2', 'u-admin', {
          resourceId: 'res-ch1',
          replaceSummary: false,
        }),
      (err: unknown) => err instanceof Error && /already exists/i.test(err.message)
    );

    // Replace summary atomically with replaceSummary = true
    const sumReplace = await pubService.publishArtifact('art-sum-2', 'u-admin', {
      resourceId: 'res-ch1',
      replaceSummary: true,
    });
    assert.equal(sumReplace.replacedExisting, true);
    assert.equal(sumReplace.summaryLanguage, 'fr');

    const replacedRead = await pubService.getPublishedSummaryForResource('res-ch1');
    assert.equal(replacedRead.summary?.title, 'Pharmacocinétique V2 — Version révisée');

    // Unpublish summary removes it cleanly
    const unpubSum = await pubService.unpublish(sumReplace.publication.id);
    assert.equal(unpubSum.removedSummary, true);
    const afterUnpubSum = await pubService.getPublishedSummaryForResource('res-ch1');
    assert.equal(afterUnpubSum.summary, null);

    // Safe quiz unpublish: simulate student history on one published question
    const trackedQs = await conn.queryAll<{ question_id: string }>(
      `SELECT question_id FROM studio_published_questions WHERE publication_id = ?`,
      [firstPub.publication.id]
    );
    assert.equal(trackedQs.length, 2);
    const attemptedQId = trackedQs[0].question_id;
    const unattemptedQId = trackedQs[1].question_id;

    await conn.execute(
      `INSERT INTO user_question_state (user_id, question_id, wrong_count, correct_count, is_bookmarked)
       VALUES ('u-stu', ?, 1, 0, 0)`,
      [attemptedQId]
    );

    const unpubQuiz = await pubService.unpublish(firstPub.publication.id);
    assert.equal(unpubQuiz.deletedQuestionsCount, 1);
    assert.equal(unpubQuiz.retiredQuestionsCount, 1);
    assert.equal(unpubQuiz.linkedQcmCount, 1); // Only q-existing remains published!

    const attemptedAfter = await conn.queryGet<{ status: string }>(
      `SELECT status FROM questions WHERE id = ?`,
      [attemptedQId]
    );
    assert.equal(attemptedAfter?.status, 'retired');

    const unattemptedAfter = await conn.queryGet<{ id: string }>(
      `SELECT id FROM questions WHERE id = ?`,
      [unattemptedQId]
    );
    assert.equal(unattemptedAfter, undefined);

    // Pre-existing question untouched
    const existingAfter = await conn.queryGet<{ status: string }>(
      `SELECT status FROM questions WHERE id = 'q-existing'`
    );
    assert.equal(existingAfter?.status, 'published');
  } finally {
    conn.close();
    restoreEnv();
  }
});

test('HTTP RBAC strictly enforces 401/403 on admin studio publication routes while allowing authenticated summary reads', async () => {
  const restoreEnv = setupLocalMemoryEnv();
  const conn = await createDatabase(':memory:');
  await runMigrations(conn, getMigrationsDir());
  await seedStudioFixture(conn);

  const { app, authService } = await createApiApp(conn, {
    skipStartupReconciliation: true,
  });

  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', resolve));
  const { port } = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const adminSession = await authService.createSession('u-admin');
    const modSession = await authService.createSession('u-mod');
    const stuSession = await authService.createSession('u-stu');

    const cookieFor = (token: string) => `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`;

    // 1. Unauthenticated -> 401
    const unauthSearch = await fetch(`${baseUrl}/api/admin/studio/resources/search?q=pharma`);
    assert.equal(unauthSearch.status, 401);

    const unauthPublish = await fetch(`${baseUrl}/api/admin/studio/artifacts/art-quiz-1/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ resourceId: 'res-ch1' }),
    });
    assert.equal(unauthPublish.status, 401);

    const unauthSummary = await fetch(`${baseUrl}/api/revision/resources/res-ch1/summary`);
    assert.equal(unauthSummary.status, 401);

    // 2. Student -> 403 on all admin studio endpoints
    const stuSearch = await fetch(`${baseUrl}/api/admin/studio/resources/search?q=pharma`, {
      headers: { Cookie: cookieFor(stuSession.rawToken) },
    });
    assert.equal(stuSearch.status, 403);

    const stuPublish = await fetch(`${baseUrl}/api/admin/studio/artifacts/art-quiz-1/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieFor(stuSession.rawToken),
      },
      body: JSON.stringify({ resourceId: 'res-ch1' }),
    });
    assert.equal(stuPublish.status, 403);

    const stuListPubs = await fetch(
      `${baseUrl}/api/admin/studio/artifacts/art-quiz-1/publications`,
      { headers: { Cookie: cookieFor(stuSession.rawToken) } }
    );
    assert.equal(stuListPubs.status, 403);

    // 3. Moderator -> 403 (strictly admin:console only)
    const modPublish = await fetch(`${baseUrl}/api/admin/studio/artifacts/art-quiz-1/publish`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: baseUrl,
        Cookie: cookieFor(modSession.rawToken),
      },
      body: JSON.stringify({ resourceId: 'res-ch1' }),
    });
    assert.equal(modPublish.status, 403);

    // 4. Admin -> 200 search + publish summary + list publications
    const adminSearch = await fetch(`${baseUrl}/api/admin/studio/resources/search?q=pharma`, {
      headers: { Cookie: cookieFor(adminSession.rawToken) },
    });
    assert.equal(adminSearch.status, 200);

    const adminPublishSum = await fetch(
      `${baseUrl}/api/admin/studio/artifacts/art-sum-1/publish`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: cookieFor(adminSession.rawToken),
        },
        body: JSON.stringify({ resourceId: 'res-ch1', replaceSummary: true }),
      }
    );
    assert.equal(adminPublishSum.status, 200);
    const pubJson = (await adminPublishSum.json()) as {
      publication: { id: string };
      hasPublishedSummary: boolean;
    };
    assert.equal(pubJson.hasPublishedSummary, true);

    // 5. Authenticated student CAN read the published summary
    const stuSummary = await fetch(`${baseUrl}/api/revision/resources/res-ch1/summary`, {
      headers: { Cookie: cookieFor(stuSession.rawToken) },
    });
    assert.equal(stuSummary.status, 200);
    const sumJson = (await stuSummary.json()) as {
      summary: { language: string; title: string } | null;
    };
    assert.equal(sumJson.summary?.language, 'mix');

    // 6. Student cannot delete publication -> 403
    const stuDelete = await fetch(
      `${baseUrl}/api/admin/studio/publications/${encodeURIComponent(pubJson.publication.id)}`,
      {
        method: 'DELETE',
        headers: {
          Origin: baseUrl,
          Cookie: cookieFor(stuSession.rawToken),
        },
      }
    );
    assert.equal(stuDelete.status, 403);

    // 7. Admin can unpublish -> 200
    const adminDelete = await fetch(
      `${baseUrl}/api/admin/studio/publications/${encodeURIComponent(pubJson.publication.id)}`,
      {
        method: 'DELETE',
        headers: {
          Origin: baseUrl,
          Cookie: cookieFor(adminSession.rawToken),
        },
      }
    );
    assert.equal(adminDelete.status, 200);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
    conn.close();
    restoreEnv();
  }
});
