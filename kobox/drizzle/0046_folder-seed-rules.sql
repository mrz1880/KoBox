CREATE TABLE `folder_seed_rules` (
	`username` text NOT NULL,
	`label` text NOT NULL,
	`ratio_milli` integer,
	`days` integer NOT NULL,
	`at_most_days` integer,
	PRIMARY KEY(`username`, `label`)
);
--> statement-breakpoint
ALTER TABLE `cleanup_candidates` ADD `label` text;--> statement-breakpoint
ALTER TABLE `cleanup_snapshots` ADD `rule_at_most_days` integer;--> statement-breakpoint
ALTER TABLE `cleanup_snapshots` ADD `rule_folders` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `space_preferences` ADD `own_rule_at_most_days` integer;