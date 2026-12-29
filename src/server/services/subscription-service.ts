import crypto from 'node:crypto';
import { and, desc, eq, like, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { withDbRetry, type DatabaseConnection } from '../db/client';
import { auditLog, subscriptionRequests, users } from '../db/schema';
import {
  computeUserQuota,
  type ComputedQuotaStatus,
  type UserPlan,
} from './auth-service';
import { sendProActivatedEmail } from './mailer';

export const CONTACT_CHANNELS = ['telegram', 'email', 'phone', 'other'] as const;
export type SubscriptionContactChannel = (typeof CONTACT_CHANNELS)[number];

export const SUBSCRIPTION_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type SubscriptionRequestStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export const REQUESTED_DURATIONS = ['1m', '3m', 'semester', 'year', 'custom'] as const;
export type RequestedDuration = (typeof REQUESTED_DURATIONS)[number];

export const createSubscriptionRequestSchema = z.object({
  contactChannel: z.enum(CONTACT_CHANNELS).default('telegram'),
  contactHandle: z
    .string()
    .trim()
    .min(2, 'Veuillez indiquer votre contact (Telegram, e-mail ou téléphone).')
    .max(160, 'Le contact est trop long.'),
  requestedDuration: z.enum(REQUESTED_DURATIONS).optional().nullable(),
  message: z.string().trim().max(1000, 'Le message est trop long.').optional().nullable(),
});

export const approveSubscriptionSchema = z.object({
  durationDays: z
    .number()
    .int()
    .min(1)
    .max(3650)
    .nullable(),
  adminNote: z.string().trim().max(500).optional().nullable(),
});

export const rejectSubscriptionSchema = z.object({
  adminNote: z.string().trim().max(500).optional().nullable(),
});

export const directUserPlanSchema = z.object({
  planTier: z.enum(['free', 'pro']),
  durationDays: z.number().int().min(1).max(3650).nullable().optional(),
  proNotes: z.string().trim().max(500).optional().nullable(),
});

export class SubscriptionError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'SUBSCRIPTION_ERROR'
  ) {
    super(message);
  }
}

const REF_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function generateReferenceCode(): string {
  let code = '';
  for (let i = 0; i < 4; i += 1) {
    code += REF_CODE_ALPHABET[crypto.randomInt(0, REF_CODE_ALPHABET.length)];
  }
  return `PH-${code}`;
}

export function computeExtendedProExpiry(
  currentExpiresAt: string | null | undefined,
  durationDays: number | null,
  now: Date = new Date()
): string | null {
  if (durationDays === null) {
    return null;
  }
  const existingMs = currentExpiresAt ? Date.parse(currentExpiresAt) : Number.NaN;
  const baseMs = Number.isFinite(existingMs) && existingMs > now.getTime()
    ? existingMs
    : now.getTime();
  return new Date(baseMs + durationDays * 24 * 60 * 60 * 1000).toISOString();
}

const schemaReadyByConn = new WeakMap<DatabaseConnection, Promise<void>>();

/**
 * Ensures `users.plan_tier`, `users.pro_expires_at`, `users.pro_activated_at`,
 * `users.pro_notes`, and `subscription_requests` exist idempotently on both
 * local SQLite and remote Turso (including Vercel cold starts).
 */
