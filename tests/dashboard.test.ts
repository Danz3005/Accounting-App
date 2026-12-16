import { afterEach, describe, expect, it } from "vitest";
import { createAsset, createAssetClass, depreciationBehind, postDepreciationRun } from "@/lib/assets";
import { addDays } from "@/lib/dates";
import {
  agedReceivables,
  createCreditNote,
  createCustomer,
  createInvoice,
  daysToGetPaid,
  dueBy,
  emailDocument,
  invoiceStats,
  listInvoices,
  recordPayment,
  topDebtors,
  unsentInvoices,
} from "@/lib/invoicing";
import {
  cashOnHand,
  cashOutlook,
  closePeriod,
  comparePeriods,
  createEntry,
  listPeriods,
  openEarlierPeriods,
  profitAndLoss,
} from "@/lib/ledger";
import { setMailerForTests } from "@/lib/mail";
import { money } from "@/lib/money";
import { createOpeningDocument, openingStatus, postOpeningBalances } from "@/lib/opening";
import { agedPayables, billStats, billsDueSoon, countBills, createBill, createSupplier, parseDueWindow } from "@/lib/purchasing";
import { taxPeriodOf } from "@/lib/tax";
import { db, freshCompany } from "./helpers";

// The dashboard's figures. Every function here only reads.

type Ctx = Awaited<ReturnType<typeof freshCompany>>;

afterEach(() => setMailerForTests(null));

/** Dr debitAccount / Cr creditAccount, posted. */
function post(ctx: Ctx, date: string, debitAccount: number, creditAccount: number, amount: string) {
  return createEntry(
    db,
    ctx.companyId,
    {
      date,
      description: `Entry ${date}`,
      lines: [
        { accountId: debitAccount, debit: amount },
        { accountId: creditAccount, credit: amount },
      ],
    },
    { post: true },
  );
}

async function sales(ctx: Ctx) {
  const revenue = ctx.acct("4010");
  const customer = (name: string) => createCustomer(db, ctx.companyId, { name });
  const invoice = (customerId: number, amount: string, issueDate: string, dueDate: string, opts = { issue: true }) =>
    createInvoice(
      db,
      ctx.companyId,
      { customerId, issueDate, dueDate, lines: [{ description: "Work", quantity: "1", unitPrice: amount, revenueAccountId: revenue }] },
      opts,
    );
  const pay = (customerId: number, invoiceId: number, amount: string, paymentDate: string) =>
    recordPayment(db, ctx.companyId, {
      customerId,
      paymentDate,
      depositAccountId: ctx.cash,
      method: "bank_transfer",
      amount,
      allocations: [{ invoiceId, amount }],
    });
  return { revenue, customer, invoice, pay };
}

async function purchases(ctx: Ctx) {
  const supplier = await createSupplier(db, ctx.companyId, { name: "Springfield Power" });
  const bill = (amount: string, billDate: string, dueDate: string, postIt = true) =>
    createBill(
      db,
      ctx.companyId,
      {
        supplierId: supplier.id,
        billDate,
        dueDate,
        lines: [{ description: "Electricity", accountId: ctx.acct("5300"), quantity: "1", unitPrice: amount }],
      },
      { post: postIt },
    );
  return { supplier, bill };
}

