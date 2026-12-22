-- Pharma-Helper Phase 1 Migration: Question content_hash for deterministic duplicate detection

ALTER TABLE questions ADD COLUMN content_hash TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_content_hash
  ON questions(content_hash)
  WHERE content_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_questions_status_type
  ON questions(status, question_type);
