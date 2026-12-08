/**
 * Opening balances: account balances, unpaid invoices and bills, and unused
 * credit brought over from another system.
 */
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { addCurrency, setRate } from "@/lib/currency";
import { agedReceivables, applyCredit, createCustomer, getCreditNote, getInvoice, receivablesCheck, recordPayment, voidInvoice } from "@/lib/invoicing";
import { accountBalances, balanceSheet, closePeriod, findPeriodForDate, getEntry, LedgerError, reverseEntry, trialBalance } from "@/lib/ledger";
import { money } from "@/lib/money";
import {
  createOpeningBalanceAccount,
  createOpeningDocument,
  findOpeningBalanceForEntry,
  getOpeningAccount,
  listOpeningBalances,
  listOpeningDocuments,
  openingAccountBalance,
  openingAccounts,
  postOpeningBalances,
  setOpeningBalanceAccount,
  suggestedOpeningDate,
  voidOpeningBalances,
} from "@/lib/opening";
import { agedPayables, createSupplier, getBill, getSupplierCredit, payablesCheck, recordSupplierPayment, voidBill } from "@/lib/purchasing";
import { listTaxTransactions, taxReport } from "@/lib/tax";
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

const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
  expect(getPool().query(sql, params)).rejects.toThrow(pattern);

async function setup() {
  const ctx = await freshCompany();
  const { companyId, acct } = ctx;
  const opening = acct("3990");
  const payable = acct("2010");
  const customer = await createCustomer(db, companyId, { name: "Beta Retail" });
  const supplier = await createSupplier(db, companyId, { name: "Springfield Power" });
  const net = async (accountId: number) => {
    const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
    return b ? money(b.net).toFixed(2) : "0.00";
  };
  const lines = async (entryId: number) =>
    (await getEntry(db, companyId, entryId)).lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
  return { ...ctx, opening, payable, customer, supplier, net, lines };
}

describe("the opening balance account", () => {
  it("comes with a new company, and can be chosen or added for an old one", async () => {
    const { companyId, opening, capital, cash } = await setup();
    expect((await getOpeningAccount(db, companyId))?.id).toBe(opening);
    await setOpeningBalanceAccount(db, companyId, capital);
    expect((await getOpeningAccount(db, companyId))?.id).toBe(capital);
    // Equity only.
    await expectLedgerError(setOpeningBalanceAccount(db, companyId, cash), "ACCOUNT_INVALID");
    await rawFails("UPDATE companies SET opening_balance_account_id = ? WHERE id = ?", [cash, companyId], /opening balance account must be a postable equity account/);
    // A company from before the feature has none: one is added next to the taken code.
    await getPool().query("UPDATE companies SET opening_balance_account_id = NULL WHERE id = ?", [companyId]);
    expect(await getOpeningAccount(db, companyId)).toBeNull();
    const created = await createOpeningBalanceAccount(db, companyId);
    expect(created).toMatchObject({ code: "3989", name: "Opening Balance Equity", type: "equity" });
    expect((await getOpeningAccount(db, companyId))?.id).toBe(created.id);
  });
});

