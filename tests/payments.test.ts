import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { accountBalances, closePeriod, findPeriodForDate, getEntry, LedgerError, reverseEntry } from "@/lib/ledger";
import {
  createCustomer,
  createInvoice,
  getInvoice,
  getInvoiceSettings,
  invoiceStats,
  listInvoices,
  openInvoices,
  receivablesCheck,
  recordPayment,
  voidInvoice,
  voidPayment,
  type PaymentInput,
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

async function balanceOf(companyId: number, accountId: number) {
  const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
  return b ? money(b.net).toFixed(2) : "0.00";
}

/** A company with one customer and two issued invoices of 100.00 and 50.00 (no tax). */
async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Beta Retail" });
  const other = await createCustomer(db, ctx.companyId, { name: "Gamma Ltd" });
  const sales = ctx.acct("4010");
  const issue = (customerId: number, price: string, issueDate = "2026-03-10") =>
    createInvoice(
      db,
      ctx.companyId,
      {
        customerId,
        issueDate,
        dueDate: "2026-04-09",
        lines: [{ description: "Goods", quantity: "1", unitPrice: price, revenueAccountId: sales }],
      },
      { issue: true },
    );
  const inv1 = await issue(customer.id, "100");
  const inv2 = await issue(customer.id, "50");
  const pay = (over: Partial<PaymentInput> = {}): PaymentInput => ({
    customerId: customer.id,
    paymentDate: "2026-03-20",
    depositAccountId: ctx.cash,
    method: "bank_transfer",
    amount: "120",
    allocations: [
      { invoiceId: inv1.id, amount: "100" },
      { invoiceId: inv2.id, amount: "20" },
    ],
    ...over,
  });
  return { ...ctx, customer, other, sales, issue, inv1, inv2, pay };
}

