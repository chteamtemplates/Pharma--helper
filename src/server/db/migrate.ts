import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { createDatabase } from './client';

export function getMigrationsDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, 'migrations');
}

export function runMigrations(sqlite: Database.Database, migrationsDir = getMigrationsDir()): string[] {
  sqlite.exec(`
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

  const appliedRows = sqlite.prepare('SELECT name FROM _migrations').all() as Array<{ name: string }>;
  const applied = new Set(appliedRows.map((row) => row.name));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (applied.has(file)) {
      continue;
    }

    const sqlContent = fs.readFileSync(path.join(migrationsDir, file), 'utf8');
    const applyMigration = sqlite.transaction(() => {
      sqlite.exec(sqlContent);
      sqlite.prepare('INSERT INTO _migrations (name) VALUES (?)').run(file);
    });
    applyMigration();
    newlyApplied.push(file);
  }

  return newlyApplied;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const conn = createDatabase();
  try {
    const applied = runMigrations(conn.sqlite);
    console.log(
      applied.length > 0
        ? `Applied migrations: ${applied.join(', ')}`
        : 'Database schema is already up to date.'
    );
  } finally {
    conn.close();
  }
}
