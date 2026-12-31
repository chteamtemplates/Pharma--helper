import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import {
  createDatabase,
  DatabaseConfigurationError,
  detectDatabaseDriverConfig,
  withDbRetry,
} from './client';
import { buildTursoInitDiagnostics } from './turso-adapter';
import { runMigrations } from './migrate';
import { seedDatabase } from './seed';
import { exportConnectionToSqliteFile, importSqliteFileIntoConnection } from './snapshot-export';
import { chapters, modules, questions, settings } from './schema';
import { CurriculumService } from '../services/curriculum-service';
import { AdminControlService } from '../services/admin-control-service';
import { createApiApp } from '../../../server';

async function withEnv<T>(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<T> | T
): Promise<T> {
  const previous = new Map<string, string | undefined>();
  const keys = Object.keys(overrides);
  for (const key of keys) {
    previous.set(key, process.env[key]);
    const next = overrides[key];
    if (next === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = next;
    }
  }
  try {
    return await fn();
  } finally {
    for (const key of keys) {
      const oldVal = previous.get(key);
      if (oldVal === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = oldVal;
      }
    }
  }
}

test('libSQL provider: detectDatabaseDriverConfig enforces explicit DATABASE_PROVIDER and fail-closed rules', async () => {
  // 1. Unset DATABASE_PROVIDER must fail closed even when TURSO_* or SQLITE_PATH exist
  await withEnv(
    {
      DATABASE_PROVIDER: undefined,
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'libsql://pharma-staging.turso.io',
      TURSO_AUTH_TOKEN: 'secret-token',
      SQLITE_PATH: './data/pharma_helper.db',
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'DATABASE_PROVIDER_REQUIRED'
      );
    }
  );

  // 2. Invalid DATABASE_PROVIDER must fail closed
  await withEnv(
    {
      DATABASE_PROVIDER: 'sqlite',
      NODE_ENV: 'development',
      TURSO_DATABASE_URL: undefined,
      TURSO_AUTH_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'INVALID_DATABASE_PROVIDER'
      );
    }
  );

  // 3. DATABASE_PROVIDER=local selects local SQLite and ignores TURSO_* secrets completely
  await withEnv(
    {
      DATABASE_PROVIDER: 'local',
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'libsql://should-not-auto-switch.turso.io',
      TURSO_AUTH_TOKEN: 'should-be-ignored',
      SQLITE_PATH: '/tmp/explicit-local-dev.db',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'local');
      assert.equal(cfg.mode, 'local-sqlite');
      assert.equal(cfg.sqlitePath, '/tmp/explicit-local-dev.db');
      assert.equal(cfg.tursoUrl, undefined);
      assert.equal(cfg.remoteRequired, false);
    }
  );

  // 4. DATABASE_PROVIDER=local fails closed in production unless ALLOW_LOCAL_SQLITE_IN_PRODUCTION=true or REQUIRE_REMOTE_DB!=true
  await withEnv(
    {
      DATABASE_PROVIDER: 'local',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: undefined,
      TURSO_AUTH_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'REMOTE_DB_REQUIRED'
      );
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'local',
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: 'true',
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: undefined,
      TURSO_AUTH_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'REMOTE_DB_REQUIRED'
      );
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'local',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: 'true',
      TURSO_DATABASE_URL: undefined,
      TURSO_AUTH_TOKEN: undefined,
      SQLITE_PATH: '/tmp/persistent-vm-test.db',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'local');
      assert.equal(cfg.mode, 'local-sqlite');
      assert.equal(cfg.sqlitePath, '/tmp/persistent-vm-test.db');
      assert.equal(cfg.remoteRequired, false);
    }
  );

  // 5. DATABASE_PROVIDER=turso fails closed if TURSO_DATABASE_URL or TURSO_AUTH_TOKEN is missing/invalid (never falls back to local SQLite)
  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: undefined,
      TURSO_DATABASE_URL: undefined,
      TURSO_AUTH_TOKEN: undefined,
      SQLITE_PATH: './data/pharma_helper.db',
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'REMOTE_DB_REQUIRED'
      );
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'libsql://pharma-prod.turso.io',
      TURSO_AUTH_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'TURSO_TOKEN_MISSING'
      );
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'mysql://pharma-prod.example.com/db',
      TURSO_AUTH_TOKEN: 'secret-token',
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'INVALID_TURSO_URL'
      );
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'file:./data/custom-local.db',
      TURSO_AUTH_TOKEN: undefined,
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError && err.code === 'INVALID_TURSO_URL'
      );
    }
  );

  // 6. DATABASE_PROVIDER=turso selects Turso cleanly and sanitizes URLs
  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: 'libsql://pharma-prod.turso.io?authToken=leak',
      TURSO_AUTH_TOKEN: 'secret-token',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'turso');
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoAuthToken, 'secret-token');
      assert.equal(cfg.sanitizedTarget, 'libsql://pharma-prod.turso.io');
      assert.equal(cfg.sanitizedTarget.includes('leak'), false);
    }
  );

  // Quoted, key-prefixed, turso://, and bare *.turso.io values normalize cleanly when DATABASE_PROVIDER=turso
  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: '  "TURSO_DATABASE_URL=libsql://quoted-org.turso.io"  ',
      TURSO_AUTH_TOKEN: " 'secret-token' ",
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'turso');
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoUrl, 'libsql://quoted-org.turso.io');
      assert.equal(cfg.tursoAuthToken, 'secret-token');
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: undefined,
      TURSO_DATABASE_URL: 'my-db-org.turso.io',
      TURSO_AUTH_TOKEN: 'secret-token',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'turso');
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoUrl, 'libsql://my-db-org.turso.io');
    }
  );

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'development',
      REQUIRE_REMOTE_DB: undefined,
      TURSO_DATABASE_URL: 'turso://my-db-org.turso.io',
      TURSO_AUTH_TOKEN: 'secret-token',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'turso');
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoUrl, 'libsql://my-db-org.turso.io');
    }
  );

  // Empty quotes and MY_* placeholders fail closed when DATABASE_PROVIDER=turso, and default cleanly when DATABASE_PROVIDER=local
  for (const placeholder of ['""', "''", 'MY_TURSO_DATABASE_URL', 'undefined', 'null']) {
    await withEnv(
      {
        DATABASE_PROVIDER: 'turso',
        NODE_ENV: 'development',
        REQUIRE_REMOTE_DB: undefined,
        TURSO_DATABASE_URL: placeholder,
        TURSO_AUTH_TOKEN: undefined,
      },
      () => {
        assert.throws(
          () => detectDatabaseDriverConfig(),
          (err: unknown) =>
            err instanceof DatabaseConfigurationError && err.code === 'REMOTE_DB_REQUIRED'
        );
      }
    );

    await withEnv(
      {
        DATABASE_PROVIDER: 'local',
        NODE_ENV: 'development',
        REQUIRE_REMOTE_DB: undefined,
        TURSO_DATABASE_URL: placeholder,
        TURSO_AUTH_TOKEN: undefined,
      },
      () => {
        const cfg = detectDatabaseDriverConfig();
        assert.equal(cfg.provider, 'local');
        assert.equal(cfg.mode, 'local-sqlite');
      }
    );
  }

  // Unambiguously swapped JWT token in TURSO_DATABASE_URL and libSQL URL in TURSO_AUTH_TOKEN recover cleanly
  const sampleJwt = 'eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.eyJpYXQiOjE3MDAwMDAwMDB9.sigpart123';
  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: sampleJwt,
      TURSO_AUTH_TOKEN: 'libsql://swapped-recovery-org.turso.io',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.provider, 'turso');
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoUrl, 'libsql://swapped-recovery-org.turso.io');
      assert.equal(cfg.tursoAuthToken, sampleJwt);
      assert.equal(cfg.sanitizedTarget, 'libsql://swapped-recovery-org.turso.io');
    }
  );

  // JWT in TURSO_DATABASE_URL without a valid URL in TURSO_AUTH_TOKEN still fails closed
  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      NODE_ENV: 'production',
      REQUIRE_REMOTE_DB: undefined,
      ALLOW_LOCAL_SQLITE_IN_PRODUCTION: undefined,
      TURSO_DATABASE_URL: sampleJwt,
      TURSO_AUTH_TOKEN: 'not-a-url',
    },
    () => {
      assert.throws(
        () => detectDatabaseDriverConfig(),
        (err: unknown) =>
          err instanceof DatabaseConfigurationError &&
          err.code === 'INVALID_TURSO_URL' &&
          /swapped/i.test(err.message)
      );
    }
  );
});

