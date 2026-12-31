import fs from 'node:fs';
import path from 'node:path';
import { createClient, type Client, type InArgs, type ResultSet, type Transaction } from '@libsql/client';
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql';
import * as schema from './schema';
import {
  buildTursoInitDiagnostics,
  DatabaseConfigurationError,
  detectDatabaseDriverConfig,
  type DatabaseDriverConfig,
} from './turso-adapter';

export type AppDatabase = LibSQLDatabase<typeof schema>;

export { DatabaseConfigurationError, detectDatabaseDriverConfig };

const TRANSIENT_ERROR_CODES = new Set([
  'SQLITE_BUSY',
  'SQLITE_LOCKED',
  'SQLITE_IOERR',
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNABORTED',
  'UND_ERR_SOCKET',
]);

export function isTransientLibsqlError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code ?? '');
  const message = String((err as { message?: unknown }).message ?? '').toUpperCase();
  if (TRANSIENT_ERROR_CODES.has(code)) return true;
  return (
    message.includes('SQLITE_BUSY') ||
    message.includes('DATABASE IS LOCKED') ||
    message.includes('SQLITE_LOCKED') ||
    message.includes('ECONNRESET') ||
    message.includes('ETIMEDOUT') ||
    message.includes('HTTP_STATUS_429') ||
    message.includes('HTTP_STATUS_503')
  );
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function withDbRetry<T>(
  operation: () => Promise<T>,
  options?: { maxAttempts?: number; baseDelayMs?: number }
): Promise<T> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? 4);
  const baseDelayMs = Math.max(1, options?.baseDelayMs ?? 20);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !isTransientLibsqlError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 15);
      await sleepMs(baseDelayMs * Math.pow(2, attempt - 1) + jitter);
    }
  }

  throw lastError;
}

export interface DatabaseConnection {
  client: Client;
  db: AppDatabase;
  driver: 'libsql';
  mode: 'local-sqlite' | 'libsql-turso';
  isRemote: boolean;
  path: string;
  config: DatabaseDriverConfig;
  execute: (sql: string, args?: InArgs) => Promise<ResultSet>;
  executeMultiple: (sql: string) => Promise<void>;
  queryAll: <T extends Record<string, unknown>>(sql: string, args?: InArgs) => Promise<T[]>;
  queryGet: <T extends Record<string, unknown>>(sql: string, args?: InArgs) => Promise<T | undefined>;
  runWriteTransaction: <T>(fn: (tx: AppDatabase, rawTx: Transaction) => Promise<T>) => Promise<T>;
  verifyConnectivity: () => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
  close: () => void;
}

export type DatabaseOrConnection = DatabaseConnection | AppDatabase;

const dbToConnectionMap = new WeakMap<AppDatabase, DatabaseConnection>();

export function isDatabaseConnection(value: DatabaseOrConnection): value is DatabaseConnection {
  return (
    typeof value === 'object' &&
    value !== null &&
    'db' in value &&
    'runWriteTransaction' in value
  );
}

export function resolveDb(dbOrConn: DatabaseOrConnection): AppDatabase {
  return isDatabaseConnection(dbOrConn) ? dbOrConn.db : dbOrConn;
}

export function resolveConnection(dbOrConn: DatabaseOrConnection): DatabaseConnection | undefined {
  if (isDatabaseConnection(dbOrConn)) {
    return dbOrConn;
  }
  return dbToConnectionMap.get(dbOrConn);
}

export async function runWriteTransactionOn<T>(
  dbOrConn: DatabaseOrConnection,
  fn: (tx: AppDatabase, rawTx?: Transaction) => Promise<T>
): Promise<T> {
  const conn = resolveConnection(dbOrConn);
  if (conn) {
    return conn.runWriteTransaction((txDb, rawTx) => fn(txDb, rawTx));
  }
  const db = resolveDb(dbOrConn);
  return withDbRetry(() => db.transaction((tx) => fn(tx as unknown as AppDatabase)));
}

export function resolveSqlitePath(customPath?: string): string {
  if (customPath) {
    return customPath;
  }
  return process.env.SQLITE_PATH || path.resolve(process.cwd(), 'data', 'pharma_helper.db');
}

function toLibsqlFileUrl(localPath: string): string {
  if (localPath === ':memory:' || localPath.startsWith('file:')) {
    return localPath;
  }
  return `file:${path.resolve(localPath)}`;
}

