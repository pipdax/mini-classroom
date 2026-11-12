CREATE TABLE `domains` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`candidates` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `existing_knowledge` ADD `domain_id` text REFERENCES domains(id);--> statement-breakpoint
ALTER TABLE `existing_knowledge` ADD `domain_locked` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `knowledge_points` ADD `domain_id` text REFERENCES domains(id);--> statement-breakpoint
ALTER TABLE `knowledge_points` ADD `domain_locked` integer DEFAULT false NOT NULL;