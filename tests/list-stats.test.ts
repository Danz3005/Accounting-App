import { describe, expect, it } from "vitest";
import { flowWindows } from "@/lib/flow-stats";
import { LedgerError } from "@/lib/ledger";
import {
  createCreditNote,
  createCustomer,
  createDueInvoices,
  createInvoice,
  createRecurring,
  creditNoteStats,
  issueInvoice,
  listRecurring,
  paymentStats,
  receivablesCheck,
  recordPayment,
  recordRefund,
  recurringDraftCount,
  recurringStats,
  refundStats,
  voidPayment,
  voidRefund,
  type RecurringSummary,
} from "@/lib/invoicing";
import { createOpeningDocument } from "@/lib/opening";
import {
  createBill,
  createSupplier,
  createSupplierCredit,
  payablesCheck,
  recordSupplierPayment,
  recordSupplierRefund,
  supplierCreditStats,
  supplierPaymentStats,
  supplierRefundStats,
  voidSupplierPayment,
  voidSupplierRefund,
} from "@/lib/purchasing";
import { db, freshCompany } from "./helpers";

// "Today" for every test. The last 30 days are 2 to 31 March; the 30 days before them 31 Jan to 1 March.
const TODAY = "2026-03-31";

describe("flow windows", () => {
  it("are the last 30 days up to today and the 30 days before, without overlap", () => {
    expect(flowWindows(TODAY)).toEqual({ from: "2026-03-02", to: "2026-03-31", beforeFrom: "2026-01-31", beforeTo: "2026-03-01" });
    expect(flowWindows("2026-01-01")).toEqual({ from: "2025-12-03", to: "2026-01-01", beforeFrom: "2025-11-03", beforeTo: "2025-12-02" });
  });
});

describe("payment, refund and credit note boxes (customers)", () => {
  it("add up posted documents of the last 30 days, the 30 before, and the credit still unused", async () => {
    const ctx = await freshCompany();
    const { companyId, cash } = ctx;
    const customer = await createCustomer(db, companyId, { name: "Beta Retail" });
    const sales = ctx.acct("4010");
    const issue = (price: string) =>
      createInvoice(
        db,
        companyId,
        {
          customerId: customer.id,
          issueDate: "2026-01-10",
          dueDate: "2026-02-09",
          lines: [{ description: "Goods", quantity: "1", unitPrice: price, revenueAccountId: sales }],
        },
        { issue: true },
      );
    const [inv1, inv2, inv3] = [await issue("100"), await issue("50"), await issue("200")];
    const pay = (paymentDate: string, amount: string, allocations: Array<{ invoiceId: number; amount: string }>) =>
      recordPayment(db, companyId, { customerId: customer.id, paymentDate, depositAccountId: cash, amount, allocations });

    // 1 March is the last day of the previous window, 2 March the first of this one.
    await pay("2026-03-01", "100", [{ invoiceId: inv1.id, amount: "100" }]);
    await pay("2026-03-02", "20", [{ invoiceId: inv3.id, amount: "20" }]);
    const withCredit = await pay("2026-03-20", "80", [{ invoiceId: inv2.id, amount: "50" }]); // 30 left as credit
    const voided = await pay("2026-03-25", "40", []);
    await voidPayment(db, companyId, voided.id, { date: "2026-03-26" });

    const credit = (issueDate: string, price: string, invoiceId?: number) =>
      createCreditNote(
        db,
        companyId,
        { customerId: customer.id, issueDate, invoiceId, lines: [{ description: "Discount", quantity: "1", unitPrice: price, revenueAccountId: sales }] },
        { issue: true },
      );
    await credit("2026-03-10", "25", inv3.id); // all of it settles INV-0003
    const loose = await credit("2026-02-20", "15"); // all of it is credit
    await createCreditNote(db, companyId, {
      customerId: customer.id,
      issueDate: "2026-03-28",
      lines: [{ description: "Draft", quantity: "1", unitPrice: "9", revenueAccountId: sales }],
    });
    // Brought over from another system: unused credit, but not credited in the period.
    await createOpeningDocument(db, companyId, { kind: "credit-note", partyId: customer.id, date: "2026-03-05", amount: "12" });

    await recordRefund(db, companyId, { type: "payment", id: withCredit.id }, { refundDate: "2026-03-28", paidFromAccountId: cash, amount: "10" });
    await recordRefund(db, companyId, { type: "credit_note", id: loose.id }, { refundDate: "2026-02-25", paidFromAccountId: cash, amount: "5" });
    const undone = await recordRefund(db, companyId, { type: "payment", id: withCredit.id }, {
      refundDate: "2026-03-29",
      paidFromAccountId: cash,
      amount: "5",
    });
    await voidRefund(db, companyId, undone.id, { date: "2026-03-30" });

    expect(await paymentStats(db, companyId, TODAY)).toEqual({
      received: { count: 2, total: "100.0000", before: "100.0000" },
      unapplied: "20.0000", // 80 - 50 applied - 10 refunded
      unappliedCount: 1,
    });
    expect(await creditNoteStats(db, companyId, TODAY)).toEqual({
      credited: { count: 1, total: "25.0000", before: "15.0000" },
      unused: "22.0000", // 15 - 5 refunded + 12 opening
      unusedCount: 2,
      drafts: 1,
    });
    const refunds = await refundStats(db, companyId, TODAY);
    expect(refunds).toEqual({
      refunded: { count: 1, total: "10.0000", before: "5.0000" },
      thisYear: "15.0000",
      thisYearCount: 2,
      creditHeld: "42.0000",
    });
    // The credit customers hold is the same figure the receivables check takes off unpaid invoices.
    expect(refunds.creditHeld).toBe((await receivablesCheck(db, companyId)).unusedCredit);

    // Another company sees nothing of it.
    const other = await freshCompany();
    expect(await paymentStats(db, other.companyId, TODAY)).toEqual({
      received: { count: 0, total: "0.0000", before: "0.0000" },
      unapplied: "0.0000",
      unappliedCount: 0,
    });
  });

  it("refuse a date that is not one", async () => {
    const { companyId } = await freshCompany();
    await expect(paymentStats(db, companyId, "31/03/2026")).rejects.toBeInstanceOf(LedgerError);
    await expect(supplierRefundStats(db, companyId, "")).rejects.toBeInstanceOf(LedgerError);
  });
});

