/**
 * Serverless SQLite Adapter Path (Turso / libSQL)
 *
 * Phase 0 runs on local SQLite (`better-sqlite3` in WAL mode) for zero-vendor
 * self-hosting and full FTS5 trigger compatibility.
 *
 * When deploying to a serverless environment without persistent local disk:
 * 1. Install `@libsql/client`.
 * 2. Configure `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in server env.
 * 3. Swap `createDatabase` in `src/server/db/client.ts` to use
 *    `drizzle-orm/libsql` with the exact same `src/server/db/schema.ts`
 *    and SQL migrations (`0000_initial.sql`, including FTS5).
 */

export interface DatabaseDriverConfig {
  mode: 'local-sqlite' | 'libsql-turso';
  sqlitePath?: string;
  tursoUrl?: string;
  tursoAuthToken?: string;
}

export function detectDatabaseDriverConfig(): DatabaseDriverConfig {
  const tursoUrl = process.env.TURSO_DATABASE_URL?.trim();
  const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim();

  if (tursoUrl) {
    return {
      mode: 'libsql-turso',
      tursoUrl,
      tursoAuthToken,
    };
  }

  return {
    mode: 'local-sqlite',
    sqlitePath: process.env.SQLITE_PATH || './data/pharma_helper.db',
  };
}