describe("cash outlook", () => {
  it("is cash today plus what is due from customers less what is due to suppliers, within 30 days", async () => {
    const ctx = await freshCompany();
    const today = "2026-06-15";
    const horizon = addDays(today, 30); // 2026-07-15
    const { customer, invoice, pay } = await sales(ctx);
    const { bill } = await purchases(ctx);
    const beta = await customer("Beta");

    await post(ctx, "2026-06-01", ctx.cash, ctx.capital, "1000");
    await invoice(beta.id, "300", "2026-04-01", "2026-05-01"); // overdue: counts
    const part = await invoice(beta.id, "500", "2026-06-01", "2026-07-15"); // due on the last day: counts, less what is paid
    await pay(beta.id, part.id, "120", "2026-06-10"); // cash 1120, 380 left on it
    await invoice(beta.id, "900", "2026-06-10", "2026-07-16"); // a day too late: not counted
    await invoice(beta.id, "50", "2026-06-10", "2026-06-20", { issue: false }); // a draft: never counted
    await bill("200", "2026-06-01", "2026-06-25"); // counts
    await bill("75.55", "2026-05-01", "2026-05-31"); // overdue: counts
    await bill("999", "2026-06-01", "2026-08-01"); // later: not counted

    const [cash, ar, ap] = await Promise.all([
      cashOnHand(db, ctx.companyId, today),
      agedReceivables(db, ctx.companyId, { asOf: today }),
      agedPayables(db, ctx.companyId, { asOf: today }),
    ]);
    const comingIn = dueBy(ar.customers.flatMap((c) => c.invoices), horizon);
    const goingOut = dueBy(ap.suppliers.flatMap((s) => s.bills), horizon);
    expect(comingIn).toEqual({ count: 2, total: "680.0000" });
    expect(goingOut).toEqual({ count: 2, total: "275.5500" });
    expect(cashOutlook(cash.total, comingIn.total, goingOut.total)).toEqual({
      cash: "1120.0000",
      comingIn: "680.0000",
      goingOut: "275.5500",
      expected: "1524.4500", // 1120 + 680 - 275.55
    });
  });

  it("goes below zero when more is due out than there is cash and money coming in", () => {
    expect(cashOutlook("100.10", "0", "250").expected).toBe("-149.9000");
    expect(cashOutlook("0", "0", "0")).toEqual({ cash: "0.0000", comingIn: "0.0000", goingOut: "0.0000", expected: "0.0000" });
  });
});

describe("who owes you most", () => {
  it("lists the five largest balances, largest first, names breaking ties, with the oldest invoice's days late", async () => {
    const ctx = await freshCompany();
    const today = "2026-06-15";
    const { customer, invoice } = await sales(ctx);
    const make = async (name: string, amounts: Array<[amount: string, due: string]>) => {
      const c = await customer(name);
      for (const [amount, due] of amounts) await invoice(c.id, amount, "2026-03-01", due);
      return c;
    };
    await make("Echo", [["100", "2026-07-01"]]);
    await make("Alpha", [["400", "2026-06-05"], ["100", "2026-05-16"]]); // 500, oldest 30 days late
    await make("Delta", [["450", "2026-07-01"]]);
    await make("Bravo", [["450", "2026-06-14"]]); // ties Delta on 450: Bravo first by name, 1 day late
    await make("Foxtrot", [["90", "2026-07-01"]]); // sixth: left out
    await make("Charlie", [["300", "2026-06-15"]]); // due today: not late
    const credit = await customer("Golf");
    await invoice(credit.id, "40", "2026-03-01", "2026-04-01");
    await createCreditNote(
      db,
      ctx.companyId,
      { customerId: credit.id, issueDate: "2026-03-02", lines: [{ description: "Refund", quantity: "1", unitPrice: "1000", revenueAccountId: ctx.acct("4010") }] },
      { issue: true },
    ); // more credit than owed: owes nothing

    const top = topDebtors(await agedReceivables(db, ctx.companyId, { asOf: today }));
    expect(top.map((d) => [d.name, money(d.owed).toFixed(2), d.daysLate])).toEqual([
      ["Alpha", "500.00", 30],
      ["Bravo", "450.00", 1],
      ["Delta", "450.00", 0],
      ["Charlie", "300.00", 0],
      ["Echo", "100.00", 0],
    ]);
    expect(topDebtors(await agedReceivables(db, ctx.companyId, { asOf: today }), 2)).toHaveLength(2);
  });
});

