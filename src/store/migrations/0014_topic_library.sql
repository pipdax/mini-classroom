CREATE TABLE `topic_cheatsheets` (
	`topic_id` text PRIMARY KEY NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`entries` text DEFAULT '[]' NOT NULL,
	`requested_point_ids` text DEFAULT '[]' NOT NULL,
	`updated_at` integer NOT NULL,
	`last_error` text,
	FOREIGN KEY (`topic_id`) REFERENCES `topics`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `items` ADD `imported` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `knowledge_points` ADD `first_lesson_id` text;
--> statement-breakpoint
UPDATE `knowledge_points` SET `first_lesson_id` = (
  SELECT i.id FROM items i
  LEFT JOIN session_items si ON si.item_id = i.id
  LEFT JOIN sessions s ON s.id = si.session_id
  WHERE i.knowledge_point_id = knowledge_points.id AND i.kind = 'lesson' AND i.status != 'void'
  ORDER BY COALESCE(s.started_at, i.created_at), i.created_at, i.rowid
  LIMIT 1
);
--> statement-breakpoint
UPDATE `jobs` SET `status` = 'done'
WHERE `type` = 'generate_cheatsheet' AND `status` IN ('pending', 'running');
