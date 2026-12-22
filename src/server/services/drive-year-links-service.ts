import crypto from 'node:crypto';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { DatabaseConnection } from '../db/client';
import { auditLog, driveYearLinks } from '../db/schema';
import {
  isAllowedGoogleRedirectHost,
  isValidStudyYear,
  STUDY_YEARS,
  validateGoogleDriveFolderUrl,
  type DriveLinkTestStatus,
  type StudyYearNumber,
} from '../../lib/driveYearLinks';

export class DriveYearLinkError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'DRIVE_YEAR_LINK_ERROR'
  ) {
    super(message);
  }
}

export interface StudentDriveYearLinkItem {
  studyYear: StudyYearNumber;
  isAvailable: boolean;
  folderUrl: string | null;
  noteFr: string;
  noteAr: string;
  status: 'enabled' | 'disabled' | 'unconfigured';
}

export interface AdminDriveYearLinkItem {
  studyYear: StudyYearNumber;
  folderUrl: string | null;
  isEnabled: boolean;
  noteFr: string;
  noteAr: string;
  lastTestedAt: string | null;
  lastTestStatus: DriveLinkTestStatus;
  lastTestHttpStatus: number | null;
  updatedBy: string | null;
  updatedAt: string;
}

export interface DriveLinkDiagnosticResult {
  studyYear: StudyYearNumber;
  status: DriveLinkTestStatus;
  httpStatus: number | null;
  redirectHost: string | null;
  testedAt: string;
  isDiagnosticOnly: true;
  savedRecordUpdated: boolean;
}

const updateDriveYearLinkSchema = z.object({
  folderUrl: z.string().trim().max(512).nullable().optional(),
  isEnabled: z.boolean().optional(),
  noteFr: z.string().trim().max(240).optional(),
  noteAr: z.string().trim().max(240).optional(),
});

const testDriveYearLinkSchema = z
  .object({
    folderUrl: z.string().trim().max(512).nullable().optional(),
  })
  .optional();

export type DriveProbeFetch = (
  input: string | URL | Request,
  init?: RequestInit
) => Promise<Response>;

const PROBE_TIMEOUT_MS = 5000;

export class DriveYearLinksService {
  constructor(
    private readonly conn: DatabaseConnection,
    private readonly nowProvider: () => Date = () => new Date(),
    private readonly probeFetch: DriveProbeFetch = fetch
  ) {}

  async ensureSixYearRows(): Promise<void> {
    const nowIso = this.nowProvider().toISOString();
    await this.conn.runWriteTransaction(async (tx) => {
      for (const year of STUDY_YEARS) {
        await tx
          .insert(driveYearLinks)
          .values({
            studyYear: year,
            folderUrl: null,
            isEnabled: false,
            noteFr: '',
            noteAr: '',
            lastTestStatus: 'untested',
            createdAt: nowIso,
            updatedAt: nowIso,
          })
          .onConflictDoNothing()
          .run();
      }
    });
  }

  private async listRawRows() {
    await this.ensureSixYearRows();
    return this.conn.db
      .select()
      .from(driveYearLinks)
      .orderBy(asc(driveYearLinks.studyYear))
      .all();
  }

  async listForStudent(): Promise<StudentDriveYearLinkItem[]> {
    const rows = await this.listRawRows();
    return rows.map((row) => {
      const studyYear = row.studyYear as StudyYearNumber;
      const validation = row.folderUrl ? validateGoogleDriveFolderUrl(row.folderUrl) : null;
      const hasValidUrl = Boolean(validation?.valid && validation.normalizedUrl);
      const isAvailable = Boolean(row.isEnabled && hasValidUrl);

      let status: StudentDriveYearLinkItem['status'] = 'unconfigured';
      if (hasValidUrl) {
        status = row.isEnabled ? 'enabled' : 'disabled';
      }

      return {
        studyYear,
        isAvailable,
        // Never expose disabled or unvalidated folder URLs to students.
        folderUrl: isAvailable ? validation!.normalizedUrl : null,
        noteFr: row.noteFr,
        noteAr: row.noteAr,
        status,
      };
    });
  }

  async listForAdmin(): Promise<AdminDriveYearLinkItem[]> {
    const rows = await this.listRawRows();
    return rows.map((row) => this.toAdminItem(row));
  }

  private toAdminItem(row: typeof driveYearLinks.$inferSelect): AdminDriveYearLinkItem {
    return {
      studyYear: row.studyYear as StudyYearNumber,
      folderUrl: row.folderUrl ?? null,
      isEnabled: Boolean(row.isEnabled),
      noteFr: row.noteFr,
      noteAr: row.noteAr,
      lastTestedAt: row.lastTestedAt ?? null,
      lastTestStatus: (row.lastTestStatus as DriveLinkTestStatus) ?? 'untested',
      lastTestHttpStatus: row.lastTestHttpStatus ?? null,
      updatedBy: row.updatedBy ?? null,
      updatedAt: row.updatedAt,
    };
  }

