import { describe, expect, it } from "vitest";
import { createBankAccount } from "@/lib/banking";
import { addCurrency, setRate } from "@/lib/currency";
import { buildExport, ExportNotFound } from "@/lib/exports";
import { accountNet } from "@/lib/inventory/module";
import {
  agedReceivables,
  applyCredit,
  createCreditNote,
  createCustomer,
  createInvoice,
  customerStatement,
  recordPayment,
  recordRefund,
  statementPeriod,
  voidInvoice,
  voidPayment,
} from "@/lib/invoicing";
import { renderStatementPdf, statementPdfName } from "@/lib/invoicing/statement-pdf";
import { createAccount, LedgerError } from "@/lib/ledger";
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

/** A company with one customer and a helper that issues an invoice of one line. */
async function setup() {
  const ctx = await freshCompany();
  const { companyId } = ctx;
  const customer = await createCustomer(db, companyId, { name: "Beta Retail", email: "ap@beta.test", address: "1 High Street" });
  const invoice = (price: string, issueDate: string, dueDate: string, opts: { customerId?: number; issue?: boolean } = {}) =>
    createInvoice(
      db,
      companyId,
      {
        customerId: opts.customerId ?? customer.id,
        issueDate,
        dueDate,
        lines: [{ description: "Goods", quantity: "1", unitPrice: price, revenueAccountId: ctx.acct("4010") }],
      },
      { issue: opts.issue ?? true },
    );
  const statement = (from: string, to: string, customerId = customer.id) => customerStatement(db, companyId, customerId, { from, to });
  /** The lines as [date, type, number, charge, credit, balance]. */
  const rows = async (from: string, to: string) =>
    (await statement(from, to)).lines.map((l) => [
      l.date,
      l.type,
      l.label,
      money(l.charge).toFixed(2),
      money(l.credit).toFixed(2),
      money(l.balance).toFixed(2),
    ]);
  /** The statement's closing balance is what aged receivables shows for the customer that day. */
  const tiesToAging = async (to: string) => {
    const st = await statement("2026-01-01", to);
    const ar = await agedReceivables(db, companyId, { asOf: to, customerId: customer.id });
    expect(st.closingBalance, `closing balance on ${to}`).toBe(ar.total);
    expect(st.agrees).toBe(true);
    return st.closingBalance;
  };
  return { ...ctx, customer, invoice, statement, rows, tiesToAging };
}