describe("opening account balances", () => {
  it("posts one entry and sends the difference to the opening balance account", async () => {
    const { companyId, acct, cash, capital, opening, lines } = await setup();
    const loan = acct("2500");
    const equipment = acct("1500");
    const { id, journalEntryId } = await postOpeningBalances(db, companyId, {
      date: "2026-01-01",
      notes: "Old system at 31 December",
      lines: [
        { accountId: cash, debit: "5,000.00" },
        { accountId: equipment, debit: "12000" },
        { accountId: acct("1010"), debit: "", credit: "" }, // blank rows are dropped
        { accountId: loan, credit: "4000" },
        { accountId: capital, credit: "10000" },
      ],
    });
    expect(await lines(journalEntryId)).toEqual([
      [cash, "5000.00", "0.00"],
      [equipment, "12000.00", "0.00"],
      [loan, "0.00", "4000.00"],
      [capital, "0.00", "10000.00"],
      [opening, "0.00", "3000.00"],
    ]);
    const entry = await getEntry(db, companyId, journalEntryId);
    expect(entry).toMatchObject({ status: "posted", entryDate: "2026-01-01", description: "Opening balances", reference: "OPENING" });
    expect(await openingAccountBalance(db, companyId, opening)).toBe("3000.0000");
    expect(await listOpeningBalances(db, companyId)).toMatchObject([
      { id, status: "posted", openingDate: "2026-01-01", total: "17000.0000", accounts: 5, notes: "Old system at 31 December" },
    ]);
    expect(await findOpeningBalanceForEntry(db, companyId, journalEntryId)).toMatchObject({ id, status: "posted" });
    expect(await suggestedOpeningDate(db, companyId)).toBe("2026-01-01");
    expect((await trialBalance(db, companyId)).balanced).toBe(true);
    expect((await balanceSheet(db, companyId, { asOf: "2026-01-31" })).balanced).toBe(true);
  });

  it("adds no balancing line when the balances agree", async () => {
    const { companyId, cash, capital, opening, lines } = await setup();
    const { journalEntryId } = await postOpeningBalances(db, companyId, {
      date: "2026-01-01",
      lines: [
        { accountId: cash, debit: "750" },
        { accountId: capital, credit: "750" },
      ],
    });
    expect(await lines(journalEntryId)).toEqual([
      [cash, "750.00", "0.00"],
      [capital, "0.00", "750.00"],
    ]);
    expect(await openingAccountBalance(db, companyId, opening)).toBe("0.0000");
  });

  it("refuses receivables, payables, the opening account, bad amounts and closed periods", async () => {
    const { companyId, cash, capital, receivable, payable, opening } = await setup();
    const post = (lines: Parameters<typeof postOpeningBalances>[2]["lines"], date = "2026-01-01") =>
      postOpeningBalances(db, companyId, { date, lines });
    expect((await expectLedgerError(post([{ accountId: receivable, debit: "100" }]), "ACCOUNT_INVALID")).message).toMatch(/opening invoices/);
    expect((await expectLedgerError(post([{ accountId: payable, credit: "100" }]), "ACCOUNT_INVALID")).message).toMatch(/opening bills/);
    await expectLedgerError(post([{ accountId: opening, credit: "100" }]), "ACCOUNT_INVALID");
    await expectLedgerError(post([]), "VALIDATION");
    await expectLedgerError(post([{ accountId: cash, debit: "", credit: "" }]), "VALIDATION");
    const both = await expectLedgerError(post([{ accountId: capital, credit: "5" }, { accountId: cash, debit: "10", credit: "10" }]), "VALIDATION");
    expect(both.details?.lineErrors).toEqual({ 1: "Enter a debit or a credit, not both" });
    await expectLedgerError(post([{ accountId: cash, debit: "abc" }]), "VALIDATION");
    await expectLedgerError(post([{ accountId: cash, debit: "1" }, { accountId: cash, debit: "2" }]), "VALIDATION");
    await expectLedgerError(post([{ accountId: cash, debit: "100" }], "2025-12-31"), "PERIOD_CLOSED");
    const january = await findPeriodForDate(db, companyId, "2026-01-01");
    await closePeriod(db, companyId, january!.id);
    await expectLedgerError(post([{ accountId: cash, debit: "100" }]), "PERIOD_CLOSED");
    expect(await listOpeningBalances(db, companyId)).toEqual([]);
    // Without the account nothing is brought over.
    await getPool().query("UPDATE companies SET opening_balance_account_id = NULL WHERE id = ?", [companyId]);
    await expectLedgerError(post([{ accountId: cash, debit: "100" }], "2026-02-01"), "VALIDATION");
  });

  it("leaves out the accounts fed by documents", async () => {
    const { companyId, receivable, payable, opening, cash } = await setup();
    const { rows, excluded } = await openingAccounts(db, companyId);
    expect(excluded.map((a) => a.id).sort()).toEqual([receivable, payable].sort());
    expect(rows.some((a) => a.id === opening)).toBe(false);
    expect(rows.some((a) => a.id === cash)).toBe(true);
    expect(rows.every((a) => a.code !== "1000")).toBe(true); // headers are not postable
  });

  it("is voided by its reversal, and only there", async () => {
    const { companyId, cash, opening, net } = await setup();
    const { id, journalEntryId } = await postOpeningBalances(db, companyId, { date: "2026-01-01", lines: [{ accountId: cash, debit: "900" }] });
    // The entry belongs to the opening balances: not reversed by hand.
    const refused = await expectLedgerError(reverseEntry(db, companyId, journalEntryId, { date: "2026-01-02" }), "IMMUTABLE");
    expect(refused.message).toMatch(/opening balances of 2026-01-01/);
    await expectLedgerError(voidOpeningBalances(db, companyId, id, { date: "2025-12-31" }), "VALIDATION");
    await voidOpeningBalances(db, companyId, id, { date: "2026-01-01" });
    expect(await net(cash)).toBe("0.00");
    expect(await openingAccountBalance(db, companyId, opening)).toBe("0.0000");
    const [row] = await listOpeningBalances(db, companyId);
    expect(row).toMatchObject({ status: "void" });
    expect(row.voidEntryId).not.toBeNull();
    expect(await findOpeningBalanceForEntry(db, companyId, row.voidEntryId!)).toMatchObject({ id, status: "void" });
    await expectLedgerError(voidOpeningBalances(db, companyId, id, { date: "2026-01-01" }), "ALREADY_REVERSED");
    // A void one no longer proposes its date.
    expect(await suggestedOpeningDate(db, companyId)).toBe("2026-01-01"); // the earliest open period
  });

  it("carries the balance of a foreign bank account in both currencies", async () => {
    const { companyId, acct, capital } = await setup();
    const { createAccount } = await import("@/lib/ledger");
    const { createBankAccount } = await import("@/lib/banking");
    await addCurrency(db, companyId, "EUR");
    const eur = await createAccount(db, companyId, { code: "1030", name: "EUR Bank", type: "asset", parentId: acct("1000") });
    await createBankAccount(db, companyId, { accountId: eur.id, currency: "EUR" });
    const missing = await expectLedgerError(
      postOpeningBalances(db, companyId, { date: "2026-01-01", lines: [{ accountId: eur.id, debit: "1100" }] }),
      "VALIDATION",
    );
    expect(missing.details?.lineErrors).toEqual({ 0: "Enter the balance in EUR too" });
    const { journalEntryId } = await postOpeningBalances(db, companyId, {
      date: "2026-01-01",
      lines: [
        { accountId: eur.id, debit: "1100", foreignAmount: "1000" },
        { accountId: capital, credit: "1100" },
      ],
    });
    const entry = await getEntry(db, companyId, journalEntryId);
    expect(entry.lines[0]).toMatchObject({ accountId: eur.id, currency: "EUR", foreignAmount: "1000.0000", debit: "1100.0000" });
  });
});