  async updateYearLink(
    actorUserId: string,
    studyYear: number,
    input: unknown
  ): Promise<AdminDriveYearLinkItem> {
    if (!isValidStudyYear(studyYear)) {
      throw new DriveYearLinkError('Study year must be an integer between 1 and 6', 400, 'INVALID_YEAR');
    }

    const parsed = updateDriveYearLinkSchema.safeParse(input);
    if (!parsed.success) {
      throw new DriveYearLinkError(
        parsed.error.issues[0]?.message ?? 'Invalid Google Drive folder configuration payload',
        400,
        'VALIDATION_ERROR'
      );
    }

    await this.ensureSixYearRows();

    const nowIso = this.nowProvider().toISOString();

    return this.conn.runWriteTransaction(async (tx) => {
      const existing = await tx
        .select()
        .from(driveYearLinks)
        .where(eq(driveYearLinks.studyYear, studyYear))
        .get();

      if (!existing) {
        throw new DriveYearLinkError('Year configuration record not found', 404, 'NOT_FOUND');
      }

      let nextFolderUrl = existing.folderUrl ?? null;
      let urlChanged = false;

      if (parsed.data.folderUrl !== undefined) {
        const trimmed = parsed.data.folderUrl ? parsed.data.folderUrl.trim() : '';
        if (!trimmed) {
          nextFolderUrl = null;
        } else {
          const check = validateGoogleDriveFolderUrl(trimmed);
          if (!check.valid || !check.normalizedUrl) {
            throw new DriveYearLinkError(
              'URL must be a valid https://drive.google.com/drive/folders/... folder link',
              400,
              check.errorCode ?? 'INVALID_DRIVE_FOLDER_URL'
            );
          }
          nextFolderUrl = check.normalizedUrl;
        }
        urlChanged = nextFolderUrl !== (existing.folderUrl ?? null);
      }

      const nextEnabled =
        parsed.data.isEnabled !== undefined ? parsed.data.isEnabled : Boolean(existing.isEnabled);

      if (nextEnabled && !nextFolderUrl) {
        throw new DriveYearLinkError(
          'A valid Google Drive folder URL is required before enabling this academic year',
          400,
          'FOLDER_URL_REQUIRED'
        );
      }

      const nextNoteFr = parsed.data.noteFr !== undefined ? parsed.data.noteFr : existing.noteFr;
      const nextNoteAr = parsed.data.noteAr !== undefined ? parsed.data.noteAr : existing.noteAr;

      await tx
        .update(driveYearLinks)
        .set({
          folderUrl: nextFolderUrl,
          isEnabled: nextEnabled,
          noteFr: nextNoteFr,
          noteAr: nextNoteAr,
          ...(urlChanged || nextFolderUrl === null
            ? {
                lastTestedAt: null,
                lastTestStatus: 'untested',
                lastTestHttpStatus: null,
              }
            : {}),
          updatedBy: actorUserId,
          updatedAt: nowIso,
        })
        .where(eq(driveYearLinks.studyYear, studyYear))
        .run();

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'admin.drive_year_link_updated',
          targetType: 'drive_year_link',
          targetId: String(studyYear),
          metadataJson: JSON.stringify({
            studyYear,
            isEnabled: nextEnabled,
            hasFolderUrl: Boolean(nextFolderUrl),
            urlChanged,
          }),
          createdAt: nowIso,
        })
        .run();

      const updated = await tx
        .select()
        .from(driveYearLinks)
        .where(eq(driveYearLinks.studyYear, studyYear))
        .get();

      if (!updated) {
        throw new DriveYearLinkError('Failed to load updated year configuration', 500, 'INTERNAL_ERROR');
      }
      return this.toAdminItem(updated);
    });
  }

  private async runDiagnosticProbe(
    normalizedUrl: string
  ): Promise<{
    status: DriveLinkTestStatus;
    httpStatus: number | null;
    redirectHost: string | null;
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);

    try {
      const attemptRequest = async (url: string, method: 'HEAD' | 'GET') => {
        return this.probeFetch(url, {
          method,
          redirect: 'manual',
          signal: controller.signal,
          headers: {
            Accept: 'text/html',
            'User-Agent': 'PharmaHelper-DriveShortcutCheck/1.0',
          },
        });
      };

      let res = await attemptRequest(normalizedUrl, 'HEAD');
      if (res.status === 405) {
        res = await attemptRequest(normalizedUrl, 'GET');
      }

      const httpStatus = res.status;

      if (httpStatus >= 200 && httpStatus < 300) {
        return { status: 'reachable', httpStatus, redirectHost: null };
      }

      if (httpStatus === 401 || httpStatus === 403) {
        return { status: 'restricted', httpStatus, redirectHost: null };
      }

      if (httpStatus === 404) {
        return { status: 'not_found', httpStatus, redirectHost: null };
      }

      if (httpStatus >= 300 && httpStatus < 400) {
        const location = res.headers.get('location');
        if (!location) {
          return { status: 'unreachable', httpStatus, redirectHost: null };
        }

        let target: URL;
        try {
          target = new URL(location, normalizedUrl);
        } catch {
          return { status: 'unreachable', httpStatus, redirectHost: null };
        }

        const redirectHost = target.hostname.toLowerCase();
        if (target.protocol !== 'https:' || !isAllowedGoogleRedirectHost(redirectHost)) {
          // Strict SSRF guardrail: refuse redirects outside drive.google.com / accounts.google.com.
          return { status: 'unreachable', httpStatus, redirectHost };
        }

        if (redirectHost === 'accounts.google.com') {
          return { status: 'restricted', httpStatus, redirectHost };
        }

        // Single safe hop within drive.google.com
        const hopRes = await attemptRequest(target.toString(), 'HEAD');
        if (hopRes.status >= 200 && hopRes.status < 300) {
          return { status: 'reachable', httpStatus: hopRes.status, redirectHost };
        }
        if (hopRes.status === 401 || hopRes.status === 403) {
          return { status: 'restricted', httpStatus: hopRes.status, redirectHost };
        }
        if (hopRes.status === 404) {
          return { status: 'not_found', httpStatus: hopRes.status, redirectHost };
        }
        if (hopRes.status >= 300 && hopRes.status < 400) {
          const hopLoc = hopRes.headers.get('location');
          if (hopLoc) {
            try {
              const hopUrl = new URL(hopLoc, target.toString());
              if (hopUrl.hostname.toLowerCase() === 'accounts.google.com') {
                return {
                  status: 'restricted',
                  httpStatus: hopRes.status,
                  redirectHost: 'accounts.google.com',
                };
              }
            } catch {
              // Ignore parse failure
            }
          }
        }
        return { status: 'unreachable', httpStatus: hopRes.status, redirectHost };
      }

      return { status: 'unreachable', httpStatus, redirectHost: null };
    } catch {
      return { status: 'unreachable', httpStatus: null, redirectHost: null };
    } finally {
      clearTimeout(timer);
    }
  }

  async testYearLink(
    actorUserId: string,
    studyYear: number,
    input?: unknown
  ): Promise<{ item: AdminDriveYearLinkItem; diagnostic: DriveLinkDiagnosticResult }> {
    if (!isValidStudyYear(studyYear)) {
      throw new DriveYearLinkError('Study year must be an integer between 1 and 6', 400, 'INVALID_YEAR');
    }

    const parsed = testDriveYearLinkSchema.safeParse(input);
    if (!parsed.success) {
      throw new DriveYearLinkError('Invalid link diagnostic request', 400, 'VALIDATION_ERROR');
    }

    await this.ensureSixYearRows();
    const existing = await this.conn.db
      .select()
      .from(driveYearLinks)
      .where(eq(driveYearLinks.studyYear, studyYear))
      .get();

    if (!existing) {
      throw new DriveYearLinkError('Year configuration record not found', 404, 'NOT_FOUND');
    }

    const candidateRaw =
      parsed.data?.folderUrl && parsed.data.folderUrl.trim()
        ? parsed.data.folderUrl.trim()
        : existing.folderUrl ?? '';

    if (!candidateRaw) {
      throw new DriveYearLinkError(
        'No Google Drive folder URL is configured to test for this year',
        400,
        'FOLDER_URL_REQUIRED'
      );
    }

    const validation = validateGoogleDriveFolderUrl(candidateRaw);
    if (!validation.valid || !validation.normalizedUrl) {
      throw new DriveYearLinkError(
        'URL must be a valid https://drive.google.com/drive/folders/... folder link',
        400,
        validation.errorCode ?? 'INVALID_DRIVE_FOLDER_URL'
      );
    }

    const probeResult = await this.runDiagnosticProbe(validation.normalizedUrl);
    const testedAt = this.nowProvider().toISOString();
    const matchesSavedUrl = existing.folderUrl === validation.normalizedUrl;

    const updatedItem = await this.conn.runWriteTransaction(async (tx) => {
      if (matchesSavedUrl) {
        await tx
          .update(driveYearLinks)
          .set({
            lastTestedAt: testedAt,
            lastTestStatus: probeResult.status,
            lastTestHttpStatus: probeResult.httpStatus,
            updatedBy: actorUserId,
            updatedAt: testedAt,
          })
          .where(eq(driveYearLinks.studyYear, studyYear))
          .run();
      }

      await tx
        .insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId,
          action: 'admin.drive_year_link_tested',
          targetType: 'drive_year_link',
          targetId: String(studyYear),
          metadataJson: JSON.stringify({
            studyYear,
            status: probeResult.status,
            httpStatus: probeResult.httpStatus,
            redirectHost: probeResult.redirectHost,
            savedRecordUpdated: matchesSavedUrl,
          }),
          createdAt: testedAt,
        })
        .run();

      const row = await tx
        .select()
        .from(driveYearLinks)
        .where(eq(driveYearLinks.studyYear, studyYear))
        .get();

      if (!row) {
        throw new DriveYearLinkError('Year configuration record not found', 404, 'NOT_FOUND');
      }
      return this.toAdminItem(row);
    });

    return {
      item: updatedItem,
      diagnostic: {
        studyYear,
        status: probeResult.status,
        httpStatus: probeResult.httpStatus,
        redirectHost: probeResult.redirectHost,
        testedAt,
        isDiagnosticOnly: true,
        savedRecordUpdated: matchesSavedUrl,
      },
    };
  }
}