describe("customer statement", () => {
  it("lists invoices, payments, credit notes and refunds with a running balance", async () => {
    const { companyId, cash, receivable, customer, invoice, statement, rows, tiesToAging, acct } = await setup();
    const inv1 = await invoice("80", "2026-02-20", "2026-03-22");
    const inv2 = await invoice("100", "2026-03-10", "2026-04-09");
    // 150 received: 80 and 20 on the invoices, 50 left as credit.
    const pay = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      reference: "TRF 991",
      amount: "150",
      allocations: [
        { invoiceId: inv1.id, amount: "80" },
        { invoiceId: inv2.id, amount: "20" },
      ],
    });
    await createCreditNote(
      db,
      companyId,
      {
        customerId: customer.id,
        invoiceId: inv2.id,
        issueDate: "2026-03-15",
        lines: [{ description: "Discount", quantity: "1", unitPrice: "30", revenueAccountId: acct("4010") }],
      },
      { issue: true },
    );
    await recordRefund(db, companyId, { type: "payment", id: pay.id }, { refundDate: "2026-03-20", paidFromAccountId: cash, amount: "50" });

    const march = await statement("2026-03-01", "2026-03-31");
    expect(march).toMatchObject({
      customer: { id: customer.id, name: "Beta Retail", email: "ap@beta.test", address: "1 High Street" },
      currency: null,
      from: "2026-03-01",
      to: "2026-03-31",
      openingBalance: "80.0000",
      charges: "150.0000",
      credits: "180.0000",
      closingBalance: "50.0000",
      agrees: true,
    });
    expect(await rows("2026-03-01", "2026-03-31")).toEqual([
      ["2026-03-10", "Invoice", "INV-0002", "100.00", "0.00", "180.00"],
      ["2026-03-12", "Payment", "PAY-0001", "0.00", "150.00", "30.00"],
      ["2026-03-15", "Credit note", "CN-0001", "0.00", "30.00", "0.00"],
      ["2026-03-20", "Refund", "RFD-0001", "50.00", "0.00", "50.00"],
    ]);
    expect(march.lines.map((l) => l.details)).toEqual([
      "Due Apr 09, 2026",
      "Bank transfer · TRF 991",
      "For INV-0002",
      "Credit paid back",
    ]);
    expect(march.lines.map((l) => [l.kind, l.documentId])).toEqual([
      ["invoice", inv2.id],
      ["payment", pay.id],
      ["credit_note", expect.any(Number)],
      ["refund", expect.any(Number)],
    ]);
    // 50 is still owed on the second invoice, not yet due.
    expect(march.aging).toMatchObject({ buckets: { current: "50.0000", d1_30: "0.0000" }, credit: "0.0000", total: "50.0000" });

    // With one customer the closing balance is Accounts Receivable itself, on any date.
    for (const day of ["2026-02-19", "2026-02-20", "2026-03-11", "2026-03-12", "2026-03-15", "2026-03-20", "2026-12-31"]) {
      expect(money(await tiesToAging(day)).toFixed(4), `receivables on ${day}`).toBe(
        money(await accountNet(db, companyId, receivable, day)).toFixed(4),
      );
    }

    // Money on account is a line; applying it to an invoice later is not.
    const deposit = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-22",
      depositAccountId: cash,
      method: "cash",
      amount: "40",
      allocations: [],
    });
    expect((await statement("2026-03-01", "2026-03-23")).aging).toMatchObject({ credit: "40.0000", total: "10.0000" });
    await applyCredit(db, companyId, { type: "payment", id: deposit.id }, { date: "2026-03-25", allocations: [{ invoiceId: inv2.id, amount: "40" }] });
    expect((await rows("2026-03-21", "2026-03-31"))).toEqual([["2026-03-22", "Payment", "PAY-0002", "0.00", "40.00", "10.00"]]);
    expect(await tiesToAging("2026-03-23")).toBe("10.0000");
    expect(await tiesToAging("2026-03-31")).toBe("10.0000");

    // Drafts and other customers never show.
    const other = await createCustomer(db, companyId, { name: "Gamma Ltd" });
    await invoice("999", "2026-03-11", "2026-04-10", { customerId: other.id });
    await invoice("500", "2026-03-18", "2026-04-17", { issue: false });
    await createCreditNote(db, companyId, {
      customerId: customer.id,
      issueDate: "2026-03-19",
      lines: [{ description: "Not issued", quantity: "1", unitPrice: "5", revenueAccountId: acct("4010") }],
    });
    expect((await statement("2026-03-01", "2026-03-31")).lines).toHaveLength(5);
    expect(await tiesToAging("2026-03-31")).toBe("10.0000");
    expect(await statement("2026-03-01", "2026-03-31", other.id)).toMatchObject({
      openingBalance: "0.0000",
      closingBalance: "999.0000",
      agrees: true,
    });
  });

  it("brings the balance forward from one period to the next", async () => {
    const { companyId, cash, customer, invoice, statement, rows } = await setup();
    const inv = await invoice("80", "2026-02-20", "2026-03-22");
    await invoice("100", "2026-03-10", "2026-04-09");
    await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-04-02",
      depositAccountId: cash,
      amount: "80",
      allocations: [{ invoiceId: inv.id, amount: "80" }],
    });

    expect(await statement("2026-01-01", "2026-01-31")).toMatchObject({ openingBalance: "0.0000", lines: [], closingBalance: "0.0000", agrees: true });
    const feb = await statement("2026-02-01", "2026-02-28");
    expect(feb).toMatchObject({ openingBalance: "0.0000", closingBalance: "80.0000" });
    const march = await statement("2026-03-01", "2026-03-31");
    expect(march.openingBalance).toBe(feb.closingBalance);
    expect(march.closingBalance).toBe("180.0000");
    // On 31 March the February invoice is 9 days late.
    expect(march.aging.buckets).toMatchObject({ current: "100.0000", d1_30: "80.0000" });
    const april = await statement("2026-04-01", "2026-04-30");
    expect(april.openingBalance).toBe(march.closingBalance);
    expect(await rows("2026-04-01", "2026-04-30")).toEqual([["2026-04-02", "Payment", "PAY-0001", "0.00", "80.00", "100.00"]]);
    // One day is a period too: the from date is in, the day before is brought forward.
    expect(await statement("2026-03-10", "2026-03-10")).toMatchObject({ openingBalance: "80.0000", closingBalance: "180.0000" });
    expect(await statement("2026-03-11", "2026-03-11")).toMatchObject({ openingBalance: "180.0000", lines: [] });
  });

  it("shows a void as its own line on the void date", async () => {
    const { companyId, cash, customer, invoice, statement, rows, tiesToAging } = await setup();
    const inv = await invoice("100", "2026-03-10", "2026-04-09");
    const pay = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "100",
      allocations: [{ invoiceId: inv.id, amount: "100" }],
    });
    const before = await statement("2026-03-01", "2026-03-31");
    expect(before.closingBalance).toBe("0.0000");

    await voidPayment(db, companyId, pay.id, { date: "2026-04-02" });
    await voidInvoice(db, companyId, inv.id, { date: "2026-04-05" });
    // Issued and voided on one day: the invoice comes first.
    const slip = await invoice("7", "2026-04-06", "2026-05-06");
    await voidInvoice(db, companyId, slip.id, { date: "2026-04-06" });

    // March reads as it did before anything was voided.
    expect(await statement("2026-03-01", "2026-03-31")).toEqual(before);
    expect(await rows("2026-04-01", "2026-04-30")).toEqual([
      ["2026-04-02", "Payment voided", "PAY-0001", "100.00", "0.00", "100.00"],
      ["2026-04-05", "Invoice voided", "INV-0001", "0.00", "100.00", "0.00"],
      ["2026-04-06", "Invoice", "INV-0002", "7.00", "0.00", "7.00"],
      ["2026-04-06", "Invoice voided", "INV-0002", "0.00", "7.00", "0.00"],
    ]);
    const april = await statement("2026-04-01", "2026-04-30");
    expect(april.lines.map((l) => [l.voided, l.details])).toEqual([
      [true, "Voided"],
      [true, "Voided"],
      [false, "Due May 06, 2026"],
      [true, "Voided"],
    ]);
    for (const day of ["2026-03-31", "2026-04-02", "2026-04-04", "2026-04-05", "2026-04-30"]) await tiesToAging(day);
    expect(await tiesToAging("2026-04-03")).toBe("100.0000");
  });

  it("is in a foreign customer's own currency", async () => {
    const ctx = await freshCompany();
    const { companyId } = ctx;
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.10" });
    await setRate(db, companyId, { currency: "EUR", date: "2026-02-01", rate: "1.20" });
    await setRate(db, companyId, { currency: "EUR", date: "2026-03-01", rate: "1.05" });
    const eurLedger = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    await createBankAccount(db, companyId, { accountId: eurLedger.id, currency: "EUR" });
    const customer = await createCustomer(db, companyId, { name: "Euro GmbH", currency: "EUR" });
    const invoice = (amount: string, issueDate: string) =>
      createInvoice(
        db,
        companyId,
        {
          customerId: customer.id,
          issueDate,
          dueDate: issueDate,
          lines: [{ description: "Work", quantity: "1", unitPrice: amount, revenueAccountId: ctx.revenue }],
        },
        { issue: true },
      );
    const first = await invoice("100", "2026-01-10");
    const pay = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-02-05",
      depositAccountId: eurLedger.id,
      amount: "150",
      allocations: [{ invoiceId: first.id, amount: "100" }],
    });
    const second = await invoice("50", "2026-03-05");
    // Applied at another rate: the exchange difference is posted in base currency and is not the customer's business.
    await applyCredit(db, companyId, { type: "payment", id: pay.id }, { date: "2026-03-10", allocations: [{ invoiceId: second.id, amount: "50" }] });

    const st = await customerStatement(db, companyId, customer.id, { from: "2026-01-01", to: "2026-03-31" });
    expect(st).toMatchObject({ currency: "EUR", openingBalance: "0.0000", closingBalance: "0.0000", agrees: true });
    expect(st.lines.map((l) => [l.date, l.type, money(l.charge).toFixed(2), money(l.credit).toFixed(2), money(l.balance).toFixed(2)])).toEqual([
      ["2026-01-10", "Invoice", "100.00", "0.00", "100.00"],
      ["2026-02-05", "Payment", "0.00", "150.00", "-50.00"],
      ["2026-03-05", "Invoice", "50.00", "0.00", "0.00"],
    ]);
    // In credit at the end of February: 50 EUR, as aged receivables says.
    const feb = await customerStatement(db, companyId, customer.id, { from: "2026-02-01", to: "2026-02-28" });
    expect(feb).toMatchObject({ openingBalance: "100.0000", closingBalance: "-50.0000", agrees: true });
    expect(feb.aging).toMatchObject({ credit: "50.0000", total: "-50.0000" });
  });

  it("refuses a bad period and another company's customer", async () => {
    const { companyId, customer, statement } = await setup();
    const err = await expectLedgerError(statement("2026-04-01", "2026-03-31"), "VALIDATION");
    expect(err.message).toMatch(/start date is after/);
    await expectLedgerError(statement("2026-02-30", "2026-03-31"), "VALIDATION");
    await expectLedgerError(statement("2026-03-01", "soon"), "VALIDATION");
    const elsewhere = await freshCompany();
    await expectLedgerError(customerStatement(db, elsewhere.companyId, customer.id, { from: "2026-03-01", to: "2026-03-31" }), "NOT_FOUND");
    await expectLedgerError(customerStatement(db, companyId, 999_999_999, { from: "2026-03-01", to: "2026-03-31" }), "NOT_FOUND");

    // The period a page asks for: this month to today unless it says otherwise.
    expect(statementPeriod({}, "2026-12-08")).toEqual({ from: "2026-12-01", to: "2026-12-08" });
    expect(statementPeriod({ to: "2026-03-31" }, "2026-12-08")).toEqual({ from: "2026-03-01", to: "2026-03-31" });
    expect(statementPeriod({ from: "2026-01-15", to: "2026-03-31" }, "2026-12-08")).toEqual({ from: "2026-01-15", to: "2026-03-31" });
    expect(statementPeriod({ from: "nonsense", to: "2026-13-01" }, "2026-12-08")).toEqual({ from: "2026-12-01", to: "2026-12-08" });
  });

  it("downloads as CSV and PDF", async () => {
    const { companyId, company, cash, customer, invoice, statement } = await setup();
    const inv = await invoice("80", "2026-02-20", "2026-03-22");
    await invoice("100", "2026-03-10", "2026-04-09");
    await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "80",
      allocations: [{ invoiceId: inv.id, amount: "80" }],
    });
    const base = { db, companyId, companyName: "Test & Co", canViewAudit: true, inventory: false };
    const file = await buildExport("customer-statement", {
      ...base,
      params: new URLSearchParams({ customer: String(customer.id), from: "2026-03-01", to: "2026-03-31" }),
    });
    expect(file.filename).toBe("test-co-statement-beta-retail-2026-03-01-to-2026-03-31.csv");
    expect(file.csv.split("\r\n").slice(0, 5)).toEqual([
      "﻿Date,Type,Number,Details,Charges,Credits,Balance",
      "2026-03-01,Balance brought forward,,,,,80.00",
      '2026-03-10,Invoice,INV-0002,"Due Apr 09, 2026",100.00,,180.00',
      "2026-03-12,Payment,PAY-0001,Bank transfer,,80.00,100.00",
      "2026-03-31,Closing balance,,,100.00,80.00,100.00",
    ]);
    await expect(buildExport("customer-statement", { ...base, params: new URLSearchParams() })).rejects.toBeInstanceOf(ExportNotFound);
    await expectLedgerError(
      buildExport("customer-statement", { ...base, params: new URLSearchParams({ customer: "999999999" }) }),
      "NOT_FOUND",
    );

    const st = await statement("2026-03-01", "2026-03-31");
    expect(statementPdfName(st)).toBe("Statement-Beta Retail-2026-03-31");
    const pdf = await renderStatementPdf({ company: { name: company.name }, currency: "USD", statement: st });
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
    // A long statement runs over several pages without failing.
    const long = { ...st, lines: Array.from({ length: 120 }, () => st.lines[0]) };
    const pages = await renderStatementPdf({ company: { name: company.name }, currency: "USD", statement: long });
    expect(pages.length).toBeGreaterThan(pdf.length);
  });
});