export function ensureSubscriptionSchema(conn: DatabaseConnection): Promise<void> {
  const existing = schemaReadyByConn.get(conn);
  if (existing) {
    return existing;
  }

  const initPromise = (async () => {
    const userCols = await conn.queryAll<{ name?: string }>('PRAGMA table_info("users")');
    const colNames = new Set(userCols.map((c) => String(c.name ?? '').toLowerCase()));

    const additions: Array<[string, string]> = [
      [
        'plan_tier',
        'ALTER TABLE "users" ADD COLUMN "plan_tier" text NOT NULL DEFAULT \'free\' CHECK ("plan_tier" IN (\'free\', \'pro\'))',
      ],
      ['pro_expires_at', 'ALTER TABLE "users" ADD COLUMN "pro_expires_at" text'],
      ['pro_activated_at', 'ALTER TABLE "users" ADD COLUMN "pro_activated_at" text'],
      ['pro_notes', 'ALTER TABLE "users" ADD COLUMN "pro_notes" text'],
    ];

    let addedPlanTier = false;
    for (const [colName, ddl] of additions) {
      if (!colNames.has(colName)) {
        try {
          await conn.execute(ddl);
          if (colName === 'plan_tier') {
            addedPlanTier = true;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err ?? '');
          if (!/duplicate column name/i.test(msg)) {
            throw err;
          }
        }
      }
    }

    if (addedPlanTier) {
      await conn.execute(
        'UPDATE "users" SET "plan_tier" = \'pro\' WHERE "plan" = \'pro\' AND "plan_tier" = \'free\''
      );
    }

    await conn.execute(`
      CREATE TABLE IF NOT EXISTS "subscription_requests" (
        "id" text PRIMARY KEY NOT NULL,
        "reference_code" text NOT NULL UNIQUE,
        "user_id" text NOT NULL,
        "contact_channel" text NOT NULL CHECK ("contact_channel" IN ('telegram', 'email', 'phone', 'other')),
        "contact_handle" text NOT NULL,
        "requested_duration" text,
        "message" text,
        "status" text NOT NULL DEFAULT 'pending' CHECK ("status" IN ('pending', 'approved', 'rejected', 'cancelled')),
        "admin_note" text,
        "reviewed_by" text,
        "reviewed_at" text,
        "created_at" text NOT NULL,
        "updated_at" text NOT NULL,
        FOREIGN KEY ("user_id") REFERENCES "users"("id") ON UPDATE no action ON DELETE cascade
      )
    `);

    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_subscription_requests_user_status" ON "subscription_requests" ("user_id", "status")'
    );
    await conn.execute(
      'CREATE INDEX IF NOT EXISTS "idx_subscription_requests_status_created" ON "subscription_requests" ("status", "created_at" DESC)'
    );
  })().catch((err) => {
    schemaReadyByConn.delete(conn);
    throw err;
  });

  schemaReadyByConn.set(conn, initPromise);
  return initPromise;
}

