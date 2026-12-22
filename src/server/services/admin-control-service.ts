import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { and, desc, eq, inArray, like, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { DatabaseConnection } from '../db/client';
import { AUTHORITATIVE_PLATFORM_PHASE } from '../config/platform';
import { getMigrationsDir } from '../db/migrate';
import { exportConnectionToSqliteFile } from '../db/snapshot-export';
import {
  auditLog,
  backupRecords,
  chapters,
  decks,
  documents,
  examSetItems,
  examSets,
  examTemplates,
  flashcards,
  fullBackupRecords,
  ingestionItems,
  ingestionJobs,
  modules,
  questionOptions,
  questions,
  reports,
  sources,
  universities,
  users,
} from '../db/schema';
import { detectDatabaseDriverConfig } from '../db/turso-adapter';
import { snapshotCoordinationMutex } from '../storage/snapshot-lock';
import { sanitizeMetadataJson } from './auth-service';
import { DurableJobService } from './durable-job-service';
import { SANITIZED_BACKUP_WARNING_LABEL } from './full-backup-service';

export type ReportEntityType = 'question' | 'document' | 'chapter';
export type ReportStatus = 'open' | 'in_review' | 'resolved' | 'dismissed';
export type ExportDatasetName =
  | 'curriculum'
  | 'questions'
  | 'exams'
  | 'flashcards_official'
  | 'reports'
  | 'audit_logs'
  | 'users_summary';

export const ALL_EXPORT_DATASETS: ExportDatasetName[] = [
  'curriculum',
  'questions',
  'exams',
  'flashcards_official',
  'reports',
  'audit_logs',
  'users_summary',
];

export class AdminControlError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'ADMIN_CONTROL_ERROR'
  ) {
    super(message);
  }
}

const createReportSchema = z.object({
  entityType: z.enum(['question', 'document', 'chapter']),
  entityId: z.string().trim().min(1, 'Target entity ID is required').max(120),
  reason: z.string().trim().min(3, 'Reason is required').max(120),
  details: z.string().trim().max(1500).default(''),
});

const updateReportSchema = z.object({
  status: z.enum(['open', 'in_review', 'resolved', 'dismissed']).optional(),
  handledBy: z.string().trim().max(120).nullable().optional(),
  resolutionNote: z.string().trim().max(1500).optional(),
  flagQuestion: z.boolean().optional(),
});

const createBackupSchema = z.object({
  note: z.string().trim().max(240).optional(),
});

const SAFE_BACKUP_FILENAME_RE = /^pharma-backup-[a-zA-Z0-9._-]+\.sqlite$/;

function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = typeof value === 'string' ? value : JSON.stringify(value);
  // Neutralize spreadsheet formula injection
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function rowsToCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const headerLine = headers.map(escapeCsvCell).join(',');
  const bodyLines = rows.map((row) => headers.map((h) => escapeCsvCell(row[h])).join(','));
  return [headerLine, ...bodyLines].join('\r\n');
}

export class AdminControlService {
  private readonly backupDir: string;
  private readonly fullBackupDir: string;
  private readonly nowProvider: () => Date;

  constructor(
    private readonly conn: DatabaseConnection,
    options?: { backupDir?: string; fullBackupDir?: string; nowProvider?: () => Date }
  ) {
    this.backupDir = path.resolve(
      options?.backupDir ??
        process.env.BACKUP_DIR ??
        path.resolve(process.cwd(), 'data', 'backups')
    );
    this.fullBackupDir = path.resolve(
      options?.fullBackupDir ??
        process.env.FULL_BACKUP_DIR ??
        path.resolve(process.cwd(), 'data', 'full-backups')
    );
    this.nowProvider = options?.nowProvider ?? (() => new Date());
  }

  private get db() {
    return this.conn.db;
  }

  // ============================================================================
  // 1. REPORT WORKFLOW (SUBMIT & TRIAGE/RESOLVE)
  // ============================================================================