describe("recording payments", () => {
  it("posts Dr bank / Cr receivable and applies the money across invoices", async () => {
    const { companyId, cash, receivable, inv1, inv2, pay } = await setup();
    const p = await recordPayment(db, companyId, pay());
    expect(p).toMatchObject({ paymentNumber: 1, label: "PAY-0001", status: "posted", amount: "120.0000" });
    expect(p.allocations.map((a) => [a.label, money(a.amount).toFixed(2)])).toEqual([
      ["INV-0001", "100.00"],
      ["INV-0002", "20.00"],
    ]);

    const entry = await getEntry(db, companyId, p.journalEntry!.id);
    expect(entry.status).toBe("posted");
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [cash, "120.0000", "0.0000"],
      [receivable, "0.0000", "120.0000"],
    ]);
    expect(await balanceOf(companyId, cash)).toBe("120.00");
    expect(await balanceOf(companyId, receivable)).toBe("30.00");

    expect(await getInvoice(db, companyId, inv1.id)).toMatchObject({ amountPaid: "100.0000", balanceDue: "0.0000" });
    expect(await getInvoice(db, companyId, inv2.id)).toMatchObject({ amountPaid: "20.0000", balanceDue: "30.0000" });
    const open = await openInvoices(db, companyId, inv1.customer.id);
    expect(open.map((o) => [o.label, o.balance])).toEqual([["INV-0002", "30.0000"]]);
  });

  it("feeds balances into the invoice list, stats and the receivables check", async () => {
    const { companyId, inv1, inv2, pay } = await setup();
    await recordPayment(db, companyId, pay());
    const today = "2026-05-01"; // both invoices past due
    const list = await listInvoices(db, companyId, { today });
    const byId = new Map(list.map((i) => [i.id, i]));
    expect(byId.get(inv1.id)).toMatchObject({ balance: "0.0000", overdue: false });
    expect(byId.get(inv2.id)).toMatchObject({ balance: "30.0000", overdue: true });
    expect((await listInvoices(db, companyId, { today, filter: "paid" })).map((i) => i.id)).toEqual([inv1.id]);
    expect((await listInvoices(db, companyId, { today, filter: "unpaid" })).map((i) => i.id)).toEqual([inv2.id]);
    expect(await invoiceStats(db, companyId, today)).toMatchObject({
      outstandingCount: 1,
      outstanding: "30.0000",
      overdueCount: 1,
      overdue: "30.0000",
    });
    expect(await receivablesCheck(db, companyId)).toMatchObject({
      ledgerBalance: "30.0000",
      unpaidInvoices: "30.0000",
      matches: true,
    });
  });

  it("refuses overpayment, unapplied money and amounts that don't add up", async () => {
    const { companyId, inv1, inv2, pay } = await setup();
    const over = await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "130", allocations: [{ invoiceId: inv1.id, amount: "130" }] })),
      "OVERPAYMENT",
    );
    expect(over.details?.lineErrors).toEqual({ 0: "Only 100.00 is due on INV-0001" });
    await expectLedgerError(recordPayment(db, companyId, pay({ amount: "150" })), "OVERPAYMENT"); // 30 unapplied
    await expectLedgerError(recordPayment(db, companyId, pay({ amount: "100" })), "OVERPAYMENT"); // applied 120
    await expectLedgerError(recordPayment(db, companyId, pay({ allocations: [] })), "VALIDATION");
    await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "10.005", allocations: [{ invoiceId: inv2.id, amount: "10.005" }] })),
      "VALIDATION",
    );

    // Part-payments add up to the total, and no further.
    await recordPayment(db, companyId, pay({ amount: "60", allocations: [{ invoiceId: inv1.id, amount: "60" }] }));
    await recordPayment(db, companyId, pay({ amount: "40", allocations: [{ invoiceId: inv1.id, amount: "40" }] }));
    await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "0.01", allocations: [{ invoiceId: inv1.id, amount: "0.01" }] })),
      "OVERPAYMENT",
    );
  });

  it("refuses other customers' invoices, drafts, void invoices, early dates, bad accounts and closed periods", async () => {
    const { companyId, other, issue, inv1, pay, acct, sales, capital } = await setup();
    const others = await issue(other.id, "10");
    await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "10", allocations: [{ invoiceId: others.id, amount: "10" }] })),
      "OVERPAYMENT",
    );
    const draft = await createInvoice(db, companyId, {
      customerId: inv1.customer.id,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      lines: [{ description: "x", quantity: "1", unitPrice: "5", revenueAccountId: sales }],
    });
    await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "5", allocations: [{ invoiceId: draft.id, amount: "5" }] })),
      "OVERPAYMENT",
    );
    const toVoid = await issue(inv1.customer.id, "5");
    await voidInvoice(db, companyId, toVoid.id, { date: "2026-03-10" });
    await expectLedgerError(
      recordPayment(db, companyId, pay({ amount: "5", allocations: [{ invoiceId: toVoid.id, amount: "5" }] })),
      "OVERPAYMENT",
    );
    await expectLedgerError(recordPayment(db, companyId, pay({ paymentDate: "2026-03-01" })), "OVERPAYMENT");
    await expectLedgerError(recordPayment(db, companyId, pay({ depositAccountId: capital })), "ACCOUNT_INVALID");
    await expectLedgerError(recordPayment(db, companyId, pay({ depositAccountId: acct("1100") })), "ACCOUNT_INVALID");

    const period = await findPeriodForDate(db, companyId, "2026-03-20");
    await closePeriod(db, companyId, period!.id);
    await expectLedgerError(recordPayment(db, companyId, pay()), "PERIOD_CLOSED");
    // Nothing was recorded, so the next payment is still PAY-0001.
    const april = await recordPayment(db, companyId, pay({ paymentDate: "2026-04-02" }));
    expect(april.paymentNumber).toBe(1);
  });

  it("parallel payments get unique, gapless numbers and never overpay an invoice", async () => {
    const { companyId, issue, customer, pay } = await setup();
    const invs = await Promise.all(Array.from({ length: 5 }, () => issue(customer.id, "10")));
    const results = await Promise.allSettled(
      invs.flatMap((inv) => [
        recordPayment(db, companyId, pay({ amount: "10", allocations: [{ invoiceId: inv.id, amount: "10" }] })),
        recordPayment(db, companyId, pay({ amount: "10", allocations: [{ invoiceId: inv.id, amount: "10" }] })),
      ]),
    );
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value.paymentNumber);
    expect(ok.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5]); // one per invoice, the rest refused
    for (const inv of invs) expect((await getInvoice(db, companyId, inv.id)).balanceDue).toBe("0.0000");
  });
});

