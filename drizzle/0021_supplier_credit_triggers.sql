-- Supplier credit notes, supplier credit and supplier refunds: database guards
-- duplicating src/lib/purchasing/supplier-credits.ts and credits.ts.
--
-- What a bill has been paid ("settled") is the sum of allocations from posted
-- supplier payments and posted supplier credit notes, and can never exceed its
-- total. A payment's or credit note's allocations plus its posted refunds can
-- never exceed its amount; what is left is supplier credit (still in payables).

-- ---------------------------------------------------------------------------
-- Supplier payment allocations: now dated, they share the bill with credit
-- notes, and a payment may be applied in part (the rest is supplier credit).
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `supplier_payment_allocations_bi`;
--> statement-breakpoint
DROP TRIGGER IF EXISTS `supplier_payment_allocations_base_bi`;
--> statement-breakpoint

CREATE TRIGGER `supplier_payment_allocations_bi` BEFORE INSERT ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_pay_company BIGINT UNSIGNED;
  DECLARE v_pay_supplier BIGINT UNSIGNED;
  DECLARE v_pay_status VARCHAR(10);
  DECLARE v_pay_date DATE;
  DECLARE v_pay_amount DECIMAL(19,4);
  DECLARE v_bill_company BIGINT UNSIGNED;
  DECLARE v_bill_supplier BIGINT UNSIGNED;
  DECLARE v_bill_status VARCHAR(10);
  DECLARE v_bill_date DATE;
  DECLARE v_bill_total DECIMAL(19,4);

  SELECT company_id, supplier_id, status, payment_date, amount
    INTO v_pay_company, v_pay_supplier, v_pay_status, v_pay_date, v_pay_amount
    FROM supplier_payments WHERE id = NEW.payment_id FOR UPDATE;
  SELECT company_id, supplier_id, status, bill_date, total
    INTO v_bill_company, v_bill_supplier, v_bill_status, v_bill_date, v_bill_total
    FROM bills WHERE id = NEW.bill_id FOR UPDATE;

  IF v_pay_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void supplier payment cannot be applied';
  END IF;
  IF v_bill_company <> v_pay_company OR v_bill_supplier <> v_pay_supplier THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a payment can only be applied to bills of the same company and supplier';
  END IF;
  IF v_bill_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments can only be applied to posted bills';
  END IF;
  IF NEW.applied_date < v_pay_date OR NEW.applied_date < v_bill_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit cannot be applied before the payment or the bill date';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.amount), 0) FROM supplier_credit_allocations a
          JOIN supplier_credits c ON c.id = a.credit_id
         WHERE a.bill_id = NEW.bill_id AND c.status = 'posted')
     + NEW.amount > v_bill_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the bill total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM supplier_payment_allocations WHERE payment_id = NEW.payment_id)
     + (SELECT COALESCE(SUM(amount), 0) FROM supplier_refunds WHERE payment_id = NEW.payment_id AND status = 'posted')
     + NEW.amount > v_pay_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the payment amount';
  END IF;
END;
--> statement-breakpoint