describe("payment, refund and credit note boxes (suppliers)", () => {
  it("mirror the customer side", async () => {
    const ctx = await freshCompany();
    const { companyId, cash } = ctx;
    const supplier = await createSupplier(db, companyId, { name: "Springfield Power", paymentTermsDays: 14 });
    const utilities = ctx.acct("5300");
    let ref = 0;
    const bill = (price: string) =>
      createBill(
        db,
        companyId,
        {
          supplierId: supplier.id,
          billDate: "2026-01-10",
          supplierReference: `INV-${++ref}`,
          lines: [{ description: "Electricity", accountId: utilities, quantity: "1", unitPrice: price, taxRate: "0" }],
        },
        { post: true },
      );
    const [b1, b2, b3] = [await bill("100"), await bill("50"), await bill("200")];
    const pay = (paymentDate: string, amount: string, allocations: Array<{ billId: number; amount: string }>) =>
      recordSupplierPayment(db, companyId, { supplierId: supplier.id, paymentDate, paidFromAccountId: cash, method: "bank_transfer", amount, allocations });

    await pay("2026-03-01", "100", [{ billId: b1.id, amount: "100" }]);
    await pay("2026-03-02", "20", [{ billId: b3.id, amount: "20" }]);
    const withCredit = await pay("2026-03-20", "80", [{ billId: b2.id, amount: "50" }]);
    const voided = await pay("2026-03-25", "40", []);
    await voidSupplierPayment(db, companyId, voided.id, { date: "2026-03-26" });

    const credit = (creditDate: string, price: string, billId?: number) =>
      createSupplierCredit(
        db,
        companyId,
        { supplierId: supplier.id, creditDate, billId, lines: [{ description: "Overcharge", accountId: utilities, quantity: "1", unitPrice: price, taxRate: "0" }] },
        { post: true },
      );
    await credit("2026-03-10", "25", b3.id);
    const loose = await credit("2026-02-20", "15");
    await createSupplierCredit(db, companyId, {
      supplierId: supplier.id,
      creditDate: "2026-03-28",
      lines: [{ description: "Draft", accountId: utilities, quantity: "1", unitPrice: "9", taxRate: "0" }],
    });
    await createOpeningDocument(db, companyId, { kind: "supplier-credit", partyId: supplier.id, date: "2026-03-05", amount: "12" });

    await recordSupplierRefund(db, companyId, { type: "payment", id: withCredit.id }, { refundDate: "2026-03-28", depositAccountId: cash, amount: "10" });
    await recordSupplierRefund(db, companyId, { type: "credit_note", id: loose.id }, { refundDate: "2026-02-25", depositAccountId: cash, amount: "5" });
    const undone = await recordSupplierRefund(db, companyId, { type: "payment", id: withCredit.id }, {
      refundDate: "2026-03-29",
      depositAccountId: cash,
      amount: "5",
    });
    await voidSupplierRefund(db, companyId, undone.id, { date: "2026-03-30" });

    expect(await supplierPaymentStats(db, companyId, TODAY)).toEqual({
      paid: { count: 2, total: "100.0000", before: "100.0000" },
      unapplied: "20.0000",
      unappliedCount: 1,
    });
    expect(await supplierCreditStats(db, companyId, TODAY)).toEqual({
      credited: { count: 1, total: "25.0000", before: "15.0000" },
      unused: "22.0000",
      unusedCount: 2,
      drafts: 1,
    });
    const refunds = await supplierRefundStats(db, companyId, TODAY);
    expect(refunds).toEqual({
      received: { count: 1, total: "10.0000", before: "5.0000" },
      thisYear: "15.0000",
      thisYearCount: 2,
      creditHeld: "42.0000",
    });
    expect(refunds.creditHeld).toBe((await payablesCheck(db, companyId)).unusedCredit);
  });
});

