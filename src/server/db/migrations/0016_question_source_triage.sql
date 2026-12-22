-- Phase 8.1: Additive Question Source Triage table keyed by (scan_id, drive_file_id).
-- Stores admin triage decisions for candidate exam/TD files without mutating drive_discovery_items or questions.

CREATE TABLE IF NOT EXISTS question_source_triage (
  id TEXT PRIMARY KEY NOT NULL,
  scan_id TEXT NOT NULL REFERENCES drive_discovery_scans(id) ON DELETE CASCADE,
  drive_file_id TEXT NOT NULL,
  triage_status TEXT NOT NULL DEFAULT 'pending_triage' CHECK (
    triage_status IN (
      'pending_triage',
      'approved_for_extraction',
      'excluded_external_paces',
      'excluded_lecture_false_positive',
      'excluded_no_answer_key',
      'needs_ocr'
    )
  ),
  target_module_code TEXT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_qsource_triage_scan_file
  ON question_source_triage (scan_id, drive_file_id);

CREATE INDEX IF NOT EXISTS idx_qsource_triage_scan_status
  ON question_source_triage (scan_id, triage_status);
