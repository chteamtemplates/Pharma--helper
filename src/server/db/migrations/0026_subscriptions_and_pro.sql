-- Phase: Subscriptions & Pro Plan (additive & idempotent, preserving all existing rows)

ALTER TABLE `users` ADD COLUMN `plan_tier` text NOT NULL DEFAULT 'free' CHECK (`plan_tier` IN ('free', 'pro'));
ALTER TABLE `users` ADD COLUMN `pro_expires_at` text;
ALTER TABLE `users` ADD COLUMN `pro_activated_at` text;
ALTER TABLE `users` ADD COLUMN `pro_notes` text;

-- Preserve any existing Pro users from legacy `plan` column
UPDATE `users` SET `plan_tier` = 'pro' WHERE `plan` = 'pro' AND `plan_tier` = 'free';

CREATE TABLE IF NOT EXISTS `subscription_requests` (
  `id` text PRIMARY KEY NOT NULL,
  `reference_code` text NOT NULL UNIQUE,
  `user_id` text NOT NULL,
  `contact_channel` text NOT NULL CHECK (`contact_channel` IN ('telegram', 'email', 'phone', 'other')),
  `contact_handle` text NOT NULL,
  `requested_duration` text,
  `message` text,
  `status` text NOT NULL DEFAULT 'pending' CHECK (`status` IN ('pending', 'approved', 'rejected', 'cancelled')),
  `admin_note` text,
  `reviewed_by` text,
  `reviewed_at` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL,
  FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);

CREATE INDEX IF NOT EXISTS `idx_subscription_requests_user_status`
  ON `subscription_requests` (`user_id`, `status`);

CREATE INDEX IF NOT EXISTS `idx_subscription_requests_status_created`
  ON `subscription_requests` (`status`, `created_at` DESC);
