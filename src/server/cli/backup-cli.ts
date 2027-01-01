import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import dotenv from 'dotenv';
import { createDatabase, resolveSqlitePath } from '../db/client';
import { runMigrations } from '../db/migrate';
import {
  FULL_BACKUP_CONFIRM_PHRASE,
  FullBackupError,
  FullBackupService,
  inspectAndVerifyFullBackup,
  restoreFullBackup,
  validateRecoveryPassword,
} from '../services/full-backup-service';

dotenv.config({ quiet: true });

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Map<string, string | boolean>;
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const [command = 'help', ...rest] = argv;
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]!;
    if (token === '--') continue;
    if (token.startsWith('--')) {
      const eqIdx = token.indexOf('=');
      if (eqIdx !== -1) {
        flags.set(token.slice(2, eqIdx), token.slice(eqIdx + 1));
      } else {
        const key = token.slice(2);
        const next = rest[i + 1];
        if (next && !next.startsWith('--')) {
          flags.set(key, next);
          i += 1;
        } else {
          flags.set(key, true);
        }
      }
    } else {
      positionals.push(token);
    }
  }

  return { command, positionals, flags };
}

function getFlagString(flags: Map<string, string | boolean>, key: string): string | undefined {
  const val = flags.get(key);
  return typeof val === 'string' ? val : undefined;
}

function getFlagBool(flags: Map<string, string | boolean>, key: string): boolean {
  const val = flags.get(key);
  return val === true || val === 'true' || val === '1';
}

