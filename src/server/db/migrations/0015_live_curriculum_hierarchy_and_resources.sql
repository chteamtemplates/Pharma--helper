-- Phase 7: Additive live curriculum hierarchy metadata, resources table, and staging publish timestamp.
-- Preserves all existing modules, chapters, demo seeds, questions, exams, user data, and staging tables.

ALTER TABLE modules ADD COLUMN source_draft_id TEXT;
ALTER TABLE modules ADD COLUMN source_manifest_note TEXT NOT NULL DEFAULT '';
ALTER TABLE modules ADD COLUMN promo_origins_json TEXT NOT NULL DEFAULT '[]';

ALTER TABLE chapters ADD COLUMN chapter_kind TEXT NOT NULL DEFAULT 'lecture';
ALTER TABLE chapters ADD COLUMN quality_flags_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE chapters ADD COLUMN provenance_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE chapters ADD COLUMN source_staging_chapter_id TEXT;

ALTER TABLE curriculum_staging_drafts ADD COLUMN published_at TEXT;

CREATE INDEX IF NOT EXISTS idx_modules_source_draft
  ON modules (source_draft_id);

CREATE INDEX IF NOT EXISTS idx_chapters_staging_source
  ON chapters (source_staging_chapter_id);

CREATE TABLE IF NOT EXISTS curriculum_resources (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  resource_kind TEXT NOT NULL CHECK (resource_kind IN ('reference', 'exercise')),
  title TEXT NOT NULL,
  title_ar TEXT NOT NULL DEFAULT '',
  drive_file_id TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  promo_label TEXT,
  web_view_link TEXT,
  curation_note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_curriculum_res_mod_file_kind
  ON curriculum_resources (module_id, drive_file_id, resource_kind);

CREATE INDEX IF NOT EXISTS idx_curriculum_res_mod_kind_active
  ON curriculum_resources (module_id, is_active, resource_kind, sort_order);

CREATE INDEX IF NOT EXISTS idx_curriculum_res_chapter
  ON curriculum_resources (chapter_id);
