ALTER TABLE `stock_moves` MODIFY COLUMN `kind` enum('receipt','receipt_void','sale','sale_void','adjustment','transfer_out','transfer_in','return','return_void','supplier_return','supplier_return_void') NOT NULL;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD `supplier_credit_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD `item_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD `return_from_stock` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD `location_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `stock_moves` ADD CONSTRAINT `stock_moves_supplier_credit_id_supplier_credits_id_fk` FOREIGN KEY (`supplier_credit_id`) REFERENCES `supplier_credits`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credit_lines` ADD CONSTRAINT `supplier_credit_lines_item_id_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `supplier_credits` ADD CONSTRAINT `supplier_credits_location_id_locations_id_fk` FOREIGN KEY (`location_id`) REFERENCES `locations`(`id`) ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `stock_moves_supplier_credit_idx` ON `stock_moves` (`supplier_credit_id`);