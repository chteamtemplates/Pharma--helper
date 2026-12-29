import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { isHttpsRequest } from '../auth/middleware';
import type { DatabaseConnection } from '../db/client';

export const GOOGLE_OAUTH_COOKIE_NAME = 'ph_google_oauth';

export interface GoogleOAuthConfig {
  clientId: string;
  clientSecret: string;
  appUrl: string;
  redirectUri: string;
}

const DEFAULT_PRODUCTION_APP_URL = 'https://pharma-helper.vercel.app';

function cleanEnvValue(raw: string | undefined): string {
  if (!raw) return '';
  let value = raw.trim();
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

function normalizeOrigin(raw: string | undefined): string | null {
  const cleaned = cleanEnvValue(raw).replace(/\/+$/, '');
  if (!cleaned) return null;
  const withScheme = /^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

function getTrustedRequestOrigin(req: Request | undefined): string | null {
  if (!req) return null;
  const forwardedHost = req.headers['x-forwarded-host'];
  const rawHost =
    (typeof forwardedHost === 'string'
      ? forwardedHost.split(',')[0]
      : Array.isArray(forwardedHost)
        ? forwardedHost[0]
        : undefined) ?? req.headers.host;
  const host = rawHost?.trim().toLowerCase() ?? '';
  if (!host || /[\s/\\@]/.test(host)) return null;

  const hostname = host.split(':')[0] ?? '';
  const isTrustedHost =
    hostname === 'pharma-helper.vercel.app' ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname.endsWith('.vercel.app') ||
    hostname.endsWith('.run.app');
  if (!isTrustedHost) return null;

  const forwardedProto = req.headers['x-forwarded-proto'];
  const rawProto =
    typeof forwardedProto === 'string'
      ? forwardedProto.split(',')[0]?.trim().toLowerCase()
      : Array.isArray(forwardedProto)
        ? forwardedProto[0]?.trim().toLowerCase()
        : undefined;
  const proto =
    rawProto === 'http' || rawProto === 'https'
      ? rawProto
      : isHttpsRequest(req)
        ? 'https'
        : 'http';

  return normalizeOrigin(`${proto}://${host}`);
}

export function resolveGoogleOAuthAppUrl(req?: Request): {
  appUrl: string | null;
  source: 'APP_URL' | 'VERCEL_PROJECT_PRODUCTION_URL' | 'request_origin' | 'VERCEL_URL' | 'default_production' | null;
} {
  const fromAppUrl = normalizeOrigin(process.env.APP_URL);
  if (fromAppUrl) {
    return { appUrl: fromAppUrl, source: 'APP_URL' };
  }

  const fromProdUrl = normalizeOrigin(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (fromProdUrl) {
    return { appUrl: fromProdUrl, source: 'VERCEL_PROJECT_PRODUCTION_URL' };
  }

  const fromReq = getTrustedRequestOrigin(req);
  if (fromReq) {
    return { appUrl: fromReq, source: 'request_origin' };
  }

  const fromVercelUrl = normalizeOrigin(process.env.VERCEL_URL);
  if (fromVercelUrl) {
    return { appUrl: fromVercelUrl, source: 'VERCEL_URL' };
  }

  if (process.env.VERCEL === '1' || process.env.VERCEL_ENV === 'production') {
    return { appUrl: DEFAULT_PRODUCTION_APP_URL, source: 'default_production' };
  }

  return { appUrl: null, source: null };
}

export function getGoogleOAuthDiagnostics(req?: Request): {
  configured: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasAppUrlEnv: boolean;
  appUrlEnvValid: boolean;
  resolvedAppUrlSource: string | null;
  missing: string[];
} {
  const clientId = cleanEnvValue(process.env.GOOGLE_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.GOOGLE_CLIENT_SECRET);
  const rawAppUrl = cleanEnvValue(process.env.APP_URL);
  const appUrlEnvValid = Boolean(normalizeOrigin(process.env.APP_URL));
  const resolved = resolveGoogleOAuthAppUrl(req);

  const missing: string[] = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!resolved.appUrl) missing.push('APP_URL');

  return {
    configured: missing.length === 0,
    hasClientId: Boolean(clientId),
    hasClientSecret: Boolean(clientSecret),
    hasAppUrlEnv: Boolean(rawAppUrl),
    appUrlEnvValid,
    resolvedAppUrlSource: resolved.source,
    missing,
  };
}

export function getGoogleOAuthConfig(req?: Request): GoogleOAuthConfig | null {
  const clientId = cleanEnvValue(process.env.GOOGLE_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.GOOGLE_CLIENT_SECRET);
  const resolved = resolveGoogleOAuthAppUrl(req);

  if (!clientId || !clientSecret || !resolved.appUrl) {
    const diag = getGoogleOAuthDiagnostics(req);
    console.warn('[google oauth] unavailable:', {
      hasClientId: diag.hasClientId,
      hasClientSecret: diag.hasClientSecret,
      hasAppUrlEnv: diag.hasAppUrlEnv,
      appUrlEnvValid: diag.appUrlEnvValid,
      resolvedAppUrlSource: diag.resolvedAppUrlSource,
      vercelEnv: process.env.VERCEL_ENV ?? null,
    });
    return null;
  }

  return {
    clientId,
    clientSecret,
    appUrl: resolved.appUrl,
    redirectUri: `${resolved.appUrl}/api/auth/google/callback`,
  };
}

export function isGoogleOAuthConfigured(req?: Request): boolean {
  const clientId = cleanEnvValue(process.env.GOOGLE_CLIENT_ID);
  const clientSecret = cleanEnvValue(process.env.GOOGLE_CLIENT_SECRET);
  const resolved = resolveGoogleOAuthAppUrl(req);
  return Boolean(clientId && clientSecret && resolved.appUrl);
}

function sanitizePublicExternalUrl(raw: string | undefined): string | null {
  const trimmed = cleanEnvValue(raw);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return null;
  }
  return null;
}

function sanitizePublicEmail(raw: string | undefined): string | null {
  const trimmed = cleanEnvValue(raw);
  if (!trimmed || !trimmed.includes('@') || /[\r\n]/.test(trimmed)) {
    return null;
  }
  return trimmed.slice(0, 160);
}

export const DEFAULT_TELEGRAM_URL = 'https://t.me/Chahine00';
export const DEFAULT_TELEGRAM_HANDLE = '@Chahine00';

export interface PublicSupportConfig {
  googleEnabled: boolean;
  contactEmail: string | null;
  whatsappUrl: string | null;
  telegramUrl: string;
  telegramHandle: string;
  instagramUrl: string | null;
}

export function getPublicSupportConfig(req?: Request): PublicSupportConfig {
  const configuredTelegramUrl = sanitizePublicExternalUrl(process.env.CONTACT_TELEGRAM_URL);
  const telegramUrl = configuredTelegramUrl ?? DEFAULT_TELEGRAM_URL;
  let telegramHandle = DEFAULT_TELEGRAM_HANDLE;
  if (configuredTelegramUrl) {
    try {
      const parsed = new URL(configuredTelegramUrl);
      const seg = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      if (seg && /^[A-Za-z0-9_]{3,64}$/.test(seg)) {
        telegramHandle = `@${seg}`;
      }
    } catch {
      telegramHandle = DEFAULT_TELEGRAM_HANDLE;
    }
  }

  return {
    googleEnabled: isGoogleOAuthConfigured(req),
    contactEmail:
      sanitizePublicEmail(process.env.PUBLIC_CONTACT_EMAIL) ??
      sanitizePublicEmail(process.env.CONTACT_EMAIL) ??
      sanitizePublicEmail(process.env.GMAIL_USER),
    whatsappUrl: sanitizePublicExternalUrl(process.env.CONTACT_WHATSAPP_URL),
    telegramUrl,
    telegramHandle,
    instagramUrl: sanitizePublicExternalUrl(process.env.CONTACT_INSTAGRAM_URL),
  };
}

export const contactMessageSchema = z.object({
  name: z.string().trim().min(2, 'Name is required').max(100, 'Name is too long'),
  email: z.string().trim().email('Invalid email address').max(160, 'Email is too long'),
  subject: z.string().trim().min(2, 'Subject is required').max(140, 'Subject is too long'),
  message: z
    .string()
    .trim()
    .min(10, 'Message must be at least 10 characters')
    .max(3000, 'Message is too long'),
});

export function createOAuthStateAndPkce(): {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
} {
  const state = crypto.randomBytes(24).toString('base64url');
  const codeVerifier = crypto.randomBytes(32).toString('base64url');
  const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
  return { state, codeVerifier, codeChallenge };
}

function appendSetCookie(res: Response, cookieValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieValue);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const filtered = list.filter((item) => !item.startsWith(`${GOOGLE_OAUTH_COOKIE_NAME}=`));
  filtered.push(cookieValue);
  res.setHeader('Set-Cookie', filtered);
}

