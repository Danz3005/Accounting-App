CREATE TABLE `tax_estimates` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`year` int unsigned NOT NULL,
	`zakat_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`reliefs` json NOT NULL,
	`tax_charged` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`zakat_paid` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`updated_by` bigint unsigned,
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `tax_estimates_id` PRIMARY KEY(`id`),
	CONSTRAINT `tax_estimates_year_uq` UNIQUE(`company_id`,`year`),
	CONSTRAINT `tax_estimates_year_chk` CHECK(`tax_estimates`.`year` BETWEEN 1900 AND 9999),
	CONSTRAINT `tax_estimates_rate_chk` CHECK(`tax_estimates`.`zakat_rate` >= 0 AND `tax_estimates`.`zakat_rate` <= 100),
	CONSTRAINT `tax_estimates_amounts_chk` CHECK(`tax_estimates`.`tax_charged` >= 0 AND `tax_estimates`.`zakat_paid` >= 0)
);
--> statement-breakpoint
ALTER TABLE `tax_estimates` ADD CONSTRAINT `tax_estimates_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `tax_estimates` ADD CONSTRAINT `tax_estimates_updated_by_users_id_fk` FOREIGN KEY (`updated_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;