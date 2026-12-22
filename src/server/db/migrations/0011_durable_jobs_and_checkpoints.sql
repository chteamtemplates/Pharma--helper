-- Additive migration for unlimited-duration durable workflow jobs, fine-grained checkpoints,
-- resumable Drive discovery, manual-review decision persistence, and chunked ingestion tracking.
-- Preserves all existing completed/paused discovery scans and curriculum data intact.

CREATE TABLE IF NOT EXISTS workflow_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  job_type TEXT NOT NULL CHECK (job_type IN ('drive_discovery', 'document_extraction', 'curriculum_analysis', 'bulk_import', 'ai_processing')),
  linked_entity_type TEXT,
  linked_entity_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'paused', 'completed', 'cancelled', 'failed')),
  current_phase TEXT NOT NULL DEFAULT 'queued',
  pause_reason TEXT,
  requires_google_oauth INTEGER NOT NULL DEFAULT 0,
  current_folder_path TEXT NOT NULL DEFAULT '',
  current_file_path TEXT NOT NULL DEFAULT '',
  completed_folder_ids_json TEXT NOT NULL DEFAULT '[]',
  completed_file_ids_json TEXT NOT NULL DEFAULT '[]',
  pending_file_queue_json TEXT NOT NULL DEFAULT '[]',
  pagination_cursors_json TEXT NOT NULL DEFAULT '{}',
  processed_document_ids_json TEXT NOT NULL DEFAULT '[]',
  extraction_results_json TEXT NOT NULL DEFAULT '{}',
  classification_results_json TEXT NOT NULL DEFAULT '{}',
  error_retry_records_json TEXT NOT NULL DEFAULT '[]',
  progress_counters_json TEXT NOT NULL DEFAULT '{}',
  manual_review_decisions_json TEXT NOT NULL DEFAULT '{}',
  payload_json TEXT NOT NULL DEFAULT '{}',
  last_checkpoint_seq INTEGER NOT NULL DEFAULT 0,
  last_successful_checkpoint_at TEXT,
  max_duration_ms INTEGER DEFAULT NULL,
  per_request_timeout_ms INTEGER NOT NULL DEFAULT 15000,
  error_message TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_workflow_jobs_status_updated ON workflow_jobs(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_jobs_type_status ON workflow_jobs(job_type, status);
CREATE INDEX IF NOT EXISTS idx_workflow_jobs_linked ON workflow_jobs(linked_entity_type, linked_entity_id);

CREATE TABLE IF NOT EXISTS workflow_job_checkpoints (
  id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES workflow_jobs(id) ON DELETE CASCADE,
  checkpoint_seq INTEGER NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL,
  current_folder_path TEXT NOT NULL DEFAULT '',
  current_file_path TEXT NOT NULL DEFAULT '',
  progress_counters_json TEXT NOT NULL DEFAULT '{}',
  cursor_snapshot_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_workflow_job_checkpoints_seq ON workflow_job_checkpoints(job_id, checkpoint_seq);
CREATE INDEX IF NOT EXISTS idx_workflow_job_checkpoints_job ON workflow_job_checkpoints(job_id, created_at DESC);

ALTER TABLE drive_discovery_scans ADD COLUMN job_id TEXT;
ALTER TABLE drive_discovery_scans ADD COLUMN current_phase TEXT NOT NULL DEFAULT 'folder_discovery';
ALTER TABLE drive_discovery_scans ADD COLUMN pause_reason TEXT;
ALTER TABLE drive_discovery_scans ADD COLUMN completed_folder_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drive_discovery_scans ADD COLUMN completed_file_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drive_discovery_scans ADD COLUMN pending_file_queue_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drive_discovery_scans ADD COLUMN pagination_cursors_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE drive_discovery_scans ADD COLUMN processed_document_ids_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drive_discovery_scans ADD COLUMN error_retry_records_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE drive_discovery_scans ADD COLUMN manual_review_decisions_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE drive_discovery_scans ADD COLUMN last_checkpoint_seq INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drive_discovery_scans ADD COLUMN last_successful_checkpoint_at TEXT;
CREATE INDEX IF NOT EXISTS idx_drive_discovery_scans_job_id ON drive_discovery_scans(job_id);

ALTER TABLE drive_discovery_items ADD COLUMN retry_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE drive_discovery_items ADD COLUMN last_error_at TEXT;
ALTER TABLE drive_discovery_items ADD COLUMN manual_review_status TEXT NOT NULL DEFAULT 'unreviewed';
ALTER TABLE drive_discovery_items ADD COLUMN manual_review_note TEXT NOT NULL DEFAULT '';

ALTER TABLE ingestion_jobs ADD COLUMN workflow_job_id TEXT;
ALTER TABLE ingestion_jobs ADD COLUMN current_phase TEXT NOT NULL DEFAULT 'queued';
ALTER TABLE ingestion_jobs ADD COLUMN processed_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingestion_jobs ADD COLUMN total_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingestion_jobs ADD COLUMN cursor_index INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ingestion_jobs ADD COLUMN last_checkpoint_at TEXT;
ALTER TABLE ingestion_jobs ADD COLUMN updated_at TEXT;
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_workflow_job ON ingestion_jobs(workflow_job_id);

-- Backfill existing scans into durable checkpoint metadata & linked workflow_jobs
-- without mutating inventory_json, items, or curriculum tables.
UPDATE drive_discovery_scans
SET
  job_id = COALESCE(job_id, 'wjob-' || id),
  current_phase = CASE status
    WHEN 'completed' THEN 'completed'
    WHEN 'cancelled' THEN 'cancelled'
    WHEN 'failed' THEN 'failed'
    WHEN 'paused' THEN 'paused'
    ELSE 'folder_discovery'
  END,
  completed_folder_ids_json = COALESCE(
    (SELECT json_group_array(drive_file_id) FROM drive_discovery_items WHERE scan_id = drive_discovery_scans.id AND item_kind = 'folder'),
    '[]'
  ),
  completed_file_ids_json = COALESCE(
    (SELECT json_group_array(drive_file_id) FROM drive_discovery_items WHERE scan_id = drive_discovery_scans.id AND item_kind = 'file' AND inspection_status != 'pending'),
    '[]'
  ),
  pending_file_queue_json = COALESCE(
    (SELECT json_group_array(drive_file_id) FROM drive_discovery_items WHERE scan_id = drive_discovery_scans.id AND item_kind = 'file' AND inspection_status = 'pending'),
    '[]'
  ),
  processed_document_ids_json = COALESCE(
    (SELECT json_group_array(drive_file_id) FROM drive_discovery_items WHERE scan_id = drive_discovery_scans.id AND item_kind = 'file' AND inspection_status = 'inspected'),
    '[]'
  ),
  last_checkpoint_seq = CASE WHEN last_checkpoint_seq > 0 THEN last_checkpoint_seq ELSE 1 END,
  last_successful_checkpoint_at = COALESCE(last_successful_checkpoint_at, completed_at, updated_at)
WHERE job_id IS NULL OR last_checkpoint_seq = 0;

INSERT OR IGNORE INTO workflow_jobs (
  id,
  job_type,
  linked_entity_type,
  linked_entity_id,
  status,
  current_phase,
  pause_reason,
  requires_google_oauth,
  current_folder_path,
  current_file_path,
  completed_folder_ids_json,
  completed_file_ids_json,
  pending_file_queue_json,
  pagination_cursors_json,
  processed_document_ids_json,
  extraction_results_json,
  classification_results_json,
  error_retry_records_json,
  progress_counters_json,
  manual_review_decisions_json,
  payload_json,
  last_checkpoint_seq,
  last_successful_checkpoint_at,
  max_duration_ms,
  per_request_timeout_ms,
  error_message,
  created_by,
  created_at,
  updated_at,
  completed_at
)
SELECT
  COALESCE(job_id, 'wjob-' || id),
  'drive_discovery',
  'drive_discovery_scan',
  id,
  status,
  current_phase,
  pause_reason,
  1,
  current_path,
  '',
  completed_folder_ids_json,
  completed_file_ids_json,
  pending_file_queue_json,
  pagination_cursors_json,
  processed_document_ids_json,
  '{}',
  '{}',
  error_retry_records_json,
  json_object(
    'foldersScannedCount', folders_scanned_count,
    'filesDiscoveredCount', files_discovered_count,
    'filesInspectedCount', files_inspected_count,
    'filesUnreadableCount', files_unreadable_count
  ),
  manual_review_decisions_json,
  json_object(
    'scanId', id,
    'studyYear', study_year,
    'rootFolderId', root_folder_id,
    'rootFolderUrl', root_folder_url,
    'rootFolderName', root_folder_name
  ),
  last_checkpoint_seq,
  last_successful_checkpoint_at,
  NULL,
  15000,
  error_message,
  created_by,
  created_at,
  updated_at,
  completed_at
FROM drive_discovery_scans;

INSERT OR IGNORE INTO workflow_job_checkpoints (
  id,
  job_id,
  checkpoint_seq,
  phase,
  status,
  current_folder_path,
  current_file_path,
  progress_counters_json,
  cursor_snapshot_json,
  created_at
)
SELECT
  'wchk-' || id || '-1',
  COALESCE(job_id, 'wjob-' || id),
  1,
  current_phase,
  status,
  current_path,
  '',
  json_object(
    'foldersScannedCount', folders_scanned_count,
    'filesDiscoveredCount', files_discovered_count,
    'filesInspectedCount', files_inspected_count,
    'filesUnreadableCount', files_unreadable_count
  ),
  json_object('pendingFoldersJson', pending_folders_json),
  COALESCE(completed_at, updated_at, created_at)
FROM drive_discovery_scans;