-- Allocations keep two base values: the bill's booked value settled and the
-- share of the payment's value used. For base-currency suppliers the database
-- fills them in: they are the amount.
CREATE TRIGGER `supplier_payment_allocations_base_bi` BEFORE INSERT ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_currency CHAR(3);
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_pay_base DECIMAL(19,4);

  SELECT currency, company_id, base_amount INTO v_currency, v_company, v_pay_base
    FROM supplier_payments WHERE id = NEW.payment_id;
  IF NEW.base_amount < 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocation base values cannot be negative';
  END IF;
  IF v_currency IS NULL THEN
    SET NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
    IF NEW.fx_entry_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency allocation has no exchange difference';
    END IF;
  END IF;
  IF NEW.fx_entry_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal_entries
                      WHERE id = NEW.fx_entry_id AND company_id = v_company AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the exchange difference entry must be a posted entry of the same company';
  END IF;
  IF (SELECT COALESCE(SUM(a.base_amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.base_amount), 0) FROM supplier_credit_allocations a
          JOIN supplier_credits c ON c.id = a.credit_id
         WHERE a.bill_id = NEW.bill_id AND c.status = 'posted')
     + NEW.base_amount > (SELECT base_total FROM bills WHERE id = NEW.bill_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot settle more than the bill''s base value';
  END IF;
  IF (SELECT COALESCE(SUM(source_base_amount), 0) FROM supplier_payment_allocations WHERE payment_id = NEW.payment_id)
     + (SELECT COALESCE(SUM(source_base_amount), 0) FROM supplier_refunds
         WHERE payment_id = NEW.payment_id AND status = 'posted')
     + NEW.source_base_amount > v_pay_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot use more than the payment''s base value';
  END IF;
END;
--> statement-breakpoint

-- Dropped by 0020 for the backfill.
CREATE TRIGGER `supplier_payment_allocations_bu` BEFORE UPDATE ON `supplier_payment_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier payment allocations are immutable';
END;
--> statement-breakpoint

-- A supplier payment with posted refunds cannot be voided (a second BEFORE UPDATE trigger, run first).
CREATE TRIGGER `supplier_payments_refunds_bu` BEFORE UPDATE ON `supplier_payments`
FOR EACH ROW
PRECEDES `supplier_payments_bu`
BEGIN
  IF OLD.status = 'posted' AND NEW.status = 'void'
     AND EXISTS (SELECT 1 FROM supplier_refunds WHERE payment_id = OLD.id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier payment with refunds cannot be voided; void its refunds first';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Bills: no void while a credit note settles or corrects it (payments are
-- checked by bills_bu, which this runs before).
-- ---------------------------------------------------------------------------
CREATE TRIGGER `bills_credits_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
PRECEDES `bills_bu`
BEGIN
  IF OLD.status = 'posted' AND NEW.status = 'void' THEN
    IF EXISTS (SELECT 1 FROM supplier_credit_allocations a
                 JOIN supplier_credits c ON c.id = a.credit_id
                WHERE a.bill_id = OLD.id AND c.status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill with credit applied cannot be voided; void the credit notes first';
    END IF;
    IF EXISTS (SELECT 1 FROM supplier_credits WHERE bill_id = OLD.id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a bill with credit notes cannot be voided; void its credit notes first';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Supplier credit notes: born as drafts; posted once; void once; never
-- deleted once posted. In the supplier's currency; linked to a bill they take
-- its rate. Posted with tax transactions that add up to the total (negative:
-- reclaimed tax is given back), voided with the mirror rows.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_credits_bi` BEFORE INSERT ON `supplier_credits`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit notes must be created as drafts, then posted';
  END IF;
  IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note supplier belongs to another company';
  END IF;
  IF NEW.bill_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM bills WHERE id = NEW.bill_id AND company_id = NEW.company_id AND supplier_id = NEW.supplier_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note can only correct a bill of the same supplier';
  END IF;
  IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note is in its supplier''s currency';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credits_bu` BEFORE UPDATE ON `supplier_credits`
FOR EACH ROW
BEGIN
  DECLARE v_lines INT DEFAULT 0;
  DECLARE v_amount DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_bill_total DECIMAL(19,4);
  DECLARE v_bill_status VARCHAR(10);
  DECLARE v_bill_date DATE;
  DECLARE v_bill_rate DECIMAL(18,8);

  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note cannot move to another company';
  END IF;
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void supplier credit notes are immutable';
  END IF;

  IF OLD.status = 'draft' THEN
    IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note supplier belongs to another company';
    END IF;
    IF NEW.bill_id IS NOT NULL AND NOT EXISTS (
         SELECT 1 FROM bills WHERE id = NEW.bill_id AND company_id = NEW.company_id AND supplier_id = NEW.supplier_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note can only correct a bill of the same supplier';
    END IF;
    IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note is in its supplier''s currency';
    END IF;
  END IF;

  -- A posted credit note may only become void; nothing else about it can change.
  IF OLD.status = 'posted' THEN
    IF NEW.status <> 'void'
       OR NOT (NEW.supplier_id <=> OLD.supplier_id AND NEW.bill_id <=> OLD.bill_id
               AND NEW.credit_number <=> OLD.credit_number AND NEW.credit_date <=> OLD.credit_date
               AND NEW.supplier_reference <=> OLD.supplier_reference AND NEW.notes <=> OLD.notes
               AND NEW.subtotal <=> OLD.subtotal AND NEW.tax_total <=> OLD.tax_total AND NEW.total <=> OLD.total
               AND NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate
               AND NEW.base_total <=> OLD.base_total
               AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.posted_at <=> OLD.posted_at
               AND NEW.posted_by <=> OLD.posted_by AND NEW.created_by <=> OLD.created_by) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted supplier credit notes are immutable; void the credit note instead';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM journal_entries
                   WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                     AND reversal_of_id = OLD.journal_entry_id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note is voided by posting the reversal of its entry';
    END IF;
    IF EXISTS (SELECT 1 FROM supplier_refunds WHERE credit_id = OLD.id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note with refunds cannot be voided; void its refunds first';
    END IF;
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE supplier_credit_id = NEW.id;
    IF v_net <> 0 OR v_tax <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding a supplier credit note reverses its tax transactions';
    END IF;
  END IF;

  IF OLD.status = 'draft' AND NEW.status <> 'draft' THEN
    IF NEW.status <> 'posted' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only posted supplier credit notes can be voided';
    END IF;
    SELECT COUNT(*), COALESCE(SUM(amount), 0), COALESCE(SUM(tax_amount), 0)
      INTO v_lines, v_amount, v_tax
      FROM supplier_credit_lines WHERE credit_id = NEW.id;
    IF v_lines = 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note needs at least one line';
    END IF;
    IF v_amount <> NEW.subtotal OR v_tax <> NEW.tax_total THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note totals do not match its lines';
    END IF;
    IF NEW.total <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note total must be greater than zero';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM journal_entries
                   WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted supplier credit note needs its posted journal entry';
    END IF;
    IF NEW.currency IS NULL AND (NEW.exchange_rate IS NOT NULL OR NEW.base_total <> NEW.total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency supplier credit note has no rate and its base value is its total';
    END IF;
    IF NEW.currency IS NOT NULL AND (NEW.exchange_rate IS NULL OR NEW.exchange_rate <= 0 OR NEW.base_total <= 0) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a foreign supplier credit note is posted with its rate and base value';
    END IF;
    IF NEW.bill_id IS NOT NULL THEN
      SELECT total, status, bill_date, exchange_rate INTO v_bill_total, v_bill_status, v_bill_date, v_bill_rate
        FROM bills WHERE id = NEW.bill_id FOR UPDATE;
      IF v_bill_status <> 'posted' THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note can only correct a posted bill';
      END IF;
      IF NEW.credit_date < v_bill_date THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note cannot be dated before the bill it corrects';
      END IF;
      IF (SELECT COALESCE(SUM(total), 0) FROM supplier_credits
           WHERE bill_id = NEW.bill_id AND status = 'posted' AND id <> NEW.id) + NEW.total > v_bill_total THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit notes cannot exceed the bill total';
      END IF;
      IF NEW.currency IS NOT NULL AND NOT (NEW.exchange_rate <=> v_bill_rate) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note on a bill is booked at that bill''s rate';
      END IF;
    END IF;
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE supplier_credit_id = NEW.id AND journal_entry_id = NEW.journal_entry_id;
    IF v_net + v_tax <> -NEW.base_total OR (NEW.currency IS NULL AND v_tax <> -NEW.tax_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted supplier credit note needs tax transactions that add up to its total';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credits_bd` BEFORE DELETE ON `supplier_credits`
FOR EACH ROW
BEGIN
  IF OLD.status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted supplier credit notes cannot be deleted; void the credit note instead';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_lines_bi` BEFORE INSERT ON `supplier_credit_lines`
FOR EACH ROW
BEGIN
  DECLARE v_company BIGINT UNSIGNED;
  DECLARE v_status VARCHAR(10);
  SELECT company_id, status INTO v_company, v_status FROM supplier_credits WHERE id = NEW.credit_id;
  IF v_status <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: cannot add lines to a posted supplier credit note';
  END IF;
  IF (SELECT company_id FROM accounts WHERE id = NEW.account_id) <> v_company THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note line account belongs to another company';
  END IF;
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes WHERE id = NEW.tax_code_id AND company_id = v_company) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_lines_bu` BEFORE UPDATE ON `supplier_credit_lines`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note lines are replaced, not edited';
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_lines_bd` BEFORE DELETE ON `supplier_credit_lines`
FOR EACH ROW
BEGIN
  IF (SELECT status FROM supplier_credits WHERE id = OLD.credit_id) <> 'draft' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: lines of a posted supplier credit note cannot be deleted';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Supplier credit note allocations: insert-only, like payment allocations.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_credit_allocations_bi` BEFORE INSERT ON `supplier_credit_allocations`
FOR EACH ROW
BEGIN
  DECLARE v_cn_company BIGINT UNSIGNED;
  DECLARE v_cn_supplier BIGINT UNSIGNED;
  DECLARE v_cn_status VARCHAR(10);
  DECLARE v_cn_date DATE;
  DECLARE v_cn_total DECIMAL(19,4);
  DECLARE v_cn_currency CHAR(3);
  DECLARE v_cn_base DECIMAL(19,4);
  DECLARE v_bill_company BIGINT UNSIGNED;
  DECLARE v_bill_supplier BIGINT UNSIGNED;
  DECLARE v_bill_status VARCHAR(10);
  DECLARE v_bill_date DATE;
  DECLARE v_bill_total DECIMAL(19,4);
  DECLARE v_bill_base DECIMAL(19,4);

  SELECT company_id, supplier_id, status, credit_date, total, currency, base_total
    INTO v_cn_company, v_cn_supplier, v_cn_status, v_cn_date, v_cn_total, v_cn_currency, v_cn_base
    FROM supplier_credits WHERE id = NEW.credit_id FOR UPDATE;
  SELECT company_id, supplier_id, status, bill_date, total, base_total
    INTO v_bill_company, v_bill_supplier, v_bill_status, v_bill_date, v_bill_total, v_bill_base
    FROM bills WHERE id = NEW.bill_id FOR UPDATE;

  IF v_cn_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: only posted supplier credit notes can be applied';
  END IF;
  IF v_bill_company <> v_cn_company OR v_bill_supplier <> v_cn_supplier THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier credit note can only be applied to bills of the same company and supplier';
  END IF;
  IF v_bill_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit can only be applied to posted bills';
  END IF;
  IF NEW.applied_date < v_cn_date OR NEW.applied_date < v_bill_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: credit cannot be applied before the credit note or the bill date';
  END IF;
  IF (SELECT COALESCE(SUM(a.amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.amount), 0) FROM supplier_credit_allocations a
          JOIN supplier_credits c ON c.id = a.credit_id
         WHERE a.bill_id = NEW.bill_id AND c.status = 'posted')
     + NEW.amount > v_bill_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: payments cannot exceed the bill total';
  END IF;
  IF (SELECT COALESCE(SUM(amount), 0) FROM supplier_credit_allocations WHERE credit_id = NEW.credit_id)
     + (SELECT COALESCE(SUM(amount), 0) FROM supplier_refunds WHERE credit_id = NEW.credit_id AND status = 'posted')
     + NEW.amount > v_cn_total THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot exceed the supplier credit note total';
  END IF;

  -- Base values: the bill's booked value settled and the credit note's value used.
  IF NEW.base_amount < 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocation base values cannot be negative';
  END IF;
  IF v_cn_currency IS NULL THEN
    SET NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
    IF NEW.fx_entry_id IS NOT NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a base-currency allocation has no exchange difference';
    END IF;
  END IF;
  IF NEW.fx_entry_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM journal_entries
                      WHERE id = NEW.fx_entry_id AND company_id = v_cn_company AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the exchange difference entry must be a posted entry of the same company';
  END IF;
  IF (SELECT COALESCE(SUM(a.base_amount), 0) FROM supplier_payment_allocations a
        JOIN supplier_payments p ON p.id = a.payment_id
       WHERE a.bill_id = NEW.bill_id AND p.status = 'posted')
     + (SELECT COALESCE(SUM(a.base_amount), 0) FROM supplier_credit_allocations a
          JOIN supplier_credits c ON c.id = a.credit_id
         WHERE a.bill_id = NEW.bill_id AND c.status = 'posted')
     + NEW.base_amount > v_bill_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot settle more than the bill''s base value';
  END IF;
  IF (SELECT COALESCE(SUM(source_base_amount), 0) FROM supplier_credit_allocations WHERE credit_id = NEW.credit_id)
     + (SELECT COALESCE(SUM(source_base_amount), 0) FROM supplier_refunds
         WHERE credit_id = NEW.credit_id AND status = 'posted')
     + NEW.source_base_amount > v_cn_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: allocations cannot use more than the supplier credit note''s base value';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_allocations_bu` BEFORE UPDATE ON `supplier_credit_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note allocations are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_credit_allocations_bd` BEFORE DELETE ON `supplier_credit_allocations`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier credit note allocations cannot be deleted; void the credit note instead';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Supplier refunds: posted at once, from unused supplier credit; voided once.
-- In the supplier's currency, into an account in that currency or in the base
-- currency, never above the base value left of the credit.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `supplier_refunds_bi` BEFORE INSERT ON `supplier_refunds`
FOR EACH ROW
BEGIN
  DECLARE v_src_company BIGINT UNSIGNED;
  DECLARE v_src_supplier BIGINT UNSIGNED;
  DECLARE v_src_status VARCHAR(10);
  DECLARE v_src_date DATE;
  DECLARE v_src_amount DECIMAL(19,4);
  DECLARE v_src_base DECIMAL(19,4);
  DECLARE v_used DECIMAL(25,4);
  DECLARE v_used_base DECIMAL(25,4);
  DECLARE v_account_currency CHAR(3);

  IF NEW.status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier refunds are recorded as posted';
  END IF;
  IF (SELECT company_id FROM suppliers WHERE id = NEW.supplier_id) <> NEW.company_id
     OR (SELECT company_id FROM accounts WHERE id = NEW.deposit_account_id) <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: refund supplier and account must belong to the same company';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted') THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund needs a posted journal entry of the same company';
  END IF;
  IF NOT (NEW.currency <=> (SELECT currency FROM suppliers WHERE id = NEW.supplier_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund is in its supplier''s currency';
  END IF;
  SELECT currency INTO v_account_currency FROM accounts WHERE id = NEW.deposit_account_id;
  IF v_account_currency IS NOT NULL AND NOT (v_account_currency <=> NEW.currency) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund is paid into an account in its currency or the base currency';
  END IF;
  -- In the base currency the rate is 1 and both base values are the amount itself.
  IF NEW.currency IS NULL THEN
    SET NEW.exchange_rate = 1, NEW.base_amount = NEW.amount, NEW.source_base_amount = NEW.amount;
  END IF;
  IF NEW.exchange_rate <= 0 OR NEW.base_amount <= 0 OR NEW.source_base_amount < 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund needs a positive rate and base value';
  END IF;

  IF NEW.payment_id IS NOT NULL THEN
    SELECT company_id, supplier_id, IF(status = 'posted', 'ok', status), payment_date, amount, base_amount
      INTO v_src_company, v_src_supplier, v_src_status, v_src_date, v_src_amount, v_src_base
      FROM supplier_payments WHERE id = NEW.payment_id FOR UPDATE;
    SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(source_base_amount), 0) INTO v_used, v_used_base
      FROM supplier_payment_allocations WHERE payment_id = NEW.payment_id;
    SELECT v_used + COALESCE(SUM(amount), 0), v_used_base + COALESCE(SUM(source_base_amount), 0) INTO v_used, v_used_base
      FROM supplier_refunds WHERE payment_id = NEW.payment_id AND status = 'posted';
  ELSE
    SELECT company_id, supplier_id, IF(status = 'posted', 'ok', status), credit_date, total, base_total
      INTO v_src_company, v_src_supplier, v_src_status, v_src_date, v_src_amount, v_src_base
      FROM supplier_credits WHERE id = NEW.credit_id FOR UPDATE;
    SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(source_base_amount), 0) INTO v_used, v_used_base
      FROM supplier_credit_allocations WHERE credit_id = NEW.credit_id;
    SELECT v_used + COALESCE(SUM(amount), 0), v_used_base + COALESCE(SUM(source_base_amount), 0) INTO v_used, v_used_base
      FROM supplier_refunds WHERE credit_id = NEW.credit_id AND status = 'posted';
  END IF;

  IF v_src_company <> NEW.company_id OR v_src_supplier <> NEW.supplier_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund must come from credit of the same supplier';
  END IF;
  IF v_src_status <> 'ok' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void payment or credit note cannot be refunded';
  END IF;
  IF NEW.refund_date < v_src_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund cannot be dated before its credit';
  END IF;
  IF v_used + NEW.amount > v_src_amount THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund cannot exceed the unused credit';
  END IF;
  IF v_used_base + NEW.source_base_amount > v_src_base THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund cannot use more than the base value left of the credit';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_refunds_bu` BEFORE UPDATE ON `supplier_refunds`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void supplier refunds are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.refund_number <=> OLD.refund_number
             AND NEW.supplier_id <=> OLD.supplier_id AND NEW.refund_date <=> OLD.refund_date
             AND NEW.deposit_account_id <=> OLD.deposit_account_id AND NEW.method <=> OLD.method
             AND NEW.reference <=> OLD.reference AND NEW.notes <=> OLD.notes AND NEW.amount <=> OLD.amount
             AND NEW.currency <=> OLD.currency AND NEW.exchange_rate <=> OLD.exchange_rate
             AND NEW.base_amount <=> OLD.base_amount AND NEW.source_base_amount <=> OLD.source_base_amount
             AND NEW.payment_id <=> OLD.payment_id AND NEW.credit_id <=> OLD.credit_id
             AND NEW.journal_entry_id <=> OLD.journal_entry_id AND NEW.created_by <=> OLD.created_by
             AND NEW.created_at <=> OLD.created_at) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted supplier refunds are immutable; void the refund instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                 WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                   AND reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier refund is voided by posting the reversal of its entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `supplier_refunds_bd` BEFORE DELETE ON `supplier_refunds`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: supplier refunds cannot be deleted; void the refund instead';
END;
--> statement-breakpoint

-- A supplier's currency is fixed once they have documents: supplier credit
-- notes count too (recreates the trigger of 0017).
DROP TRIGGER IF EXISTS `suppliers_currency_bu`;
--> statement-breakpoint

CREATE TRIGGER `suppliers_currency_bu` BEFORE UPDATE ON `suppliers`
FOR EACH ROW
BEGIN
  IF NOT (NEW.currency <=> OLD.currency) THEN
    IF EXISTS (SELECT 1 FROM bills WHERE supplier_id = OLD.id)
       OR EXISTS (SELECT 1 FROM stock_receipts WHERE supplier_id = OLD.id)
       OR EXISTS (SELECT 1 FROM supplier_payments WHERE supplier_id = OLD.id)
       OR EXISTS (SELECT 1 FROM supplier_credits WHERE supplier_id = OLD.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a supplier''s currency cannot change once they have documents';
    END IF;
    IF NEW.currency IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM company_currencies WHERE company_id = NEW.company_id AND currency = NEW.currency) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the supplier currency is not one of the company''s currencies';
    END IF;
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Tax transactions: supplier credit notes are a fourth kind of document.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS `tax_transactions_bi`;
--> statement-breakpoint

CREATE TRIGGER `tax_transactions_bi` BEFORE INSERT ON `tax_transactions`
FOR EACH ROW
BEGIN
  DECLARE v_entry_company BIGINT UNSIGNED;
  DECLARE v_entry_status VARCHAR(10);
  DECLARE v_entry_date DATE;
  DECLARE v_doc_company BIGINT UNSIGNED;
  DECLARE v_doc_void BIGINT UNSIGNED;
  DECLARE v_code_company BIGINT UNSIGNED;
  DECLARE v_code_rate DECIMAL(7,4);

  SELECT company_id, status, entry_date INTO v_entry_company, v_entry_status, v_entry_date
    FROM journal_entries WHERE id = NEW.journal_entry_id;
  IF v_entry_company IS NULL OR v_entry_company <> NEW.company_id OR v_entry_status <> 'posted' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax must be recorded on a posted journal entry of the same company';
  END IF;
  IF v_entry_date <> NEW.tax_date THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax is dated like its journal entry';
  END IF;

  -- Rows are written just before the document is marked issued or void; the
  -- document's own trigger then checks that they add up.
  IF NEW.invoice_id IS NOT NULL THEN
    SELECT company_id, void_entry_id INTO v_doc_company, v_doc_void
      FROM invoices WHERE id = NEW.invoice_id;
  ELSEIF NEW.credit_note_id IS NOT NULL THEN
    SELECT company_id, void_entry_id INTO v_doc_company, v_doc_void
      FROM credit_notes WHERE id = NEW.credit_note_id;
  ELSEIF NEW.supplier_credit_id IS NOT NULL THEN
    SELECT company_id, void_entry_id INTO v_doc_company, v_doc_void
      FROM supplier_credits WHERE id = NEW.supplier_credit_id;
  ELSE
    SELECT company_id, void_entry_id INTO v_doc_company, v_doc_void
      FROM bills WHERE id = NEW.bill_id;
  END IF;
  IF v_doc_company IS NULL OR v_doc_company <> NEW.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax document belongs to another company';
  END IF;
  IF v_doc_void IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a void document takes no more tax';
  END IF;

  IF NEW.tax_code_id IS NOT NULL THEN
    SELECT company_id, rate INTO v_code_company, v_code_rate FROM tax_codes WHERE id = NEW.tax_code_id;
    IF v_code_company IS NULL OR v_code_company <> NEW.company_id THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
    END IF;
    IF v_code_rate <> NEW.rate THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the tax rate differs from the rate of its tax code';
    END IF;
  END IF;
  IF NEW.account_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.account_id AND company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax account belongs to another company';
  END IF;
END;
