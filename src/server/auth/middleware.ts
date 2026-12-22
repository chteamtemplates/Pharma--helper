import type { NextFunction, Request, Response } from 'express';
import {
  AuthService,
  hasPermission,
  type Permission,
  type PublicUser,
  type UserRole,
} from '../services/auth-service';

export const SESSION_COOKIE_NAME = 'ph_session';

declare global {
  namespace Express {
    interface Request {
      currentUser?: PublicUser | null;
      sessionToken?: string | null;
      sessionTokens?: string[];
    }
  }
}

function readHeaderFirstValue(value: string | string[] | undefined): string | undefined {
  if (typeof value === 'string') return value;
  if (Array.isArray(value) && value.length > 0) return value[0];
  return undefined;
}

function isHttpsUrlHeader(raw: string | undefined): boolean {
  if (!raw) return false;
  return /^https:\/\//i.test(raw.trim());
}

function isCloudRunProxyHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.split(',')[0]?.trim().toLowerCase().split(':')[0] ?? '';
  return host.endsWith('.run.app') || host.endsWith('.googleusercontent.com');
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure || req.protocol === 'https') return true;

  const forwardedProto = readHeaderFirstValue(req.headers['x-forwarded-proto']);
  if (forwardedProto) {
    const protos = forwardedProto.split(',').map((p) => p.trim().toLowerCase());
    if (protos.includes('https')) return true;
  }

  const forwarded = readHeaderFirstValue(req.headers.forwarded);
  if (forwarded && /\bproto\s*=\s*"?https"?/i.test(forwarded)) {
    return true;
  }

  const scheme =
    readHeaderFirstValue(req.headers['x-forwarded-scheme']) ||
    readHeaderFirstValue(req.headers['x-url-scheme']);
  if (scheme?.trim().toLowerCase() === 'https') return true;

  if (readHeaderFirstValue(req.headers['front-end-https'])?.trim().toLowerCase() === 'on') {
    return true;
  }

  if (isHttpsUrlHeader(readHeaderFirstValue(req.headers.origin))) {
    return true;
  }

  if (isHttpsUrlHeader(readHeaderFirstValue(req.headers.referer))) {
    return true;
  }

  if (
    isCloudRunProxyHost(readHeaderFirstValue(req.headers['x-forwarded-host'])) ||
    isCloudRunProxyHost(readHeaderFirstValue(req.headers.host))
  ) {
    return true;
  }

  return false;
}

function writeSessionSetCookieHeader(res: Response, cookieHeaderValue: string): void {
  const existing = res.getHeader('Set-Cookie');
  if (!existing) {
    res.setHeader('Set-Cookie', cookieHeaderValue);
    return;
  }
  const list = Array.isArray(existing) ? existing.map(String) : [String(existing)];
  const filtered = list.filter((item) => !item.startsWith(`${SESSION_COOKIE_NAME}=`));
  filtered.push(cookieHeaderValue);
  res.setHeader('Set-Cookie', filtered);
}

export interface SessionCookieAttributes {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'None' | 'Lax';
  partitioned: boolean;
  path: string;
  maxAgeSeconds: number;
}

export interface SafeRequestCookieDiagnostics {
  requestOrigin: string | null;
  requestHost: string | null;
  forwardedHost: string | null;
  xForwardedProto: string | null;
  forwardedHeaderPresent: boolean;
  isHttpsRequest: boolean;
  phSessionCookiePresent: boolean;
  rawCookieHeaderHasPhSession: boolean;
  phSessionCookieCount: number;
}

export function setSessionCookie(
  req: Request,
  res: Response,
  token: string,
  expiresAtIso: string
): SessionCookieAttributes {
  const maxAgeSeconds = Math.max(
    60,
    Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000)
  );
  const httpsRequest = isHttpsRequest(req);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];

  if (httpsRequest) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  writeSessionSetCookieHeader(res, parts.join('; '));

  return {
    httpOnly: true,
    secure: httpsRequest,
    sameSite: httpsRequest ? 'None' : 'Lax',
    partitioned: httpsRequest,
    path: '/',
    maxAgeSeconds,
  };
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
  ];

  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  writeSessionSetCookieHeader(res, parts.join('; '));
}

function safeDecodeCookieValue(rawValue: string): string {
  let trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    trimmed = trimmed.slice(1, -1);
  }
  if (!trimmed.includes('%')) {
    return trimmed;
  }
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