describe("bills due soon", () => {
  it("splits unpaid bills into overdue, the next 7 days and 8 to 30 days, matching the bill list's due filter", async () => {
    const ctx = await freshCompany();
    const today = "2026-06-15";
    const { bill } = await purchases(ctx);
    await bill("10", "2026-05-01", "2026-06-14"); // overdue
    await bill("20", "2026-06-01", "2026-06-15"); // today: next 7 days
    await bill("30", "2026-06-01", "2026-06-22"); // day 7
    await bill("40", "2026-06-01", "2026-06-23"); // day 8
    await bill("50", "2026-06-01", "2026-07-15"); // day 30
    await bill("60", "2026-06-01", "2026-07-16"); // day 31: in none
    await bill("70", "2026-06-01", "2026-06-20", false); // draft: in none

    const soon = billsDueSoon(await agedPayables(db, ctx.companyId, { asOf: today }), today);
    expect(soon).toEqual({
      overdue: { count: 1, total: "10.0000" },
      nextWeek: { count: 2, total: "50.0000", due: "0-7" },
      later: { count: 2, total: "90.0000", due: "8-30" },
    });
    // A longer look-ahead (the dashboard's period) stretches the last window.
    const ahead = billsDueSoon(await agedPayables(db, ctx.companyId, { asOf: today }), today, 92);
    expect(ahead.later).toEqual({ count: 3, total: "150.0000", due: "8-92" });
    for (const w of [soon.nextWeek, soon.later, ahead.later]) {
      const due = parseDueWindow(w.due, today)!;
      expect(await countBills(db, ctx.companyId, { filter: "unpaid", today, dueFrom: due.from, dueTo: due.to })).toBe(w.count);
    }
    expect(parseDueWindow("8-30", today)).toEqual({ key: "8-30", from: "2026-06-23", to: "2026-07-15" });
    expect(parseDueWindow("30-8", today)).toBeNull();
    expect(parseDueWindow("0-400", today)).toBeNull();
    expect(parseDueWindow("soon", today)).toBeNull();
    expect((await billStats(db, ctx.companyId, today)).draftsTotal).toBe("70.0000");
  });
});

describe("this month vs last month", () => {
  it("compares income, expenses and net profit, with gross margin when there is cost of sales", async () => {
    const ctx = await freshCompany();
    const cogs = ctx.acct("5010");
    await post(ctx, "2026-04-10", ctx.cash, ctx.revenue, "800");
    await post(ctx, "2026-04-11", ctx.rent, ctx.cash, "300");
    await post(ctx, "2026-05-02", ctx.cash, ctx.revenue, "1000");
    await post(ctx, "2026-05-03", cogs, ctx.cash, "350");
    await post(ctx, "2026-05-04", ctx.rent, ctx.cash, "300");

    const now = await profitAndLoss(db, ctx.companyId, { from: "2026-05-01", to: "2026-05-15" });
    const before = await profitAndLoss(db, ctx.companyId, { from: "2026-04-01", to: "2026-04-30" });
    const m = comparePeriods(now, before);
    expect([m.income.now, m.income.before, m.income.trend.percent]).toEqual(["1000.0000", "800.0000", "25.0"]);
    expect([m.expenses.now, m.expenses.before, m.expenses.trend.percent]).toEqual(["650.0000", "300.0000", "116.7"]);
    expect([m.netProfit.now, m.netProfit.before, m.netProfit.trend.percent]).toEqual(["350.0000", "500.0000", "-30.0"]);
    expect(m.netProfit.trend.direction).toBe("down");
    expect(m.grossMargin).toBe("65.0"); // (1000 - 350) / 1000
  });

  it("has no percentage when last month was zero, and no gross margin without cost of sales", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-05-02", ctx.cash, ctx.revenue, "1000");
    const now = await profitAndLoss(db, ctx.companyId, { from: "2026-05-01", to: "2026-05-15" });
    const before = await profitAndLoss(db, ctx.companyId, { from: "2026-04-01", to: "2026-04-30" });
    const m = comparePeriods(now, before);
    expect(m.income).toMatchObject({ now: "1000.0000", before: "0.0000", trend: { percent: null, direction: "up" } });
    expect(m.expenses.trend).toMatchObject({ percent: null, direction: "flat" });
    expect(m.grossMargin).toBeNull();
  });
});