describe("opening invoices and bills", () => {
  it("brings an unpaid invoice over without tax, aged by its original due date, and it is paid like any other", async () => {
    const { companyId, customer, receivable, opening, cash, lines, net } = await setup();
    const { id } = await createOpeningDocument(db, companyId, {
      kind: "invoice",
      partyId: customer.id,
      date: "2026-01-01",
      dueDate: "2025-11-15", // before the opening date: it was already overdue
      reference: "OLD-1042",
      amount: "1,120.00",
    });
    const inv = await getInvoice(db, companyId, id);
    expect(inv).toMatchObject({
      status: "issued",
      isOpening: true,
      issueDate: "2026-01-01",
      dueDate: "2025-11-15",
      reference: "OLD-1042",
      total: "1120.0000",
      taxTotal: "0.0000",
      balanceDue: "1120.0000",
    });
    expect(inv.lines).toMatchObject([{ description: "Opening balance: OLD-1042", revenueAccountId: opening, amount: "1120.0000" }]);
    expect(await lines(inv.journalEntry!.id)).toEqual([
      [receivable, "1120.00", "0.00"],
      [opening, "0.00", "1120.00"],
    ]);
    // Its tax was reported in the old system: nothing on the tax report.
    expect(await listTaxTransactions(db, companyId, { from: "2026-01-01", to: "2026-12-31" })).toEqual([]);
    const report = await taxReport(db, companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(report).toMatchObject({ netTax: "0.0000", reconciles: true });
    expect(report.sales.rows).toEqual([]);
    // Aged from the original due date: 61 days late at the end of January.
    const aged = await agedReceivables(db, companyId, { asOf: "2026-01-15" });
    expect(aged).toMatchObject({ matches: true, total: "1120.0000" });
    expect(aged.customers[0].invoices[0]).toMatchObject({ daysPastDue: 61, bucket: "d61_90" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });

    const payment = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-01-20",
      depositAccountId: cash,
      amount: "1120",
      allocations: [{ invoiceId: id, amount: "1120" }],
    });
    expect(payment.unusedCredit).toBe("0.0000");
    expect((await getInvoice(db, companyId, id)).balanceDue).toBe("0.0000");
    expect(await net(receivable)).toBe("0.00");
    expect(await listOpeningDocuments(db, companyId)).toMatchObject([
      { kind: "invoice", id, label: inv.label, party: "Beta Retail", status: "settled", total: "1120.0000", open: "0.0000" },
    ]);
  });

  it("brings an unpaid bill over the same way", async () => {
    const { companyId, supplier, payable, opening, cash, lines } = await setup();
    const { id } = await createOpeningDocument(db, companyId, {
      kind: "bill",
      partyId: supplier.id,
      date: "2026-01-01",
      dueDate: "2025-12-20",
      reference: "SP-9001",
      amount: "560",
    });
    const bill = await getBill(db, companyId, id);
    expect(bill).toMatchObject({ status: "posted", isOpening: true, billDate: "2026-01-01", dueDate: "2025-12-20", supplierReference: "SP-9001", total: "560.0000" });
    expect(await lines(bill.journalEntry!.id)).toEqual([
      [opening, "560.00", "0.00"],
      [payable, "0.00", "560.00"],
    ]);
    expect(await listTaxTransactions(db, companyId, { from: "2026-01-01", to: "2026-12-31" })).toEqual([]);
    const aged = await agedPayables(db, companyId, { asOf: "2026-01-15" });
    expect(aged).toMatchObject({ matches: true, total: "560.0000" });
    expect(aged.suppliers[0].bills[0]).toMatchObject({ daysPastDue: 26, bucket: "d1_30" });
    // The supplier's number is still unique among their bills.
    await expectLedgerError(
      createOpeningDocument(db, companyId, { kind: "bill", partyId: supplier.id, date: "2026-01-01", reference: "SP-9001", amount: "10" }),
      "VALIDATION",
    );
    await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-01-10",
      paidFromAccountId: cash,
      method: "bank_transfer",
      amount: "560",
      allocations: [{ billId: id, amount: "560" }],
    });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect((await getBill(db, companyId, id)).balanceDue).toBe("0.0000");
  });

  it("brings unused credit over on both sides, to apply or refund later", async () => {
    const { companyId, customer, supplier, receivable, payable, opening, lines } = await setup();
    const invoice = await createOpeningDocument(db, companyId, { kind: "invoice", partyId: customer.id, date: "2026-01-01", amount: "300" });
    const credit = await createOpeningDocument(db, companyId, {
      kind: "credit-note",
      partyId: customer.id,
      date: "2026-01-01",
      reference: "Deposit",
      amount: "120",
    });
    const cn = await getCreditNote(db, companyId, credit.id);
    expect(cn).toMatchObject({ status: "issued", isOpening: true, total: "120.0000", unused: "120.0000" });
    expect(await lines(cn.journalEntry!.id)).toEqual([
      [opening, "120.00", "0.00"],
      [receivable, "0.00", "120.00"],
    ]);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "120.0000" });
    await applyCredit(db, companyId, { type: "credit_note", id: credit.id }, { date: "2026-01-05", allocations: [{ invoiceId: invoice.id, amount: "120" }] });
    expect((await getInvoice(db, companyId, invoice.id)).balanceDue).toBe("180.0000");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "0.0000" });

    const supplierCredit = await createOpeningDocument(db, companyId, { kind: "supplier-credit", partyId: supplier.id, date: "2026-01-01", amount: "75.50" });
    const sc = await getSupplierCredit(db, companyId, supplierCredit.id);
    expect(sc).toMatchObject({ status: "posted", isOpening: true, total: "75.5000", unused: "75.5000" });
    expect(await lines(sc.journalEntry!.id)).toEqual([
      [payable, "75.50", "0.00"],
      [opening, "0.00", "75.50"],
    ]);
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect(await listTaxTransactions(db, companyId, { from: "2026-01-01", to: "2026-12-31" })).toEqual([]);
    // Dr AR 300 - Cr AR 120 - Dr AP 75.50: the opening account holds the other side of all three.
    expect(await openingAccountBalance(db, companyId, opening)).toBe("255.5000");
    expect((await listOpeningDocuments(db, companyId)).map((d) => [d.kind, d.status, d.open])).toEqual([
      ["invoice", "open", "180.0000"],
      ["credit-note", "settled", "0.0000"],
      ["supplier-credit", "open", "75.5000"],
    ]);
  });

  it("ties out: account balances plus documents bring the opening account back to zero", async () => {
    const { companyId, customer, supplier, cash, capital, opening } = await setup();
    // Old trial balance: Bank 2000, AR 500, AP 300, Capital 2200.
    await postOpeningBalances(db, companyId, {
      date: "2026-01-01",
      lines: [
        { accountId: cash, debit: "2000" },
        { accountId: capital, credit: "2200" },
      ],
    });
    expect(await openingAccountBalance(db, companyId, opening)).toBe("-200.0000");
    await createOpeningDocument(db, companyId, { kind: "invoice", partyId: customer.id, date: "2026-01-01", amount: "500" });
    await createOpeningDocument(db, companyId, { kind: "bill", partyId: supplier.id, date: "2026-01-01", amount: "300" });
    expect(await openingAccountBalance(db, companyId, opening)).toBe("0.0000");
    const tb = await trialBalance(db, companyId);
    expect(tb.balanced).toBe(true);
    const bs = await balanceSheet(db, companyId, { asOf: "2026-01-31" });
    expect(bs.balanced).toBe(true);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true });
  });

  it("validates what is typed and needs the opening balance account", async () => {
    const { companyId, customer } = await setup();
    const add = (over: Record<string, unknown>) =>
      createOpeningDocument(db, companyId, { kind: "invoice", partyId: customer.id, date: "2026-01-01", amount: "100", ...over } as never);
    await expectLedgerError(add({ amount: "0" }), "VALIDATION");
    await expectLedgerError(add({ amount: "-5" }), "VALIDATION");
    await expectLedgerError(add({ amount: "10.005" }), "VALIDATION");
    await expectLedgerError(add({ date: "nope" }), "VALIDATION");
    await expectLedgerError(add({ dueDate: "2026-02-30" }), "VALIDATION");
    await expectLedgerError(add({ partyId: 999_999_999 }), "VALIDATION");
    await expectLedgerError(add({ kind: "receipt" }), "VALIDATION");
    await expectLedgerError(add({ date: "2025-12-31" }), "PERIOD_CLOSED");
    await getPool().query("UPDATE companies SET opening_balance_account_id = NULL WHERE id = ?", [companyId]);
    await expectLedgerError(add({}), "VALIDATION");
    expect(await listOpeningDocuments(db, companyId)).toEqual([]);
  });

  it("is voided like any invoice or bill", async () => {
    const { companyId, customer, supplier, opening, receivable, net } = await setup();
    const inv = await createOpeningDocument(db, companyId, { kind: "invoice", partyId: customer.id, date: "2026-01-01", amount: "400" });
    const bill = await createOpeningDocument(db, companyId, { kind: "bill", partyId: supplier.id, date: "2026-01-01", amount: "150" });
    await voidInvoice(db, companyId, inv.id, { date: "2026-01-01" });
    await voidBill(db, companyId, bill.id, { date: "2026-01-01" });
    expect(await net(receivable)).toBe("0.00");
    expect(await openingAccountBalance(db, companyId, opening)).toBe("0.0000");
    expect((await listOpeningDocuments(db, companyId)).map((d) => [d.kind, d.status])).toEqual([
      ["invoice", "void"],
      ["bill", "void"],
    ]);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true });
  });

  it("books a foreign customer's opening invoice at the typed rate or the rate table's", async () => {
    const { companyId, receivable, opening, lines } = await setup();
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.10" });
    const euro = await createCustomer(db, companyId, { name: "Berlin GmbH", currency: "EUR" });
    const typed = await createOpeningDocument(db, companyId, {
      kind: "invoice",
      partyId: euro.id,
      date: "2026-01-01",
      amount: "1000",
      exchangeRate: "1.08",
    });
    const a = await getInvoice(db, companyId, typed.id);
    expect(a).toMatchObject({ currency: "EUR", exchangeRate: "1.08000000", total: "1000.0000", baseTotal: "1080.0000" });
    expect(await lines(a.journalEntry!.id)).toEqual([
      [receivable, "1080.00", "0.00"],
      [opening, "0.00", "1080.00"],
    ]);
    const fromTable = await createOpeningDocument(db, companyId, { kind: "invoice", partyId: euro.id, date: "2026-01-01", amount: "200" });
    expect(await getInvoice(db, companyId, fromTable.id)).toMatchObject({ exchangeRate: "1.10000000", baseTotal: "220.0000" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect((await agedReceivables(db, companyId, { asOf: "2026-01-31" })).matches).toBe(true);
  });
});