export async function createDatabase(customPathOrUrl?: string): Promise<DatabaseConnection> {
  const config = detectDatabaseDriverConfig(customPathOrUrl);

  let clientUrl: string;
  let authToken: string | undefined;

  if (config.mode === 'libsql-turso') {
    clientUrl = config.tursoUrl!;
    authToken = config.tursoAuthToken;
  } else {
    const targetPath = config.sqlitePath!;
    if (targetPath !== ':memory:' && !targetPath.startsWith('file:')) {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    }
    clientUrl = toLibsqlFileUrl(targetPath);
  }

  const client = createClient({
    url: clientUrl,
    ...(authToken ? { authToken } : {}),
  });

  // Enforce foreign keys cleanly across both local SQLite/libSQL and Turso
  try {
    await client.execute('PRAGMA foreign_keys = ON');

    if (config.mode === 'local-sqlite') {
      const isMem = config.sqlitePath === ':memory:';
      if (!isMem) {
        await client.execute('PRAGMA journal_mode = WAL');
        await client.execute('PRAGMA synchronous = NORMAL');
      }
      await client.execute('PRAGMA busy_timeout = 5000');
    } else {
      // Fail-closed connectivity handshake for remote Turso connections
      await withDbRetry(() => client.execute('SELECT 1 AS ok'));
    }
  } catch (err) {
    if (config.mode === 'libsql-turso') {
      const diag = buildTursoInitDiagnostics(err, {
        url: config.tursoUrl,
        rawUrl: customPathOrUrl ?? process.env.TURSO_DATABASE_URL,
        rawToken: process.env.TURSO_AUTH_TOKEN,
      });
      console.error('[db] Turso initialization failed:', JSON.stringify(diag));
    }
    try {
      client.close();
    } catch {
      // Ignore close error during failed initialization
    }
    throw err;
  }

  const db = drizzle(client, { schema });

  const execute = (sqlText: string, args?: InArgs): Promise<ResultSet> =>
    withDbRetry(() => (args !== undefined ? client.execute({ sql: sqlText, args }) : client.execute(sqlText)));

  const executeMultiple = (sqlText: string): Promise<void> =>
    withDbRetry(() => client.executeMultiple(sqlText));

  const queryAll = async <T extends Record<string, unknown>>(
    sqlText: string,
    args?: InArgs
  ): Promise<T[]> => {
    const res = await execute(sqlText, args);
    return res.rows.map((row) => ({ ...row }) as unknown as T);
  };

  const queryGet = async <T extends Record<string, unknown>>(
    sqlText: string,
    args?: InArgs
  ): Promise<T | undefined> => {
    const rows = await queryAll<T>(sqlText, args);
    return rows[0];
  };

  const runWriteTransaction = async <T>(
    fn: (tx: AppDatabase, rawTx: Transaction) => Promise<T>
  ): Promise<T> =>
    withDbRetry(async () => {
      const rawTx = await client.transaction('write');
      try {
        if (config.mode === 'local-sqlite') {
          await rawTx.execute('PRAGMA foreign_keys = ON');
        }
        const txDb = drizzle(rawTx as unknown as Client, { schema });
        const result = await fn(txDb, rawTx);
        await rawTx.commit();
        return result;
      } catch (err) {
        try {
          await rawTx.rollback();
        } catch {
          // Transaction may already be aborted on network disconnect/lock error
        }
        throw err;
      }
    });

  const verifyConnectivity = async (): Promise<{
    ok: boolean;
    latencyMs: number;
    error?: string;
  }> => {
    const started = Date.now();
    try {
      await client.execute('SELECT 1 AS ok');
      return {
        ok: true,
        latencyMs: Math.max(0, Date.now() - started),
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Math.max(0, Date.now() - started),
        error: err instanceof Error ? err.message : 'Connectivity check failed',
      };
    }
  };

  const connection: DatabaseConnection = {
    client,
    db,
    driver: 'libsql',
    mode: config.mode,
    isRemote: config.mode === 'libsql-turso',
    path: config.sanitizedTarget,
    config,
    execute,
    executeMultiple,
    queryAll,
    queryGet,
    runWriteTransaction,
    verifyConnectivity,
    close: () => {
      client.close();
    },
  };

  dbToConnectionMap.set(db, connection);
  return connection;
}