export function extractSessionTokenCandidates(req: Request): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();

  const rawCookieHeader = readHeaderFirstValue(req.headers.cookie);
  if (rawCookieHeader) {
    for (const segment of rawCookieHeader.split(';')) {
      const trimmed = segment.trim();
      if (!trimmed) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const name = trimmed.slice(0, eqIdx).trim();
      if (name !== SESSION_COOKIE_NAME) continue;
      const decoded = safeDecodeCookieValue(trimmed.slice(eqIdx + 1));
      if (decoded.length > 0 && !seen.has(decoded)) {
        seen.add(decoded);
        candidates.push(decoded);
      }
    }
  }

  const parsedCookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof parsedCookieToken === 'string' && parsedCookieToken.length > 0 && !seen.has(parsedCookieToken)) {
    seen.add(parsedCookieToken);
    candidates.push(parsedCookieToken);
  }

  return candidates;
}

export function extractSessionToken(req: Request): string | null {
  const candidates = extractSessionTokenCandidates(req);
  return candidates[0] ?? null;
}

export function getSessionCookieDiagnostics(req: Request): SafeRequestCookieDiagnostics {
  const rawCookieHeader = readHeaderFirstValue(req.headers.cookie) ?? '';
  const hasRawPhSession = rawCookieHeader
    .split(';')
    .some((part) => part.trim().startsWith(`${SESSION_COOKIE_NAME}=`) && part.trim().length > `${SESSION_COOKIE_NAME}=`.length);
  const candidates = extractSessionTokenCandidates(req);

  return {
    requestOrigin: readHeaderFirstValue(req.headers.origin) ?? null,
    requestHost: readHeaderFirstValue(req.headers.host) ?? null,
    forwardedHost: readHeaderFirstValue(req.headers['x-forwarded-host'])?.split(',')[0]?.trim() ?? null,
    xForwardedProto: readHeaderFirstValue(req.headers['x-forwarded-proto']) ?? null,
    forwardedHeaderPresent: Boolean(readHeaderFirstValue(req.headers.forwarded)),
    isHttpsRequest: isHttpsRequest(req),
    phSessionCookiePresent: candidates.length > 0,
    rawCookieHeaderHasPhSession: hasRawPhSession,
    phSessionCookieCount: candidates.length,
  };
}

export function attachCurrentUser(authService: AuthService) {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const candidates = extractSessionTokenCandidates(req);
      req.sessionTokens = candidates;
      if (candidates.length === 0) {
        req.sessionToken = null;
        req.currentUser = null;
      } else {
        const resolved = await authService.authenticateSessionTokenCandidates(candidates);
        req.sessionToken = resolved.matchedToken ?? candidates[0] ?? null;
        req.currentUser = resolved.user;
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (!req.currentUser) {
    res.status(401).json({ error: 'Authentication required', code: 'UNAUTHENTICATED' });
    return;
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.currentUser) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHENTICATED' });
      return;
    }
    if (!roles.includes(req.currentUser.role)) {
      res.status(403).json({ error: 'Insufficient role permissions', code: 'FORBIDDEN' });
      return;
    }
    next();
  };
}

export function requirePermission(permission: Permission) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.currentUser) {
      res.status(401).json({ error: 'Authentication required', code: 'UNAUTHENTICATED' });
      return;
    }
    if (!hasPermission(req.currentUser.role, permission)) {
      res.status(403).json({ error: `Missing permission: ${permission}`, code: 'FORBIDDEN' });
      return;
    }
    next();
  };
}

/**
 * CSRF protection for cookie-authenticated state-changing requests.
 * Checks Origin against Host / X-Forwarded-Host, or accepts explicit X-Requested-With header
 * when Origin is omitted by same-origin non-browser clients in tests.
 */
export function verifyCsrfOrigin(req: Request, res: Response, next: NextFunction): void {
  const method = req.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    next();
    return;
  }

  const origin = req.headers.origin;
  const host = (req.headers['x-forwarded-host'] as string | undefined) || req.headers.host;

  if (origin && host) {
    try {
      const parsedOrigin = new URL(origin);
      const allowedHost = host.split(',')[0]?.trim().toLowerCase();
      if (parsedOrigin.host.toLowerCase() !== allowedHost) {
        res.status(403).json({ error: 'Cross-origin mutation rejected', code: 'CSRF_REJECTED' });
        return;
      }
      next();
      return;
    } catch {
      res.status(403).json({ error: 'Invalid Origin header', code: 'CSRF_REJECTED' });
      return;
    }
  }

  if (req.headers['x-requested-with'] === 'XMLHttpRequest') {
    next();
    return;
  }

  // Reject browser requests lacking Origin on state-changing routes if cookie is present
  if (req.cookies?.[SESSION_COOKIE_NAME]) {
    res.status(403).json({ error: 'Missing Origin or X-Requested-With header', code: 'CSRF_REQUIRED' });
    return;
  }

  next();
}
