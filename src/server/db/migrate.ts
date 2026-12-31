import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DatabaseConnection } from './client';

export function getMigrationsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, 'migrations');
}

const IDENT_PART = '(?:"([^"]+)"|`([^`]+)`|\\[([^\\]]+)\\]|([A-Za-z_][A-Za-z0-9_]*))';
const SAFE_TABLE_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ALTER_ADD_COLUMN_RE = new RegExp(
  `^ALTER\\s+TABLE\\s+(?:${IDENT_PART}\\s*\\.\\s*)?${IDENT_PART}\\s+ADD\\s+(?:COLUMN\\s+)?${IDENT_PART}(?=$|[\\s;])`,
  'i'
);

function pickIdentifier(match: RegExpMatchArray, startIndex: number): string | undefined {
  return (
    match[startIndex] ??
    match[startIndex + 1] ??
    match[startIndex + 2] ??
    match[startIndex + 3]
  );
}

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment: -- ...
    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && sql[i] !== '\n') i += 1;
      continue;
    }

    // Block comment: /* ... */
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Single-quoted string or double-quoted/backtick identifier
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      i += 1;
      while (i < len) {
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Bracket-quoted identifier: [...]
    if (ch === '[') {
      i += 1;
      while (i < len && sql[i] !== ']') i += 1;
      i += 1;
      continue;
    }

    if (ch === ';') {
      statements.push(sql.slice(start, i + 1));
      start = i + 1;
    }

    i += 1;
  }

  if (start < len) {
    statements.push(sql.slice(start));
  }

  return statements;
}

function stripLeadingComments(statement: string): string {
  let i = 0;
  const len = statement.length;

  while (i < len) {
    const ch = statement[i];
    const next = statement[i + 1];

    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
      i += 1;
      continue;
    }

    if (ch === '-' && next === '-') {
      i += 2;
      while (i < len && statement[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len && !(statement[i] === '*' && statement[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    break;
  }

  return statement.slice(i);
}

async function getExistingTableColumns(
  executeFn: (sql: string) => Promise<{ rows: Array<Record<string, unknown> | ArrayLike<unknown>> }>,
  cache: Map<string, Set<string>>,
  tableName: string
): Promise<Set<string>> {
  const key = tableName.toLowerCase();
  const cached = cache.get(key);
  if (cached) return cached;

  const result = await executeFn(`PRAGMA table_info("${tableName}")`);
  const cols = new Set<string>();
  for (const row of result.rows) {
    const rawName =
      typeof row === 'object' && row !== null && 'name' in row
        ? (row as { name?: unknown }).name
        : (row as ArrayLike<unknown>)[1];
    if (typeof rawName === 'string' && rawName.length > 0) {
      cols.add(rawName.toLowerCase());
    }
  }
  cache.set(key, cols);
  return cols;
}

async function filterExistingAddColumnStatements(
  sqlContent: string,
  executeFn: (sql: string) => Promise<{ rows: Array<Record<string, unknown> | ArrayLike<unknown>> }>,
  cache: Map<string, Set<string>>
): Promise<{ sql: string; hasStatements: boolean; skippedCount: number }> {
  if (!/\bALTER\s+TABLE\b/i.test(sqlContent)) {
    const trimmed = stripLeadingComments(sqlContent).trim();
    return {
      sql: sqlContent,
      hasStatements: trimmed.length > 0,
      skippedCount: 0,
    };
  }

  const statements = splitSqlStatements(sqlContent);
  const kept: string[] = [];
  let hasStatements = false;
  let skippedCount = 0;

  for (const stmt of statements) {
    const leading = stripLeadingComments(stmt).trim();
    if (!leading) {
      continue;
    }

    const match = leading.match(ALTER_ADD_COLUMN_RE);
    if (match) {
      const schemaName = pickIdentifier(match, 1);
      const tableName = pickIdentifier(match, 5);
      const columnName = pickIdentifier(match, 9);

      if (
        tableName &&
        columnName &&
        (!schemaName || schemaName.toLowerCase() === 'main') &&
        SAFE_TABLE_NAME_RE.test(tableName)
      ) {
        const existingColumns = await getExistingTableColumns(executeFn, cache, tableName);
        if (existingColumns.has(columnName.toLowerCase())) {
          skippedCount += 1;
          continue;
        }
      }
    }

    kept.push(stmt);
    hasStatements = true;
  }

  return {
    sql: kept.join(''),
    hasStatements,
    skippedCount,
  };
}

export async function runMigrations(
  conn: DatabaseConnection,
  migrationsDir = getMigrationsDir()
): Promise<string[]> {
  await conn.execute(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  if (!fs.existsSync(migrationsDir)) {
    return [];
  }

  const files = fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();

  const appliedRows = await conn.queryAll<{ name: string }>(
    'SELECT name FROM _migrations'
  );
  const applied = new Set(appliedRows.map((row) => row.name));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    if (sqlContent.includes('-- migration:disable_foreign_keys')) {
      const escapedName = file.replace(/'/g, "''");
      const batchSql = [
        'PRAGMA foreign_keys = OFF;',
        'BEGIN IMMEDIATE;',
        sqlContent,
        `INSERT INTO _migrations (name) VALUES ('${escapedName}');`,
        'COMMIT;',
        'PRAGMA foreign_keys = ON;',
      ].join('\n');
      try {
        await conn.executeMultiple(batchSql);
      } catch (err) {
        try {
          await conn.executeMultiple('ROLLBACK;\nPRAGMA foreign_keys = ON;');
        } catch {
          try {
            await conn.execute('PRAGMA foreign_keys = ON');
          } catch {
            // Ignore cleanup failure
          }
        }
        throw err;
      }
      newlyApplied.push(file);
      continue;
    }

    const tableColumnsCache = new Map<string, Set<string>>();
    const filtered = await conn.runWriteTransaction(async (_txDb, rawTx) => {
      const result = await filterExistingAddColumnStatements(
        sqlContent,
        (sql) => rawTx.execute(sql),
        tableColumnsCache
      );
      if (result.hasStatements && result.sql.trim().length > 0) {
        await rawTx.executeMultiple(result.sql);
      }
      await rawTx.execute({
        sql: 'INSERT INTO _migrations (name) VALUES (?)',
        args: [file],
      });
      return result;
    });
    if (filtered.skippedCount > 0) {
      console.log(
        `[migrations] Skipped ${filtered.skippedCount} already-existing column(s) in ${file}`
      );
    }
    newlyApplied.push(file);
  }

  return newlyApplied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  (async () => {
    const conn = await createDatabase();
    try {
      const applied = await runMigrations(conn);
      console.log(
        applied.length > 0
          ? `Applied migrations: ${applied.join(', ')}`
          : 'Database schema is already up to date.'
      );
    } finally {
      conn.close();
    }
  })().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}
