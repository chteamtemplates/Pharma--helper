-- Step 2: Full Disaster Recovery Backup metadata registry (no passwords, keys, or salts stored)

CREATE TABLE IF NOT EXISTS full_backup_records (
  id TEXT PRIMARY KEY NOT NULL,
  filename TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  db_sha256 TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  integrity_ok INTEGER NOT NULL DEFAULT 1,
  foreign_keys_ok INTEGER NOT NULL DEFAULT 1,
  encryption_alg TEXT NOT NULL DEFAULT 'aes-256-gcm',
  kdf_alg TEXT NOT NULL DEFAULT 'scrypt',
  wal_checkpoint_mode TEXT NOT NULL DEFAULT 'PASSIVE',
  tables_count INTEGER NOT NULL DEFAULT 0,
  migrations_count INTEGER NOT NULL DEFAULT 0,
  storage_files_count INTEGER NOT NULL DEFAULT 0,
  storage_total_bytes INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  last_verified_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_full_backup_records_created_at ON full_backup_records(created_at);
