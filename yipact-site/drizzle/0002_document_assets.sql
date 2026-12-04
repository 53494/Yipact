CREATE TABLE `document_assets` (
	`doc` text NOT NULL,
	`kind` text NOT NULL,
	`part` integer NOT NULL,
	`content` text NOT NULL,
	PRIMARY KEY(`doc`, `kind`, `part`),
	FOREIGN KEY (`doc`) REFERENCES `docs`(`id`) ON UPDATE no action ON DELETE cascade
);
