-- Tax codes and the tax report: database guards duplicating src/lib/tax.
--
-- Every posted invoice, credit note and bill has tax_transactions rows (one
-- per tax code and rate, in base currency) on its journal entry; a void has
-- the mirror rows on the reversing entry. The rows are immutable and add up
-- to the document's booked total, so the tax report always follows the books.

-- ---------------------------------------------------------------------------
-- History: documents posted before tax codes existed. Their lines have a rate
-- and no code, so they are grouped by rate. Foreign documents are converted at
-- the rate they were booked at; the tax line of the document's own journal
-- entry gives the exact base tax, and any cent of rounding goes to the largest
-- group, exactly as posting does.
-- ---------------------------------------------------------------------------
INSERT INTO `tax_transactions`
  (company_id, tax_date, side, tax_code_id, rate, net, tax, account_id, journal_entry_id, invoice_id)
WITH grp AS (
  SELECT i.id AS doc_id, i.company_id, i.issue_date AS doc_date, i.journal_entry_id, i.base_total,
         COALESCE(i.exchange_rate, 1) AS fx, l.tax_rate AS rate,
         SUM(l.amount) AS net, SUM(l.tax_amount) AS tax
    FROM invoices i
    JOIN invoice_lines l ON l.invoice_id = i.id
   WHERE i.status IN ('issued', 'void')
   GROUP BY i.id, l.tax_rate
), led AS (
  SELECT i.id AS doc_id, MIN(jl.account_id) AS account_id, SUM(jl.credit - jl.debit) AS base_tax
    FROM invoices i
    JOIN journal_lines jl ON jl.entry_id = i.journal_entry_id
   WHERE jl.memo = CONCAT('Sales tax INV-', LPAD(i.invoice_number, GREATEST(4, CHAR_LENGTH(i.invoice_number)), '0'))
   GROUP BY i.id
), conv AS (
  SELECT g.*, d.account_id,
         ROUND(g.net * g.fx, 2) AS c_net, ROUND(g.tax * g.fx, 2) AS c_tax,
         COALESCE(d.base_tax, SUM(ROUND(g.tax * g.fx, 2)) OVER (PARTITION BY g.doc_id)) AS base_tax,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.net) DESC, g.rate) AS net_rank,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.tax) DESC, g.rate) AS tax_rank
    FROM grp g
    LEFT JOIN led d ON d.doc_id = g.doc_id
), fixed AS (
  SELECT c.*,
         c.c_net + IF(c.net_rank = 1, c.base_total - c.base_tax - SUM(c.c_net) OVER (PARTITION BY c.doc_id), 0) AS b_net,
         c.c_tax + IF(c.tax_rank = 1, c.base_tax - SUM(c.c_tax) OVER (PARTITION BY c.doc_id), 0) AS b_tax
    FROM conv c
)
SELECT f.company_id, f.doc_date, 'sale', NULL, f.rate, f.b_net, f.b_tax,
       IF(f.b_tax = 0, NULL, COALESCE(f.account_id, co.sales_tax_account_id)), f.journal_entry_id, f.doc_id
  FROM fixed f
  JOIN companies co ON co.id = f.company_id;
--> statement-breakpoint

INSERT INTO `tax_transactions`
  (company_id, tax_date, side, tax_code_id, rate, net, tax, account_id, journal_entry_id, credit_note_id)
