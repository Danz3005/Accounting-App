-- Opening balances: database guards duplicating src/lib/opening.
-- An opening invoice, bill, credit note or supplier credit note (`is_opening`)
-- is a balance brought over from another system: untaxed lines on the
-- company's opening balance account only, no items, no tax transactions. The
-- flag never changes. The opening entry for account balances (`opening_balances`)
-- is born posted, never touches receivables or payables, and is corrected by
-- voiding.
--
-- The `*_tax_bu` triggers of 0019 are recreated after the new ones so they
-- still run last; `supplier_credits_bu` (0021) carries its tax check itself.

CREATE TRIGGER `invoices_opening_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  IF NEW.is_opening <> OLD.is_opening THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a document is an opening balance from the start';
  END IF;
  IF NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'issued' THEN
    IF NEW.tax_total <> 0
       OR EXISTS (SELECT 1 FROM invoice_lines l WHERE l.invoice_id = NEW.id
                   AND (l.tax_code_id IS NOT NULL OR l.tax_rate <> 0 OR l.item_id IS NOT NULL
                        OR NOT (l.revenue_account_id <=> (SELECT opening_balance_account_id FROM companies WHERE id = NEW.company_id))))
       OR EXISTS (SELECT 1 FROM tax_transactions WHERE invoice_id = NEW.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an opening invoice is one untaxed amount on the opening balance account';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_notes_opening_bu` BEFORE UPDATE ON `credit_notes`
