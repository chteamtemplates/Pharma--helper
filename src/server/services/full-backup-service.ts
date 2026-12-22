import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import Database from 'better-sqlite3';
import { desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { AUTHORITATIVE_PLATFORM_PHASE } from '../config/platform';
import type { DatabaseConnection } from '../db/client';
import { getMigrationsDir } from '../db/migrate';
import { exportConnectionToSqliteFile } from '../db/snapshot-export';
import { auditLog, fullBackupRecords, users } from '../db/schema';
import { snapshotCoordinationMutex } from '../storage/snapshot-lock';
import { sanitizeMetadataJson } from './auth-service';

export const FULL_BACKUP_MAGIC = Buffer.from('PHBKP001', 'ascii');
export const INNER_ARCHIVE_MAGIC = Buffer.from('PHBKP_INNER_V1', 'ascii');
export const FULL_BACKUP_FORMAT_VERSION = 1;
export const FULL_BACKUP_CONFIRM_PHRASE = 'RESTORE PHARMA-HELPER';
export const MIN_RECOVERY_PASSWORD_LENGTH = 12;
export const MAX_RECOVERY_PASSWORD_LENGTH = 256;
export const SCRYPT_PARAMS = {
  N: 32768,
  r: 8,
  p: 1,
  keyLen: 32,
  maxmem: 64 * 1024 * 1024,
} as const;

export const SAFE_FULL_BACKUP_FILENAME_RE = /^pharma-full-backup-[a-zA-Z0-9._-]+\.phbkp$/;
const DB_ARCHIVE_ENTRY_PATH = 'database/pharma_helper.sqlite';

export const SANITIZED_BACKUP_WARNING_LABEL =
  'Sanitized Export — Not Suitable for Full System Restoration.';

export class FullBackupError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 400,
    public readonly code: string = 'FULL_BACKUP_ERROR'
  ) {
    super(message);
  }
}

export interface ArchiveHeader {
  formatVersion: number;
  backupType: 'full-disaster-recovery';
  archiveId: string;
  createdAt: string;
  cipher: 'aes-256-gcm';
  kdf: 'scrypt';
  kdfParams: {
    N: number;
    r: number;
    p: number;
    keyLen: number;
  };
  saltBase64: string;
  ivBase64: string;
  compression: 'gzip';
}

export interface StorageManifestFile {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
}

export interface FullBackupManifest {
  format: 'pharma-helper-full-backup';
  formatVersion: number;
  backupType: 'full-disaster-recovery';
  archiveId: string;
  createdAt: string;
  note: string;
  platformPhase: number;
  sessionsExcluded: true;
  usersPasswordHashesPreserved: true;
  database: {
    entryPath: string;
    sizeBytes: number;
    sha256: string;
    integrityOk: boolean;
    foreignKeysOk: boolean;
    tablesCount: number;
    migrationsCount: number;
    appliedMigrations: string[];
    tableRowCounts: Record<string, number>;
  };
  storage: {
    filesCount: number;
    totalBytes: number;
    files: StorageManifestFile[];
  };
}

export interface FullBackupVerifyResult {
  valid: true;
  archiveId: string;
  archiveSha256: string;
  archiveSizeBytes: number;
  header: ArchiveHeader;
  manifest: FullBackupManifest;
  warnings: string[];
}

export interface RestorePreview {
  archiveId: string;
  createdAt: string;
  note: string;
  tablesCount: number;
  migrationsCount: number;
  appliedMigrations: string[];
  usersCount: number;
  storageFilesCount: number;
  storageTotalBytes: number;
  tableRowCounts: Record<string, number>;
  dbSha256: string;
  archiveSha256: string;
  sessionsRevokedInTarget: true;
  dryRunVerified: true;
  warnings: string[];
}

export interface RestoreResult {
  mode: 'dry-run' | 'restore';
  restored: boolean;
  preview: RestorePreview;
  rollbackPath: string | null;
  targetSqlitePath: string;
  targetStorageDir: string;
}

export const createFullBackupSchema = z.object({
  password: z
    .string()
    .min(
      MIN_RECOVERY_PASSWORD_LENGTH,
      `Recovery password must be at least ${MIN_RECOVERY_PASSWORD_LENGTH} characters`
    )
    .max(
      MAX_RECOVERY_PASSWORD_LENGTH,
      `Recovery password must be at most ${MAX_RECOVERY_PASSWORD_LENGTH} characters`
    ),
  note: z.string().trim().max(240).optional(),
});

export const verifyFullBackupSchema = z.object({
  password: z
    .string()
    .min(1, 'Recovery password is required')
    .max(MAX_RECOVERY_PASSWORD_LENGTH),
});

export function validateRecoveryPassword(password: string): string {
  if (typeof password !== 'string' || password.trim().length === 0) {
    throw new FullBackupError(
      'Recovery password is required',
      400,
      'INVALID_RECOVERY_PASSWORD'
    );
  }
  if (password.length < MIN_RECOVERY_PASSWORD_LENGTH) {
    throw new FullBackupError(
      `Recovery password must be at least ${MIN_RECOVERY_PASSWORD_LENGTH} characters`,
      400,
      'INVALID_RECOVERY_PASSWORD'
    );
  }
  if (password.length > MAX_RECOVERY_PASSWORD_LENGTH) {
    throw new FullBackupError(
      `Recovery password must be at most ${MAX_RECOVERY_PASSWORD_LENGTH} characters`,
      400,
      'INVALID_RECOVERY_PASSWORD'
    );
  }
  return password;
}

export function sha256Hex(data: Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function validateArchiveRelativePath(rawPath: string): string {
  if (typeof rawPath !== 'string' || rawPath.length === 0) {
    throw new FullBackupError('Archive contains an empty path', 400, 'UNSAFE_ARCHIVE_PATH');
  }
  if (
    rawPath.includes('\0') ||
    rawPath.includes('\r') ||
    rawPath.includes('\n') ||
    rawPath.includes('\\')
  ) {
    throw new FullBackupError(
      `Archive contains unsafe path characters: ${rawPath}`,
      400,
      'UNSAFE_ARCHIVE_PATH'
    );
  }
  if (rawPath.startsWith('/') || /^[A-Za-z]:/.test(rawPath)) {
    throw new FullBackupError(
      `Archive contains absolute or drive-qualified path: ${rawPath}`,
      400,
      'UNSAFE_ARCHIVE_PATH'
    );
  }

  const segments = rawPath.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') {
      throw new FullBackupError(
        `Archive contains invalid path segment: ${rawPath}`,
        400,
        'UNSAFE_ARCHIVE_PATH'
      );
    }
  }
  return segments.join('/');
}

export function resolveConfinedPath(baseDir: string, relativePath: string): string {
  const safeRel = validateArchiveRelativePath(relativePath);
  const absBase = path.resolve(baseDir);
  const resolved = path.resolve(absBase, safeRel);
  if (!resolved.startsWith(absBase + path.sep)) {
    throw new FullBackupError(
      `Path escapes target root directory: ${relativePath}`,
      400,
      'UNSAFE_ARCHIVE_PATH'
    );
  }
  return resolved;
}

