-- Phase 6: Additive staging curation hierarchy, reference/exercise resources, and reversible change manifests.
-- Preserves all live official curriculum, questions, discovery scans, checkpoints, and existing staging rows.

ALTER TABLE curriculum_staging_chapters ADD COLUMN parent_staging_chapter_id TEXT;
ALTER TABLE curriculum_staging_chapters ADD COLUMN chapter_kind TEXT NOT NULL DEFAULT 'lecture';
ALTER TABLE curriculum_staging_chapters ADD COLUMN curation_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE curriculum_staging_chapters ADD COLUMN superseded_by_chapter_id TEXT;
ALTER TABLE curriculum_staging_chapters ADD COLUMN resolution_note TEXT NOT NULL DEFAULT '';
ALTER TABLE curriculum_staging_chapters ADD COLUMN quality_flags_json TEXT NOT NULL DEFAULT '[]';

CREATE INDEX IF NOT EXISTS idx_staging_chap_parent
  ON curriculum_staging_chapters (parent_staging_chapter_id, sort_order);

CREATE INDEX IF NOT EXISTS idx_staging_chap_status
  ON curriculum_staging_chapters (draft_id, curation_status);

CREATE TABLE IF NOT EXISTS curriculum_staging_resources (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES curriculum_staging_drafts(id) ON DELETE CASCADE,
  staging_module_id TEXT NOT NULL REFERENCES curriculum_staging_modules(id) ON DELETE CASCADE,
  linked_staging_chapter_id TEXT REFERENCES curriculum_staging_chapters(id) ON DELETE SET NULL,
  resource_kind TEXT NOT NULL CHECK (resource_kind IN ('reference', 'exercise')),
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL DEFAULT '',
  drive_file_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  path_text TEXT NOT NULL DEFAULT '',
  promo_label TEXT,
  web_view_link TEXT,
  inspection_status TEXT NOT NULL DEFAULT 'inspected',
  curation_note TEXT NOT NULL DEFAULT '',
  source_evidence_json TEXT NOT NULL DEFAULT '{}',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_res_mod_file_kind
  ON curriculum_staging_resources (staging_module_id, drive_file_id, resource_kind);

CREATE INDEX IF NOT EXISTS idx_staging_res_draft_mod
  ON curriculum_staging_resources (draft_id, staging_module_id, resource_kind, sort_order);

CREATE TABLE IF NOT EXISTS curriculum_staging_manifests (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES curriculum_staging_drafts(id) ON DELETE CASCADE,
  manifest_key TEXT NOT NULL,
  phase TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'reverted')),
  actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  summary_json TEXT NOT NULL DEFAULT '{}',
  operations_json TEXT NOT NULL DEFAULT '[]',
  before_snapshot_json TEXT NOT NULL DEFAULT '{}',
  after_summary_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reverted_at TEXT,
  reverted_by TEXT REFERENCES users(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_staging_manifests_draft
  ON curriculum_staging_manifests (draft_id, created_at);

CREATE INDEX IF NOT EXISTS idx_staging_manifests_draft_key
  ON curriculum_staging_manifests (draft_id, manifest_key, status);
