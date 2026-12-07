/**
 * The database must protect the ledger even when the application is bypassed.
 * These tests use raw SQL against the triggers and CHECK constraints.
 */
import type { ResultSetHeader } from "mysql2";
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createBankAccount, importStatement, listStatementLines, startReconciliation } from "@/lib/banking";
import { addCurrency, postRevaluation, setRate } from "@/lib/currency";
import { createCustomer, createInvoice, recordPayment, recordRefund } from "@/lib/invoicing";
import { createAccount, createEntry } from "@/lib/ledger";
import { createBill, createSupplier, recordSupplierPayment } from "@/lib/purchasing";
import { db, freshCompany } from "./helpers";

const pool = () => getPool();

async function rawFails(sql: string, params: unknown[], pattern: RegExp) {
  await expect(pool().query(sql, params)).rejects.toThrow(pattern);
}

async function postedEntry() {
  const ctx = await freshCompany();
  const entry = await createEntry(
    db,
    ctx.companyId,
    {
      date: "2026-01-10",
      description: "Posted",
      lines: [
        { accountId: ctx.cash, debit: "100" },
        { accountId: ctx.revenue, credit: "100" },
      ],
    },
    { post: true },
  );
  return { ...ctx, entry };
}

async function rawDraft(companyId: number) {
  const [res] = await pool().query<ResultSetHeader>(
    "INSERT INTO journal_entries (company_id, entry_date, description) VALUES (?, '2026-01-10', 'raw draft')",
    [companyId],
  );
  return res.insertId;
}

describe("database guards", () => {
  it("refuses to insert an entry that is already posted", async () => {
    const { companyId } = await freshCompany();
    await rawFails(
      "INSERT INTO journal_entries (company_id, entry_number, entry_date, description, status, posted_at) VALUES (?, 999, '2026-01-10', 'x', 'posted', NOW())",
      [companyId],
      /must be created as drafts/,
    );
  });

  it("refuses to change or delete a posted entry", async () => {
    const { entry } = await postedEntry();
    await rawFails("UPDATE journal_entries SET description = 'tampered' WHERE id = ?", [entry.id], /immutable/);
    await rawFails("UPDATE journal_entries SET status = 'draft' WHERE id = ?", [entry.id], /immutable/);
    await rawFails("DELETE FROM journal_entries WHERE id = ?", [entry.id], /cannot be deleted/);
  });

  it("refuses to change, add or delete lines of a posted entry", async () => {
    const { entry, cash } = await postedEntry();
    const lineId = entry.lines[0].id;
    await rawFails("UPDATE journal_lines SET debit = 1 WHERE id = ?", [lineId], /immutable/);
    await rawFails("DELETE FROM journal_lines WHERE id = ?", [lineId], /cannot be deleted/);
    await rawFails(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit) VALUES (?, 3, ?, 5)",
      [entry.id, cash],
      /posted journal entry/,
    );
  });

  it("refuses to post an unbalanced entry directly", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    const id = await rawDraft(companyId);
    await pool().query(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, 1, ?, 100, 0), (?, 2, ?, 0, 90)",
      [id, cash, id, revenue],
    );
    await rawFails(
      "UPDATE journal_entries SET status = 'posted', entry_number = 1, posted_at = NOW() WHERE id = ?",
      [id],
      /debits must equal total credits/,
    );
  });

  it("refuses to post into a closed period directly", async () => {
    const { companyId, cash, revenue } = await freshCompany();
    await pool().query("UPDATE fiscal_periods SET status = 'closed' WHERE company_id = ? AND start_date = '2026-01-01'", [
      companyId,
    ]);
    const id = await rawDraft(companyId);
    await pool().query(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, 1, ?, 100, 0), (?, 2, ?, 0, 100)",
      [id, cash, id, revenue],
    );
    await rawFails(
      "UPDATE journal_entries SET status = 'posted', entry_number = 1, posted_at = NOW() WHERE id = ?",
      [id],
      /open fiscal period/,
    );
  });

  it("refuses lines that are both sides, neither side, or negative", async () => {
    const { companyId, cash } = await freshCompany();
    const id = await rawDraft(companyId);
    const insert = "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit) VALUES (?, ?, ?, ?, ?)";
    await rawFails(insert, [id, 1, cash, 5, 5], /journal_lines_one_side_chk/);
    await rawFails(insert, [id, 2, cash, 0, 0], /journal_lines_one_side_chk/);
    await rawFails(insert, [id, 3, cash, -5, 0], /journal_lines_one_side_chk/);
  });

  it("refuses a line using another company's account", async () => {
    const { companyId } = await freshCompany();
    const other = await freshCompany();
    const id = await rawDraft(companyId);
    await rawFails(
      "INSERT INTO journal_lines (entry_id, line_no, account_id, debit) VALUES (?, 1, ?, 5)",
      [id, other.cash],
      /another company/,
    );
  });

  it("refuses overlapping fiscal periods", async () => {
    const { companyId } = await freshCompany();
    await rawFails(
      "INSERT INTO fiscal_periods (company_id, name, start_date, end_date) VALUES (?, 'Overlap', '2026-03-15', '2026-04-15')",
      [companyId],
      /cannot overlap/,
    );
  });

  it("keeps the cash flow category on balance sheet accounts only", async () => {
    const { cash, revenue } = await freshCompany();
    await rawFails("UPDATE accounts SET cash_flow_category = NULL WHERE id = ?", [cash], /accounts_cash_flow_chk/);
    await rawFails("UPDATE accounts SET cash_flow_category = 'operating' WHERE id = ?", [revenue], /accounts_cash_flow_chk/);
  });
});