WITH grp AS (
  SELECT c.id AS doc_id, c.company_id, c.issue_date AS doc_date, c.journal_entry_id, c.base_total,
         COALESCE(c.exchange_rate, 1) AS fx, l.tax_rate AS rate,
         SUM(l.amount) AS net, SUM(l.tax_amount) AS tax
    FROM credit_notes c
    JOIN credit_note_lines l ON l.credit_note_id = c.id
   WHERE c.status IN ('issued', 'void')
   GROUP BY c.id, l.tax_rate
), led AS (
  SELECT c.id AS doc_id, MIN(jl.account_id) AS account_id, SUM(jl.debit - jl.credit) AS base_tax
    FROM credit_notes c
    JOIN journal_lines jl ON jl.entry_id = c.journal_entry_id
   WHERE jl.memo = CONCAT('Sales tax CN-', LPAD(c.credit_note_number, GREATEST(4, CHAR_LENGTH(c.credit_note_number)), '0'))
   GROUP BY c.id
), conv AS (
  SELECT g.*, d.account_id,
         ROUND(g.net * g.fx, 2) AS c_net, ROUND(g.tax * g.fx, 2) AS c_tax,
         COALESCE(d.base_tax, SUM(ROUND(g.tax * g.fx, 2)) OVER (PARTITION BY g.doc_id)) AS base_tax,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.net) DESC, g.rate) AS net_rank,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.tax) DESC, g.rate) AS tax_rank
    FROM grp g
    LEFT JOIN led d ON d.doc_id = g.doc_id
), fixed AS (
  SELECT c.*,
         c.c_net + IF(c.net_rank = 1, c.base_total - c.base_tax - SUM(c.c_net) OVER (PARTITION BY c.doc_id), 0) AS b_net,
         c.c_tax + IF(c.tax_rank = 1, c.base_tax - SUM(c.c_tax) OVER (PARTITION BY c.doc_id), 0) AS b_tax
    FROM conv c
)
-- A credit note takes sales and tax back: negative rows.
SELECT f.company_id, f.doc_date, 'sale', NULL, f.rate, -f.b_net, -f.b_tax,
       IF(f.b_tax = 0, NULL, COALESCE(f.account_id, co.sales_tax_account_id)), f.journal_entry_id, f.doc_id
  FROM fixed f
  JOIN companies co ON co.id = f.company_id;
--> statement-breakpoint

INSERT INTO `tax_transactions`
  (company_id, tax_date, side, tax_code_id, rate, net, tax, account_id, journal_entry_id, bill_id)
WITH grp AS (
  SELECT b.id AS doc_id, b.company_id, b.bill_date AS doc_date, b.journal_entry_id, b.base_total,
         COALESCE(b.exchange_rate, 1) AS fx, l.tax_rate AS rate,
         SUM(l.amount) AS net, SUM(l.tax_amount) AS tax
    FROM bills b
    JOIN bill_lines l ON l.bill_id = b.id
   WHERE b.status IN ('posted', 'void')
   GROUP BY b.id, l.tax_rate
), led AS (
  SELECT b.id AS doc_id, MIN(jl.account_id) AS account_id, SUM(jl.debit - jl.credit) AS base_tax
    FROM bills b
    JOIN journal_lines jl ON jl.entry_id = b.journal_entry_id
   WHERE jl.memo = CONCAT('Tax on BILL-', LPAD(b.bill_number, GREATEST(4, CHAR_LENGTH(b.bill_number)), '0'))
   GROUP BY b.id
), conv AS (
  SELECT g.*, d.account_id,
         ROUND(g.net * g.fx, 2) AS c_net, ROUND(g.tax * g.fx, 2) AS c_tax,
         COALESCE(d.base_tax, SUM(ROUND(g.tax * g.fx, 2)) OVER (PARTITION BY g.doc_id)) AS base_tax,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.net) DESC, g.rate) AS net_rank,
         ROW_NUMBER() OVER (PARTITION BY g.doc_id ORDER BY ABS(g.tax) DESC, g.rate) AS tax_rank
    FROM grp g
    LEFT JOIN led d ON d.doc_id = g.doc_id
), fixed AS (
  SELECT c.*,
         c.c_net + IF(c.net_rank = 1, c.base_total - c.base_tax - SUM(c.c_net) OVER (PARTITION BY c.doc_id), 0) AS b_net,
         c.c_tax + IF(c.tax_rank = 1, c.base_tax - SUM(c.c_tax) OVER (PARTITION BY c.doc_id), 0) AS b_tax
    FROM conv c
)
SELECT f.company_id, f.doc_date, 'purchase', NULL, f.rate, f.b_net, f.b_tax,
       IF(f.b_tax = 0, NULL, COALESCE(f.account_id, co.sales_tax_account_id)), f.journal_entry_id, f.doc_id
  FROM fixed f
  JOIN companies co ON co.id = f.company_id;
--> statement-breakpoint

-- Documents already void: the mirror rows, on the reversing entry and its date.
INSERT INTO `tax_transactions`
  (company_id, tax_date, side, tax_code_id, rate, net, tax, account_id, journal_entry_id, invoice_id, credit_note_id, bill_id)
