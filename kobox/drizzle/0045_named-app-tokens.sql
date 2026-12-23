CREATE TABLE `app_tokens` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`username` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`issued_at` text NOT NULL,
	`last_used_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `app_tokens_token_hash_unique` ON `app_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `app_tokens_username` ON `app_tokens` (`username`);--> statement-breakpoint
-- the one token a member could hold until now keeps working, named so they can tell it from the next ones
INSERT INTO `app_tokens` (`username`, `name`, `token_hash`, `issued_at`)
	SELECT `username`, 'Existing token', `app_token_hash`, `updated_at` FROM `portal_credentials` WHERE `app_token_hash` IS NOT NULL;--> statement-breakpoint
-- the column stays for a rollback to boot against, but empty: a token revoked here must not work again there
UPDATE `portal_credentials` SET `app_token_hash` = NULL;