describe("recurring invoice boxes", () => {
  type Schedule = Parameters<typeof recurringStats>[0][number];
  const schedule = (over: Partial<Schedule>): Schedule => ({
    status: "active",
    startDate: "2026-01-15",
    endDate: null,
    frequency: "monthly",
    intervalCount: 1,
    runsCreated: 0,
    nextDate: "2026-01-15",
    total: "100.0000",
    currency: null,
    ...over,
  });

  it("count the schedules, what is due and what the next 30 days will create", () => {
    const stats = recurringStats(
      [
        // Due since 15 March, then 15 April; 15 May is past the 30 days.
        schedule({ runsCreated: 2, nextDate: "2026-03-15" }),
        // Weekly from 1 April until 20 April: 1, 8 and 15 April.
        schedule({ frequency: "weekly", startDate: "2026-04-01", nextDate: "2026-04-01", endDate: "2026-04-20", total: "10.0000" }),
        // A foreign customer's run is counted but has no base value to add.
        schedule({ startDate: "2026-04-10", nextDate: "2026-04-10", currency: "USD", total: "999.0000" }),
        schedule({ status: "paused", nextDate: "2026-04-01" }),
        schedule({ status: "finished", nextDate: null }),
      ],
      TODAY,
    );
    expect(stats).toEqual({
      active: 3,
      paused: 1,
      finished: 1,
      due: 1,
      upcomingCount: 6,
      upcomingTotal: "230.0000",
      until: "2026-04-30",
      upcomingForeign: 1,
    });
    expect(recurringStats([], TODAY)).toMatchObject({ active: 0, due: 0, upcomingCount: 0, upcomingTotal: "0.0000" });
  });

  it("count the drafts schedules made that are not issued yet", async () => {
    const ctx = await freshCompany();
    const { companyId } = ctx;
    const customer = await createCustomer(db, companyId, { name: "Retainer Client" });
    const sales = ctx.acct("4010");
    const lines = [{ description: "Retainer", quantity: "1", unitPrice: "500", taxRate: "10", revenueAccountId: sales }];
    await createRecurring(db, companyId, { customerId: customer.id, name: "Retainer", frequency: "monthly", intervalCount: 1, startDate: "2026-01-15", dueDays: 14, lines });
    const run = await createDueInvoices(db, companyId, "2026-03-20");
    expect(run.created).toHaveLength(3);
    await issueInvoice(db, companyId, run.created[0].invoiceId);
    // A draft typed by hand is not the schedules'.
    await createInvoice(db, companyId, { customerId: customer.id, issueDate: "2026-03-20", dueDate: "2026-04-20", lines });
    expect(await recurringDraftCount(db, companyId)).toBe(2);

    const list: RecurringSummary[] = await listRecurring(db, companyId);
    expect(recurringStats(list, "2026-03-20")).toMatchObject({ active: 1, due: 0, upcomingCount: 1, upcomingTotal: "550.0000", until: "2026-04-19" });
  });
});
