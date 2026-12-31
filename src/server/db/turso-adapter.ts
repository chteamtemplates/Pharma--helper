import path from 'node:path';

export type DatabaseProvider = 'turso' | 'local';

export interface DatabaseDriverConfig {
  provider: DatabaseProvider;
  mode: 'local-sqlite' | 'libsql-turso';
  sqlitePath?: string;
  tursoUrl?: string;
  tursoAuthToken?: string;
  sanitizedTarget: string;
  remoteRequired: boolean;
}

export class DatabaseConfigurationError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'DATABASE_PROVIDER_REQUIRED'
      | 'INVALID_DATABASE_PROVIDER'
      | 'REMOTE_DB_REQUIRED'
      | 'TURSO_TOKEN_MISSING'
      | 'INVALID_TURSO_URL'
      | 'SQLITE_PATH_INVALID' = 'REMOTE_DB_REQUIRED'
  ) {
    super(message);
    this.name = 'DatabaseConfigurationError';
  }
}

export function sanitizeDatabaseTarget(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
  } catch {
    return 'remote-libsql';
  }
}

function isRemoteHttpOrLibsqlUrl(url: string): boolean {
  return /^(libsql|https?|wss?):\/\//i.test(url.trim());
}

function stripOuterQuotes(value: string): string {
  let current = value.replace(/[\u200B-\u200D\uFEFF\r\n]+/g, '').trim();
  for (let i = 0; i < 3; i += 1) {
    if (
      current.length >= 2 &&
      ((current.startsWith('"') && current.endsWith('"')) ||
        (current.startsWith("'") && current.endsWith("'")) ||
        (current.startsWith('`') && current.endsWith('`')))
    ) {
      current = current.slice(1, -1).trim();
    } else {
      break;
    }
  }
  return current;
}

export interface RawEnvSanitizationFlags {
  present: boolean;
  hadOuterWhitespace: boolean;
  hadOuterQuotes: boolean;
  hadLineBreaks: boolean;
}

export function inspectRawEnvFlags(raw: string | undefined): RawEnvSanitizationFlags {
  if (raw === undefined || raw.length === 0) {
    return {
      present: false,
      hadOuterWhitespace: false,
      hadOuterQuotes: false,
      hadLineBreaks: false,
    };
  }
  const hadLineBreaks = /[\r\n]/.test(raw);
  const hadOuterWhitespace = raw !== raw.trim();
  const trimmed = raw.replace(/[\u200B-\u200D\uFEFF\r\n]+/g, '').trim();
  const hadOuterQuotes =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
      (trimmed.startsWith('`') && trimmed.endsWith('`')));
  return {
    present: trimmed.length > 0,
    hadOuterWhitespace,
    hadOuterQuotes,
    hadLineBreaks,
  };
}

