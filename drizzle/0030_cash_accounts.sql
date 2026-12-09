ALTER TABLE `accounts` ADD `is_cash` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` ADD `account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `accounts` ADD CONSTRAINT `accounts_cash_chk` CHECK (`accounts`.`is_cash` = 0 OR (`accounts`.`type` = 'asset' AND `accounts`.`is_postable` = 1 AND `accounts`.`is_control` = 0));--> statement-breakpoint
ALTER TABLE `fx_revaluation_lines` ADD CONSTRAINT `fx_reval_lines_account_fk` FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;