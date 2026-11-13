-- 移除联结练习：联结表与历史上生成过的联结练习（含作答和课堂中的位置）一并删除
DROP TABLE `connections`;--> statement-breakpoint
DELETE FROM `attempts` WHERE `item_id` IN (SELECT `id` FROM `items` WHERE `kind` = 'connection');--> statement-breakpoint
DELETE FROM `session_items` WHERE `item_id` IN (SELECT `id` FROM `items` WHERE `kind` = 'connection');--> statement-breakpoint
DELETE FROM `items` WHERE `kind` = 'connection';