export interface SubscriptionRequestDTO {
  id: string;
  referenceCode: string;
  userId: string;
  contactChannel: SubscriptionContactChannel;
  contactHandle: string;
  requestedDuration: string | null;
  message: string | null;
  status: SubscriptionRequestStatus;
  adminNote: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminSubscriptionRequestDTO extends SubscriptionRequestDTO {
  username: string;
  email: string | null;
  fullName: string;
  planTier: UserPlan;
  proExpiresAt: string | null;
}

export interface SubscriptionStatusDTO extends ComputedQuotaStatus {
  pendingRequest: SubscriptionRequestDTO | null;
  latestRequest: SubscriptionRequestDTO | null;
}

export interface AdminUserPlanItemDTO {
  id: string;
  username: string;
  email: string | null;
  fullName: string;
  role: string;
  planTier: UserPlan;
  isPro: boolean;
  proExpiresAt: string | null;
  proActivatedAt: string | null;
  proNotes: string | null;
  createdAt: string;
}

function toRequestDTO(row: typeof subscriptionRequests.$inferSelect): SubscriptionRequestDTO {
  return {
    id: row.id,
    referenceCode: row.referenceCode,
    userId: row.userId,
    contactChannel: row.contactChannel as SubscriptionContactChannel,
    contactHandle: row.contactHandle,
    requestedDuration: row.requestedDuration ?? null,
    message: row.message ?? null,
    status: row.status as SubscriptionRequestStatus,
    adminNote: row.adminNote ?? null,
    reviewedBy: row.reviewedBy ?? null,
    reviewedAt: row.reviewedAt ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class SubscriptionService {
  constructor(
    private readonly conn: DatabaseConnection,
    private readonly nowProvider: () => Date = () => new Date()
  ) {}

  async getUserStatus(userId: string): Promise<SubscriptionStatusDTO> {
    await ensureSubscriptionSchema(this.conn);
    const now = this.nowProvider();

    const userRow = await withDbRetry(() =>
      this.conn.db
        .select({
          id: users.id,
          role: users.role,
          plan: users.plan,
          planTier: users.planTier,
          proExpiresAt: users.proExpiresAt,
          proActivatedAt: users.proActivatedAt,
          dailyAiCount: users.dailyAiCount,
          dailyAiDate: users.dailyAiDate,
        })
        .from(users)
        .where(eq(users.id, userId))
        .get()
    );
    if (!userRow) {
      throw new SubscriptionError('User not found', 404, 'USER_NOT_FOUND');
    }

    const quota = computeUserQuota(userRow, now);

    const pendingRow = await withDbRetry(() =>
      this.conn.db
        .select()
        .from(subscriptionRequests)
        .where(
          and(
            eq(subscriptionRequests.userId, userId),
            eq(subscriptionRequests.status, 'pending')
          )
        )
        .orderBy(desc(subscriptionRequests.createdAt))
        .get()
    );

    const latestRow = pendingRow
      ? pendingRow
      : await withDbRetry(() =>
          this.conn.db
            .select()
            .from(subscriptionRequests)
            .where(eq(subscriptionRequests.userId, userId))
            .orderBy(desc(subscriptionRequests.createdAt))
            .get()
        );

    return {
      ...quota,
      pendingRequest: pendingRow ? toRequestDTO(pendingRow) : null,
      latestRequest: latestRow ? toRequestDTO(latestRow) : null,
    };
  }

  async createOrUpdatePendingRequest(
    userId: string,
    rawInput: unknown
  ): Promise<{ request: SubscriptionRequestDTO; updatedExisting: boolean }> {
    await ensureSubscriptionSchema(this.conn);
    const parsed = createSubscriptionRequestSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SubscriptionError(
        parsed.error.issues[0]?.message ?? 'Invalid subscription request data',
        400,
        'VALIDATION_ERROR'
      );
    }

    const nowIso = this.nowProvider().toISOString();
    const { contactChannel, contactHandle, requestedDuration, message } = parsed.data;
    const cleanedMessage = message && message.length > 0 ? message : null;

    // Prevent spamming multiple active pending requests for the same user
    const existingPending = await withDbRetry(() =>
      this.conn.db
        .select()
        .from(subscriptionRequests)
        .where(
          and(
            eq(subscriptionRequests.userId, userId),
            eq(subscriptionRequests.status, 'pending')
          )
        )
        .orderBy(desc(subscriptionRequests.createdAt))
        .get()
    );

    if (existingPending) {
      await withDbRetry(() =>
        this.conn.db
          .update(subscriptionRequests)
          .set({
            contactChannel,
            contactHandle,
            requestedDuration: requestedDuration ?? existingPending.requestedDuration ?? null,
            message: cleanedMessage,
            updatedAt: nowIso,
          })
          .where(
            and(
              eq(subscriptionRequests.id, existingPending.id),
              eq(subscriptionRequests.userId, userId)
            )
          )
          .run()
      );

      const refreshed = await withDbRetry(() =>
        this.conn.db
          .select()
          .from(subscriptionRequests)
          .where(eq(subscriptionRequests.id, existingPending.id))
          .get()
      );
      return {
        request: toRequestDTO(refreshed ?? { ...existingPending, updatedAt: nowIso }),
        updatedExisting: true,
      };
    }

    // Generate unique PH-XXXX reference code with retry on collision
    const id = `subreq-${crypto.randomUUID()}`;
    let created: typeof subscriptionRequests.$inferSelect | undefined;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const referenceCode = generateReferenceCode();
      try {
        await this.conn.db
          .insert(subscriptionRequests)
          .values({
            id,
            referenceCode,
            userId,
            contactChannel,
            contactHandle,
            requestedDuration: requestedDuration ?? null,
            message: cleanedMessage,
            status: 'pending',
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .run();

        created = await this.conn.db
          .select()
          .from(subscriptionRequests)
          .where(eq(subscriptionRequests.id, id))
          .get();
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err ?? '');
        if (/unique constraint|sqlite_constraint_unique/i.test(msg)) {
          continue;
        }
        throw err;
      }
    }

    if (!created) {
      throw new SubscriptionError(
        'Could not generate a unique reference code. Please retry.',
        500,
        'REFERENCE_CODE_COLLISION'
      );
    }

    return {
      request: toRequestDTO(created),
      updatedExisting: false,
    };
  }

  async listAdminRequests(
    statusFilter: 'all' | 'pending' | 'approved' | 'rejected' | 'cancelled' = 'all'
  ): Promise<AdminSubscriptionRequestDTO[]> {
    await ensureSubscriptionSchema(this.conn);
    const baseQuery = this.conn.db
      .select({
        req: subscriptionRequests,
        username: users.username,
        email: users.email,
        fullName: users.fullName,
        planTier: users.planTier,
        plan: users.plan,
        proExpiresAt: users.proExpiresAt,
      })
      .from(subscriptionRequests)
      .innerJoin(users, eq(subscriptionRequests.userId, users.id));

    const rows =
      statusFilter === 'all'
        ? await withDbRetry(() => baseQuery.orderBy(desc(subscriptionRequests.createdAt)).limit(200))
        : await withDbRetry(() =>
            baseQuery
              .where(eq(subscriptionRequests.status, statusFilter))
              .orderBy(desc(subscriptionRequests.createdAt))
              .limit(200)
          );

    return rows.map(({ req, username, email, fullName, planTier, plan, proExpiresAt }) => ({
      ...toRequestDTO(req),
      username,
      email: email ?? null,
      fullName,
      planTier: planTier === 'pro' || plan === 'pro' ? 'pro' : 'free',
      proExpiresAt: proExpiresAt ?? null,
    }));
  }

  async approveRequest(
    requestId: string,
    adminUserId: string,
    rawInput: unknown
  ): Promise<{
    request: AdminSubscriptionRequestDTO;
    emailSent: boolean;
    user: { id: string; planTier: UserPlan; proExpiresAt: string | null };
  }> {
    await ensureSubscriptionSchema(this.conn);
    const parsed = approveSubscriptionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SubscriptionError(
        parsed.error.issues[0]?.message ?? 'Invalid approval payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const now = this.nowProvider();
    const nowIso = now.toISOString();
    const adminNote = parsed.data.adminNote?.trim() || null;

    const txResult = await this.conn.runWriteTransaction(async (tx) => {
      const reqRow = await tx
        .select()
        .from(subscriptionRequests)
        .where(eq(subscriptionRequests.id, requestId))
        .get();
      if (!reqRow) {
        throw new SubscriptionError('Subscription request not found', 404, 'REQUEST_NOT_FOUND');
      }
      if (reqRow.status !== 'pending') {
        throw new SubscriptionError(
          `Request has already been ${reqRow.status}`,
          409,
          'REQUEST_ALREADY_REVIEWED'
        );
      }

      const targetUser = await tx
        .select()
        .from(users)
        .where(eq(users.id, reqRow.userId))
        .get();
      if (!targetUser) {
        throw new SubscriptionError('User not found', 404, 'USER_NOT_FOUND');
      }

      const newExpiry = computeExtendedProExpiry(
        targetUser.proExpiresAt,
        parsed.data.durationDays,
        now
      );
      const updatedNotes = adminNote ?? targetUser.proNotes ?? null;

      await tx
        .update(subscriptionRequests)
        .set({
          status: 'approved',
          adminNote,
          reviewedBy: adminUserId,
          reviewedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(subscriptionRequests.id, requestId))
        .run();

      await tx
        .update(users)
        .set({
          plan: 'pro',
          planTier: 'pro',
          proActivatedAt: nowIso,
          proExpiresAt: newExpiry,
          proNotes: updatedNotes,
          updatedAt: nowIso,
        })
        .where(eq(users.id, targetUser.id))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: adminUserId,
          action: 'subscription.request_approved',
          targetType: 'subscription_request',
          targetId: requestId,
          metadataJson: JSON.stringify({
            userId: targetUser.id,
            referenceCode: reqRow.referenceCode,
            durationDays: parsed.data.durationDays,
            proExpiresAt: newExpiry,
          }),
        })
        .run();

      const updatedReq = await tx
        .select()
        .from(subscriptionRequests)
        .where(eq(subscriptionRequests.id, requestId))
        .get();

      return {
        reqRow: updatedReq!,
        targetUser,
        newExpiry,
      };
    });

    let emailSent = false;
    if (txResult.targetUser.email) {
      try {
        const mailRes = await sendProActivatedEmail({
          to: txResult.targetUser.email,
          fullName: txResult.targetUser.fullName,
          referenceCode: txResult.reqRow.referenceCode,
          proExpiresAt: txResult.newExpiry,
          adminNote,
          locale: txResult.targetUser.preferredLocale === 'ar' ? 'ar' : 'fr',
        });
        emailSent = mailRes.sent;
        if (!mailRes.sent) {
          console.error('[subscription] Pro activation email not sent:', {
            requestId,
            skipped: Boolean(mailRes.skipped),
            error: mailRes.error ?? 'unknown',
          });
        }
      } catch (err) {
        console.error(
          '[subscription] Pro activation email error:',
          err instanceof Error ? err.message : String(err)
        );
      }
    }

    return {
      request: {
        ...toRequestDTO(txResult.reqRow),
        username: txResult.targetUser.username,
        email: txResult.targetUser.email ?? null,
        fullName: txResult.targetUser.fullName,
        planTier: 'pro',
        proExpiresAt: txResult.newExpiry,
      },
      emailSent,
      user: {
        id: txResult.targetUser.id,
        planTier: 'pro',
        proExpiresAt: txResult.newExpiry,
      },
    };
  }

  async rejectRequest(
    requestId: string,
    adminUserId: string,
    rawInput: unknown
  ): Promise<AdminSubscriptionRequestDTO> {
    await ensureSubscriptionSchema(this.conn);
    const parsed = rejectSubscriptionSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SubscriptionError(
        parsed.error.issues[0]?.message ?? 'Invalid rejection payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const nowIso = this.nowProvider().toISOString();
    const adminNote = parsed.data.adminNote?.trim() || null;

    return this.conn.runWriteTransaction(async (tx) => {
      const reqRow = await tx
        .select()
        .from(subscriptionRequests)
        .where(eq(subscriptionRequests.id, requestId))
        .get();
      if (!reqRow) {
        throw new SubscriptionError('Subscription request not found', 404, 'REQUEST_NOT_FOUND');
      }
      if (reqRow.status !== 'pending') {
        throw new SubscriptionError(
          `Request has already been ${reqRow.status}`,
          409,
          'REQUEST_ALREADY_REVIEWED'
        );
      }

      await tx
        .update(subscriptionRequests)
        .set({
          status: 'rejected',
          adminNote,
          reviewedBy: adminUserId,
          reviewedAt: nowIso,
          updatedAt: nowIso,
        })
        .where(eq(subscriptionRequests.id, requestId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: adminUserId,
          action: 'subscription.request_rejected',
          targetType: 'subscription_request',
          targetId: requestId,
          metadataJson: JSON.stringify({
            userId: reqRow.userId,
            referenceCode: reqRow.referenceCode,
          }),
        })
        .run();

      const targetUser = await tx
        .select({
          username: users.username,
          email: users.email,
          fullName: users.fullName,
          planTier: users.planTier,
          plan: users.plan,
          proExpiresAt: users.proExpiresAt,
        })
        .from(users)
        .where(eq(users.id, reqRow.userId))
        .get();

      const updatedReq = await tx
        .select()
        .from(subscriptionRequests)
        .where(eq(subscriptionRequests.id, requestId))
        .get();

      return {
        ...toRequestDTO(updatedReq!),
        username: targetUser?.username ?? 'unknown',
        email: targetUser?.email ?? null,
        fullName: targetUser?.fullName ?? 'Unknown',
        planTier: targetUser?.planTier === 'pro' || targetUser?.plan === 'pro' ? 'pro' : 'free',
        proExpiresAt: targetUser?.proExpiresAt ?? null,
      };
    });
  }

  async setUserPlanDirect(
    targetUserId: string,
    adminUserId: string,
    rawInput: unknown
  ): Promise<AdminUserPlanItemDTO> {
    await ensureSubscriptionSchema(this.conn);
    const parsed = directUserPlanSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new SubscriptionError(
        parsed.error.issues[0]?.message ?? 'Invalid plan payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    const now = this.nowProvider();
    const nowIso = now.toISOString();

    return this.conn.runWriteTransaction(async (tx) => {
      const targetUser = await tx
        .select()
        .from(users)
        .where(eq(users.id, targetUserId))
        .get();
      if (!targetUser) {
        throw new SubscriptionError('User not found', 404, 'USER_NOT_FOUND');
      }

      const isSettingPro = parsed.data.planTier === 'pro';
      const durationDays =
        parsed.data.durationDays === undefined ? null : parsed.data.durationDays;
      const newExpiry = isSettingPro
        ? durationDays === null
          ? null
          : computeExtendedProExpiry(null, durationDays, now)
        : null;
      const proActivatedAt = isSettingPro ? nowIso : null;
      const proNotes =
        parsed.data.proNotes !== undefined
          ? parsed.data.proNotes?.trim() || null
          : isSettingPro
            ? targetUser.proNotes ?? null
            : null;

      await tx
        .update(users)
        .set({
          plan: parsed.data.planTier,
          planTier: parsed.data.planTier,
          proActivatedAt,
          proExpiresAt: newExpiry,
          proNotes,
          updatedAt: nowIso,
        })
        .where(eq(users.id, targetUserId))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: adminUserId,
          action: 'subscription.user_plan_updated',
          targetType: 'user',
          targetId: targetUserId,
          metadataJson: JSON.stringify({
            planTier: parsed.data.planTier,
            durationDays,
            proExpiresAt: newExpiry,
          }),
        })
        .run();

      const updated = await tx
        .select()
        .from(users)
        .where(eq(users.id, targetUserId))
        .get();
      const quota = computeUserQuota(updated!, now);
      return {
        id: updated!.id,
        username: updated!.username,
        email: updated!.email ?? null,
        fullName: updated!.fullName,
        role: updated!.role,
        planTier: quota.rawPlanTier,
        isPro: quota.isPro,
        proExpiresAt: quota.proExpiresAt,
        proActivatedAt: quota.proActivatedAt,
        proNotes: updated!.proNotes ?? null,
        createdAt: updated!.createdAt,
      };
    });
  }

  async searchUsersForPlanAdmin(search: string): Promise<AdminUserPlanItemDTO[]> {
    await ensureSubscriptionSchema(this.conn);
    const now = this.nowProvider();
    const cleaned = search.trim().toLowerCase();

    const rows = cleaned
      ? await withDbRetry(() =>
          this.conn.db
            .select()
            .from(users)
            .where(
              or(
                like(sql`lower(${users.username})`, `%${cleaned}%`),
                like(sql`lower(coalesce(${users.email}, ''))`, `%${cleaned}%`),
                like(sql`lower(${users.fullName})`, `%${cleaned}%`)
              )
            )
            .orderBy(desc(users.createdAt))
            .limit(40)
        )
      : await withDbRetry(() =>
          this.conn.db.select().from(users).orderBy(desc(users.createdAt)).limit(40)
        );

    return rows.map((row) => {
      const quota = computeUserQuota(row, now);
      return {
        id: row.id,
        username: row.username,
        email: row.email ?? null,
        fullName: row.fullName,
        role: row.role,
        planTier: quota.rawPlanTier,
        isPro: quota.isPro,
        proExpiresAt: quota.proExpiresAt,
        proActivatedAt: quota.proActivatedAt,
        proNotes: row.proNotes ?? null,
        createdAt: row.createdAt,
      };
    });
  }
}
