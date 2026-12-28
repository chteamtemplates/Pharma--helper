ALTER TABLE `users` ADD COLUMN `google_id` text;
CREATE UNIQUE INDEX IF NOT EXISTS `uq_users_google_id` ON `users` (`google_id`) WHERE `google_id` IS NOT NULL;

CREATE TABLE IF NOT EXISTS `contact_messages` (
  `id` text PRIMARY KEY NOT NULL,
  `user_id` text,
  `name` text NOT NULL,
  `email` text NOT NULL,
  `subject` text NOT NULL,
  `message` text NOT NULL,
  `created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);

CREATE INDEX IF NOT EXISTS `idx_contact_messages_created_at` ON `contact_messages` (`created_at`);
CREATE INDEX IF NOT EXISTS `idx_contact_messages_email` ON `contact_messages` (`email`);
