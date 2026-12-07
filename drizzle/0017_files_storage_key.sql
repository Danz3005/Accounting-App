ALTER TABLE `files` ADD `storage_key` varchar(300) NOT NULL;--> statement-breakpoint
ALTER TABLE `files` ADD CONSTRAINT `files_storage_key_unique` UNIQUE(`storage_key`);