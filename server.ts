import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import express, { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import cookieParser from 'cookie-parser';
import dotenv from 'dotenv';
import { z } from 'zod';
import { createDatabase, type DatabaseConnection } from './src/server/db/client';
import { runMigrations } from './src/server/db/migrate';
import { seedDatabase } from './src/server/db/seed';
import { contactMessages } from './src/server/db/schema';
import { AUTHORITATIVE_PLATFORM_PHASE } from './src/server/config/platform';
import {
  attachCurrentUser,
  clearSessionCookie,
  getSessionCookieDiagnostics,
  requireAuth,
  requirePermission,
  setSessionCookie,
  verifyCsrfOrigin,
  type SessionCookieAttributes,
} from './src/server/auth/middleware';
import { AuthError, AuthService, type UserRole } from './src/server/services/auth-service';
import {
  CurriculumError,
  CurriculumService,
  type CurriculumOriginFilter,
  type SemesterStatus,
  type VerificationStatus,
} from './src/server/services/curriculum-service';
import { CurriculumImportService } from './src/server/services/curriculum-import-service';
import {
  CurriculumStagingError,
  CurriculumStagingService,
} from './src/server/services/curriculum-staging-service';
import {
  DriveYearLinkError,
  DriveYearLinksService,
  type DriveProbeFetch,
} from './src/server/services/drive-year-links-service';
import {
  DriveDiscoveryError,
  DriveDiscoveryService,
  type DriveApiFetch,
} from './src/server/services/drive-discovery-service';
import {
  QuestionSourceTriageError,
  QuestionSourceTriageService,
} from './src/server/services/question-source-triage-service';
import type { QuestionSourceTriageStatus } from './src/lib/questionSourceTriageHelpers';
import { ImporterService } from './src/server/services/importer-service';
import {
  PracticeError,
  PracticeService,
  type PracticeCorrigeFilter,
  type PracticeQuestionTypeFilter,
} from './src/server/services/practice-service';
import {
  ExamError,
  ExamService,
  type ExamQuestionTypeFilter,
} from './src/server/services/exam-service';
import { AiTutorError, AiTutorService } from './src/server/services/ai-tutor-service';
import {
  QuestionError,
  QuestionService,
  type AnswerKeyStatusFilter,
  type QuestionStatus,
  type QuestionTypeStaffFilter,
} from './src/server/services/question-service';
import {
  SourcePageError,
  SourcePageService,
} from './src/server/services/source-page-service';
import {
  QuestionQaAuditError,
  QuestionQaAuditService,
} from './src/server/services/question-qa-audit-service';
import {
  SourcePageIntegrityError,
  SourcePageIntegrityService,
} from './src/server/services/source-page-integrity-service';
import {
  AnswerKeyArchaeologyError,
  AnswerKeyArchaeologyService,
} from './src/server/services/answer-key-archaeology-service';
import {
  OfficialKeyRecoveryError,
  OfficialKeyRecoveryService,
} from './src/server/services/official-key-recovery-service';
import { QcmHygieneService } from './src/server/services/qcm-hygiene-service';
import {
  VALID_QA_AUDIT_STATUSES,
  type QaAuditStatus,
} from './src/lib/questionCropAndAuditHelpers';
import { type QuestionType } from './src/server/services/scoring-service';
import { FlashcardError, FlashcardService } from './src/server/services/flashcard-service';
import { RetentionError, RetentionService } from './src/server/services/retention-service';
import { AnalyticsError, AnalyticsService } from './src/server/services/analytics-service';
import {
  AdminControlError,
  AdminControlService,
  type ReportEntityType,
  type ReportStatus,
} from './src/server/services/admin-control-service';
import {
  FullBackupError,
  FullBackupService,
  SANITIZED_BACKUP_WARNING_LABEL,
} from './src/server/services/full-backup-service';
import { hasPermission } from './src/server/services/auth-service';
import type { AIProvider } from './src/server/services/ai-provider';
import {
  DurableJobError,
  DurableJobService,
  type WorkflowJobStatus,
  type WorkflowJobType,
} from './src/server/services/durable-job-service';
import { SlidingWindowRateLimiter } from './src/server/services/rate-limit';
import { createStudyStudioRouter } from './src/server/routes/study-studio-routes';
import { sendContactForwardEmail, sendWelcomeEmail } from './src/server/services/mailer';
import {
  contactMessageSchema,
  createOAuthStateAndPkce,
  ensureAuthAndContactSchema,
  getGoogleOAuthConfig,
  getGoogleOAuthDiagnostics,
  getPublicSupportConfig,
  readAndClearGoogleOAuthStateCookie,
  setGoogleOAuthStateCookie,
  verifyOAuthState,
} from './src/server/services/google-oauth';
import { createRevisionHubRouter } from './src/server/routes/revision-hub-routes';
import { createStudioPublicationRouter } from './src/server/routes/studio-publication-routes';
import { ensureRevisionHubSchema } from './src/server/services/revision-hub-service';
import { createSubscriptionRouter } from './src/server/routes/subscription-routes';
import { ensureSubscriptionSchema } from './src/server/services/subscription-service';

dotenv.config({ quiet: true });

const PORT =
  process.env.NGINX_PORT &&
  process.env.PORT === process.env.NGINX_PORT &&
  process.env.DEFAULT_APP_PORT
    ? Number(process.env.DEFAULT_APP_PORT) || 3000
    : Number(process.env.PORT) || 3000;

function asyncRoute(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown> | unknown
): RequestHandler {
  return (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}

export async function createApiApp(
  conn: DatabaseConnection,
  options?: {
    nowProvider?: () => Date;
    backupDir?: string;
    fullBackupDir?: string;
    storageDir?: string;
    driveProbeFetch?: DriveProbeFetch;
    driveApiFetch?: DriveApiFetch;
    retryDelayMs?: number;
    aiProvider?: AIProvider;
    skipStartupReconciliation?: boolean;
  }
) {
  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production' || req.secure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    next();
  });

  const authService = new AuthService(conn);
  const curriculumService = new CurriculumService(conn);
  const curriculumImportService = new CurriculumImportService(conn);
  const curriculumStagingService = new CurriculumStagingService(conn);
  const driveYearLinksService = new DriveYearLinksService(
    conn,
    options?.nowProvider,
    options?.driveProbeFetch
  );
  const driveDiscoveryService = new DriveDiscoveryService(conn, {
    driveFetch: options?.driveApiFetch,
    nowProvider: options?.nowProvider,
    retryDelayMs: options?.retryDelayMs,
  });
  const questionSourceTriageService = new QuestionSourceTriageService(conn, {
    nowProvider: options?.nowProvider,
    driveFetch: options?.driveApiFetch,
    retryDelayMs: options?.retryDelayMs,
  });
  const durableJobService = new DurableJobService(conn, {
    nowProvider: options?.nowProvider,
    aiProvider: options?.aiProvider,
  });
  if (!options?.skipStartupReconciliation) {
    await driveDiscoveryService.reconcileInterruptedScansOnStartup();
    await durableJobService.reconcileInterruptedJobsOnStartup();
  }
  const questionService = new QuestionService(conn);
  const sourcePageService = new SourcePageService(conn);
  const sourcePageIntegrityService = new SourcePageIntegrityService(conn);
  const answerKeyArchaeologyService = new AnswerKeyArchaeologyService(conn);
  const officialKeyRecoveryService = new OfficialKeyRecoveryService(conn);
  const qcmHygieneService = new QcmHygieneService(conn);
  const questionQaAuditService = new QuestionQaAuditService(conn);
  const importerService = new ImporterService(conn.db);
  const practiceService = new PracticeService(conn.db, options?.nowProvider);
  const examService = new ExamService(conn.db, options?.nowProvider);
  const aiTutorService = new AiTutorService(conn.db);
  const flashcardService = new FlashcardService(conn.db, options?.nowProvider);
  const retentionService = new RetentionService(conn.db, flashcardService, options?.nowProvider);
  const analyticsService = new AnalyticsService(conn.db, options?.nowProvider);
  const adminControlService = new AdminControlService(conn, {
    backupDir: options?.backupDir,
    fullBackupDir: options?.fullBackupDir,
    nowProvider: options?.nowProvider,
  });
  const fullBackupService = new FullBackupService(conn, {
    fullBackupDir: options?.fullBackupDir,
    backupDir: options?.backupDir,
    storageDir: options?.storageDir,
    nowProvider: options?.nowProvider,
  });
  const authRateLimiter = new SlidingWindowRateLimiter(20, 15 * 60 * 1000);
  const sensitiveAdminRateLimiter = new SlidingWindowRateLimiter(40, 5 * 60 * 1000);
  const qrocBatchRateLimiter = new SlidingWindowRateLimiter(120, 5 * 60 * 1000);
  const aiSolveRateLimiter = new SlidingWindowRateLimiter(30, 5 * 60 * 1000);
  const reportSubmitRateLimiter = new SlidingWindowRateLimiter(20, 15 * 60 * 1000);
  const contactRateLimiter = new SlidingWindowRateLimiter(5, 15 * 60 * 1000);
  const isDevDiagnosticsEnabled = process.env.NODE_ENV !== 'production';
  const currentDbHostname = (() => {
    if (conn.config.provider !== 'turso') return 'local-sqlite';
    try {
      return new URL(conn.config.sanitizedTarget).hostname;
    } catch {
      return 'remote-turso';
    }
  })();
  let lastDevLoginTrace: {
    at: string;
    loginHttpStatus: number;
    cookieIssued: boolean;
    cookieAttributes: SessionCookieAttributes | null;
    sessionId: string | null;
    sessionInsertedInDb: boolean;
    dbHostname: string;
    requestOrigin: string | null;
    requestHost: string | null;
    forwardedHost: string | null;
    xForwardedProto: string | null;
    isHttpsRequest: boolean;
    errorCode: string | null;
  } | null = null;

  app.use(express.json({ limit: '6mb' }));
  app.use(cookieParser());
  app.use('/api/auth', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/admin', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', verifyCsrfOrigin);
  app.use(
    '/api',
    asyncRoute(async (req: Request, _res: Response, next: NextFunction) => {
      if (req.path === '/health') {
        next();
        return;
      }
      await ensureAuthAndContactSchema(conn);
      await ensureRevisionHubSchema(conn);
      await ensureSubscriptionSchema(conn);
      next();
    })
  );
  app.use('/api', attachCurrentUser(authService));
  app.use('/api/studio', createStudyStudioRouter(conn, options?.nowProvider));
  app.use('/api', createStudioPublicationRouter(conn));
  app.use('/api', createRevisionHubRouter(conn));
  app.use('/api', createSubscriptionRouter(conn, { nowProvider: options?.nowProvider }));

  app.get(
    '/api/health',
    asyncRoute(async (_req: Request, res: Response) => {
      const dbConfig = conn.config;
      const connectivity = await conn.verifyConnectivity();
      let walMode: string | null = null;
      if (conn.mode === 'local-sqlite' && conn.path !== ':memory:') {
        try {
          const pragmaRow = await conn.queryGet<{ journal_mode?: string }>('PRAGMA journal_mode');
          walMode = pragmaRow?.journal_mode ?? null;
        } catch {
          walMode = null;
        }
      }
      const tursoConfigured = dbConfig.provider === 'turso';
      const tursoVerified = Boolean(conn.isRemote && connectivity.ok);
      res.status(connectivity.ok ? 200 : 503).json({
        status: connectivity.ok ? 'ok' : 'degraded',
        phase: AUTHORITATIVE_PLATFORM_PHASE,
        database: {
          provider: dbConfig.provider,
          driver: conn.driver,
          mode: dbConfig.mode,
          walMode,
          connectivity: {
            ok: connectivity.ok,
            latencyMs: connectivity.latencyMs,
            error:
              process.env.NODE_ENV === 'production' && connectivity.error
                ? 'Database connectivity check failed'
                : (connectivity.error ?? null),
          },
        },
        storage: {
          activeProvider: dbConfig.provider,
          tursoConfigured,
          tursoVerified,
        },
        aiEnabled: Boolean(process.env.GEMINI_API_KEY?.trim()),
        timestamp: new Date().toISOString(),
      });
    })
  );

  // ============================================================================
  // AUTHENTICATION & ACCOUNT ROUTES
  // ============================================================================

  app.get(
    '/api/auth/setup-status',
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({
        adminClaimed: await authService.isAdminClaimed(),
      });
    })
  );

  app.post(
    '/api/auth/claim-admin',
    asyncRoute(async (req: Request, res: Response) => {
      const limit = authRateLimiter.check(`claim:${req.ip ?? 'unknown'}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests, please try again later' });
        return;
      }

      try {
        const admin = await authService.claimInitialAdmin(req.body);
        const session = await authService.createSession(admin.id, {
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
        console.error('[claim-admin error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/auth/register',
    asyncRoute(async (req: Request, res: Response) => {
      const limit = authRateLimiter.check(`register:${req.ip ?? 'unknown'}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many registration attempts, please wait' });
        return;
      }

      try {
        const user = await authService.registerStudent(req.body);
        const session = await authService.createSession(user.id, {
          userAgent: req.headers['user-agent'] ?? null,
          ipAddress: req.ip ?? null,
        });
        setSessionCookie(req, res, session.rawToken, session.expiresAt);
        if (user.email) {
          const mailResult = await sendWelcomeEmail({
            to: user.email,
            fullName: user.fullName,
            locale: user.preferredLocale,
          }).catch((mailErr) => {
            const msg = mailErr instanceof Error ? mailErr.message : String(mailErr);
            console.error('[register welcome email error]', msg);
            return { sent: false, error: msg };
          });
          if (!mailResult.sent) {
            console.error('[register welcome email not sent]', {
              skipped: Boolean('skipped' in mailResult && mailResult.skipped),
              error: mailResult.error ?? 'unknown',
            });
          }
        }
        res.status(201).json({ user });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[register error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Public Contact / Support configuration (never exposes secrets)
  app.get('/api/contact/info', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getPublicSupportConfig(req));
  });

  // Contact / Support inquiry submission
  app.post(
    '/api/contact',
    asyncRoute(async (req: Request, res: Response) => {
      const limit = contactRateLimiter.check(`contact:${req.ip ?? 'unknown'}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: 'Too many contact requests. Please wait before trying again.',
          code: 'RATE_LIMITED',
        });
        return;
      }

      const parsed = contactMessageSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid contact form input',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      await ensureAuthAndContactSchema(conn);
      const id = `msg-${crypto.randomUUID()}`;
      const userId = req.currentUser?.id ?? null;

      await conn.db
        .insert(contactMessages)
        .values({
          id,
          userId,
          name: parsed.data.name,
          email: parsed.data.email,
          subject: parsed.data.subject,
          message: parsed.data.message,
        })
        .run();

      const mailResult = await sendContactForwardEmail({
        name: parsed.data.name,
        email: parsed.data.email,
        subject: parsed.data.subject,
        message: parsed.data.message,
        userId,
      });

      res.status(201).json({
        ok: true,
        id,
        emailSent: mailResult.sent,
      });
    })
  );

  // Google Sign-In OAuth 2.0 (Authorization Code + PKCE, stateless HttpOnly state cookie for Vercel serverless)
  app.get('/api/auth/google', (req: Request, res: Response) => {
    const config = getGoogleOAuthConfig(req);
    if (!config) {
      if (req.query.check === '1' || req.headers.accept?.includes('application/json')) {
        const diag = getGoogleOAuthDiagnostics(req);
        res.status(501).json({
          error: 'Google Sign-In is not configured on this server',
          code: 'GOOGLE_NOT_CONFIGURED',
          missing: diag.missing,
        });
        return;
      }
      res.redirect(302, '/?authError=google_not_configured');
      return;
    }

    const { state, codeVerifier, codeChallenge } = createOAuthStateAndPkce();
    setGoogleOAuthStateCookie(req, res, { state, codeVerifier });

    const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    authUrl.searchParams.set('client_id', config.clientId);
    authUrl.searchParams.set('redirect_uri', config.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'openid email profile');
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('prompt', 'select_account');

    res.redirect(302, authUrl.toString());
  });

  const handleGoogleOAuthCallback = asyncRoute(async (req: Request, res: Response) => {
    const stored = readAndClearGoogleOAuthStateCookie(req, res);

    const providerError = typeof req.query.error === 'string' ? req.query.error : null;
    if (providerError) {
      res.redirect(302, '/?authError=google_cancelled');
      return;
    }

    const config = getGoogleOAuthConfig(req);
    if (!config) {
      res.redirect(302, '/?authError=google_not_configured');
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';

    if (!stored || !state || !verifyOAuthState(stored.state, state)) {
      res.redirect(302, '/?authError=google_state_invalid');
      return;
    }

    if (!code) {
      res.redirect(302, '/?authError=google_failed');
      return;
    }

    const tokenAbort = new AbortController();
    const tokenTimer = setTimeout(() => tokenAbort.abort(), 10_000);
    let accessToken = '';
    try {
      const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          code_verifier: stored.codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: config.redirectUri,
        }).toString(),
        signal: tokenAbort.signal,
      });

      if (!tokenRes.ok) {
        console.error('[google oauth] token exchange failed with status', tokenRes.status);
        res.redirect(302, '/?authError=google_failed');
        return;
      }

      const tokenJson = (await tokenRes.json()) as { access_token?: unknown };
      if (typeof tokenJson.access_token !== 'string' || !tokenJson.access_token) {
        console.error('[google oauth] missing access_token in token response');
        res.redirect(302, '/?authError=google_failed');
        return;
      }
      accessToken = tokenJson.access_token;
    } catch (err) {
      console.error('[google oauth] token exchange error:', err instanceof Error ? err.message : String(err));
      res.redirect(302, '/?authError=google_failed');
      return;
    } finally {
      clearTimeout(tokenTimer);
    }

    const infoAbort = new AbortController();
    const infoTimer = setTimeout(() => infoAbort.abort(), 10_000);
    let profile: {
      sub?: unknown;
      email?: unknown;
      email_verified?: unknown;
      name?: unknown;
      locale?: unknown;
    } = {};
    try {
      const infoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: infoAbort.signal,
      });
      if (!infoRes.ok) {
        console.error('[google oauth] userinfo failed with status', infoRes.status);
        res.redirect(302, '/?authError=google_failed');
        return;
      }
      profile = (await infoRes.json()) as typeof profile;
    } catch (err) {
      console.error('[google oauth] userinfo error:', err instanceof Error ? err.message : String(err));
      res.redirect(302, '/?authError=google_failed');
      return;
    } finally {
      clearTimeout(infoTimer);
    }

    const googleId = typeof profile.sub === 'string' ? profile.sub : '';
    const email = typeof profile.email === 'string' ? profile.email : '';
    const emailVerified = profile.email_verified === true;
    const fullName = typeof profile.name === 'string' ? profile.name : null;
    const preferredLocale: 'fr' | 'ar' =
      typeof profile.locale === 'string' && profile.locale.toLowerCase().startsWith('ar')
        ? 'ar'
        : 'fr';

    try {
      const { user, isNewUser } = await authService.findOrCreateGoogleUser({
        googleId,
        email,
        emailVerified,
        fullName,
        preferredLocale,
      });
      const session = await authService.createSession(user.id, {
        userAgent: req.headers['user-agent'] ?? null,
        ipAddress: req.ip ?? null,
      });
      setSessionCookie(req, res, session.rawToken, session.expiresAt);

      if (isNewUser && user.email) {
        const mailResult = await sendWelcomeEmail({
          to: user.email,
          fullName: user.fullName,
          locale: user.preferredLocale,
        }).catch((mailErr) => {
          const msg = mailErr instanceof Error ? mailErr.message : String(mailErr);
          console.error('[google oauth welcome email error]', msg);
          return { sent: false, error: msg };
        });
        if (!mailResult.sent) {
          console.error('[google oauth welcome email not sent]', {
            skipped: Boolean('skipped' in mailResult && mailResult.skipped),
            error: mailResult.error ?? 'unknown',
          });
        }
      } else {
        console.info('[google oauth] welcome email skipped', {
          isNewUser,
          hasEmail: Boolean(user.email),
        });
      }

      res.redirect(302, '/');
    } catch (err) {
      if (err instanceof AuthError) {
        if (err.code === 'ACCOUNT_INACTIVE') {
          res.redirect(302, '/?authError=account_inactive');
          return;
        }
        if (err.code === 'GOOGLE_EMAIL_UNVERIFIED') {
          res.redirect(302, '/?authError=google_email_unverified');
          return;
        }
        if (err.code === 'GOOGLE_ACCOUNT_MISMATCH') {
          res.redirect(302, '/?authError=google_account_mismatch');
          return;
        }
      }
      console.error('[google oauth] user provisioning error:', err instanceof Error ? err.message : String(err));
      res.redirect(302, '/?authError=google_failed');
    }
  });

  app.get('/api/auth/google/callback', handleGoogleOAuthCallback);
  app.get('/api/auth/google/callback/', handleGoogleOAuthCallback);

  app.post(
    '/api/auth/login',
    asyncRoute(async (req: Request, res: Response) => {
      const limit = authRateLimiter.check(`login:${req.ip ?? 'unknown'}`);
      const reqDiag = isDevDiagnosticsEnabled ? getSessionCookieDiagnostics(req) : null;
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        if (isDevDiagnosticsEnabled && reqDiag) {
          lastDevLoginTrace = {
            at: new Date().toISOString(),
            loginHttpStatus: 429,
            cookieIssued: false,
            cookieAttributes: null,
            sessionId: null,
            sessionInsertedInDb: false,
            dbHostname: currentDbHostname,
            requestOrigin: reqDiag.requestOrigin,
            requestHost: reqDiag.requestHost,
            forwardedHost: reqDiag.forwardedHost,
            xForwardedProto: reqDiag.xForwardedProto,
            isHttpsRequest: reqDiag.isHttpsRequest,
            errorCode: 'RATE_LIMITED',
          };
          res.status(429).json({
            error: 'Too many login attempts, please wait',
            devAuthDiagnostics: {
              ...lastDevLoginTrace,
              sessionId: undefined,
              dbProvider: conn.config.provider,
              dbMode: conn.config.mode,
            },
          });
          return;
        }
        res.status(429).json({ error: 'Too many login attempts, please wait' });
        return;
      }

      try {
        const result = await authService.login(req.body, {
          userAgent: req.headers['user-agent'] ?? null,
          ipAddress: req.ip ?? null,
        });
        const cookieAttributes = setSessionCookie(req, res, result.token, result.expiresAt);
        if (isDevDiagnosticsEnabled && reqDiag) {
          const insertedCheck = await authService.verifySessionExistsById(result.sessionId);
          lastDevLoginTrace = {
            at: new Date().toISOString(),
            loginHttpStatus: 200,
            cookieIssued: true,
            cookieAttributes,
            sessionId: result.sessionId,
            sessionInsertedInDb: insertedCheck.exists,
            dbHostname: currentDbHostname,
            requestOrigin: reqDiag.requestOrigin,
            requestHost: reqDiag.requestHost,
            forwardedHost: reqDiag.forwardedHost,
            xForwardedProto: reqDiag.xForwardedProto,
            isHttpsRequest: reqDiag.isHttpsRequest,
            errorCode: null,
          };
          res.json({
            user: result.user,
            devAuthDiagnostics: {
              at: lastDevLoginTrace.at,
              loginHttpStatus: 200,
              cookieIssued: true,
              cookieAttributes,
              sessionInsertedInDb: insertedCheck.exists,
              dbHostname: currentDbHostname,
              requestOrigin: reqDiag.requestOrigin,
              requestHost: reqDiag.requestHost,
              forwardedHost: reqDiag.forwardedHost,
              xForwardedProto: reqDiag.xForwardedProto,
              isHttpsRequest: reqDiag.isHttpsRequest,
              errorCode: null,
              dbProvider: conn.config.provider,
              dbMode: conn.config.mode,
            },
          });
          return;
        }
        res.json({ user: result.user });
      } catch (err) {
        if (err instanceof AuthError) {
          if (isDevDiagnosticsEnabled && reqDiag) {
            lastDevLoginTrace = {
              at: new Date().toISOString(),
              loginHttpStatus: err.statusCode,
              cookieIssued: false,
              cookieAttributes: null,
              sessionId: null,
              sessionInsertedInDb: false,
              dbHostname: currentDbHostname,
              requestOrigin: reqDiag.requestOrigin,
              requestHost: reqDiag.requestHost,
              forwardedHost: reqDiag.forwardedHost,
              xForwardedProto: reqDiag.xForwardedProto,
              isHttpsRequest: reqDiag.isHttpsRequest,
              errorCode: err.code,
            };
            res.status(err.statusCode).json({
              error: err.message,
              code: err.code,
              devAuthDiagnostics: {
                at: lastDevLoginTrace.at,
                loginHttpStatus: err.statusCode,
                cookieIssued: false,
                cookieAttributes: null,
                sessionInsertedInDb: false,
                dbHostname: currentDbHostname,
                requestOrigin: reqDiag.requestOrigin,
                requestHost: reqDiag.requestHost,
                forwardedHost: reqDiag.forwardedHost,
                xForwardedProto: reqDiag.xForwardedProto,
                isHttpsRequest: reqDiag.isHttpsRequest,
                errorCode: err.code,
                dbProvider: conn.config.provider,
                dbMode: conn.config.mode,
              },
            });
            return;
          }
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[login error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/auth/logout',
    asyncRoute(async (req: Request, res: Response) => {
      const tokensToRevoke =
        req.sessionTokens && req.sessionTokens.length > 0
          ? req.sessionTokens
          : req.sessionToken
            ? [req.sessionToken]
            : [];
      for (const token of tokensToRevoke) {
        await authService.revokeSessionToken(token);
      }
      clearSessionCookie(req, res);
      res.json({ ok: true });
    })
  );

  app.get(
    '/api/auth/me',
    asyncRoute(async (req: Request, res: Response) => {
      if (!isDevDiagnosticsEnabled) {
        res.json({ user: req.currentUser ?? null });
        return;
      }

      const reqDiag = getSessionCookieDiagnostics(req);
      const tokenCandidates =
        req.sessionTokens && req.sessionTokens.length > 0
          ? req.sessionTokens
          : req.sessionToken
            ? [req.sessionToken]
            : [];
      const tokenDiag = await authService.diagnoseSessionToken(
        tokenCandidates,
        lastDevLoginTrace?.sessionId ?? null
      );
      const lastLoginDbStatus = lastDevLoginTrace?.sessionId
        ? await authService.verifySessionExistsById(lastDevLoginTrace.sessionId)
        : null;

      res.json({
        user: req.currentUser ?? null,
        devAuthDiagnostics: {
          at: new Date().toISOString(),
          meHttpStatus: 200,
          ...reqDiag,
          ...tokenDiag,
          authenticationSucceeded: Boolean(req.currentUser),
          dbProvider: conn.config.provider,
          dbMode: conn.config.mode,
          dbHostname: currentDbHostname,
          databaseHostnameMatch: lastDevLoginTrace
            ? lastDevLoginTrace.dbHostname === currentDbHostname
            : null,
          lastLoginSessionStillInDb: lastLoginDbStatus ? lastLoginDbStatus.exists : null,
          lastLoginSessionExpired: lastLoginDbStatus ? lastLoginDbStatus.expired : null,
          lastLoginTrace: lastDevLoginTrace
            ? {
                at: lastDevLoginTrace.at,
                loginHttpStatus: lastDevLoginTrace.loginHttpStatus,
                cookieIssued: lastDevLoginTrace.cookieIssued,
                cookieAttributes: lastDevLoginTrace.cookieAttributes,
                sessionInsertedInDb: lastDevLoginTrace.sessionInsertedInDb,
                dbHostname: lastDevLoginTrace.dbHostname,
                requestOrigin: lastDevLoginTrace.requestOrigin,
                requestHost: lastDevLoginTrace.requestHost,
                forwardedHost: lastDevLoginTrace.forwardedHost,
                xForwardedProto: lastDevLoginTrace.xForwardedProto,
                isHttpsRequest: lastDevLoginTrace.isHttpsRequest,
                errorCode: lastDevLoginTrace.errorCode,
              }
            : null,
        },
      });
    })
  );

  app.patch(
    '/api/auth/profile',
    requireAuth,
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await authService.updateProfile(req.currentUser!.id, req.body);
        res.json({ user: updated });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[profile update error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/auth/export',
    requireAuth,
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const payload = await authService.exportUserData(req.currentUser!.id);
        res.setHeader('Content-Disposition', 'attachment; filename="pharma-helper-account-export.json"');
        res.json(payload);
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[account export error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/auth/account',
    requireAuth,
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await authService.deleteUserAccount(req.currentUser!.id);
        clearSessionCookie(req, res);
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[account delete error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // CURRICULUM & FTS5 SEARCH ROUTES
  // ============================================================================

  app.get(
    '/api/curriculum/universities',
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ universities: await curriculumService.listUniversities() });
    })
  );

  app.get(
    '/api/curriculum/modules',
    asyncRoute(async (req: Request, res: Response) => {
      const yearParam = req.query.year ? Number(req.query.year) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;
      const semesterParam = req.query.semester ? Number(req.query.semester) : undefined;
      const semester = semesterParam === 1 || semesterParam === 2 ? semesterParam : undefined;
      const universityId =
        typeof req.query.universityId === 'string' && req.query.universityId
          ? req.query.universityId
          : undefined;
      const scopeParam = typeof req.query.universityScope === 'string' ? req.query.universityScope : undefined;
      const universityScope =
        scopeParam === 'all' || scopeParam === 'compatible' || scopeParam === 'specific'
          ? scopeParam
          : 'compatible';

      const canSeeInactive =
        req.currentUser?.role === 'admin' || req.currentUser?.role === 'moderator';
      const includeInactive = canSeeInactive && req.query.includeInactive === 'true';

      const rawVerificationStatus =
        typeof req.query.verificationStatus === 'string' ? req.query.verificationStatus : 'all';
      const verificationStatus: VerificationStatus | 'all' =
        rawVerificationStatus === 'draft' ||
        rawVerificationStatus === 'in_review' ||
        rawVerificationStatus === 'verified' ||
        rawVerificationStatus === 'rejected'
          ? rawVerificationStatus
          : 'all';

      const rawOrigin = typeof req.query.origin === 'string' ? req.query.origin : 'all';
      const origin: CurriculumOriginFilter =
        rawOrigin === 'official' || rawOrigin === 'demo' ? rawOrigin : 'all';

      const rawSemesterStatus =
        typeof req.query.semesterStatus === 'string' ? req.query.semesterStatus : 'all';
      const semesterStatus: SemesterStatus | 'all' =
        rawSemesterStatus === 's1' ||
        rawSemesterStatus === 's2' ||
        rawSemesterStatus === 'annual' ||
        rawSemesterStatus === 'unconfirmed'
          ? rawSemesterStatus
          : 'all';

      res.json({
        modules: await curriculumService.listCurriculum(studyYear, includeInactive, {
          semester,
          semesterStatus,
          universityId,
          universityScope,
          verificationStatus,
          origin,
        }),
      });
    })
  );

  app.get(
    '/api/curriculum/search',
    asyncRoute(async (req: Request, res: Response) => {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const yearParam = req.query.year ? Number(req.query.year) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;
      const semesterParam = req.query.semester ? Number(req.query.semester) : undefined;
      const semester = semesterParam === 1 || semesterParam === 2 ? semesterParam : undefined;
      const rawSemesterStatus =
        typeof req.query.semesterStatus === 'string' ? req.query.semesterStatus : 'all';
      const semesterStatus: SemesterStatus | 'all' =
        rawSemesterStatus === 's1' ||
        rawSemesterStatus === 's2' ||
        rawSemesterStatus === 'annual' ||
        rawSemesterStatus === 'unconfirmed'
          ? rawSemesterStatus
          : 'all';
      const universityId =
        typeof req.query.universityId === 'string' && req.query.universityId
          ? req.query.universityId
          : undefined;
      const scopeParam = typeof req.query.universityScope === 'string' ? req.query.universityScope : undefined;
      const universityScope =
        scopeParam === 'all' || scopeParam === 'compatible' || scopeParam === 'specific'
          ? scopeParam
          : 'compatible';

      res.json(
        await curriculumService.searchCurriculumFts(q, studyYear, {
          semester,
          semesterStatus,
          universityId,
          universityScope,
        })
      );
    })
  );

  app.get(
    '/api/library/drive-years',
    requirePermission('study:read'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ years: await driveYearLinksService.listForStudent() });
    })
  );

  // ============================================================================
  // PHASE 1 — STUDENT PRACTICE ENGINE, HISTORY & BOOKMARKS
  // ============================================================================

  app.get(
    '/api/practice/questions',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await practiceService.listPracticePool(req.currentUser!.id, {
          studyYear: req.query.year ? Number(req.query.year) : undefined,
          semester: req.query.semester ? Number(req.query.semester) : undefined,
          universityId:
            typeof req.query.universityId === 'string' && req.query.universityId
              ? req.query.universityId
              : undefined,
          universityScope:
            req.query.universityScope === 'all' ||
            req.query.universityScope === 'compatible' ||
            req.query.universityScope === 'specific'
              ? req.query.universityScope
              : 'compatible',
          moduleId: typeof req.query.moduleId === 'string' && req.query.moduleId ? req.query.moduleId : undefined,
          chapterId: typeof req.query.chapterId === 'string' && req.query.chapterId ? req.query.chapterId : undefined,
          questionType: (() => {
            const raw = typeof req.query.type === 'string' ? req.query.type.trim().toUpperCase() : 'ALL';
            return (
              raw === 'QCM_QCS' || raw === 'QCS' || raw === 'QCM' || raw === 'QROC' ? raw : 'all'
            ) as PracticeQuestionTypeFilter;
          })(),
          corrigeFilter: (() => {
            const raw =
              typeof req.query.corrigeFilter === 'string'
                ? req.query.corrigeFilter.trim().toLowerCase()
                : 'all';
            return (
              raw === 'official_only' || raw === 'sans_corrige_only' ? raw : 'all'
            ) as PracticeCorrigeFilter;
          })(),
          difficulty: req.query.difficulty ? Number(req.query.difficulty) : undefined,
          filter: typeof req.query.filter === 'string' && req.query.filter ? req.query.filter : 'all',
          limit: req.query.limit ? Number(req.query.limit) : 20,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/practice/attempts',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await practiceService.startPracticeAttempt(req.currentUser!.id, req.body);
        res.status(201).json(detail);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/practice/attempts',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const history = await practiceService.listPracticeHistory(req.currentUser!.id);
      res.json({ attempts: history });
    })
  );

  app.get(
    '/api/practice/attempts/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await practiceService.getAttemptDetail(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/practice/attempts/:id/answer',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await practiceService.submitPracticeAnswer(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/practice/attempts/:id/qroc-reveal',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await practiceService.revealPracticeQrocAnswer(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/practice/attempts/:id/finish',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const summary = await practiceService.finishAttempt(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json({ attempt: summary });
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/practice/incorrect',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const items = await practiceService.listIncorrectQuestions(req.currentUser!.id);
      res.json({ items });
    })
  );

  app.get(
    '/api/bookmarks',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const items = await practiceService.listBookmarkedQuestions(req.currentUser!.id);
      res.json({ items });
    })
  );

  app.post(
    '/api/bookmarks',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await practiceService.addBookmark(req.currentUser!.id, req.body);
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof PracticeError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/bookmarks/:questionId',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const result = await practiceService.removeBookmark(
        req.currentUser!.id,
        String(req.params.questionId)
      );
      res.json(result);
    })
  );

  const aiSolveBodySchema = z.object({
    studentAttempt: z.string().trim().max(4000).optional().nullable(),
    studentAttemptImageDataUrl: z.string().trim().max(2_800_000).optional().nullable(),
  });

  app.post(
    '/api/questions/:id/ai-solve',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = aiSolveRateLimiter.check(`ai-solve:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: 'Trop de requêtes vers le tuteur IA. Veuillez patienter un instant.',
          code: 'AI_RATE_LIMITED',
        });
        return;
      }

      const parsed = aiSolveBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid AI solve request body',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      try {
        const result = await aiTutorService.solveQuestion({
          questionId: String(req.params.id),
          studentAttempt: parsed.data.studentAttempt ?? null,
          studentAttemptImageDataUrl: parsed.data.studentAttemptImageDataUrl ?? null,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof AiTutorError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  const aiChatBodySchema = z.object({
    message: z.string().trim().min(1).max(2000),
    history: z
      .array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string().trim().min(1).max(2500),
        })
      )
      .max(10)
      .optional(),
    canonicalSolution: z.string().trim().max(8000).optional().nullable(),
    studentAttempt: z.string().trim().max(4000).optional().nullable(),
  });

  app.post(
    '/api/questions/:id/ai-chat',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = aiSolveRateLimiter.check(`ai-solve:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({
          error: 'Trop de requêtes vers le tuteur IA. Veuillez patienter un instant.',
          code: 'AI_RATE_LIMITED',
        });
        return;
      }

      const parsed = aiChatBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: parsed.error.issues[0]?.message ?? 'Invalid AI chat request body',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      try {
        const result = await aiTutorService.askFollowUp({
          questionId: String(req.params.id),
          message: parsed.data.message,
          history: parsed.data.history,
          canonicalSolution: parsed.data.canonicalSolution ?? null,
          studentAttempt: parsed.data.studentAttempt ?? null,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof AiTutorError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // PHASE 2 — EXAM SIMULATOR (STUDENT ROUTES)
  // ============================================================================

  app.get(
    '/api/exams/sets',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const yearParam = req.query.year ? Number(req.query.year) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;
      const semesterParam = req.query.semester ? Number(req.query.semester) : undefined;
      const semester = semesterParam === 1 || semesterParam === 2 ? semesterParam : undefined;
      const moduleId =
        typeof req.query.moduleId === 'string' && req.query.moduleId
          ? req.query.moduleId
          : undefined;
      const universityId =
        typeof req.query.universityId === 'string' && req.query.universityId
          ? req.query.universityId
          : undefined;
      const scopeParam = typeof req.query.universityScope === 'string' ? req.query.universityScope : undefined;
      const universityScope =
        scopeParam === 'all' || scopeParam === 'compatible' || scopeParam === 'specific'
          ? scopeParam
          : 'compatible';

      res.json({
        examSets: await examService.listExamSets({
          includeUnpublished: false,
          studyYear,
          semester,
          moduleId,
          universityId,
          universityScope,
        }),
      });
    })
  );

  app.get(
    '/api/exams/templates',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const yearParam = req.query.year ? Number(req.query.year) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;
      const semesterParam = req.query.semester ? Number(req.query.semester) : undefined;
      const semester = semesterParam === 1 || semesterParam === 2 ? semesterParam : undefined;
      const moduleId =
        typeof req.query.moduleId === 'string' && req.query.moduleId
          ? req.query.moduleId
          : undefined;
      const universityId =
        typeof req.query.universityId === 'string' && req.query.universityId
          ? req.query.universityId
          : undefined;
      const scopeParam = typeof req.query.universityScope === 'string' ? req.query.universityScope : undefined;
      const universityScope =
        scopeParam === 'all' || scopeParam === 'compatible' || scopeParam === 'specific'
          ? scopeParam
          : 'compatible';

      res.json({
        templates: await examService.listExamTemplates({
          includeUnpublished: false,
          studyYear,
          semester,
          moduleId,
          universityId,
          universityScope,
        }),
      });
    })
  );

  app.get(
    '/api/exams/random/preview',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const moduleId = typeof req.query.moduleId === 'string' ? req.query.moduleId : '';
        if (!moduleId) {
          res.status(400).json({ error: 'moduleId is required', code: 'VALIDATION_ERROR' });
          return;
        }
        const chapterId =
          typeof req.query.chapterId === 'string' && req.query.chapterId
            ? req.query.chapterId
            : null;
        const typeParam = typeof req.query.type === 'string' ? req.query.type.trim().toUpperCase() : 'ALL';
        const questionType: ExamQuestionTypeFilter =
          typeParam === 'QCM_QCS' ||
          typeParam === 'QCS' ||
          typeParam === 'QCM' ||
          typeParam === 'QROC'
            ? typeParam
            : 'all';
        const includeSansCorrige =
          req.query.includeSansCorrige === 'true' || req.query.includeSansCorrige === '1';
        const preview = await examService.previewRandomExamPool({
          moduleId,
          chapterId,
          questionType,
          includeSansCorrige,
        });
        res.json(preview);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/exams/attempts/fixed',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await examService.startFixedExamAttempt(req.currentUser!.id, req.body);
        res.status(201).json(detail);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/exams/attempts/random',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await examService.startRandomExamAttempt(req.currentUser!.id, req.body);
        res.status(201).json(detail);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/exams/attempts/active',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const active = await examService.getActiveExamAttempt(req.currentUser!.id);
      res.json({ activeAttempt: active });
    })
  );

  app.get(
    '/api/exams/attempts',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const history = await examService.listExamHistory(req.currentUser!.id);
      res.json({ attempts: history });
    })
  );

  app.get(
    '/api/exams/attempts/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await examService.getExamAttemptDetail(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.put(
    '/api/exams/attempts/:id/items/:questionId',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const saved = await examService.autosaveExamItem(
          req.currentUser!.id,
          String(req.params.id),
          String(req.params.questionId),
          req.body
        );
        res.json(saved);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/exams/attempts/:id/qroc-reveal',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const revealed = await examService.revealExamQrocAnswer(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(revealed);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/exams/attempts/:id/submit',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await examService.submitExamAttempt(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // MODERATOR & STAFF QUESTION BANK ROUTES (SEPARATED FROM ADMIN SYSTEM CONTROLS)
  // ============================================================================

  app.get(
    '/api/moderator/workspace',
    requirePermission('moderator:workspace'),
    asyncRoute(async (req: Request, res: Response) => {
      const [stats, qcmQcsStats, qrocStats, openReportsCount] = await Promise.all([
        questionService.getReviewQueueStats(),
        questionService.getReviewQueueStats({ questionType: 'QCM_QCS' }),
        questionService.getReviewQueueStats({ questionType: 'QROC' }),
        adminControlService.getOpenReportsCount(),
      ]);
      res.json({
        role: req.currentUser!.role,
        permissions: req.currentUser!.permissions,
        reviewQueueCount: stats.reviewQueueCount,
        draftCount: stats.draftCount,
        inReviewCount: stats.inReviewCount,
        inReviewVerifiedCount: stats.inReviewVerifiedCount,
        inReviewNeedsKeyCount: stats.inReviewNeedsKeyCount,
        inReviewMissingDiagramCount: stats.inReviewMissingDiagramCount,
        flaggedCount: stats.flaggedCount,
        publishedQuestionsCount: stats.publishedCount,
        qcmQcsReviewQueueCount: qcmQcsStats.reviewQueueCount,
        qcmQcsInReviewMissingDiagramCount: qcmQcsStats.inReviewMissingDiagramCount,
        qcmQcsPublishedCount: qcmQcsStats.publishedCount,
        qrocReviewQueueCount: qrocStats.reviewQueueCount,
        qrocInReviewCount: qrocStats.inReviewCount,
        qrocInReviewMissingDiagramCount: qrocStats.inReviewMissingDiagramCount,
        qrocPublishedCount: qrocStats.publishedCount,
        openReportsCount,
        notes: 'Phase 1–9 question review queue (QCM/QCS & QROC), report triage, and governance active.',
      });
    })
  );

  app.get(
    '/api/staff/questions',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
      const validStatuses = new Set(['all', 'draft', 'in_review', 'published', 'flagged', 'retired']);
      const status = (validStatuses.has(statusParam) ? statusParam : 'all') as QuestionStatus | 'all';

      const yearParam = req.query.year ? Number(req.query.year) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;

      const typeParam = typeof req.query.type === 'string' ? req.query.type.trim().toUpperCase() : 'ALL';
      const questionType: QuestionTypeStaffFilter =
        typeParam === 'QCM_QCS' ||
        typeParam === 'QCS' ||
        typeParam === 'QCM' ||
        typeParam === 'QROC'
          ? typeParam
          : 'all';

      const statsScopeRaw =
        typeof req.query.statsScope === 'string' ? req.query.statsScope.trim().toUpperCase() : '';
      const statsQuestionType: 'QCM_QCS' | 'QROC' | undefined =
        questionType === 'QROC'
          ? 'QROC'
          : questionType === 'QCM_QCS'
            ? 'QCM_QCS'
            : statsScopeRaw === 'QROC' || statsScopeRaw === 'QCM_QCS'
              ? statsScopeRaw
              : undefined;

      const answerKeyParam =
        typeof req.query.answerKeyStatus === 'string' ? req.query.answerKeyStatus : 'all';
      const answerKeyStatus = (
        answerKeyParam === 'verified' ||
        answerKeyParam === 'needs_verification' ||
        answerKeyParam === 'missing_diagram' ||
        answerKeyParam === 'sans_corrige' ||
        answerKeyParam === 'official_only'
          ? answerKeyParam
          : 'all'
      ) as AnswerKeyStatusFilter;

      const rawLimit = req.query.limit ? Number(req.query.limit) : undefined;
      const limit =
        rawLimit && Number.isFinite(rawLimit)
          ? Math.min(Math.max(Math.trunc(rawLimit), 1), 500)
          : undefined;

      const qaAuditParam =
        typeof req.query.qaAuditStatus === 'string' ? req.query.qaAuditStatus : 'all';
      const qaAuditStatus: QaAuditStatus | 'unaudited' | 'all' =
        qaAuditParam === 'unaudited' ||
        VALID_QA_AUDIT_STATUSES.includes(qaAuditParam as QaAuditStatus)
          ? (qaAuditParam as QaAuditStatus | 'unaudited')
          : 'all';

      const listRes = await questionService.listQuestionsAndCountsForStaff({
        status,
        moduleId: typeof req.query.moduleId === 'string' && req.query.moduleId ? req.query.moduleId : undefined,
        studyYear,
        questionType,
        answerKeyStatus,
        qaAuditStatus,
        search: typeof req.query.q === 'string' ? req.query.q : undefined,
        limit,
      });

      res.json({
        questions: listRes.questions,
        filteredCounts: listRes.filteredCounts,
        stats: await questionService.getReviewQueueStats(
          statsQuestionType ? { questionType: statsQuestionType } : undefined
        ),
      });
    })
  );

  app.get(
    '/api/staff/questions/:id',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const question = await questionService.getStaffQuestionById(String(req.params.id));
        res.json({ question });
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/questions',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const created = await questionService.createQuestion(req.currentUser!.id, req.body);
        res.status(201).json({ question: created });
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/staff/questions/:id',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await questionService.updateQuestion(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ question: updated });
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/questions/:id/review',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await questionService.reviewQuestion(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ question: updated });
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/questions/import/preview',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const preview = await importerService.previewImport(req.body);
        res.json(preview);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/questions/import/commit',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await importerService.commitImport(req.currentUser!.id, req.body);
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/qroc/import/preview',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const preview = await importerService.previewImport(req.body, {
          defaultQuestionType: 'QROC',
        });
        res.json(preview);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/qroc/import/commit',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await importerService.commitImport(req.currentUser!.id, req.body, {
          defaultQuestionType: 'QROC',
        });
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // ADMIN ROUTES (STRICTLY ADMIN-ONLY PERMISSIONS)
  // ============================================================================

  app.post(
    '/api/admin/questions/bulk-publish-verified',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`bulk-publish:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many bulk publish requests, please wait' });
        return;
      }
      try {
        const result = await questionService.bulkPublishVerifiedQuestions(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/reconcile-missing-diagrams',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionService.reconcileMissingDiagramsAndTrailingOptionCues(
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/audit-naked-questions',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageService.auditAndQuarantineNakedPublishedQuestions(
          req.currentUser!.id
        );
        const mcqCleared = await sourcePageService.clearFalsePositiveMcqMissingDiagramMarkers(
          req.currentUser!.id
        );
        res.json({
          ...result,
          clearedMcqFalsePositivesCount: mcqCleared.clearedCount,
        });
      } catch (err) {
        if (err instanceof SourcePageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.13: Forensic source-page integrity dry-run audit (QCM/QCS + QROC, published + in_review)
  app.post(
    '/api/admin/questions/audit-source-pages',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        const headerToken = req.header('X-Drive-OAuth-Token');
        if (!body.googleAccessToken && headerToken && headerToken.trim().length > 0) {
          body.googleAccessToken = headerToken.trim();
        }
        const report = await sourcePageIntegrityService.auditSourcePages(body);
        res.json(report);
      } catch (err) {
        if (err instanceof SourcePageIntegrityError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.13: Safe confirmation-gated detachment of confirmed wrong-page attachments
  app.post(
    '/api/admin/questions/remediate-source-pages',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageIntegrityService.remediateSourcePages(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof SourcePageIntegrityError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.13: Free deterministic Drive PDF answer-key archaeology
  app.post(
    '/api/admin/sources/scan-answer-keys',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        const headerToken = req.header('X-Drive-OAuth-Token');
        if (!body.googleAccessToken && headerToken && headerToken.trim().length > 0) {
          body.googleAccessToken = headerToken.trim();
        }
        const report = await answerKeyArchaeologyService.scanAnswerKeys(body);
        res.json(report);
      } catch (err) {
        if (err instanceof AnswerKeyArchaeologyError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.14: Zero-AI deterministic official answer-key recovery (preview dry-run + explicit apply)
  app.post(
    '/api/admin/questions/recover-official-keys/preview',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        const headerToken = req.header('X-Drive-OAuth-Token');
        if (!body.googleAccessToken && headerToken && headerToken.trim().length > 0) {
          body.googleAccessToken = headerToken.trim();
        }
        const report = await officialKeyRecoveryService.previewOfficialKeyRecovery(body);
        res.json(report);
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'recover_keys_preview' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-16] recover-official-keys/preview failed:', detail);
        res.status(500).json({ error: detail, code: 'RECOVER_KEYS_PREVIEW_ERROR', step: 'recover_keys_preview' });
      }
    })
  );

  app.post(
    '/api/admin/questions/recover-official-keys/apply',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await officialKeyRecoveryService.applyOfficialKeyRecovery(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'recover_keys_apply' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-16] recover-official-keys/apply failed:', detail);
        res.status(500).json({ error: detail, code: 'RECOVER_KEYS_APPLY_ERROR', step: 'recover_keys_apply' });
      }
    })
  );

  // Phase 9.14: Safe auto-remap preview & apply for mismatched/suspect/detached pages
  app.post(
    '/api/admin/questions/remap-source-pages/preview',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const body = req.body && typeof req.body === 'object' ? { ...req.body } : {};
        const headerToken = req.header('X-Drive-OAuth-Token');
        if (!body.googleAccessToken && headerToken && headerToken.trim().length > 0) {
          body.googleAccessToken = headerToken.trim();
        }
        const report = await sourcePageIntegrityService.previewSafePageRemap(body);
        res.json(report);
      } catch (err) {
        if (err instanceof SourcePageIntegrityError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'remap_preview' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-16] remap-source-pages/preview failed:', detail);
        res.status(500).json({ error: detail, code: 'REMAP_PREVIEW_ERROR', step: 'remap_preview' });
      }
    })
  );

  app.post(
    '/api/admin/questions/remap-source-pages/apply',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageIntegrityService.applySafePageRemap(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof SourcePageIntegrityError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'remap_apply' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-16] remap-source-pages/apply failed:', detail);
        res.status(500).json({ error: detail, code: 'REMAP_APPLY_ERROR', step: 'remap_apply' });
      }
    })
  );

  // Phase 9.17: Read-only audit of pre-verified in_review keys (+N items) & safe stale-key reset
  app.get(
    '/api/admin/questions/audit-preverified-keys',
    requirePermission('questions:review'),
    asyncRoute(async (_req: Request, res: Response) => {
      try {
        const report = await officialKeyRecoveryService.auditPreVerifiedInReviewKeys();
        res.json(report);
      } catch (err) {
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-17] audit-preverified-keys failed:', detail);
        res.status(500).json({ error: detail, code: 'PREVERIFIED_AUDIT_ERROR', step: 'preverified_audit' });
      }
    })
  );

  app.post(
    '/api/admin/questions/clear-stale-unscoped-keys',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await officialKeyRecoveryService.clearStaleUnscopedInReviewKeys(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'clear_stale_keys' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-17] clear-stale-unscoped-keys failed:', detail);
        res.status(500).json({ error: detail, code: 'CLEAR_STALE_KEYS_ERROR', step: 'clear_stale_keys' });
      }
    })
  );

  // Phase 9.18: Interactive 1-Click Grid Block Mapper routes
  app.post(
    '/api/admin/questions/grid-blocks/bind-and-apply',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await officialKeyRecoveryService.bindGridBlockAndApply(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'grid_block_bind' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-18] grid-blocks/bind-and-apply failed:', detail);
        res.status(500).json({ error: detail, code: 'GRID_BLOCK_BIND_ERROR', step: 'grid_block_bind' });
      }
    })
  );

  app.post(
    '/api/admin/questions/grid-blocks/ignore',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await officialKeyRecoveryService.ignoreGridBlock(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof OfficialKeyRecoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code, step: 'grid_block_ignore' });
          return;
        }
        const detail = err instanceof Error ? err.message : 'Unknown error';
        console.error('[phase9-18] grid-blocks/ignore failed:', detail);
        res.status(500).json({ error: detail, code: 'GRID_BLOCK_IGNORE_ERROR', step: 'grid_block_ignore' });
      }
    })
  );

  // Phase 9.13: Deterministic QCM/QCS hygiene diagnostics + verified in_review inspector
  app.get(
    '/api/admin/questions/qcm/hygiene',
    requirePermission('questions:review'),
    asyncRoute(async (_req: Request, res: Response) => {
      try {
        const report = await qcmHygieneService.scanQcmHygiene();
        res.json(report);
      } catch {
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/qcm/hygiene/apply',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await qcmHygieneService.applyHygieneFixes(
          req.currentUser!.id,
          req.body
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error: err instanceof Error ? err.message : 'Invalid hygiene apply request',
        });
      }
    })
  );

  app.get(
    '/api/admin/questions/unattached-sources',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const rawType = typeof req.query.questionType === 'string' ? req.query.questionType.trim() : 'all';
        const questionType =
          rawType === 'QCM_QCS' || rawType === 'QCS' || rawType === 'QCM' || rawType === 'QROC'
            ? rawType
            : 'all';
        const rawStatus = typeof req.query.status === 'string' ? req.query.status.trim() : 'all';
        const status =
          rawStatus === 'published' ||
          rawStatus === 'in_review' ||
          rawStatus === 'draft' ||
          rawStatus === 'flagged'
            ? rawStatus
            : 'all';
        const moduleId = typeof req.query.moduleId === 'string' ? req.query.moduleId.trim() : undefined;
        const onlyNeedsSupport = req.query.onlyNeedsSupport === 'true' || req.query.onlyNeedsSupport === '1';
        const limit = req.query.limit ? Number(req.query.limit) : 10;
        const offset = req.query.offset ? Number(req.query.offset) : 0;
        const excludeParam = typeof req.query.excludeIds === 'string' ? req.query.excludeIds : '';
        const excludeQuestionIds = excludeParam
          ? excludeParam
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 500)
          : [];

        const result = await sourcePageService.listUnattachedQuestionSources({
          questionType,
          status,
          moduleId: moduleId || undefined,
          onlyNeedsSupport,
          limit: Number.isFinite(limit) ? limit : 10,
          offset: Number.isFinite(offset) ? offset : 0,
          excludeQuestionIds,
        });
        res.json(result);
      } catch (err) {
        if (err instanceof SourcePageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/attach-source-page',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageService.attachSourcePage(req.currentUser!.id, req.body);
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof SourcePageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/questions/:id/source-page',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageService.updateQuestionSourcePage(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof SourcePageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.11: Non-destructive per-question crop & AI QA audit endpoints
  app.patch(
    '/api/admin/questions/:id/source-page-crop',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await sourcePageService.updateSourcePageCrop(
          req.currentUser!.id,
          String(req.params.id),
          req.body?.crop ?? null
        );
        res.json(result);
      } catch (err) {
        if (err instanceof SourcePageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/:id/detect-crop-box',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.detectExerciseCropBox(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/qroc/ai-audit',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.auditQrocBatch(
          req.currentUser!.id,
          req.body ?? {}
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.12: QCM/QCS multimodal AI Corrigé QA audit (max 15 per call)
  app.post(
    '/api/admin/questions/qcm/ai-audit',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.auditQcmBatch(
          req.currentUser!.id,
          req.body ?? {}
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.12: Promote complete unkeyed QCM/QCS items into Sans corrigé officiel (IA) pool
  app.post(
    '/api/admin/questions/qcm/publish-sans-corrige',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(
        `publish-mcq-sans-corrige:${req.currentUser!.id}`
      );
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests, please wait' });
        return;
      }
      try {
        const result = await questionService.promoteUnverifiedMcqsToSansCorrigePool(
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/qroc/:id/apply-qa-cleanup',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.applyCleanedSuggestion(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/qroc/:id/split-qa',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.splitMergedQuestion(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/questions/qroc/:id/demote-sans-corrige',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionQaAuditService.demoteMisalignedToSansCorrige(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionQaAuditError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/modules',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const created = await curriculumService.createModule(req.currentUser!.id, req.body);
        res.status(201).json({ module: created });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/modules/:id',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await curriculumService.updateModule(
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
    })
  );

  app.delete(
    '/api/admin/modules/:id',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await curriculumService.deleteModule(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/chapters',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const created = await curriculumService.createChapter(req.currentUser!.id, req.body);
        res.status(201).json({ chapter: created });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/chapters/:id',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await curriculumService.updateChapter(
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
    })
  );

  app.delete(
    '/api/admin/chapters/:id',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await curriculumService.deleteChapter(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum/review',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumService.reviewCurriculumEntry(req.currentUser!.id, req.body);
        res.json(result);
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum/import/preview',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const preview = await curriculumImportService.previewImport(req.body);
        res.json(preview);
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum/import/apply',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumImportService.applyImport(req.currentUser!.id, req.body);
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/curriculum/import/batches',
    requirePermission('curriculum:write'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ batches: await curriculumImportService.listImportBatches() });
    })
  );

  app.post(
    '/api/admin/curriculum/import/batches/:id/approve',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
        const result = await curriculumImportService.approveImportBatch(
          req.currentUser!.id,
          String(req.params.id),
          note
        );
        res.json(result);
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum/import/batches/:id/rollback',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const reason = typeof req.body?.reason === 'string' ? req.body.reason : '';
        const batch = await curriculumImportService.rollbackImportBatch(
          req.currentUser!.id,
          String(req.params.id),
          reason
        );
        res.json({ batch });
      } catch (err) {
        if (err instanceof CurriculumError) {
          res.status(err.statusCode).json({ error: err.message });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/curriculum-staging',
    requirePermission('curriculum:write'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ drafts: await curriculumStagingService.listDrafts() });
    })
  );

  app.get(
    '/api/admin/curriculum-staging/:draftId',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const draft = await curriculumStagingService.getDraftDetail(String(req.params.draftId));
        res.json({ draft });
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/from-scan/:scanId',
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.stageYear2FromDiscoveryScan(
          req.currentUser!.id,
          String(req.params.scanId)
        );
        res.status(result.created ? 201 : 200).json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/apply-phase6',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const requireVerifiedBackup = Boolean(
          req.body &&
            typeof req.body === 'object' &&
            (req.body as { requireVerifiedBackup?: unknown }).requireVerifiedBackup === true
        );
        const result = await curriculumStagingService.applyPhase6Year2Curation(
          req.currentUser!.id,
          String(req.params.draftId),
          { requireVerifiedBackup }
        );
        res.status(result.applied ? 201 : 200).json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/apply-phase6-2',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.applyPhase6_2ManualReviewCuration(
          req.currentUser!.id,
          String(req.params.draftId)
        );
        res.status(result.applied ? 201 : 200).json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/apply-phase6-3',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.applyPhase6_3DosimetrieReviewCuration(
          req.currentUser!.id,
          String(req.params.draftId)
        );
        res.status(result.applied ? 201 : 200).json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/manifests/:manifestId/revert',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.revertPhase6Manifest(
          req.currentUser!.id,
          String(req.params.draftId),
          String(req.params.manifestId)
        );
        res.json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/apply-phase7',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.applyPhase7AnnualSemesters(
          req.currentUser!.id,
          String(req.params.draftId)
        );
        res.status(result.applied ? 201 : 200).json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/publish',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.approveAndPublishStagingDraft(
          String(req.params.draftId),
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/curriculum-staging/:draftId/unpublish',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await curriculumStagingService.unpublishStagingDraft(
          String(req.params.draftId),
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        if (err instanceof CurriculumStagingError) {
          res.status(err.status).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // GLOBAL GOOGLE DRIVE YEAR SHORTCUTS (YEARS 1-6, ADMIN-ONLY MANAGEMENT)
  // ============================================================================

  app.get(
    '/api/admin/drive-year-links',
    requirePermission('admin:console'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ years: await driveYearLinksService.listForAdmin() });
    })
  );

  app.put(
    '/api/admin/drive-year-links/:year',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const year = Number(req.params.year);
        const link = await driveYearLinksService.updateYearLink(req.currentUser!.id, year, req.body);
        res.json({ link });
      } catch (err) {
        if (err instanceof DriveYearLinkError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-year-links/:year/test',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`drive-link-test:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many link diagnostic checks, please wait' });
        return;
      }
      try {
        const year = Number(req.params.year);
        const result = await driveYearLinksService.testYearLink(
          req.currentUser!.id,
          year,
          req.body
        );
        res.json({ link: result.item, diagnostic: result.diagnostic });
      } catch (err) {
        if (err instanceof DriveYearLinkError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // ADMIN-ONLY INTERACTIVE GOOGLE DRIVE CURRICULUM DISCOVERY
  // ============================================================================

  function extractGoogleDriveTokenFromRequest(req: Request): {
    token: string | undefined;
    source: 'body' | 'header_neutral' | 'header_legacy' | 'none';
  } {
    const bodyToken =
      req.body &&
      typeof req.body === 'object' &&
      !Array.isArray(req.body) &&
      typeof (req.body as { googleAccessToken?: unknown }).googleAccessToken === 'string'
        ? (req.body as { googleAccessToken: string }).googleAccessToken
        : undefined;
    if (bodyToken && bodyToken.trim().length > 0) {
      return { token: bodyToken, source: 'body' };
    }

    const neutralHeader = req.headers['x-drive-oauth-token'];
    if (typeof neutralHeader === 'string' && neutralHeader.trim().length > 0) {
      return { token: neutralHeader, source: 'header_neutral' };
    }

    const legacyHeader = req.headers['x-google-drive-token'];
    if (typeof legacyHeader === 'string' && legacyHeader.trim().length > 0) {
      return { token: legacyHeader, source: 'header_legacy' };
    }

    return { token: undefined, source: 'none' };
  }

  app.post(
    '/api/admin/drive-discovery/preflight',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const jsonBodyParsed =
        req.body !== undefined &&
        req.body !== null &&
        typeof req.body === 'object' &&
        !Array.isArray(req.body);
      const headerCorrelation =
        typeof req.headers['x-correlation-id'] === 'string' &&
        req.headers['x-correlation-id'].trim().length > 0
          ? req.headers['x-correlation-id'].trim().slice(0, 80)
          : undefined;
      const bodyCorrelation =
        jsonBodyParsed && typeof (req.body as { correlationId?: unknown }).correlationId === 'string'
          ? (req.body as { correlationId: string }).correlationId.trim().slice(0, 80)
          : undefined;
      const correlationId = headerCorrelation || bodyCorrelation;

      const extracted = extractGoogleDriveTokenFromRequest(req);
      const folderUrl =
        jsonBodyParsed && typeof (req.body as { folderUrl?: unknown }).folderUrl === 'string'
          ? (req.body as { folderUrl: string }).folderUrl
          : undefined;
      const contentTypeHeader = req.headers['content-type'];
      const contentTypeReceived =
        typeof contentTypeHeader === 'string' ? contentTypeHeader : null;

      const preflight = await driveDiscoveryService.checkPreflight(extracted.token, folderUrl, {
        correlationId,
        expressJsonExecuted: true,
        jsonBodyParsed,
        contentTypeReceived,
        tokenSource: extracted.source,
      });

      if (preflight.diagnostics?.correlationId) {
        res.setHeader('X-Correlation-Id', preflight.diagnostics.correlationId);
      }
      res.json({ preflight });
    })
  );

  app.get(
    '/api/admin/drive-discovery/scans',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ scans: await driveDiscoveryService.listScans() });
    })
  );

  app.get(
    '/api/admin/drive-discovery/scans/:id',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await driveDiscoveryService.getScanDetail(String(req.params.id));
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`drive-scan-start:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many discovery scan starts, please wait' });
        return;
      }
      try {
        const { token: googleToken } = extractGoogleDriveTokenFromRequest(req);
        const detail = await driveDiscoveryService.startScan(
          req.currentUser!.id,
          googleToken,
          req.body
        );
        res.status(201).json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/step',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const { token: googleToken } = extractGoogleDriveTokenFromRequest(req);
        const detail = await driveDiscoveryService.stepScan(
          req.currentUser!.id,
          String(req.params.id),
          googleToken,
          req.body
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/pause',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await driveDiscoveryService.pauseScan(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/resume',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await driveDiscoveryService.resumeScan(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/drive-discovery/scans/:id/review-decisions',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await driveDiscoveryService.saveManualReviewDecisions(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/cancel',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await driveDiscoveryService.cancelScan(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/stage-preview',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await driveDiscoveryService.buildStagedImportPreview(
          String(req.params.id),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:id/stage-apply',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await driveDiscoveryService.stageImportFromScan(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof DriveDiscoveryError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/drive-discovery/scans/:scanId/question-sources',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const cueRaw = typeof req.query.cue === 'string' ? req.query.cue : 'all';
        const cue = (
          [
            'all',
            'has_correction_cue',
            'qcm_with_key_extracted',
            'qcm_with_key_pending',
            'qroc_reclassified_cue',
            'lecture_cue',
            'suspected_paces',
            'needs_ocr',
            'lecture_false_positive',
          ].includes(cueRaw)
            ? cueRaw
            : 'all'
        ) as
          | 'all'
          | 'has_correction_cue'
          | 'qcm_with_key_extracted'
          | 'qcm_with_key_pending'
          | 'qroc_reclassified_cue'
          | 'lecture_cue'
          | 'suspected_paces'
          | 'needs_ocr'
          | 'lecture_false_positive';

        const triageStatusRaw =
          typeof req.query.triageStatus === 'string' ? req.query.triageStatus : 'all';
        const triageStatus = (
          [
            'all',
            'pending_triage',
            'approved_for_extraction',
            'approved_for_qroc',
            'excluded_external_paces',
            'excluded_lecture_false_positive',
            'excluded_no_answer_key',
            'needs_ocr',
          ].includes(triageStatusRaw)
            ? triageStatusRaw
            : 'all'
        ) as QuestionSourceTriageStatus | 'all';

        const result = await questionSourceTriageService.listQuestionSourcesForScan(
          String(req.params.scanId),
          {
            module: typeof req.query.module === 'string' ? req.query.module : undefined,
            promo: typeof req.query.promo === 'string' ? req.query.promo : undefined,
            cue,
            triageStatus,
            search: typeof req.query.q === 'string' ? req.query.q : undefined,
          }
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionSourceTriageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/drive-discovery/scans/:scanId/question-sources/:driveFileId/triage',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await questionSourceTriageService.updateQuestionSourceTriage(
          req.currentUser!.id,
          String(req.params.scanId),
          String(req.params.driveFileId),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionSourceTriageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:scanId/auto-triage-and-extract',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`qsource-extract:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many extraction requests, please wait' });
        return;
      }
      try {
        const { token: googleToken } = extractGoogleDriveTokenFromRequest(req);
        const result = await questionSourceTriageService.autoTriageAndExtractApproved(
          req.currentUser!.id,
          String(req.params.scanId),
          googleToken,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionSourceTriageError) {
          res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            ...(err.details ?? {}),
          });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/drive-discovery/scans/:scanId/qroc-rescue-and-extract',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = qrocBatchRateLimiter.check(`qroc-rescue:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many QROC rescue requests, please wait' });
        return;
      }
      try {
        const { token: googleToken } = extractGoogleDriveTokenFromRequest(req);
        const result = await questionSourceTriageService.rescueAndExtractQrocSources(
          req.currentUser!.id,
          String(req.params.scanId),
          googleToken,
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionSourceTriageError) {
          res.status(err.statusCode).json({
            error: err.message,
            code: err.code,
            ...(err.details ?? {}),
          });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Phase 9.12: Reclassify local Algerian course files mislabeled as PACES (supports dryRun preview)
  app.post(
    '/api/admin/drive-discovery/scans/:scanId/reclassify-false-paces',
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const dryRun = Boolean(req.body?.dryRun);
        const result = await questionSourceTriageService.reclassifyFalsePacesLocalCourses(
          req.currentUser!.id,
          String(req.params.scanId),
          { dryRun }
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionSourceTriageError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/qroc/purge-legacy-noise',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const cleanup =
        await questionSourceTriageService.reconcileLegacyQrocFalsePositivesOnStartup(
          req.currentUser!.id
        );
      const stats = await questionService.getReviewQueueStats({ questionType: 'QROC' });
      res.json({ ...cleanup, stats });
    })
  );

  app.post(
    '/api/admin/qroc/publish-sans-corrige',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`publish-sans-corrige:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many requests, please wait' });
        return;
      }
      try {
        const result = await questionService.promoteUnverifiedQrocsToSansCorrigePool(
          req.currentUser!.id
        );
        res.json(result);
      } catch (err) {
        if (err instanceof QuestionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/users',
    requirePermission('users:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;
      const roleParam = typeof req.query.role === 'string' ? req.query.role : 'all';
      const role = (['student', 'moderator', 'admin'].includes(roleParam) ? roleParam : 'all') as
        | UserRole
        | 'all';
      const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
      const status = (['active', 'inactive'].includes(statusParam) ? statusParam : 'all') as
        | 'all'
        | 'active'
        | 'inactive';
      const yearParam = req.query.studyYear ? Number(req.query.studyYear) : undefined;
      const studyYear =
        yearParam && Number.isInteger(yearParam) && yearParam >= 1 && yearParam <= 6
          ? yearParam
          : undefined;

      res.json({
        users: await authService.listUsersWithActivityForAdmin({ q, role, status, studyYear }),
      });
    })
  );

  app.get(
    '/api/admin/users/:id',
    requirePermission('users:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await authService.getUserDetailForAdmin(String(req.params.id));
        res.json(detail);
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  const roleAssignSchema = z.object({
    role: z.enum(['student', 'moderator', 'admin']),
  });

  app.patch(
    '/api/admin/users/:id/role',
    requirePermission('roles:assign'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`admin-role:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many sensitive admin requests, please wait' });
        return;
      }
      const parsed = roleAssignSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid role' });
        return;
      }
      try {
        const updated = await authService.assignUserRole(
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
    })
  );

  const userStatusSchema = z.object({
    isActive: z.boolean(),
    reason: z.string().trim().max(300).optional(),
  });

  app.patch(
    '/api/admin/users/:id/status',
    requirePermission('users:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`admin-status:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many sensitive admin requests, please wait' });
        return;
      }
      const parsed = userStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status payload', code: 'VALIDATION_ERROR' });
        return;
      }
      try {
        const result = await authService.setUserActiveStatus(
          req.currentUser!.id,
          String(req.params.id),
          parsed.data.isActive,
          parsed.data.reason
        );
        res.json(result);
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  const userPlanSchema = z.object({
    plan: z.enum(['free', 'pro']),
  });

  app.patch(
    '/api/admin/users/:id/plan',
    requirePermission('users:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`admin-plan:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many sensitive admin requests, please wait' });
        return;
      }
      const parsed = userPlanSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Invalid plan payload', code: 'VALIDATION_ERROR' });
        return;
      }
      try {
        const updated = await authService.setUserPlan(
          req.currentUser!.id,
          String(req.params.id),
          parsed.data.plan
        );
        res.json({ user: updated });
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        console.error('[admin plan update error]', err);
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/users/:id/revoke-sessions',
    requirePermission('users:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`admin-revoke:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many sensitive admin requests, please wait' });
        return;
      }
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
      try {
        const result = await authService.revokeUserSessions(
          req.currentUser!.id,
          String(req.params.id),
          reason
        );
        res.json(result);
      } catch (err) {
        if (err instanceof AuthError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/audit-logs',
    requirePermission('audit:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const result = await authService.searchAuditLogs({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        actorUserId: typeof req.query.actorUserId === 'string' ? req.query.actorUserId : undefined,
        action: typeof req.query.action === 'string' ? req.query.action : undefined,
        targetType: typeof req.query.targetType === 'string' ? req.query.targetType : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        limit: req.query.limit ? Number(req.query.limit) : 80,
        offset: req.query.offset ? Number(req.query.offset) : 0,
      });
      res.json(result);
    })
  );

  // Admin Exam Papers & Exam Templates management
  app.get(
    '/api/admin/exam-sets',
    requirePermission('exams:manage'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({
        examSets: await examService.listExamSets({ includeUnpublished: true }),
      });
    })
  );

  app.post(
    '/api/admin/exam-sets',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const created = await examService.createExamSet(req.currentUser!.id, req.body);
        res.status(201).json({ examSet: created });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/exam-sets/:id',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await examService.updateExamSet(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ examSet: updated });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/exam-sets/:id/publish',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await examService.publishExamSet(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ examSet: updated });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/admin/exam-sets/:id',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await examService.deleteExamSet(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/exam-templates',
    requirePermission('exams:manage'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({
        templates: await examService.listExamTemplates({ includeUnpublished: true }),
      });
    })
  );

  app.post(
    '/api/admin/exam-templates',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const created = await examService.createExamTemplate(req.currentUser!.id, req.body);
        res.status(201).json({ template: created });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/exam-templates/:id',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const updated = await examService.updateExamTemplate(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ template: updated });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/admin/exam-templates/:id',
    requirePermission('exams:manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await examService.deleteExamTemplate(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof ExamError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // PHASE 3: FLASHCARDS, FSRS, MISTAKES NOTEBOOK, SMART REVISION & DASHBOARD
  // ============================================================================

  app.get(
    '/api/retention/dashboard',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        res.json({ dashboard: await retentionService.getLearningDashboard(req.currentUser!.id) });
      } catch (err) {
        if (err instanceof RetentionError || err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/goals',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const goal = await retentionService.createGoal(req.currentUser!.id, req.body);
        res.status(201).json({ goal });
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/goals/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await retentionService.deleteGoal(req.currentUser!.id, String(req.params.id));
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/decks',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const scopeParam = typeof req.query.scope === 'string' ? req.query.scope : 'all';
      const scope =
        scopeParam === 'personal' || scopeParam === 'official' ? scopeParam : 'all';
      const moduleId =
        typeof req.query.moduleId === 'string' && req.query.moduleId.trim()
          ? req.query.moduleId.trim()
          : undefined;
      const canManageOfficial = hasPermission(req.currentUser!.role, 'decks:official_manage');

      res.json({
        decks: await flashcardService.listVisibleDecks(req.currentUser!.id, {
          scope,
          moduleId,
          canManageOfficial,
        }),
      });
    })
  );

  app.post(
    '/api/decks',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const deck = await flashcardService.createDeck(req.currentUser!.id, req.body, {
          isOfficial: false,
        });
        res.status(201).json({ deck });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/decks/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const deck = await flashcardService.updateDeck(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: false }
        );
        res.json({ deck });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/decks/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await flashcardService.deleteDeck(req.currentUser!.id, String(req.params.id), {
          allowOfficial: false,
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/decks/:id/cards',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const dueOnly = req.query.dueOnly === 'true' || req.query.dueOnly === '1';
        const canManageOfficial = hasPermission(req.currentUser!.role, 'decks:official_manage');
        const result = await flashcardService.listDeckCards(
          req.currentUser!.id,
          String(req.params.id),
          { dueOnly, canManageOfficial }
        );
        res.json(result);
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/decks/:id/cards',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const card = await flashcardService.createFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: false }
        );
        res.status(201).json({ card });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/flashcards/due',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const moduleId =
        typeof req.query.moduleId === 'string' && req.query.moduleId.trim()
          ? req.query.moduleId.trim()
          : undefined;
      const limit =
        typeof req.query.limit === 'string' && Number(req.query.limit) > 0
          ? Math.min(200, Number(req.query.limit))
          : undefined;
      const canManageOfficial = hasPermission(req.currentUser!.role, 'decks:official_manage');
      res.json({
        cards: await flashcardService.listDueFlashcardsForUser(req.currentUser!.id, {
          moduleId,
          limit,
          canManageOfficial,
        }),
      });
    })
  );

  app.post(
    '/api/flashcards/from-question',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const card = await flashcardService.createFlashcardFromQuestion(req.currentUser!.id, req.body);
        res.status(201).json({ card });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/flashcards/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const card = await flashcardService.updateFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: false }
        );
        res.json({ card });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/flashcards/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await flashcardService.deleteFlashcard(req.currentUser!.id, String(req.params.id), {
          allowOfficial: false,
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/flashcards/:id/review',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await flashcardService.reviewFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/flashcards/:id/history',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const history = await flashcardService.getFlashcardHistory(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json({ history });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Staff Official Decks Management (Moderator & Admin)
  app.post(
    '/api/staff/decks',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const deck = await flashcardService.createDeck(req.currentUser!.id, req.body, {
          isOfficial: true,
        });
        res.status(201).json({ deck });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/staff/decks/:id',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const deck = await flashcardService.updateDeck(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: true }
        );
        res.json({ deck });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/staff/decks/:id',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await flashcardService.deleteDeck(req.currentUser!.id, String(req.params.id), {
          allowOfficial: true,
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/staff/decks/:id/cards',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const card = await flashcardService.createFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: true }
        );
        res.status(201).json({ card });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/staff/flashcards/:id',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const card = await flashcardService.updateFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          req.body,
          { allowOfficial: true }
        );
        res.json({ card });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.delete(
    '/api/staff/flashcards/:id',
    requirePermission('decks:official_manage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        await flashcardService.deleteFlashcard(req.currentUser!.id, String(req.params.id), {
          allowOfficial: true,
        });
        res.json({ ok: true });
      } catch (err) {
        if (err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Mistakes Notebook routes
  app.get(
    '/api/mistakes',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
      const status =
        statusParam === 'open' || statusParam === 'learning' || statusParam === 'mastered'
          ? statusParam
          : 'all';
      const moduleId =
        typeof req.query.moduleId === 'string' && req.query.moduleId.trim()
          ? req.query.moduleId.trim()
          : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;

      res.json(
        await retentionService.listMistakes(req.currentUser!.id, {
          status,
          moduleId,
          search,
        })
      );
    })
  );

  app.patch(
    '/api/mistakes/:questionId/notes',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const entry = await retentionService.updateMistakeNotes(
          req.currentUser!.id,
          String(req.params.questionId),
          req.body
        );
        res.json({ entry });
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/mistakes/:questionId/qroc-reveal',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const revealed = await retentionService.revealMistakeQrocAnswer(
          req.currentUser!.id,
          String(req.params.questionId)
        );
        res.json(revealed);
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/mistakes/:questionId/retry',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await retentionService.retryMistakeQuestion(
          req.currentUser!.id,
          String(req.params.questionId),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // Smart Revision Queue routes
  app.post(
    '/api/revision/sessions',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const session = await retentionService.createRevisionSession(
          req.currentUser!.id,
          req.currentUser!.studyYear,
          req.body
        );
        res.status(201).json({ session });
      } catch (err) {
        if (err instanceof RetentionError || err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/revision/sessions/:id',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const session = await retentionService.getRevisionSession(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.json({ session });
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/revision/sessions/:id/items/:itemId/review',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await retentionService.reviewRevisionFlashcard(
          req.currentUser!.id,
          String(req.params.id),
          String(req.params.itemId),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof RetentionError || err instanceof FlashcardError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/revision/sessions/:id/items/:itemId/qroc-reveal',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const revealed = await retentionService.revealRevisionQrocAnswer(
          req.currentUser!.id,
          String(req.params.id),
          String(req.params.itemId)
        );
        res.json(revealed);
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/revision/sessions/:id/items/:itemId/answer',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await retentionService.answerRevisionQuestion(
          req.currentUser!.id,
          String(req.params.id),
          String(req.params.itemId),
          req.body
        );
        res.json(result);
      } catch (err) {
        if (err instanceof RetentionError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // PHASE 4: ACADEMIC ANALYTICS DASHBOARD (STUDENT & ADMIN AGGREGATE)
  // ============================================================================

  app.get(
    '/api/analytics/student',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const tz = typeof req.query.tz === 'string' && req.query.tz.trim() ? req.query.tz.trim() : undefined;
        const daysParam = req.query.days ? Number(req.query.days) : undefined;
        const windowDays =
          daysParam && Number.isInteger(daysParam) && [7, 14, 30, 90].includes(daysParam)
            ? daysParam
            : undefined;
        const analytics = await analyticsService.getStudentAnalytics(req.currentUser!.id, {
          timeZone: tz,
          windowDays,
        });
        res.json({ analytics });
      } catch (err) {
        if (err instanceof AnalyticsError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/analytics',
    requirePermission('analytics:admin'),
    asyncRoute(async (_req: Request, res: Response) => {
      try {
        const analytics = await analyticsService.getAdminAnalytics();
        res.json({ analytics });
      } catch (err) {
        if (err instanceof AnalyticsError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  // ============================================================================
  // PHASE 5: ADMIN CONTROL CENTER, REPORTS, GOVERNANCE, BACKUPS & HEALTH
  // ============================================================================

  app.post(
    '/api/reports',
    requirePermission('study:read'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = reportSubmitRateLimiter.check(`report:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many reports submitted, please wait' });
        return;
      }
      try {
        const report = await adminControlService.createReport(req.currentUser!.id, req.body);
        res.status(201).json({ report });
      } catch (err) {
        if (err instanceof AdminControlError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/staff/reports',
    requirePermission('reports:triage'),
    asyncRoute(async (req: Request, res: Response) => {
      const typeParam = typeof req.query.entityType === 'string' ? req.query.entityType : 'all';
      const entityType = (
        ['question', 'document', 'chapter'].includes(typeParam) ? typeParam : 'all'
      ) as ReportEntityType | 'all';
      const statusParam = typeof req.query.status === 'string' ? req.query.status : 'all';
      const status = (
        ['open', 'in_review', 'resolved', 'dismissed'].includes(statusParam) ? statusParam : 'all'
      ) as ReportStatus | 'all';
      const q = typeof req.query.q === 'string' ? req.query.q : undefined;

      res.json(await adminControlService.listReportsForStaff({ entityType, status, q }));
    })
  );

  app.patch(
    '/api/staff/reports/:id',
    requirePermission('reports:triage'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const report = await adminControlService.updateReport(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ report });
      } catch (err) {
        if (err instanceof AdminControlError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/staff/governance',
    requirePermission('moderator:workspace'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ governance: await adminControlService.getContentGovernanceSummary() });
    })
  );

  app.get(
    '/api/admin/backups',
    requirePermission('backup:export'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({
        backups: await adminControlService.listBackups(),
        sanitizedWarningLabel: SANITIZED_BACKUP_WARNING_LABEL,
      });
    })
  );

  app.post(
    '/api/admin/backups',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`backup-create:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many backup operations, please wait' });
        return;
      }
      try {
        const backup = await adminControlService.createVerifiedBackup(
          req.currentUser!.id,
          req.body
        );
        res.status(201).json({ backup });
      } catch (err) {
        if (err instanceof AdminControlError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/backups/:id/download',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`backup-dl:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many backup downloads, please wait' });
        return;
      }
      try {
        const info = await adminControlService.getBackupDownload(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.setHeader('Content-Type', 'application/vnd.sqlite3');
        res.setHeader('Content-Disposition', `attachment; filename="${info.filename}"`);
        res.setHeader('X-Backup-SHA256', info.sha256Hash);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(info.absPath);
      } catch (err) {
        if (err instanceof AdminControlError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/full-backups',
    requirePermission('backup:export'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({
        backups: await fullBackupService.listFullBackups(),
      });
    })
  );

  app.post(
    '/api/admin/full-backups',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`full-backup-create:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many full backup operations, please wait' });
        return;
      }
      try {
        const body = (req.body ?? {}) as { password?: unknown; note?: unknown };
        const created = await fullBackupService.createFullBackup(req.currentUser!.id, {
          password: typeof body.password === 'string' ? body.password : '',
          note: typeof body.note === 'string' ? body.note : undefined,
        });
        res.status(201).json({
          backup: {
            id: created.id,
            backupType: created.backupType,
            filename: created.filename,
            sizeBytes: created.sizeBytes,
            dbSha256: created.dbSha256,
            archiveSha256: created.archiveSha256,
            integrityOk: created.integrityOk,
            foreignKeysOk: created.foreignKeysOk,
            encryptionAlg: created.encryptionAlg,
            kdfAlg: created.kdfAlg,
            walCheckpointMode: created.walCheckpointMode,
            tablesCount: created.tablesCount,
            migrationsCount: created.migrationsCount,
            storageFilesCount: created.storageFilesCount,
            storageTotalBytes: created.storageTotalBytes,
            note: created.note,
            createdBy: created.createdBy,
            lastVerifiedAt: created.lastVerifiedAt,
            createdAt: created.createdAt,
            filePresent: created.filePresent,
          },
        });
      } catch (err) {
        if (err instanceof FullBackupError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/full-backups/:id/verify',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`full-backup-verify:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many verification attempts, please wait' });
        return;
      }
      try {
        const verification = await fullBackupService.verifyFullBackupRecord(
          req.currentUser!.id,
          String(req.params.id),
          req.body
        );
        res.json({ verification });
      } catch (err) {
        if (err instanceof FullBackupError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/full-backups/:id/download',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`full-backup-dl:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many backup downloads, please wait' });
        return;
      }
      try {
        const info = await fullBackupService.getFullBackupDownload(
          req.currentUser!.id,
          String(req.params.id)
        );
        res.setHeader('Content-Type', 'application/octet-stream');
        res.setHeader('Content-Disposition', `attachment; filename="${info.filename}"`);
        res.setHeader('X-Backup-SHA256', info.archiveSha256);
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(info.absPath);
      } catch (err) {
        if (err instanceof FullBackupError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/exports',
    requirePermission('backup:export'),
    asyncRoute(async (req: Request, res: Response) => {
      const limit = sensitiveAdminRateLimiter.check(`export:${req.currentUser!.id}`);
      if (!limit.allowed) {
        res.setHeader('Retry-After', String(limit.retryAfterSeconds));
        res.status(429).json({ error: 'Too many export operations, please wait' });
        return;
      }
      try {
        const datasetsParam =
          typeof req.query.datasets === 'string' && req.query.datasets.trim()
            ? req.query.datasets
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean)
            : ['all'];
        const format = req.query.format === 'csv' ? 'csv' : 'json';
        const exported = await adminControlService.exportPlatformData(req.currentUser!.id, {
          datasets: datasetsParam,
          format,
        });
        res.setHeader('Content-Type', exported.contentType);
        res.setHeader('Content-Disposition', `attachment; filename="${exported.filename}"`);
        res.send(exported.body);
      } catch (err) {
        if (err instanceof AdminControlError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.get(
    '/api/admin/system-health',
    requirePermission('admin:console'),
    asyncRoute(async (_req: Request, res: Response) => {
      res.json({ health: await adminControlService.getSystemHealth() });
    })
  );

  // ============================================================================
  // DURABLE UNLIMITED-DURATION WORKFLOW JOBS & CHECKPOINT RECOVERY ROUTES
  // ============================================================================

  app.get(
    '/api/admin/jobs',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      const jobType =
        typeof req.query.jobType === 'string' &&
        [
          'drive_discovery',
          'document_extraction',
          'curriculum_analysis',
          'bulk_import',
          'ai_processing',
        ].includes(req.query.jobType)
          ? (req.query.jobType as WorkflowJobType)
          : undefined;
      const status =
        typeof req.query.status === 'string' &&
        ['queued', 'running', 'paused', 'completed', 'cancelled', 'failed'].includes(
          req.query.status
        )
          ? (req.query.status as WorkflowJobStatus)
          : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : undefined;
      res.json({
        jobs: await durableJobService.listJobs({ jobType, status, limit }),
        health: await durableJobService.getJobsHealthSummary(),
      });
    })
  );

  app.get(
    '/api/admin/jobs/:id',
    requirePermission('admin:console'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        res.json(await durableJobService.getJobDetail(String(req.params.id)));
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/:id/pause',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await durableJobService.pauseJob(
          req.currentUser!.id,
          String(req.params.id),
          'manual_pause'
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/:id/resume',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await durableJobService.resumeJob(req.currentUser!.id, String(req.params.id));
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/:id/cancel',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const detail = await durableJobService.cancelJob(req.currentUser!.id, String(req.params.id));
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.patch(
    '/api/admin/jobs/:id/review-decisions',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const payload =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const detail = await durableJobService.saveManualReviewDecisions(
          req.currentUser!.id,
          String(req.params.id),
          payload
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/bulk-import/start',
    requirePermission('admin:console'),
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const result = await durableJobService.startBulkImportJob(req.currentUser!.id, req.body);
        res.status(201).json(result);
      } catch (err) {
        if (err instanceof DurableJobError || err instanceof QuestionError) {
          res
            .status((err as { statusCode?: number }).statusCode ?? 400)
            .json({ error: err.message, code: (err as { code?: string }).code ?? 'BULK_IMPORT_ERROR' });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/bulk-import/:id/step',
    requirePermission('admin:console'),
    requirePermission('questions:review'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const batchSize =
          req.body && typeof (req.body as { batchSize?: unknown }).batchSize === 'number'
            ? (req.body as { batchSize: number }).batchSize
            : undefined;
        const detail = await durableJobService.stepBulkImportJob(
          req.currentUser!.id,
          String(req.params.id),
          { batchSize }
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/document-extraction/start',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const docIds =
          req.body && Array.isArray((req.body as { documentIds?: unknown }).documentIds)
            ? ((req.body as { documentIds: unknown[] }).documentIds.filter(
                (v): v is string => typeof v === 'string'
              ))
            : [];
        const detail = await durableJobService.startDocumentExtractionJob(req.currentUser!.id, docIds);
        res.status(201).json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.post(
    '/api/admin/jobs/document-extraction/:id/step',
    requirePermission('admin:console'),
    requirePermission('curriculum:write'),
    asyncRoute(async (req: Request, res: Response) => {
      try {
        const batchSize =
          req.body && typeof (req.body as { batchSize?: unknown }).batchSize === 'number'
            ? (req.body as { batchSize: number }).batchSize
            : undefined;
        const detail = await durableJobService.stepDocumentExtractionJob(
          req.currentUser!.id,
          String(req.params.id),
          { batchSize }
        );
        res.json(detail);
      } catch (err) {
        if (err instanceof DurableJobError) {
          res.status(err.statusCode).json({ error: err.message, code: err.code });
          return;
        }
        res.status(500).json({ error: 'Internal server error' });
      }
    })
  );

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const bodyErr = err as { type?: string; status?: number } | null;
    if (bodyErr?.type === 'entity.parse.failed') {
      if (!res.headersSent) {
        res.status(400).json({ error: 'Invalid JSON request body', code: 'INVALID_JSON' });
      }
      return;
    }
    if (bodyErr?.type === 'entity.too.large' || bodyErr?.status === 413) {
      if (!res.headersSent) {
        res.status(413).json({ error: 'Request payload is too large', code: 'PAYLOAD_TOO_LARGE' });
      }
      return;
    }
    console.error('Unhandled API route error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  return {
    app,
    authService,
    curriculumService,
    curriculumStagingService,
    questionService,
    sourcePageService,
    importerService,
    practiceService,
    examService,
    aiTutorService,
    flashcardService,
    retentionService,
    analyticsService,
    adminControlService,
    fullBackupService,
    driveYearLinksService,
    driveDiscoveryService,
    questionSourceTriageService,
    durableJobService,
  };
}

async function startServer() {
  const conn = await createDatabase();
  await runMigrations(conn);
  await seedDatabase(conn.db);

  const {
    app,
    authService,
    curriculumStagingService,
    questionService,
    sourcePageService,
    questionSourceTriageService,
  } = await createApiApp(conn);
  await authService.pruneExpiredSessions();
  await authService.syncEnvAdminIfConfigured();

  // Execute Phase 8.5 idempotent cleanup of open-ended Genetic TD false positives (`in_review` only)
  try {
    const tdCleanup = await questionSourceTriageService.reconcileGeneticTdFalsePositivesOnStartup(
      'dscan-80f2cb58-827',
      null
    );
    console.log('[phase8-5-td-cleanup]', JSON.stringify(tdCleanup));
  } catch (err) {
    console.error(
      '[phase8-5-td-cleanup] Startup cleanup skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.2 idempotent cleanup: strip stray trailing `R :` option cues and quarantine
  // any diagram-dependent questions lacking an attached image (`published` -> `in_review`).
  try {
    const diagramCleanup = await questionService.reconcileMissingDiagramsAndTrailingOptionCues(null);
    console.log('[phase9-2-diagram-cleanup]', JSON.stringify(diagramCleanup));
  } catch (err) {
    console.error(
      '[phase9-2-diagram-cleanup] Startup cleanup skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.3 idempotent quarantine: move mismatched `TD 2 Glucides 2025` published QROCs
  // back into `in_review` (`verified_by = null`, `[answer_key_needs_verification]`) without deletions.
  try {
    const tdGlucidesCleanup = await questionService.reconcileMismatchedTdGlucidesQrocs(null);
    console.log('[phase9-3-td-glucides-quarantine]', JSON.stringify(tdGlucidesCleanup));
  } catch (err) {
    console.error(
      '[phase9-3-td-glucides-quarantine] Startup cleanup skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.5 / 9.6 idempotent cleanup: purge legacy lecture false-positives from QROC `in_review`
  // (`verifiedBy = null` only, protecting TD/EMD/Examen/Rattrapage/Série/Exercice files) and legacy
  // quarantined `draft` QROC rows without touching any `published` or verified questions.
  try {
    const legacyQrocCleanup =
      await questionSourceTriageService.reconcileLegacyQrocFalsePositivesOnStartup(null);
    console.log('[phase9-6-qroc-cleanup]', JSON.stringify(legacyQrocCleanup));
  } catch (err) {
    console.error(
      '[phase9-6-qroc-cleanup] Startup cleanup skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.7 idempotent initial promotion once: clear 2 misaligned model answers and
  // publish diagram-complete unverified in_review QROCs into "Sans corrigé officiel (Résolution IA)".
  try {
    const sansCorrigePromotion = await questionService.reconcilePhase97SansCorrigePromotionOnStartup();
    console.log('[phase9-7-sans-corrige-promotion]', JSON.stringify(sansCorrigePromotion));
  } catch (err) {
    console.error(
      '[phase9-7-sans-corrige-promotion] Startup promotion skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.11 idempotent cleanup: strip stale [missing_diagram] tags on questions
  // that already have image_url or source_page_image_id attached (never mutates answers/solutions).
  try {
    const staleCleared = await sourcePageService.clearStaleMissingDiagramMarkersOnAttached(null);
    if (staleCleared.clearedCount > 0) {
      console.log('[phase9-11-clear-stale-missing-diagram]', JSON.stringify(staleCleared));
    }
    const mcqCleared = await sourcePageService.clearFalsePositiveMcqMissingDiagramMarkers(null);
    if (mcqCleared.clearedCount > 0) {
      console.log('[phase9-12-clear-false-positive-mcq-missing-diagram]', JSON.stringify({ clearedCount: mcqCleared.clearedCount }));
    }
    const startupKeyRecoveryService = new OfficialKeyRecoveryService(conn);
    const placeholdersCleaned =
      await startupKeyRecoveryService.cleanupStalePlaceholderExplanationsOnKeyedInReview(null);
    if (placeholdersCleaned.updatedCount > 0) {
      console.log(
        '[phase9-16-cleanup-stale-placeholders]',
        JSON.stringify(placeholdersCleaned)
      );
    }
  } catch (err) {
    console.error(
      '[phase9-11-clear-stale-missing-diagram] Startup cleanup skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 9.10 idempotent zero-naked-question audit: safely quarantine any published question
  // (official OR sans-corrigé) lacking an attached image that references missing visual/context data.
  try {
    const nakedAudit = await sourcePageService.auditAndQuarantineNakedPublishedQuestions(null);
    console.log('[phase9-10-naked-question-audit]', JSON.stringify(nakedAudit));
  } catch (err) {
    console.error(
      '[phase9-10-naked-question-audit] Startup audit skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute approved Phase 6 curation once on target Year 2 staging draft when verified backup exists
  const targetDraftId = 'sdraft-y2-dscan-80f2cb58-827-2f5ca5';
  try {
    const phase6Startup = await curriculumStagingService.ensureTargetYear2Phase6ExecutedOnStartup(
      targetDraftId
    );
    if (phase6Startup.reason !== 'target_draft_not_present') {
      const detail = await curriculumStagingService.getDraftDetail(targetDraftId);
      const liveModRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM modules');
      const liveChapRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM chapters');
      const liveQRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM questions');
      const discItemsRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM drive_discovery_items WHERE scan_id = 'dscan-80f2cb58-827'"
      );
      const chkRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM workflow_job_checkpoints WHERE job_id = (SELECT job_id FROM drive_discovery_scans WHERE id = 'dscan-80f2cb58-827')"
      );
      console.log(
        '[staging-phase6]',
        JSON.stringify({
          draftId: detail.id,
          startupStatus: phase6Startup.reason,
          manifestId: phase6Startup.manifestId ?? null,
          isPublished: detail.isPublished,
          isActive: detail.isActive,
          questionExtractionStatus: detail.questionExtractionStatus,
          modulesCount: detail.modulesCount,
          chaptersRowsTotal: detail.chaptersCount,
          activeChaptersCount: detail.activeChaptersCount,
          resourcesCount: detail.resourcesCount,
          reviewItemsCount: detail.reviewItemsCount,
          manifestsCount: detail.manifestsCount,
          perModule: detail.modules.map((m) => ({
            key: m.normalizedKey,
            sem: m.semesterStatus,
            active: m.activeChaptersCount,
            nonActive: m.nonActiveChaptersCount,
            refs: m.resources.filter((r) => r.resourceKind === 'reference').length,
            exs: m.resources.filter((r) => r.resourceKind === 'exercise').length,
            flagged: m.chapters.filter((c) => c.curationStatus === 'active' && c.qualityFlags.length > 0).length,
          })),
          invariants: {
            liveModules: Number(liveModRow?.cnt ?? 0),
            liveChapters: Number(liveChapRow?.cnt ?? 0),
            liveQuestions: Number(liveQRow?.cnt ?? 0),
            discoveryItems: Number(discItemsRow?.cnt ?? 0),
            checkpoints: Number(chkRow?.cnt ?? 0),
          },
        })
      );
    }
  } catch (err) {
    console.error(
      '[staging-phase6] Startup curation skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute approved Phase 6.2 manual review resolutions once on target Year 2 staging draft
  try {
    const phase6_2Startup =
      await curriculumStagingService.ensureTargetYear2Phase6_2ExecutedOnStartup(targetDraftId);
    if (phase6_2Startup.reason !== 'target_draft_not_present') {
      const detail = await curriculumStagingService.getDraftDetail(targetDraftId);
      const liveModRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM modules');
      const liveChapRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM chapters');
      const liveQRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM questions');
      const discItemsRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM drive_discovery_items WHERE scan_id = 'dscan-80f2cb58-827'"
      );
      const chkRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM workflow_job_checkpoints WHERE job_id = (SELECT job_id FROM drive_discovery_scans WHERE id = 'dscan-80f2cb58-827')"
      );
      const pendingReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'pending_manual_review'
      ).length;
      const excludedReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'excluded_from_year' || r.decisionStatus === 'resolved_excluded'
      ).length;
      const resolvedIncludedReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'resolved_included'
      ).length;
      const referenceResources = detail.resources.filter((r) => r.resourceKind === 'reference').length;
      const exerciseResources = detail.resources.filter((r) => r.resourceKind === 'exercise').length;
      const flaggedChapters = detail.modules.reduce(
        (sum, m) =>
          sum + m.chapters.filter((c) => c.curationStatus === 'active' && c.qualityFlags.length > 0).length,
        0
      );
      console.log(
        '[staging-phase6-2]',
        JSON.stringify({
          draftId: detail.id,
          startupStatus: phase6_2Startup.reason,
          manifestId: phase6_2Startup.manifestId ?? null,
          isPublished: detail.isPublished,
          isActive: detail.isActive,
          questionExtractionStatus: detail.questionExtractionStatus,
          modulesCount: detail.modulesCount,
          totalChapterRows: detail.chaptersCount,
          activeChaptersCount: detail.activeChaptersCount,
          referenceResources,
          exerciseResources,
          flaggedChapters,
          reviewItemsCount: detail.reviewItemsCount,
          pendingReview,
          excludedReview,
          resolvedIncludedReview,
          manifestsCount: detail.manifestsCount,
          invariants: {
            liveModules: Number(liveModRow?.cnt ?? 0),
            liveChapters: Number(liveChapRow?.cnt ?? 0),
            liveQuestions: Number(liveQRow?.cnt ?? 0),
            discoveryItems: Number(discItemsRow?.cnt ?? 0),
            checkpoints: Number(chkRow?.cnt ?? 0),
          },
        })
      );
    }
  } catch (err) {
    console.error(
      '[staging-phase6-2] Startup curation skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute approved Phase 6.3 final pending manual review resolution once on target Year 2 staging draft
  try {
    const phase6_3Startup =
      await curriculumStagingService.ensureTargetYear2Phase6_3ExecutedOnStartup(targetDraftId);
    if (phase6_3Startup.reason !== 'target_draft_not_present') {
      const detail = await curriculumStagingService.getDraftDetail(targetDraftId);
      const liveModRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM modules');
      const liveChapRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM chapters');
      const liveQRow = await conn.queryGet<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM questions');
      const discItemsRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM drive_discovery_items WHERE scan_id = 'dscan-80f2cb58-827'"
      );
      const chkRow = await conn.queryGet<{ cnt: number }>(
        "SELECT COUNT(*) AS cnt FROM workflow_job_checkpoints WHERE job_id = (SELECT job_id FROM drive_discovery_scans WHERE id = 'dscan-80f2cb58-827')"
      );
      const pendingReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'pending_manual_review'
      ).length;
      const excludedReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'excluded_from_year' || r.decisionStatus === 'resolved_excluded'
      ).length;
      const resolvedIncludedReview = detail.reviewItems.filter(
        (r) => r.decisionStatus === 'resolved_included'
      ).length;
      const referenceResources = detail.resources.filter((r) => r.resourceKind === 'reference').length;
      const exerciseResources = detail.resources.filter((r) => r.resourceKind === 'exercise').length;
      const flaggedChapters = detail.modules.reduce(
        (sum, m) =>
          sum + m.chapters.filter((c) => c.curationStatus === 'active' && c.qualityFlags.length > 0).length,
        0
      );
      console.log(
        '[staging-phase6-3]',
        JSON.stringify({
          draftId: detail.id,
          startupStatus: phase6_3Startup.reason,
          manifestId: phase6_3Startup.manifestId ?? null,
          isPublished: detail.isPublished,
          isActive: detail.isActive,
          questionExtractionStatus: detail.questionExtractionStatus,
          modulesCount: detail.modulesCount,
          totalChapterRows: detail.chaptersCount,
          activeChaptersCount: detail.activeChaptersCount,
          referenceResources,
          exerciseResources,
          flaggedChapters,
          reviewItemsCount: detail.reviewItemsCount,
          pendingReview,
          excludedReview,
          resolvedIncludedReview,
          manifestsCount: detail.manifestsCount,
          invariants: {
            liveModules: Number(liveModRow?.cnt ?? 0),
            liveChapters: Number(liveChapRow?.cnt ?? 0),
            liveQuestions: Number(liveQRow?.cnt ?? 0),
            discoveryItems: Number(discItemsRow?.cnt ?? 0),
            checkpoints: Number(chkRow?.cnt ?? 0),
          },
        })
      );
    }
  } catch (err) {
    console.error(
      '[staging-phase6-3] Startup curation skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

  // Execute Phase 7 annual semester assignment once on target Year 2 staging draft (NEVER auto-publish)
  try {
    const phase7Startup =
      await curriculumStagingService.ensureTargetYear2Phase7SemestersExecutedOnStartup(targetDraftId);
    if (phase7Startup.reason !== 'target_draft_not_present') {
      const detail = await curriculumStagingService.getDraftDetail(targetDraftId);
      console.log(
        '[staging-phase7]',
        JSON.stringify({
          draftId: detail.id,
          startupStatus: phase7Startup.reason,
          manifestId: phase7Startup.manifestId ?? null,
          isPublished: detail.isPublished,
          isActive: detail.isActive,
          s1Modules: detail.modules
            .filter((m) => m.semesterStatus === 's1')
            .map((m) => m.proposedCode),
          annualModules: detail.modules
            .filter((m) => m.semesterStatus === 'annual')
            .map((m) => m.proposedCode),
          unconfirmedModules: detail.modules
            .filter((m) => m.semesterStatus === 'unconfirmed')
            .map((m) => m.proposedCode),
        })
      );
    }
  } catch (err) {
    console.error(
      '[staging-phase7] Startup semester assignment skipped/failed:',
      err instanceof Error ? err.message : 'unknown error'
    );
  }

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

const isDirectRun =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start Pharma-Helper server:', err);
    process.exit(1);
  });
}
