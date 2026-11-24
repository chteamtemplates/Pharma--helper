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
    }
  }
}

export function isHttpsRequest(req: Request): boolean {
  if (req.secure) return true;
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') {
    return proto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return false;
}

export function setSessionCookie(req: Request, res: Response, token: string, expiresAtIso: string): void {
  const maxAgeSeconds = Math.max(
    60,
    Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000)
  );
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
  ];

  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(req: Request, res: Response): void {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'HttpOnly',
  ];

  if (isHttpsRequest(req)) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }

  res.setHeader('Set-Cookie', parts.join('; '));
}

export function extractSessionToken(req: Request): string | null {
  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME];
  if (typeof cookieToken === 'string' && cookieToken.length > 0) {
    return cookieToken;
  }
  return null;
}

export function attachCurrentUser(authService: AuthService) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const token = extractSessionToken(req);
    req.sessionToken = token;
    req.currentUser = authService.authenticateSessionToken(token);
    next();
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