function deriveKey(
  password: string,
  salt: Buffer,
  params: { N: number; r: number; p: number; keyLen: number }
): Buffer {
  if (
    !Number.isInteger(params.N) ||
    params.N < 16384 ||
    params.N > 131072 ||
    !Number.isInteger(params.r) ||
    params.r < 1 ||
    params.r > 16 ||
    !Number.isInteger(params.p) ||
    params.p < 1 ||
    params.p > 8 ||
    params.keyLen !== 32
  ) {
    throw new FullBackupError('Unsupported KDF parameters in backup header', 400, 'INVALID_KDF');
  }

  return crypto.scryptSync(password, salt, params.keyLen, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * 1024 * 1024,
  });
}

function encodeInnerArchive(
  manifest: FullBackupManifest,
  entries: Array<{ archivePath: string; content: Buffer }>
): Buffer {
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const manifestLenBuf = Buffer.alloc(4);
  manifestLenBuf.writeUInt32BE(manifestBytes.byteLength, 0);

  const chunks: Buffer[] = [INNER_ARCHIVE_MAGIC, manifestLenBuf, manifestBytes];
  const seen = new Set<string>();

  for (const entry of entries) {
    const cleanPath = validateArchiveRelativePath(entry.archivePath);
    if (seen.has(cleanPath)) {
      throw new FullBackupError(
        `Duplicate archive entry path: ${cleanPath}`,
        400,
        'DUPLICATE_ARCHIVE_ENTRY'
      );
    }
    seen.add(cleanPath);

    const pathBytes = Buffer.from(cleanPath, 'utf8');
    const pathLenBuf = Buffer.alloc(4);
    pathLenBuf.writeUInt32BE(pathBytes.byteLength, 0);

    const sizeBuf = Buffer.alloc(8);
    sizeBuf.writeBigUInt64BE(BigInt(entry.content.byteLength), 0);

    chunks.push(pathLenBuf, pathBytes, sizeBuf, entry.content);
  }

  return Buffer.concat(chunks);
}

export function decodeInnerArchive(innerBuf: Buffer): {
  manifest: FullBackupManifest;
  entries: Map<string, Buffer>;
} {
  if (innerBuf.byteLength < INNER_ARCHIVE_MAGIC.byteLength + 4) {
    throw new FullBackupError('Corrupt inner archive payload', 400, 'ARCHIVE_CORRUPT');
  }
  if (
    !innerBuf
      .subarray(0, INNER_ARCHIVE_MAGIC.byteLength)
      .equals(INNER_ARCHIVE_MAGIC)
  ) {
    throw new FullBackupError('Invalid inner archive magic bytes', 400, 'ARCHIVE_CORRUPT');
  }

  let offset = INNER_ARCHIVE_MAGIC.byteLength;
  const manifestLen = innerBuf.readUInt32BE(offset);
  offset += 4;

  if (manifestLen === 0 || offset + manifestLen > innerBuf.byteLength) {
    throw new FullBackupError('Invalid manifest length in archive', 400, 'ARCHIVE_CORRUPT');
  }

  let manifest: FullBackupManifest;
  try {
    manifest = JSON.parse(
      innerBuf.subarray(offset, offset + manifestLen).toString('utf8')
    ) as FullBackupManifest;
  } catch {
    throw new FullBackupError('Corrupt manifest JSON in archive', 400, 'ARCHIVE_CORRUPT');
  }
  offset += manifestLen;

  if (
    !manifest ||
    manifest.format !== 'pharma-helper-full-backup' ||
    manifest.backupType !== 'full-disaster-recovery' ||
    manifest.formatVersion !== FULL_BACKUP_FORMAT_VERSION
  ) {
    throw new FullBackupError('Unsupported backup manifest metadata', 400, 'ARCHIVE_CORRUPT');
  }

  const entries = new Map<string, Buffer>();
  while (offset < innerBuf.byteLength) {
    if (offset + 4 > innerBuf.byteLength) {
      throw new FullBackupError('Truncated archive entry path header', 400, 'ARCHIVE_CORRUPT');
    }
    const pathLen = innerBuf.readUInt32BE(offset);
    offset += 4;

    if (pathLen === 0 || pathLen > 4096 || offset + pathLen + 8 > innerBuf.byteLength) {
      throw new FullBackupError('Invalid archive entry path bounds', 400, 'ARCHIVE_CORRUPT');
    }
    const rawEntryPath = innerBuf.subarray(offset, offset + pathLen).toString('utf8');
    offset += pathLen;

    const cleanEntryPath = validateArchiveRelativePath(rawEntryPath);
    if (entries.has(cleanEntryPath)) {
      throw new FullBackupError(
        `Duplicate archive entry rejected: ${cleanEntryPath}`,
        400,
        'DUPLICATE_ARCHIVE_ENTRY'
      );
    }

    const sizeBig = innerBuf.readBigUInt64BE(offset);
    offset += 8;
    const remaining = BigInt(innerBuf.byteLength - offset);
    if (sizeBig > remaining) {
      throw new FullBackupError(
        `Archive entry truncated: ${cleanEntryPath}`,
        400,
        'ARCHIVE_CORRUPT'
      );
    }
    const size = Number(sizeBig);
    const content = Buffer.from(innerBuf.subarray(offset, offset + size));
    offset += size;
    entries.set(cleanEntryPath, content);
  }

  return { manifest, entries };
}

