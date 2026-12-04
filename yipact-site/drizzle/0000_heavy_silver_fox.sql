CREATE TABLE `docs` (
	`id` text PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`code` text,
	`info` text NOT NULL,
	FOREIGN KEY (`code`) REFERENCES `rooms`(`code`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `room_docs` ON `docs` (`code`);--> statement-breakpoint
CREATE TABLE `members` (
	`client` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`role` text NOT NULL,
	`joined` text NOT NULL,
	`seen` integer NOT NULL,
	FOREIGN KEY (`code`) REFERENCES `rooms`(`code`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `room_role` ON `members` (`code`,`role`);--> statement-breakpoint
CREATE TABLE `messages` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`req` text NOT NULL,
	`sender` text NOT NULL,
	`source` text NOT NULL,
	`target` text,
	`original` text NOT NULL,
	`created` text NOT NULL,
	`status` text NOT NULL,
	`segments` text,
	`error` text,
	`lease` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`code`) REFERENCES `rooms`(`code`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `request_once` ON `messages` (`code`,`sender`,`req`);--> statement-breakpoint
CREATE INDEX `room_messages` ON `messages` (`code`);--> statement-breakpoint
CREATE TABLE `pages` (
	`doc` text NOT NULL,
	`page` integer NOT NULL,
	`content` text NOT NULL,
	PRIMARY KEY(`doc`, `page`),
	FOREIGN KEY (`doc`) REFERENCES `docs`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `profiles` (
	`client` text PRIMARY KEY NOT NULL,
	`language` text DEFAULT 'zh' NOT NULL,
	`provider` text
);
--> statement-breakpoint
CREATE TABLE `rooms` (
	`code` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sides` (
	`id` text PRIMARY KEY NOT NULL,
	`code` text NOT NULL,
	`owner` text NOT NULL,
	`conversation` text NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`code`) REFERENCES `rooms`(`code`) ON UPDATE no action ON DELETE cascade
);
