CREATE TABLE IF NOT EXISTS `anime_entries` (
  `id` text PRIMARY KEY NOT NULL,
  `title` text NOT NULL,
  `season` text,
  `status` text DEFAULT 'planned' NOT NULL,
  `watched` integer,
  `total` integer,
  `rating_x10` integer,
  `note` text,
  `cover` text,
  `sort_order` integer DEFAULT 0 NOT NULL,
  `created_at` integer DEFAULT (strftime('%s', 'now')) NOT NULL,
  `updated_at` integer DEFAULT (strftime('%s', 'now')) NOT NULL
);

CREATE INDEX IF NOT EXISTS `anime_entries_status_sort_idx` ON `anime_entries` (`status`, `sort_order`);
