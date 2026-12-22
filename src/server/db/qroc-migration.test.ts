import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from './client';
import { getMigrationsDir, runMigrations } from './migrate';

test('0018_qroc_support migration preserves all existing questions/options/attempts/triage and adds QROC schema + FTS', async () => {
  const prevProvider = process.env.DATABASE_PROVIDER;
  const prevSqlite = process.env.SQLITE_PATH;
  const prevTursoUrl = process.env.TURSO_DATABASE_URL;
  const prevTursoToken = process.env.TURSO_AUTH_TOKEN;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-qroc-mig-'));
  const preMigrationsDir = path.join(tmpDir, 'pre-migrations');
  fs.mkdirSync(preMigrationsDir, { recursive: true });

  const realMigDir = getMigrationsDir();
  for (const f of fs.readdirSync(realMigDir).sort()) {
    if (f.endsWith('.sql') && f < '0018_') {
      fs.copyFileSync(path.join(realMigDir, f), path.join(preMigrationsDir, f));
    }
  }

  process.env.DATABASE_PROVIDER = 'local';
  process.env.SQLITE_PATH = ':memory:';
  delete process.env.TURSO_DATABASE_URL;
  delete process.env.TURSO_AUTH_TOKEN;

  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn, preMigrationsDir);

    await conn.execute(
      `INSERT INTO users (id, username, password_hash, full_name, role, study_year)
       VALUES ('u-1', 'admin1', 'hash', 'Admin', 'admin', 2)`
    );
    await conn.execute(
      `INSERT INTO modules (id, code, official_name, study_year, title_fr, title_ar, is_active)
       VALUES ('mod-y2', 'Y2-GENETIQUE', 'Génétique', 2, 'Génétique', 'علم الوراثة', 1)`
    );
    await conn.execute(
      `INSERT INTO questions (id, module_id, question_type, scoring_mode, language, stem, explanation, status, content_hash)
       VALUES ('q-existing-1', 'mod-y2', 'QCS', 'strict', 'fr', 'Question existante QCS', 'Explication', 'published', 'hash-existing-1')`
    );
    await conn.execute(
      `INSERT INTO question_options (id, question_id, label, option_text, is_correct, sort_order)
       VALUES ('opt-1', 'q-existing-1', 'A', 'Vrai', 1, 0), ('opt-2', 'q-existing-1', 'B', 'Faux', 0, 1)`
    );
    await conn.execute(
      `INSERT INTO question_stats (question_id, attempts_count, correct_count)
       VALUES ('q-existing-1', 4, 3)`
    );
    await conn.execute(
      `INSERT INTO attempts (id, user_id, mode, status)
       VALUES ('att-1', 'u-1', 'practice', 'submitted')`
    );
    await conn.execute(
      `INSERT INTO attempt_items (id, attempt_id, question_id, selected_labels_json, is_correct, earned_score)
       VALUES ('ai-1', 'att-1', 'q-existing-1', '["A"]', 1, 1.0)`
    );
    await conn.execute(
      `INSERT INTO mistake_entries (id, user_id, question_id, status, wrong_count)
       VALUES ('me-1', 'u-1', 'q-existing-1', 'open', 1)`
    );
    await conn.execute(
      `INSERT INTO drive_discovery_scans (id, root_folder_id, root_folder_url, root_folder_name, study_year, status)
       VALUES ('dscan-test', 'f-1', 'https://drive.google.com/drive/folders/f-1', 'Y2', 2, 'completed')`
    );
    await conn.execute(
      `INSERT INTO question_source_triage (id, scan_id, drive_file_id, triage_status, notes)
       VALUES ('qst-1', 'dscan-test', 'df-1', 'excluded_lecture_false_positive', 'Solution td génétique')`
    );

    // Apply 0018 (and any subsequent schema migrations cleanly)
    const appliedNow = await runMigrations(conn, realMigDir);
    assert.equal(appliedNow[0], '0018_qroc_support.sql');

    const fkPragma = await conn.queryGet<{ foreign_keys: number }>('PRAGMA foreign_keys');
    assert.equal(Number(fkPragma?.foreign_keys), 1);

    const fkCheck = await conn.queryAll<Record<string, unknown>>('PRAGMA foreign_key_check');
    assert.equal(fkCheck.length, 0);

    const qCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM questions');
    const optCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM question_options');
    const attItemCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM attempt_items');
    const meCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM mistake_entries');
    const statCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM question_stats');
    const triageCount = await conn.queryGet<{ c: number }>('SELECT COUNT(*) AS c FROM question_source_triage');

    assert.equal(Number(qCount?.c), 1);
    assert.equal(Number(optCount?.c), 2);
    assert.equal(Number(attItemCount?.c), 1);
    assert.equal(Number(meCount?.c), 1);
    assert.equal(Number(statCount?.c), 1);
    assert.equal(Number(triageCount?.c), 1);

    // Insert QROC & test FTS + approved_for_qroc triage update
    await conn.execute(
      `INSERT INTO questions (id, module_id, question_type, scoring_mode, language, stem, model_answer, keywords_json, explanation, status)
       VALUES ('q-qroc-1', 'mod-y2', 'QROC', 'strict', 'fr', 'Définir le codon initiateur', 'AUG codant pour la méthionine', '["AUG","méthionine"]', 'Chez les eucaryotes et procaryotes.', 'in_review')`
    );

    const ftsHit = await conn.queryAll<{ question_id: string }>(
      `SELECT question_id FROM questions_fts WHERE questions_fts MATCH 'méthionine'`
    );
    assert.equal(ftsHit.length, 1);
    assert.equal(ftsHit[0]?.question_id, 'q-qroc-1');

    await conn.execute(
      `UPDATE question_source_triage SET triage_status = 'approved_for_qroc' WHERE id = 'qst-1'`
    );
    const triageRow = await conn.queryGet<{ triage_status: string }>(
      `SELECT triage_status FROM question_source_triage WHERE id = 'qst-1'`
    );
    assert.equal(triageRow?.triage_status, 'approved_for_qroc');
  } finally {
    conn.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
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
