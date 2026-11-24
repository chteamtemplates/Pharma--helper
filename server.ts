import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { z } from 'zod';
import { createDatabase, type DatabaseConnection } from './src/server/db/client';
import { runMigrations } from './src/server/db/migrate';
import { seedDatabase } from './src/server/db/seed';
import { detectDatabaseDriverConfig } from './src/server/db/turso-adapter';
import {
  attachCurrentUser,
  clearSessionCookie,
  requireAuth,
  requirePermission,
  setSessionCookie,
  verifyCsrfOrigin,
} from './src/server/auth/middleware';
import { AuthError, AuthService, type UserRole } from './src/server/services/auth-service';
import { CurriculumError, CurriculumService } from './src/server/services/curriculum-service';
import { SlidingWindowRateLimiter } from './src/server/services/rate-limit';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;

export function createApiApp(conn: DatabaseConnection) {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  const authService = new AuthService(conn.db);
  const curriculumService = new CurriculumService(conn);
  const authRateLimiter = new SlidingWindowRateLimiter(20, 15 * 60 * 1000);

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api', verifyCsrfOrigin);
  app.use('/api', attachCurrentUser(authService));

  app.get('/api/health', (_req: Request, res: Response) => {
    const dbConfig = detectDatabaseDriverConfig();
    res.json({
      status: 'ok',
      phase: 0,
      database: {
        driver: conn.driver,
        mode: dbConfig.mode,
        walMode: conn.sqlite.pragma('journal_mode', { simple: true }),
      },
      aiEnabled: false,
      timestamp: new Date().toISOString(),
    });
  });

  // ============================================================================
  // AUTHENTICATION & ACCOUNT ROUTES
  // ============================================================================

  app.get('/api/auth/setup-status', (_req: Request, res: Response) => {
    res.json({
      adminClaimed: authService.isAdminClaimed(),
    });
  });

  app.post('/api/auth/claim-admin', async (req: Request, res: Response) => {
    const limit = authRateLimiter.check(`claim:${req.ip ?? 'unknown'}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Too many requests, please try again later' });
      return;
    }

    try {
      const admin = await authService.claimInitialAdmin(req.body);
      const session = authService.createSession(admin.id, {
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      setSessionCookie(req, res, session.rawToken, session.expiresAt);
      res.status(201).json({ user: admin });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post('/api/auth/register', async (req: Request, res: Response) => {
    const limit = authRateLimiter.check(`register:${req.ip ?? 'unknown'}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Too many registration attempts, please wait' });
      return;
    }

    try {
      const user = await authService.registerStudent(req.body);
      const session = authService.createSession(user.id, {
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      setSessionCookie(req, res, session.rawToken, session.expiresAt);
      res.status(201).json({ user });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const limit = authRateLimiter.check(`login:${req.ip ?? 'unknown'}`);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      res.status(429).json({ error: 'Too many login attempts, please wait' });
      return;
    }

    try {
      const result = await authService.login(req.body, {
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      setSessionCookie(req, res, result.token, result.expiresAt);
      res.json({ user: result.user });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    authService.revokeSessionToken(req.sessionToken);
    clearSessionCookie(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    res.json({ user: req.currentUser ?? null });
  });

  app.patch('/api/auth/profile', requireAuth, (req: Request, res: Response) => {
    try {
      const updated = authService.updateProfile(req.currentUser!.id, req.body);
      res.json({ user: updated });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.get('/api/auth/export', requireAuth, (req: Request, res: Response) => {
    try {
      const payload = authService.exportUserData(req.currentUser!.id);
      res.setHeader('Content-Disposition', 'attachment; filename="pharma-helper-account-export.json"');
      res.json(payload);
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  app.delete('/api/auth/account', requireAuth, (req: Request, res: Response) => {
    try {
      authService.deleteUserAccount(req.currentUser!.id);
      clearSessionCookie(req, res);
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof AuthError) {
        res.status(err.statusCode).json({ error: err.message, code: err.code });
        return;
      }
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  // ============================================================================
  // CURRICULUM & FTS5 SEARCH ROUTES
  // ============================================================================

  app.get('/api/curriculum/universities', (_req: Request, res: Response) => {
    res.json({ universities: curriculumService.listUniversities() });
  });

  app.get('/api/curriculum/modules', (req: Request, res: Response) => {
    const yearParam = req.query.year ? Number(req.query.year) : undefined;
    const studyYear =
      yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
        ? yearParam
        : undefined;
    const canSeeInactive =
      req.currentUser?.role === 'admin' || req.currentUser?.role === 'moderator';
    const includeInactive = canSeeInactive && req.query.includeInactive === 'true';

    res.json({
      modules: curriculumService.listCurriculum(studyYear, includeInactive),
    });
  });

  app.get('/api/curriculum/search', (req: Request, res: Response) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const yearParam = req.query.year ? Number(req.query.year) : undefined;
    const studyYear =
      yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
        ? yearParam
        : undefined;

    res.json(curriculumService.searchCurriculumFts(q, studyYear));
  });

  // ============================================================================
  // MODERATOR ROUTES (SEPARATED FROM ADMIN SYSTEM CONTROLS)
  // ============================================================================

  app.get(
    '/api/moderator/workspace',
    requirePermission('moderator:workspace'),
    (req: Request, res: Response) => {
      res.json({
        role: req.currentUser!.role,
        permissions: req.currentUser!.permissions,
        reviewQueueCount: 0,
        openReportsCount: 0,
        notes: 'Phase 0 Moderator workspace ready for Phase 1/5 question and document review.',
      });
    }
  );

  // ============================================================================
  // ADMIN ROUTES (STRICTLY ADMIN-ONLY PERMISSIONS)
  // ============================================================================

  app.post(
    '/api/admin/modules',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        const created = curriculumService.createModule(req.currentUser!.id, req.body);
        res.status(201).json({ module: created });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.patch(
    '/api/admin/modules/:id',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        const updated = curriculumService.updateModule(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ module: updated });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.delete(
    '/api/admin/modules/:id',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        curriculumService.deleteModule(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.post(
    '/api/admin/chapters',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        const created = curriculumService.createChapter(req.currentUser!.id, req.body);
        res.status(201).json({ chapter: created });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.patch(
    '/api/admin/chapters/:id',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        const updated = curriculumService.updateChapter(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ chapter: updated });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.delete(
    '/api/admin/chapters/:id',
    requirePermission('curriculum:write'),
    (req: Request, res: Response) => {
      try {
        curriculumService.deleteChapter(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.get('/api/admin/users', requirePermission('users:manage'), (_req: Request, res: Response) => {
    res.json({ users: authService.listUsersForAdmin() });
  });

  const roleAssignSchema = z.object({
    role: z.enum(['student', 'moderator', 'admin']),
  });

  app.patch(
    '/api/admin/users/:id/role',
    requirePermission('roles:assign'),
    (req: Request, res: Response) => {
      const parsed = roleAssignSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid role' });
        return;
      }
      try {
        const updated = authService.assignUserRole(
          req.currentUser!.id,
          String(req.params.id),
          parsed.data.role as UserRole
        );
        res.json({ user: updated });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    }
  );

  app.get(
    '/api/admin/audit-logs',
    requirePermission('audit:read'),
    (_req: Request, res: Response) => {
      res.json({ logs: authService.listAuditLogs(80) });
    }
  );

  return { app, authService, curriculumService };
}

async function startServer() {
  const conn = createDatabase();
  runMigrations(conn.sqlite);
  seedDatabase(conn.db);

  const { app, authService } = createApiApp(conn);
  authService.pruneExpiredSessions();
  await authService.syncEnvAdminIfConfigured();

  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const distDir = path.resolve(currentDir, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Pharma-Helper server listening on http://0.0.0.0:${PORT}`);
  });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  startServer().catch((err) => {
    console.error('Failed to start Pharma-Helper server:', err);
    process.exit(1);
  });
}