function extractUrlSchemeOnly(rawUrl: string | undefined): string {
  if (!rawUrl) return 'none';
  const cleaned = stripOuterQuotes(rawUrl);
  if (!cleaned) return 'none';
  if (/^turso:\/\//i.test(cleaned)) return 'turso:';
  try {
    return new URL(cleaned).protocol.toLowerCase();
  } catch {
    const match = cleaned.match(/^([a-z][a-z0-9+.-]*:)/i);
    if (match?.[1]) return match[1].toLowerCase();
    return 'invalid';
  }
}

export interface TursoInitDiagnostics {
  hasUrl: boolean;
  urlScheme: string;
  hasToken: boolean;
  urlHadOuterWhitespace: boolean;
  urlHadOuterQuotes: boolean;
  urlHadLineBreaks: boolean;
  tokenHadOuterWhitespace: boolean;
  tokenHadOuterQuotes: boolean;
  tokenHadLineBreaks: boolean;
  status: number | null;
  code: string | null;
  hint: string | null;
}

/**
 * Builds a strictly secret-free diagnostic payload for Turso initialization failures.
 * NEVER includes raw URLs, hostnames, tokens, or partial tokens.
 */
export function buildTursoInitDiagnostics(
  err: unknown,
  options?: { url?: string; rawUrl?: string; rawToken?: string }
): TursoInitDiagnostics {
  const rawUrl = options?.rawUrl ?? process.env.TURSO_DATABASE_URL;
  const rawToken = options?.rawToken ?? process.env.TURSO_AUTH_TOKEN;
  const urlFlags = inspectRawEnvFlags(rawUrl);
  const tokenFlags = inspectRawEnvFlags(rawToken);

  const rawCode =
    err && typeof err === 'object' && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
      ? (err as { code: string }).code
      : null;

  const rawStatus =
    err && typeof err === 'object' && 'status' in err && typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : null;

  const errMsg = err instanceof Error ? err.message : String(err ?? '');
  const statusFromMsg = errMsg.match(/\bHTTP\s+status\s+(\d{3})\b/i)?.[1];
  const status = rawStatus ?? (statusFromMsg ? Number(statusFromMsg) : null);

  const hint =
    status === 401
      ? 'HTTP 401 from Turso usually means TURSO_AUTH_TOKEN is expired, revoked, rotated, or does not match TURSO_DATABASE_URL in Vercel env vars.'
      : null;

  return {
    hasUrl: urlFlags.present || Boolean(options?.url),
    urlScheme: extractUrlSchemeOnly(options?.url ?? rawUrl),
    hasToken: tokenFlags.present,
    urlHadOuterWhitespace: urlFlags.hadOuterWhitespace,
    urlHadOuterQuotes: urlFlags.hadOuterQuotes,
    urlHadLineBreaks: urlFlags.hadLineBreaks,
    tokenHadOuterWhitespace: tokenFlags.hadOuterWhitespace,
    tokenHadOuterQuotes: tokenFlags.hadOuterQuotes,
    tokenHadLineBreaks: tokenFlags.hadLineBreaks,
    status,
    code: rawCode,
    hint,
  };
}

function normalizeEnvValue(raw: string | undefined, expectedKey?: string): string | undefined {
  if (!raw) return undefined;
  let value = stripOuterQuotes(raw);
  if (!value) return undefined;

  if (expectedKey) {
    const keyAssignRe = new RegExp(`^(?:export\\s+)?${expectedKey}\\s*=\\s*(.+)$`, 'i');
    const match = value.match(keyAssignRe);
    if (match?.[1]) {
      value = stripOuterQuotes(match[1]);
    }
  }

  if (!value) return undefined;

  const upper = value.toUpperCase();
  if (
    upper === 'UNDEFINED' ||
    upper === 'NULL' ||
    upper === 'NONE' ||
    upper === 'EMPTY' ||
    upper === 'UNSET' ||
    /^MY_[A-Z0-9_]+$/.test(upper) ||
    /^YOUR_[A-Z0-9_]+$/.test(upper) ||
    /^<[^>]+>$/.test(value)
  ) {
    return undefined;
  }

  return value;
}

function normalizeTursoUrl(raw: string | undefined): string | undefined {
  const value = normalizeEnvValue(raw, 'TURSO_DATABASE_URL');
  if (!value) return undefined;

  if (/^turso:\/\//i.test(value)) {
    return `libsql://${value.slice('turso://'.length)}`;
  }

  if (
    !/^[a-z][a-z0-9+.-]*:/i.test(value) &&
    /^[a-z0-9][a-z0-9.-]*\.turso\.io(?:[:/?#].*)?$/i.test(value)
  ) {
    return `libsql://${value}`;
  }

  return value;
}

let loggedSwappedTursoSecretsWarning = false;

function looksLikeJwtToken(value: string): boolean {
  return /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?$/.test(value.trim());
}

function describeNonSecretUrlShape(value: string): string {
  if (looksLikeJwtToken(value)) {
    return 'detected JWT auth token';
  }
  const schemeMatch = value.match(/^([a-z][a-z0-9+.-]*:)/i);
  if (schemeMatch?.[1]) {
    return `detected scheme "${schemeMatch[1].toLowerCase()}"`;
  }
  if (value.startsWith('/') || value.startsWith('./') || value.startsWith('../')) {
    return 'detected filesystem path';
  }
  return `no URL scheme detected (length=${value.length})`;
}

function isLoopbackUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '::1'
    );
  } catch {
    return false;
  }
}

/**
 * Resolves the active libSQL connection mode using explicit provider selection.
 *
 * - Programmatic custom paths/URLs (used by automated unit tests and backup CLI) connect directly.
 * - Environment-driven startup requires explicit `DATABASE_PROVIDER=turso` or `DATABASE_PROVIDER=local`:
 *   - `DATABASE_PROVIDER=turso`: requires valid `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN`, never falls back to local SQLite.
 *   - `DATABASE_PROVIDER=local`: selects local SQLite and ignores any `TURSO_*` env vars, failing closed if remote persistence is required.
 *   - Unset or unknown `DATABASE_PROVIDER`: fails closed (never auto-selects Turso from `TURSO_*` secrets and never silently falls back to local SQLite).
 */