describe("average days to get paid", () => {
  it("averages invoice date to the day the last payment settled it, over invoices paid in full in the last 90 days", async () => {
    const ctx = await freshCompany();
    const today = "2026-06-30";
    const { customer, invoice, pay } = await sales(ctx);
    const beta = await customer("Beta");

    const a = await invoice(beta.id, "100", "2026-05-01", "2026-05-31");
    await pay(beta.id, a.id, "100", "2026-05-11"); // 10 days
    const b = await invoice(beta.id, "200", "2026-05-01", "2026-05-31");
    await pay(beta.id, b.id, "50", "2026-05-05");
    await pay(beta.id, b.id, "150", "2026-05-22"); // settled by the second: 21 days
    const c = await invoice(beta.id, "100", "2026-02-01", "2026-03-01");
    await pay(beta.id, c.id, "100", "2026-03-01"); // settled more than 90 days ago: left out
    const d = await invoice(beta.id, "100", "2026-05-01", "2026-05-31");
    await pay(beta.id, d.id, "60", "2026-05-20"); // not paid in full: left out
    const e = await invoice(beta.id, "100", "2026-05-01", "2026-05-31");
    await createCreditNote(
      db,
      ctx.companyId,
      { customerId: beta.id, invoiceId: e.id, issueDate: "2026-05-15", lines: [{ description: "Cancelled", quantity: "1", unitPrice: "100", revenueAccountId: ctx.acct("4010") }] },
      { issue: true },
    ); // settled by a credit note alone: cancelled, not paid
    const old = await createOpeningDocument(db, ctx.companyId, {
      kind: "invoice",
      partyId: beta.id,
      date: "2026-01-01",
      dueDate: "2025-12-15",
      reference: "OLD-1",
      amount: "100",
    });
    await pay(beta.id, old.id, "100", "2026-06-01"); // an opening invoice: left out

    expect(await daysToGetPaid(db, ctx.companyId, today)).toEqual({ invoices: 2, averageDays: 16 }); // (10 + 21) / 2 = 15.5
  });

  it("is empty when nothing was paid in the window", async () => {
    const ctx = await freshCompany();
    expect(await daysToGetPaid(db, ctx.companyId, "2026-06-30")).toEqual({ invoices: 0, averageDays: null });
  });
});

describe("to do", () => {
  it("counts issued invoices still owed that were never emailed, like the list's filter", async () => {
    const ctx = await freshCompany();
    const today = "2026-06-15";
    const { customer, invoice, pay } = await sales(ctx);
    const beta = await createCustomer(db, ctx.companyId, { name: "Beta", email: "accounts@beta.example" });
    const gamma = await customer("Gamma");
    const sent = await invoice(beta.id, "100", "2026-06-01", "2026-07-01");
    await invoice(beta.id, "250", "2026-06-02", "2026-07-02"); // never sent
    const paid = await invoice(gamma.id, "80", "2026-06-02", "2026-07-02");
    await pay(gamma.id, paid.id, "80", "2026-06-05"); // paid: nothing to send
    await invoice(gamma.id, "40", "2026-06-03", "2026-07-03", { issue: false }); // a draft
    await createOpeningDocument(db, ctx.companyId, { kind: "invoice", partyId: gamma.id, date: "2026-01-01", dueDate: "2026-02-01", reference: "OLD-2", amount: "60" });

    setMailerForTests({ send: async () => ({ messageId: "test" }) });
    await emailDocument(db, ctx.companyId, { type: "invoice", id: sent.id }, { to: "accounts@beta.example", subject: "Invoice", message: "Attached." });

    expect(await unsentInvoices(db, ctx.companyId, today)).toEqual({ count: 1, total: "250.0000" });
    expect((await listInvoices(db, ctx.companyId, { filter: "unsent", today })).map((i) => i.total)).toEqual(["250.0000"]);
    expect(await invoiceStats(db, ctx.companyId, today)).toMatchObject({ drafts: 1, draftsTotal: "40.0000" });
  });
});

