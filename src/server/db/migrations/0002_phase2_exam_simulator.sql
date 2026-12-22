-- Pharma-Helper Phase 2 Migration: Exam Simulator (Fixed Exam Sets, Random Templates, Server Timer)

ALTER TABLE exam_sets ADD COLUMN chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE exam_sets ADD COLUMN study_year INTEGER;
ALTER TABLE exam_sets ADD COLUMN instructions_fr TEXT NOT NULL DEFAULT '';
ALTER TABLE exam_sets ADD COLUMN instructions_ar TEXT NOT NULL DEFAULT '';
ALTER TABLE exam_sets ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE exam_templates ADD COLUMN chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL;
ALTER TABLE exam_templates ADD COLUMN study_year INTEGER;
ALTER TABLE exam_templates ADD COLUMN scoring_mode TEXT NOT NULL DEFAULT 'strict' CHECK (scoring_mode IN ('strict', 'partial'));
ALTER TABLE exam_templates ADD COLUMN is_published INTEGER NOT NULL DEFAULT 1;
ALTER TABLE exam_templates ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';

ALTER TABLE attempts ADD COLUMN scoring_mode TEXT CHECK (scoring_mode IN ('strict', 'partial'));
ALTER TABLE attempts ADD COLUMN exam_metadata_json TEXT;

CREATE INDEX IF NOT EXISTS idx_exam_sets_published_module ON exam_sets(is_published, module_id);
CREATE INDEX IF NOT EXISTS idx_attempts_user_mode_status ON attempts(user_id, mode, status);
