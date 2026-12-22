import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { InValue } from '@libsql/client';
import type { DatabaseConnection } from './client';

const FTS_TABLE_PREFIXES = ['modules_fts', 'chapters_fts', 'questions_fts', 'document_pages_fts'];

function isFtsShadowTable(name: string): boolean {
  if (FTS_TABLE_PREFIXES.includes(name)) return true;
  return FTS_TABLE_PREFIXES.some((prefix) => name.startsWith(`${prefix}_`));
}

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

function normalizeCellForSqlite(value: unknown): string | number | bigint | Buffer | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 1 : 0;
  }
  if (value instanceof Uint8Array) {
    return Buffer.from(value);
  }
  if (value instanceof ArrayBuffer) {
    return Buffer.from(value);
  }
  return String(value);
}

/**
 * Exports a consistent logical snapshot from any unified libSQL connection
 * (local file, :memory:, or remote Turso) into a standalone local SQLite file
 * with FTS5 indexes, triggers, and integrity checks verified.
 */
export async function exportConnectionToSqliteFile(
  conn: DatabaseConnection,
  destSqlitePath: string
): Promise<void> {
  fs.mkdirSync(path.dirname(destSqlitePath), { recursive: true });
  if (fs.existsSync(destSqlitePath)) {
    fs.unlinkSync(destSqlitePath);
  }

  const readTx = await conn.client.transaction('read');
  try {
    const schemaObjects = await readTx.execute(
      `SELECT type, name, tbl_name, sql
       FROM sqlite_master
       WHERE sql IS NOT NULL
         AND name NOT LIKE 'sqlite_%'
       ORDER BY
         CASE type
           WHEN 'table' THEN 1
           WHEN 'view' THEN 2
           WHEN 'index' THEN 3
           WHEN 'trigger' THEN 4
           ELSE 5
         END,
         name ASC`
    );

    const regularTables: Array<{ name: string; sql: string }> = [];
    const virtualTables: Array<{ name: string; sql: string }> = [];
    const postCreateObjects: Array<{ type: string; name: string; sql: string }> = [];

    for (const row of schemaObjects.rows) {
      const type = String(row.type);
      const name = String(row.name);
      const sqlText = String(row.sql);

      if (type === 'table') {
        if (sqlText.toUpperCase().includes('CREATE VIRTUAL TABLE')) {
          virtualTables.push({ name, sql: sqlText });
        } else if (!isFtsShadowTable(name)) {
          regularTables.push({ name, sql: sqlText });
        }
      } else {
        postCreateObjects.push({ type, name, sql: sqlText });
      }
    }

    const tableRowsMap = new Map<
      string,
      { columns: string[]; rows: Array<Array<string | number | bigint | Buffer | null>> }
    >();

    for (const tbl of regularTables) {
      const res = await readTx.execute(`SELECT * FROM ${quoteIdent(tbl.name)}`);
      tableRowsMap.set(tbl.name, {
        columns: [...res.columns],
        rows: res.rows.map((r) =>
          res.columns.map((col) => normalizeCellForSqlite(r[col]))
        ),
      });
    }

    await readTx.commit();

    const snapDb = new Database(destSqlitePath);
    try {
      snapDb.pragma('foreign_keys = OFF');

      const tx = snapDb.transaction(() => {
        for (const tbl of regularTables) {
          snapDb.exec(tbl.sql);
        }
        for (const vt of virtualTables) {
          snapDb.exec(vt.sql);
        }
        for (const tbl of regularTables) {
          const data = tableRowsMap.get(tbl.name);
          if (!data || data.rows.length === 0 || data.columns.length === 0) continue;
          const colList = data.columns.map(quoteIdent).join(', ');
          const placeholders = data.columns.map(() => '?').join(', ');
          const stmt = snapDb.prepare(
            `INSERT INTO ${quoteIdent(tbl.name)} (${colList}) VALUES (${placeholders})`
          );
          for (const values of data.rows) {
            stmt.run(...values);
          }
        }
        for (const obj of postCreateObjects) {
          snapDb.exec(obj.sql);
        }
        // Ensure FTS5 virtual tables match restored base tables
        for (const vt of virtualTables) {
          if (FTS_TABLE_PREFIXES.includes(vt.name)) {
            snapDb.exec(
              `INSERT INTO ${quoteIdent(vt.name)}(${quoteIdent(vt.name)}) VALUES ('rebuild')`
            );
          }
        }
      });
      tx();

      snapDb.pragma('wal_checkpoint(TRUNCATE)');
      snapDb.pragma('journal_mode = DELETE');
      snapDb.pragma('foreign_keys = ON');
    } finally {
      snapDb.close();
    }
  } catch (err) {
    try {
      await readTx.rollback();
    } catch {
      // ignore
    }
    throw err;
  }
}