describe("voiding payments", () => {
  it("posts a reversal and reopens the invoices", async () => {
    const { companyId, cash, receivable, inv1, inv2, pay } = await setup();
    const p = await recordPayment(db, companyId, pay());
    await expectLedgerError(voidPayment(db, companyId, p.id, { date: "2026-03-19" }), "VALIDATION");
    const voided = await voidPayment(db, companyId, p.id, { date: "2026-03-25" });
    expect(voided.status).toBe("void");
    const reversal = await getEntry(db, companyId, voided.voidEntry!.id);
    expect(reversal).toMatchObject({ status: "posted", entryDate: "2026-03-25", reversalOf: { id: p.journalEntry!.id } });
    expect(await balanceOf(companyId, cash)).toBe("0.00");
    expect(await balanceOf(companyId, receivable)).toBe("150.00");
    expect((await getInvoice(db, companyId, inv1.id)).balanceDue).toBe("100.0000");
    expect((await getInvoice(db, companyId, inv2.id)).balanceDue).toBe("50.0000");
    await expectLedgerError(voidPayment(db, companyId, p.id, { date: "2026-03-26" }), "ALREADY_REVERSED");
  });

  it("an invoice with payments can't be voided, and a payment entry can't be reversed directly", async () => {
    const { companyId, inv1, pay } = await setup();
    const p = await recordPayment(db, companyId, pay());
    await expectLedgerError(voidInvoice(db, companyId, inv1.id, { date: "2026-03-25" }), "VALIDATION");
    await expectLedgerError(reverseEntry(db, companyId, p.journalEntry!.id, { date: "2026-03-25" }), "IMMUTABLE");
    await voidPayment(db, companyId, p.id, { date: "2026-03-25" });
    expect((await voidInvoice(db, companyId, inv1.id, { date: "2026-03-26" })).status).toBe("void");
  });

  it("new companies deposit to 1020 Bank Account by default", async () => {
    const { companyId, cash } = await setup();
    expect((await getInvoiceSettings(db, companyId)).defaultDepositAccountId).toBe(cash);
  });
});

describe("payment database guards", () => {
  const pool = () => getPool();
  const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
    expect(pool().query(sql, params)).rejects.toThrow(pattern);

  it("payments and allocations are immutable and can't be deleted", async () => {
    const { companyId, pay } = await setup();
    const p = await recordPayment(db, companyId, pay());
    await rawFails("UPDATE customer_payments SET amount = 1 WHERE id = ?", [p.id], /immutable/);
    await rawFails("UPDATE customer_payments SET status = 'void', voided_at = NOW(3), void_entry_id = journal_entry_id WHERE id = ?", [p.id], /reversal/);
    await rawFails("DELETE FROM customer_payments WHERE id = ?", [p.id], /cannot be deleted/);
    await rawFails("UPDATE payment_allocations SET amount = 1 WHERE payment_id = ?", [p.id], /immutable/);
    await rawFails("DELETE FROM payment_allocations WHERE payment_id = ?", [p.id], /cannot be deleted/);
  });

  it("refuses allocations beyond the invoice or payment, and voiding a paid invoice", async () => {
    const { companyId, inv1, inv2, pay } = await setup();
    const p = await recordPayment(db, companyId, pay({ amount: "100", allocations: [{ invoiceId: inv1.id, amount: "100" }] }));
    // The payment is fully allocated: no more may be added to it.
    await rawFails("INSERT INTO payment_allocations (payment_id, invoice_id, amount) VALUES (?, ?, 1)", [p.id, inv2.id], /exceed the payment/);
    await rawFails(
      "UPDATE invoices SET status = 'void', void_entry_id = journal_entry_id, voided_at = NOW(3) WHERE id = ?",
      [inv1.id],
      /with payments cannot be voided/,
    );
  });
});