export function setGoogleOAuthStateCookie(
  req: Request,
  res: Response,
  payload: { state: string; codeVerifier: string }
): void {
  const encoded = Buffer.from(
    JSON.stringify({ s: payload.state, v: payload.codeVerifier }),
    'utf8'
  ).toString('base64url');
  const isSecure = process.env.NODE_ENV === 'production' || isHttpsRequest(req);
  const parts = [
    `${GOOGLE_OAUTH_COOKIE_NAME}=${encodeURIComponent(encoded)}`,
    'Path=/api/auth/google',
    'Max-Age=600',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
  }
  appendSetCookie(res, parts.join('; '));
}

export function readAndClearGoogleOAuthStateCookie(
  req: Request,
  res: Response
): { state: string; codeVerifier: string } | null {
  const isSecure = process.env.NODE_ENV === 'production' || isHttpsRequest(req);
  const clearParts = [
    `${GOOGLE_OAUTH_COOKIE_NAME}=`,
    'Path=/api/auth/google',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Lax',
  ];
  if (isSecure) {
    clearParts.push('Secure');
  }
  appendSetCookie(res, clearParts.join('; '));

  const rawCookie = req.cookies?.[GOOGLE_OAUTH_COOKIE_NAME];
  if (typeof rawCookie !== 'string' || !rawCookie) {
    return null;
  }
  try {
    const json = Buffer.from(rawCookie, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as { s?: unknown; v?: unknown };
    if (typeof parsed.s === 'string' && typeof parsed.v === 'string' && parsed.s && parsed.v) {
      return { state: parsed.s, codeVerifier: parsed.v };
    }
  } catch {
    return null;
  }
  return null;
}

export function verifyOAuthState(expected: string, received: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(received, 'utf8');
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

const schemaReadyByConn = new WeakMap<DatabaseConnection, Promise<void>>();

/**
 * Ensures `users.google_id` and `contact_messages` exist on both local SQLite
 * and remote Turso (including Vercel serverless cold starts where migration CLI
 * may not have run yet). Cached per DatabaseConnection instance.
 */
export function ensureAuthAndContactSchema(conn: DatabaseConnection): Promise<void> {
  const existing = schemaReadyByConn.get(conn);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    const userCols = await conn.queryAll<{ name?: string }>('PRAGMA table_info("users")');
    const hasGoogleId = userCols.some((col) => String(col.name ?? '').toLowerCase() === 'google_id');
    if (!hasGoogleId) {
      try {
        await conn.execute('ALTER TABLE "users" ADD COLUMN "google_id" text');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (!/duplicate column name/i.test(msg)) {
          throw err;
        }
      }
    }
    await conn.execute(
      'CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_google_id" ON "users" ("google_id") WHERE "google_id" IS NOT NULL'
    );

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "contact_messages" (
        "id" text PRIMARY KEY NOT NULL,
        "user_id" text,
        "name" text NOT NULL,
        "email" text NOT NULL,
        "subject" text NOT NULL,
        "message" text NOT NULL,
        "created_at" text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON UPDATE no action ON DELETE set null
      )
    `);
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_contact_messages_created_at" ON "contact_messages" ("created_at")'
    );
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_contact_messages_email" ON "contact_messages" ("email")'
    );
  })().catch((err) => {
    schemaReadyByConn.delete(conn);
    throw err;
  });

  schemaReadyByConn.set(conn, initPromise);
  return initPromise;
}
