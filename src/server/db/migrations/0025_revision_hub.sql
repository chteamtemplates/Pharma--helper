-- Phase 1: Révision Hub (additive & idempotent, preserving existing modules, questions, and rows)

-- Extend existing modules table with optional Révision Hub metadata columns
ALTER TABLE `modules` ADD COLUMN `slug` text;
ALTER TABLE `modules` ADD COLUMN `hours_cours` integer;
ALTER TABLE `modules` ADD COLUMN `hours_td` integer;
CREATE UNIQUE INDEX IF NOT EXISTS `uq_modules_slug` ON `modules` (`slug`) WHERE `slug` IS NOT NULL;

-- Google Drive-backed revision resources (PDF, PPTX, DOCX, HTML — no binary blobs stored in DB)
CREATE TABLE IF NOT EXISTS `revision_resources` (
  `id` text PRIMARY KEY NOT NULL,
  `module_id` text NOT NULL,
  `type` text NOT NULL CHECK (`type` IN ('cours', 'td', 'tp', 'exam', 'qcm_bank')),
  `title` text NOT NULL,
  `chapter_order` integer NOT NULL DEFAULT 0,
  `exam_year` integer,
  `session_type` text CHECK (`session_type` IS NULL OR `session_type` IN ('normale', 'rattrapage')),
  `file_url` text NOT NULL,
  `preview_url` text,
  `download_url` text,
  `correction_url` text,
  `file_format` text NOT NULL DEFAULT 'pdf' CHECK (`file_format` IN ('pdf', 'pptx', 'docx', 'html', 'other')),
  `file_size_mb` real,
  `is_scanned` integer NOT NULL DEFAULT 0,
  `is_external_shared` integer NOT NULL DEFAULT 0,
  `summary_md` text,
  `is_published` integer NOT NULL DEFAULT 1,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (`module_id`) REFERENCES `modules`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `idx_revision_resources_module_type_order` ON `revision_resources` (`module_id`, `type`, `chapter_order`);
CREATE INDEX IF NOT EXISTS `idx_revision_resources_module_published` ON `revision_resources` (`module_id`, `is_published`);

-- Existing questions table already has module_id; safely add nullable resource_id link
ALTER TABLE `questions` ADD COLUMN `resource_id` text REFERENCES `revision_resources`(`id`) ON DELETE set null;
CREATE INDEX IF NOT EXISTS `idx_questions_resource_id` ON `questions` (`resource_id`);

-- Per-user completion progress on revision resources
CREATE TABLE IF NOT EXISTS `user_resource_progress` (
  `user_id` text NOT NULL,
  `resource_id` text NOT NULL,
  `status` text NOT NULL DEFAULT 'todo' CHECK (`status` IN ('todo', 'done')),
  `last_opened_at` text,
  `completed_at` text,
  PRIMARY KEY (`user_id`, `resource_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`resource_id`) REFERENCES `revision_resources`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `idx_user_resource_progress_resource` ON `user_resource_progress` (`resource_id`);

-- Per-user question error bank & bookmark state (powers Révision Hub Error Bank)
CREATE TABLE IF NOT EXISTS `user_question_state` (
  `user_id` text NOT NULL,
  `question_id` text NOT NULL,
  `wrong_count` integer NOT NULL DEFAULT 0,
  `correct_count` integer NOT NULL DEFAULT 0,
  `is_bookmarked` integer NOT NULL DEFAULT 0,
  `last_attempt_at` text,
  PRIMARY KEY (`user_id`, `question_id`),
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
  FOREIGN KEY (`question_id`) REFERENCES `questions`(`id`) ON UPDATE no action ON DELETE cascade
);
CREATE INDEX IF NOT EXISTS `idx_user_question_state_user_wrong` ON `user_question_state` (`user_id`, `wrong_count`);
CREATE INDEX IF NOT EXISTS `idx_user_question_state_user_bookmarked` ON `user_question_state` (`user_id`, `is_bookmarked`);