describe("opening balances are guarded in the database", () => {
  it("keeps the opening flag, the untaxed opening line and the opening entry as they are", async () => {
    const { companyId, customer, supplier, cash, revenue } = await setup();
    const inv = await createOpeningDocument(db, companyId, { kind: "invoice", partyId: customer.id, date: "2026-01-01", amount: "100" });
    await rawFails("UPDATE invoices SET is_opening = 0 WHERE id = ?", [inv.id], /opening balance from the start|immutable/);
    // A draft can't be issued as an opening invoice with a line on another account.
    const pool = getPool();
    const [draft] = (await pool.query(
      "INSERT INTO invoices (company_id, customer_id, is_opening, status, issue_date, due_date, subtotal, tax_total, total) VALUES (?, ?, 1, 'draft', '2026-01-01', '2025-12-01', 50, 0, 50)",
      [companyId, customer.id],
    )) as unknown as [{ insertId: number }];
    await pool.query(
      "INSERT INTO invoice_lines (invoice_id, line_no, description, quantity, unit_price, tax_rate, amount, tax_amount, revenue_account_id) VALUES (?, 1, 'x', 1, 50, 0, 50, 0, ?)",
      [draft.insertId, revenue],
    );
    const entryId = (await getInvoice(db, companyId, inv.id)).journalEntry!.id;
    await rawFails(
      "UPDATE invoices SET status = 'issued', invoice_number = 99, journal_entry_id = ?, base_total = total WHERE id = ?",
      [entryId, draft.insertId],
      /an opening invoice is one untaxed amount on the opening balance account/,
    );
    // The due date may only be before the issue date on an opening document.
    await rawFails(
      "INSERT INTO invoices (company_id, customer_id, status, issue_date, due_date, subtotal, tax_total, total) VALUES (?, ?, 'draft', '2026-01-01', '2025-12-01', 0, 0, 0)",
      [companyId, customer.id],
      /invoices_dates_chk|CONSTRAINT/i,
    );
    await rawFails(
      "INSERT INTO bills (company_id, supplier_id, status, bill_date, due_date, subtotal, tax_total, total) VALUES (?, ?, 'draft', '2026-01-01', '2025-12-01', 0, 0, 0)",
      [companyId, supplier.id],
      /bills_dates_chk|CONSTRAINT/i,
    );

    const { id, journalEntryId } = await postOpeningBalances(db, companyId, { date: "2026-01-01", lines: [{ accountId: cash, debit: "10" }] });
    await rawFails("UPDATE opening_balances SET opening_date = '2026-02-01' WHERE id = ?", [id], /posted opening balances are immutable/);
    await rawFails("UPDATE opening_balances SET status = 'void', void_entry_id = ? WHERE id = ?", [journalEntryId, id], /voided by posting the reversal/);
    await rawFails("DELETE FROM opening_balances WHERE id = ?", [id], /cannot be deleted/);
    await rawFails(
      "INSERT INTO opening_balances (company_id, status, opening_date, journal_entry_id) VALUES (?, 'posted', '2026-03-01', ?)",
      [companyId, entryId],
      /need a posted journal entry of the same company and date|not in the opening entry/,
    );
  });
});
