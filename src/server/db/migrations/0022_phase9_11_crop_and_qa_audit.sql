-- Phase 9.11: Additive non-destructive per-question crop viewport and AI QA audit metadata
ALTER TABLE questions ADD COLUMN source_page_crop_json TEXT;
ALTER TABLE questions ADD COLUMN qa_audit_json TEXT;