test('libSQL provider: verifyConnectivity, PRAGMA foreign_keys enforcement, and rowsAffected', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await seedDatabase(conn.db);

    const connectivity = await conn.verifyConnectivity();
    assert.equal(connectivity.ok, true);
    assert.ok(connectivity.latencyMs >= 0);

    const fkPragma = await conn.queryGet<{ foreign_keys: number }>('PRAGMA foreign_keys');
    assert.equal(Number(fkPragma?.foreign_keys), 1);

    // Inserting an orphan chapter referencing nonexistent module_id must fail with FK error
    await assert.rejects(
      () =>
        conn.execute(
          `INSERT INTO chapters (id, module_id, slug, title_fr, title_ar, sort_order)
           VALUES ('chap-orphan', 'nonexistent-module-id', 'orphan', 'Orphelin', 'يتيم', 1)`
        ),
      /FOREIGN KEY constraint failed/i
    );

    // Verify rowsAffected on execute and Drizzle mutations
    const insertRes = await conn.execute(
      `INSERT INTO settings (key, value_json) VALUES (?, ?)`,
      ['test.rows.affected', '{"v":1}']
    );
    assert.equal(Number(insertRes.rowsAffected), 1);

    const updateRes = await conn.execute(
      `UPDATE settings SET value_json = ? WHERE key = ?`,
      ['{"v":2}', 'test.rows.affected']
    );
    assert.equal(Number(updateRes.rowsAffected), 1);

    const drizzleDel = await conn.db
      .delete(settings)
      .where(eq(settings.key, 'test.rows.affected'))
      .run();
    assert.equal(Number(drizzleDel.rowsAffected), 1);
  } finally {
    conn.close();
  }
});

