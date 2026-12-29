import crypto from 'node:crypto';
import argon2 from 'argon2';
import { and, desc, eq, gt, like, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  resolveDb,
  runWriteTransactionOn,
  withDbRetry,
  type AppDatabase,
  type DatabaseOrConnection,
} from '../db/client';
import {
  attempts,
  auditLog,
  reports,
  reviewLogs,
  sessions,
  settings,
  universities,
  users,
} from '../db/schema';
import { validateIanaTimeZone } from './analytics-math';

export type UserRole = 'student' | 'moderator' | 'admin';
export type UserPlan = 'free' | 'pro';

export const FREE_DAILY_AI_LIMIT = 10;
export const FREE_MAX_SOURCES = 3;
export const FREE_MAX_ITEMS = 10;
export const QUOTA_TIMEZONE = 'Africa/Algiers';

export function getTodayUtcDate(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Returns the calendar date (YYYY-MM-DD) in Africa/Algiers timezone (UTC+1, no DST).
 */
export function getAlgiersDateString(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: QUOTA_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value ?? '1970';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Returns the UTC ISO timestamp for the next 00:00:00 boundary in Africa/Algiers (UTC+1).
 */
export function getNextAlgiersMidnightIso(now: Date = new Date()): string {
  const algiersDate = getAlgiersDateString(now);
  const [yStr, mStr, dStr] = algiersDate.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);
  // 00:00 Africa/Algiers (UTC+1) on (day + 1) equals 23:00 UTC on `day`
  const nextMidnightUtcMs = Date.UTC(year, month - 1, day, 23, 0, 0, 0);
  if (nextMidnightUtcMs <= now.getTime()) {
    return new Date(Date.UTC(year, month - 1, day + 1, 23, 0, 0, 0)).toISOString();
  }
  return new Date(nextMidnightUtcMs).toISOString();
}

export interface ComputedQuotaStatus {
  tier: UserPlan;
  plan: UserPlan;
  rawPlanTier: UserPlan;
  isPro: boolean;
  isAdmin: boolean;
  proExpiresAt: string | null;
  proActivatedAt: string | null;
  dailyLimit: number | null;
  dailyAiLimit: number | null;
  usedToday: number;
  dailyAiUsed: number;
  remainingToday: number | null;
  resetsAt: string;
}

export function computeUserQuota(
  row: {
    role: string;
    plan?: string | null;
    planTier?: string | null;
    proExpiresAt?: string | null;
    proActivatedAt?: string | null;
    dailyAiCount?: number | null;
    dailyAiDate?: string | null;
  },
  now: Date = new Date()
): ComputedQuotaStatus {
  const isAdmin = hasPermission(row.role as UserRole, 'admin:console');
  const rawPlanTier: UserPlan =
    row.planTier === 'pro' || (row.planTier == null && row.plan === 'pro') ? 'pro' : 'free';
  const proExpiresAt = row.proExpiresAt ?? null;
  const proActivatedAt = row.proActivatedAt ?? null;
  const isProNotExpired =
    proExpiresAt === null ||
    (Number.isFinite(Date.parse(proExpiresAt)) && Date.parse(proExpiresAt) > now.getTime());
  const isPro = rawPlanTier === 'pro' && isProNotExpired;
  const tier: UserPlan = isPro ? 'pro' : 'free';
  const isUnlimited = isAdmin || isPro;

  const todayAlgiers = getAlgiersDateString(now);
  const usedToday = row.dailyAiDate === todayAlgiers ? Number(row.dailyAiCount ?? 0) : 0;
  const dailyLimit = isUnlimited ? null : FREE_DAILY_AI_LIMIT;
  const remainingToday = isUnlimited ? null : Math.max(0, FREE_DAILY_AI_LIMIT - usedToday);
  const resetsAt = getNextAlgiersMidnightIso(now);

  return {
    tier,
    plan: tier,
    rawPlanTier,
    isPro,
    isAdmin,
    proExpiresAt,
    proActivatedAt,
    dailyLimit,
    dailyAiLimit: dailyLimit,
    usedToday,
    dailyAiUsed: usedToday,
    remainingToday,
    resetsAt,
  };
}

export type Permission =
  | 'study:read'
  | 'profile:self'
  | 'account:export'
  | 'account:delete'
  | 'questions:review'
  | 'reports:triage'
  | 'documents:review'
  | 'moderator:workspace'
  | 'curriculum:write'
  | 'users:manage'
  | 'roles:assign'
  | 'audit:read'
  | 'settings:write'
  | 'backup:export'
  | 'exams:manage'
  | 'decks:official_manage'
  | 'analytics:admin'
  | 'admin:console';

export const ROLE_PERMISSIONS: Record<UserRole, ReadonlySet<Permission>> = {
  student: new Set<Permission>([
    'study:read',
    'profile:self',
    'account:export',
    'account:delete',
  ]),
  moderator: new Set<Permission>([
    'study:read',
    'profile:self',
    'account:export',
    'account:delete',
    'questions:review',
    'reports:triage',
    'documents:review',
    'decks:official_manage',
    'moderator:workspace',
  ]),
  admin: new Set<Permission>([
    'study:read',
    'profile:self',
    'account:export',
    'account:delete',
    'questions:review',
    'reports:triage',
    'documents:review',
    'decks:official_manage',
    'moderator:workspace',
    'curriculum:write',
    'users:manage',
    'roles:assign',
    'audit:read',
    'settings:write',
    'backup:export',
    'exams:manage',
    'analytics:admin',
    'admin:console',
  ]),
};

export function hasPermission(role: UserRole, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role]?.has(permission) ?? false;
}

export function getPermissionsForRole(role: UserRole): Permission[] {
  return Array.from(ROLE_PERMISSIONS[role] ?? []);
}

export const registerSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(32, 'Username must be at most 32 characters')
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may only contain letters, numbers, dot, underscore, or hyphen'),
  email: z
    .string()
    .trim()
    .email('Invalid email address')
    .max(120)
    .optional()
    .or(z.literal('')),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  fullName: z.string().trim().min(2, 'Full name is required').max(80),
  studyYear: z.coerce.number().int().min(1).max(6).default(1),
  universityId: z.string().trim().optional().nullable(),
  preferredLocale: z.enum(['fr', 'ar']).default('fr'),
});

export const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  password: z.string().min(1, 'Password is required').max(128),
});

export const claimAdminSchema = z.object({
  username: z
    .string()
    .trim()
    .min(3)
    .max(32)
    .regex(/^[a-zA-Z0-9._-]+$/)
    .default('admin'),
  fullName: z.string().trim().min(2).max(80).default('Platform Administrator'),
  email: z.string().trim().email().optional().or(z.literal('')),
  password: z.string().min(10, 'Administrator password must be at least 10 characters').max(128),
});

