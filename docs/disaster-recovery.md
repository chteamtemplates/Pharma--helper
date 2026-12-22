# Pharma-Helper Disaster Recovery & Backup Guide

Pharma-Helper provides **two strictly distinct** backup mechanisms to keep sensitive user credentials protected while guaranteeing complete disaster recovery when needed.

---

## 1. Backup Types & Security Boundaries

### A. Full Disaster Recovery Backup (`.phbkp`)
- **Purpose**: Complete system restoration (rebuilding a server from scratch or rolling back after data corruption/loss).
- **Contents**:
  - Full transactional SQLite database snapshot captured via SQLite's online backup API (`wal_checkpoint(PASSIVE)` + `sqlite.backup()`), including schema, `_migrations`, curriculum, questions, question media metadata, examinations, attempts, flashcards, FSRS review history, mistakes, analytics, reports, audit logs, and **preserved `users.password_hash` values** so accounts continue working after restore.
  - All uploaded documents, PDFs, and media files inside `STORAGE_DIR` (default `./uploads`).
  - `manifest.json` metadata and per-file SHA-256 checksums.
- **Explicitly Excluded**:
  - Active `sessions` table rows (all sessions are cleared during snapshot and again upon restore).
  - Secret-named `settings` keys, `.env` secrets, API keys, and backup/rollback directories (`data/backups`, `data/full-backups`, `data/rollbacks`).
- **Encryption & Integrity**:
  - Inner archive compressed with `gzip` and encrypted with `AES-256-GCM`.
  - Per-backup 32-byte random salt + 12-byte random IV + `scrypt` key derivation (`N=32768, r=8, p=1, keyLen=32`).
  - Archive header authenticated via GCM Additional Authenticated Data (AAD).
  - **CRITICAL WARNING**: The recovery password is **never** stored inside the backup archive, database metadata (`full_backup_records`), or audit logs. If the recovery password is lost, the encrypted backup is **permanently unrecoverable**.

### B. Sanitized Backup (`.sqlite` & JSON/CSV Exports)
- **Label**: `Sanitized Export — Not Suitable for Full System Restoration.`
- **Purpose**: Safe offline analytics, curriculum auditing, or non-sensitive archival downloads.
- **Limitations**: Replaces `users.password_hash` with `[REDACTED]`, clears `sessions`, redacts secret settings, and does **not** include `STORAGE_DIR` uploaded PDFs or media files.

---

## 2. Creating & Storing Full Backups Safely

### Option 1 — Operator CLI
Using an interactive masked prompt (recommended):
```bash
npm run backup:full -- --note "Before semester curriculum import"
```

Using a separate environment variable or file outside the repository:
```bash
npm run backup:full -- --password-env BACKUP_ENCRYPTION_PASSWORD --note "Nightly snapshot"
# or
npm run backup:full -- --password-file /secure/path/recovery.pass --output /mnt/offsite/pharma-2026.phbkp
```

### Option 2 — Admin Control Center UI
1. Sign in as an Administrator (`admin` role) and open **Admin Console → Backups & Exports**.
2. Enter and confirm a recovery password (minimum 12 characters) and an optional note.
3. Click **Create Encrypted Full Backup**, then download the `.phbkp` file to encrypted off-site storage.

### Safe Storage Practices
- Store `.phbkp` archives on separate physical/off-site storage from the application server (`FULL_BACKUP_DIR` can point to a mounted backup volume).
- Store the recovery password in an offline hardware/team password manager, completely separate from `.phbkp` files.
- Never commit recovery passwords or `.phbkp` files to Git.
- Backups never automatically overwrite existing `.phbkp` files.

---

## 3. Verifying Backups

Verify any `.phbkp` archive periodically without modifying the live database:

### CLI Verification
```bash
npm run backup:verify -- ./data/full-backups/pharma-full-backup-<timestamp>.phbkp
```
Checks performed:
1. Outer envelope signature (`PHBKP001`) and `AES-256-GCM` decryption + AAD authentication tag.
2. Entry path confinement (rejects traversal, absolute paths, drive letters, backslashes, NUL bytes, duplicates).
3. Exact SHA-256 verification of the SQLite snapshot and every archived `STORAGE_DIR` file.
4. `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, and `_migrations` validation in an isolated temp directory.

### Admin UI Verification
Click **Verify** next to any listed `.phbkp` record and provide its recovery password to re-verify decryption, SHA-256 digests, and SQLite integrity in real time.

---

## 4. Restoring From a Full Backup (Operator Workflow)

Live restoration is intentionally restricted to the operator CLI (never triggered by a one-click browser button) to prevent accidental downtime and require explicit operator verification.

### Step 1 — Run Isolated Dry-Run Preview First
```bash
npm run backup:restore -- ./data/full-backups/<archive>.phbkp --dry-run
```
This decrypts, verifies checksums/pragmas, restores into a temporary sandbox, revokes sessions in the sandbox, prints the exact table counts / users / storage files preview, and leaves the live database and `STORAGE_DIR` completely untouched.

### Step 2 — Stop the Running Application Server
Stop the Node/Express server before performing a live restore so no active SQLite handles keep stale WAL locks.

### Step 3 — Execute Confirmed Live Restore (With Automatic Rollback Protection)
Interactive confirmation (recommended):
```bash
npm run backup:restore -- ./data/full-backups/<archive>.phbkp --confirm
```
You will be prompted to type `RESTORE PHARMA-HELPER` before any live file is modified.

Non-interactive automation (when piping/scripting carefully):
```bash
npm run backup:restore -- ./data/full-backups/<archive>.phbkp \
  --password-file /secure/path/recovery.pass \
  --confirm --confirm-token "RESTORE PHARMA-HELPER"
```

### What Live Restore Guarantees
1. Saves a pre-restore **rollback snapshot** (`sqlite.backup()` + `STORAGE_DIR` copy) inside `data/rollbacks/rollback-<timestamp>/` **before** modifying live files.
2. Atomically swaps the SQLite DB (removing stale `-wal`/`-shm` sidecars) and `STORAGE_DIR`.
3. Executes `DELETE FROM sessions` so all prior tokens are invalidated and users must sign in again.
4. Re-enables `WAL` mode + `foreign_keys = ON` and verifies `PRAGMA integrity_check`, `PRAGMA foreign_key_check`, `_migrations`, and every restored file's SHA-256 hash.
5. Automatically rolls back to the pre-restore DB and `STORAGE_DIR` if any replacement or post-restore verification check fails.

### Step 4 — Restart the Server
Restart Pharma-Helper (`npm run dev` or `npm start`) and sign in with the restored administrator credentials.

---

## 5. Recovery Limitations
- **Lost Recovery Password**: Cannot be reset or bypassed; AES-256-GCM encryption cannot be decrypted without the original recovery password.
- **Sessions**: Active sessions are never backed up and are explicitly cleared during restore; all users must re-authenticate after recovery.
- **Server Restart Required**: Because SQLite runs in WAL mode inside a live server process, always stop the running web server before executing live restore and restart it afterward.
- **Symlinks**: Symbolic links inside `STORAGE_DIR` are skipped during backup capture to avoid unsafe filesystem escapes.
