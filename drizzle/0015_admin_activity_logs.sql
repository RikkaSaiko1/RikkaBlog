CREATE TABLE IF NOT EXISTS `admin_activity_logs` (
  `id` text PRIMARY KEY NOT NULL,
  `label` text NOT NULL,
  `summary` text NOT NULL,
  `created_at` integer DEFAULT (strftime('%s', 'now')) NOT NULL
);

CREATE INDEX IF NOT EXISTS `admin_activity_logs_created_at_idx` ON `admin_activity_logs` (`created_at`);