export function encryptOuterArchive(
  compressedPayload: Buffer,
  header: ArchiveHeader,
  password: string
): Buffer {
  const headerJsonBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const headerLenBuf = Buffer.alloc(4);
  headerLenBuf.writeUInt32BE(headerJsonBuf.byteLength, 0);
  const aad = Buffer.concat([FULL_BACKUP_MAGIC, headerLenBuf, headerJsonBuf]);

  const salt = Buffer.from(header.saltBase64, 'base64');
  const iv = Buffer.from(header.ivBase64, 'base64');
  const key = deriveKey(password, salt, header.kdfParams);
  try {
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const ciphertext = Buffer.concat([cipher.update(compressedPayload), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([aad, ciphertext, authTag]);
  } finally {
    key.fill(0);
  }
}

export function decryptOuterArchive(
  archiveBytes: Buffer,
  password: string
): { header: ArchiveHeader; innerArchiveBytes: Buffer } {
  if (!password || typeof password !== 'string') {
    throw new FullBackupError(
      'Recovery password is required to decrypt backup',
      400,
      'INVALID_RECOVERY_PASSWORD'
    );
  }

  const minLength = FULL_BACKUP_MAGIC.byteLength + 4 + 2 + 16;
  if (archiveBytes.byteLength < minLength) {
    throw new FullBackupError('Backup file is too small or truncated', 400, 'ARCHIVE_CORRUPT');
  }

  if (!archiveBytes.subarray(0, FULL_BACKUP_MAGIC.byteLength).equals(FULL_BACKUP_MAGIC)) {
    throw new FullBackupError('Invalid full backup file signature', 400, 'ARCHIVE_CORRUPT');
  }

  const headerLen = archiveBytes.readUInt32BE(FULL_BACKUP_MAGIC.byteLength);
  const headerStart = FULL_BACKUP_MAGIC.byteLength + 4;
  const headerEnd = headerStart + headerLen;

  if (headerLen === 0 || headerLen > 65536 || headerEnd + 16 >= archiveBytes.byteLength) {
    throw new FullBackupError('Corrupt backup archive header bounds', 400, 'ARCHIVE_CORRUPT');
  }

  let header: ArchiveHeader;
  try {
    header = JSON.parse(
      archiveBytes.subarray(headerStart, headerEnd).toString('utf8')
    ) as ArchiveHeader;
  } catch {
    throw new FullBackupError('Corrupt backup archive header JSON', 400, 'ARCHIVE_CORRUPT');
  }

  if (
    header.formatVersion !== FULL_BACKUP_FORMAT_VERSION ||
    header.backupType !== 'full-disaster-recovery' ||
    header.cipher !== 'aes-256-gcm' ||
    header.kdf !== 'scrypt' ||
    header.compression !== 'gzip'
  ) {
    throw new FullBackupError('Unsupported encrypted backup format', 400, 'UNSUPPORTED_BACKUP');
  }

  const salt = Buffer.from(header.saltBase64 || '', 'base64');
  const iv = Buffer.from(header.ivBase64 || '', 'base64');
  if (salt.byteLength < 16 || iv.byteLength !== 12) {
    throw new FullBackupError('Invalid cryptographic parameters in header', 400, 'ARCHIVE_CORRUPT');
  }

  const aad = archiveBytes.subarray(0, headerEnd);
  const authTag = archiveBytes.subarray(archiveBytes.byteLength - 16);
  const ciphertext = archiveBytes.subarray(headerEnd, archiveBytes.byteLength - 16);

  const key = deriveKey(password, salt, header.kdfParams);
  let compressed: Buffer;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(aad);
    decipher.setAuthTag(authTag);
    compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new FullBackupError(
      'Backup decryption or authentication failed (wrong password or corrupted archive)',
      400,
      'DECRYPTION_FAILED'
    );
  } finally {
    key.fill(0);
  }

  try {
    const innerArchiveBytes = zlib.gunzipSync(compressed);
    return { header, innerArchiveBytes };
  } catch {
    throw new FullBackupError(
      'Decompression failed after decryption; archive payload is corrupted',
      400,
      'ARCHIVE_CORRUPT'
    );
  }
}

function collectStorageFilesRecursively(
  rootDir: string,
  excludedDirs: string[]
): Array<{ relativePath: string; absPath: string; content: Buffer; sha256: string }> {
  const absRoot = path.resolve(rootDir);
  if (!fs.existsSync(absRoot)) {
    return [];
  }

  const rootStat = fs.lstatSync(absRoot);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new FullBackupError(
      'STORAGE_DIR must be a real directory (symlinks rejected)',
      400,
      'UNSAFE_STORAGE_DIR'
    );
  }

  const normalizedExcluded = excludedDirs.map((d) => path.resolve(d));
  const collected: Array<{ relativePath: string; absPath: string; content: Buffer; sha256: string }> = [];

  const walk = (currentDir: string, relPrefix: string) => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
    for (const entry of entries) {
      const absEntry = path.resolve(currentDir, entry.name);
      if (!absEntry.startsWith(absRoot + path.sep)) {
        continue;
      }

      const lstat = fs.lstatSync(absEntry);
      if (lstat.isSymbolicLink()) {
        // Never follow symlinks inside STORAGE_DIR to prevent archive symlink escapes
        continue;
      }

      if (
        normalizedExcluded.some(
          (ex) => absEntry === ex || absEntry.startsWith(ex + path.sep)
        )
      ) {
        continue;
      }

      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (lstat.isDirectory()) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '.pharma-rollback') {
          continue;
        }
        walk(absEntry, relPath);
      } else if (lstat.isFile()) {
        const cleanRel = validateArchiveRelativePath(relPath);
        const content = fs.readFileSync(absEntry);
        collected.push({
          relativePath: cleanRel,
          absPath: absEntry,
          content,
          sha256: sha256Hex(content),
        });
      }
    }
  };

  walk(absRoot, '');
  return collected;
}

