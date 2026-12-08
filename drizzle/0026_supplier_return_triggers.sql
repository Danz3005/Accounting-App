-- Goods sent back to a supplier on a supplier credit note (see
-- src/lib/purchasing/supplier-credits.ts). These triggers duplicate the rules
-- the service enforces. They are added next to the triggers of 0021 / 0023
-- (nothing is recreated) and run after them.

-- ---------------------------------------------------------------------------
-- A returned line names a stocked item of the same company, carries no tax
-- (like a stock receipt) and sits on the inventory account. Only returned
-- lines name an item, and an opening supplier credit returns nothing.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_credit_lines_return_bi` BEFORE INSERT ON `supplier_credit_lines`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_opening TINYINT;
  DECLARE v_item_company BIGINT UNSIGNED;
  DECLARE v_tracked TINYINT;
  SELECT company_id, is_opening INTO v_company, v_opening FROM supplier_credits WHERE id = NEW.credit_id;
  IF NEW.return_from_stock AND NEW.item_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only item lines can return goods from stock';
  END IF;
  IF NEW.item_id IS NOT NULL AND NOT NEW.return_from_stock THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note line names an item only when it returns stock';
  END IF;
  IF NEW.return_from_stock THEN
    SELECT company_id, track_stock INTO v_item_company, v_tracked FROM items WHERE id = NEW.item_id;
    IF v_item_company <> v_company THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note line item belongs to another company';
    END IF;
    IF v_tracked = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only stocked items can be returned from stock';
    END IF;
    IF v_opening THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an opening supplier credit returns no stock';
    END IF;
    IF NEW.tax_rate <> 0 OR NEW.tax_code_id IS NOT NULL OR NEW.tax_amount <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a returned line carries no tax';
    END IF;
    IF NOT (NEW.account_id <=> (SELECT inventory_account_id FROM companies WHERE id = v_company)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a returned line sits on the inventory account';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The location the goods leave from belongs to the company and is fixed once
-- posted. Posting takes exactly the returned quantities out of stock; voiding
-- puts all of it back.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_credits_return_bi` BEFORE INSERT ON `supplier_credits`
FOR EACH ROW
BEGIN
  IF NEW.location_id IS NOT NULL
     AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note location belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credits_return_bu` BEFORE UPDATE ON `supplier_credits`
FOR EACH ROW
BEGIN
  DECLARE v_returning DECIMAL(25,4) DEFAULT 0;
  DECLARE v_out DECIMAL(25,4) DEFAULT 0;
  DECLARE v_net_qty DECIMAL(25,4) DEFAULT 0;
  DECLARE v_net_value DECIMAL(25,4) DEFAULT 0;

  IF NEW.location_id IS NOT NULL
     AND (SELECT company_id FROM locations WHERE id = NEW.location_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note location belongs to another company';
  END IF;
  IF OLD.status <> 'draft' AND NOT (NEW.location_id <=> OLD.location_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted supplier credit notes are immutable; void the credit note instead';
  END IF;

  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
    SELECT COALESCE(SUM(quantity), 0) INTO v_returning
      FROM supplier_credit_lines WHERE credit_id = NEW.id AND return_from_stock;
    SELECT COALESCE(-SUM(quantity), 0) INTO v_out
      FROM stock_moves
      WHERE supplier_credit_id = NEW.id AND kind = 'supplier_return' AND journal_entry_id <=> NEW.journal_entry_id;
    IF v_returning > 0 AND NEW.location_id IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: returned goods need the location they leave from';
    END IF;
    IF v_returning <> v_out
       OR EXISTS (SELECT 1 FROM stock_moves
                   WHERE supplier_credit_id = NEW.id
                     AND NOT (kind = 'supplier_return' AND journal_entry_id <=> NEW.journal_entry_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posting a supplier credit note takes its returned goods out of stock';
    END IF;
  END IF;

  IF OLD.status = 'posted' AND NEW.status = 'void' THEN
    SELECT COALESCE(SUM(quantity), 0), COALESCE(SUM(value), 0) INTO v_net_qty, v_net_value
      FROM stock_moves WHERE supplier_credit_id = NEW.id;
    IF v_net_qty <> 0 OR v_net_value <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding a supplier credit note puts its returned goods back in stock';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Stock leaving on a supplier credit note belongs to that credit note: out
-- when it is posted, back in when it is voided.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `stock_moves_supplier_credit_bi` BEFORE INSERT ON `stock_moves`
FOR EACH ROW
PRECEDES `stock_moves_bi`
BEGIN
  IF NEW.kind IN ('supplier_return', 'supplier_return_void') AND NEW.supplier_credit_id IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier returns need their supplier credit note';
  END IF;
  IF NEW.supplier_credit_id IS NOT NULL THEN
    IF NEW.kind NOT IN ('supplier_return', 'supplier_return_void') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note only moves stock as a supplier return';
    END IF;
    IF (SELECT company_id FROM supplier_credits WHERE id = NEW.supplier_credit_id) <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note stock moves must belong to the same company';
    END IF;
    IF (NEW.kind = 'supplier_return' AND (NEW.quantity >= 0 OR NEW.value > 0))
       OR (NEW.kind = 'supplier_return_void' AND (NEW.quantity <= 0 OR NEW.value < 0)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier return takes stock out; its void puts it back';
    END IF;
  END IF;
END;