describe("book checks", () => {
  it("finds this year's earlier periods that are still open", async () => {
    const ctx = await freshCompany(); // twelve open periods for 2026
    const periods = await listPeriods(db, ctx.companyId);
    await closePeriod(db, ctx.companyId, periods.find((p) => p.startDate === "2026-01-01")!.id);
    const open = openEarlierPeriods(await listPeriods(db, ctx.companyId), "2026-04-10");
    expect(open.map((p) => p.name)).toEqual(["Feb 2026", "Mar 2026"]); // April is the current month
    expect(openEarlierPeriods(periods, "2026-01-20")).toEqual([]);
  });

  it("asks for depreciation up to the end of last month while an asset has some to charge", async () => {
    const ctx = await freshCompany();
    expect(await depreciationBehind(db, ctx.companyId, "2026-04-10")).toBeNull(); // no assets

    const cls = await createAssetClass(db, ctx.companyId, {
      name: "Office equipment",
      rate: "20",
      assetAccountId: ctx.acct("1500"),
      accumulatedAccountId: ctx.acct("1510"),
      expenseAccountId: ctx.acct("5500"),
    });
    await post(ctx, "2026-01-15", ctx.acct("1500"), ctx.cash, "1200");
    await createAsset(db, ctx.companyId, { classId: cls.id, name: "Laptop", acquiredDate: "2026-01-15", cost: "1200" });

    expect(await depreciationBehind(db, ctx.companyId, "2026-04-10")).toEqual({
      upTo: "2026-03-31",
      lastRunDate: null,
      amount: "60.0000", // 1200 x 20% x 3 / 12
      assets: 1,
    });
    await postDepreciationRun(db, ctx.companyId, { date: "2026-03-31" });
    expect(await depreciationBehind(db, ctx.companyId, "2026-04-10")).toBeNull();
    expect(await depreciationBehind(db, ctx.companyId, "2026-05-02")).toMatchObject({ upTo: "2026-04-30", lastRunDate: "2026-03-31", amount: "20.0000" });
  });

  it("reports the opening balance account only once opening balances are started", async () => {
    const ctx = await freshCompany();
    expect(await openingStatus(db, ctx.companyId)).toMatchObject({ started: false, balance: "0.0000" });

    await postOpeningBalances(db, ctx.companyId, { date: "2026-01-01", lines: [{ accountId: ctx.cash, debit: "750" }] });
    const half = await openingStatus(db, ctx.companyId);
    expect(half.started).toBe(true);
    expect(half.account?.code).toBe("3990");
    expect(money(half.balance).toFixed(2)).toBe("750.00"); // the cash came over; what it balanced against has not

    await postOpeningBalances(db, ctx.companyId, { date: "2026-01-01", lines: [{ accountId: ctx.capital, credit: "750" }] });
    expect((await openingStatus(db, ctx.companyId)).balance).toBe("0.0000");
  });
});

describe("tax period", () => {
  it("is the two months a date falls in", () => {
    expect(taxPeriodOf("2026-01-01")).toEqual({ from: "2026-01-01", to: "2026-02-28", label: "Jan–Feb 2026" });
    expect(taxPeriodOf("2026-02-28")).toEqual({ from: "2026-01-01", to: "2026-02-28", label: "Jan–Feb 2026" });
    expect(taxPeriodOf("2028-02-10")).toEqual({ from: "2028-01-01", to: "2028-02-29", label: "Jan–Feb 2028" });
    expect(taxPeriodOf("2026-12-15")).toEqual({ from: "2026-11-01", to: "2026-12-31", label: "Nov–Dec 2026" });
    expect(taxPeriodOf("2026-07-31")).toEqual({ from: "2026-07-01", to: "2026-08-31", label: "Jul–Aug 2026" });
  });
});
