import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import {
  agedReceivables,
  applyCredit,
  createCustomer,
  createInvoice,
  customerCredits,
  getInvoice,
  getPayment,
  listPayments,
  receivablesCheck,
  recordPayment,
  recordRefund,
  voidPayment,
  voidRefund,
} from "@/lib/invoicing";
import { accountBalances, closePeriod, findPeriodForDate, getEntry, LedgerError } from "@/lib/ledger";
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

const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
  expect(getPool().query(sql, params)).rejects.toThrow(pattern);

async function balanceOf(companyId: number, accountId: number) {
  const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
  return b ? money(b.net).toFixed(2) : "0.00";
}

/** One customer with invoices of 100.00 and 50.00 issued on 10 March. */
async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Beta Retail" });
  const sales = ctx.acct("4010");
  const issue = (price: string) =>
    createInvoice(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: "2026-03-10",
        dueDate: "2026-04-09",
        lines: [{ description: "Goods", quantity: "1", unitPrice: price, revenueAccountId: sales }],
      },
      { issue: true },
    );
  const inv1 = await issue("100");
  const inv2 = await issue("50");
  return { ...ctx, customer, sales, inv1, inv2 };
}

describe("customer credit", () => {
  it("keeps unapplied money as credit, applied later on or after both dates", async () => {
    const { companyId, cash, receivable, customer, inv1, inv2 } = await setup();
    // A deposit before the invoices, applied to nothing yet.
    const deposit = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-01",
      depositAccountId: cash,
      amount: "120",
      allocations: [],
    });
    expect(deposit.unusedCredit).toBe("120.0000");
    const entry = await getEntry(db, companyId, deposit.journalEntry!.id);
    expect(entry.lines.find((l) => l.accountId === receivable)?.memo).toBe("credit 120.00");
    expect(await balanceOf(companyId, receivable)).toBe("30.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({
      unpaidInvoices: "150.0000",
      unusedCredit: "120.0000",
      matches: true,
    });
    expect((await listPayments(db, companyId)).map((p) => p.unused)).toEqual(["120.0000"]);

    const source = { type: "payment" as const, id: deposit.id };
    const early = await expectLedgerError(
      applyCredit(db, companyId, source, { date: "2026-03-05", allocations: [{ invoiceId: inv1.id, amount: "100" }] }),
      "OVERPAYMENT",
    );
    expect(early.details?.lineErrors).toEqual({ 0: "The date is before INV-0001 was issued" });
    await expectLedgerError(
      applyCredit(db, companyId, source, {
        date: "2026-03-15",
        allocations: [
          { invoiceId: inv1.id, amount: "100" },
          { invoiceId: inv2.id, amount: "30" },
        ],
      }),
      "OVERPAYMENT", // 130 > 120 unused
    );
    await applyCredit(db, companyId, source, {
      date: "2026-03-15",
      allocations: [
        { invoiceId: inv1.id, amount: "100" },
        { invoiceId: inv2.id, amount: "20" },
      ],
    });
    expect((await getInvoice(db, companyId, inv1.id)).balanceDue).toBe("0.0000");
    expect((await getInvoice(db, companyId, inv2.id)).balanceDue).toBe("30.0000");
    const after = await getPayment(db, companyId, deposit.id);
    expect(after.unusedCredit).toBe("0.0000");
    expect(after.allocations.map((a) => a.appliedDate)).toEqual(["2026-03-15", "2026-03-15"]);
    expect(await customerCredits(db, companyId, { customerId: customer.id })).toEqual([]);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ unusedCredit: "0.0000", matches: true });

    // The same payment can be applied to the same invoice twice (in two goes).
    const second = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-16",
      depositAccountId: cash,
      amount: "30",
      allocations: [{ invoiceId: inv2.id, amount: "10" }],
    });
    await applyCredit(db, companyId, { type: "payment", id: second.id }, {
      date: "2026-03-17",
      allocations: [{ invoiceId: inv2.id, amount: "20" }],
    });
    expect((await getInvoice(db, companyId, inv2.id)).balanceDue).toBe("0.0000");
  });

  it("is rebuilt as of a date in aged receivables, reconciled to receivables", async () => {
    const { companyId, cash, customer, inv1 } = await setup();
    const deposit = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-01",
      depositAccountId: cash,
      amount: "120",
      allocations: [],
    });
    await applyCredit(db, companyId, { type: "payment", id: deposit.id }, {
      date: "2026-03-20",
      allocations: [{ invoiceId: inv1.id, amount: "100" }],
    });
    // Before the invoices: only the credit (AR is -120).
    const early = await agedReceivables(db, companyId, { asOf: "2026-03-05" });
    expect(early).toMatchObject({ credit: "120.0000", total: "-120.0000", matches: true });
    // Invoices issued, credit not yet applied.
    const mid = await agedReceivables(db, companyId, { asOf: "2026-03-12" });
    expect(mid).toMatchObject({ credit: "120.0000", total: "30.0000", matches: true });
    expect(mid.totals.current).toBe("150.0000");
    // After applying 100: INV-0002 50 owed, 20 credit left.
    const late = await agedReceivables(db, companyId, { asOf: "2026-03-25" });
    expect(late).toMatchObject({ credit: "20.0000", total: "30.0000", matches: true });
    expect(late.customers[0].invoices.map((i) => i.label)).toEqual(["INV-0002"]);
  });

  it("can be refunded, never beyond what is unused; a refunded payment can't be voided", async () => {
    const { companyId, cash, receivable, customer, inv1 } = await setup();
    const p = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "150",
      allocations: [{ invoiceId: inv1.id, amount: "100" }],
    });
    const source = { type: "payment" as const, id: p.id };
    const refund = (amount: string, over: Partial<{ paidFromAccountId: number; refundDate: string }> = {}) =>
      recordRefund(db, companyId, source, { refundDate: "2026-03-14", paidFromAccountId: cash, amount, ...over });
    await expectLedgerError(refund("60"), "OVERPAYMENT");
    await expectLedgerError(refund("10", { paidFromAccountId: receivable }), "ACCOUNT_INVALID");
    await expectLedgerError(refund("10", { refundDate: "2026-03-01" }), "VALIDATION");
    const r = await refund("50");
    expect(r).toMatchObject({ label: "RFD-0001", status: "posted", amount: "50.0000" });
    const entry = await getEntry(db, companyId, r.journalEntry!.id);
    expect(entry.lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)])).toEqual([
      [receivable, "50.00", "0.00"],
      [cash, "0.00", "50.00"],
    ]);
    expect((await getPayment(db, companyId, p.id)).unusedCredit).toBe("0.0000");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ unpaidInvoices: "50.0000", unusedCredit: "0.0000", matches: true });

    await expectLedgerError(voidPayment(db, companyId, p.id, { date: "2026-03-20" }), "VALIDATION");
    await rawFails(
      "UPDATE customer_payments SET status = 'void', voided_at = NOW(3), void_entry_id = journal_entry_id WHERE id = ?",
      [p.id],
      /with refunds cannot be voided/,
    );
    await voidRefund(db, companyId, r.id, { date: "2026-03-20" });
    expect((await getPayment(db, companyId, p.id)).unusedCredit).toBe("50.0000");
    await voidPayment(db, companyId, p.id, { date: "2026-03-21" });
    expect((await getInvoice(db, companyId, inv1.id)).balanceDue).toBe("100.0000");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ unpaidInvoices: "150.0000", unusedCredit: "0.0000", matches: true });
  });

  it("can't be applied in a closed period", async () => {
    const { companyId, cash, customer, inv1 } = await setup();
    const p = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "100",
      allocations: [],
    });
    const march = await findPeriodForDate(db, companyId, "2026-03-31");
    await closePeriod(db, companyId, march!.id);
    await expectLedgerError(
      applyCredit(db, companyId, { type: "payment", id: p.id }, { date: "2026-03-31", allocations: [{ invoiceId: inv1.id, amount: "10" }] }),
      "PERIOD_CLOSED",
    );
  });

  it("refunds are guarded in the database", async () => {
    const { companyId, cash, customer, inv1 } = await setup();
    const p = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "40",
      allocations: [],
    });
    const r = await recordRefund(db, companyId, { type: "payment", id: p.id }, {
      refundDate: "2026-03-14",
      paidFromAccountId: cash,
      amount: "30",
    });
    await rawFails(
      `INSERT INTO customer_refunds (company_id, refund_number, customer_id, refund_date, paid_from_account_id, amount, payment_id, journal_entry_id)
       VALUES (?, 99, ?, '2026-03-15', ?, 20, ?, ?)`,
      [companyId, customer.id, cash, p.id, r.journalEntry!.id],
      /exceed the unused credit/,
    );
    await rawFails(
      "INSERT INTO payment_allocations (payment_id, invoice_id, amount, applied_date) VALUES (?, ?, 20, '2026-03-20')",
      [p.id, inv1.id],
      /exceed the payment/,
    );
    await rawFails("UPDATE customer_refunds SET amount = 1 WHERE id = ?", [r.id], /immutable/);
    await rawFails("DELETE FROM customer_refunds WHERE id = ?", [r.id], /cannot be deleted/);
  });
});
