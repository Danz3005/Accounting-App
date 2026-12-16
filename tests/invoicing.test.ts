import type { ResultSetHeader } from "mysql2";
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import {
  accountBalances,
  closePeriod,
  findPeriodForDate,
  getEntry,
  LedgerError,
  reopenPeriod,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import {
  createCustomer,
  createInvoice,
  deleteInvoiceDraft,
  findInvoiceForEntry,
  formatInvoiceNumber,
  getInvoice,
  getInvoiceSettings,
  invoiceStats,
  issueInvoice,
  lineAmounts,
  listInvoices,
  countInvoices,
  normalizeInvoice,
  parseInvoiceNumber,
  updateCustomer,
  updateInvoiceDraft,
  updateInvoiceSettings,
  voidInvoice,
  type InvoiceInput,
} from "@/lib/invoicing";
import { money } from "@/lib/money";
import { db, freshCompany } from "./helpers";

async function expectLedgerError(p: Promise<unknown>, code: LedgerError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected LedgerError ${code}`).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
  return err as LedgerError;
}

async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Acme Corp", email: "Billing@Acme.test" });
  const sales = ctx.acct("4010");
  const service = ctx.acct("4020");
  const tax = ctx.acct("2100");
  const input = (over: Partial<InvoiceInput> = {}): InvoiceInput => ({
    customerId: customer.id,
    issueDate: "2026-03-10",
    dueDate: "2026-04-09",
    reference: "PO-77",
    lines: [
      { description: "Widgets", quantity: "3", unitPrice: "19.99", taxRate: "12", revenueAccountId: sales },
      { description: "Installation", quantity: "1.5", unitPrice: "80", taxRate: "0", revenueAccountId: service },
    ],
    ...over,
  });
  return { ...ctx, customer, sales, service, tax, input };
}

async function balanceOf(companyId: number, accountId: number) {
  const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
  return b ? money(b.net).toFixed(2) : "0.00";
}

describe("invoice arithmetic", () => {
  it("rounds each line to cents, half up, and totals the rounded lines", () => {
    expect(lineAmounts(money("3"), money("19.99"), money("12"))).toEqual({
      amount: money("59.97"),
      taxAmount: money("7.20"), // 7.1964
    });
    // 0.125 rounds up, not to even.
    expect(lineAmounts(money("1"), money("0.125"), money("0")).amount.toFixed(2)).toBe("0.13");
    expect(lineAmounts(money("1"), money("10.05"), money("5")).taxAmount.toFixed(2)).toBe("0.50"); // 0.5025

    const n = normalizeInvoice({
      customerId: 1,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      lines: [
        { description: "A", quantity: "3", unitPrice: "19.99", taxRate: "12", revenueAccountId: 1 },
        { description: "", quantity: "", unitPrice: "", revenueAccountId: 1 }, // blank: ignored
        { description: "B", quantity: "1,000", unitPrice: "0.0333", revenueAccountId: 1 },
      ],
    });
    expect(n.lines).toHaveLength(2);
    expect(n.lines[1]).toMatchObject({ lineNo: 2, quantity: "1000.0000", amount: "33.3000", taxRate: "0.0000" });
    expect([n.subtotal, n.taxTotal, n.total]).toEqual(["93.2700", "7.2000", "100.4700"]);
  });

  it("validates lines and dates", () => {
    const base = { customerId: 1, issueDate: "2026-03-10", dueDate: "2026-03-20" };
    const lineError = (line: Record<string, unknown>) => {
      try {
        normalizeInvoice({ ...base, lines: [{ description: "X", quantity: "1", unitPrice: "1", revenueAccountId: 1, ...line }] });
      } catch (e) {
        return (e as LedgerError).details?.lineErrors as Record<number, string>;
      }
      return null;
    };
    expect(lineError({ quantity: "0" })?.[0]).toMatch(/Quantity/);
    expect(lineError({ quantity: "-2" })?.[0]).toMatch(/Quantity/);
    expect(lineError({ unitPrice: "abc" })?.[0]).toMatch(/Price/);
    expect(lineError({ taxRate: "101" })?.[0]).toMatch(/Tax rate/);
    expect(lineError({ description: " " })?.[0]).toMatch(/description/);
    expect(lineError({ revenueAccountId: null })?.[0]).toMatch(/revenue account/);
    expect(lineError({})).toBeNull();
    expect(() => normalizeInvoice({ ...base, lines: [] })).toThrow(/at least one line/);
    expect(() => normalizeInvoice({ ...base, dueDate: "2026-03-01", lines: [] })).toThrow(/due date/);
    expect(() => normalizeInvoice({ ...base, issueDate: "2026-02-30", lines: [] })).toThrow(/issue date/);
  });

  it("formats and parses invoice numbers", () => {
    expect(formatInvoiceNumber(7)).toBe("INV-0007");
    expect(formatInvoiceNumber(null)).toBe("Draft");
    expect(parseInvoiceNumber("INV-0012")).toBe(12);
    expect(parseInvoiceNumber("inv12")).toBe(12);
    expect(parseInvoiceNumber("acme")).toBeNull();
  });
});

describe("customers", () => {
  it("creates, normalizes and updates customers per company", async () => {
    const { companyId, customer } = await setup();
    expect(customer).toMatchObject({ name: "Acme Corp", email: "billing@acme.test", phone: null, isActive: true });
    await expectLedgerError(createCustomer(db, companyId, { name: "  " }), "VALIDATION");
    await expectLedgerError(createCustomer(db, companyId, { name: "X", email: "not-an-email" }), "VALIDATION");
    const updated = await updateCustomer(db, companyId, customer.id, { name: "Acme Ltd", isActive: false });
    expect(updated).toMatchObject({ name: "Acme Ltd", email: null, isActive: false });

    const other = await freshCompany();
    await expectLedgerError(updateCustomer(db, other.companyId, customer.id, { name: "Stolen" }), "NOT_FOUND");
  });
});

describe("draft invoices", () => {
  it("saves, edits and deletes drafts without touching the ledger", async () => {
    const { companyId, receivable, input } = await setup();
    const draft = await createInvoice(db, companyId, input());
    expect(draft).toMatchObject({
      status: "draft",
      invoiceNumber: null,
      label: "Draft",
      subtotal: "179.9700",
      taxTotal: "7.2000",
      total: "187.1700",
      journalEntry: null,
    });
    expect(draft.lines.map((l) => l.amount)).toEqual(["59.9700", "120.0000"]);

    const edited = await updateInvoiceDraft(db, companyId, draft.id, input({ lines: [input().lines[1]] }));
    expect(edited.lines).toHaveLength(1);
    expect(edited.total).toBe("120.0000");
    expect(await balanceOf(companyId, receivable)).toBe("0.00");

    await deleteInvoiceDraft(db, companyId, draft.id);
    await expectLedgerError(getInvoice(db, companyId, draft.id), "NOT_FOUND");
  });

  it("refuses customers and accounts from other companies, inactive customers and non-income accounts", async () => {
    const { companyId, customer, input, acct } = await setup();
    const other = await setup();
    await expectLedgerError(createInvoice(db, other.companyId, input()), "VALIDATION"); // customer of another company
    await expectLedgerError(
      createInvoice(db, companyId, input({ lines: [{ ...input().lines[0], revenueAccountId: other.sales }] })),
      "ACCOUNT_INVALID",
    );
    await expectLedgerError(
      createInvoice(db, companyId, input({ lines: [{ ...input().lines[0], revenueAccountId: acct("1020") }] })),
      "ACCOUNT_INVALID",
    );
    await expectLedgerError(
      createInvoice(db, companyId, input({ lines: [{ ...input().lines[0], revenueAccountId: acct("4000") }] })),
      "ACCOUNT_INVALID",
    );
    await updateCustomer(db, companyId, customer.id, { name: customer.name, isActive: false });
    await expectLedgerError(createInvoice(db, companyId, input()), "VALIDATION");
  });
});

describe("issuing invoices", () => {
  it("assigns a number and posts Dr receivable / Cr revenue per account / Cr tax", async () => {
    const { companyId, receivable, sales, service, tax, input } = await setup();
    const inv = await createInvoice(db, companyId, input(), { issue: true });
    expect(inv).toMatchObject({ status: "issued", invoiceNumber: 1, label: "INV-0001" });
    expect(inv.journalEntry?.entryNumber).toBe(1);

    const entry = await getEntry(db, companyId, inv.journalEntry!.id);
    expect(entry).toMatchObject({
      status: "posted",
      entryDate: "2026-03-10",
      reference: "INV-0001",
      totalDebit: "187.1700",
      totalCredit: "187.1700",
    });
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [receivable, "187.1700", "0.0000"],
      [sales, "0.0000", "59.9700"],
      [service, "0.0000", "120.0000"],
      [tax, "0.0000", "7.2000"],
    ]);
    expect(await balanceOf(companyId, receivable)).toBe("187.17");
    expect((await trialBalance(db, companyId)).balanced).toBe(true);
    expect(await findInvoiceForEntry(db, companyId, entry.id)).toMatchObject({ id: inv.id, label: "INV-0001" });
    expect((await getInvoiceSettings(db, companyId)).nextInvoiceNumber).toBe(2);
  });

  it("combines lines that share a revenue account and skips zero-amount credits", async () => {
    const { companyId, sales, input } = await setup();
    const inv = await createInvoice(
      db,
      companyId,
      input({
        lines: [
          { description: "A", quantity: "1", unitPrice: "10", revenueAccountId: sales },
          { description: "B", quantity: "2", unitPrice: "5", revenueAccountId: sales },
          { description: "Free sample", quantity: "1", unitPrice: "0", revenueAccountId: sales },
        ],
      }),
      { issue: true },
    );
    const entry = await getEntry(db, companyId, inv.journalEntry!.id);
    expect(entry.lines).toHaveLength(2);
    expect(entry.lines[1]).toMatchObject({ accountId: sales, credit: "20.0000" });
  });

  it("issued invoices are frozen in the service", async () => {
    const { companyId, input } = await setup();
    const inv = await createInvoice(db, companyId, input(), { issue: true });
    await expectLedgerError(updateInvoiceDraft(db, companyId, inv.id, input()), "IMMUTABLE");
    await expectLedgerError(deleteInvoiceDraft(db, companyId, inv.id), "IMMUTABLE");
    await expectLedgerError(issueInvoice(db, companyId, inv.id), "IMMUTABLE");
    // The posted entry can only be undone by voiding the invoice.
    await expectLedgerError(reverseEntry(db, companyId, inv.journalEntry!.id, { date: "2026-03-11" }), "IMMUTABLE");
  });

  it("refuses to issue a zero invoice, or one with tax but no tax account", async () => {
    const { companyId, sales, receivable, input } = await setup();
    const zero = await createInvoice(
      db,
      companyId,
      input({ lines: [{ description: "Free", quantity: "1", unitPrice: "0", revenueAccountId: sales }] }),
    );
    await expectLedgerError(issueInvoice(db, companyId, zero.id), "VALIDATION");

    await updateInvoiceSettings(db, companyId, { receivableAccountId: receivable, salesTaxAccountId: null });
    const taxed = await createInvoice(db, companyId, input());
    const err = await expectLedgerError(issueInvoice(db, companyId, taxed.id), "VALIDATION");
    expect(err.message).toMatch(/sales tax account/);
    expect((await getInvoice(db, companyId, taxed.id)).status).toBe("draft");
  });

  it("a closed period blocks issuing and does not consume an invoice number", async () => {
    const { companyId, input } = await setup();
    const period = await findPeriodForDate(db, companyId, "2026-03-10");
    await closePeriod(db, companyId, period!.id);
    const draft = await createInvoice(db, companyId, input());
    await expectLedgerError(issueInvoice(db, companyId, draft.id), "PERIOD_CLOSED");
    expect((await getInvoice(db, companyId, draft.id)).status).toBe("draft");

    const april = await createInvoice(db, companyId, input({ issueDate: "2026-04-01", dueDate: "2026-05-01" }), {
      issue: true,
    });
    expect(april.invoiceNumber).toBe(1);

    await reopenPeriod(db, companyId, period!.id);
    expect((await issueInvoice(db, companyId, draft.id)).invoiceNumber).toBe(2);
  });

  it("parallel issues get unique, gapless invoice numbers", async () => {
    const { companyId, input } = await setup();
    const drafts = await Promise.all(Array.from({ length: 6 }, () => createInvoice(db, companyId, input())));
    const issued = await Promise.all(drafts.map((d) => issueInvoice(db, companyId, d.id)));
    expect(issued.map((i) => i.invoiceNumber).sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6]);
  });
});

describe("voiding invoices", () => {
  it("posts a reversal, keeps the invoice and its number, and clears the receivable", async () => {
    const { companyId, receivable, input } = await setup();
    const inv = await createInvoice(db, companyId, input(), { issue: true });
    await expectLedgerError(voidInvoice(db, companyId, inv.id, { date: "2026-03-01" }), "VALIDATION"); // before issue

    const voided = await voidInvoice(db, companyId, inv.id, { date: "2026-03-20" });
    expect(voided).toMatchObject({ status: "void", invoiceNumber: 1 });
    const reversal = await getEntry(db, companyId, voided.voidEntry!.id);
    expect(reversal).toMatchObject({ status: "posted", entryDate: "2026-03-20", reversalOf: { id: inv.journalEntry!.id } });
    expect(await balanceOf(companyId, receivable)).toBe("0.00");

    await expectLedgerError(voidInvoice(db, companyId, inv.id, { date: "2026-03-21" }), "ALREADY_REVERSED");
    const draft = await createInvoice(db, companyId, input());
    await expectLedgerError(voidInvoice(db, companyId, draft.id, { date: "2026-03-21" }), "VALIDATION");
  });
});

describe("stored invoices", () => {
  it("lists with status filters, search and overdue flags, and totals what is outstanding", async () => {
    const { companyId, input } = await setup();
    const other = await createCustomer(db, companyId, { name: "Globex" });
    const paidLate = await createInvoice(db, companyId, input(), { issue: true }); // due 2026-04-09
    const later = await createInvoice(db, companyId, input({ issueDate: "2026-05-01", dueDate: "2026-06-30", reference: "Q2" }), {
      issue: true,
    });
    await createInvoice(db, companyId, input({ customerId: other.id }));
    const voided = await createInvoice(db, companyId, input(), { issue: true });
    await voidInvoice(db, companyId, voided.id, { date: "2026-03-15" });

    const today = "2026-05-15";
    const labels = async (o: Parameters<typeof listInvoices>[2]) =>
      (await listInvoices(db, companyId, o)).map((i) => i.label);

    expect(await labels({ today })).toHaveLength(4);
    expect(await labels({ today, filter: "draft" })).toEqual(["Draft"]);
    expect(await labels({ today, filter: "issued" })).toEqual(["INV-0002", "INV-0001"]);
    expect(await labels({ today, filter: "overdue" })).toEqual(["INV-0001"]);
    expect(await labels({ today, filter: "void" })).toEqual(["INV-0003"]);
    expect(await labels({ today, search: "glob" })).toEqual(["Draft"]);
    expect(await labels({ today, search: "INV-0002" })).toEqual(["INV-0002"]);
    expect(await labels({ today, search: "q2" })).toEqual(["INV-0002"]);
    expect(await labels({ today, search: "100%" })).toEqual([]);
    // Issue-date period, paging and the count agree with the list.
    expect(await labels({ today, from: "2026-05-01", to: "2026-05-31" })).toEqual(["INV-0002"]);
    expect(await labels({ today, to: "2026-04-30" })).toHaveLength(3);
    expect(await labels({ today, limit: 2, offset: 2 })).toEqual((await labels({ today })).slice(2, 4));
    expect(await countInvoices(db, companyId, { today })).toBe(4);
    expect(await countInvoices(db, companyId, { today, filter: "unpaid", from: "2026-05-01" })).toBe(1);

    const rows = await listInvoices(db, companyId, { today });
    expect(rows.find((r) => r.id === paidLate.id)?.overdue).toBe(true);
    expect(rows.find((r) => r.id === later.id)?.overdue).toBe(false);

    expect(await invoiceStats(db, companyId, today)).toEqual({
      drafts: 1,
      draftsTotal: "187.1700",
      outstandingCount: 2,
      outstanding: "374.3400",
      overdueCount: 1,
      overdue: "187.1700",
    });
    // Other companies see none of it.
    const stranger = await freshCompany();
    expect(await listInvoices(db, stranger.companyId, { today })).toEqual([]);
  });
});

describe("invoice settings", () => {
  it("new companies default to 1100 / 2100 and only accept suitable accounts", async () => {
    const { companyId, receivable, tax, acct } = await setup();
    expect(await getInvoiceSettings(db, companyId)).toEqual({
      receivableAccountId: receivable,
      salesTaxAccountId: tax,
      defaultDepositAccountId: acct("1020"),
      nextInvoiceNumber: 1,
    });
    await expectLedgerError(
      updateInvoiceSettings(db, companyId, { receivableAccountId: acct("2100"), salesTaxAccountId: null }),
      "ACCOUNT_INVALID",
    );
    await expectLedgerError(
      updateInvoiceSettings(db, companyId, { receivableAccountId: acct("1000"), salesTaxAccountId: null }),
      "ACCOUNT_INVALID",
    ); // header
    await expectLedgerError(
      updateInvoiceSettings(db, companyId, { receivableAccountId: receivable, salesTaxAccountId: acct("4010") }),
      "ACCOUNT_INVALID",
    );
  });
});

describe("invoice database guards", () => {
  const pool = () => getPool();
  const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
    expect(pool().query(sql, params)).rejects.toThrow(pattern);

  it("refuses to change, delete or re-line an issued invoice", async () => {
    const { companyId, input } = await setup();
    const inv = await createInvoice(db, companyId, input(), { issue: true });
    await rawFails("UPDATE invoices SET total = 1, subtotal = 1, tax_total = 0 WHERE id = ?", [inv.id], /immutable/);
    await rawFails("UPDATE invoices SET status = 'draft' WHERE id = ?", [inv.id], /immutable/);
    await rawFails("DELETE FROM invoices WHERE id = ?", [inv.id], /cannot be deleted/);
    await rawFails("UPDATE invoice_lines SET unit_price = 1 WHERE invoice_id = ?", [inv.id], /immutable/);
    await rawFails("DELETE FROM invoice_lines WHERE invoice_id = ?", [inv.id], /cannot be deleted/);
    await rawFails(
      "INSERT INTO invoice_lines (invoice_id, line_no, description, quantity, unit_price, amount, tax_amount, revenue_account_id) VALUES (?, 9, 'x', 1, 1, 1, 0, ?)",
      [inv.id, inv.lines[0].revenueAccountId],
      /cannot add lines/,
    );
  });

  it("refuses to insert an issued invoice or issue one without a posted entry or matching totals", async () => {
    const { companyId, customer, input } = await setup();
    await rawFails(
      "INSERT INTO invoices (company_id, customer_id, invoice_number, status, issue_date, due_date, journal_entry_id) VALUES (?, ?, 99, 'issued', '2026-03-10', '2026-03-10', 1)",
      [companyId, customer.id],
      /created as drafts/,
    );
    const draft = await createInvoice(db, companyId, input());
    // Drafts may still be edited.
    const [ok] = await pool().query<ResultSetHeader>("UPDATE invoices SET notes = 'fine' WHERE id = ?", [draft.id]);
    expect(ok.affectedRows).toBe(1);
    // Issuing by hand with a draft (unposted) entry is refused.
    const [entry] = await pool().query<ResultSetHeader>(
      "INSERT INTO journal_entries (company_id, entry_date, description) VALUES (?, '2026-03-10', 'raw')",
      [companyId],
    );
    await rawFails(
      "UPDATE invoices SET status = 'issued', invoice_number = 50, journal_entry_id = ? WHERE id = ?",
      [entry.insertId, draft.id],
      /posted journal entry/,
    );
  });

  it("refuses a customer of another company", async () => {
    const { companyId } = await setup();
    const other = await setup();
    await rawFails(
      "INSERT INTO invoices (company_id, customer_id, issue_date, due_date) VALUES (?, ?, '2026-03-10', '2026-03-10')",
      [companyId, other.customer.id],
      /another company/,
    );
  });
});
