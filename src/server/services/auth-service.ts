import crypto from 'node:crypto';
import argon2 from 'argon2';
import { and, desc, eq, gt, lte, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { AppDatabase } from '../db/client';
import { auditLog, sessions, settings, universities, users } from '../db/schema';

export type UserRole = 'student' | 'moderator' | 'admin';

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
    'moderator:workspace',
    'curriculum:write',
    'users:manage',
    'roles:assign',
    'audit:read',
    'settings:write',
    'backup:export',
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
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

export function toPublicUser(row: typeof users.$inferSelect): PublicUser {
  const role = row.role as UserRole;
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
  private lastSessionPruneAtMs = 0;

  constructor(private readonly db: AppDatabase) {}

  private hasInitialAdminLockOrUser(dbOrTx: Pick<AppDatabase, 'select'> = this.db): boolean {
    const existingAdmin = dbOrTx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.role, 'admin'))
      .get();
    if (existingAdmin) {
      return true;
    }

    const claimLock = dbOrTx
      .select({ key: settings.key })
      .from(settings)
      .where(eq(settings.key, INITIAL_ADMIN_CLAIM_SETTING_KEY))
      .get();
    return Boolean(claimLock);
  }

  isAdminClaimed(): boolean {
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
    if (this.hasInitialAdminLockOrUser()) {
      return;
    }

    const passwordHash = await hashPassword(envPass);

    this.db.transaction(
      (tx) => {
        if (this.hasInitialAdminLockOrUser(tx)) {
          return;
        }

        const existingAdminUsername = tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.username, 'admin'))
          .get();

        const username = existingAdminUsername
          ? `admin-${crypto.randomUUID().slice(0, 6)}`
          : 'admin';
        const id = `usr-${crypto.randomUUID()}`;
        const nowIso = new Date().toISOString();

        tx.insert(users)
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

        tx.insert(settings)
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

        tx.insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: id,
            action: 'auth.admin_env_bootstrapped',
            targetType: 'user',
            targetId: id,
            metadataJson: JSON.stringify({ username }),
          })
          .run();
      },
      { behavior: 'immediate' }
    );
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

    if (this.hasInitialAdminLockOrUser()) {
      throw new AuthError('Administrator account has already been claimed', 409, 'ADMIN_ALREADY_CLAIMED');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const normalizedEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;
    const passwordHash = await hashPassword(parsed.data.password);

    return this.db.transaction(
      (tx) => {
        if (this.hasInitialAdminLockOrUser(tx)) {
          throw new AuthError(
            'Administrator account has already been claimed',
            409,
            'ADMIN_ALREADY_CLAIMED'
          );
        }

        const duplicateUsername = tx
          .select({ id: users.id })
          .from(users)
          .where(eq(users.username, normalizedUsername))
          .get();

        if (duplicateUsername) {
          throw new AuthError('Username is already taken', 409, 'USERNAME_TAKEN');
        }

        if (normalizedEmail) {
          const duplicateEmail = tx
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

        tx.insert(users)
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

        tx.insert(settings)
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

        tx.insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: id,
            action: 'auth.admin_claimed',
            targetType: 'user',
            targetId: id,
            metadataJson: JSON.stringify({ username: normalizedUsername }),
          })
          .run();

        const created = tx.select().from(users).where(eq(users.id, id)).get();
        if (!created) {
          throw new AuthError('Failed to retrieve created administrator', 500, 'INTERNAL_ERROR');
        }
        return toPublicUser(created);
      },
      { behavior: 'immediate' }
    );
  }

  async registerStudent(input: unknown): Promise<PublicUser> {
    const parsed = registerSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid registration data', 400, 'VALIDATION_ERROR');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const normalizedEmail = parsed.data.email ? parsed.data.email.toLowerCase() : null;

    const existingUser = this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.username, normalizedUsername))
      .get();

    if (existingUser) {
      throw new AuthError('Username is already registered', 409, 'USERNAME_TAKEN');
    }

    if (normalizedEmail) {
      const existingEmail = this.db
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
      const univ = this.db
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
    this.db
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

    this.recordAudit(id, 'auth.register', 'user', id, {
      username: normalizedUsername,
      studyYear: parsed.data.studyYear,
    });

    const created = this.db.select().from(users).where(eq(users.id, id)).get();
    if (!created) {
      throw new AuthError('User creation failed', 500, 'INTERNAL_ERROR');
    }
    return toPublicUser(created);
  }

  async login(
    input: unknown,
    meta?: { userAgent?: string | null; ipAddress?: string | null }
  ): Promise<{ user: PublicUser; token: string; expiresAt: string }> {
    const parsed = loginSchema.safeParse(input);
    if (!parsed.success) {
      throw new AuthError(parsed.error.issues[0]?.message ?? 'Invalid login credentials', 400, 'VALIDATION_ERROR');
    }

    const normalizedUsername = parsed.data.username.toLowerCase();
    const user = this.db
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

    const session = this.createSession(user.id, meta);
    this.recordAudit(user.id, 'auth.login', 'session', session.sessionId, {});

    return {
      user: toPublicUser(user),
      token: session.rawToken,
      expiresAt: session.expiresAt,
    };
  }

  pruneExpiredSessions(nowIso = new Date().toISOString()): number {
    const result = this.db.delete(sessions).where(lte(sessions.expiresAt, nowIso)).run();
    this.lastSessionPruneAtMs = Date.now();
    return result.changes;
  }

  private pruneExpiredSessionsIfDue(nowMs = Date.now()): void {
    if (nowMs - this.lastSessionPruneAtMs >= SESSION_PRUNE_INTERVAL_MS) {
      this.pruneExpiredSessions(new Date(nowMs).toISOString());
    }
  }

  createSession(
    userId: string,
    meta?: { userAgent?: string | null; ipAddress?: string | null },
    ttlMs = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000
  ): { sessionId: string; rawToken: string; expiresAt: string } {
    this.pruneExpiredSessionsIfDue();

    const rawToken = crypto.randomBytes(32).toString('base64url');
    const tokenHash = hashSessionToken(rawToken);
    const sessionId = `ses-${crypto.randomUUID()}`;
    const expiresAt = new Date(Date.now() + ttlMs).toISOString();

    this.db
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

  authenticateSessionToken(rawToken: string | undefined | null): PublicUser | null {
    if (!rawToken || rawToken.length < 16) {
      return null;
    }

    this.pruneExpiredSessionsIfDue();

    const tokenHash = hashSessionToken(rawToken);
    const nowIso = new Date().toISOString();

    const row = this.db
      .select({
        session: sessions,
        user: users,
      })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(eq(sessions.tokenHash, tokenHash))
      .get();

    if (!row) {
      return null;
    }

    if (row.session.expiresAt <= nowIso) {
      this.db.delete(sessions).where(eq(sessions.id, row.session.id)).run();
      return null;
    }

    if (!row.user.isActive) {
      return null;
    }

    this.db
      .update(sessions)
      .set({ lastSeenAt: nowIso })
      .where(eq(sessions.id, row.session.id))
      .run();

    return toPublicUser(row.user);
  }

  revokeSessionToken(rawToken: string | undefined | null): void {
    if (!rawToken) return;
    const tokenHash = hashSessionToken(rawToken);
    this.db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
  }

  updateProfile(userId: string, input: unknown): PublicUser {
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
        const duplicateEmail = this.db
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
        const univ = this.db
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

    this.db.update(users).set(updates).where(eq(users.id, userId)).run();
    const updated = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!updated) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }
    return toPublicUser(updated);
  }

  exportUserData(userId: string): Record<string, unknown> {
    const user = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!user) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }

    const nowIso = new Date().toISOString();
    const userSessions = this.db
      .select({
        id: sessions.id,
        createdAt: sessions.createdAt,
        lastSeenAt: sessions.lastSeenAt,
        expiresAt: sessions.expiresAt,
      })
      .from(sessions)
      .where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, nowIso)))
      .all();

    this.recordAudit(userId, 'account.export', 'user', userId, {});

    return {
      exportedAt: nowIso,
      platform: 'Pharma-Helper',
      profile: toPublicUser(user),
      activeSessions: userSessions,
    };
  }

  deleteUserAccount(userId: string): void {
    const user = this.db.select().from(users).where(eq(users.id, userId)).get();
    if (!user) {
      throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
    }

    if (user.role === 'admin') {
      const adminCountRow = this.db
        .select({ count: sql<number>`count(*)` })
        .from(users)
        .where(eq(users.role, 'admin'))
        .get();
      if ((adminCountRow?.count ?? 0) <= 1) {
        throw new AuthError(
          'Cannot delete the only administrator account',
          409,
          'LAST_ADMIN_PROTECTED'
        );
      }
    }

    this.recordAudit(null, 'account.deleted', 'user', userId, { username: user.username });
    this.db.delete(users).where(eq(users.id, userId)).run();
  }

  listUsersForAdmin(): PublicUser[] {
    return this.db
      .select()
      .from(users)
      .orderBy(desc(users.createdAt))
      .all()
      .map(toPublicUser);
  }

  assignUserRole(actorId: string, targetUserId: string, nextRole: UserRole): PublicUser {
    if (actorId === targetUserId && nextRole !== 'admin') {
      throw new AuthError('Administrators cannot demote themselves', 400, 'SELF_DEMOTION_FORBIDDEN');
    }

    return this.db.transaction(
      (tx) => {
        const target = tx.select().from(users).where(eq(users.id, targetUserId)).get();
        if (!target) {
          throw new AuthError('User not found', 404, 'USER_NOT_FOUND');
        }

        if (target.role === nextRole) {
          return toPublicUser(target);
        }

        tx.update(users)
          .set({ role: nextRole, updatedAt: new Date().toISOString() })
          .where(eq(users.id, targetUserId))
          .run();

        // Invalidate all active sessions for the target user on role change
        // so privilege elevations or revocations require fresh authentication.
        const revoked = tx.delete(sessions).where(eq(sessions.userId, targetUserId)).run();

        tx.insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'admin.role_assigned',
            targetType: 'user',
            targetId: targetUserId,
            metadataJson: JSON.stringify({
              previousRole: target.role,
              newRole: nextRole,
              sessionsRevoked: revoked.changes,
            }),
          })
          .run();

        const updated = tx.select().from(users).where(eq(users.id, targetUserId)).get()!;
        return toPublicUser(updated);
      },
      { behavior: 'immediate' }
    );
  }

  listAuditLogs(limit = 50): Array<{
    id: string;
    actorUserId: string | null;
    action: string;
    targetType: string;
    targetId: string | null;
    metadataJson: string;
    createdAt: string;
  }> {
    return this.db
      .select()
      .from(auditLog)
      .orderBy(desc(auditLog.createdAt))
      .limit(limit)
      .all();
  }

  recordAudit(
    actorUserId: string | null,
    action: string,
    targetType: string,
    targetId: string | null,
    metadata: Record<string, unknown>
  ): void {
    this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId,
        action,
        targetType,
        targetId,
        metadataJson: JSON.stringify(metadata),
      })
      .run();
  }
}