function copyDirContentsRecursively(srcDir: string, destDir: string) {
  fs.mkdirSync(destDir, { recursive: true });
  const entries = fs.readdirSync(srcDir, { withFileTypes: true });
  for (const entry of entries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    const lstat = fs.lstatSync(srcPath);
    if (lstat.isSymbolicLink()) continue;
    if (lstat.isDirectory()) {
      copyDirContentsRecursively(srcPath, destPath);
    } else if (lstat.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function clearAndReplaceDir(srcDir: string, targetDir: string) {
  const absTarget = path.resolve(targetDir);
  if (fs.existsSync(absTarget)) {
    const existing = fs.readdirSync(absTarget);
    for (const item of existing) {
      fs.rmSync(path.join(absTarget, item), { recursive: true, force: true });
    }
  } else {
    fs.mkdirSync(absTarget, { recursive: true });
  }
  if (fs.existsSync(srcDir)) {
    copyDirContentsRecursively(srcDir, absTarget);
  }
}

function inspectSqliteSnapshotFile(dbPath: string): {
  integrityOk: boolean;
  foreignKeysOk: boolean;
  tablesCount: number;
  appliedMigrations: string[];
  tableRowCounts: Record<string, number>;
} {
  const db = new Database(dbPath, { readonly: true });
  try {
    db.pragma('foreign_keys = ON');
    const integrityRows = db.pragma('integrity_check') as Array<{ integrity_check?: string }>;
    const integrityOk =
      integrityRows.length === 1 && integrityRows[0]?.integrity_check === 'ok';
    const fkViolations = db.pragma('foreign_key_check') as Array<unknown>;
    const foreignKeysOk = fkViolations.length === 0;

    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name ASC"
      )
      .all() as Array<{ name: string }>;
    const tablesCount = tables.length;

    const hasMigrations = tables.some((t) => t.name === '_migrations');
    if (!hasMigrations) {
      throw new FullBackupError(
        'Backup database is missing _migrations tracking table',
        400,
        'MISSING_MIGRATIONS_TABLE'
      );
    }
    const migrationRows = db
      .prepare('SELECT name FROM _migrations ORDER BY name ASC')
      .all() as Array<{ name: string }>;
    const appliedMigrations = migrationRows.map((r) => r.name);
    if (appliedMigrations.length === 0) {
      throw new FullBackupError(
        'Backup database contains zero applied migrations',
        400,
        'EMPTY_MIGRATIONS_TABLE'
      );
    }

    const tableRowCounts: Record<string, number> = {};
    for (const t of tables) {
      // Skip FTS5 internal shadow tables and virtual FTS tables in summary count
      if (/_fts($|_)/.test(t.name)) {
        continue;
      }
      const safeName = t.name.replace(/"/g, '""');
      const row = db.prepare(`SELECT count(*) AS cnt FROM "${safeName}"`).get() as {
        cnt: number;
      };
      tableRowCounts[t.name] = Number(row?.cnt ?? 0);
    }

    return {
      integrityOk,
      foreignKeysOk,
      tablesCount,
      appliedMigrations,
      tableRowCounts,
    };
  } finally {
    db.close();
  }
}

export async function inspectAndVerifyFullBackup(options: {
  archivePath: string;
  password: string;
}): Promise<FullBackupVerifyResult> {
  const absArchivePath = path.resolve(options.archivePath);
  if (!fs.existsSync(absArchivePath)) {
    throw new FullBackupError(
      `Backup archive does not exist: ${absArchivePath}`,
      404,
      'BACKUP_FILE_MISSING'
    );
  }

  const archiveBytes = fs.readFileSync(absArchivePath);
  const archiveSha256 = sha256Hex(archiveBytes);
  const { header, innerArchiveBytes } = decryptOuterArchive(archiveBytes, options.password);
  const { manifest, entries } = decodeInnerArchive(innerArchiveBytes);

  if (manifest.archiveId !== header.archiveId) {
    throw new FullBackupError(
      'Archive header ID does not match manifest ID',
      400,
      'ARCHIVE_MISMATCH'
    );
  }

  const dbEntry = entries.get(DB_ARCHIVE_ENTRY_PATH);
  if (!dbEntry) {
    throw new FullBackupError(
      'Backup archive is missing SQLite database entry',
      400,
      'MISSING_DATABASE_ENTRY'
    );
  }
  const actualDbSha = sha256Hex(dbEntry);
  if (actualDbSha !== manifest.database.sha256 || dbEntry.byteLength !== manifest.database.sizeBytes) {
    throw new FullBackupError(
      'Database checksum or byte-size verification failed',
      400,
      'CHECKSUM_MISMATCH'
    );
  }

  // Verify every storage entry declared in manifest (and reject undeclared extra files)
  const expectedStoragePaths = new Set<string>();
  let totalStorageBytes = 0;
  for (const fileMeta of manifest.storage.files) {
    const cleanRel = validateArchiveRelativePath(fileMeta.relativePath);
    const archiveKey = `storage/${cleanRel}`;
    if (expectedStoragePaths.has(archiveKey)) {
      throw new FullBackupError(
        `Duplicate storage manifest path: ${cleanRel}`,
        400,
        'DUPLICATE_ARCHIVE_ENTRY'
      );
    }
    expectedStoragePaths.add(archiveKey);

    const fileBuf = entries.get(archiveKey);
    if (!fileBuf) {
      throw new FullBackupError(
        `Missing storage file payload in archive: ${cleanRel}`,
        400,
        'MISSING_STORAGE_ENTRY'
      );
    }
    if (fileBuf.byteLength !== fileMeta.sizeBytes || sha256Hex(fileBuf) !== fileMeta.sha256) {
      throw new FullBackupError(
        `Storage file checksum mismatch for ${cleanRel}`,
        400,
        'CHECKSUM_MISMATCH'
      );
    }
    totalStorageBytes += fileBuf.byteLength;
  }

  if (
    manifest.storage.files.length !== manifest.storage.filesCount ||
    totalStorageBytes !== manifest.storage.totalBytes
  ) {
    throw new FullBackupError(
      'Storage manifest file count or total byte count mismatch',
      400,
      'MANIFEST_MISMATCH'
    );
  }

  for (const key of entries.keys()) {
    if (key !== DB_ARCHIVE_ENTRY_PATH && !expectedStoragePaths.has(key)) {
      throw new FullBackupError(
        `Unexpected undeclared entry in archive: ${key}`,
        400,
        'UNEXPECTED_ARCHIVE_ENTRY'
      );
    }
  }

  // Verify SQLite integrity & FK constraints in isolated temp file
  const verifyWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-verify-'));
  const warnings: string[] = [];
  try {
    const tempDbPath = path.join(verifyWorkDir, 'verify.sqlite');
    fs.writeFileSync(tempDbPath, dbEntry);
    const inspected = inspectSqliteSnapshotFile(tempDbPath);
    if (!inspected.integrityOk || !inspected.foreignKeysOk) {
      throw new FullBackupError(
        'Database PRAGMA integrity_check or foreign_key_check failed inside backup',
        400,
        'BACKUP_DB_CORRUPT'
      );
    }

    const migDir = getMigrationsDir();
    if (fs.existsSync(migDir)) {
      const localMigrations = fs
        .readdirSync(migDir)
        .filter((f) => f.endsWith('.sql'))
        .sort();
      const missingInBackup = localMigrations.filter(
        (m) => !inspected.appliedMigrations.includes(m)
      );
      const extraInBackup = inspected.appliedMigrations.filter(
        (m) => !localMigrations.includes(m)
      );
      if (missingInBackup.length > 0) {
        warnings.push(
          `Backup was created before ${missingInBackup.length} newer local migration(s): ${missingInBackup.join(', ')}`
        );
      }
      if (extraInBackup.length > 0) {
        warnings.push(
          `Backup contains migration(s) unknown to current codebase: ${extraInBackup.join(', ')}`
        );
      }
    }
  } finally {
    fs.rmSync(verifyWorkDir, { recursive: true, force: true });
  }

  return {
    valid: true,
    archiveId: manifest.archiveId,
    archiveSha256,
    archiveSizeBytes: archiveBytes.byteLength,
    header,
    manifest,
    warnings,
  };
}

export async function restoreFullBackup(options: {
  archivePath: string;
  password: string;
  targetSqlitePath: string;
  targetStorageDir: string;
  rollbackRootDir?: string;
  dryRun?: boolean;
  confirmed?: boolean;
  confirmToken?: string;
  activeConnectionToClose?: DatabaseConnection | null;
  beforeVerifyHook?: (ctx: { targetSqlitePath: string; targetStorageDir: string }) => void;
}): Promise<RestoreResult> {
  const absArchivePath = path.resolve(options.archivePath);
  const absTargetDb = path.resolve(options.targetSqlitePath);
  const absTargetStorage = path.resolve(options.targetStorageDir);
  const absRollbackRoot = path.resolve(
    options.rollbackRootDir ?? path.join(path.dirname(absTargetDb), 'rollbacks')
  );

  // Step 1-5: Inspect, decrypt, verify GCM tag, validate paths & SHA-256 checksums, verify SQLite pragmas
  const verified = await inspectAndVerifyFullBackup({
    archivePath: absArchivePath,
    password: options.password,
  });

  // Re-decode decrypted payload into isolated staging sandbox for dry-run & restore
  const archiveBytes = fs.readFileSync(absArchivePath);
  const { innerArchiveBytes } = decryptOuterArchive(archiveBytes, options.password);
  const { manifest, entries } = decodeInnerArchive(innerArchiveBytes);
  const dbBytes = entries.get(DB_ARCHIVE_ENTRY_PATH)!;

  const sandboxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-restore-sandbox-'));
  try {
    // Step 7: Isolated Dry-Run Restoration in sandbox
    const dryRunDir = path.join(sandboxDir, 'dry-run');
    const dryRunDbPath = path.join(dryRunDir, 'pharma_helper.db');
    const dryRunStorageDir = path.join(dryRunDir, 'uploads');
    fs.mkdirSync(dryRunDir, { recursive: true });
    fs.mkdirSync(dryRunStorageDir, { recursive: true });

    fs.writeFileSync(dryRunDbPath, dbBytes);
    for (const fileMeta of manifest.storage.files) {
      const destPath = resolveConfinedPath(dryRunStorageDir, fileMeta.relativePath);
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      const fileContent = entries.get(`storage/${fileMeta.relativePath}`)!;
      fs.writeFileSync(destPath, fileContent);
      if (sha256Hex(fs.readFileSync(destPath)) !== fileMeta.sha256) {
        throw new FullBackupError(
          `Dry-run storage hash verification failed for ${fileMeta.relativePath}`,
          500,
          'DRY_RUN_FAILED'
        );
      }
    }

    const dryDb = new Database(dryRunDbPath);
    try {
      const hasSessions = dryDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'")
        .get();
      if (hasSessions) {
        dryDb.prepare('DELETE FROM sessions').run();
      }
      dryDb.pragma('journal_mode = WAL');
      dryDb.pragma('foreign_keys = ON');
    } finally {
      dryDb.close();
    }

    const dryInspected = inspectSqliteSnapshotFile(dryRunDbPath);
    if (!dryInspected.integrityOk || !dryInspected.foreignKeysOk) {
      throw new FullBackupError(
        'Dry-run restored SQLite database failed integrity or foreign key verification',
        500,
        'DRY_RUN_FAILED'
      );
    }

    let humanUsersCount = dryInspected.tableRowCounts.users ?? 0;
    const countDb = new Database(dryRunDbPath, { readonly: true });
    try {
      const hasUsersTable = countDb
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'")
        .get();
      if (hasUsersTable) {
        const row = countDb
          .prepare("SELECT COUNT(*) AS cnt FROM users WHERE id != 'pool_sans_corrige'")
          .get() as { cnt?: number } | undefined;
        if (typeof row?.cnt === 'number') {
          humanUsersCount = row.cnt;
        }
      }
    } finally {
      countDb.close();
    }

    const preview: RestorePreview = {
      archiveId: manifest.archiveId,
      createdAt: manifest.createdAt,
      note: manifest.note,
      tablesCount: dryInspected.tablesCount,
      migrationsCount: dryInspected.appliedMigrations.length,
      appliedMigrations: dryInspected.appliedMigrations,
      usersCount: humanUsersCount,
      storageFilesCount: manifest.storage.filesCount,
      storageTotalBytes: manifest.storage.totalBytes,
      tableRowCounts: dryInspected.tableRowCounts,
      dbSha256: manifest.database.sha256,
      archiveSha256: verified.archiveSha256,
      sessionsRevokedInTarget: true,
      dryRunVerified: true,
      warnings: [...verified.warnings],
    };

    // Step 8: Stop here cleanly on dry-run
    if (options.dryRun) {
      return {
        mode: 'dry-run',
        restored: false,
        preview,
        rollbackPath: null,
        targetSqlitePath: absTargetDb,
        targetStorageDir: absTargetStorage,
      };
    }

    // Step 9: Explicit operator confirmation required before mutating live system
    if (!options.confirmed || options.confirmToken !== FULL_BACKUP_CONFIRM_PHRASE) {
      throw new FullBackupError(
        `Restore confirmation required: pass confirmed=true and confirmToken="${FULL_BACKUP_CONFIRM_PHRASE}"`,
        400,
        'RESTORE_CONFIRMATION_REQUIRED'
      );
    }

    return await snapshotCoordinationMutex.runExclusive(async () => {
      // Step 10: Preserve rollback snapshot of current DB and STORAGE_DIR
      const rollbackStamp = new Date().toISOString().replace(/[:.]/g, '-');
      const rollbackDir = path.join(
        absRollbackRoot,
        `rollback-${rollbackStamp}-${crypto.randomUUID().slice(0, 6)}`
      );
      const rollbackDbPath = path.join(rollbackDir, 'pre-restore.sqlite');
      const rollbackStorageDir = path.join(rollbackDir, 'pre-restore-uploads');
      fs.mkdirSync(rollbackDir, { recursive: true });

      const hadLiveDb = fs.existsSync(absTargetDb);
      const hadLiveStorage = fs.existsSync(absTargetStorage);

      if (options.activeConnectionToClose) {
        try {
          if (
            hadLiveDb &&
            options.activeConnectionToClose.mode === 'local-sqlite' &&
            options.activeConnectionToClose.path !== ':memory:'
          ) {
            await options.activeConnectionToClose.execute('PRAGMA wal_checkpoint(TRUNCATE)');
          }
          options.activeConnectionToClose.close();
        } catch {
          // ignore if already closed
        }
      }

      if (hadLiveDb) {
        const liveHandle = new Database(absTargetDb);
        try {
          try {
            liveHandle.pragma('wal_checkpoint(PASSIVE)');
          } catch {
            // ignore checkpoint failure if DB was not WAL
          }
          await liveHandle.backup(rollbackDbPath);
        } finally {
          liveHandle.close();
        }
      }

      if (hadLiveStorage) {
        copyDirContentsRecursively(absTargetStorage, rollbackStorageDir);
      }

      const dbParentDir = path.dirname(absTargetDb);
      const storageParentDir = path.dirname(absTargetStorage);
      fs.mkdirSync(dbParentDir, { recursive: true });
      fs.mkdirSync(storageParentDir, { recursive: true });

      const stagedDbFile = path.join(
        dbParentDir,
        `.restore-db-staging-${crypto.randomUUID().slice(0, 8)}.sqlite`
      );
      const stagedStorageDir = path.join(
        storageParentDir,
        `.restore-storage-staging-${crypto.randomUUID().slice(0, 8)}`
      );

      const performRollback = () => {
        // Restore DB from rollback snapshot (or remove newly created DB)
        for (const sidecar of [`${absTargetDb}-wal`, `${absTargetDb}-shm`, `${absTargetDb}-journal`]) {
          if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
        }
        if (hadLiveDb && fs.existsSync(rollbackDbPath)) {
          fs.copyFileSync(rollbackDbPath, absTargetDb);
          const rbHandle = new Database(absTargetDb);
          try {
            rbHandle.pragma('journal_mode = WAL');
            rbHandle.pragma('synchronous = NORMAL');
            rbHandle.pragma('foreign_keys = ON');
          } finally {
            rbHandle.close();
          }
        } else if (!hadLiveDb && fs.existsSync(absTargetDb)) {
          fs.unlinkSync(absTargetDb);
        }

        // Restore STORAGE_DIR
        if (hadLiveStorage) {
          clearAndReplaceDir(rollbackStorageDir, absTargetStorage);
        } else if (fs.existsSync(absTargetStorage)) {
          fs.rmSync(absTargetStorage, { recursive: true, force: true });
        }
      };

      try {
        // Stage DB file in same directory so rename is atomic
        fs.writeFileSync(stagedDbFile, dbBytes);

        // Stage STORAGE_DIR on same parent filesystem
        fs.mkdirSync(stagedStorageDir, { recursive: true });
        for (const fileMeta of manifest.storage.files) {
          const destPath = resolveConfinedPath(stagedStorageDir, fileMeta.relativePath);
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, entries.get(`storage/${fileMeta.relativePath}`)!);
        }

        // Step 11: Atomically replace live DB and STORAGE_DIR
        for (const sidecar of [`${absTargetDb}-wal`, `${absTargetDb}-shm`, `${absTargetDb}-journal`]) {
          if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
        }
        fs.renameSync(stagedDbFile, absTargetDb);

        try {
          const oldTempStorage = path.join(
            storageParentDir,
            `.restore-storage-old-${crypto.randomUUID().slice(0, 8)}`
          );
          if (fs.existsSync(absTargetStorage)) {
            fs.renameSync(absTargetStorage, oldTempStorage);
          }
          fs.renameSync(stagedStorageDir, absTargetStorage);
          if (fs.existsSync(oldTempStorage)) {
            fs.rmSync(oldTempStorage, { recursive: true, force: true });
          }
        } catch {
          // Fallback for mount points or cross-device restrictions
          clearAndReplaceDir(stagedStorageDir, absTargetStorage);
        }

        if (options.beforeVerifyHook) {
          options.beforeVerifyHook({
            targetSqlitePath: absTargetDb,
            targetStorageDir: absTargetStorage,
          });
        }

        // Step 12: Revoke sessions, restore WAL mode, verify restored DB & storage hashes
        const restoredDb = new Database(absTargetDb);
        try {
          const hasSessions = restoredDb
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'")
            .get();
          if (hasSessions) {
            restoredDb.prepare('DELETE FROM sessions').run();
          }
          restoredDb.pragma('journal_mode = WAL');
          restoredDb.pragma('synchronous = NORMAL');
          restoredDb.pragma('foreign_keys = ON');
        } finally {
          restoredDb.close();
        }

        const liveInspected = inspectSqliteSnapshotFile(absTargetDb);
        if (!liveInspected.integrityOk || !liveInspected.foreignKeysOk) {
          throw new FullBackupError(
            'Restored live database failed integrity or foreign key verification',
            500,
            'LIVE_RESTORE_VERIFICATION_FAILED'
          );
        }

        for (const fileMeta of manifest.storage.files) {
          const liveFilePath = resolveConfinedPath(absTargetStorage, fileMeta.relativePath);
          if (!fs.existsSync(liveFilePath)) {
            throw new FullBackupError(
              `Restored storage file missing after swap: ${fileMeta.relativePath}`,
              500,
              'LIVE_RESTORE_VERIFICATION_FAILED'
            );
          }
          const actualHash = sha256Hex(fs.readFileSync(liveFilePath));
          if (actualHash !== fileMeta.sha256) {
            throw new FullBackupError(
              `Restored storage file hash mismatch after swap: ${fileMeta.relativePath}`,
              500,
              'LIVE_RESTORE_VERIFICATION_FAILED'
            );
          }
        }

        return {
          mode: 'restore',
          restored: true,
          preview,
          rollbackPath: rollbackDir,
          targetSqlitePath: absTargetDb,
          targetStorageDir: absTargetStorage,
        };
      } catch (err) {
        if (fs.existsSync(stagedDbFile)) {
          try {
            fs.unlinkSync(stagedDbFile);
          } catch {
            // ignore cleanup
          }
        }
        if (fs.existsSync(stagedStorageDir)) {
          try {
            fs.rmSync(stagedStorageDir, { recursive: true, force: true });
          } catch {
            // ignore cleanup
          }
        }
        try {
          performRollback();
        } catch (rollbackErr) {
          const msg = err instanceof Error ? err.message : String(err);
          const rbMsg =
            rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr);
          throw new FullBackupError(
            `Restore failed (${msg}) AND rollback failed (${rbMsg}). Rollback snapshot preserved at ${rollbackDir}`,
            500,
            'RESTORE_AND_ROLLBACK_FAILED'
          );
        }
        if (err instanceof FullBackupError) {
          throw new FullBackupError(
            `${err.message}. Automatic rollback restored previous live database and storage.`,
            err.statusCode,
            'RESTORE_ROLLED_BACK'
          );
        }
        throw new FullBackupError(
          `Restore failed (${err instanceof Error ? err.message : String(err)}). Automatic rollback restored previous live database and storage.`,
          500,
          'RESTORE_ROLLED_BACK'
        );
      }
    });
  } finally {
    fs.rmSync(sandboxDir, { recursive: true, force: true });
  }
}

export class FullBackupService {
  readonly fullBackupDir: string;
  readonly storageDir: string;
  private readonly excludedDirs: string[];
  private readonly nowProvider: () => Date;

  constructor(
    private readonly conn: DatabaseConnection,
    options?: {
      fullBackupDir?: string;
      backupDir?: string;
      storageDir?: string;
      rollbackDir?: string;
      nowProvider?: () => Date;
    }
  ) {
    this.fullBackupDir = path.resolve(
      options?.fullBackupDir ??
        process.env.FULL_BACKUP_DIR ??
        path.resolve(process.cwd(), 'data', 'full-backups')
    );
    this.storageDir = path.resolve(
      options?.storageDir ?? process.env.STORAGE_DIR ?? path.resolve(process.cwd(), 'uploads')
    );
    const sanitizedBackupDir = path.resolve(
      options?.backupDir ?? process.env.BACKUP_DIR ?? path.resolve(process.cwd(), 'data', 'backups')
    );
    const rollbackDir = path.resolve(
      options?.rollbackDir ?? path.resolve(process.cwd(), 'data', 'rollbacks')
    );
    this.excludedDirs = [this.fullBackupDir, sanitizedBackupDir, rollbackDir];
    this.nowProvider = options?.nowProvider ?? (() => new Date());
  }

  private get db() {
    return this.conn.db;
  }

  resolveSafeFullBackupPath(filename: string): string {
    if (!SAFE_FULL_BACKUP_FILENAME_RE.test(filename)) {
      throw new FullBackupError(
        'Invalid full backup filename',
        400,
        'INVALID_BACKUP_FILENAME'
      );
    }
    const baseDir = path.resolve(this.fullBackupDir);
    const resolved = path.resolve(baseDir, filename);
    if (!resolved.startsWith(baseDir + path.sep)) {
      throw new FullBackupError('Invalid full backup path', 400, 'INVALID_BACKUP_PATH');
    }
    return resolved;
  }

  async createFullBackup(
    actorId: string | null,
    input: { password: string; note?: string; outputPath?: string }
  ) {
    const parsed = createFullBackupSchema.safeParse({
      password: input.password,
      note: input.note,
    });
    if (!parsed.success) {
      throw new FullBackupError(
        parsed.error.issues[0]?.message ?? 'Invalid recovery password or note',
        400,
        'INVALID_RECOVERY_PASSWORD'
      );
    }
    const password = validateRecoveryPassword(parsed.data.password);
    const note = parsed.data.note ?? '';

    const now = this.nowProvider();
    const nowIso = now.toISOString();
    const stamp = nowIso.replace(/[:.]/g, '-');
    const id = `fbkp-${crypto.randomUUID()}`;
    const filename = `pharma-full-backup-${stamp}-${id.slice(-6)}.phbkp`;

    const destPath = input.outputPath
      ? path.resolve(input.outputPath)
      : this.resolveSafeFullBackupPath(filename);

    if (fs.existsSync(destPath)) {
      throw new FullBackupError(
        `Refusing to overwrite existing backup file: ${destPath}`,
        409,
        'BACKUP_ALREADY_EXISTS'
      );
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pharma-fbkp-create-'));
    try {
      const result = await snapshotCoordinationMutex.runExclusive(async () => {
        let checkpointMode =
          this.conn.mode === 'local-sqlite' && this.conn.path !== ':memory:' ? 'PASSIVE' : 'NONE';
        if (checkpointMode === 'PASSIVE') {
          try {
            await this.conn.execute('PRAGMA wal_checkpoint(PASSIVE)');
          } catch {
            checkpointMode = 'NONE';
          }
        }

        const tempDbPath = path.join(workDir, 'snapshot.sqlite');
        await exportConnectionToSqliteFile(this.conn, tempDbPath);

        const snapDb = new Database(tempDbPath);
        try {
          snapDb.pragma('foreign_keys = OFF');
          const hasSessions = snapDb
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='sessions'")
            .get();
          if (hasSessions) {
            snapDb.prepare('DELETE FROM sessions').run();
          }

          // Scrub any accidental secrets in settings table, while preserving users.password_hash
          const hasSettings = snapDb
            .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'")
            .get();
          if (hasSettings) {
            snapDb
              .prepare(
                "UPDATE settings SET value_json = '{\"redacted\":true}' WHERE lower(key) LIKE '%secret%' OR lower(key) LIKE '%token%' OR lower(key) LIKE '%password%' OR lower(key) LIKE '%api_key%'"
              )
              .run();
          }

          snapDb.pragma('wal_checkpoint(TRUNCATE)');
          snapDb.pragma('journal_mode = DELETE');
          snapDb.pragma('foreign_keys = ON');
        } finally {
          snapDb.close();
        }

        for (const sidecar of [`${tempDbPath}-wal`, `${tempDbPath}-shm`]) {
          if (fs.existsSync(sidecar)) fs.unlinkSync(sidecar);
        }

        const inspectedDb = inspectSqliteSnapshotFile(tempDbPath);
        if (!inspectedDb.integrityOk || !inspectedDb.foreignKeysOk) {
          throw new FullBackupError(
            'Snapshot database failed PRAGMA integrity_check or foreign_key_check',
            500,
            'BACKUP_INTEGRITY_FAILED'
          );
        }

        const dbBytes = fs.readFileSync(tempDbPath);
        const dbSha256 = sha256Hex(dbBytes);

        // Capture STORAGE_DIR uploaded PDFs and media files inside the same mutex
        const storageFiles = collectStorageFilesRecursively(
          this.storageDir,
          this.excludedDirs
        );
        const storageTotalBytes = storageFiles.reduce(
          (acc, f) => acc + f.content.byteLength,
          0
        );

        const manifest: FullBackupManifest = {
          format: 'pharma-helper-full-backup',
          formatVersion: FULL_BACKUP_FORMAT_VERSION,
          backupType: 'full-disaster-recovery',
          archiveId: id,
          createdAt: nowIso,
          note,
          platformPhase: AUTHORITATIVE_PLATFORM_PHASE,
          sessionsExcluded: true,
          usersPasswordHashesPreserved: true,
          database: {
            entryPath: DB_ARCHIVE_ENTRY_PATH,
            sizeBytes: dbBytes.byteLength,
            sha256: dbSha256,
            integrityOk: true,
            foreignKeysOk: true,
            tablesCount: inspectedDb.tablesCount,
            migrationsCount: inspectedDb.appliedMigrations.length,
            appliedMigrations: inspectedDb.appliedMigrations,
            tableRowCounts: inspectedDb.tableRowCounts,
          },
          storage: {
            filesCount: storageFiles.length,
            totalBytes: storageTotalBytes,
            files: storageFiles.map((f) => ({
              relativePath: f.relativePath,
              sizeBytes: f.content.byteLength,
              sha256: f.sha256,
            })),
          },
        };

        const entries: Array<{ archivePath: string; content: Buffer }> = [
          { archivePath: DB_ARCHIVE_ENTRY_PATH, content: dbBytes },
          ...storageFiles.map((f) => ({
            archivePath: `storage/${f.relativePath}`,
            content: f.content,
          })),
        ];

        const innerBuffer = encodeInnerArchive(manifest, entries);
        const compressedPayload = zlib.gzipSync(innerBuffer, { level: 6 });

        const header: ArchiveHeader = {
          formatVersion: FULL_BACKUP_FORMAT_VERSION,
          backupType: 'full-disaster-recovery',
          archiveId: id,
          createdAt: nowIso,
          cipher: 'aes-256-gcm',
          kdf: 'scrypt',
          kdfParams: {
            N: SCRYPT_PARAMS.N,
            r: SCRYPT_PARAMS.r,
            p: SCRYPT_PARAMS.p,
            keyLen: SCRYPT_PARAMS.keyLen,
          },
          saltBase64: crypto.randomBytes(32).toString('base64'),
          ivBase64: crypto.randomBytes(12).toString('base64'),
          compression: 'gzip',
        };

        const encryptedArchive = encryptOuterArchive(compressedPayload, header, password);
        const archiveSha256 = sha256Hex(encryptedArchive);
        const sizeBytes = encryptedArchive.byteLength;

        const tempDest = `${destPath}.tmp-${crypto.randomUUID().slice(0, 6)}`;
        fs.writeFileSync(tempDest, encryptedArchive, { flag: 'wx', mode: 0o600 });
        if (fs.existsSync(destPath)) {
          fs.unlinkSync(tempDest);
          throw new FullBackupError(
            `Refusing to overwrite existing backup file: ${destPath}`,
            409,
            'BACKUP_ALREADY_EXISTS'
          );
        }
        fs.renameSync(tempDest, destPath);

        return {
          checkpointMode,
          dbSha256,
          archiveSha256,
          sizeBytes,
          tablesCount: inspectedDb.tablesCount,
          migrationsCount: inspectedDb.appliedMigrations.length,
          storageFilesCount: storageFiles.length,
          storageTotalBytes,
          manifest,
        };
      });

      const recordedFilename = path.basename(destPath);
      await this.conn.runWriteTransaction(async (tx) => {
        await tx.insert(fullBackupRecords)
          .values({
            id,
            filename: recordedFilename,
            sizeBytes: result.sizeBytes,
            dbSha256: result.dbSha256,
            archiveSha256: result.archiveSha256,
            integrityOk: true,
            foreignKeysOk: true,
            encryptionAlg: 'aes-256-gcm',
            kdfAlg: 'scrypt',
            walCheckpointMode: result.checkpointMode,
            tablesCount: result.tablesCount,
            migrationsCount: result.migrationsCount,
            storageFilesCount: result.storageFilesCount,
            storageTotalBytes: result.storageTotalBytes,
            note,
            createdBy: actorId,
            lastVerifiedAt: nowIso,
            createdAt: nowIso,
          })
          .run();

        await tx.insert(auditLog)
          .values({
            id: `aud-${crypto.randomUUID()}`,
            actorUserId: actorId,
            action: 'admin.full_backup_created',
            targetType: 'full_backup',
            targetId: id,
            metadataJson: sanitizeMetadataJson(
              JSON.stringify({
                filename: recordedFilename,
                sizeBytes: result.sizeBytes,
                dbSha256: result.dbSha256,
                archiveSha256: result.archiveSha256,
                tablesCount: result.tablesCount,
                migrationsCount: result.migrationsCount,
                storageFilesCount: result.storageFilesCount,
                storageTotalBytes: result.storageTotalBytes,
              })
            ),
          })
          .run();
      });

      return {
        id,
        backupType: 'full-disaster-recovery' as const,
        filename: recordedFilename,
        absPath: destPath,
        sizeBytes: result.sizeBytes,
        dbSha256: result.dbSha256,
        archiveSha256: result.archiveSha256,
        integrityOk: true,
        foreignKeysOk: true,
        encryptionAlg: 'aes-256-gcm',
        kdfAlg: 'scrypt',
        walCheckpointMode: result.checkpointMode,
        tablesCount: result.tablesCount,
        migrationsCount: result.migrationsCount,
        storageFilesCount: result.storageFilesCount,
        storageTotalBytes: result.storageTotalBytes,
        note,
        createdBy: actorId,
        lastVerifiedAt: nowIso,
        createdAt: nowIso,
        filePresent: true,
        manifest: result.manifest,
      };
    } finally {
      fs.rmSync(workDir, { recursive: true, force: true });
    }
  }

  async listFullBackups() {
    const rows = await this.db
      .select({
        id: fullBackupRecords.id,
        filename: fullBackupRecords.filename,
        sizeBytes: fullBackupRecords.sizeBytes,
        dbSha256: fullBackupRecords.dbSha256,
        archiveSha256: fullBackupRecords.archiveSha256,
        integrityOk: fullBackupRecords.integrityOk,
        foreignKeysOk: fullBackupRecords.foreignKeysOk,
        encryptionAlg: fullBackupRecords.encryptionAlg,
        kdfAlg: fullBackupRecords.kdfAlg,
        walCheckpointMode: fullBackupRecords.walCheckpointMode,
        tablesCount: fullBackupRecords.tablesCount,
        migrationsCount: fullBackupRecords.migrationsCount,
        storageFilesCount: fullBackupRecords.storageFilesCount,
        storageTotalBytes: fullBackupRecords.storageTotalBytes,
        note: fullBackupRecords.note,
        createdBy: fullBackupRecords.createdBy,
        creatorUsername: users.username,
        creatorFullName: users.fullName,
        lastVerifiedAt: fullBackupRecords.lastVerifiedAt,
        createdAt: fullBackupRecords.createdAt,
      })
      .from(fullBackupRecords)
      .leftJoin(users, eq(fullBackupRecords.createdBy, users.id))
      .orderBy(desc(fullBackupRecords.createdAt))
      .all();

    return rows.map((row) => {
      let filePresent = false;
      try {
        const resolved = this.resolveSafeFullBackupPath(row.filename);
        filePresent = fs.existsSync(resolved);
      } catch {
        filePresent = false;
      }
      return {
        id: row.id,
        backupType: 'full-disaster-recovery' as const,
        filename: row.filename,
        sizeBytes: row.sizeBytes,
        dbSha256: row.dbSha256,
        archiveSha256: row.archiveSha256,
        integrityOk: Boolean(row.integrityOk),
        foreignKeysOk: Boolean(row.foreignKeysOk),
        encryptionAlg: row.encryptionAlg,
        kdfAlg: row.kdfAlg,
        walCheckpointMode: row.walCheckpointMode,
        tablesCount: row.tablesCount,
        migrationsCount: row.migrationsCount,
        storageFilesCount: row.storageFilesCount,
        storageTotalBytes: row.storageTotalBytes,
        note: row.note,
        createdBy: row.createdBy,
        creatorUsername: row.creatorUsername ?? null,
        creatorFullName: row.creatorFullName ?? null,
        lastVerifiedAt: row.lastVerifiedAt,
        createdAt: row.createdAt,
        filePresent,
      };
    });
  }

  async verifyFullBackupRecord(actorId: string, backupId: string, input: unknown) {
    const parsed = verifyFullBackupSchema.safeParse(input ?? {});
    if (!parsed.success) {
      throw new FullBackupError(
        parsed.error.issues[0]?.message ?? 'Recovery password is required',
        400,
        'INVALID_RECOVERY_PASSWORD'
      );
    }

    const record = await this.db
      .select()
      .from(fullBackupRecords)
      .where(eq(fullBackupRecords.id, backupId))
      .get();
    if (!record) {
      throw new FullBackupError('Full backup record not found', 404, 'BACKUP_NOT_FOUND');
    }

    const absPath = this.resolveSafeFullBackupPath(record.filename);
    const verified = await inspectAndVerifyFullBackup({
      archivePath: absPath,
      password: parsed.data.password,
    });

    if (verified.archiveSha256 !== record.archiveSha256 || verified.manifest.database.sha256 !== record.dbSha256) {
      throw new FullBackupError(
        'Backup file SHA-256 does not match registered digest',
        400,
        'CHECKSUM_MISMATCH'
      );
    }

    const verifiedAt = this.nowProvider().toISOString();
    await this.conn.runWriteTransaction(async (tx) => {
      await tx.update(fullBackupRecords)
        .set({ lastVerifiedAt: verifiedAt })
        .where(eq(fullBackupRecords.id, record.id))
        .run();

      await tx.insert(auditLog)
        .values({
          id: `aud-${crypto.randomUUID()}`,
          actorUserId: actorId,
          action: 'admin.full_backup_verified',
          targetType: 'full_backup',
          targetId: record.id,
          metadataJson: sanitizeMetadataJson(
            JSON.stringify({
              filename: record.filename,
              archiveSha256: verified.archiveSha256,
              dbSha256: verified.manifest.database.sha256,
              storageFilesCount: verified.manifest.storage.filesCount,
              tablesCount: verified.manifest.database.tablesCount,
              valid: true,
            })
          ),
        })
        .run();
    });

    return {
      valid: true,
      id: record.id,
      filename: record.filename,
      verifiedAt,
      archiveSha256: verified.archiveSha256,
      dbSha256: verified.manifest.database.sha256,
      tablesCount: verified.manifest.database.tablesCount,
      migrationsCount: verified.manifest.database.migrationsCount,
      storageFilesCount: verified.manifest.storage.filesCount,
      storageTotalBytes: verified.manifest.storage.totalBytes,
      warnings: verified.warnings,
    };
  }

  async getFullBackupDownload(actorId: string, backupId: string) {
    const record = await this.db
      .select()
      .from(fullBackupRecords)
      .where(eq(fullBackupRecords.id, backupId))
      .get();
    if (!record) {
      throw new FullBackupError('Full backup record not found', 404, 'BACKUP_NOT_FOUND');
    }
    if (!record.integrityOk) {
      throw new FullBackupError('Backup failed integrity verification', 409, 'BACKUP_INVALID');
    }
    const absPath = this.resolveSafeFullBackupPath(record.filename);
    if (!fs.existsSync(absPath)) {
      throw new FullBackupError('Full backup file is missing on disk', 404, 'BACKUP_FILE_MISSING');
    }

    await this.db
      .insert(auditLog)
      .values({
        id: `aud-${crypto.randomUUID()}`,
        actorUserId: actorId,
        action: 'admin.full_backup_downloaded',
        targetType: 'full_backup',
        targetId: record.id,
        metadataJson: sanitizeMetadataJson(
          JSON.stringify({
            filename: record.filename,
            archiveSha256: record.archiveSha256,
          })
        ),
      })
      .run();

    return {
      id: record.id,
      filename: record.filename,
      absPath,
      sizeBytes: record.sizeBytes,
      archiveSha256: record.archiveSha256,
    };
  }
}