describe("banking guards", () => {
  const bankId = async (companyId: number, accountId: number) => {
    const [rows] = await pool().query("SELECT id FROM bank_accounts WHERE company_id = ? AND account_id = ?", [companyId, accountId]);
    return (rows as Array<{ id: number }>)[0].id;
  };
  const insertId = async (sql: string, params: unknown[]) => (await pool().query<ResultSetHeader>(sql, params))[0].insertId;
  const startRec =
    "INSERT INTO bank_reconciliations (company_id, bank_account_id, statement_date, opening_balance, closing_balance) VALUES (?, ?, ?, ?, ?)";
  const clear = "INSERT INTO bank_reconciliation_lines (company_id, reconciliation_id, journal_line_id) VALUES (?, ?, ?)";

  /** A posted 100.00 deposit on 10 Jan and a completed reconciliation that cleared it. */
  async function reconciled() {
    const ctx = await postedEntry();
    const bank = await bankId(ctx.companyId, ctx.cash);
    const bankLine = ctx.entry.lines.find((l) => l.accountId === ctx.cash)!.id;
    const rec = await insertId(startRec, [ctx.companyId, bank, "2026-01-31", 0, 100]);
    await pool().query(clear, [ctx.companyId, rec, bankLine]);
    await pool().query("UPDATE bank_reconciliations SET status = 'completed', completed_at = NOW(3) WHERE id = ?", [rec]);
    return { ...ctx, bank, bankLine, rec };
  }

  it("only lets a postable, non-control asset that is not receivables be a bank account", async () => {
    const { companyId, receivable, capital, cash, acct } = await freshCompany();
    const other = await freshCompany();
    const insert = "INSERT INTO bank_accounts (company_id, account_id) VALUES (?, ?)";
    await rawFails(insert, [companyId, receivable], /receivable account cannot be a bank account/);
    await rawFails(insert, [companyId, capital], /postable asset account/);
    await rawFails(insert, [companyId, acct("1000")], /postable asset account/);
    await rawFails(insert, [companyId, other.acct("1500")], /postable asset account/);
    await rawFails(insert, [companyId, cash], /bank_accounts_account_uq|Duplicate/);
    await rawFails(
      "UPDATE bank_accounts SET account_id = ? WHERE company_id = ? AND account_id = ?",
      [acct("1500"), companyId, cash],
      /cannot move to another company or ledger account/,
    );
  });

  it("starts reconciliations open, in date order, from the last closing balance", async () => {
    const { companyId, bank, rec } = await reconciled();
    await rawFails(
      "INSERT INTO bank_reconciliations (company_id, bank_account_id, statement_date, opening_balance, closing_balance, status, completed_at) VALUES (?, ?, '2026-02-28', 100, 100, 'completed', NOW(3))",
      [companyId, bank],
      /starts open/,
    );
    await rawFails(startRec, [companyId, bank, "2026-01-31", 100, 100], /must be after the last reconciliation/);
    await rawFails(startRec, [companyId, bank, "2026-01-15", 100, 100], /must be after the last reconciliation/);
    await rawFails(startRec, [companyId, bank, "2026-02-28", 0, 100], /opening balance must be the closing balance/);
    const next = await insertId(startRec, [companyId, bank, "2026-02-28", 100, 100]);
    await rawFails(startRec, [companyId, bank, "2026-03-31", 100, 100], /already has a reconciliation in progress/);
    // With a later one, the first cannot be reopened.
    await rawFails(
      "UPDATE bank_reconciliations SET status = 'open', completed_at = NULL WHERE id = ?",
      [rec],
      /only the latest reconciliation/,
    );
    await pool().query("DELETE FROM bank_reconciliations WHERE id = ?", [next]);
    await pool().query("UPDATE bank_reconciliations SET status = 'open', completed_at = NULL WHERE id = ?", [rec]);
  });

  it("completes a reconciliation only when the cleared balance equals the statement", async () => {
    const { companyId, cash, entry } = await postedEntry();
    const bank = await bankId(companyId, cash);
    const rec = await insertId(startRec, [companyId, bank, "2026-01-31", 0, 80]);
    const complete = "UPDATE bank_reconciliations SET status = 'completed', completed_at = NOW(3) WHERE id = ?";
    await rawFails(complete, [rec], /cleared balance does not equal/);
    await pool().query(clear, [companyId, rec, entry.lines.find((l) => l.accountId === cash)!.id]);
    await rawFails(complete, [rec], /cleared balance does not equal/); // 100 cleared, statement says 80
    await rawFails("UPDATE bank_reconciliations SET statement_date = '2026-02-01' WHERE id = ?", [rec], /cannot change/);
    await rawFails("UPDATE bank_reconciliations SET opening_balance = 20 WHERE id = ?", [rec], /cannot change/);
    await pool().query("UPDATE bank_reconciliations SET closing_balance = 100 WHERE id = ?", [rec]);
    await pool().query(complete, [rec]);
  });

  it("locks a completed reconciliation and its cleared lines", async () => {
    const { rec, bankLine, companyId } = await reconciled();
    await rawFails("UPDATE bank_reconciliations SET closing_balance = 5 WHERE id = ?", [rec], /locked/);
    await rawFails("UPDATE bank_reconciliations SET notes = 'x' WHERE id = ?", [rec], /locked/);
    await rawFails("DELETE FROM bank_reconciliation_lines WHERE reconciliation_id = ?", [rec], /locked/);
    await rawFails("DELETE FROM bank_reconciliations WHERE id = ?", [rec], /cannot be deleted|foreign key/i);
    await rawFails(clear, [companyId, rec, bankLine], /locked|Duplicate/);
    await rawFails("UPDATE bank_reconciliation_lines SET journal_line_id = journal_line_id WHERE reconciliation_id = ?", [rec], /cannot be changed/);
  });

  it("only clears posted lines of the bank account dated up to the statement, and each once", async () => {
    const { companyId, bank, bankLine, cash, revenue, entry } = await reconciled();
    const later = await createEntry(
      db,
      companyId,
      { date: "2026-03-05", description: "Later", lines: [{ accountId: cash, debit: "40" }, { accountId: revenue, credit: "40" }] },
      { post: true },
    );
    const draft = await createEntry(db, companyId, {
      date: "2026-02-05",
      description: "Draft",
      lines: [{ accountId: cash, debit: "7" }, { accountId: revenue, credit: "7" }],
    });
    const other = await postedEntry();
    const rec = await insertId(startRec, [companyId, bank, "2026-02-28", 100, 100]);
    const lineOf = (e: typeof entry, accountId: number) => e.lines.find((l) => l.accountId === accountId)!.id;
    await rawFails(clear, [companyId, rec, lineOf(later, cash)], /dated after the statement date/);
    await rawFails(clear, [companyId, rec, lineOf(draft, cash)], /only posted lines/);
    await rawFails(clear, [companyId, rec, lineOf(entry, revenue)], /not on this bank account/);
    await rawFails(clear, [companyId, rec, lineOf(other.entry, other.cash)], /only posted lines of the same company/);
    await rawFails(clear, [companyId, rec, bankLine], /bank_rec_lines_line_uq|Duplicate/); // cleared by January
  });

  it("keeps imported rows as the bank wrote them and their matches honest", async () => {
    const { companyId, bank, bankLine, entry, revenue } = await reconciled();
    const imp = await insertId("INSERT INTO bank_statement_imports (company_id, bank_account_id, file_name) VALUES (?, ?, 'x.csv')", [
      companyId,
      bank,
    ]);
    const insert =
      "INSERT INTO bank_statement_lines (company_id, bank_account_id, import_id, line_date, description, amount, line_hash, occurrence, journal_line_id) VALUES (?, ?, ?, '2026-01-10', 'Deposit', ?, ?, ?, ?)";
    await rawFails(insert, [companyId, bank, imp, 100, "h", 1, bankLine], /imported unmatched/);
    await rawFails(insert, [companyId, bank, imp, 0, "h", 1, null], /bank_lines_amount_chk/);
    const row = await insertId(insert, [companyId, bank, imp, 100, "h", 1, null]);
    const wrong = await insertId(insert, [companyId, bank, imp, 60, "h", 2, null]);
    const out = await insertId(insert, [companyId, bank, imp, -100, "h2", 1, null]);
    await rawFails(insert, [companyId, bank, imp, 100, "h", 1, null], /bank_lines_dedupe_uq|Duplicate/);

    await rawFails("UPDATE bank_statement_lines SET amount = 99 WHERE id = ?", [row], /cannot be changed/);
    await rawFails("UPDATE bank_statement_lines SET line_date = '2026-01-11' WHERE id = ?", [row], /cannot be changed/);
    await rawFails("UPDATE bank_statement_imports SET file_name = 'y.csv' WHERE id = ?", [imp], /cannot be changed/);

    const match = "UPDATE bank_statement_lines SET journal_line_id = ? WHERE id = ?";
    await rawFails(match, [bankLine, wrong], /same amount and direction/);
    await rawFails(match, [bankLine, out], /same amount and direction/);
    await rawFails(match, [entry.lines.find((l) => l.accountId === revenue)!.id, row], /posted line on its own bank account/);
    await pool().query(match, [bankLine, row]);
    await rawFails("UPDATE bank_statement_lines SET ignored = 1 WHERE id = ?", [row], /bank_lines_ignored_chk/);
    // The line was cleared by a completed reconciliation: the match is final.
    await rawFails(match, [null, row], /completed reconciliation/);
    await rawFails("DELETE FROM bank_statement_lines WHERE id = ?", [row], /matched statement row cannot be deleted/);
    await pool().query("DELETE FROM bank_statement_lines WHERE id = ?", [wrong]);
  });
});