export const profileUpdateSchema = z.object({
  fullName: z.string().trim().min(2).max(80).optional(),
  email: z.string().trim().email().max(120).optional().or(z.literal('')).nullable(),
  studyYear: z.coerce.number().int().min(1).max(6).optional(),
  universityId: z.string().trim().optional().nullable(),
  preferredLocale: z.enum(['fr', 'ar']).optional(),
  preferredTheme: z.enum(['light', 'dark', 'system']).optional(),
  preferredTimezone: z.string().trim().max(100).optional().nullable(),
});

export interface PublicUser {
  id: string;
  username: string;
  email: string | null;
  fullName: string;
  role: UserRole;
  permissions: Permission[];
  studyYear: number;
  universityId: string | null;
  preferredLocale: 'fr' | 'ar';
  preferredTheme: 'light' | 'dark' | 'system';
  preferredTimezone: string | null;
  plan: UserPlan;
  tier: UserPlan;
  isPro: boolean;
  isAdmin: boolean;
  proExpiresAt: string | null;
  proActivatedAt: string | null;
  dailyAiUsed: number;
  usedToday: number;
  dailyAiLimit: number | null;
  dailyLimit: number | null;
  remainingToday: number | null;
  resetsAt: string;
  isActive: boolean;
  createdAt: string;
}

const SESSION_TTL_DAYS = 7;
const SESSION_PRUNE_INTERVAL_MS = 15 * 60 * 1000;
const INITIAL_ADMIN_CLAIM_SETTING_KEY = 'auth.initial_admin_claimed';

export const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function hashSessionToken(rawToken: string): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(rawToken, 'utf8'))
    .digest('hex')
    .toLowerCase();
}

export function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  const role = row.role as UserRole;
  const quota = computeUserQuota(row);
  return {
    id: row.id,
    username: row.username,
    email: row.email ?? null,
    fullName: row.fullName,
    role,
    permissions: getPermissionsForRole(role),
    studyYear: row.studyYear,
    universityId: row.universityId ?? null,
    preferredLocale: (row.preferredLocale as 'fr' | 'ar') ?? 'fr',
    preferredTheme: (row.preferredTheme as 'light' | 'dark' | 'system') ?? 'light',
    preferredTimezone: row.preferredTimezone ?? null,
    plan: quota.plan,
    tier: quota.tier,
    isPro: quota.isPro,
    isAdmin: quota.isAdmin,
    proExpiresAt: quota.proExpiresAt,
    proActivatedAt: quota.proActivatedAt,
    dailyAiUsed: quota.dailyAiUsed,
    usedToday: quota.usedToday,
    dailyAiLimit: quota.dailyAiLimit,
    dailyLimit: quota.dailyLimit,
    remainingToday: quota.remainingToday,
    resetsAt: quota.resetsAt,
    isActive: Boolean(row.isActive),
    createdAt: row.createdAt,
  };
}

export class AuthError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'AUTH_ERROR'
  ) {
    super(message);
  }
}

export class AuthService {
  private readonly db: AppDatabase;
  private lastSessionPruneAtMs = 0;

  constructor(private readonly dbOrConn: DatabaseOrConnection) {
    this.db = resolveDb(dbOrConn);
  }

