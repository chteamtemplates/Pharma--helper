import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { eq } from 'drizzle-orm';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';
import { questions, userQuestionState } from './schema';
import { recordQuestionOutcomeTx } from '../services/retention-service';
import {
  RevisionHubService,
  backfillMissingModuleSlugs,
  slugifyModuleName,
} from '../services/revision-hub-service';

function copyMigrationsBefore(targetName: string): { dir: string; cleanup: () => void } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-rev-mig-'));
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

test('0025_revision_hub migration preserves existing rows and powers Error Bank & Révision Hub API service', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;

  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const pre = copyMigrationsBefore('0025_revision_hub.sql');
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, pre.dir);

    // Seed pre-existing rows before 0025
    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year)
       VALUES ('u-rev-1', 'student.rev', 'hash', 'Student Rev', 'student', 2)`
    );
    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active)
       VALUES ('mod-chimie', 'CHIM2', 2, 1, 's1', 'Chimie Analytique', 'الكيمياء التحليلية', 3, 1, 1)`
    );
    await conn.execute(
      `INSERT INTO questions (id, module_id, question_type, scoring_mode, language, stem, status)
       VALUES ('q-rev-1', 'mod-chimie', 'QCS', 'strict', 'fr', 'Quel est le pH de une solution neutre à 25°C ?', 'published')`
    );
    await conn.execute(
      `INSERT INTO question_options (id, question_id, label, option_text, is_correct, sort_order)
       VALUES ('opt-1', 'q-rev-1', 'A', '7', 1, 0), ('opt-2', 'q-rev-1', 'B', '5', 0, 1)`
    );

    // Apply 0025_revision_hub.sql
    const applied = await runMigrations(conn, getMigrationsDir());
    assert.ok(applied.includes('0025_revision_hub.sql'));

    // Re-running migrations is idempotent
    const appliedAgain = await runMigrations(conn, getMigrationsDir());
    assert.deepEqual(appliedAgain, []);

    // Verify existing rows preserved
    const modCheck = await conn.queryGet<{ title_fr: string; slug: string | null }>(
      `SELECT title_fr, slug FROM modules WHERE id = 'mod-chimie'`
    );
    assert.equal(modCheck?.title_fr, 'Chimie Analytique');
    assert.equal(modCheck?.slug ?? null, null);

    // Admin creates a Drive-backed resource and rejects javascript: URLs
    const hub = new RevisionHubService(conn);
    await assert.rejects(() =>
      hub.adminCreateResource({
        moduleId: 'mod-chimie',
        type: 'cours',
        title: 'Bad XSS Link',
        fileUrl: 'javascript:alert(1)',
      })
    );

    const driveId = '1ZyXwVuTsRqPoNmLkJiHgFeDcBa_98765';
    const createdRes = await hub.adminCreateResource({
      moduleId: 'mod-chimie',
      type: 'cours',
      title: 'Chapitre 1 — Acides & Bases',
      chapterOrder: 1,
      fileUrl: `https://drive.google.com/file/d/${driveId}/view?usp=sharing`,
      correctionUrl: `https://drive.google.com/open?id=${driveId}`,
      fileFormat: 'pdf',
      isPublished: true,
    });
    assert.equal(createdRes?.previewUrl, `https://drive.google.com/file/d/${driveId}/preview`);
    assert.equal(
      createdRes?.downloadUrl,
      `https://drive.google.com/uc?export=download&id=${driveId}`
    );
    assert.equal(
      createdRes?.correctionUrl,
      `https://drive.google.com/file/d/${driveId}/view`
    );

    // Link existing question to new resource
    await conn.db
      .update(questions)
      .set({ resourceId: createdRes!.id })
      .where(eq(questions.id, 'q-rev-1'))
      .run();

    // Bookmark question first, then answer wrong then right via recordQuestionOutcomeTx
    const bm1 = await hub.toggleBookmark('u-rev-1', 'q-rev-1');
    assert.equal(bm1.isBookmarked, true);

    await conn.runWriteTransaction(async (tx) => {
      await recordQuestionOutcomeTx(tx, {
        userId: 'u-rev-1',
        questionId: 'q-rev-1',
        chapterId: null,
        isCorrect: false,
        earnedScore: 0,
        nowIso: '2026-12-28T10:00:00.000Z',
        updateDailyActivity: false,
      });
      await recordQuestionOutcomeTx(tx, {
        userId: 'u-rev-1',
        questionId: 'q-rev-1',
        chapterId: null,
        isCorrect: true,
        earnedScore: 1,
        nowIso: '2026-12-28T10:05:00.000Z',
        updateDailyActivity: false,
      });
    });

    const state = await conn.db
      .select()
      .from(userQuestionState)
      .where(eq(userQuestionState.userId, 'u-rev-1'))
      .get();
    assert.equal(state?.wrongCount, 1);
    assert.equal(state?.correctCount, 1);
    assert.equal(Boolean(state?.isBookmarked), true);
    assert.equal(state?.lastAttemptAt, '2026-12-28T10:05:00.000Z');

    // Progress upsert
    const prog = await hub.upsertProgress('u-rev-1', {
      resourceId: createdRes!.id,
      status: 'done',
    });
    assert.equal(prog.status, 'done');
    assert.ok(prog.completedAt);

    // Module list with real per-user stats
    const list = await hub.listModulesWithStats('u-rev-1', 2);
    assert.equal(list.modules.length, 1);
    assert.equal(list.modules[0].stats.totalCours, 1);
    assert.equal(list.modules[0].stats.completedCount, 1);
    assert.equal(list.modules[0].stats.accuracyPct, 50);
    assert.equal(list.modules[0].stats.wrongCount, 1);
    assert.equal(list.modules[0].stats.bookmarkedCount, 1);

    // Module detail by fallback code/slug
    const detail = await hub.getModuleDetailBySlug('u-rev-1', 'chim2');
    assert.equal(detail.resources.cours.length, 1);
    assert.equal(detail.resources.cours[0].linkedQuestionCount, 1);

    // Question filtering modes
    const allQ = await hub.listQuestions('u-rev-1', { moduleId: 'mod-chimie', mode: 'all' });
    const errQ = await hub.listQuestions('u-rev-1', { resourceId: createdRes!.id, mode: 'errors' });
    const bmQ = await hub.listQuestions('u-rev-1', { mode: 'bookmarks' });
    assert.equal(allQ.count, 1);
    assert.equal(errQ.count, 1);
    assert.equal(bmQ.count, 1);

    // Toggle bookmark off
    const bm2 = await hub.toggleBookmark('u-rev-1', 'q-rev-1');
    assert.equal(bm2.isBookmarked, false);
    const bmAfter = await hub.listQuestions('u-rev-1', { mode: 'bookmarks' });
    assert.equal(bmAfter.count, 0);

    // Slug auto-backfill (including colliding module names)
    assert.equal(slugifyModuleName('Chimie Analytique — S1!'), 'chimie-analytique-s1');
    await conn.execute(
      `INSERT INTO modules (id, code, study_year, semester, semester_status, title_fr, title_ar, coefficient, sort_order, is_active, slug)
       VALUES ('mod-chimie-dup', 'CHIM2B', 2, 2, 's2', 'Chimie Analytique', 'الكيمياء التحليلية', 2, 2, 1, NULL)`
    );
    await backfillMissingModuleSlugs(conn);
    const mod1After = await conn.queryGet<{ slug: string | null }>(
      `SELECT slug FROM modules WHERE id = 'mod-chimie'`
    );
    const mod2After = await conn.queryGet<{ slug: string | null }>(
      `SELECT slug FROM modules WHERE id = 'mod-chimie-dup'`
    );
    assert.equal(mod1After?.slug, 'chimie-analytique');
    assert.equal(mod2After?.slug, 'chimie-analytique-2');

    // Detail lookup works with both backfilled slug and raw module id fallback
    const detailBySlug = await hub.getModuleDetailBySlug('u-rev-1', 'chimie-analytique');
    const detailById = await hub.getModuleDetailBySlug('u-rev-1', 'mod-chimie');
    assert.equal(detailBySlug.module.id, 'mod-chimie');
    assert.equal(detailById.module.slug, 'chimie-analytique');

    // listModulesWithStats always returns non-empty slug
    const listAfterBackfill = await hub.listModulesWithStats('u-rev-1', 2);
    assert.ok(listAfterBackfill.modules.every((m) => m.slug && m.slug.length > 0));

    // searchResources matches title and returns backfilled moduleSlug
    const searchHits = await hub.searchResources('acides', 2);
    assert.equal(searchHits.results.length, 1);
    assert.equal(searchHits.results[0].moduleSlug, 'chimie-analytique');
  } finally {
    conn.close();
    pre.cleanup();
    if (prevProvider === undefined) delete process.env.DATABASE_PROVIDER;
    else process.env.DATABASE_PROVIDER = prevProvider;
    if (prevSqlite === undefined) delete process.env.SQLITE_PATH;
    else process.env.SQLITE_PATH = prevSqlite;
    if (prevTursoUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = prevTursoUrl;
    if (prevTursoToken === undefined) delete process.env.TURSO_AUTH_TOKEN;
    else process.env.TURSO_AUTH_TOKEN = prevTursoToken;
  }
});
