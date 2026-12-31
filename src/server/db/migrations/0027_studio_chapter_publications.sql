-- Phase: Admin "Publier sur ce chapitre" (Studio Quiz QCM & Résumé -> Révision Hub)
-- Strictly additive & idempotent; never alters or drops existing questions or student data.
-- Note: `artifact_id` is stored as a logical reference without a hard FK because
-- `study_artifacts` is initialized lazily by Study Studio routes (preserving full
-- compatibility with fresh DBs and `DELETE FROM revision_resources` cascades).

CREATE TABLE IF NOT EXISTS `studio_chapter_publications` (
  `id` text PRIMARY KEY NOT NULL,
  `artifact_id` text,
  `resource_id` text NOT NULL REFERENCES `revision_resources`(`id`) ON UPDATE no action ON DELETE cascade,
  `kind` text NOT NULL CHECK (`kind` IN ('quiz', 'summary')),
  `language` text NOT NULL CHECK (`language` IN ('mix', 'fr', 'ar', 'en')),
  `published_count` integer NOT NULL DEFAULT 0,
  `summary_markdown` text,
  `published_by` text REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS `uq_studio_chapter_pub_artifact_resource`
  ON `studio_chapter_publications` (`artifact_id`, `resource_id`)
  WHERE `artifact_id` IS NOT NULL;

CREATE INDEX IF NOT EXISTS `idx_studio_chapter_pub_resource`
  ON `studio_chapter_publications` (`resource_id`);

CREATE INDEX IF NOT EXISTS `idx_studio_chapter_pub_artifact`
  ON `studio_chapter_publications` (`artifact_id`);

CREATE TABLE IF NOT EXISTS `chapter_published_summaries` (
  `resource_id` text PRIMARY KEY NOT NULL REFERENCES `revision_resources`(`id`) ON UPDATE no action ON DELETE cascade,
  `publication_id` text REFERENCES `studio_chapter_publications`(`id`) ON UPDATE no action ON DELETE set null,
  `artifact_id` text,
  `language` text NOT NULL CHECK (`language` IN ('mix', 'fr', 'ar', 'en')),
  `title` text NOT NULL,
  `summary_markdown` text NOT NULL,
  `payload_json` text,
  `published_by` text REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  `updated_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS `studio_published_questions` (
  `id` text PRIMARY KEY NOT NULL,
  `publication_id` text NOT NULL REFERENCES `studio_chapter_publications`(`id`) ON UPDATE no action ON DELETE cascade,
  `question_id` text NOT NULL REFERENCES `questions`(`id`) ON UPDATE no action ON DELETE cascade,
  `resource_id` text NOT NULL REFERENCES `revision_resources`(`id`) ON UPDATE no action ON DELETE cascade,
  `item_index` integer NOT NULL,
  `item_hash` text NOT NULL,
  `created_at` text NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS `uq_studio_pub_q_resource_hash`
  ON `studio_published_questions` (`resource_id`, `item_hash`);

CREATE UNIQUE INDEX IF NOT EXISTS `uq_studio_pub_q_question`
  ON `studio_published_questions` (`question_id`);

CREATE INDEX IF NOT EXISTS `idx_studio_pub_q_publication`
  ON `studio_published_questions` (`publication_id`);