FOR EACH ROW
BEGIN
  IF NEW.is_opening <> OLD.is_opening THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a document is an opening balance from the start';
  END IF;
  IF NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'issued' THEN
    IF NEW.tax_total <> 0 OR NEW.invoice_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM credit_note_lines l WHERE l.credit_note_id = NEW.id
                   AND (l.tax_code_id IS NOT NULL OR l.tax_rate <> 0 OR l.item_id IS NOT NULL OR l.return_to_stock
                        OR NOT (l.revenue_account_id <=> (SELECT opening_balance_account_id FROM companies WHERE id = NEW.company_id))))
       OR EXISTS (SELECT 1 FROM tax_transactions WHERE credit_note_id = NEW.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an opening credit note is one untaxed amount on the opening balance account';
    END IF;
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bills_opening_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
BEGIN
  IF NEW.is_opening <> OLD.is_opening THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a document is an opening balance from the start';
  END IF;
  IF NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'posted' THEN
    IF NEW.tax_total <> 0 OR NEW.receipt_id IS NOT NULL
       OR EXISTS (SELECT 1 FROM bill_lines l WHERE l.bill_id = NEW.id
                   AND (l.tax_code_id IS NOT NULL OR l.tax_rate <> 0
                        OR NOT (l.account_id <=> (SELECT opening_balance_account_id FROM companies WHERE id = NEW.company_id))))
       OR EXISTS (SELECT 1 FROM tax_transactions WHERE bill_id = NEW.id) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an opening bill is one untaxed amount on the opening balance account';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `invoices_tax_bu`;
--> statement-breakpoint

CREATE TRIGGER `invoices_tax_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF NOT NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'issued' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE invoice_id = NEW.id AND journal_entry_id = NEW.journal_entry_id;
    IF v_net + v_tax <> NEW.base_total OR (NEW.currency IS NULL AND v_tax <> NEW.tax_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued invoice needs tax transactions that add up to its total';
    END IF;
  END IF;
  IF OLD.status = 'issued' AND NEW.status = 'void' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE invoice_id = NEW.id;
    IF v_net <> 0 OR v_tax <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding an invoice reverses its tax transactions';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `credit_notes_tax_bu`;
--> statement-breakpoint

CREATE TRIGGER `credit_notes_tax_bu` BEFORE UPDATE ON `credit_notes`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF NOT NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'issued' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE credit_note_id = NEW.id AND journal_entry_id = NEW.journal_entry_id;
    IF v_net + v_tax <> -NEW.base_total OR (NEW.currency IS NULL AND v_tax <> -NEW.tax_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an issued credit note needs tax transactions that add up to its total';
    END IF;
  END IF;
  IF OLD.status = 'issued' AND NEW.status = 'void' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE credit_note_id = NEW.id;
    IF v_net <> 0 OR v_tax <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding a credit note reverses its tax transactions';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `bills_tax_bu`;
--> statement-breakpoint

CREATE TRIGGER `bills_tax_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF NOT NEW.is_opening AND OLD.status = 'draft' AND NEW.status = 'posted' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE bill_id = NEW.id AND journal_entry_id = NEW.journal_entry_id;
    IF v_net + v_tax <> NEW.base_total OR (NEW.currency IS NULL AND v_tax <> NEW.tax_total) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted bill needs tax transactions that add up to its total';
    END IF;
  END IF;
  IF OLD.status = 'posted' AND NEW.status = 'void' THEN
    SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
      FROM tax_transactions WHERE bill_id = NEW.id;
    IF v_net <> 0 OR v_tax <> 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: voiding a bill reverses its tax transactions';
    END IF;
  END IF;
END;
--> statement-breakpoint

DROP TRIGGER IF EXISTS `supplier_credits_bu`;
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
  IF NEW.is_opening <> OLD.is_opening THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a document is an opening balance from the start';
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
    IF NEW.is_opening THEN
      -- An opening balance: one untaxed amount on the opening balance account, no bill, no tax.
      IF NEW.tax_total <> 0 OR NEW.bill_id IS NOT NULL
         OR EXISTS (SELECT 1 FROM supplier_credit_lines l WHERE l.credit_id = NEW.id
                     AND (l.tax_code_id IS NOT NULL OR l.tax_rate <> 0
                          OR NOT (l.account_id <=> (SELECT opening_balance_account_id FROM companies WHERE id = NEW.company_id))))
         OR EXISTS (SELECT 1 FROM tax_transactions WHERE supplier_credit_id = NEW.id) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: an opening supplier credit is one untaxed amount on the opening balance account';
      END IF;
    ELSE
      SELECT COALESCE(SUM(net), 0), COALESCE(SUM(tax), 0) INTO v_net, v_tax
        FROM tax_transactions WHERE supplier_credit_id = NEW.id AND journal_entry_id = NEW.journal_entry_id;
      IF v_net + v_tax <> -NEW.base_total OR (NEW.currency IS NULL AND v_tax <> -NEW.tax_total) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a posted supplier credit note needs tax transactions that add up to its total';
      END IF;
    END IF;
  END IF;
END;
--> statement-breakpoint

-- The opening balance account: a postable equity account that is not a control account.
CREATE TRIGGER `companies_opening_bu` BEFORE UPDATE ON `companies`
FOR EACH ROW
BEGIN
  IF NEW.opening_balance_account_id IS NOT NULL
     AND NOT (NEW.opening_balance_account_id <=> OLD.opening_balance_account_id)
     AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = NEW.opening_balance_account_id AND company_id = NEW.id
                        AND is_postable = 1 AND is_control = 0 AND type = 'equity' AND currency IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the opening balance account must be a postable equity account';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- The opening entry for account balances
-- ---------------------------------------------------------------------------
CREATE TRIGGER `opening_balances_bi` BEFORE INSERT ON `opening_balances`
FOR EACH ROW
BEGIN
  IF NEW.status <> 'posted' OR NEW.void_entry_id IS NOT NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: opening balances are recorded as posted';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                  WHERE id = NEW.journal_entry_id AND company_id = NEW.company_id AND status = 'posted'
                    AND entry_date = NEW.opening_date AND reversal_of_id IS NULL) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: opening balances need a posted journal entry of the same company and date';
  END IF;
  IF EXISTS (SELECT 1 FROM journal_lines l JOIN companies c ON c.id = NEW.company_id
              WHERE l.entry_id = NEW.journal_entry_id
                AND l.account_id IN (c.receivable_account_id, c.payable_account_id)) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: receivables and payables come over as opening invoices and bills, not in the opening entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `opening_balances_bu` BEFORE UPDATE ON `opening_balances`
FOR EACH ROW
BEGIN
  IF OLD.status = 'void' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: void opening balances are immutable';
  END IF;
  IF NEW.status <> 'void'
     OR NOT (NEW.company_id <=> OLD.company_id AND NEW.opening_date <=> OLD.opening_date
             AND NEW.notes <=> OLD.notes AND NEW.journal_entry_id <=> OLD.journal_entry_id
             AND NEW.created_by <=> OLD.created_by) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: posted opening balances are immutable; void them instead';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM journal_entries
                  WHERE id = NEW.void_entry_id AND company_id = NEW.company_id AND status = 'posted'
                    AND reversal_of_id = OLD.journal_entry_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: opening balances are voided by posting the reversal of their entry';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `opening_balances_bd` BEFORE DELETE ON `opening_balances`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: opening balances cannot be deleted; void them instead';
END;
