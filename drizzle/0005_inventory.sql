CREATE TABLE `company_features` (
	`company_id` bigint unsigned NOT NULL,
	`feature` enum('inventory') NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`enabled_by` bigint unsigned,
	CONSTRAINT `company_features_company_id_feature_pk` PRIMARY KEY(`company_id`,`feature`)
);
--> statement-breakpoint
CREATE TABLE `item_stock` (
	`item_id` bigint unsigned NOT NULL,
	`location_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `item_stock_item_id_location_id_pk` PRIMARY KEY(`item_id`,`location_id`),
	CONSTRAINT `item_stock_qty_chk` CHECK(`item_stock`.`quantity` >= 0)
);
--> statement-breakpoint
CREATE TABLE `items` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`sku` varchar(50),
	`name` varchar(200) NOT NULL,
	`description` varchar(500),
	`unit` varchar(20) NOT NULL DEFAULT 'each',
	`sale_price` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`tax_rate` decimal(7,4) NOT NULL DEFAULT '0.0000',
	`revenue_account_id` bigint unsigned,
	`track_stock` boolean NOT NULL DEFAULT false,
	`reorder_level` decimal(19,4),
	`quantity_on_hand` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`inventory_value` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `items_id` PRIMARY KEY(`id`),
	CONSTRAINT `items_company_sku_uq` UNIQUE(`company_id`,`sku`),
	CONSTRAINT `items_stock_chk` CHECK(`items`.`quantity_on_hand` >= 0 AND `items`.`inventory_value` >= 0 AND (`items`.`quantity_on_hand` > 0 OR `items`.`inventory_value` = 0)
        AND (`items`.`track_stock` = 1 OR `items`.`quantity_on_hand` = 0) AND `items`.`sale_price` >= 0
        AND `items`.`tax_rate` >= 0 AND `items`.`tax_rate` <= 100)
);
--> statement-breakpoint
CREATE TABLE `locations` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`code` varchar(20) NOT NULL,
	`name` varchar(100) NOT NULL,
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `locations_id` PRIMARY KEY(`id`),
	CONSTRAINT `locations_company_code_uq` UNIQUE(`company_id`,`code`)
);
--> statement-breakpoint
CREATE TABLE `stock_adjustment_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`adjustment_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`item_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`value` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`expected_quantity` decimal(19,4),
	`counted_quantity` decimal(19,4),
	CONSTRAINT `stock_adjustment_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_adjustment_lines_line_uq` UNIQUE(`adjustment_id`,`line_no`),
	CONSTRAINT `stock_adjustment_lines_qty_chk` CHECK(`stock_adjustment_lines`.`quantity` <> 0)
);
--> statement-breakpoint
CREATE TABLE `stock_adjustments` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`adjustment_number` int unsigned NOT NULL,
	`kind` enum('adjustment','count','opening') NOT NULL DEFAULT 'adjustment',
	`location_id` bigint unsigned NOT NULL,
	`adjustment_date` date NOT NULL,
	`reason` varchar(500) NOT NULL,
	`offset_account_id` bigint unsigned,
	`value_change` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `stock_adjustments_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_adjustments_company_number_uq` UNIQUE(`company_id`,`adjustment_number`)
);
--> statement-breakpoint
CREATE TABLE `stock_moves` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`item_id` bigint unsigned NOT NULL,
	`location_id` bigint unsigned NOT NULL,
	`move_date` date NOT NULL,
	`kind` enum('receipt','receipt_void','sale','sale_void','adjustment','transfer_out','transfer_in') NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`value` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`receipt_id` bigint unsigned,
	`invoice_id` bigint unsigned,
	`adjustment_id` bigint unsigned,
	`transfer_id` bigint unsigned,
	`journal_entry_id` bigint unsigned,
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `stock_moves_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_moves_qty_chk` CHECK(`stock_moves`.`quantity` <> 0)
);
--> statement-breakpoint
CREATE TABLE `stock_receipt_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`receipt_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`item_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	`unit_cost` decimal(19,4) NOT NULL,
	`amount` decimal(19,4) NOT NULL DEFAULT '0.0000',
	CONSTRAINT `stock_receipt_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_receipt_lines_line_uq` UNIQUE(`receipt_id`,`line_no`),
	CONSTRAINT `stock_receipt_lines_values_chk` CHECK(`stock_receipt_lines`.`quantity` > 0 AND `stock_receipt_lines`.`unit_cost` >= 0 AND `stock_receipt_lines`.`amount` >= 0)
);
--> statement-breakpoint
CREATE TABLE `stock_receipts` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`receipt_number` int unsigned,
	`status` enum('draft','posted','void') NOT NULL DEFAULT 'draft',
	`supplier_id` bigint unsigned NOT NULL,
	`location_id` bigint unsigned NOT NULL,
	`receipt_date` date NOT NULL,
	`reference` varchar(100),
	`notes` varchar(2000),
	`credit_account_id` bigint unsigned NOT NULL,
	`total` decimal(19,4) NOT NULL DEFAULT '0.0000',
	`journal_entry_id` bigint unsigned,
	`void_entry_id` bigint unsigned,
	`posted_at` datetime(3),
	`voided_at` datetime(3),
	`created_by` bigint unsigned,
	`posted_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `stock_receipts_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_receipts_company_number_uq` UNIQUE(`company_id`,`receipt_number`),
	CONSTRAINT `stock_receipts_status_chk` CHECK((`stock_receipts`.`status` = 'draft' AND `stock_receipts`.`receipt_number` IS NULL AND `stock_receipts`.`journal_entry_id` IS NULL)
        OR (`stock_receipts`.`status` = 'posted' AND `stock_receipts`.`receipt_number` IS NOT NULL AND `stock_receipts`.`journal_entry_id` IS NOT NULL AND `stock_receipts`.`void_entry_id` IS NULL)
        OR (`stock_receipts`.`status` = 'void' AND `stock_receipts`.`receipt_number` IS NOT NULL AND `stock_receipts`.`journal_entry_id` IS NOT NULL AND `stock_receipts`.`void_entry_id` IS NOT NULL)),
	CONSTRAINT `stock_receipts_total_chk` CHECK(`stock_receipts`.`total` >= 0)
);
--> statement-breakpoint
CREATE TABLE `stock_transfer_lines` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`transfer_id` bigint unsigned NOT NULL,
	`line_no` smallint unsigned NOT NULL,
	`item_id` bigint unsigned NOT NULL,
	`quantity` decimal(19,4) NOT NULL,
	CONSTRAINT `stock_transfer_lines_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_transfer_lines_line_uq` UNIQUE(`transfer_id`,`line_no`),
	CONSTRAINT `stock_transfer_lines_qty_chk` CHECK(`stock_transfer_lines`.`quantity` > 0)
);
--> statement-breakpoint
CREATE TABLE `stock_transfers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`transfer_number` int unsigned NOT NULL,
	`from_location_id` bigint unsigned NOT NULL,
	`to_location_id` bigint unsigned NOT NULL,
	`transfer_date` date NOT NULL,
	`notes` varchar(500),
	`created_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `stock_transfers_id` PRIMARY KEY(`id`),
	CONSTRAINT `stock_transfers_company_number_uq` UNIQUE(`company_id`,`transfer_number`),
	CONSTRAINT `stock_transfers_locations_chk` CHECK(`stock_transfers`.`from_location_id` <> `stock_transfers`.`to_location_id`)
);
--> statement-breakpoint
CREATE TABLE `suppliers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`company_id` bigint unsigned NOT NULL,
	`name` varchar(200) NOT NULL,
	`email` varchar(254),
	`phone` varchar(50),
	`address` varchar(1000),
	`tax_id` varchar(50),
	`is_active` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `suppliers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `accounts` ADD `is_control` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `inventory_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `cogs_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `adjustment_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `payable_account_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_receipt_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_adjustment_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `companies` ADD `next_transfer_number` int unsigned DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD `item_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `invoices` ADD `location_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `company_features` ADD CONSTRAINT `company_features_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `company_features` ADD CONSTRAINT `company_features_enabled_by_users_id_fk` FOREIGN KEY (`enabled_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `item_stock` ADD CONSTRAINT `item_stock_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `item_stock` ADD CONSTRAINT `item_stock_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `items` ADD CONSTRAINT `items_revenue_account_id_accounts_id_fk` FOREIGN KEY (`revenue_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `locations` ADD CONSTRAINT `locations_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustment_lines` ADD CONSTRAINT `stock_adjustment_lines_adjustment_id_stock_adjustments_id_fk` FOREIGN KEY (`adjustment_id`) REFERENCES `stock_adjustments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustment_lines` ADD CONSTRAINT `stock_adjustment_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_offset_account_id_accounts_id_fk` FOREIGN KEY (`offset_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_adjustments` ADD CONSTRAINT `stock_adjustments_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_receipt_id_stock_receipts_id_fk` FOREIGN KEY (`receipt_id`) REFERENCES `stock_receipts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_invoice_id_invoices_id_fk` FOREIGN KEY (`invoice_id`) REFERENCES `invoices`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_adjustment_id_stock_adjustments_id_fk` FOREIGN KEY (`adjustment_id`) REFERENCES `stock_adjustments`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_transfer_id_stock_transfers_id_fk` FOREIGN KEY (`transfer_id`) REFERENCES `stock_transfers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipt_lines` ADD CONSTRAINT `stock_receipt_lines_receipt_id_stock_receipts_id_fk` FOREIGN KEY (`receipt_id`) REFERENCES `stock_receipts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipt_lines` ADD CONSTRAINT `stock_receipt_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_supplier_id_suppliers_id_fk` FOREIGN KEY (`supplier_id`) REFERENCES `suppliers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_credit_account_id_accounts_id_fk` FOREIGN KEY (`credit_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_journal_entry_id_journal_entries_id_fk` FOREIGN KEY (`journal_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_void_entry_id_journal_entries_id_fk` FOREIGN KEY (`void_entry_id`) REFERENCES `journal_entries`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_receipts` ADD CONSTRAINT `stock_receipts_posted_by_users_id_fk` FOREIGN KEY (`posted_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfer_lines` ADD CONSTRAINT `stock_transfer_lines_transfer_id_stock_transfers_id_fk` FOREIGN KEY (`transfer_id`) REFERENCES `stock_transfers`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfer_lines` ADD CONSTRAINT `stock_transfer_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfers` ADD CONSTRAINT `stock_transfers_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfers` ADD CONSTRAINT `stock_transfers_from_location_id_locations_id_fk` FOREIGN KEY (`from_location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfers` ADD CONSTRAINT `stock_transfers_to_location_id_locations_id_fk` FOREIGN KEY (`to_location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `stock_transfers` ADD CONSTRAINT `stock_transfers_created_by_users_id_fk` FOREIGN KEY (`created_by`) REFERENCES `users`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `suppliers` ADD CONSTRAINT `suppliers_company_id_companies_id_fk` FOREIGN KEY (`company_id`) REFERENCES `companies`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `item_stock_location_idx` ON `item_stock` (`location_id`);--> statement-breakpoint
CREATE INDEX `items_company_name_idx` ON `items` (`company_id`,`name`);--> statement-breakpoint
CREATE INDEX `stock_moves_item_idx` ON `stock_moves` (`item_id`,`id`);--> statement-breakpoint
CREATE INDEX `stock_moves_company_date_idx` ON `stock_moves` (`company_id`,`move_date`);--> statement-breakpoint
CREATE INDEX `stock_moves_invoice_idx` ON `stock_moves` (`invoice_id`);--> statement-breakpoint
CREATE INDEX `stock_moves_receipt_idx` ON `stock_moves` (`receipt_id`);--> statement-breakpoint
CREATE INDEX `stock_receipts_company_status_idx` ON `stock_receipts` (`company_id`,`status`);--> statement-breakpoint
CREATE INDEX `suppliers_company_name_idx` ON `suppliers` (`company_id`,`name`);--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_inventory_account_id_accounts_id_fk` FOREIGN KEY (`inventory_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_cogs_account_id_accounts_id_fk` FOREIGN KEY (`cogs_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_adjustment_account_id_accounts_id_fk` FOREIGN KEY (`adjustment_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `companies` ADD CONSTRAINT `companies_payable_account_id_accounts_id_fk` FOREIGN KEY (`payable_account_id`) REFERENCES `accounts`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoice_lines` ADD CONSTRAINT `invoice_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;