describe("currency guards", () => {
  const insertId = async (sql: string, params: unknown[]) => (await pool().query<ResultSetHeader>(sql, params))[0].insertId;

  /** EUR at 1.10 (1.20 from 31 Jan), a EUR bank account holding 500 EUR, a EUR customer and supplier. */
  async function world() {
    const ctx = await freshCompany();
    const { companyId } = ctx;
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.10" });
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-31", rate: "1.20" });
    const eur = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    const eurBank = await createBankAccount(db, companyId, { accountId: eur.id, currency: "EUR" });
    const customer = await createCustomer(db, companyId, { name: "Euro GmbH", currency: "EUR" });
    const local = await createCustomer(db, companyId, { name: "Local Inc" });
    const supplier = await createSupplier(db, companyId, { name: "Lieferant AG", currency: "EUR" });
    const funding = await createEntry(
      db,
      companyId,
      {
        date: "2026-01-10",
        description: "Euro funding",
        lines: [
          { accountId: eur.id, debit: "550", foreignAmount: "500" },
          { accountId: ctx.capital, credit: "550" },
        ],
      },
      { post: true },
    );
    const invoice = (customerId: number, amount: string, issueDate = "2026-01-15") =>
      createInvoice(
        db,
        companyId,
        {
          customerId,
          issueDate,
          dueDate: issueDate,
          lines: [{ description: "Work", quantity: "1", unitPrice: amount, revenueAccountId: ctx.revenue }],
        },
        { issue: true },
      );
    return { ...ctx, eur: eur.id, eurBank, customer, local, supplier, funding, invoice };
  }

  it("keeps the base currency apart from the foreign ones, and used currencies in place", async () => {
    const { companyId, customer, revenue, eur } = await world();
    await rawFails("INSERT INTO company_currencies (company_id, currency) VALUES (?, 'USD')", [companyId], /base currency is not a foreign currency/);
    await rawFails("UPDATE company_currencies SET currency = 'GBP' WHERE company_id = ?", [companyId], /cannot be changed/);
    await rawFails("DELETE FROM company_currencies WHERE company_id = ? AND currency = 'EUR'", [companyId], /cannot be removed/);
    await rawFails("UPDATE companies SET base_currency = 'GBP' WHERE id = ?", [companyId], /cannot change once entries are posted/);
    const empty = await freshCompany();
    await addCurrency(db, empty.companyId, "EUR");
    await rawFails("UPDATE companies SET base_currency = 'EUR' WHERE id = ?", [empty.companyId], /cannot be one of the foreign currencies/);
    await rawFails("UPDATE companies SET fx_gain_loss_account_id = ? WHERE id = ?", [empty.cash, empty.companyId], /postable income or expense/);

    // Rates: positive, and only for a currency that is switched on (never the base currency).
    const rate = "INSERT INTO exchange_rates (company_id, currency, rate_date, rate) VALUES (?, ?, '2026-05-01', ?)";
    await rawFails(rate, [companyId, "EUR", 0], /exchange_rates_rate_chk/);
    await rawFails(rate, [companyId, "USD", 1], /exchange_rates_currency_fk|foreign key/i);
    await rawFails(rate, [companyId, "GBP", 1.3], /exchange_rates_currency_fk|foreign key/i);

    // Customers, suppliers and accounts.
    await rawFails("INSERT INTO customers (company_id, name, currency) VALUES (?, 'Yen KK', 'JPY')", [companyId], /not one of the company's currencies/);
    await rawFails("INSERT INTO suppliers (company_id, name, currency) VALUES (?, 'Yen KK', 'JPY')", [companyId], /not one of the company's currencies/);
    await rawFails("UPDATE accounts SET currency = 'EUR' WHERE id = ?", [revenue], /only a cash or bank asset|only an asset/);
    await rawFails("UPDATE accounts SET currency = NULL WHERE id = ?", [eur], /cannot change once it has entries/);
    await pool().query("UPDATE customers SET currency = NULL WHERE id = ?", [customer.id]); // no documents yet
    await pool().query("UPDATE customers SET currency = 'EUR' WHERE id = ?", [customer.id]);
  });

  it("fixes the currency of a customer or supplier with documents, and of their documents", async () => {
    const { companyId, customer, local, supplier, invoice, acct } = await world();
    const inv = await invoice(customer.id, "100");
    await rawFails("UPDATE customers SET currency = NULL WHERE id = ?", [customer.id], /cannot change once they have documents/);
    await rawFails("UPDATE invoices SET exchange_rate = 2 WHERE id = ?", [inv.id], /immutable|keeps its currency/);
    await rawFails("UPDATE invoices SET base_total = 1 WHERE id = ?", [inv.id], /immutable|keeps its currency/);
    const draft = "INSERT INTO invoices (company_id, customer_id, issue_date, due_date, currency) VALUES (?, ?, '2026-01-15', '2026-01-15', ?)";
    await rawFails(draft, [companyId, customer.id, null], /in its customer's currency/);
    await rawFails(draft, [companyId, local.id, "EUR"], /in its customer's currency/);
    const credit = "INSERT INTO credit_notes (company_id, customer_id, issue_date, currency) VALUES (?, ?, '2026-01-15', ?)";
    await rawFails(credit, [companyId, customer.id, null], /in its customer's currency/);

    const b = await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-01-15",
        dueDate: "2026-01-15",
        supplierReference: "L-1",
        lines: [{ description: "Service", accountId: acct("5300"), quantity: "1", unitPrice: "100" }],
      },
      { post: true },
    );
    await rawFails("UPDATE suppliers SET currency = NULL WHERE id = ?", [supplier.id], /cannot change once they have documents/);
    await rawFails("UPDATE bills SET exchange_rate = 2 WHERE id = ?", [b.id], /immutable|keeps its currency/);
    await rawFails(
      "INSERT INTO bills (company_id, supplier_id, bill_date, due_date, currency) VALUES (?, ?, '2026-01-15', '2026-01-15', NULL)",
      [companyId, supplier.id],
      /in its supplier's currency/,
    );
  });

  it("keeps the base values of payments, allocations and refunds honest", async () => {
    const { companyId, customer, local, supplier, eur, cash, invoice, acct, funding } = await world();
    // 100 EUR on account at 1.20 = 120 of credit; an invoice of 50 EUR = 55.
    const p = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-01-20",
      depositAccountId: eur,
      amount: "100",
      exchangeRate: "1.20",
      allocations: [],
    });
    const inv = await invoice(customer.id, "50", "2026-01-21");
    await rawFails("UPDATE customer_payments SET base_amount = 1 WHERE id = ?", [p.id], /immutable|keeps its currency/);
    await rawFails("UPDATE customer_payments SET exchange_rate = 2 WHERE id = ?", [p.id], /immutable|keeps its currency/);
    const alloc =
      "INSERT INTO payment_allocations (payment_id, invoice_id, amount, applied_date, base_amount, source_base_amount, fx_entry_id) VALUES (?, ?, ?, '2026-01-25', ?, ?, ?)";
    await rawFails(alloc, [p.id, inv.id, 50, -1, 60, null], /cannot be negative|chk/);
    await rawFails(alloc, [p.id, inv.id, 50, 60, 60, null], /more than the invoice's base value/);
    await rawFails(alloc, [p.id, inv.id, 50, 55, 130, null], /more than the payment's base value/);
    // The exchange difference entry must be a posted entry of the company.
    const other = await postedEntry();
    await rawFails(alloc, [p.id, inv.id, 50, 55, 60, other.entry.id], /posted entry of the same company/);

    // A base-currency customer: base values are the amounts and there is no exchange difference.
    const lp = await recordPayment(db, companyId, {
      customerId: local.id,
      paymentDate: "2026-01-20",
      depositAccountId: cash,
      amount: "30",
      allocations: [],
    });
    const linv = await invoice(local.id, "30", "2026-01-21");
    await rawFails(alloc, [lp.id, linv.id, 10, 10, 10, funding.id], /no exchange difference/);
    const id = await insertId(alloc, [lp.id, linv.id, 10, 99, 99, null]);
    const [rows] = await pool().query("SELECT base_amount, source_base_amount FROM payment_allocations WHERE id = ?", [id]);
    expect((rows as Array<Record<string, string>>)[0]).toEqual({ base_amount: "10.0000", source_base_amount: "10.0000" });

    const r = await recordRefund(db, companyId, { type: "payment", id: p.id }, {
      refundDate: "2026-01-26",
      paidFromAccountId: eur,
      amount: "10",
      exchangeRate: "1.30",
    });
    await rawFails("UPDATE customer_refunds SET source_base_amount = 1 WHERE id = ?", [r.id], /immutable|keeps its currency/);

    const b = await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-01-15",
        dueDate: "2026-01-15",
        supplierReference: "L-1",
        lines: [{ description: "Service", accountId: acct("5300"), quantity: "1", unitPrice: "100" }],
      },
      { post: true },
    );
    const sp = await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-01-20",
      paidFromAccountId: eur,
      amount: "40",
      allocations: [{ billId: b.id, amount: "40" }],
    });
    await rawFails("UPDATE supplier_payments SET base_amount = 1 WHERE id = ?", [sp.id], /immutable|keeps its currency/);
  });

  it("only posts foreign amounts where they belong", async () => {
    const { companyId, eur, cash, revenue, capital } = await world();
    const lines = "INSERT INTO journal_lines (entry_id, line_no, account_id, debit, credit, currency, foreign_amount) VALUES (?, 1, ?, 100, 0, ?, ?), (?, 2, ?, 0, 100, ?, ?)";
    const post = "UPDATE journal_entries SET status = 'posted', entry_number = 900, posted_at = NOW() WHERE id = ?";
    // A currency and its amount go together.
    const a = await rawDraft(companyId);
    await rawFails(lines, [a, eur, "EUR", null, a, capital, null, null], /journal_lines_foreign_chk/);
    await rawFails(lines, [a, eur, null, 90, a, capital, null, null], /journal_lines_foreign_chk/);
    // A line on a foreign account needs the amount in its currency.
    await pool().query(lines, [a, eur, null, null, a, capital, null, null]);
    await rawFails(post, [a], /needs the amount in that currency/);
    // Other accounts (except receivables and payables) carry none.
    const b = await rawDraft(companyId);
    await pool().query(lines, [b, cash, null, null, b, revenue, "EUR", 90]);
    await rawFails(post, [b], /only receivable, payable and foreign-account lines/);
    // Nor a currency the company does not use.
    const c = await rawDraft(companyId);
    const [ar] = await pool().query("SELECT receivable_account_id AS id FROM companies WHERE id = ?", [companyId]);
    await pool().query(lines, [c, (ar as Array<{ id: number }>)[0].id, "JPY", 90, c, revenue, null, null]);
    await rawFails(post, [c], /a currency the company does not use/);
  });

  it("keeps revaluations immutable and their lines out of the bank reconciliation", async () => {
    const { companyId, eurBank, eur } = await world();
    const rev = await postRevaluation(db, companyId, { date: "2026-01-31" });
    await rawFails("UPDATE fx_revaluations SET revaluation_date = '2026-01-30' WHERE id = ?", [rev.id], /immutable/);
    await rawFails("UPDATE fx_revaluations SET bank_entry_id = NULL WHERE id = ?", [rev.id], /immutable/);
    await rawFails("DELETE FROM fx_revaluations WHERE id = ?", [rev.id], /cannot be deleted/);
    await rawFails("UPDATE fx_revaluation_lines SET adjustment = 0 WHERE revaluation_id = ?", [rev.id], /immutable/);
    await rawFails("DELETE FROM fx_revaluation_lines WHERE revaluation_id = ?", [rev.id], /immutable/);
    // Voiding needs its entries reversed.
    await rawFails("UPDATE fx_revaluations SET status = 'void', voided_at = NOW(3) WHERE id = ?", [rev.id], /reversing each of its entries/);
    const insert =
      "INSERT INTO fx_revaluations (company_id, revaluation_number, revaluation_date, status, bank_entry_id, voided_at) VALUES (?, ?, ?, ?, ?, ?)";
    await rawFails(insert, [companyId, 50, "2026-02-28", "void", rev.bankEntry!.id, new Date()], /recorded as posted/);
    await rawFails(insert, [companyId, 50, "2026-01-31", "posted", rev.bankEntry!.id, null], /dated after the last one/);
    await rawFails(insert, [companyId, 50, "2026-02-28", "posted", null, null], /at least one journal entry/);
    const other = await postedEntry();
    await rawFails(insert, [companyId, 50, "2026-02-28", "posted", other.entry.id, null], /posted entries of the same company/);

    // The revaluation's bank line moves no money: it can't be cleared or matched.
    const [found] = await pool().query(
      "SELECT l.id FROM journal_lines l WHERE l.entry_id = ? AND l.account_id = ?",
      [rev.bankEntry!.id, eur],
    );
    const revLine = (found as Array<{ id: number }>)[0].id;
    const rec = await startReconciliation(db, companyId, eurBank.id, { statementDate: "2026-01-31", closingBalance: "500" });
    await rawFails(
      "INSERT INTO bank_reconciliation_lines (company_id, reconciliation_id, journal_line_id) VALUES (?, ?, ?)",
      [companyId, rec.id, revLine],
      /moves no money and cannot be cleared/,
    );
    await importStatement(db, companyId, eurBank.id, {
      fileName: "eur.csv",
      text: "Date,Description,Amount\n2026-01-31,Adjustment,50.00",
      mapping: {
        hasHeader: true,
        dateColumn: 0,
        dateFormat: "ymd",
        descriptionColumn: 1,
        referenceColumn: null,
        amountMode: "single",
        amountColumn: 2,
        flipSign: false,
        inColumn: null,
        outColumn: null,
        decimal: ".",
      },
    });
    const [row] = await listStatementLines(db, companyId, eurBank.id);
    await rawFails("UPDATE bank_statement_lines SET journal_line_id = ? WHERE id = ?", [revLine, row.id], /moves no money and cannot be matched/);
  });
});
