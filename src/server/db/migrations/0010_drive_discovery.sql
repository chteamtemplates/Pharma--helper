-- Additive migration for Admin-only Interactive Google Drive Curriculum Discovery
-- Stores non-secret scan session progress (never OAuth tokens), discovered items/provenance,
-- extracted document outlines, and evidence-based curriculum comparison for staged import approval.

CREATE TABLE IF NOT EXISTS drive_discovery_scans (
  id TEXT PRIMARY KEY NOT NULL,
  root_folder_id TEXT NOT NULL,
  root_folder_url TEXT NOT NULL,
  root_folder_name TEXT NOT NULL DEFAULT '',
  study_year INTEGER NOT NULL DEFAULT 2 CHECK (study_year BETWEEN 1 AND 6),
  connected_google_email TEXT,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'paused', 'cancelled', 'completed', 'failed')),
  pending_folders_json TEXT NOT NULL DEFAULT '[]',
  seen_folder_ids_json TEXT NOT NULL DEFAULT '[]',
  current_path TEXT NOT NULL DEFAULT '',
  folders_scanned_count INTEGER NOT NULL DEFAULT 0,
  files_discovered_count INTEGER NOT NULL DEFAULT 0,
  files_inspected_count INTEGER NOT NULL DEFAULT 0,
  files_unreadable_count INTEGER NOT NULL DEFAULT 0,
  api_status_note TEXT NOT NULL DEFAULT '',
  error_message TEXT,
  inventory_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_drive_discovery_scans_created ON drive_discovery_scans(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_drive_discovery_scans_status ON drive_discovery_scans(status);

CREATE TABLE IF NOT EXISTS drive_discovery_items (
  id TEXT PRIMARY KEY NOT NULL,
  scan_id TEXT NOT NULL REFERENCES drive_discovery_scans(id) ON DELETE CASCADE,
  drive_file_id TEXT NOT NULL,
  parent_drive_id TEXT,
  name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('folder', 'file')),
  depth INTEGER NOT NULL DEFAULT 0,
  path_text TEXT NOT NULL,
  promo_label TEXT,
  module_label TEXT,
  resource_category TEXT NOT NULL DEFAULT 'other' CHECK (resource_category IN ('cours', 'td', 'tp', 'exam', 'correction', 'syllabus', 'other')),
  detected_semester INTEGER CHECK (detected_semester IS NULL OR detected_semester IN (1, 2)),
  file_size_bytes INTEGER,
  modified_time TEXT,
  web_view_link TEXT,
  inspection_status TEXT NOT NULL DEFAULT 'pending' CHECK (inspection_status IN ('pending', 'inspected', 'scanned_pdf_review', 'unsupported_format', 'access_denied', 'error', 'skipped_folder')),
  inspection_note TEXT NOT NULL DEFAULT '',
  extracted_summary TEXT NOT NULL DEFAULT '',
  extracted_chapters_json TEXT NOT NULL DEFAULT '[]',
  extracted_topics_json TEXT NOT NULL DEFAULT '[]',
  extracted_questions_count INTEGER NOT NULL DEFAULT 0,
  has_correction_cue INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_drive_discovery_items_scan_file ON drive_discovery_items(scan_id, drive_file_id);
CREATE INDEX IF NOT EXISTS idx_drive_discovery_items_scan_status ON drive_discovery_items(scan_id, inspection_status);
CREATE INDEX IF NOT EXISTS idx_drive_discovery_items_scan_module ON drive_discovery_items(scan_id, module_label);
