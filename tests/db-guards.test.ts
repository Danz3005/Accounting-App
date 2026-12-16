/**
 * The database must protect the ledger even when the application is bypassed.
 * These tests use raw SQL against the triggers and CHECK constraints.
 */
import type { ResultSetHeader } from "mysql2";
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { addCurrency, postRevaluation, setAccountCurrency, setRate } from "@/lib/currency";
import { createCustomer, createInvoice, recordPayment, recordRefund } from "@/lib/invoicing";
import { cashFlow, createAccount, createEntry, getAccount, updateAccount } from "@/lib/ledger";
import { money } from "@/lib/money";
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

  it("refuses to delete a fiscal period", async () => {
    const { companyId } = await freshCompany();
    await rawFails("DELETE FROM fiscal_periods WHERE company_id = ? AND start_date = '2026-05-01'", [companyId], /cannot be deleted/);
  });

  it("refuses credit applied in a closed period directly", async () => {
    const { companyId, cash, revenue, acct } = await freshCompany();
    const customer = await createCustomer(db, companyId, { name: "Closed Month Ltd" });
    const inv = await createInvoice(
      db,
      companyId,
      {
        customerId: customer.id,
        issueDate: "2026-04-10",
        dueDate: "2026-04-10",
        lines: [{ description: "Work", quantity: "1", unitPrice: "100", revenueAccountId: revenue }],
      },
      { issue: true },
    );
    const p = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-04-12",
      depositAccountId: cash,
      amount: "100",
      allocations: [],
    });
    const supplier = await createSupplier(db, companyId, { name: "Closed Month Supplies" });
    const b = await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-04-10",
        dueDate: "2026-04-10",
        supplierReference: "CM-1",
        lines: [{ description: "Service", accountId: acct("5300"), quantity: "1", unitPrice: "100" }],
      },
      { post: true },
    );
    const sp = await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-04-12",
      paidFromAccountId: cash,
      method: "bank_transfer",
      amount: "100",
      allocations: [],
    });
    await pool().query("UPDATE fiscal_periods SET status = 'closed' WHERE company_id = ? AND start_date = '2026-04-01'", [
      companyId,
    ]);
    await rawFails(
      "INSERT INTO payment_allocations (payment_id, invoice_id, amount, base_amount, source_base_amount, applied_date) VALUES (?, ?, 50, 50, 50, '2026-04-20')",
      [p.id, inv.id],
      /applied date is not in an open fiscal period/,
    );
    await rawFails(
      "INSERT INTO supplier_payment_allocations (payment_id, bill_id, amount, base_amount, source_base_amount, applied_date) VALUES (?, ?, 50, 50, 50, '2026-04-20')",
      [sp.id, b.id],
      /applied date is not in an open fiscal period/,
    );
    // The same allocation in an open month is fine.
    await pool().query(
      "INSERT INTO payment_allocations (payment_id, invoice_id, amount, base_amount, source_base_amount, applied_date) VALUES (?, ?, 50, 50, 50, '2026-05-02')",
      [p.id, inv.id],
    );
  });

  it("keeps the cash flow category on balance sheet accounts only", async () => {
    const { cash, revenue } = await freshCompany();
    await rawFails("UPDATE accounts SET cash_flow_category = NULL WHERE id = ?", [cash], /accounts_cash_flow_chk/);
    await rawFails("UPDATE accounts SET cash_flow_category = 'operating' WHERE id = ?", [revenue], /accounts_cash_flow_chk/);
  });
});

describe("cash account guards", () => {
  it("keeps the cash flag to postable, non-control asset accounts that are not receivables", async () => {
    const { companyId, cash, receivable, revenue, acct } = await freshCompany();
    const flag = "UPDATE accounts SET is_cash = 1 WHERE company_id = ? AND id = ?";
    await rawFails(flag, [companyId, revenue], /accounts_cash_chk|CONSTRAINT/);
    await rawFails(flag, [companyId, acct("2010")], /accounts_cash_chk|CONSTRAINT/);
    await rawFails(flag, [companyId, acct("1000")], /accounts_cash_chk|CONSTRAINT/); // a header
    await rawFails(flag, [companyId, receivable], /receivable account cannot be a cash account/);
    // The starter chart's cash and bank accounts are cash; the receivable account can't take their place.
    await rawFails(
      "UPDATE companies SET receivable_account_id = ? WHERE id = ?",
      [cash, companyId],
      /cash account cannot be the receivable account/,
    );
  });

  it("is ticked on the account, and counts in the cash flow statement", async () => {
    const { companyId, cash, receivable, capital, acct } = await freshCompany();
    expect((await getAccount(db, companyId, cash)).isCash).toBe(true);
    expect((await getAccount(db, companyId, acct("1010"))).isCash).toBe(true);
    await expect(updateAccount(db, companyId, receivable, { isCash: true })).rejects.toThrow(/can't count as cash/);
    await expect(updateAccount(db, companyId, capital, { isCash: true })).rejects.toThrow(/Only a postable asset account/);

    const savings = await createAccount(db, companyId, { code: "1030", name: "Savings", type: "asset" });
    await createEntry(
      db,
      companyId,
      {
        date: "2026-01-10",
        description: "To savings",
        lines: [
          { accountId: savings.id, debit: "300" },
          { accountId: capital, credit: "300" },
        ],
      },
      { post: true },
    );
    const range = { from: "2026-01-01", to: "2026-12-31" };
    expect((await cashFlow(db, companyId, range)).cashAccounts.map((c) => c.accountId)).not.toContain(savings.id);
    await updateAccount(db, companyId, savings.id, { isCash: true });
    const flow = await cashFlow(db, companyId, range);
    expect(flow).toMatchObject({ reconciles: true });
    expect(flow.cashAccounts.map((c) => c.accountId)).toContain(savings.id);
    expect(money(flow.closingCash.amount).toFixed(2)).toBe("300.00");
  });
});

describe("currency guards", () => {
  const insertId = async (sql: string, params: unknown[]) => (await pool().query<ResultSetHeader>(sql, params))[0].insertId;

  /** EUR at 1.10 (1.20 from 31 Jan), a EUR cash account holding 500 EUR, a EUR customer and supplier. */
  async function world() {
    const ctx = await freshCompany();
    const { companyId } = ctx;
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.10" });
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-31", rate: "1.20" });
    const eur = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    await setAccountCurrency(db, companyId, eur.id, "EUR");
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
    return { ...ctx, eur: eur.id, customer, local, supplier, funding, invoice };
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

  it("keeps revaluations and their lines immutable", async () => {
    const { companyId, eur } = await world();
    const rev = await postRevaluation(db, companyId, { date: "2026-01-31" });
    // The foreign cash account's line names its ledger account.
    const [named] = await pool().query("SELECT account_id FROM fx_revaluation_lines WHERE revaluation_id = ? AND kind = 'bank'", [rev.id]);
    expect((named as Array<{ account_id: number }>).map((r) => Number(r.account_id))).toEqual([eur]);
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
  });
});