export function detectDatabaseDriverConfig(customPathOrUrl?: string): DatabaseDriverConfig {
  if (customPathOrUrl !== undefined) {
    const trimmed = customPathOrUrl.trim();
    if (isRemoteHttpOrLibsqlUrl(trimmed)) {
      const authToken = normalizeEnvValue(process.env.TURSO_AUTH_TOKEN, 'TURSO_AUTH_TOKEN');
      if (!isLoopbackUrl(trimmed) && !authToken) {
        throw new DatabaseConfigurationError(
          'TURSO_AUTH_TOKEN is required when connecting to a remote Turso/libSQL URL.',
          'TURSO_TOKEN_MISSING'
        );
      }
      return {
        provider: 'turso',
        mode: 'libsql-turso',
        tursoUrl: trimmed,
        tursoAuthToken: authToken,
        sanitizedTarget: sanitizeDatabaseTarget(trimmed),
        remoteRequired: false,
      };
    }

    const sqlitePath =
      trimmed === ':memory:' || trimmed.startsWith('file:') ? trimmed : path.resolve(trimmed);
    return {
      provider: 'local',
      mode: 'local-sqlite',
      sqlitePath,
      sanitizedTarget: sqlitePath,
      remoteRequired: false,
    };
  }

  const rawProvider = normalizeEnvValue(process.env.DATABASE_PROVIDER, 'DATABASE_PROVIDER')?.toLowerCase();
  const allowLocalInProd = process.env.ALLOW_LOCAL_SQLITE_IN_PRODUCTION === 'true';
  const remoteRequired =
    process.env.REQUIRE_REMOTE_DB === 'true' ||
    (process.env.NODE_ENV === 'production' && !allowLocalInProd);

  if (!rawProvider) {
    throw new DatabaseConfigurationError(
      'DATABASE_PROVIDER must be explicitly set to "turso" or "local" (automatic provider selection and silent fallback to local SQLite are disabled).',
      'DATABASE_PROVIDER_REQUIRED'
    );
  }

  if (rawProvider !== 'turso' && rawProvider !== 'local') {
    throw new DatabaseConfigurationError(
      `Invalid DATABASE_PROVIDER "${rawProvider}". Expected "turso" or "local".`,
      'INVALID_DATABASE_PROVIDER'
    );
  }

  if (rawProvider === 'turso') {
    let tursoUrl = normalizeTursoUrl(process.env.TURSO_DATABASE_URL);
    let tursoAuthToken = normalizeEnvValue(process.env.TURSO_AUTH_TOKEN, 'TURSO_AUTH_TOKEN');

    if (tursoUrl && !isRemoteHttpOrLibsqlUrl(tursoUrl) && looksLikeJwtToken(tursoUrl)) {
      const candidateUrlFromToken = normalizeTursoUrl(tursoAuthToken);
      if (candidateUrlFromToken && isRemoteHttpOrLibsqlUrl(candidateUrlFromToken)) {
        if (!loggedSwappedTursoSecretsWarning) {
          loggedSwappedTursoSecretsWarning = true;
          console.warn(
            '[db] Detected swapped TURSO_DATABASE_URL (JWT token) and TURSO_AUTH_TOKEN (libSQL URL); normalizing order in memory. Please swap TURSO_DATABASE_URL and TURSO_AUTH_TOKEN in your Secrets configuration.'
          );
        }
        const recoveredToken = tursoUrl;
        tursoUrl = candidateUrlFromToken;
        tursoAuthToken = recoveredToken;
      } else {
        throw new DatabaseConfigurationError(
          'TURSO_DATABASE_URL contains a JWT auth token instead of a libsql:// or https:// database URL (check if TURSO_DATABASE_URL and TURSO_AUTH_TOKEN were swapped).',
          'INVALID_TURSO_URL'
        );
      }
    }

    if (!tursoUrl) {
      throw new DatabaseConfigurationError(
        'TURSO_DATABASE_URL is required when DATABASE_PROVIDER=turso (refusing silent fallback to local SQLite).',
        'REMOTE_DB_REQUIRED'
      );
    }

    if (!isRemoteHttpOrLibsqlUrl(tursoUrl)) {
      throw new DatabaseConfigurationError(
        `TURSO_DATABASE_URL must use a valid libsql://, https://, http://, wss://, or ws:// scheme (${describeNonSecretUrlShape(tursoUrl)}).`,
        'INVALID_TURSO_URL'
      );
    }

    if (!isLoopbackUrl(tursoUrl) && !tursoAuthToken) {
      throw new DatabaseConfigurationError(
        'TURSO_AUTH_TOKEN is required when DATABASE_PROVIDER=turso.',
        'TURSO_TOKEN_MISSING'
      );
    }

    return {
      provider: 'turso',
      mode: 'libsql-turso',
      tursoUrl,
      tursoAuthToken,
      sanitizedTarget: sanitizeDatabaseTarget(tursoUrl),
      remoteRequired,
    };
  }

  // rawProvider === 'local': ignore TURSO_DATABASE_URL and TURSO_AUTH_TOKEN completely.
  if (remoteRequired) {
    throw new DatabaseConfigurationError(
      'DATABASE_PROVIDER=local is disallowed when remote persistence is required (set DATABASE_PROVIDER=turso with TURSO_DATABASE_URL and TURSO_AUTH_TOKEN, or ALLOW_LOCAL_SQLITE_IN_PRODUCTION=true on a persistent VM).',
      'REMOTE_DB_REQUIRED'
    );
  }

  const configuredSqlitePath = normalizeEnvValue(process.env.SQLITE_PATH, 'SQLITE_PATH');
  if (configuredSqlitePath && isRemoteHttpOrLibsqlUrl(configuredSqlitePath)) {
    throw new DatabaseConfigurationError(
      'SQLITE_PATH cannot be a remote URL when DATABASE_PROVIDER=local.',
      'SQLITE_PATH_INVALID'
    );
  }

  const sqlitePath = configuredSqlitePath
    ? configuredSqlitePath === ':memory:' || configuredSqlitePath.startsWith('file:')
      ? configuredSqlitePath
      : path.resolve(configuredSqlitePath)
    : path.resolve(process.cwd(), 'data', 'pharma_helper.db');

  return {
    provider: 'local',
    mode: 'local-sqlite',
    sqlitePath,
    sanitizedTarget: sqlitePath,
    remoteRequired: false,
  };
}
