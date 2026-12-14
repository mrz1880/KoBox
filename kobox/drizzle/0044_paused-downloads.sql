CREATE TABLE `paused_downloads` (
	`username` text NOT NULL,
	`info_hash` text NOT NULL
);--> statement-breakpoint
CREATE UNIQUE INDEX `paused_downloads_username_info_hash_unique` ON `paused_downloads` (`username`,`info_hash`);