test('libSQL provider: withDbRetry retries transient SQLITE_BUSY and fails fast on non-transient errors', async () => {
  let busyAttempts = 0;
  const result = await withDbRetry(
    async () => {
      busyAttempts += 1;
      if (busyAttempts < 3) {
        const err = new Error('SQLITE_BUSY: database is locked') as Error & { code?: string };
        err.code = 'SQLITE_BUSY';
        throw err;
      }
      return 'recovered';
    },
    { maxAttempts: 4, baseDelayMs: 1 }
  );
  assert.equal(result, 'recovered');
  assert.equal(busyAttempts, 3);

  let nonTransientAttempts = 0;
  await assert.rejects(
    () =>
      withDbRetry(
        async () => {
          nonTransientAttempts += 1;
          const err = new Error('UNIQUE constraint failed') as Error & { code?: string };
          err.code = 'SQLITE_CONSTRAINT_UNIQUE';
          throw err;
        },
        { maxAttempts: 4, baseDelayMs: 1 }
      ),
    /UNIQUE constraint failed/
  );
  assert.equal(nonTransientAttempts, 1);
});

test('libSQL provider: concurrent runWriteTransaction writes on file-backed DB complete without lock failures', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-libsql-conc-'));
  const dbPath = path.join(tempRoot, 'concurrent.db');
  const conn = await createDatabase(dbPath);
  try {
    await runMigrations(conn);

    const count = 16;
    await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        conn.runWriteTransaction(async (tx) => {
          await tx
            .insert(settings)
            .values({
              key: `conc.key.${idx}`,
              valueJson: JSON.stringify({ idx }),
            })
            .run();
        })
      )
    );

    const rows = await conn.queryAll<{ key: string }>(
      `SELECT key FROM settings WHERE key LIKE 'conc.key.%' ORDER BY key ASC`
    );
    assert.equal(rows.length, count);
  } finally {
    conn.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('libSQL provider: FTS5 modules_fts, chapters_fts, and questions_fts support accents, Arabic diacritics, triggers, and bm25()', async () => {
  const conn = await createDatabase(':memory:');
  try {
    await runMigrations(conn);
    await seedDatabase(conn.db);

    // 1. Insert module & chapter with French accents + Arabic tashkeel diacritics
    await conn.db
      .insert(modules)
      .values({
        id: 'mod-fts-bio',
        code: 'PH-FTS-BIO',
        officialName: 'Biochimie métabolique avancée',
        studyYear: 2,
        semester: 1,
        titleFr: 'Biochimie métabolique et régulation enzymatique',
        titleAr: 'الكيمياء الحيوية الأيضية',
        descriptionFr: 'Voies glycolytiques, phosphorylation oxydative et équilibre acido-basique.',
        descriptionAr: 'مسارات تحلل السكر والفسفرة التأكسدية.',
        coefficient: 4,
        sortOrder: 99,
        sourceReference: 'Programme officiel 2e année',
        verificationStatus: 'verified',
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await conn.db
      .insert(chapters)
      .values({
        id: 'chap-fts-gly',
        moduleId: 'mod-fts-bio',
        slug: 'glycolyse-hepatique',
        titleFr: 'Glycolyse hépatique et néoglucogenèse',
        titleAr: 'تحلل السكر الكبدي',
        summaryFr: 'Régulation allostérique de la phosphofructokinase.',
        summaryAr: 'التنظيم الألوستيري للإنزيمات.',
        sortOrder: 1,
        sourceReference: 'Polycopié Y2',
        verificationStatus: 'verified',
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await conn.db
      .insert(questions)
      .values({
        id: 'q-fts-1',
        moduleId: 'mod-fts-bio',
        chapterId: 'chap-fts-gly',
        questionType: 'QCS',
        scoringMode: 'strict',
        stem: 'Quelle enzyme catalyse l’étape limitante de la glycolyse hépatique ?',
        explanation: 'La phosphofructokinase-1 (PFK-1) est activée par le fructose-2,6-bisphosphate.',
        difficulty: 2,
        status: 'published',
        contentHash: 'hash-fts-q1',
      })
      .run();

    // Accent-insensitive French query via CurriculumService FTS5 + bm25()
    const curriculumService = new CurriculumService(conn);
    const frModResults = await curriculumService.searchCurriculumFts('metabolique enzymatique');
    assert.ok(frModResults.modules.some((m) => m.id === 'mod-fts-bio'));
    const frChapResults = await curriculumService.searchCurriculumFts('hepatique neoglucogenese');
    assert.ok(frChapResults.chapters.some((c) => c.id === 'chap-fts-gly'));

    // Arabic FTS5 + bm25() query
    const arResults = await curriculumService.searchCurriculumFts('الكيمياء الحيوية');
    assert.ok(arResults.modules.some((m) => m.id === 'mod-fts-bio'));

    // Direct questions_fts bm25() query
    const qFtsInitial = await conn.queryAll<{ question_id: string; rank: number }>(
      `SELECT question_id, bm25(questions_fts) AS rank
       FROM questions_fts
       WHERE questions_fts MATCH '"hepatique"* AND "phosphofructokinase"*'
       ORDER BY rank`
    );
    assert.equal(qFtsInitial.length, 1);
    assert.equal(qFtsInitial[0]?.question_id, 'q-fts-1');

    // Update triggers must keep modules_fts, chapters_fts, and questions_fts synchronized
    await conn.db
      .update(modules)
      .set({ titleFr: 'Pharmacocinétique clinique spéciale' })
      .where(eq(modules.id, 'mod-fts-bio'))
      .run();

    await conn.db
      .update(chapters)
      .set({ titleFr: 'Clairance rénale et biodisponibilité' })
      .where(eq(chapters.id, 'chap-fts-gly'))
      .run();

    await conn.db
      .update(questions)
      .set({ stem: 'Comment évolue la clairance rénale en insuffisance modérée ?' })
      .where(eq(questions.id, 'q-fts-1'))
      .run();

    const updatedModHits = await conn.queryAll<{ module_id: string }>(
      `SELECT module_id FROM modules_fts WHERE modules_fts MATCH '"pharmacocinetique"*'`
    );
    assert.ok(updatedModHits.some((r) => r.module_id === 'mod-fts-bio'));

    const oldModHits = await conn.queryAll<{ module_id: string }>(
      `SELECT module_id FROM modules_fts WHERE modules_fts MATCH '"enzymatique"*'`
    );
    assert.equal(oldModHits.some((r) => r.module_id === 'mod-fts-bio'), false);

    const updatedChapHits = await conn.queryAll<{ chapter_id: string }>(
      `SELECT chapter_id FROM chapters_fts WHERE chapters_fts MATCH '"biodisponibilite"*'`
    );
    assert.ok(updatedChapHits.some((r) => r.chapter_id === 'chap-fts-gly'));

    const updatedQHits = await conn.queryAll<{ question_id: string }>(
      `SELECT question_id FROM questions_fts WHERE questions_fts MATCH '"clairance"*'`
    );
    assert.ok(updatedQHits.some((r) => r.question_id === 'q-fts-1'));

    // Delete triggers must purge deleted rows from FTS5 virtual tables
    await conn.db.delete(questions).where(eq(questions.id, 'q-fts-1')).run();
    await conn.db.delete(chapters).where(eq(chapters.id, 'chap-fts-gly')).run();
    await conn.db.delete(modules).where(eq(modules.id, 'mod-fts-bio')).run();

    const afterDeleteQ = await conn.queryAll<{ question_id: string }>(
      `SELECT question_id FROM questions_fts WHERE question_id = 'q-fts-1'`
    );
    const afterDeleteChap = await conn.queryAll<{ chapter_id: string }>(
      `SELECT chapter_id FROM chapters_fts WHERE chapter_id = 'chap-fts-gly'`
    );
    const afterDeleteMod = await conn.queryAll<{ module_id: string }>(
      `SELECT module_id FROM modules_fts WHERE module_id = 'mod-fts-bio'`
    );
    assert.equal(afterDeleteQ.length, 0);
    assert.equal(afterDeleteChap.length, 0);
    assert.equal(afterDeleteMod.length, 0);
  } finally {
    conn.close();
  }
});

test('libSQL provider: portable snapshot export/import round-trip preserves rows, FTS5 indexes, integrity, and FKs', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-libsql-snap-'));
  const snapshotPath = path.join(tempRoot, 'snapshot.sqlite');
  const srcConn = await createDatabase(path.join(tempRoot, 'src.db'));
  const destConn = await createDatabase(path.join(tempRoot, 'dest.db'));

  try {
    await runMigrations(srcConn);
    await seedDatabase(srcConn.db);

    await srcConn.db
      .insert(modules)
      .values({
        id: 'mod-snap-1',
        code: 'PH-SNAP-1',
        officialName: 'Toxicologie analytique',
        studyYear: 5,
        semester: 1,
        titleFr: 'Toxicologie analytique des métaux lourds',
        titleAr: 'علم السموم التحليلي',
        descriptionFr: 'Dosage spectrophotométrique et chélation.',
        descriptionAr: 'المعايرة الطيفية.',
        coefficient: 3,
        sortOrder: 50,
        sourceReference: 'Snapshot roundtrip fixture',
        verificationStatus: 'verified',
        isDemoSeed: false,
        isActive: true,
      })
      .run();

    await exportConnectionToSqliteFile(srcConn, snapshotPath);
    assert.equal(fs.existsSync(snapshotPath), true);

    await runMigrations(destConn);
    const restored = await importSqliteFileIntoConnection(snapshotPath, destConn);
    assert.ok(restored.tablesRestored > 0);
    assert.ok(restored.rowsRestored > 0);

    const restoredModule = await destConn.queryGet<{ id: string; code: string }>(
      `SELECT id, code FROM modules WHERE id = 'mod-snap-1'`
    );
    assert.equal(restoredModule?.code, 'PH-SNAP-1');

    // Rebuilt FTS5 index works on destination connection
    const ftsHits = await destConn.queryAll<{ module_id: string }>(
      `SELECT module_id FROM modules_fts WHERE modules_fts MATCH '"chelation"*'`
    );
    assert.ok(ftsHits.some((r) => r.module_id === 'mod-snap-1'));

    const integrity = await destConn.queryGet<{ integrity_check: string }>('PRAGMA integrity_check');
    assert.equal(integrity?.integrity_check, 'ok');

    const fkViolations = await destConn.queryAll<Record<string, unknown>>('PRAGMA foreign_key_check');
    assert.equal(fkViolations.length, 0);
  } finally {
    srcConn.close();
    destConn.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('libSQL provider: AdminControlService.getSystemHealth and GET /api/health report honest local vs remote Turso status', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-libsql-health-'));
  const dbPath = path.join(tempRoot, 'health.db');
  const backupDir = path.join(tempRoot, 'backups');
  const fullBackupDir = path.join(tempRoot, 'full-backups');
  const conn = await createDatabase(dbPath);

  await runMigrations(conn);
  await seedDatabase(conn.db);

  const adminControl = new AdminControlService(conn, { backupDir, fullBackupDir });
  const { app } = await createApiApp(conn, {
    backupDir,
    fullBackupDir,
    storageDir: tempRoot,
    skipStartupReconciliation: true,
  });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    await withEnv(
      {
        TURSO_DATABASE_URL: undefined,
        TURSO_AUTH_TOKEN: undefined,
      },
      async () => {
        const health = await adminControl.getSystemHealth();
        assert.equal(health.database.provider, 'local');
        assert.equal(health.database.driver, 'libsql');
        assert.equal(health.database.mode, 'local-sqlite');
        assert.equal(health.database.connectivity.ok, true);
        assert.equal(health.storage.activeProvider, 'local');
        assert.equal(health.storage.tursoConfigured, false);
        assert.equal(health.storage.tursoVerified, false);

        const addr = server.address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${addr.port}/api/health`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as {
          status: string;
          database: { provider: string; driver: string; mode: string; connectivity: { ok: boolean } };
          storage: { activeProvider: string; tursoConfigured: boolean; tursoVerified: boolean };
        };
        assert.equal(body.status, 'ok');
        assert.equal(body.database.provider, 'local');
        assert.equal(body.database.driver, 'libsql');
        assert.equal(body.database.mode, 'local-sqlite');
        assert.equal(body.database.connectivity.ok, true);
        assert.equal(body.storage.activeProvider, 'local');
        assert.equal(body.storage.tursoConfigured, false);
        assert.equal(body.storage.tursoVerified, false);
      }
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    conn.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('libSQL provider: runMigrations skips already-existing quoted ADD COLUMN statements (backticks, double quotes, brackets)', async () => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-mig-quoted-'));
  const migDir = path.join(tempRoot, 'migrations');
  fs.mkdirSync(migDir, { recursive: true });
  const conn = await createDatabase(':memory:');

  try {
    await conn.execute(`
      CREATE TABLE items (
        id TEXT PRIMARY KEY NOT NULL,
        col_bt TEXT,
        col_dq TEXT,
        col_br TEXT,
        col_unq TEXT
      );
    `);

    fs.writeFileSync(
      path.join(migDir, '0001_quoted_add_cols.sql'),
      [
        'ALTER TABLE `items` ADD COLUMN `col_bt` text NOT NULL DEFAULT \'a\';',
        'ALTER TABLE "items" ADD COLUMN "col_dq" text;',
        'ALTER TABLE [items] ADD [col_br] text;',
        'ALTER TABLE main.`items` ADD COLUMN `col_unq` text;',
        'ALTER TABLE `items` ADD COLUMN `col_new`;',
      ].join('\n'),
      'utf8'
    );

    const applied = await runMigrations(conn, migDir);
    assert.deepEqual(applied, ['0001_quoted_add_cols.sql']);

    const tableInfo = await conn.queryAll<{ name: string }>('PRAGMA table_info("items")');
    const colNames = tableInfo.map((row) => row.name);
    assert.ok(colNames.includes('col_new'));
    assert.equal(colNames.length, 6);
  } finally {
    conn.close();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('libSQL provider: sanitizes stray CR/LF, quotes, and whitespace in Turso URL/token and builds secret-free 401 diagnostics', async () => {
  const dirtyUrl = '  "libsql://pharma-prod\r\n.turso.io"  ';
  const dirtyToken = "\n'eyJhbGciOiJFZERTQSI.\r\npayload.signature'\r\n ";

  await withEnv(
    {
      DATABASE_PROVIDER: 'turso',
      TURSO_DATABASE_URL: dirtyUrl,
      TURSO_AUTH_TOKEN: dirtyToken,
      NODE_ENV: 'production',
    },
    () => {
      const cfg = detectDatabaseDriverConfig();
      assert.equal(cfg.mode, 'libsql-turso');
      assert.equal(cfg.tursoUrl, 'libsql://pharma-prod.turso.io');
      assert.equal(cfg.tursoAuthToken, 'eyJhbGciOiJFZERTQSI.payload.signature');

      const fake401 = Object.assign(new Error('SERVER_ERROR: Server returned HTTP status 401'), {
        code: 'SERVER_ERROR',
      });
      const diag = buildTursoInitDiagnostics(fake401, {
        url: cfg.tursoUrl,
        rawUrl: dirtyUrl,
        rawToken: dirtyToken,
      });

      assert.equal(diag.hasUrl, true);
      assert.equal(diag.urlScheme, 'libsql:');
      assert.equal(diag.hasToken, true);
      assert.equal(diag.urlHadOuterWhitespace, true);
      assert.equal(diag.urlHadOuterQuotes, true);
      assert.equal(diag.urlHadLineBreaks, true);
      assert.equal(diag.tokenHadOuterWhitespace, true);
      assert.equal(diag.tokenHadOuterQuotes, true);
      assert.equal(diag.tokenHadLineBreaks, true);
      assert.equal(diag.status, 401);
      assert.equal(diag.code, 'SERVER_ERROR');
      assert.ok(diag.hint?.includes('TURSO_AUTH_TOKEN'));

      const serialized = JSON.stringify(diag);
      assert.equal(serialized.includes('pharma-prod'), false);
      assert.equal(serialized.includes('eyJhbGci'), false);
      assert.equal(serialized.includes('signature'), false);
    }
  );
});