  private async hasInitialAdminLockOrUser(
    dbOrTx: Pick<AppDatabase, 'select'> = this.db
  ): Promise<boolean> {
    const existingAdmin = await dbOrTx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'admin'))
      .get();
    if (existingAdmin) {
      return true;
    }

    const claimLock = await dbOrTx
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, INITIAL_ADMIN_CLAIM_SETTING_KEY))
      .get();
    return Boolean(claimLock);
  }

  async isAdminClaimed(): Promise<boolean> {
    if (process.env.ADMIN_INITIAL_PASSWORD?.trim()) {
      return true;
    }
    return this.hasInitialAdminLockOrUser();
  }

  async syncEnvAdminIfConfigured(): Promise<void> {
    const envPass = process.env.ADMIN_INITIAL_PASSWORD?.trim();
    if (!envPass) {
      return;
    }

    // Never overwrite or reset an existing administrator password on startup.
    if (await this.hasInitialAdminLockOrUser()) {
      return;
    }

    const passwordHash = await hashPassword(envPass);

    await runWriteTransactionOn(this.dbOrConn, async (tx) => {
      if (await this.hasInitialAdminLockOrUser(tx)) {
        return;
      }

      const existingAdminUsername = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, 'admin'))
        .get();

      const username = existingAdminUsername
        ? `admin-${crypto.randomUUID().slice(0, 6)}`
        : 'admin';
      const id = `usr-${crypto.randomUUID()}`;
      const nowIso = new Date().toISOString();

      await tx
        .insert(users)
        .values({
          id,
          username,
          fullName: 'Platform Administrator',
          passwordHash,
          role: 'admin',
          studyYear: 6,
          preferredLocale: 'fr',
          preferredTheme: 'light',
          isActive: true,
        })
        .run();

      await tx
        .insert(settings)
        .values({
          key: INITIAL_ADMIN_CLAIM_SETTING_KEY,
          valueJson: JSON.stringify({
            claimedAt: nowIso,
            claimedBy: id,
            source: 'env_bootstrap',
          }),
          updatedBy: id,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: id,
          action: 'auth.admin_env_bootstrapped',
          targetType: 'user',
          targetId: id,
          metadataJson: JSON.stringify({ username }),
        })
        .run();
    });
  }

  async claimInitialAdmin(input: unknown): Promise<PublicUser> {
    if (process.env.ADMIN_INITIAL_PASSWORD?.trim()) {
      throw new AuthError(
        'Administrator account is managed via server environment configuration',
        403,
        'ADMIN_ENV_MANAGED'
      );
    }

    const parsed = claimAdminSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(
        parsed.error.issues[0]?.message ?? 'Invalid administrator input',
        400,
        'VALIDATION_ERROR'
      );
    }

    if (await this.hasInitialAdminLockOrUser()) {
      throw new AuthError('Administrator account has already been claimed', 409, 'ADMIN_ALREADY_CLAIMED');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const normalizedEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;
    const passwordHash = await hashPassword(parsed.data.password);

    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      if (await this.hasInitialAdminLockOrUser(tx)) {
        throw new AuthError(
          'Administrator account has already been claimed',
          409,
          'ADMIN_ALREADY_CLAIMED'
        );
      }

      const duplicateUsername = await tx
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, normalizedUsername))
        .get();

      if (duplicateUsername) {
        throw new AuthError('Username is already taken', 409, 'USERNAME_TAKEN');
      }

      if (normalizedEmail) {
        const duplicateEmail = await tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.email, normalizedEmail))
          .get();

        if (duplicateEmail) {
          throw new AuthError('Email is already registered', 409, 'EMAIL_TAKEN');
        }
      }

      const id = `usr-${crypto.randomUUID()}`;
      const nowIso = new Date().toISOString();

      await tx
        .insert(users)
        .values({
          id,
          username: normalizedUsername,
          email: normalizedEmail,
          passwordHash,
          fullName: parsed.data.fullName,
          role: 'admin',
          studyYear: 6,
          preferredLocale: 'fr',
          preferredTheme: 'light',
          isActive: true,
        })
        .run();

      await tx
        .insert(settings)
        .values({
          key: INITIAL_ADMIN_CLAIM_SETTING_KEY,
          valueJson: JSON.stringify({
            claimedAt: nowIso,
            claimedBy: id,
            source: 'setup_ui',
          }),
          updatedBy: id,
        })
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: id,
          action: 'auth.admin_claimed',
          targetType: 'user',
          targetId: id,
          metadataJson: JSON.stringify({ username: normalizedUsername }),
        })
        .run();

      const created = await tx.select().from(users).where(eq(users.id, id)).get();
      if (!created) {
        throw new AuthError('Failed to retrieve created administrator', 500, 'INTERNAL_ERROR');
      }
      return toPublicUser(created);
    });
  }

  async registerStudent(input: unknown): Promise<PublicUser> {
    const parsed = registerSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid registration data', 400, 'VALIDATION_ERROR');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const normalizedEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;

    const existingUser = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, normalizedUsername))
      .get();

    if (existingUser) {
      throw new AuthError('Username is already registered', 409, 'USERNAME_TAKEN');
    }

    if (normalizedEmail) {
      const existingEmail = await this.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .get();
      if (existingEmail) {
        throw new AuthError('Email is already registered', 409, 'EMAIL_TAKEN');
      }
    }

    let validUniversityId: string | null = null;
    if (parsed.data.universityId) {
      const univ = await this.db
        .select({ id: universities.id })
        .from(universities)
        .where(eq(universities.id, parsed.data.universityId))
        .get();
      if (!univ) {
        throw new AuthError('Selected university does not exist', 400, 'INVALID_UNIVERSITY');
      }
      validUniversityId = univ.id;
    }

    const passwordHash = await hashPassword(parsed.data.password);
    const id = `usr-${crypto.randomUUID()}`;

    // Always force 'student' role on public registration.
    try {
      await this.db
        .insert(users)
        .values({
          id,
          username: normalizedUsername,
          email: normalizedEmail,
          passwordHash,
          fullName: parsed.data.fullName,
          role: 'student',
          studyYear: parsed.data.studyYear,
          universityId: validUniversityId,
          preferredLocale: parsed.data.preferredLocale,
          preferredTheme: 'light',
          isActive: true,
        })
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/unique constraint|sqlite_constraint_unique/i.test(msg)) {
        if (/users\.email/i.test(msg)) {
          throw new AuthError('Email is already registered', 409, 'EMAIL_TAKEN');
        }
        throw new AuthError('Username is already registered', 409, 'USERNAME_TAKEN');
      }
      throw err;
    }

    await this.recordAudit(id, 'auth.register', 'user', id, {
      username: normalizedUsername,
      studyYear: parsed.data.studyYear,
    });

    const created = await this.db.select().from(users).where(eq(users.id, id)).get();
    if (!created) {
      throw new AuthError('User creation failed', 500, 'INTERNAL_ERROR');
    }
    return toPublicUser(created);
  }

  async login(
    input: unknown,
    meta?: { userAgent?: string | null; ipAddress?: string | null }
  ): Promise<{ user: PublicUser; sessionId: string; token: string; expiresAt: string }> {
    const parsed = loginSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid login credentials', 400, 'VALIDATION_ERROR');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const user = await this.db
      .select()
      .from(users)
      .where(eq(users.username, normalizedUsername))
      .get();

    if (!user) {
      // Constant-ish work via dummy hash using identical Argon2id cost parameters
      await argon2.hash('dummy-timing-check', ARGON2_OPTIONS);
      throw new AuthError('Invalid username or password', 401, 'INVALID_CREDENTIALS');
    }

    if (!user.isActive) {
      throw new AuthError('Account is deactivated', 403, 'ACCOUNT_INACTIVE');
    }

    const matches = await verifyPassword(user.passwordHash, parsed.data.password);
    if (!matches) {
      throw new AuthError('Invalid username or password', 401, 'INVALID_CREDENTIALS');
    }

    const session = await this.createSession(user.id, meta);
    await this.recordAudit(user.id, 'auth.login', 'session', session.sessionId, {});

    return {
      user: toPublicUser(user),
      sessionId: session.sessionId,
      token: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  private async generateUniqueGoogleUsername(email: string): Promise<string> {
    const localPart = email.split('@')[0] ?? 'student';
    const base = localPart
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '.')
      .replace(/^\.+|\.+$/g, '')
      .slice(0, 22);
    const seed = base.length >= 3 ? base : 'student';

    const direct = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, seed))
      .get();
    if (!direct) {
      return seed;
    }

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const suffix = crypto.randomBytes(3).toString('hex');
      const candidate = `${seed.slice(0, 25)}.${suffix}`;
      const exists = await this.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.username, candidate))
        .get();
      if (!exists) {
        return candidate;
      }
    }

    return `user.${crypto.randomBytes(6).toString('hex')}`;
  }

  async findOrCreateGoogleUser(params: {
    googleId: string;
    email: string;
    emailVerified: boolean;
    fullName?: string | null;
    preferredLocale?: 'fr' | 'ar';
  }): Promise<{ user: PublicUser; isNewUser: boolean }> {
    const googleId = params.googleId.trim();
    const normalizedEmail = params.email.trim().toLowerCase();

    if (!googleId || !normalizedEmail || !normalizedEmail.includes('@')) {
      throw new AuthError('Invalid Google profile payload', 400, 'INVALID_GOOGLE_PROFILE');
    }
    if (!params.emailVerified) {
      throw new AuthError('Google email address must be verified', 401, 'GOOGLE_EMAIL_UNVERIFIED');
    }

    const byGoogleId = await this.db
      .select()
      .from(users)
      .where(eq(users.googleId, googleId))
      .get();
    if (byGoogleId) {
      if (!byGoogleId.isActive) {
        throw new AuthError('Account is deactivated', 403, 'ACCOUNT_INACTIVE');
      }
      await this.recordAudit(byGoogleId.id, 'auth.login_google', 'user', byGoogleId.id, {});
      return { user: toPublicUser(byGoogleId), isNewUser: false };
    }

    const byEmail = await this.db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .get();
    if (byEmail) {
      if (!byEmail.isActive) {
        throw new AuthError('Account is deactivated', 403, 'ACCOUNT_INACTIVE');
      }
      if (byEmail.googleId && byEmail.googleId !== googleId) {
        throw new AuthError('This email is linked to a different Google account', 409, 'GOOGLE_ACCOUNT_MISMATCH');
      }
      const nowIso = new Date().toISOString();
      await this.db
        .update(users)
        .set({ googleId, updatedAt: nowIso })
        .where(eq(users.id, byEmail.id))
        .run();
      await this.recordAudit(byEmail.id, 'auth.link_google', 'user', byEmail.id, {});
      const updated = await this.db.select().from(users).where(eq(users.id, byEmail.id)).get();
      return { user: toPublicUser(updated ?? { ...byEmail, googleId }), isNewUser: false };
    }

    const username = await this.generateUniqueGoogleUsername(normalizedEmail);
    const fullNameRaw = (params.fullName ?? '').trim().slice(0, 80);
    const fullName = fullNameRaw.length >= 2 ? fullNameRaw : username;
    // Preserve password_hash NOT NULL by storing an unusable random Argon2id hash.
    const unusablePasswordHash = await hashPassword(crypto.randomBytes(32).toString('base64url'));
    const id = `usr-${crypto.randomUUID()}`;
    const locale: 'fr' | 'ar' = params.preferredLocale === 'ar' ? 'ar' : 'fr';

    try {
      await this.db
        .insert(users)
        .values({
          id,
          username,
          email: normalizedEmail,
          googleId,
          passwordHash: unusablePasswordHash,
          fullName,
          role: 'student',
          studyYear: 2,
          preferredLocale: locale,
          preferredTheme: 'light',
          isActive: true,
        })
        .run();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err ?? '');
      if (/unique constraint|sqlite_constraint_unique/i.test(msg)) {
        const retryRow = await this.db
          .select()
          .from(users)
          .where(or(eq(users.googleId, googleId), eq(users.email, normalizedEmail)))
          .get();
        if (retryRow) {
          if (!retryRow.isActive) {
            throw new AuthError('Account is deactivated', 403, 'ACCOUNT_INACTIVE');
          }
          return { user: toPublicUser(retryRow), isNewUser: false };
        }
      }
      throw err;
    }

    await this.recordAudit(id, 'auth.register_google', 'user', id, { username, studyYear: 2 });
    const created = await this.db.select().from(users).where(eq(users.id, id)).get();
    if (!created) {
      throw new AuthError('Google account creation failed', 500, 'INTERNAL_ERROR');
    }
    return { user: toPublicUser(created), isNewUser: true };
  }


  async pruneExpiredSessions(nowIso = new Date().toISOString()): Promise<number> {
    const result = await this.db.delete(sessions).where(lte(sessions.expiresAt, nowIso)).run();
    this.lastSessionPruneAtMs = Date.now();
    return Number(result.rowsAffected ?? 0);
  }

  private async pruneExpiredSessionsIfDue(nowMs = Date.now()): Promise<void> {
    if (nowMs - this.lastSessionPruneAtMs >= SESSION_PRUNE_INTERVAL_MS) {
      await this.pruneExpiredSessions(new Date(nowMs).toISOString());
    }
  }

  async createSession(
    userId: string,
    meta?: { userAgent?: string | null; ipAddress?: string | null },
    ttlMs = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  ): Promise<{ sessionId: string; rawToken: string; expiresAt: string }> {
    await this.pruneExpiredSessionsIfDue();

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const sessionId = `ses-${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    await this.db
      .insert(sessions)
      .values({
        id: sessionId,
        userId,
        tokenHash,
        expiresAt,
        userAgent: meta?.userAgent?.slice(0, 255) ?? null,
        ipAddress: meta?.ipAddress?.slice(0, 64) ?? null,
      })
      .run();

    return { sessionId, rawToken, expiresAt };
  }

  async authenticateSessionToken(rawToken: string | undefined | null): Promise<PublicUser | null> {
    if (!rawToken || rawToken.length < 16) {
      return null;
    }

    await this.pruneExpiredSessionsIfDue();

    const tokenHash = hashSessionToken(rawToken);
    const nowIso = new Date().toISOString();

    const row = await withDbRetry(() =>
      this.db
        .select({
          session: sessions,
          user: users,
        })
        .from(sessions)
        .innerJoin(users, eq(sessions.userId, users.id))
        .where(eq(sessions.tokenHash, tokenHash))
        .get()
    );

    if (!row) {
      return null;
    }

    if (row.session.expiresAt <= nowIso) {
      await withDbRetry(() => this.db.delete(sessions).where(eq(sessions.id, row.session.id)).run());
      return null;
    }

    if (!row.user.isActive) {
      return null;
    }

    const lastSeenMs = Date.parse(row.session.lastSeenAt);
    if (!Number.isFinite(lastSeenMs) || Date.now() - lastSeenMs >= 5_000) {
      await withDbRetry(() =>
        this.db
          .update(sessions)
          .set({ lastSeenAt: nowIso })
          .where(eq(sessions.id, row.session.id))
          .run()
      );
    }

    return toPublicUser(row.user);
  }

  async authenticateSessionTokenCandidates(
    candidates: readonly string[]
  ): Promise<{ user: PublicUser | null; matchedToken: string | null }> {
    for (const candidate of candidates) {
      const user = await this.authenticateSessionToken(candidate);
      if (user) {
        return { user, matchedToken: candidate };
      }
    }
    return { user: null, matchedToken: null };
  }

  async verifySessionExistsById(sessionId: string): Promise<{ exists: boolean; expired: boolean | null }> {
    const row = await withDbRetry(() =>
      this.db
        .select({
          id: sessions.id,
          expiresAt: sessions.expiresAt,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId))
        .get()
    );
    if (!row) {
      return { exists: false, expired: null };
    }
    const nowIso = new Date().toISOString();
    return {
      exists: true,
      expired: row.expiresAt <= nowIso,
    };
  }

  async diagnoseSessionToken(
    rawTokenOrCandidates: string | readonly string[] | undefined | null,
    lastLoginSessionId?: string | null
  ): Promise<{
    tokenLengthOk: boolean;
    cookieTokenLength: number | null;
    storedHashExists: boolean;
    storedHashLength: number | null;
    cookieDerivedHashExists: boolean;
    cookieDerivedHashLength: number | null;
    encodingType: 'sha256-hex';
    hashEqualityResult: boolean | null;
    matchedCandidateIndex: number | null;
    sessionHashExistsInDb: boolean;
    sessionExpired: boolean | null;
    userFoundAndActive: boolean | null;
    failureReason:
      | 'NONE'
      | 'NO_PH_SESSION_COOKIE'
      | 'TOKEN_TOO_SHORT'
      | 'SESSION_HASH_NOT_FOUND_IN_DB'
      | 'SESSION_EXPIRED'
      | 'USER_MISSING_OR_INACTIVE';
  }> {
    const candidates = Array.isArray(rawTokenOrCandidates)
      ? rawTokenOrCandidates.filter((t): t is string => typeof t === 'string' && t.length > 0)
      : typeof rawTokenOrCandidates === 'string' && rawTokenOrCandidates.length > 0
        ? [rawTokenOrCandidates]
        : [];

    const lastRow = lastLoginSessionId
      ? await withDbRetry(() =>
          this.db
            .select({
              id: sessions.id,
              tokenHash: sessions.tokenHash,
              expiresAt: sessions.expiresAt,
            })
            .from(sessions)
            .where(eq(sessions.id, lastLoginSessionId))
            .get()
        )
      : undefined;

    const storedHashExists = Boolean(lastRow?.tokenHash && lastRow.tokenHash.length > 0);
    const storedHashLength = lastRow?.tokenHash ? lastRow.tokenHash.length : null;

    if (candidates.length === 0) {
      return {
        tokenLengthOk: false,
        cookieTokenLength: null,
        storedHashExists,
        storedHashLength,
        cookieDerivedHashExists: false,
        cookieDerivedHashLength: null,
        encodingType: 'sha256-hex',
        hashEqualityResult: null,
        matchedCandidateIndex: null,
        sessionHashExistsInDb: false,
        sessionExpired: null,
        userFoundAndActive: null,
        failureReason: 'NO_PH_SESSION_COOKIE',
      };
    }

    const nowIso = new Date().toISOString();
    let selectedCandidate: string | null = null;
    let selectedHash: string | null = null;
    let selectedSessionRow:
      | { id: string; userId: string; expiresAt: string; tokenHash: string }
      | undefined;
    let matchedCandidateIndex: number | null = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const candidate = candidates[i]!;
      if (candidate.length < 16) continue;
      const candidateHash = hashSessionToken(candidate);
      const row = await withDbRetry(() =>
        this.db
          .select({
            id: sessions.id,
            userId: sessions.userId,
            expiresAt: sessions.expiresAt,
            tokenHash: sessions.tokenHash,
          })
          .from(sessions)
          .where(eq(sessions.tokenHash, candidateHash))
          .get()
      );
      if (row) {
        selectedCandidate = candidate;
        selectedHash = candidateHash;
        selectedSessionRow = row;
        matchedCandidateIndex = i;
        break;
      }
    }

    const effectiveToken = selectedCandidate ?? candidates[0]!;
    const effectiveHash = selectedHash ?? (effectiveToken.length >= 16 ? hashSessionToken(effectiveToken) : null);

    let hashEqualityResult: boolean | null = null;
    if (storedHashExists && lastRow?.tokenHash && effectiveHash) {
      const a = Buffer.from(lastRow.tokenHash, 'utf8');
      const b = Buffer.from(effectiveHash, 'utf8');
      hashEqualityResult = a.length === b.length && crypto.timingSafeEqual(a, b);
    }

    if (effectiveToken.length < 16) {
      return {
        tokenLengthOk: false,
        cookieTokenLength: effectiveToken.length,
        storedHashExists,
        storedHashLength,
        cookieDerivedHashExists: false,
        cookieDerivedHashLength: effectiveHash ? effectiveHash.length : null,
        encodingType: 'sha256-hex',
        hashEqualityResult,
        matchedCandidateIndex: null,
        sessionHashExistsInDb: false,
        sessionExpired: null,
        userFoundAndActive: null,
        failureReason: 'TOKEN_TOO_SHORT',
      };
    }

    if (!selectedSessionRow) {
      return {
        tokenLengthOk: true,
        cookieTokenLength: effectiveToken.length,
        storedHashExists,
        storedHashLength,
        cookieDerivedHashExists: false,
        cookieDerivedHashLength: effectiveHash ? effectiveHash.length : null,
        encodingType: 'sha256-hex',
        hashEqualityResult,
        matchedCandidateIndex: null,
        sessionHashExistsInDb: false,
        sessionExpired: null,
        userFoundAndActive: null,
        failureReason: 'SESSION_HASH_NOT_FOUND_IN_DB',
      };
    }

    const expired = selectedSessionRow.expiresAt <= nowIso;
    if (expired) {
      return {
        tokenLengthOk: true,
        cookieTokenLength: effectiveToken.length,
        storedHashExists,
        storedHashLength,
        cookieDerivedHashExists: true,
        cookieDerivedHashLength: effectiveHash ? effectiveHash.length : null,
        encodingType: 'sha256-hex',
        hashEqualityResult,
        matchedCandidateIndex,
        sessionHashExistsInDb: true,
        sessionExpired: true,
        userFoundAndActive: null,
        failureReason: 'SESSION_EXPIRED',
      };
    }

    const userRow = await withDbRetry(() =>
      this.db
        .select({
          id: users.id,
          isActive: users.isActive,
        })
        .from(users)
        .where(eq(users.id, selectedSessionRow.userId))
        .get()
    );

    const active = Boolean(userRow && userRow.isActive);
    return {
      tokenLengthOk: true,
      cookieTokenLength: effectiveToken.length,
      storedHashExists,
      storedHashLength,
      cookieDerivedHashExists: true,
      cookieDerivedHashLength: effectiveHash ? effectiveHash.length : null,
      encodingType: 'sha256-hex',
      hashEqualityResult,
      matchedCandidateIndex,
      sessionHashExistsInDb: true,
      sessionExpired: false,
      userFoundAndActive: active,
      failureReason: active ? 'NONE' : 'USER_MISSING_OR_INACTIVE',
    };
  }

  async revokeSessionToken(rawToken: string | undefined | null): Promise<void> {
    if (!rawToken) return;
    const tokenHash = hashSessionToken(rawToken);
    await this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
  }

  async updateProfile(userId: string, input: unknown): Promise<PublicUser> {
    const parsed = profileUpdateSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid profile update', 400, 'VALIDATION_ERROR');
    }

    const updates: Partial<typeof users.$inferInsert> = {
      updatedAt: new Date().toISOString(),
    };

    if (parsed.data.fullName !== undefined) updates.fullName = parsed.data.fullName;
    if (parsed.data.email !== undefined) {
      const nextEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;
      if (nextEmail) {
        const duplicateEmail = await this.db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.email, nextEmail), ne(users.id, userId)))
          .get();
        if (duplicateEmail) {
          throw new AuthError('Email is already registered', 409, 'EMAIL_TAKEN');
        }
      }
      updates.email = nextEmail;
    }
    if (parsed.data.studyYear !== undefined) updates.studyYear = parsed.data.studyYear;
    if (parsed.data.universityId !== undefined) {
      if (parsed.data.universityId) {
        const univ = await this.db
          .select({ id: universities.id })
          .from(universities)
          .where(eq(universities.id, parsed.data.universityId))
          .get();
        if (!univ) {
          throw new AuthError('Invalid university', 400, 'INVALID_UNIVERSITY');
        }
        updates.universityId = univ.id;
      } else {
        updates.universityId = null;
      }
    }
    if (parsed.data.preferredLocale !== undefined) {
      updates.preferredLocale = parsed.data.preferredLocale;
    }
    if (parsed.data.preferredTheme !== undefined) {
      updates.preferredTheme = parsed.data.preferredTheme;
    }
    if (parsed.data.preferredTimezone !== undefined) {
      if (parsed.data.preferredTimezone === null || parsed.data.preferredTimezone === '') {
        updates.preferredTimezone = null;
      } else {
        const canonicalTz = validateIanaTimeZone(parsed.data.preferredTimezone);
        if (!canonicalTz) {
          throw new AuthError('Invalid IANA timezone identifier', 400, 'INVALID_TIMEZONE');
        }
        updates.preferredTimezone = canonicalTz;
      }
    }

    await this.db.update(users).set(updates).where(eq(users.id, userId)).run();
    const updated = await this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!updated) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }
    return toPublicUser(updated);
  }

  async exportUserData(userId: string): Promise<Record<string, unknown>> {
    const user = await this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!user) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const userSessions = await this.db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, nowIso)))
      .all();

    await this.recordAudit(userId, 'account.export', 'user', userId, {});

    return {
      exportedAt: nowIso,
      platform: 'Pharma-Helper',
      profile: toPublicUser(user),
      activeSessions: userSessions,
    };
  }

  async deleteUserAccount(userId: string): Promise<void> {
    const user = await this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!user) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }

    if (user.role === 'admin') {
      const adminCountRow = await this.db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.role, 'admin'))
        .get();
      if (Number(adminCountRow?.count ?? 0) <= 1) {
        throw new AuthError(
          'Cannot delete the only administrator account',
          409,
          'LAST_ADMIN_PROTECTED'
        );
      }
    }

    await this.recordAudit(null, 'account.deleted', 'user', userId, { username: user.username });
    await this.db.delete(users).where(eq(users.id, userId)).run();
  }

  async listUsersForAdmin(): Promise<PublicUser[]> {
    const rows = await this.db
      .select()
      .from(users)
      .where(ne(users.id, 'pool_sans_corrige'))
      .orderBy(desc(users.createdAt))
      .all();
    return rows.map(toPublicUser);
  }

  async listUsersWithActivityForAdmin(filters?: {
    q?: string;
    role?: UserRole | 'all';
    status?: 'all' | 'active' | 'inactive';
    studyYear?: number;
  }): Promise<
    Array<
      PublicUser & {
        activeSessionsCount: number;
        lastSeenAt: string | null;
        attemptsCount: number;
        flashcardsReviewedCount: number;
        reportsSubmittedCount: number;
      }
    >
  > {
    const q = filters?.q?.trim().toLowerCase() ?? '';
    const nowIso = new Date().toISOString();

    const conditions = [ne(users.id, 'pool_sans_corrige')];
    if (filters?.role && filters.role !== 'all') {
      conditions.push(eq(users.role, filters.role));
    }
    if (filters?.status === 'active') {
      conditions.push(eq(users.isActive, true));
    } else if (filters?.status === 'inactive') {
      conditions.push(eq(users.isActive, false));
    }
    if (filters?.studyYear && Number.isInteger(filters.studyYear)) {
      conditions.push(eq(users.studyYear, filters.studyYear));
    }
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          like(sql`lower(${users.username})`, pattern),
          like(sql`lower(${users.fullName})`, pattern),
          like(sql`lower(coalesce(${users.email}, ''))`, pattern)
        )!
      );
    }

    const rows = await this.db
      .select()
      .from(users)
      .where(and(...conditions))
      .orderBy(desc(users.createdAt))
      .all();

    if (rows.length === 0) return [];

    const activeSessionsByUser = new Map<string, { count: number; lastSeenAt: string | null }>();
    const sessionCounts = await this.db
      .select({
        userId: sessions.userId,
        count: sql<number>`count(*)`,
        lastSeenAt: sql<string | null>`max(${sessions.lastSeenAt})`,
      })
      .from(sessions)
      .where(gt(sessions.expiresAt, nowIso))
      .groupBy(sessions.userId)
      .all();
    for (const s of sessionCounts) {
      activeSessionsByUser.set(s.userId, {
        count: Number(s.count ?? 0),
        lastSeenAt: s.lastSeenAt ?? null,
      });
    }

    const attemptsByUser = new Map<string, number>();
    const attemptCounts = await this.db
      .select({ userId: attempts.userId, count: sql<number>`count(*)` })
      .from(attempts)
      .groupBy(attempts.userId)
      .all();
    for (const a of attemptCounts) {
      attemptsByUser.set(a.userId, Number(a.count ?? 0));
    }

    const reviewsByUser = new Map<string, number>();
    const reviewCounts = await this.db
      .select({ userId: reviewLogs.userId, count: sql<number>`count(*)` })
      .from(reviewLogs)
      .groupBy(reviewLogs.userId)
      .all();
    for (const r of reviewCounts) {
      reviewsByUser.set(r.userId, Number(r.count ?? 0));
    }

    const reportsByUser = new Map<string, number>();
    const reportCounts = await this.db
      .select({ userId: reports.reporterUserId, count: sql<number>`count(*)` })
      .from(reports)
      .groupBy(reports.reporterUserId)
      .all();
    for (const rep of reportCounts) {
      reportsByUser.set(rep.userId, Number(rep.count ?? 0));
    }

    return rows.map((row) => {
      const pub = toPublicUser(row);
      const sess = activeSessionsByUser.get(row.id);
      return {
        ...pub,
        activeSessionsCount: sess?.count ?? 0,
        lastSeenAt: sess?.lastSeenAt ?? null,
        attemptsCount: attemptsByUser.get(row.id) ?? 0,
        flashcardsReviewedCount: reviewsByUser.get(row.id) ?? 0,
        reportsSubmittedCount: reportsByUser.get(row.id) ?? 0,
      };
    });
  }

  async getUserDetailForAdmin(targetUserId: string): Promise<{
    user: PublicUser;
    activity: {
      activeSessionsCount: number;
      lastSeenAt: string | null;
      lastLoginAt: string | null;
      attemptsCount: number;
      flashcardsReviewedCount: number;
      reportsSubmittedCount: number;
    };
    recentAuditLogs: Array<{
      id: string;
      actorUserId: string | null;
      action: string;
      targetType: string;
      targetId: string | null;
      metadataJson: string;
      createdAt: string;
    }>;
  }> {
    const row = await this.db.select().from(users).where(eq(users.id, targetUserId)).get();
    if (!row) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const sessRow = await this.db
      .select({
        count: sql<number>`count(*)`,
        lastSeenAt: sql<string | null>`max(${sessions.lastSeenAt})`,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, targetUserId), gt(sessions.expiresAt, nowIso)))
      .get();

    const lastLoginRow = await this.db
      .select({ createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(and(eq(auditLog.actorUserId, targetUserId), eq(auditLog.action, 'auth.login')))
      .orderBy(desc(auditLog.createdAt))
      .limit(1)
      .get();

    const attemptsRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(attempts)
      .where(eq(attempts.userId, targetUserId))
      .get();

    const reviewsRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reviewLogs)
      .where(eq(reviewLogs.userId, targetUserId))
      .get();

    const reportsRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reports)
      .where(eq(reports.reporterUserId, targetUserId))
      .get();

    const rawRecentLogs = await this.db
      .select()
      .from(auditLog)
      .where(
        or(
          eq(auditLog.actorUserId, targetUserId),
          and(eq(auditLog.targetType, 'user'), eq(auditLog.targetId, targetUserId))
        )!
      )
      .orderBy(desc(auditLog.createdAt))
      .limit(25)
      .all();

    const recentLogs = rawRecentLogs.map((entry) => ({
      ...entry,
      metadataJson: sanitizeMetadataJson(entry.metadataJson),
    }));

    return {
      user: toPublicUser(row),
      activity: {
        activeSessionsCount: Number(sessRow?.count ?? 0),
        lastSeenAt: sessRow?.lastSeenAt ?? null,
        lastLoginAt: lastLoginRow?.createdAt ?? null,
        attemptsCount: Number(attemptsRow?.count ?? 0),
        flashcardsReviewedCount: Number(reviewsRow?.count ?? 0),
        reportsSubmittedCount: Number(reportsRow?.count ?? 0),
      },
      recentAuditLogs: recentLogs,
    };
  }

  async assignUserRole(actorId: string, targetUserId: string, nextRole: UserRole): Promise<PublicUser> {
    if (actorId === targetUserId && nextRole !== 'admin') {
      throw new AuthError('Administrators cannot demote themselves', 400, 'SELF_DEMOTION_FORBIDDEN');
    }

    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const target = await tx.select().from(users).where(eq(users.id, targetUserId)).get();
      if (!target) {
        throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
      }

      if (target.role === nextRole) {
        return toPublicUser(target);
      }

      if (target.role === 'admin' && nextRole !== 'admin') {
        const remainingActiveAdmins = await tx
          .select({ count: sql<number>`count(*)` })
          .from(users)
          .where(and(eq(users.role, 'admin'), eq(users.isActive, true), ne(users.id, targetUserId)))
          .get();
        if (Number(remainingActiveAdmins?.count ?? 0) < 1) {
          throw new AuthError(
            'Cannot demote the last active administrator account',
            409,
            'LAST_ADMIN_PROTECTED'
          );
        }
      }

      await tx
        .update(users)
        .set({ role: nextRole, updatedAt: new Date().toISOString() })
        .where(eq(users.id, targetUserId))
        .run();

      // Invalidate all active sessions for the target user on role change
      // so privilege elevations or revocations require fresh authentication.
      const revoked = await tx.delete(sessions).where(eq(sessions.userId, targetUserId)).run();
      const sessionsRevoked = Number(revoked.rowsAffected ?? 0);

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'admin.role_assigned',
          targetType: 'user',
          targetId: targetUserId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              targetUsername: target.username,
              previousRole: target.role,
              newRole: nextRole,
              sessionsRevoked,
            })
          ),
        })
        .run();

      const updated = (await tx.select().from(users).where(eq(users.id, targetUserId)).get())!;
      return toPublicUser(updated);
    });
  }

  async setUserActiveStatus(
    actorId: string,
    targetUserId: string,
    isActive: boolean,
    reason?: string
  ): Promise<{ user: PublicUser; sessionsRevoked: number }> {
    if (actorId === targetUserId && !isActive) {
      throw new AuthError(
        'Administrators cannot deactivate their own account',
        400,
        'SELF_DEACTIVATION_FORBIDDEN'
      );
    }

    const cleanReason = reason?.trim().slice(0, 300) ?? '';

    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const target = await tx.select().from(users).where(eq(users.id, targetUserId)).get();
      if (!target) {
        throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
      }

      if (Boolean(target.isActive) === isActive) {
        return { user: toPublicUser(target), sessionsRevoked: 0 };
      }

      if (!isActive && target.role === 'admin') {
        const remainingActiveAdmins = await tx
          .select({ count: sql<number>`count(*)` })
          .from(users)
          .where(and(eq(users.role, 'admin'), eq(users.isActive, true), ne(users.id, targetUserId)))
          .get();
        if (Number(remainingActiveAdmins?.count ?? 0) < 1) {
          throw new AuthError(
            'Cannot deactivate the last active administrator account',
            409,
            'LAST_ADMIN_PROTECTED'
          );
        }
      }

      await tx
        .update(users)
        .set({ isActive, updatedAt: new Date().toISOString() })
        .where(eq(users.id, targetUserId))
        .run();

      let sessionsRevoked = 0;
      if (!isActive) {
        const revoked = await tx.delete(sessions).where(eq(sessions.userId, targetUserId)).run();
        sessionsRevoked = Number(revoked.rowsAffected ?? 0);
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'admin.user_status_changed',
          targetType: 'user',
          targetId: targetUserId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              targetUsername: target.username,
              previousIsActive: Boolean(target.isActive),
              newIsActive: isActive,
              sessionsRevoked,
              ...(cleanReason ? { reason: cleanReason } : {}),
            })
          ),
        })
        .run();

      const updated = (await tx.select().from(users).where(eq(users.id, targetUserId)).get())!;
      return { user: toPublicUser(updated), sessionsRevoked };
    });
  }

  async setUserPlan(actorId: string, targetUserId: string, nextPlan: UserPlan): Promise<PublicUser> {
    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const target = await tx.select().from(users).where(eq(users.id, targetUserId)).get();
      if (!target) {
        throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
      }

      const previousPlan: UserPlan = target.plan === 'pro' ? 'pro' : 'free';
      if (previousPlan === nextPlan) {
        return toPublicUser(target);
      }

      await tx
        .update(users)
        .set({ plan: nextPlan, updatedAt: new Date().toISOString() })
        .where(eq(users.id, targetUserId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'admin.user_plan_changed',
          targetType: 'user',
          targetId: targetUserId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              targetUsername: target.username,
              previousPlan,
              newPlan: nextPlan,
            })
          ),
        })
        .run();

      const updated = (await tx.select().from(users).where(eq(users.id, targetUserId)).get())!;
      return toPublicUser(updated);
    });
  }

  async revokeUserSessions(
    actorId: string,
    targetUserId: string,
    reason?: string
  ): Promise<{ userId: string; sessionsRevoked: number }> {
    const cleanReason = reason?.trim().slice(0, 300) ?? '';
    return runWriteTransactionOn(this.dbOrConn, async (tx) => {
      const target = await tx.select().from(users).where(eq(users.id, targetUserId)).get();
      if (!target) {
        throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
      }

      const revoked = await tx.delete(sessions).where(eq(sessions.userId, targetUserId)).run();
      const sessionsRevoked = Number(revoked.rowsAffected ?? 0);
      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'admin.sessions_revoked',
          targetType: 'user',
          targetId: targetUserId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              targetUsername: target.username,
              sessionsRevoked,
              ...(cleanReason ? { reason: cleanReason } : {}),
            })
          ),
        })
        .run();

      return { userId: targetUserId, sessionsRevoked };
    });
  }

  async listAuditLogs(limit = 50): Promise<
    Array<{
      id: string;
      actorUserId: string | null;
      action: string;
      targetType: string;
      targetId: string | null;
      metadataJson: string;
      createdAt: string;
    }>
  > {
    const rows = await this.db
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit)
      .all();
    return rows.map((row) => ({
      ...row,
      metadataJson: sanitizeMetadataJson(row.metadataJson),
    }));
  }

  async searchAuditLogs(filters?: {
    q?: string;
    actorUserId?: string;
    action?: string;
    targetType?: string;
    from?: string;
    to?: string;
    limit?: number;
    offset?: number;
  }): Promise<{
    logs: Array<{
      id: string;
      actorUserId: string | null;
      actorUsername: string | null;
      actorFullName: string | null;
      actorRole: UserRole | null;
      action: string;
      targetType: string;
      targetId: string | null;
      metadataJson: string;
      metadata: Record<string, unknown>;
      createdAt: string;
    }>;
    totalCount: number;
    facets: {
      actions: string[];
      targetTypes: string[];
      actors: Array<{ id: string; username: string; fullName: string; role: UserRole }>;
    };
  }> {
    const limit = Math.min(250, Math.max(1, Number(filters?.limit ?? 80)));
    const offset = Math.max(0, Number(filters?.offset ?? 0));
    const q = filters?.q?.trim().toLowerCase() ?? '';

    const conditions = [];
    if (filters?.actorUserId?.trim()) {
      conditions.push(eq(auditLog.actorUserId, filters.actorUserId.trim()));
    }
    if (filters?.action?.trim()) {
      const act = filters.action.trim();
      conditions.push(like(auditLog.action, `${act}%`));
    }
    if (filters?.targetType?.trim()) {
      conditions.push(eq(auditLog.targetType, filters.targetType.trim()));
    }
    if (filters?.from?.trim()) {
      conditions.push(sql`${auditLog.createdAt} >= ${filters.from.trim()}`);
    }
    if (filters?.to?.trim()) {
      conditions.push(sql`${auditLog.createdAt} <= ${filters.to.trim()}`);
    }
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          like(sql`lower(${auditLog.action})`, pat),
          like(sql`lower(${auditLog.targetType})`, pat),
          like(sql`lower(coalesce(${auditLog.targetId}, ''))`, pat),
          like(sql`lower(${auditLog.metadataJson})`, pat),
          like(sql`lower(coalesce(${users.username}, ''))`, pat),
          like(sql`lower(coalesce(${users.fullName}, ''))`, pat)
        )!
      );
    }

    const whereClause = conditions.length > 0 ? and(...conditions) : undefined;

    const totalRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(auditLog)
      .leftJoin(users, eq(auditLog.actorUserId, users.id))
      .where(whereClause)
      .get();

    const rows = await this.db
      .select({
        id: auditLog.id,
        actorUserId: auditLog.actorUserId,
        actorUsername: users.username,
        actorFullName: users.fullName,
        actorRole: users.role,
        action: auditLog.action,
        targetType: auditLog.targetType,
        targetId: auditLog.targetId,
        metadataJson: auditLog.metadataJson,
        createdAt: auditLog.createdAt,
      })
      .from(auditLog)
      .leftJoin(users, eq(auditLog.actorUserId, users.id))
      .where(whereClause)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit)
      .offset(offset)
      .all();

    const distinctActions = (
      await this.db
        .selectDistinct({ action: auditLog.action })
        .from(auditLog)
        .orderBy(auditLog.action)
        .all()
    ).map((r) => r.action);

    const distinctTargets = (
      await this.db
        .selectDistinct({ targetType: auditLog.targetType })
        .from(auditLog)
        .orderBy(auditLog.targetType)
        .all()
    ).map((r) => r.targetType);

    const actors = (
      await this.db
        .selectDistinct({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
        })
        .from(auditLog)
        .innerJoin(users, eq(auditLog.actorUserId, users.id))
        .orderBy(users.username)
        .all()
    ).map((a) => ({
      id: a.id,
      username: a.username,
      fullName: a.fullName,
      role: a.role as UserRole,
    }));

    return {
      logs: rows.map((row) => {
        const cleanJson = sanitizeMetadataJson(row.metadataJson);
        let parsedMeta: Record<string, unknown> = {};
        try {
          parsedMeta = JSON.parse(cleanJson) as Record<string, unknown>;
        } catch {
          parsedMeta = {};
        }
        return {
          id: row.id,
          actorUserId: row.actorUserId,
          actorUsername: row.actorUsername ?? null,
          actorFullName: row.actorFullName ?? null,
          actorRole: (row.actorRole as UserRole | null) ?? null,
          action: row.action,
          targetType: row.targetType,
          targetId: row.targetId,
          metadataJson: cleanJson,
          metadata: parsedMeta,
          createdAt: row.createdAt,
        };
      }),
      totalCount: Number(totalRow?.count ?? 0),
      facets: {
        actions: distinctActions,
        targetTypes: distinctTargets,
        actors,
      },
    };
  }

  async recordAudit(
    actorUserId: string | null,
    action: string,
    targetType: string,
    targetId: string | null,
    metadata: Record<string, unknown>
  ): Promise<void> {
    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId,
        action,
        targetType,
        targetId,
        metadataJson: sanitizeMetadataJson(JSON.stringify(metadata)),
      })
      .run();
  }
}

const SENSITIVE_AUDIT_KEYS = new Set([
  'password',
  'passwordhash',
  'password_hash',
  'token',
  'rawtoken',
  'tokenhash',
  'token_hash',
  'secret',
  'authtoken',
  'tursoauthtoken',
  'apikey',
  'api_key',
  'sessiontoken',
]);

function sanitizeAuditValue(val: unknown): unknown {
  if (Array.isArray(val)) {
    return val.map(sanitizeAuditValue);
  }
  if (val && typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_AUDIT_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeAuditValue(v);
      }
    }
    return out;
  }
  return val;
}

export function sanitizeMetadataJson(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson);
    return JSON.stringify(sanitizeAuditValue(parsed));
  } catch {
    return '{}';
  }
}
