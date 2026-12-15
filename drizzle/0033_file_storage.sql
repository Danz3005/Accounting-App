CREATE TABLE `files` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`file_name` varchar(255) NOT NULL,
	`file_size` int unsigned NOT NULL,
	`mime_type` varchar(100) NOT NULL,
	`uploaded_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`storage_key` varchar(300) NOT NULL,
	`status` enum('pending','ready','deleted') NOT NULL DEFAULT 'pending',
	`entity_type` enum('journal_entry','invoice','credit_note','bill','customer','supplier') NOT NULL,
	`entity_id` bigint unsigned NOT NULL,
	`deleted_by` bigint unsigned,
	`deleted_at` datetime(3),
	CONSTRAINT `files_id` PRIMARY KEY(`id`),
	CONSTRAINT `files_storage_key_unique` UNIQUE(`storage_key`)
);
--> statement-breakpoint
ALTER TABLE `files` ADD CONSTRAINT `files_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `files` ADD CONSTRAINT `files_uploaded_by_users_id_fk` FOREIGN KEY (`uploaded_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `files` ADD CONSTRAINT `files_deleted_by_users_id_fk` FOREIGN KEY (`deleted_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `files_entity_idx` ON `files` (`company_id`,`entity_type`,`entity_id`);