async function promptHiddenLine(promptText: string): Promise<string> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new FullBackupError(
      'Interactive password prompt requires a TTY. Provide BACKUP_ENCRYPTION_PASSWORD, --password-env, or --password-file.',
      400,
      'PASSWORD_INPUT_REQUIRED'
    );
  }

  return new Promise<string>((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    const wasRaw = stdin.isRaw;
    let buffer = '';

    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();

    const cleanup = () => {
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
      stdin.removeListener('data', onData);
    };

    const onData = (chunk: Buffer) => {
      const str = chunk.toString('utf8');
      for (const ch of str) {
        if (ch === '\r' || ch === '\n') {
          stdout.write('\n');
          cleanup();
          resolve(buffer);
          return;
        }
        if (ch === '\u0003') {
          stdout.write('\n');
          cleanup();
          reject(new Error('Aborted by operator'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (buffer.length > 0) {
            buffer = buffer.slice(0, -1);
          }
          continue;
        }
        buffer += ch;
      }
    };

    stdin.on('data', onData);
  });
}

async function resolvePassword(
  flags: Map<string, string | boolean>,
  options: { confirmOnPrompt?: boolean; promptLabel?: string }
): Promise<string> {
  const passwordFile = getFlagString(flags, 'password-file');
  if (passwordFile) {
    const abs = path.resolve(passwordFile);
    if (!fs.existsSync(abs)) {
      throw new FullBackupError(`Password file not found: ${abs}`, 400, 'PASSWORD_FILE_MISSING');
    }
    return fs.readFileSync(abs, 'utf8').replace(/\r?\n$/, '');
  }

  const passwordEnvName = getFlagString(flags, 'password-env');
  if (passwordEnvName) {
    const envVal = process.env[passwordEnvName];
    if (!envVal) {
      throw new FullBackupError(
        `Environment variable ${passwordEnvName} is empty or unset`,
        400,
        'PASSWORD_ENV_EMPTY'
      );
    }
    return envVal;
  }

  if (process.env.BACKUP_ENCRYPTION_PASSWORD) {
    return process.env.BACKUP_ENCRYPTION_PASSWORD;
  }

  const entered = await promptHiddenLine(options.promptLabel ?? 'Enter recovery password: ');
  if (options.confirmOnPrompt) {
    const confirmed = await promptHiddenLine('Confirm recovery password: ');
    if (entered !== confirmed) {
      throw new FullBackupError('Recovery passwords do not match', 400, 'PASSWORD_MISMATCH');
    }
  }
  return entered;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function printUsage() {
  console.log(`Pharma-Helper Disaster Recovery CLI

Commands:
  npm run backup:full -- [--note "..."] [--output <path.phbkp>] [--password-env VAR | --password-file <file>]
  npm run backup:verify -- <archive.phbkp> [--password-env VAR | --password-file <file>]
  npm run backup:restore -- <archive.phbkp> [--dry-run] [--confirm] [--confirm-token "${FULL_BACKUP_CONFIRM_PHRASE}"]
                            [--target-db <path>] [--target-storage <path>] [--rollback-dir <path>]
                            [--password-env VAR | --password-file <file>]

Security Note:
  Recovery passwords are NEVER stored inside backups or the database.
  If a recovery password is lost, the encrypted backup is permanently unrecoverable.`);
}

async function runFullCommand(parsed: ParsedArgs) {
  const note = getFlagString(parsed.flags, 'note') ?? '';
  const outputPath = getFlagString(parsed.flags, 'output');
  const dbPath = getFlagString(parsed.flags, 'db') ?? resolveSqlitePath();
  const storageDir =
    getFlagString(parsed.flags, 'storage-dir') ??
    process.env.STORAGE_DIR ??
    path.resolve(process.cwd(), 'uploads');
  const fullBackupDir =
    getFlagString(parsed.flags, 'backup-dir') ??
    process.env.FULL_BACKUP_DIR ??
    path.resolve(process.cwd(), 'data', 'full-backups');

  console.log('Preparing coordinated full disaster recovery backup...');
  console.log(
    'WARNING: Recovery password is NEVER stored in the backup or database. Store it safely offline.'
  );

  const rawPassword = await resolvePassword(parsed.flags, {
    confirmOnPrompt: true,
    promptLabel: 'Enter recovery password (min 12 chars): ',
  });
  const password = validateRecoveryPassword(rawPassword);

  const conn = await createDatabase(dbPath);
  try {
    await runMigrations(conn);
    const service = new FullBackupService(conn, {
      fullBackupDir,
      storageDir,
    });
    const created = await service.createFullBackup(null, {
      password,
      note,
      outputPath,
    });

    console.log('Full disaster recovery backup created and verified successfully:');
    console.log(`  Archive File : ${created.absPath}`);
    console.log(`  Archive ID   : ${created.id}`);
    console.log(`  Archive Size : ${formatBytes(created.sizeBytes)}`);
    console.log(`  Archive SHA  : ${created.archiveSha256}`);
    console.log(`  DB SHA-256   : ${created.dbSha256}`);
    console.log(
      `  Tables/Mig   : ${created.tablesCount} tables · ${created.migrationsCount} migrations`
    );
    console.log(
      `  STORAGE_DIR  : ${created.storageFilesCount} files (${formatBytes(created.storageTotalBytes)})`
    );
    console.log('  Sessions     : excluded (password hashes preserved)');
  } finally {
    conn.close();
  }
}

async function runVerifyCommand(parsed: ParsedArgs) {
  const archiveArg = getFlagString(parsed.flags, 'file') ?? parsed.positionals[0];
  if (!archiveArg) {
    throw new FullBackupError('Archive path argument is required', 400, 'MISSING_ARCHIVE_PATH');
  }

  const password = await resolvePassword(parsed.flags, {
    promptLabel: 'Enter recovery password to verify archive: ',
  });

  const result = await inspectAndVerifyFullBackup({
    archivePath: archiveArg,
    password,
  });

  console.log('Full backup verification PASSED:');
  console.log(`  Archive File : ${path.resolve(archiveArg)}`);
  console.log(`  Archive ID   : ${result.archiveId}`);
  console.log(`  Created At   : ${result.manifest.createdAt}`);
  console.log(`  Archive Size : ${formatBytes(result.archiveSizeBytes)}`);
  console.log(`  Archive SHA  : ${result.archiveSha256}`);
  console.log(`  DB SHA-256   : ${result.manifest.database.sha256}`);
  console.log(
    `  Integrity    : integrity_check=ok · foreign_key_check=0 · ${result.manifest.database.tablesCount} tables · ${result.manifest.database.migrationsCount} migrations`
  );
  console.log(
    `  STORAGE_DIR  : ${result.manifest.storage.filesCount} files (${formatBytes(result.manifest.storage.totalBytes)})`
  );
  if (result.warnings.length > 0) {
    console.log('  Warnings:');
    for (const w of result.warnings) {
      console.log(`    - ${w}`);
    }
  }
}

async function runRestoreCommand(parsed: ParsedArgs) {
  const archiveArg = getFlagString(parsed.flags, 'file') ?? parsed.positionals[0];
  if (!archiveArg) {
    throw new FullBackupError('Archive path argument is required', 400, 'MISSING_ARCHIVE_PATH');
  }

  const dryRun = getFlagBool(parsed.flags, 'dry-run');
  const confirmedFlag = getFlagBool(parsed.flags, 'confirm');
  let confirmToken = getFlagString(parsed.flags, 'confirm-token');

  const targetSqlitePath =
    getFlagString(parsed.flags, 'target-db') ?? resolveSqlitePath();
  const targetStorageDir =
    getFlagString(parsed.flags, 'target-storage') ??
    process.env.STORAGE_DIR ??
    path.resolve(process.cwd(), 'uploads');
  const rollbackRootDir =
    getFlagString(parsed.flags, 'rollback-dir') ??
    path.resolve(path.dirname(path.resolve(targetSqlitePath)), 'rollbacks');

  const password = await resolvePassword(parsed.flags, {
    promptLabel: 'Enter recovery password for restore: ',
  });

  // Always perform dry-run verification & preview first
  const dryResult = await restoreFullBackup({
    archivePath: archiveArg,
    password,
    targetSqlitePath,
    targetStorageDir,
    rollbackRootDir,
    dryRun: true,
  });

  const p = dryResult.preview;
  console.log('--- RESTORE PREVIEW (ISOLATED DRY-RUN PASSED) ---');
  console.log(`  Archive ID       : ${p.archiveId}`);
  console.log(`  Backup Created   : ${p.createdAt}`);
  if (p.note) console.log(`  Backup Note      : ${p.note}`);
  console.log(`  Target SQLite DB : ${path.resolve(targetSqlitePath)}`);
  console.log(`  Target STORAGE   : ${path.resolve(targetStorageDir)}`);
  console.log(`  Users Count      : ${p.usersCount}`);
  console.log(`  Tables / Mig     : ${p.tablesCount} tables · ${p.migrationsCount} migrations`);
  console.log(
    `  Storage Files    : ${p.storageFilesCount} files (${formatBytes(p.storageTotalBytes)})`
  );
  console.log(`  DB SHA-256       : ${p.dbSha256}`);
  if (p.warnings.length > 0) {
    console.log('  Warnings:');
    for (const w of p.warnings) {
      console.log(`    - ${w}`);
    }
  }

  if (dryRun) {
    console.log('Dry-run completed successfully. Live database and STORAGE_DIR were NOT modified.');
    return;
  }

  if (!confirmedFlag) {
    throw new FullBackupError(
      `Live restore blocked without --confirm. Review the preview above, stop any running Pharma-Helper server, then re-run with --confirm.`,
      400,
      'RESTORE_CONFIRMATION_REQUIRED'
    );
  }

  if (!confirmToken && process.stdin.isTTY && process.stdout.isTTY) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      const answer = await rl.question(
        `Type "${FULL_BACKUP_CONFIRM_PHRASE}" to overwrite live DB and STORAGE_DIR (rollback snapshot will be kept): `
      );
      confirmToken = answer.trim();
    } finally {
      rl.close();
    }
  }

  const liveResult = await restoreFullBackup({
    archivePath: archiveArg,
    password,
    targetSqlitePath,
    targetStorageDir,
    rollbackRootDir,
    dryRun: false,
    confirmed: true,
    confirmToken,
  });

  console.log('--- FULL RESTORATION COMPLETED & VERIFIED ---');
  console.log(`  Restored DB      : ${liveResult.targetSqlitePath}`);
  console.log(`  Restored Storage : ${liveResult.targetStorageDir}`);
  console.log(`  Rollback Kept At : ${liveResult.rollbackPath}`);
  console.log('  Sessions         : all active sessions revoked (users must sign in again)');
  console.log('  Next Step        : start/restart the Pharma-Helper server to serve restored state.');
}

async function main() {
  const parsed = parseCliArgs(process.argv.slice(2));
  try {
    switch (parsed.command) {
      case 'full':
        await runFullCommand(parsed);
        break;
      case 'verify':
        await runVerifyCommand(parsed);
        break;
      case 'restore':
        await runRestoreCommand(parsed);
        break;
      case 'help':
      case '--help':
      case '-h':
        printUsage();
        break;
      default:
        console.error(`Unknown backup command: ${parsed.command}`);
        printUsage();
        process.exit(1);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}

void main();
