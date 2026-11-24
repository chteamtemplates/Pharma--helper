import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema';

export type AppDatabase = BetterSQLite3Database<typeof schema>;

export interface DatabaseConnection {
  sqlite: Database.Database;
  db: AppDatabase;
  driver: 'better-sqlite3';
  path: string;
  close: () => void;
}

export function resolveSqlitePath(customPath?: string): string {
  if (customPath) {
    return customPath;
  }
  return process.env.SQLITE_PATH || path.resolve(process.cwd(), 'data', 'pharma_helper.db');
}

export function createDatabase(customPath?: string): DatabaseConnection {
  const dbPath = resolveSqlitePath(customPath);

  if (dbPath !== ':memory:') {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }

  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');

  const db = drizzle(sqlite, { schema });

  return {
    sqlite,
    db,
    driver: 'better-sqlite3',
    path: dbPath,
    close: () => {
      sqlite.close();
    },
  };
}
