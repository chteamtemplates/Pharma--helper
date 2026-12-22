-- Phase 5: Additive migration for semester_status ('s1', 's2', 'annual', 'unconfirmed')
-- and isolated curriculum staging draft tables (independent of live official curriculum).

ALTER TABLE modules
  ADD COLUMN semester_status TEXT NOT NULL DEFAULT 's1'
  CHECK (semester_status IN ('s1', 's2', 'annual', 'unconfirmed'));

ALTER TABLE modules
  ADD COLUMN semester_evidence_note TEXT NOT NULL DEFAULT '';

-- Backfill semester_status on existing modules from their existing semester column
UPDATE modules
SET semester_status = CASE WHEN semester = 2 THEN 's2' ELSE 's1' END;

CREATE INDEX IF NOT EXISTS idx_modules_year_sem_status
  ON modules(study_year, semester_status, university_id);

-- Isolated Curriculum Staging Draft Infrastructure
CREATE TABLE IF NOT EXISTS curriculum_staging_drafts (
  id TEXT PRIMARY KEY NOT NULL,
  scan_id TEXT REFERENCES drive_discovery_scans(id) ON DELETE SET NULL,
  study_year INTEGER NOT NULL CHECK (study_year BETWEEN 1 AND 6),
  title TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_review' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected', 'archived')),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  question_extraction_status TEXT NOT NULL DEFAULT 'deferred' CHECK (question_extraction_status IN ('deferred', 'pending', 'completed')),
  source_reference TEXT NOT NULL DEFAULT '',
  source_url TEXT,
  summary_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_staging_drafts_year_status
  ON curriculum_staging_drafts(study_year, status, created_at);

CREATE TABLE IF NOT EXISTS curriculum_staging_modules (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES curriculum_staging_drafts(id) ON DELETE CASCADE,
  normalized_key TEXT NOT NULL,
  proposed_code TEXT NOT NULL,
  official_name TEXT NOT NULL DEFAULT '',
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL DEFAULT '',
  study_year INTEGER NOT NULL CHECK (study_year BETWEEN 1 AND 6),
  semester INTEGER CHECK (semester IS NULL OR semester IN (1, 2)),
  semester_status TEXT NOT NULL DEFAULT 'unconfirmed' CHECK (semester_status IN ('s1', 's2', 'annual', 'unconfirmed')),
  semester_evidence_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in_review' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected')),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  promos_json TEXT NOT NULL DEFAULT '[]',
  promo_breakdown_json TEXT NOT NULL DEFAULT '[]',
  demo_mapping_json TEXT,
  source_files_json TEXT NOT NULL DEFAULT '[]',
  evidence_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_mod_draft_key
  ON curriculum_staging_modules(draft_id, normalized_key);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_mod_draft_code
  ON curriculum_staging_modules(draft_id, proposed_code);
CREATE INDEX IF NOT EXISTS idx_staging_mod_draft_sort
  ON curriculum_staging_modules(draft_id, sort_order);

CREATE TABLE IF NOT EXISTS curriculum_staging_chapters (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES curriculum_staging_drafts(id) ON DELETE CASCADE,
  staging_module_id TEXT NOT NULL REFERENCES curriculum_staging_modules(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title_fr TEXT NOT NULL,
  title_ar TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'in_review' CHECK (status IN ('draft', 'in_review', 'approved', 'rejected')),
  is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
  is_active INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0, 1)),
  sort_order INTEGER NOT NULL DEFAULT 0,
  curation_action TEXT NOT NULL DEFAULT 'kept' CHECK (curation_action IN ('kept', 'reassigned', 'deduplicated', 'normalized', 'merged_with_supporting_fragments')),
  curation_note TEXT NOT NULL DEFAULT '',
  original_extracted_titles_json TEXT NOT NULL DEFAULT '[]',
  promo_origins_json TEXT NOT NULL DEFAULT '[]',
  source_file_ids_json TEXT NOT NULL DEFAULT '[]',
  source_filenames_json TEXT NOT NULL DEFAULT '[]',
  source_evidence_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_chap_mod_slug
  ON curriculum_staging_chapters(staging_module_id, slug);
CREATE INDEX IF NOT EXISTS idx_staging_chap_draft_mod
  ON curriculum_staging_chapters(draft_id, staging_module_id, sort_order);

CREATE TABLE IF NOT EXISTS curriculum_staging_review_items (
  id TEXT PRIMARY KEY NOT NULL,
  draft_id TEXT NOT NULL REFERENCES curriculum_staging_drafts(id) ON DELETE CASCADE,
  item_kind TEXT NOT NULL CHECK (item_kind IN ('excluded', 'uncertain')),
  decision_status TEXT NOT NULL CHECK (decision_status IN ('excluded_from_year', 'pending_manual_review', 'resolved_included', 'resolved_excluded')),
  drive_file_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  path_text TEXT NOT NULL,
  promo_label TEXT,
  tentative_module_name TEXT,
  inspection_status TEXT NOT NULL,
  web_view_link TEXT,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_staging_review_draft_file
  ON curriculum_staging_review_items(draft_id, drive_file_id);
CREATE INDEX IF NOT EXISTS idx_staging_review_draft_kind
  ON curriculum_staging_review_items(draft_id, item_kind, decision_status);
