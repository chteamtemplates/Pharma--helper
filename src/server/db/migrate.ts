import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase, type DatabaseConnection } from './client';

export function getMigrationsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, 'migrations');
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

    await conn.runWriteTransaction(async (_txDb, rawTx) => {
      await rawTx.executeMultiple(sqlContent);
      await rawTx.execute({
        sql: 'INSERT INTO _migrations (name) VALUES (?)',
        args: [file],
      });
    });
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