SELECT t.company_id, e.entry_date, t.side, t.tax_code_id, t.rate, -t.net, -t.tax, t.account_id, e.id,
       t.invoice_id, t.credit_note_id, t.bill_id
  FROM tax_transactions t
  LEFT JOIN invoices i ON i.id = t.invoice_id AND i.status = 'void'
  LEFT JOIN credit_notes c ON c.id = t.credit_note_id AND c.status = 'void'
  LEFT JOIN bills b ON b.id = t.bill_id AND b.status = 'void'
  JOIN journal_entries e ON e.id = COALESCE(i.void_entry_id, c.void_entry_id, b.void_entry_id);
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Tax codes: the rate is fixed once the code is on a posted document.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `tax_codes_bu` BEFORE UPDATE ON `tax_codes`
FOR EACH ROW
BEGIN
  IF NEW.company_id <> OLD.company_id THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: a tax code cannot move to another company';
  END IF;
  IF NEW.rate <> OLD.rate AND EXISTS (SELECT 1 FROM tax_transactions WHERE tax_code_id = OLD.id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: the rate of a tax code used on posted documents cannot change';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- A line's (or catalog item's) tax code belongs to the same company.
-- ---------------------------------------------------------------------------
CREATE TRIGGER `invoice_lines_tax_bi` BEFORE INSERT ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN invoices i ON i.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND i.id = NEW.invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `invoice_lines_tax_bu` BEFORE UPDATE ON `invoice_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN invoices i ON i.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND i.id = NEW.invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_lines_tax_bi` BEFORE INSERT ON `credit_note_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN credit_notes n ON n.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND n.id = NEW.credit_note_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `credit_note_lines_tax_bu` BEFORE UPDATE ON `credit_note_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN credit_notes n ON n.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND n.id = NEW.credit_note_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bill_lines_tax_bi` BEFORE INSERT ON `bill_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN bills b ON b.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND b.id = NEW.bill_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `bill_lines_tax_bu` BEFORE UPDATE ON `bill_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN bills b ON b.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND b.id = NEW.bill_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `recurring_invoice_lines_tax_bi` BEFORE INSERT ON `recurring_invoice_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN recurring_invoices r ON r.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND r.id = NEW.recurring_invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `recurring_invoice_lines_tax_bu` BEFORE UPDATE ON `recurring_invoice_lines`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes c JOIN recurring_invoices r ON r.company_id = c.company_id
                      WHERE c.id = NEW.tax_code_id AND r.id = NEW.recurring_invoice_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `items_tax_bi` BEFORE INSERT ON `items`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM tax_codes WHERE id = NEW.tax_code_id AND company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

CREATE TRIGGER `items_tax_bu` BEFORE UPDATE ON `items`
FOR EACH ROW
BEGIN
  IF NEW.tax_code_id IS NOT NULL AND NOT (NEW.tax_code_id <=> OLD.tax_code_id)
     AND NOT EXISTS (SELECT 1 FROM tax_codes WHERE id = NEW.tax_code_id AND company_id = NEW.company_id) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax code belongs to another company';
  END IF;
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- Tax transactions: written once, with the journal entry they belong to.
-- ---------------------------------------------------------------------------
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
--> statement-breakpoint

CREATE TRIGGER `tax_transactions_bu` BEFORE UPDATE ON `tax_transactions`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax transactions are immutable';
END;
--> statement-breakpoint

CREATE TRIGGER `tax_transactions_bd` BEFORE DELETE ON `tax_transactions`
FOR EACH ROW
BEGIN
  SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'LEDGER: tax transactions cannot be deleted';
END;
--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- A document is posted with its tax, and voided with the mirror rows.
-- (Further BEFORE UPDATE triggers: they run last, after the document's own
-- and the ones that refuse voiding a paid or credited document.)
-- ---------------------------------------------------------------------------
CREATE TRIGGER `invoices_tax_bu` BEFORE UPDATE ON `invoices`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF OLD.status = 'draft' AND NEW.status = 'issued' THEN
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

CREATE TRIGGER `credit_notes_tax_bu` BEFORE UPDATE ON `credit_notes`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF OLD.status = 'draft' AND NEW.status = 'issued' THEN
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

-- Bills from stock receipts have no lines and no tax; they are born posted.
CREATE TRIGGER `bills_tax_bu` BEFORE UPDATE ON `bills`
FOR EACH ROW
BEGIN
  DECLARE v_net DECIMAL(25,4) DEFAULT 0;
  DECLARE v_tax DECIMAL(25,4) DEFAULT 0;
  IF OLD.status = 'draft' AND NEW.status = 'posted' THEN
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
