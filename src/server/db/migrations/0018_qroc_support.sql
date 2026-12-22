-- Phase 9.1: Additive QROC support across questions, FTS, attempt/revision/retry responses, and question_source_triage
-- migration:disable_foreign_keys

DROP TRIGGER IF EXISTS trg_questions_fts_insert;
DROP TRIGGER IF EXISTS trg_questions_fts_update;
DROP TRIGGER IF EXISTS trg_questions_fts_delete;

CREATE TABLE questions_new (
  id TEXT PRIMARY KEY NOT NULL,
  module_id TEXT NOT NULL REFERENCES modules(id) ON DELETE CASCADE,
  chapter_id TEXT REFERENCES chapters(id) ON DELETE SET NULL,
  question_type TEXT NOT NULL CHECK (question_type IN ('QCS', 'QCM', 'QROC')),
  scoring_mode TEXT NOT NULL DEFAULT 'strict' CHECK (scoring_mode IN ('strict', 'partial')),
  language TEXT NOT NULL DEFAULT 'fr' CHECK (language IN ('fr', 'ar')),
  stem TEXT NOT NULL,
  model_answer TEXT NOT NULL DEFAULT '',
  keywords_json TEXT NOT NULL DEFAULT '[]',
  explanation TEXT NOT NULL DEFAULT '',
  difficulty INTEGER NOT NULL DEFAULT 3 CHECK (difficulty BETWEEN 1 AND 5),
  source_document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
  source_page INTEGER,
  source_question_ref TEXT,
  content_hash TEXT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'in_review', 'published', 'flagged', 'retired')),
  version INTEGER NOT NULL DEFAULT 1,
  verified_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  verified_at TEXT,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO questions_new (
  id,
  module_id,
  chapter_id,
  question_type,
  scoring_mode,
  language,
  stem,
  model_answer,
  keywords_json,
  explanation,
  difficulty,
  source_document_id,
  source_page,
  source_question_ref,
  content_hash,
  status,
  version,
  verified_by,
  verified_at,
  created_by,
  created_at,
  updated_at
)
SELECT
  id,
  module_id,
  chapter_id,
  question_type,
  scoring_mode,
  language,
  stem,
  '' AS model_answer,
  '[]' AS keywords_json,
  explanation,
  difficulty,
  source_document_id,
  source_page,
  source_question_ref,
  content_hash,
  status,
  version,
  verified_by,
  verified_at,
  created_by,
  created_at,
  updated_at
FROM questions;

DROP TABLE questions;
ALTER TABLE questions_new RENAME TO questions;

CREATE INDEX IF NOT EXISTS idx_questions_module_status ON questions(module_id, status);
CREATE INDEX IF NOT EXISTS idx_questions_chapter_status ON questions(chapter_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_content_hash
  ON questions(content_hash)
  WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_questions_status_type
  ON questions(status, question_type);

DROP TABLE IF EXISTS questions_fts;
CREATE VIRTUAL TABLE questions_fts USING fts5(
  question_id UNINDEXED,
  module_id UNINDEXED,
  stem,
  model_answer,
  explanation,
  tokenize='unicode61 remove_diacritics 2'
);

INSERT INTO questions_fts(question_id, module_id, stem, model_answer, explanation)
SELECT id, module_id, stem, model_answer, explanation FROM questions;

CREATE TRIGGER trg_questions_fts_insert AFTER INSERT ON questions BEGIN
  INSERT INTO questions_fts(question_id, module_id, stem, model_answer, explanation)
  VALUES (new.id, new.module_id, new.stem, new.model_answer, new.explanation);
END;

CREATE TRIGGER trg_questions_fts_update AFTER UPDATE ON questions BEGIN
  DELETE FROM questions_fts WHERE question_id = old.id;
  INSERT INTO questions_fts(question_id, module_id, stem, model_answer, explanation)
  VALUES (new.id, new.module_id, new.stem, new.model_answer, new.explanation);
END;

CREATE TRIGGER trg_questions_fts_delete AFTER DELETE ON questions BEGIN
  DELETE FROM questions_fts WHERE question_id = old.id;
END;

-- Rebuild question_source_triage to include 'approved_for_qroc'
CREATE TABLE question_source_triage_new (
  id TEXT PRIMARY KEY NOT NULL,
  scan_id TEXT NOT NULL REFERENCES drive_discovery_scans(id) ON DELETE CASCADE,
  drive_file_id TEXT NOT NULL,
  triage_status TEXT NOT NULL DEFAULT 'pending_triage' CHECK (
    triage_status IN (
      'pending_triage',
      'approved_for_extraction',
      'approved_for_qroc',
      'excluded_external_paces',
      'excluded_lecture_false_positive',
      'excluded_no_answer_key',
      'needs_ocr'
    )
  ),
  target_module_code TEXT,
  notes TEXT NOT NULL DEFAULT '',
  updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  last_extracted_at TEXT,
  last_extraction_job_id TEXT,
  extracted_questions_inserted INTEGER NOT NULL DEFAULT 0,
  extracted_duplicates_skipped INTEGER NOT NULL DEFAULT 0,
  extracted_needs_key_count INTEGER NOT NULL DEFAULT 0,
  last_extraction_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT INTO question_source_triage_new (
  id,
  scan_id,
  drive_file_id,
  triage_status,
  target_module_code,
  notes,
  updated_by,
  last_extracted_at,
  last_extraction_job_id,
  extracted_questions_inserted,
  extracted_duplicates_skipped,
  extracted_needs_key_count,
  last_extraction_error,
  created_at,
  updated_at
)
SELECT
  id,
  scan_id,
  drive_file_id,
  triage_status,
  target_module_code,
  notes,
  updated_by,
  last_extracted_at,
  last_extraction_job_id,
  extracted_questions_inserted,
  extracted_duplicates_skipped,
  extracted_needs_key_count,
  last_extraction_error,
  created_at,
  updated_at
FROM question_source_triage;

DROP TABLE question_source_triage;
ALTER TABLE question_source_triage_new RENAME TO question_source_triage;

CREATE UNIQUE INDEX IF NOT EXISTS uq_qsource_triage_scan_file
  ON question_source_triage (scan_id, drive_file_id);
CREATE INDEX IF NOT EXISTS idx_qsource_triage_scan_status
  ON question_source_triage (scan_id, triage_status);

-- Store student free-text responses for QROC in attempts, revision sessions, and mistake retries
ALTER TABLE attempt_items ADD COLUMN student_answer_text TEXT;
ALTER TABLE revision_session_items ADD COLUMN student_answer_text TEXT;
ALTER TABLE mistake_retry_logs ADD COLUMN student_answer_text TEXT;
