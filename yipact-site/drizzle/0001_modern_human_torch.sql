CREATE TABLE `feedback` (
	`id` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL,
	`client_id` text NOT NULL,
	`content` text NOT NULL,
	`email` text NOT NULL,
	`meta` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `members` ADD `memo_content` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `memo_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `members` ADD `memo_updated` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `insights` text;