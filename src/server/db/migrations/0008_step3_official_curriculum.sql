-- Step 3: Official Algerian Pharmacy Curriculum & Taxonomy
-- Supports university ownership, academic year (1-6), semester (1-2), module, chapter, subchapter,
-- documented provenance/verification status, and safe CSV/JSON import batches with rollback.
-- Preserves all existing synthetic DEMO modules unassigned (university_id = NULL) and never fabricates official data.

CREATE TABLE IF NOT EXISTS curriculum_import_batches (
  id TEXT PRIMARY KEY NOT NULL,
  format TEXT NOT NULL CHECK (format IN ('csv', 'json')),
  source_reference TEXT NOT NULL DEFAULT '',
  source_url TEXT,
  university_id TEXT REFERENCES universities(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'applied' CHECK (status IN ('applied', 'rolled_back')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  created_modules_count INTEGER NOT NULL DEFAULT 0,
  created_chapters_count INTEGER NOT NULL DEFAULT 0,
  created_subchapters_count INTEGER NOT NULL DEFAULT 0,
  manifest_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  rolled_back_at TEXT,
  rollback_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);
CREATE INDEX IF NOT EXISTS idx_curriculum_import_batches_created ON curriculum_import_batches(created_at);

ALTER TABLE modules ADD COLUMN official_name TEXT NOT NULL DEFAULT '';
ALTER TABLE modules ADD COLUMN official_code TEXT;
ALTER TABLE modules ADD COLUMN documented_coefficient REAL;
ALTER TABLE modules ADD COLUMN source_reference TEXT NOT NULL DEFAULT '';
ALTER TABLE modules ADD COLUMN source_url TEXT;
ALTER TABLE modules ADD COLUMN source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE modules ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'draft' CHECK (verification_status IN ('draft', 'in_review', 'verified', 'rejected'));
ALTER TABLE modules ADD COLUMN verified_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE modules ADD COLUMN verified_at TEXT;
ALTER TABLE modules ADD COLUMN verification_note TEXT NOT NULL DEFAULT '';
ALTER TABLE modules ADD COLUMN import_batch_id TEXT REFERENCES curriculum_import_batches(id) ON DELETE SET NULL;

-- Preserve documented coefficients on existing modules (e.g., seeded demo curriculum)
UPDATE modules SET documented_coefficient = coefficient;
UPDATE modules SET university_id = NULL, verification_status = 'draft' WHERE is_demo_seed = 1;

CREATE INDEX IF NOT EXISTS idx_modules_verification_status ON modules(verification_status, is_active);
CREATE INDEX IF NOT EXISTS idx_modules_import_batch ON modules(import_batch_id);
CREATE INDEX IF NOT EXISTS idx_modules_official_code ON modules(official_code);

ALTER TABLE chapters ADD COLUMN parent_chapter_id TEXT REFERENCES chapters(id) ON DELETE CASCADE;
ALTER TABLE chapters ADD COLUMN official_code TEXT;
ALTER TABLE chapters ADD COLUMN source_reference TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL;
ALTER TABLE chapters ADD COLUMN verification_status TEXT NOT NULL DEFAULT 'draft' CHECK (verification_status IN ('draft', 'in_review', 'verified', 'rejected'));
ALTER TABLE chapters ADD COLUMN verified_by TEXT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE chapters ADD COLUMN verified_at TEXT;
ALTER TABLE chapters ADD COLUMN verification_note TEXT NOT NULL DEFAULT '';
ALTER TABLE chapters ADD COLUMN import_batch_id TEXT REFERENCES curriculum_import_batches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_chapters_parent ON chapters(parent_chapter_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_chapters_import_batch ON chapters(import_batch_id);
CREATE INDEX IF NOT EXISTS idx_chapters_verification_status ON chapters(verification_status, is_active);
