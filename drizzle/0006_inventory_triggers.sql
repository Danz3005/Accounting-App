-- Inventory settings for existing companies: the starter chart's
-- Inventory (1200), Cost of Goods Sold (5010) and Accounts Payable (2010),
-- plus a new 5020 Inventory Adjustments expense account.
INSERT INTO `accounts` (company_id, code, name, type, parent_id, is_postable)
SELECT c.id, '5020', 'Inventory Adjustments', 'expense',
       (SELECT h.id FROM accounts h WHERE h.company_id = c.id AND h.code = '5000' AND h.type = 'expense' AND h.is_postable = 0 LIMIT 1),
       1
  FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.company_id = c.id AND a.code = '5020');
--> statement-breakpoint

UPDATE `companies` c
   SET c.inventory_account_id = COALESCE(c.inventory_account_id, (SELECT a.id FROM accounts a
         WHERE a.company_id = c.id AND a.code = '1200' AND a.type = 'asset' AND a.is_postable = 1 LIMIT 1)),
       c.cogs_account_id = COALESCE(c.cogs_account_id, (SELECT a.id FROM accounts a
         WHERE a.company_id = c.id AND a.code = '5010' AND a.type = 'expense' AND a.is_postable = 1 LIMIT 1)),
       c.adjustment_account_id = COALESCE(c.adjustment_account_id, (SELECT a.id FROM accounts a
         WHERE a.company_id = c.id AND a.code = '5020' AND a.type = 'expense' AND a.is_postable = 1 LIMIT 1)),
       c.payable_account_id = COALESCE(c.payable_account_id, (SELECT a.id FROM accounts a
         WHERE a.company_id = c.id AND a.code = '2010' AND a.type = 'liability' AND a.is_postable = 1 LIMIT 1));
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Stock moves: the immutable quantity ledger. Inserting a move is the only
-- way the cached quantities and values change (the @ledger_stock_move flag
-- lets this trigger, and nothing else, write them).
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_moves_bi` BEFORE INSERT ON `stock_moves`
FOR EACH ROW
BEGIN
  DECLARE v_item_company BIGINT UNSIGNED;
  DECLARE v_tracked TINYINT;
  DECLARE v_qty DECIMAL(25,4);
  DECLARE v_value DECIMAL(25,4);
  DECLARE v_loc_company BIGINT UNSIGNED;
  DECLARE v_loc_qty DECIMAL(25,4) DEFAULT 0;
  DECLARE v_loc_rows INT DEFAULT 0;

  SELECT company_id, track_stock, quantity_on_hand, inventory_value
    INTO v_item_company, v_tracked, v_qty, v_value
    FROM items WHERE id = NEW.item_id FOR UPDATE;
  SELECT company_id INTO v_loc_company FROM locations WHERE id = NEW.location_id;

  IF v_item_company <> NEW.company_id OR v_loc_company <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock moves must use items and locations of the same company';
  END IF;
  IF v_tracked = 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: this item does not track stock';
  END IF;
  IF NEW.kind IN ('transfer_out', 'transfer_in') AND NEW.value <> 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: transfers move quantity only, not value';
  END IF;

  SELECT COUNT(*), COALESCE(MAX(quantity), 0) INTO v_loc_rows, v_loc_qty
    FROM item_stock WHERE item_id = NEW.item_id AND location_id = NEW.location_id FOR UPDATE;
  IF v_loc_qty + NEW.quantity < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: not enough stock at this location';
  END IF;
  IF v_qty + NEW.quantity < 0 OR v_value + NEW.value < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock quantity and value cannot go below zero';
  END IF;
  IF v_qty + NEW.quantity = 0 AND v_value + NEW.value <> 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an item with no stock must have no inventory value';
  END IF;

  SET @ledger_stock_move = 1;
  UPDATE items
     SET quantity_on_hand = quantity_on_hand + NEW.quantity,
         inventory_value = inventory_value + NEW.value
   WHERE id = NEW.item_id;
  IF v_loc_rows = 0 THEN
    INSERT INTO item_stock (item_id, location_id, quantity) VALUES (NEW.item_id, NEW.location_id, NEW.quantity);
  ELSE
    UPDATE item_stock SET quantity = quantity + NEW.quantity
     WHERE item_id = NEW.item_id AND location_id = NEW.location_id;
  END IF;
  SET @ledger_stock_move = NULL;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_moves_bu` BEFORE UPDATE ON `stock_moves`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock moves are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_moves_bd` BEFORE DELETE ON `stock_moves`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock moves cannot be deleted';
END;
--> statement-breakpoint

-- Cached stock is written only by stock_moves_bi.
CREATE TRIGGER `items_bi` BEFORE INSERT ON `items`
FOR EACH ROW
BEGIN
  IF NEW.quantity_on_hand <> 0 OR NEW.inventory_value <> 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: items start with no stock; receive or adjust stock instead';
  END IF;
  IF NEW.revenue_account_id IS NOT NULL
     AND (SELECT company_id FROM accounts WHERE id = NEW.revenue_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: item account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `items_bu` BEFORE UPDATE ON `items`
FOR EACH ROW
BEGIN
  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an item cannot move to another company';
  END IF;
  IF (NEW.quantity_on_hand <> OLD.quantity_on_hand OR NEW.inventory_value <> OLD.inventory_value)
     AND @ledger_stock_move IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock levels change only through stock moves';
  END IF;
  IF NEW.revenue_account_id IS NOT NULL AND NOT (NEW.revenue_account_id <=> OLD.revenue_account_id)
     AND (SELECT company_id FROM accounts WHERE id = NEW.revenue_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: item account belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `items_bd` BEFORE DELETE ON `items`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: items cannot be deleted; deactivate them instead';
END;
--> statement-breakpoint

CREATE TRIGGER `item_stock_bi` BEFORE INSERT ON `item_stock`
FOR EACH ROW
BEGIN
  IF @ledger_stock_move IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock levels change only through stock moves';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `item_stock_bu` BEFORE UPDATE ON `item_stock`
FOR EACH ROW
BEGIN
  IF @ledger_stock_move IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock levels change only through stock moves';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `item_stock_bd` BEFORE DELETE ON `item_stock`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock levels change only through stock moves';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Stock receipts: drafts are editable; posted receipts can only become void.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_receipts_bi` BEFORE INSERT ON `stock_receipts`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock receipts must be created as drafts, then posted';
  END IF;
  IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id
     OR (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id
     OR (SELECT company_id FROM accounts WHERE id = NEW.credit_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receipt supplier, location and account must belong to the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipts_bu` BEFORE UPDATE ON `stock_receipts`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_amount DECIMAL(25,4) DEFAULT 0;
  DECLARE v_entry_ok INT DEFAULT 0;

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a receipt cannot move to another company';
  END IF;
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void receipts are immutable';
  END IF;
  IF OLD.status = 'posted' THEN
    IF NEW.status <> 'void'
       OR NOT (NEW.supplier_id <=> OLD.supplier_id AND NEW.location_id <=> OLD.location_id
               AND NEW.receipt_number <=> OLD.receipt_number AND NEW.receipt_date <=> OLD.receipt_date
               AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes
               AND NEW.credit_account_id <=> OLD.credit_account_id AND NEW.total <=> OLD.total
               AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.posted_at <=> OLD.posted_at
               AND NEW.posted_by <=> OLD.posted_by AND NEW.created_by <=> OLD.created_by) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted receipts are immutable; void the receipt instead';
    END IF;
  END IF;
  IF OLD.status = 'draft' AND NEW.status <> 'draft' THEN
    IF NEW.status <> 'posted' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only posted receipts can be voided';
    END IF;
    SELECT COUNT(*), COALESCE(SUM(amount), 0) INTO v_lines, v_amount
      FROM stock_receipt_lines WHERE receipt_id = NEW.id;
    IF v_lines = 0 OR v_amount <> NEW.total THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receipt total does not match its lines';
    END IF;
    SELECT COUNT(*) INTO v_entry_ok FROM journal_entries
     WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted';
    IF v_entry_ok = 0 AND NEW.total > 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted receipt needs its posted journal entry';
    END IF;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'draft'
     AND ((SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id
          OR (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id
          OR (SELECT company_id FROM accounts WHERE id = NEW.credit_account_id) <> NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receipt supplier, location and account must belong to the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipts_bd` BEFORE DELETE ON `stock_receipts`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted receipts cannot be deleted; void the receipt instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipt_lines_bi` BEFORE INSERT ON `stock_receipt_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM stock_receipts WHERE id = NEW.receipt_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted receipt';
  END IF;
  IF (SELECT company_id FROM items WHERE id = NEW.item_id) <> (SELECT company_id FROM stock_receipts WHERE id = NEW.receipt_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receipt item belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipt_lines_bu` BEFORE UPDATE ON `stock_receipt_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receipt lines are replaced, not edited';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_receipt_lines_bd` BEFORE DELETE ON `stock_receipt_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM stock_receipts WHERE id = OLD.receipt_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of a posted receipt cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Adjustments and transfers are posted when saved and never change.
-- Lines can only be added before the document's stock moves exist.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_adjustments_bi` BEFORE INSERT ON `stock_adjustments`
FOR EACH ROW
BEGIN
  IF (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id
     OR (NEW.offset_account_id IS NOT NULL
         AND (SELECT company_id FROM accounts WHERE id = NEW.offset_account_id) <> NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: adjustment location and account must belong to the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_adjustments_bu` BEFORE UPDATE ON `stock_adjustments`
FOR EACH ROW
BEGIN
  -- The posting step links the journal entry once; nothing else may change.
  IF NOT (OLD.journal_entry_id IS NULL AND NEW.journal_entry_id IS NOT NULL
          AND NEW.company_id <=> OLD.company_id AND NEW.adjustment_number <=> OLD.adjustment_number
          AND NEW.kind <=> OLD.kind AND NEW.location_id <=> OLD.location_id
          AND NEW.adjustment_date <=> OLD.adjustment_date AND NEW.reason <=> OLD.reason
          AND NEW.offset_account_id <=> OLD.offset_account_id AND NEW.value_change <=> OLD.value_change
          AND NEW.created_by <=> OLD.created_by) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock adjustments are immutable; post another adjustment instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_adjustments_bd` BEFORE DELETE ON `stock_adjustments`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock adjustments cannot be deleted';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_adjustment_lines_bi` BEFORE INSERT ON `stock_adjustment_lines`
FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM stock_moves WHERE adjustment_id = NEW.adjustment_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted adjustment';
  END IF;
  IF (SELECT company_id FROM items WHERE id = NEW.item_id) <> (SELECT company_id FROM stock_adjustments WHERE id = NEW.adjustment_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: adjustment item belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_adjustment_lines_bu` BEFORE UPDATE ON `stock_adjustment_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock adjustments are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_adjustment_lines_bd` BEFORE DELETE ON `stock_adjustment_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock adjustments cannot be deleted';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfers_bi` BEFORE INSERT ON `stock_transfers`
FOR EACH ROW
BEGIN
  IF (SELECT company_id FROM locations WHERE id = NEW.from_location_id) <> NEW.company_id
     OR (SELECT company_id FROM locations WHERE id = NEW.to_location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: transfer locations must belong to the same company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfers_bu` BEFORE UPDATE ON `stock_transfers`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock transfers are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfers_bd` BEFORE DELETE ON `stock_transfers`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock transfers cannot be deleted';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfer_lines_bi` BEFORE INSERT ON `stock_transfer_lines`
FOR EACH ROW
BEGIN
  IF EXISTS (SELECT 1 FROM stock_moves WHERE transfer_id = NEW.transfer_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted transfer';
  END IF;
  IF (SELECT company_id FROM items WHERE id = NEW.item_id) <> (SELECT company_id FROM stock_transfers WHERE id = NEW.transfer_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: transfer item belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfer_lines_bu` BEFORE UPDATE ON `stock_transfer_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock transfers are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `stock_transfer_lines_bd` BEFORE DELETE ON `stock_transfer_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: stock transfers cannot be deleted';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Invoices: item and ship-from location must belong to the invoice's
-- company, and an issued invoice's location never changes. (MariaDB runs
-- these alongside the triggers from 0004.)
-- ---------------------------------------------------------------------------
CREATE TRIGGER `invoices_location_bi` BEFORE INSERT ON `invoices`
FOR EACH ROW
BEGIN
  IF NEW.location_id IS NOT NULL
     AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoice location belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoices_location_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' AND NOT (NEW.location_id <=> OLD.location_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: issued invoices are immutable; void the invoice instead';
  END IF;
  IF NEW.location_id IS NOT NULL
     AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoice location belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoice_lines_item_bi` BEFORE INSERT ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF NEW.item_id IS NOT NULL
     AND (SELECT company_id FROM items WHERE id = NEW.item_id) <> (SELECT company_id FROM invoices WHERE id = NEW.invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: invoice item belongs to another company';
  END IF;
END;
