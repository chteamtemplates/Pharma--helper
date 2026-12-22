-- Phase 5: Admin Control Center (Report resolution, audit indexes, user filters, verified backups)

ALTER TABLE reports ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE reports ADD COLUMN resolved_at TEXT;

CREATE INDEX IF NOT EXISTS idx_reports_type_status ON reports(entity_type, status);
CREATE INDEX IF NOT EXISTS idx_audit_log_target ON audit_log(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_users_active_role ON users(is_active, role);

CREATE TABLE IF NOT EXISTS backup_records (
  id TEXT PRIMARY KEY NOT NULL,
  filename TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL,
  sha256_hash TEXT NOT NULL,
  integrity_ok INTEGER NOT NULL DEFAULT 1,
  foreign_keys_ok INTEGER NOT NULL DEFAULT 1,
  wal_checkpoint_mode TEXT NOT NULL DEFAULT 'PASSIVE',
  tables_count INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_backup_records_created_at ON backup_records(created_at);
