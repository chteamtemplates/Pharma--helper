CREATE TABLE IF NOT EXISTS question_source_pages (
  id TEXT PRIMARY KEY NOT NULL,
  drive_file_id TEXT NOT NULL,
  page_number INTEGER NOT NULL,
  image_data_url TEXT NOT NULL,
  mime_type TEXT NOT NULL DEFAULT 'image/webp',
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_question_source_pages_file_page
  ON question_source_pages (drive_file_id, page_number);

ALTER TABLE questions ADD COLUMN source_page_image_id TEXT REFERENCES question_source_pages(id) ON DELETE SET NULL;
ALTER TABLE questions ADD COLUMN source_page_number INTEGER;
ALTER TABLE questions ADD COLUMN source_drive_file_id TEXT;
ALTER TABLE questions ADD COLUMN source_secondary_page_image_id TEXT REFERENCES question_source_pages(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_questions_source_page_image
  ON questions (source_page_image_id);
CREATE INDEX IF NOT EXISTS idx_questions_source_drive_file
  ON questions (source_drive_file_id);