  async createReport(reporterUserId: string, input: unknown) {
    const parsed = createReportSchema.safeParse(input);
    if (!parsed.success) {
      throw new AdminControlError(
        parsed.error.issues[0]?.message ?? 'Invalid report input',
        400,
        'VALIDATION_ERROR'
      );
    }

    const { entityType, entityId, reason, details } = parsed.data;
    if (entityType === 'question') {
      const q = await this.db
        .select({ id: questions.id })
        .from(questions)
        .where(eq(questions.id, entityId))
        .get();
      if (!q) throw new AdminControlError('Reported question not found', 404, 'TARGET_NOT_FOUND');
    } else if (entityType === 'document') {
      const d = await this.db
        .select({ id: documents.id })
        .from(documents)
        .where(eq(documents.id, entityId))
        .get();
      if (!d) throw new AdminControlError('Reported document not found', 404, 'TARGET_NOT_FOUND');
    } else {
      const c = await this.db
        .select({ id: chapters.id })
        .from(chapters)
        .where(eq(chapters.id, entityId))
        .get();
      if (!c) throw new AdminControlError('Reported chapter not found', 404, 'TARGET_NOT_FOUND');
    }

    const nowIso = this.nowProvider().toISOString();
    const id = `rep-${crypto.randomUUID()}`;

    await this.conn.runWriteTransaction(async (tx) => {
      await tx.insert(reports)
        .values({
          id,
          reporterUserId,
          entityType,
          entityId,
          reason,
          details,
          status: 'open',
          resolutionNote: '',
          createdAt: nowIso,
          updatedAt: nowIso,
        })
        .run();

      await tx.insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: reporterUserId,
          action: 'report.created',
          targetType: 'report',
          targetId: id,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({ entityType, entityId, reason })
          ),
        })
        .run();
    });

    return (await this.db.select().from(reports).where(eq(reports.id, id)).get())!;
  }

  async getOpenReportsCount(): Promise<number> {
    const row = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reports)
      .where(inArray(reports.status, ['open', 'in_review']))
      .get();
    return Number(row?.count ?? 0);
  }

  async listReportsForStaff(filters?: {
    entityType?: ReportEntityType | 'all';
    status?: ReportStatus | 'all';
    q?: string;
  }) {
    const conditions = [];
    if (filters?.entityType && filters.entityType !== 'all') {
      conditions.push(eq(reports.entityType, filters.entityType));
    }
    if (filters?.status && filters.status !== 'all') {
      conditions.push(eq(reports.status, filters.status));
    }
    const q = filters?.q?.trim().toLowerCase() ?? '';
    if (q) {
      const pat = `%${q}%`;
      conditions.push(
        or(
          like(sql`lower(${reports.reason})`, pat),
          like(sql`lower(${reports.details})`, pat),
          like(sql`lower(${reports.resolutionNote})`, pat),
          like(sql`lower(${reports.entityId})`, pat)
        )!
      );
    }

    const base = this.db.select().from(reports);
    const rows = await (conditions.length > 0 ? base.where(and(...conditions)) : base)
      .orderBy(desc(reports.createdAt))
      .all();

    const userMap = new Map<
      string,
      { id: string; username: string; fullName: string; role: string }
    >();
    const allStaffUsers: Array<{ id: string; username: string; fullName: string; role: string }> = [];
    for (const u of await this.db
      .select({
        id: users.id,
        username: users.username,
        fullName: users.fullName,
        role: users.role,
        isActive: users.isActive,
      })
      .from(users)
      .where(ne(users.id, 'pool_sans_corrige'))
      .all()) {
      userMap.set(u.id, { id: u.id, username: u.username, fullName: u.fullName, role: u.role });
      if ((u.role === 'admin' || u.role === 'moderator') && u.isActive) {
        allStaffUsers.push({ id: u.id, username: u.username, fullName: u.fullName, role: u.role });
      }
    }

    const questionIds = rows.filter((r) => r.entityType === 'question').map((r) => r.entityId);
    const docIds = rows.filter((r) => r.entityType === 'document').map((r) => r.entityId);
    const chapIds = rows.filter((r) => r.entityType === 'chapter').map((r) => r.entityId);

    const questionMap = new Map<
      string,
      {
        id: string;
        stem: string;
        questionType: string;
        status: string;
        moduleCode: string;
        chapterTitleFr: string | null;
        chapterTitleAr: string | null;
      }
    >();
    if (questionIds.length > 0) {
      const qRows = await this.db
        .select({
          id: questions.id,
          stem: questions.stem,
          questionType: questions.questionType,
          status: questions.status,
          moduleCode: modules.code,
          chapterTitleFr: chapters.titleFr,
          chapterTitleAr: chapters.titleAr,
        })
        .from(questions)
        .innerJoin(modules, eq(questions.moduleId, modules.id))
        .leftJoin(chapters, eq(questions.chapterId, chapters.id))
        .where(inArray(questions.id, questionIds))
        .all();
      for (const qr of qRows) {
        questionMap.set(qr.id, qr);
      }
    }

    const docMap = new Map<
      string,
      {
        id: string;
        title: string;
        status: string;
        language: string;
        licenseStatus: string;
        pageCount: number;
        sourceName: string | null;
      }
    >();
    if (docIds.length > 0) {
      const dRows = await this.db
        .select({
          id: documents.id,
          title: documents.title,
          status: documents.status,
          language: documents.language,
          licenseStatus: documents.licenseStatus,
          pageCount: documents.pageCount,
          sourceName: sources.name,
        })
        .from(documents)
        .leftJoin(sources, eq(documents.sourceId, sources.id))
        .where(inArray(documents.id, docIds))
        .all();
      for (const dr of dRows) {
        docMap.set(dr.id, dr);
      }
    }

    const chapMap = new Map<
      string,
      { id: string; slug: string; titleFr: string; titleAr: string; moduleCode: string }
    >();
    if (chapIds.length > 0) {
      const cRows = await this.db
        .select({
          id: chapters.id,
          slug: chapters.slug,
          titleFr: chapters.titleFr,
          titleAr: chapters.titleAr,
          moduleCode: modules.code,
        })
        .from(chapters)
        .innerJoin(modules, eq(chapters.moduleId, modules.id))
        .where(inArray(chapters.id, chapIds))
        .all();
      for (const cr of cRows) {
        chapMap.set(cr.id, cr);
      }
    }

    const statusCountsRows = await this.db
      .select({ status: reports.status, count: sql<number>`count(*)` })
      .from(reports)
      .groupBy(reports.status)
      .all();

    const counts = { open: 0, in_review: 0, resolved: 0, dismissed: 0, total: 0 };
    for (const r of statusCountsRows) {
      const c = Number(r.count ?? 0);
      if (r.status in counts) {
        counts[r.status as ReportStatus] = c;
      }
      counts.total += c;
    }

    return {
      reports: rows.map((r) => {
        const reporter = userMap.get(r.reporterUserId) ?? null;
        const handler = r.handledBy ? (userMap.get(r.handledBy) ?? null) : null;
        const targetPreview =
          r.entityType === 'question'
            ? (questionMap.get(r.entityId) ?? null)
            : r.entityType === 'document'
              ? (docMap.get(r.entityId) ?? null)
              : (chapMap.get(r.entityId) ?? null);

        return {
          id: r.id,
          entityType: r.entityType as ReportEntityType,
          entityId: r.entityId,
          reason: r.reason,
          details: r.details,
          status: r.status as ReportStatus,
          handledBy: r.handledBy,
          resolutionNote: r.resolutionNote,
          resolvedAt: r.resolvedAt,
          createdAt: r.createdAt,
          updatedAt: r.updatedAt,
          reporter: reporter
            ? { id: reporter.id, username: reporter.username, fullName: reporter.fullName }
            : null,
          handler: handler
            ? {
                id: handler.id,
                username: handler.username,
                fullName: handler.fullName,
                role: handler.role,
              }
            : null,
          targetPreview,
        };
      }),
      counts,
      staffAssignees: allStaffUsers,
    };
  }

  async updateReport(actorId: string, reportId: string, input: unknown) {
    const parsed = updateReportSchema.safeParse(input);
    if (!parsed.success) {
      throw new AdminControlError(
        parsed.error.issues[0]?.message ?? 'Invalid report update',
        400,
        'VALIDATION_ERROR'
      );
    }

    const nowIso = this.nowProvider().toISOString();

    return this.conn.runWriteTransaction(async (tx) => {
      const existing = await tx.select().from(reports).where(eq(reports.id, reportId)).get();
      if (!existing) {
        throw new AdminControlError('Report not found', 404, 'REPORT_NOT_FOUND');
      }

      let nextHandledBy = existing.handledBy;
      if (parsed.data.handledBy !== undefined) {
        if (parsed.data.handledBy === null || parsed.data.handledBy === '') {
          nextHandledBy = null;
        } else {
          const assignee = await tx
            .select({ id: users.id, role: users.role, isActive: users.isActive })
            .from(users)
            .where(eq(users.id, parsed.data.handledBy))
            .get();
          if (!assignee || !assignee.isActive || !['moderator', 'admin'].includes(assignee.role)) {
            throw new AdminControlError(
              'Assignee must be an active moderator or administrator',
              400,
              'INVALID_ASSIGNEE'
            );
          }
          nextHandledBy = assignee.id;
        }
      }

      const nextStatus = (parsed.data.status ?? existing.status) as ReportStatus;
      const nextResolutionNote =
        parsed.data.resolutionNote !== undefined
          ? parsed.data.resolutionNote
          : existing.resolutionNote;
      const nextResolvedAt =
        nextStatus === 'resolved' || nextStatus === 'dismissed'
          ? existing.resolvedAt ?? nowIso
          : null;

      await tx.update(reports)
        .set({
          status: nextStatus,
          handledBy: nextHandledBy,
          resolutionNote: nextResolutionNote,
          resolvedAt: nextResolvedAt,
          updatedAt: nowIso,
        })
        .where(eq(reports.id, reportId))
        .run();

      let questionFlagged = false;
      if (parsed.data.flagQuestion && existing.entityType === 'question') {
        const targetQ = await tx
          .select({ id: questions.id, status: questions.status })
          .from(questions)
          .where(eq(questions.id, existing.entityId))
          .get();
        if (targetQ && targetQ.status !== 'retired' && targetQ.status !== 'flagged') {
          await tx.update(questions)
            .set({ status: 'flagged', updatedAt: nowIso })
            .where(eq(questions.id, targetQ.id))
            .run();
          questionFlagged = true;
          await tx.insert(auditLog)
            .values({
              id: `aud-${crypto.randomUUID()}`,
              actorUserId: actorId,
              action: 'question.flagged_from_report',
              targetType: 'question',
              targetId: targetQ.id,
              metadataJson: sanitizeMetadataJson(
                JSON.stringify({
                  reportId,
                  previousStatus: targetQ.status,
                  newStatus: 'flagged',
                })
              ),
            })
            .run();
        }
      }

      const auditAction =
        nextStatus === 'resolved'
          ? 'report.resolved'
          : nextStatus === 'dismissed'
            ? 'report.dismissed'
            : 'report.updated';

      await tx.insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: auditAction,
          targetType: 'report',
          targetId: reportId,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              entityType: existing.entityType,
              entityId: existing.entityId,
              previousStatus: existing.status,
              newStatus: nextStatus,
              previousHandledBy: existing.handledBy,
              newHandledBy: nextHandledBy,
              resolutionNote: nextResolutionNote,
              questionFlagged,
            })
          ),
        })
        .run();

      return (await tx.select().from(reports).where(eq(reports.id, reportId)).get())!;
    });
  }

  // ============================================================================
  // 2. CONTENT GOVERNANCE OVERVIEW
  // ============================================================================

  async getContentGovernanceSummary() {
    const qRows = await this.db
      .select({ status: questions.status, questionType: questions.questionType })
      .from(questions)
      .all();

    const questionsByStatus = {
      draft: 0,
      in_review: 0,
      published: 0,
      flagged: 0,
      retired: 0,
      total: qRows.length,
      qcsCount: 0,
      qcmCount: 0,
      qrocCount: 0,
    };
    for (const q of qRows) {
      if (q.status in questionsByStatus) {
        questionsByStatus[q.status as 'draft' | 'in_review' | 'published' | 'flagged' | 'retired'] += 1;
      }
      if (q.questionType === 'QCS') questionsByStatus.qcsCount += 1;
      if (q.questionType === 'QCM') questionsByStatus.qcmCount += 1;
      if (q.questionType === 'QROC') questionsByStatus.qrocCount += 1;
    }

    const reportRows = await this.db.select({ status: reports.status }).from(reports).all();
    let openReports = 0;
    let inReviewReports = 0;
    for (const r of reportRows) {
      if (r.status === 'open') openReports += 1;
      if (r.status === 'in_review') inReviewReports += 1;
    }

    const pendingIngRow = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(ingestionItems)
      .where(eq(ingestionItems.reviewStatus, 'pending'))
      .get();

    const sourceRows = await this.db.select().from(sources).all();
    const docRows = await this.db
      .select({
        id: documents.id,
        title: documents.title,
        language: documents.language,
        pageCount: documents.pageCount,
        licenseStatus: documents.licenseStatus,
        status: documents.status,
        createdAt: documents.createdAt,
        sourceName: sources.name,
        sourceType: sources.sourceType,
        moduleCode: modules.code,
      })
      .from(documents)
      .leftJoin(sources, eq(documents.sourceId, sources.id))
      .leftJoin(modules, eq(documents.moduleId, modules.id))
      .orderBy(desc(documents.createdAt))
      .all();

    const docsByStatus: Record<string, number> = {
      pending: 0,
      reviewed: 0,
      published: 0,
      archived: 0,
    };
    const docsByLicense: Record<string, number> = {
      unknown: 0,
      public_domain: 0,
      cc_by: 0,
      university_authorized: 0,
      restricted: 0,
    };
    for (const d of docRows) {
      docsByStatus[d.status] = (docsByStatus[d.status] ?? 0) + 1;
      docsByLicense[d.licenseStatus] = (docsByLicense[d.licenseStatus] ?? 0) + 1;
    }

    const deckRows = await this.db
      .select({
        id: decks.id,
        titleFr: decks.titleFr,
        titleAr: decks.titleAr,
        isOfficial: decks.isOfficial,
        isPublic: decks.isPublic,
        moduleCode: modules.code,
        updatedAt: decks.updatedAt,
      })
      .from(decks)
      .leftJoin(modules, eq(decks.moduleId, modules.id))
      .all();

    const cardsByDeck = new Map<string, number>();
    for (const c of await this.db
      .select({ deckId: flashcards.deckId, count: sql<number>`count(*)` })
      .from(flashcards)
      .groupBy(flashcards.deckId)
      .all()) {
      cardsByDeck.set(c.deckId, Number(c.count ?? 0));
    }

    let officialDecksCount = 0;
    let personalDecksCount = 0;
    let officialFlashcardsCount = 0;
    let personalFlashcardsCount = 0;
    const officialDecksList: Array<{
      id: string;
      titleFr: string;
      titleAr: string;
      moduleCode: string | null;
      cardCount: number;
      updatedAt: string;
    }> = [];

    for (const d of deckRows) {
      const count = cardsByDeck.get(d.id) ?? 0;
      if (d.isOfficial) {
        officialDecksCount += 1;
        officialFlashcardsCount += count;
        officialDecksList.push({
          id: d.id,
          titleFr: d.titleFr,
          titleAr: d.titleAr,
          moduleCode: d.moduleCode ?? null,
          cardCount: count,
          updatedAt: d.updatedAt,
        });
      } else {
        personalDecksCount += 1;
        personalFlashcardsCount += count;
      }
    }

    const examSetRows = await this.db.select({ isPublished: examSets.isPublished }).from(examSets).all();
    const examTplRows = await this.db
      .select({ isPublished: examTemplates.isPublished })
      .from(examTemplates)
      .all();

    return {
      questionsByStatus,
      pendingModeration: {
        inReviewQuestions: questionsByStatus.in_review,
        flaggedQuestions: questionsByStatus.flagged,
        openReports,
        inReviewReports,
        pendingIngestionItems: Number(pendingIngRow?.count ?? 0),
      },
      documentsAndProvenance: {
        totalDocuments: docRows.length,
        totalSources: sourceRows.length,
        approvedSources: sourceRows.filter((s) => s.isApproved).length,
        byStatus: docsByStatus,
        byLicense: docsByLicense,
        recentDocuments: docRows.slice(0, 20),
      },
      contentSeparation: {
        officialDecksCount,
        officialFlashcardsCount,
        personalDecksCount,
        personalFlashcardsCount,
      },
      exams: {
        publishedExamSets: examSetRows.filter((e) => e.isPublished).length,
        draftExamSets: examSetRows.filter((e) => !e.isPublished).length,
        publishedTemplates: examTplRows.filter((t) => t.isPublished).length,
        draftTemplates: examTplRows.filter((t) => !t.isPublished).length,
      },
      officialDecks: officialDecksList,
    };
  }

  // ============================================================================
  // 3. SAFE SQLITE ONLINE BACKUPS & STRUCTURED EXPORTS
  // ============================================================================

  private resolveSafeBackupPath(filename: string): string {
    if (!SAFE_BACKUP_FILENAME_RE.test(filename)) {
      throw new AdminControlError('Invalid backup filename', 400, 'INVALID_BACKUP_FILENAME');
    }
    const baseDir = path.resolve(this.backupDir);
    const resolved = path.resolve(baseDir, filename);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new AdminControlError('Invalid backup path', 400, 'INVALID_BACKUP_PATH');
    }
    return resolved;
  }

  async createVerifiedBackup(actorId: string, input?: unknown) {
    const parsed = createBackupSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new AdminControlError(
        parsed.error.issues[0]?.message ?? 'Invalid backup note',
        400,
        'VALIDATION_ERROR'
      );
    }

    fs.mkdirSync(this.backupDir, { recursive: true });

    const now = this.nowProvider();
    const nowIso = now.toISOString();
    const stamp = nowIso.replace(/[:.]/g, '-');
    const id = `bkp-${crypto.randomUUID()}`;
    const filename = `pharma-backup-${stamp}-${id.slice(-6)}.sqlite`;
    const destPath = this.resolveSafeBackupPath(filename);

    let checkpointMode =
      this.conn.mode === 'local-sqlite' && this.conn.path !== ':memory:' ? 'PASSIVE' : 'NONE';
    await snapshotCoordinationMutex.runExclusive(async () => {
      if (checkpointMode === 'PASSIVE') {
        try {
          await this.conn.execute('PRAGMA wal_checkpoint(PASSIVE)');
        } catch {
          checkpointMode = 'NONE';
        }
      }

      // Export a transactionally consistent snapshot into a standalone local SQLite file
      await exportConnectionToSqliteFile(this.conn, destPath);
    });

    let integrityOk = false;
    let foreignKeysOk = false;
    let tablesCount = 0;

    try {
      const backupDb = new Database(destPath);
      try {
        backupDb.pragma('foreign_keys = OFF');
        const hasSessions = backupDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'")
          .get();
        if (hasSessions) {
          backupDb.prepare('DELETE FROM sessions').run();
        }
        const hasUsers = backupDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
          .get();
        if (hasUsers) {
          backupDb.prepare("UPDATE users SET password_hash = '[REDACTED]'").run();
        }
        const hasSettings = backupDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'")
          .get();
        if (hasSettings) {
          backupDb
            .prepare(
              "UPDATE settings SET value_json = '{\"redacted\":true}' WHERE lower(key) LIKE '%secret%' OR lower(key) LIKE '%token%' OR lower(key) LIKE '%password%'"
            )
            .run();
        }
        // Collapse backup journal mode into a single self-contained file
        backupDb.pragma('wal_checkpoint(TRUNCATE)');
        backupDb.pragma('journal_mode = DELETE');

        backupDb.pragma('foreign_keys = ON');
        const integrityRows = backupDb.pragma('integrity_check') as Array<{
          integrity_check?: string;
        }>;
        integrityOk =
          integrityRows.length === 1 && integrityRows[0]?.integrity_check === 'ok';

        const fkViolations = backupDb.pragma('foreign_key_check') as Array<unknown>;
        foreignKeysOk = fkViolations.length === 0;

        const tblCountRow = backupDb
          .prepare(
            "SELECT count(*) AS cnt FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
          )
          .get() as { cnt: number };
        tablesCount = Number(tblCountRow?.cnt ?? 0);
      } finally {
        backupDb.close();
      }

      if (!integrityOk || !foreignKeysOk) {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
        throw new AdminControlError(
          'Backup integrity verification failed',
          500,
          'BACKUP_INTEGRITY_FAILED'
        );
      }

      const fileBuffer = fs.readFileSync(destPath);
      const sizeBytes = fileBuffer.byteLength;
      const sha256Hash = crypto.createHash('sha256').update(fileBuffer).digest('hex');

      await this.conn.runWriteTransaction(async (tx) => {
        await tx.insert(backupRecords)
          .values({
            id,
            filename,
            sizeBytes,
            sha256Hash,
            integrityOk: true,
            foreignKeysOk: true,
            walCheckpointMode: checkpointMode,
            tablesCount,
            note: parsed.data.note ?? '',
            createdBy: actorId,
            createdAt: nowIso,
          })
          .run();

        await tx.insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'admin.backup_created',
            targetType: 'backup',
            targetId: id,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                filename,
                sizeBytes,
                sha256Hash,
                integrityOk: true,
                foreignKeysOk: true,
                tablesCount,
              })
            ),
          })
          .run();
      });

      return {
        id,
        backupType: 'sanitized' as const,
        isSanitized: true,
        suitableForFullRestore: false,
        warningLabel: SANITIZED_BACKUP_WARNING_LABEL,
        filename,
        sizeBytes,
        sha256Hash,
        integrityOk: true,
        foreignKeysOk: true,
        walCheckpointMode: checkpointMode,
        tablesCount,
        note: parsed.data.note ?? '',
        createdBy: actorId,
        createdAt: nowIso,
        filePresent: true,
      };
    } catch (err) {
      if (err instanceof AdminControlError) {
        throw err;
      }
      if (fs.existsSync(destPath)) {
        try {
          fs.unlinkSync(destPath);
        } catch {
          // ignore cleanup failure
        }
      }
      throw new AdminControlError(
        err instanceof Error ? err.message : 'Backup creation failed',
        500,
        'BACKUP_FAILED'
      );
    }
  }

  async listBackups() {
    const rows = await this.db
      .select({
        id: backupRecords.id,
        filename: backupRecords.filename,
        sizeBytes: backupRecords.sizeBytes,
        sha256Hash: backupRecords.sha256Hash,
        integrityOk: backupRecords.integrityOk,
        foreignKeysOk: backupRecords.foreignKeysOk,
        walCheckpointMode: backupRecords.walCheckpointMode,
        tablesCount: backupRecords.tablesCount,
        note: backupRecords.note,
        createdBy: backupRecords.createdBy,
        createdAt: backupRecords.createdAt,
        creatorUsername: users.username,
        creatorFullName: users.fullName,
      })
      .from(backupRecords)
      .leftJoin(users, eq(backupRecords.createdBy, users.id))
      .orderBy(desc(backupRecords.createdAt))
      .all();

    return rows.map((row) => {
      let filePresent = false;
      try {
        const resolved = this.resolveSafeBackupPath(row.filename);
        filePresent = fs.existsSync(resolved);
      } catch {
        filePresent = false;
      }
      return {
        id: row.id,
        backupType: 'sanitized' as const,
        isSanitized: true,
        suitableForFullRestore: false,
        warningLabel: SANITIZED_BACKUP_WARNING_LABEL,
        filename: row.filename,
        sizeBytes: row.sizeBytes,
        sha256Hash: row.sha256Hash,
        integrityOk: Boolean(row.integrityOk),
        foreignKeysOk: Boolean(row.foreignKeysOk),
        walCheckpointMode: row.walCheckpointMode,
        tablesCount: row.tablesCount,
        note: row.note,
        createdBy: row.createdBy,
        creatorUsername: row.creatorUsername ?? null,
        creatorFullName: row.creatorFullName ?? null,
        createdAt: row.createdAt,
        filePresent,
      };
    });
  }

  async getBackupDownload(actorId: string, backupId: string) {
    const record = await this.db
      .select()
      .from(backupRecords)
      .where(eq(backupRecords.id, backupId))
      .get();
    if (!record) {
      throw new AdminControlError('Backup record not found', 404, 'BACKUP_NOT_FOUND');
    }
    if (!record.integrityOk) {
      throw new AdminControlError('Backup failed integrity verification', 409, 'BACKUP_INVALID');
    }
    const absPath = this.resolveSafeBackupPath(record.filename);
    if (!fs.existsSync(absPath)) {
      throw new AdminControlError('Backup file is missing on disk', 404, 'BACKUP_FILE_MISSING');
    }

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'admin.backup_downloaded',
        targetType: 'backup',
        targetId: record.id,
        metadataJson: sanitizeMetadataJson(
          JSON.stringify({ filename: record.filename, sha256Hash: record.sha256Hash })
        ),
      })
      .run();

    return {
      id: record.id,
      filename: record.filename,
      absPath,
      sizeBytes: record.sizeBytes,
      sha256Hash: record.sha256Hash,
    };
  }

  async exportPlatformData(
    actorId: string,
    options: { datasets?: string[]; format?: 'json' | 'csv' }
  ): Promise<{
    contentType: string;
    filename: string;
    body: string;
    datasetsExported: ExportDatasetName[];
  }> {
    const format = options.format === 'csv' ? 'csv' : 'json';
    const rawDatasets = options.datasets?.length ? options.datasets : ['all'];
    const selected = new Set<ExportDatasetName>();

    for (const ds of rawDatasets) {
      if (ds === 'all') {
        for (const d of ALL_EXPORT_DATASETS) selected.add(d);
      } else if ((ALL_EXPORT_DATASETS as string[]).includes(ds)) {
        selected.add(ds as ExportDatasetName);
      } else {
        throw new AdminControlError(`Unsupported export dataset: ${ds}`, 400, 'INVALID_DATASET');
      }
    }

    const datasetsExported = Array.from(selected);
    const nowIso = this.nowProvider().toISOString();
    const records: Record<string, unknown> = {};

    if (selected.has('curriculum')) {
      records.curriculum = {
        universities: await this.db
          .select({
            id: universities.id,
            code: universities.code,
            nameFr: universities.nameFr,
            nameAr: universities.nameAr,
            city: universities.city,
            isActive: universities.isActive,
          })
          .from(universities)
          .all(),
        modules: await this.db.select().from(modules).all(),
        chapters: await this.db.select().from(chapters).all(),
      };
    }

    if (selected.has('questions')) {
      records.questions = {
        questions: await this.db.select().from(questions).all(),
        options: await this.db.select().from(questionOptions).all(),
      };
    }

    if (selected.has('exams')) {
      records.exams = {
        examSets: await this.db.select().from(examSets).all(),
        examSetItems: await this.db.select().from(examSetItems).all(),
        examTemplates: await this.db.select().from(examTemplates).all(),
      };
    }

    if (selected.has('flashcards_official')) {
      const officialDecks = await this.db
        .select()
        .from(decks)
        .where(eq(decks.isOfficial, true))
        .all();
      const officialDeckIds = officialDecks.map((d) => d.id);
      const officialCards =
        officialDeckIds.length > 0
          ? await this.db
              .select()
              .from(flashcards)
              .where(inArray(flashcards.deckId, officialDeckIds))
              .all()
          : [];
      records.flashcards_official = {
        decks: officialDecks,
        flashcards: officialCards,
      };
    }

    if (selected.has('reports')) {
      records.reports = await this.db.select().from(reports).all();
    }

    if (selected.has('audit_logs')) {
      records.audit_logs = (
        await this.db
          .select()
          .from(auditLog)
          .orderBy(desc(auditLog.createdAt))
          .all()
      ).map((r) => ({
        ...r,
        metadataJson: sanitizeMetadataJson(r.metadataJson),
      }));
    }

    if (selected.has('users_summary')) {
      // Strictly exclude passwordHash, email, session tokens, and private credentials
      records.users_summary = await this.db
        .select({
          id: users.id,
          username: users.username,
          fullName: users.fullName,
          role: users.role,
          studyYear: users.studyYear,
          universityId: users.universityId,
          preferredLocale: users.preferredLocale,
          preferredTheme: users.preferredTheme,
          preferredTimezone: users.preferredTimezone,
          isActive: users.isActive,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .where(ne(users.id, 'pool_sans_corrige'))
        .all();
    }

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'admin.data_exported',
        targetType: 'export',
        targetId: datasetsExported.join(','),
        metadataJson: sanitizeMetadataJson(
          JSON.stringify({ format, datasets: datasetsExported })
        ),
      })
      .run();

    const stamp = nowIso.slice(0, 19).replace(/[:T]/g, '-');

    if (format === 'json') {
      const payload = {
        platform: 'Pharma-Helper',
        schemaVersion: 'phase-5',
        exportedAt: nowIso,
        format: 'json',
        datasets: datasetsExported,
        sanitized: true,
        records,
      };
      return {
        contentType: 'application/json; charset=utf-8',
        filename: `pharma-helper-export-${stamp}.json`,
        body: JSON.stringify(payload, null, 2),
        datasetsExported,
      };
    }

    // CSV format: flatten selected datasets cleanly with explicit FK IDs
    const flatRows: Array<Record<string, unknown>> = [];
    if (selected.has('curriculum')) {
      const cur = records.curriculum as {
        modules: Array<typeof modules.$inferSelect>;
        chapters: Array<typeof chapters.$inferSelect>;
      };
      for (const m of cur.modules) {
        flatRows.push({
          dataset: 'module',
          id: m.id,
          parentId: m.universityId ?? '',
          codeOrType: m.officialCode ? `${m.code} (${m.officialCode})` : m.code,
          status: `${m.verificationStatus}:${m.isActive ? 'active' : 'inactive'}`,
          titleOrSummary: m.officialName || m.titleFr || m.titleAr,
          secondaryText: m.titleAr || m.titleFr,
          foreignKeys: `year=${m.studyYear};sem=${m.semester};coef=${m.documentedCoefficient ?? ''};demo=${Boolean(m.isDemoSeed)};source=${m.sourceReference};verifiedAt=${m.verifiedAt ?? ''}`,
          createdAt: m.createdAt,
        });
      }
      for (const c of cur.chapters) {
        flatRows.push({
          dataset: c.parentChapterId ? 'subchapter' : 'chapter',
          id: c.id,
          parentId: c.parentChapterId ?? c.moduleId,
          codeOrType: c.officialCode ? `${c.slug} (${c.officialCode})` : c.slug,
          status: `${c.verificationStatus}:${c.isActive ? 'active' : 'inactive'}`,
          titleOrSummary: c.titleFr || c.titleAr,
          secondaryText: c.titleAr || c.titleFr,
          foreignKeys: `moduleId=${c.moduleId};parentChapterId=${c.parentChapterId ?? ''};source=${c.sourceReference};verifiedAt=${c.verifiedAt ?? ''}`,
          createdAt: c.createdAt,
        });
      }
    }
    if (selected.has('questions')) {
      const qData = records.questions as {
        questions: Array<typeof questions.$inferSelect>;
      };
      for (const q of qData.questions) {
        flatRows.push({
          dataset: 'question',
          id: q.id,
          parentId: q.moduleId,
          codeOrType: `${q.questionType}:${q.scoringMode}`,
          status: q.status,
          titleOrSummary: q.stem,
          secondaryText: q.explanation,
          foreignKeys: `moduleId=${q.moduleId};chapterId=${q.chapterId ?? ''};sourceDocId=${q.sourceDocumentId ?? ''}`,
          createdAt: q.createdAt,
        });
      }
    }
    if (selected.has('exams')) {
      const eData = records.exams as {
        examSets: Array<typeof examSets.$inferSelect>;
        examTemplates: Array<typeof examTemplates.$inferSelect>;
      };
      for (const s of eData.examSets) {
        flatRows.push({
          dataset: 'exam_set',
          id: s.id,
          parentId: s.moduleId,
          codeOrType: `fixed:${s.scoringMode}`,
          status: s.isPublished ? 'published' : 'draft',
          titleOrSummary: s.titleFr,
          secondaryText: s.titleAr,
          foreignKeys: `moduleId=${s.moduleId};chapterId=${s.chapterId ?? ''}`,
          createdAt: s.createdAt,
        });
      }
      for (const tpl of eData.examTemplates) {
        flatRows.push({
          dataset: 'exam_template',
          id: tpl.id,
          parentId: tpl.moduleId,
          codeOrType: `template:${tpl.scoringMode}`,
          status: tpl.isPublished ? 'published' : 'draft',
          titleOrSummary: tpl.titleFr,
          secondaryText: tpl.titleAr,
          foreignKeys: `moduleId=${tpl.moduleId};chapterId=${tpl.chapterId ?? ''}`,
          createdAt: tpl.createdAt,
        });
      }
    }
    if (selected.has('flashcards_official')) {
      const fData = records.flashcards_official as {
        decks: Array<typeof decks.$inferSelect>;
        flashcards: Array<typeof flashcards.$inferSelect>;
      };
      for (const d of fData.decks) {
        flatRows.push({
          dataset: 'official_deck',
          id: d.id,
          parentId: d.moduleId ?? '',
          codeOrType: 'official_deck',
          status: d.isPublic ? 'public' : 'private',
          titleOrSummary: d.titleFr,
          secondaryText: d.titleAr,
          foreignKeys: `moduleId=${d.moduleId ?? ''};chapterId=${d.chapterId ?? ''}`,
          createdAt: d.createdAt,
        });
      }
      for (const c of fData.flashcards) {
        flatRows.push({
          dataset: 'official_flashcard',
          id: c.id,
          parentId: c.deckId,
          codeOrType: c.language,
          status: 'official',
          titleOrSummary: c.frontText,
          secondaryText: c.backText,
          foreignKeys: `deckId=${c.deckId};moduleId=${c.moduleId ?? ''};sourceQuestionId=${c.sourceQuestionId ?? ''}`,
          createdAt: c.createdAt,
        });
      }
    }
    if (selected.has('reports')) {
      for (const r of records.reports as Array<typeof reports.$inferSelect>) {
        flatRows.push({
          dataset: 'report',
          id: r.id,
          parentId: r.entityId,
          codeOrType: r.entityType,
          status: r.status,
          titleOrSummary: r.reason,
          secondaryText: r.resolutionNote || r.details,
          foreignKeys: `reporterUserId=${r.reporterUserId};handledBy=${r.handledBy ?? ''}`,
          createdAt: r.createdAt,
        });
      }
    }
    if (selected.has('audit_logs')) {
      for (const l of records.audit_logs as Array<typeof auditLog.$inferSelect>) {
        flatRows.push({
          dataset: 'audit_log',
          id: l.id,
          parentId: l.targetId ?? '',
          codeOrType: l.action,
          status: l.targetType,
          titleOrSummary: l.metadataJson,
          secondaryText: '',
          foreignKeys: `actorUserId=${l.actorUserId ?? ''}`,
          createdAt: l.createdAt,
        });
      }
    }
    if (selected.has('users_summary')) {
      for (const u of records.users_summary as Array<Record<string, unknown>>) {
        flatRows.push({
          dataset: 'user_summary',
          id: u.id,
          parentId: u.universityId ?? '',
          codeOrType: u.role,
          status: u.isActive ? 'active' : 'inactive',
          titleOrSummary: u.username,
          secondaryText: u.fullName,
          foreignKeys: `studyYear=${u.studyYear};universityId=${u.universityId ?? ''}`,
          createdAt: u.createdAt,
        });
      }
    }

    const csv = rowsToCsv(
      [
        'dataset',
        'id',
        'parentId',
        'codeOrType',
        'status',
        'titleOrSummary',
        'secondaryText',
        'foreignKeys',
        'createdAt',
      ],
      flatRows
    );

    return {
      contentType: 'text/csv; charset=utf-8',
      filename: `pharma-helper-export-${stamp}.csv`,
      body: '\uFEFF' + csv,
      datasetsExported,
    };
  }

  // ============================================================================
  // 4. SYSTEM HEALTH DIAGNOSTICS (NO SECRETS OR SENSITIVE PATHS)
  // ============================================================================

  private async readScalarPragma<T = unknown>(pragmaSql: string, fallback: T): Promise<T> {
    try {
      const row = await this.conn.queryGet<Record<string, unknown>>(pragmaSql);
      if (!row) return fallback;
      const firstVal = Object.values(row)[0];
      return (firstVal === undefined || firstVal === null ? fallback : firstVal) as T;
    } catch {
      return fallback;
    }
  }

  async getSystemHealth() {
    const dbConfig = this.conn.config ?? detectDatabaseDriverConfig();
    const connectivity = await this.conn.verifyConnectivity();
    const walMode = String(await this.readScalarPragma('PRAGMA journal_mode', 'unknown'));
    const synchronous = Number(await this.readScalarPragma('PRAGMA synchronous', -1));
    const foreignKeysEnabled =
      Number(await this.readScalarPragma('PRAGMA foreign_keys', 0)) === 1;
    const busyTimeoutMs = Number(await this.readScalarPragma('PRAGMA busy_timeout', 0));

    let dbSizeBytes: number | null = null;
    if (
      this.conn.mode === 'local-sqlite' &&
      this.conn.path !== ':memory:' &&
      fs.existsSync(this.conn.path)
    ) {
      dbSizeBytes = fs.statSync(this.conn.path).size;
    }

    const appliedRows = await this.conn.queryAll<{ name: string; applied_at: string }>(
      'SELECT name, applied_at FROM _migrations ORDER BY name ASC'
    );

    const migDir = getMigrationsDir();
    const availableFiles = fs.existsSync(migDir)
      ? fs.readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort()
      : [];
    const appliedSet = new Set(appliedRows.map((r) => r.name));
    const pendingMigrations = availableFiles.filter((f) => !appliedSet.has(f));

    const backupRows = await this.listBackups();
    let totalBackupBytes = 0;
    let verifiedBackupsCount = 0;
    for (const b of backupRows) {
      totalBackupBytes += b.sizeBytes;
      if (b.integrityOk && b.filePresent) verifiedBackupsCount += 1;
    }

    let backupStorageWritable = false;
    try {
      fs.mkdirSync(this.backupDir, { recursive: true });
      fs.accessSync(this.backupDir, fs.constants.W_OK);
      backupStorageWritable = true;
    } catch {
      backupStorageWritable = false;
    }

    let fullBackupStorageWritable = false;
    try {
      fs.mkdirSync(this.fullBackupDir, { recursive: true });
      fs.accessSync(this.fullBackupDir, fs.constants.W_OK);
      fullBackupStorageWritable = true;
    } catch {
      fullBackupStorageWritable = false;
    }

    const fullBackupRows = await this.db
      .select({
        sizeBytes: fullBackupRecords.sizeBytes,
        integrityOk: fullBackupRecords.integrityOk,
      })
      .from(fullBackupRecords)
      .all();
    const fullBackupsCount = fullBackupRows.length;
    const totalFullBackupBytes = fullBackupRows.reduce((acc, r) => acc + r.sizeBytes, 0);

    const failedJobs = await this.db
      .select({
        id: ingestionJobs.id,
        stage: ingestionJobs.stage,
        status: ingestionJobs.status,
        summaryJson: ingestionJobs.summaryJson,
        createdAt: ingestionJobs.createdAt,
        completedAt: ingestionJobs.completedAt,
      })
      .from(ingestionJobs)
      .where(eq(ingestionJobs.status, 'failed'))
      .orderBy(desc(ingestionJobs.createdAt))
      .limit(10)
      .all();

    const qInReview = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(questions)
      .where(eq(questions.status, 'in_review'))
      .get();
    const qFlagged = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(questions)
      .where(eq(questions.status, 'flagged'))
      .get();
    const repOpen = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reports)
      .where(eq(reports.status, 'open'))
      .get();
    const repInReview = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(reports)
      .where(eq(reports.status, 'in_review'))
      .get();
    const ingPending = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(ingestionItems)
      .where(eq(ingestionItems.reviewStatus, 'pending'))
      .get();
    const draftExams = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(examSets)
      .where(eq(examSets.isPublished, false))
      .get();
    const activeAdmins = await this.db
      .select({ count: sql<number>`count(*)` })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.isActive, true)))
      .get();

    const pendingReview = {
      inReviewQuestions: Number(qInReview?.count ?? 0),
      flaggedQuestions: Number(qFlagged?.count ?? 0),
      openReports: Number(repOpen?.count ?? 0),
      inReviewReports: Number(repInReview?.count ?? 0),
      pendingIngestionItems: Number(ingPending?.count ?? 0),
      unpublishedExamSets: Number(draftExams?.count ?? 0),
    };

    const warnings: Array<{ code: string; severity: 'warning' | 'info'; detail: string }> = [];
    if (!connectivity.ok) {
      warnings.push({
        code: 'DATABASE_CONNECTIVITY_FAILED',
        severity: 'warning',
        detail: connectivity.error || 'Database connectivity probe failed.',
      });
    }
    if (
      this.conn.mode === 'local-sqlite' &&
      this.conn.path !== ':memory:' &&
      walMode.toLowerCase() !== 'wal'
    ) {
      warnings.push({
        code: 'WAL_MODE_INACTIVE',
        severity: 'warning',
        detail: `SQLite journal_mode is "${walMode}" instead of "wal".`,
      });
    }
    if (!foreignKeysEnabled) {
      warnings.push({
        code: 'FOREIGN_KEYS_DISABLED',
        severity: 'warning',
        detail: 'SQLite PRAGMA foreign_keys is disabled.',
      });
    }
    if (pendingMigrations.length > 0) {
      warnings.push({
        code: 'PENDING_MIGRATIONS',
        severity: 'warning',
        detail: `${pendingMigrations.length} SQL migration(s) have not been applied.`,
      });
    }
    if (failedJobs.length > 0) {
      warnings.push({
        code: 'FAILED_INGESTION_JOBS',
        severity: 'warning',
        detail: `${failedJobs.length} failed ingestion job(s) recorded.`,
      });
    }
    if (pendingReview.openReports > 0) {
      warnings.push({
        code: 'OPEN_REPORTS',
        severity: 'info',
        detail: `${pendingReview.openReports} student report(s) awaiting triage.`,
      });
    }
    if (verifiedBackupsCount === 0) {
      warnings.push({
        code: 'NO_VERIFIED_BACKUP',
        severity: 'info',
        detail: 'No verified database backup has been created yet.',
      });
    }
    if (Number(activeAdmins?.count ?? 0) <= 1) {
      warnings.push({
        code: 'SINGLE_ACTIVE_ADMIN',
        severity: 'info',
        detail: 'Only one active administrator account exists (protected from self-demotion/deactivation).',
      });
    }

    const mem = process.memoryUsage();
    const nowIso = this.nowProvider().toISOString();
    const durableJobs = await new DurableJobService(this.conn, {
      nowProvider: this.nowProvider,
    }).getJobsHealthSummary();

    const tursoConfigured = dbConfig.provider === 'turso';
    const tursoVerified = this.conn.isRemote && connectivity.ok;
    const sanitizedTarget =
      dbConfig.provider === 'turso' ? dbConfig.sanitizedTarget : 'local-sqlite';

    return {
      status:
        !connectivity.ok || pendingMigrations.length > 0 || !foreignKeysEnabled
          ? 'degraded'
          : 'ok',
      phase: AUTHORITATIVE_PLATFORM_PHASE,
      timestamp: nowIso,
      database: {
        provider: dbConfig.provider,
        driver: this.conn.driver,
        mode: dbConfig.mode,
        target: sanitizedTarget,
        inMemory: this.conn.path === ':memory:',
        walMode,
        synchronous,
        foreignKeysEnabled,
        busyTimeoutMs,
        sizeBytes: dbSizeBytes,
        connectivity: {
          ok: connectivity.ok,
          latencyMs: connectivity.latencyMs,
          error: connectivity.error ?? null,
        },
      },
      migrations: {
        appliedCount: appliedRows.length,
        availableCount: availableFiles.length,
        pendingCount: pendingMigrations.length,
        upToDate: pendingMigrations.length === 0,
        applied: appliedRows.map((r) => ({ name: r.name, appliedAt: r.applied_at })),
        pending: pendingMigrations,
      },
      storage: {
        activeProvider: dbConfig.provider,
        driverMode: dbConfig.mode,
        tursoConfigured,
        tursoVerified,
        backupStorageWritable,
        backupsCount: backupRows.length,
        verifiedBackupsCount,
        totalBackupBytes,
        fullBackupStorageWritable,
        fullBackupsCount,
        totalFullBackupBytes,
      },
      application: {
        uptimeSeconds: Math.floor(process.uptime()),
        nodeVersion: process.version,
        memoryRssMb: Math.round((mem.rss / (1024 * 1024)) * 10) / 10,
        aiEnabled: Boolean(process.env.GEMINI_API_KEY?.trim()),
      },
      durableJobs,
      pendingReview,
      failedIngestionJobs: failedJobs.map((j) => {
        let parsedSummary: Record<string, unknown> = {};
        try {
          parsedSummary = JSON.parse(sanitizeMetadataJson(j.summaryJson)) as Record<string, unknown>;
        } catch {
          parsedSummary = {};
        }
        return {
          id: j.id,
          stage: j.stage,
          status: j.status,
          summary: parsedSummary,
          createdAt: j.createdAt,
          completedAt: j.completedAt,
        };
      }),
      warnings,
    };
  }
}
