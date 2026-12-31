-- Phase: Smart extraction cache for 1-click Google Drive PDF import into Study Studio
-- Strictly additive & idempotent; never alters or drops existing tables or student rows.
-- Note: `study_sources` is initialized lazily by Study Studio routes, so its additive
-- columns (`source_type`, `resource_id`, `page_count`) are ensured idempotently inside
-- `study-studio-routes.ts` rather than via ALTER TABLE in this migration.

CREATE TABLE IF NOT EXISTS `revision_pdf_cache` (
  `resource_id` text PRIMARY KEY NOT NULL REFERENCES `revision_resources`(`id`) ON UPDATE no action ON DELETE cascade,
  `drive_file_id` text NOT NULL,
  `extracted_text` text NOT NULL,
  `char_count` integer NOT NULL,
  `page_count` integer NOT NULL DEFAULT 0,
  `extracted_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS `idx_revision_pdf_cache_drive_file`
  ON `revision_pdf_cache` (`drive_file_id`);
