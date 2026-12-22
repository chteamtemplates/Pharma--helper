-- Phase 8.2: Track extraction runs and counts per triaged Drive source file (strictly additive)

ALTER TABLE question_source_triage ADD COLUMN last_extracted_at TEXT;
ALTER TABLE question_source_triage ADD COLUMN last_extraction_job_id TEXT;
ALTER TABLE question_source_triage ADD COLUMN extracted_questions_inserted INTEGER NOT NULL DEFAULT 0;
ALTER TABLE question_source_triage ADD COLUMN extracted_duplicates_skipped INTEGER NOT NULL DEFAULT 0;
ALTER TABLE question_source_triage ADD COLUMN extracted_needs_key_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE question_source_triage ADD COLUMN last_extraction_error TEXT NOT NULL DEFAULT '';