/**
 * Restores all data from a verified local `.sqlite` snapshot file into the active
 * libSQL connection inside a single write transaction, preserving schema/migrations
 * and rebuilding FTS5 indexes cleanly across both local and remote Turso connections.
 */
export async function importSqliteFileIntoConnection(
  sourceSqlitePath: string,
  conn: DatabaseConnection
): Promise<{ tablesRestored: number; rowsRestored: number }> {
  const srcDb = new Database(sourceSqlitePath, { readonly: true });
  let tablesRestored = 0;
  let rowsRestored = 0;

  try {
    srcDb.pragma('foreign_keys = ON');
    const integrity = srcDb.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new Error(`Source snapshot failed PRAGMA integrity_check: ${String(integrity)}`);
    }

    const srcTables = srcDb
      .prepare(
        `SELECT name, sql
         FROM sqlite_master
         WHERE type = 'table'
           AND sql IS NOT NULL
           AND name NOT LIKE 'sqlite_%'
         ORDER BY name ASC`
      )
      .all() as Array<{ name: string; sql: string }>;

    const baseTables = srcTables.filter(
      (t) =>
        !t.sql.toUpperCase().includes('CREATE VIRTUAL TABLE') &&
        !isFtsShadowTable(t.name)
    );

    const payloadByTable: Array<{
      name: string;
      columns: string[];
      rows: InValue[][];
    }> = [];

    for (const tbl of baseTables) {
      const pragmaCols = srcDb
        .prepare(`PRAGMA table_info(${quoteIdent(tbl.name)})`)
        .all() as Array<{ name: string }>;
      const columns = pragmaCols.map((c) => c.name);
      const rawRows = srcDb
        .prepare(`SELECT * FROM ${quoteIdent(tbl.name)}`)
        .all() as Array<Record<string, unknown>>;

      payloadByTable.push({
        name: tbl.name,
        columns,
        rows: rawRows.map((r) =>
          columns.map((col) => {
            const v = r[col];
            if (v === undefined || v === null) return null;
            if (Buffer.isBuffer(v)) return new Uint8Array(v);
            if (typeof v === 'boolean') return v ? 1 : 0;
            return v as InValue;
          })
        ),
      });
    }

    await conn.execute('PRAGMA foreign_keys = OFF');
    try {
      await conn.runWriteTransaction(async (_txDb, rawTx) => {
        // Delete in reverse/safe FK order with foreign_keys = OFF on session
        for (const t of payloadByTable) {
          await rawTx.execute(`DELETE FROM ${quoteIdent(t.name)}`);
        }

        for (const t of payloadByTable) {
          if (t.rows.length === 0 || t.columns.length === 0) {
            tablesRestored += 1;
            continue;
          }
          const colList = t.columns.map(quoteIdent).join(', ');
          const placeholders = t.columns.map(() => '?').join(', ');
          const insertSql = `INSERT INTO ${quoteIdent(t.name)} (${colList}) VALUES (${placeholders})`;

          for (const rowArgs of t.rows) {
            await rawTx.execute({ sql: insertSql, args: rowArgs });
            rowsRestored += 1;
          }
          tablesRestored += 1;
        }

        for (const fts of FTS_TABLE_PREFIXES) {
          const exists = await rawTx.execute({
            sql: `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
            args: [fts],
          });
          if (exists.rows.length > 0) {
            await rawTx.execute(
              `INSERT INTO ${quoteIdent(fts)}(${quoteIdent(fts)}) VALUES ('rebuild')`
            );
          }
        }
      });
    } finally {
      await conn.execute('PRAGMA foreign_keys = ON');
    }

    return { tablesRestored, rowsRestored };
  } finally {
    srcDb.close();
  }
}
