import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "@/lib/csv";
import { buildExport, EXPORT_NAMES, ExportNotFound } from "@/lib/exports";
import {
  agedReceivables,
  agingBucket,
  owedOnInvoices,
  createCustomer,
  createInvoice,
  recordPayment,
  voidInvoice,
  voidPayment,
} from "@/lib/invoicing";
import {
  balanceSheet,
  cashFlow,
  createAccount,
  createEntry,
  createFiscalYear,
  defaultCashFlowCategory,
  previousPeriod,
  profitAndLoss,
  profitAndLossByMonth,
  updateAccount,
} from "@/lib/ledger";
import { listAuditLog } from "@/lib/ledger/audit";
import { money } from "@/lib/money";
import { db, freshCompany } from "./helpers";

type Ctx = Awaited<ReturnType<typeof freshCompany>>;

/** Posts a two-line entry: Dr debitAccount / Cr creditAccount. */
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

const flat = (s: { groups: Array<{ lines: Array<{ code: string; amount: string }> }> }) =>
  s.groups.flatMap((g) => g.lines.map((l) => [l.code, money(l.amount).toFixed(2)]));

describe("profit and loss", () => {
  it("covers exactly the date range, grouped under header accounts", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-01-31", ctx.cash, ctx.revenue, "1000");
    await post(ctx, "2026-02-01", ctx.rent, ctx.cash, "300");
    await post(ctx, "2026-02-28", ctx.cash, ctx.revenue, "500");
    await post(ctx, "2026-03-01", ctx.rent, ctx.cash, "200");

    const pl = await profitAndLoss(db, ctx.companyId, { from: "2026-02-01", to: "2026-02-28" });
    expect(flat(pl.income)).toEqual([["4020", "500.00"]]);
    expect(pl.income.groups[0]).toMatchObject({ code: "4000", name: "Income" });
    expect(flat(pl.expenses)).toEqual([["5100", "300.00"]]);
    expect(pl.grossProfit).toBeNull(); // nothing in cost of sales
    expect(pl.netProfit).toEqual({ amount: "200.0000", compare: null });
  });

  it("compares with the previous period of the same length", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-01-15", ctx.cash, ctx.revenue, "1000");
    await post(ctx, "2026-02-15", ctx.cash, ctx.revenue, "400");
    const pl = await profitAndLoss(db, ctx.companyId, { from: "2026-02-01", to: "2026-02-28", compare: true });
    expect(pl.compare).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(pl.income.groups[0].lines[0]).toMatchObject({ amount: "400.0000", compare: "1000.0000" });
    expect(pl.netProfit).toEqual({ amount: "400.0000", compare: "1000.0000" });

    expect(previousPeriod("2026-01-01", "2026-03-31")).toEqual({ from: "2025-10-01", to: "2025-12-31" });
    expect(previousPeriod("2026-03-10", "2026-03-19")).toEqual({ from: "2026-02-28", to: "2026-03-09" });
    // Year to date compares with the same dates last year; whole months stay whole months.
    expect(previousPeriod("2026-01-01", "2026-12-04")).toEqual({ from: "2025-01-01", to: "2025-12-04" });
    expect(previousPeriod("2028-01-01", "2028-02-29")).toEqual({ from: "2027-11-01", to: "2027-12-31" });
  });

  it("shows cost of sales and gross profit", async () => {
    const ctx = await freshCompany();
    const cogs = ctx.acct("5010");
    await post(ctx, "2026-04-02", ctx.cash, ctx.acct("4010"), "900");
    await post(ctx, "2026-04-02", cogs, ctx.cash, "400");
    await post(ctx, "2026-04-03", ctx.rent, ctx.cash, "100");
    const pl = await profitAndLoss(db, ctx.companyId, { from: "2026-04-01", to: "2026-04-30" });
    expect(flat(pl.costOfSales)).toEqual([["5010", "400.00"]]);
    expect(flat(pl.expenses)).toEqual([["5100", "100.00"]]);
    expect(pl.grossProfit?.amount).toBe("500.0000");
    expect(pl.netProfit.amount).toBe("400.0000");
  });

  it("refuses a range that ends before it starts", async () => {
    const ctx = await freshCompany();
    await expect(profitAndLoss(db, ctx.companyId, { from: "2026-03-01", to: "2026-02-01" })).rejects.toThrow(
      /start date/,
    );
  });

  it("shows the year month by month, adding up to the year's profit & loss", async () => {
    const ctx = await freshCompany();
    const cogs = ctx.acct("5010");
    await post(ctx, "2026-01-31", ctx.cash, ctx.revenue, "1000");
    await post(ctx, "2026-02-01", ctx.rent, ctx.cash, "300");
    await post(ctx, "2026-02-28", ctx.cash, ctx.revenue, "500.55");
    await post(ctx, "2026-02-28", cogs, ctx.cash, "120");
    await post(ctx, "2026-12-31", ctx.rent, ctx.cash, "200");
    await createFiscalYear(db, ctx.companyId, 2027);
    await post(ctx, "2027-01-01", ctx.cash, ctx.revenue, "999"); // next year: not in it

    const byMonth = await profitAndLossByMonth(db, ctx.companyId, { year: 2026 });
    expect(byMonth.months).toHaveLength(12);
    expect(byMonth.months[1]).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    const cents = (values: string[]) => values.map((v) => money(v).toFixed(2));
    const quiet = Array<string>(9).fill("0.00");
    expect(cents(byMonth.income.months)).toEqual(["1000.00", "500.55", ...quiet, "0.00"]);
    expect(cents(byMonth.costOfSales.months)).toEqual(["0.00", "120.00", ...quiet, "0.00"]);
    expect(cents(byMonth.expenses.months)).toEqual(["0.00", "300.00", ...quiet, "200.00"]);
    expect(cents(byMonth.grossProfit!.months)).toEqual(["1000.00", "380.55", ...quiet, "0.00"]);
    expect(cents(byMonth.netProfit.months)).toEqual(["1000.00", "80.55", ...quiet, "-200.00"]);
    expect(byMonth.income.groups[0].lines[0]).toMatchObject({ code: "4020", total: "1500.5500" });

    // Each month is that month's profit & loss, and the total column is the year's.
    const february = await profitAndLoss(db, ctx.companyId, { from: "2026-02-01", to: "2026-02-28" });
    expect(byMonth.netProfit.months[1]).toBe(february.netProfit.amount);
    const year = await profitAndLoss(db, ctx.companyId, { from: "2026-01-01", to: "2026-12-31" });
    expect(byMonth.income.total).toBe(year.income.total);
    expect(byMonth.costOfSales.total).toBe(year.costOfSales.total);
    expect(byMonth.expenses.total).toBe(year.expenses.total);
    expect(byMonth.grossProfit!.total).toBe(year.grossProfit!.amount);
    expect(byMonth.netProfit.total).toBe(year.netProfit.amount);

    await expect(profitAndLossByMonth(db, ctx.companyId, { year: 20.5 })).rejects.toThrow(/valid year/);
  });
});

describe("balance sheet", () => {
  it("balances, with earlier years' profit as retained earnings", async () => {
    const ctx = await freshCompany();
    await createFiscalYear(db, ctx.companyId, 2025, { beforeBooks: true }); // before the books' 2026
    await post(ctx, "2025-06-01", ctx.cash, ctx.capital, "5000");
    await post(ctx, "2025-07-01", ctx.cash, ctx.revenue, "1000");
    await post(ctx, "2025-08-01", ctx.rent, ctx.cash, "400");
    await post(ctx, "2026-02-01", ctx.cash, ctx.revenue, "300");
    await post(ctx, "2026-02-15", ctx.rent, ctx.cash, "100");

    const bs = await balanceSheet(db, ctx.companyId, { asOf: "2026-02-28" });
    expect(flat(bs.assets)).toEqual([["1020", "5800.00"]]);
    expect(flat(bs.equity)).toEqual([["3010", "5000.00"]]);
    expect(bs.priorYearsEarnings).toBe("600.0000");
    expect(bs.currentYearEarnings).toBe("200.0000");
    expect(bs.totalEquity).toBe("5800.0000");
    expect(bs.balanced).toBe(true);

    // This year's earnings are the year-to-date P&L.
    const ytd = await profitAndLoss(db, ctx.companyId, { from: "2026-01-01", to: "2026-02-28" });
    expect(ytd.netProfit.amount).toBe(bs.currentYearEarnings);

    // Later entries are left out; at the end of 2025 it is all current-year profit.
    const mid = await balanceSheet(db, ctx.companyId, { asOf: "2026-02-10" });
    expect(mid.currentYearEarnings).toBe("300.0000");
    expect(mid.balanced).toBe(true);
    const yearEnd = await balanceSheet(db, ctx.companyId, { asOf: "2025-12-31" });
    expect([yearEnd.priorYearsEarnings, yearEnd.currentYearEarnings]).toEqual(["0.0000", "600.0000"]);
    expect(yearEnd.balanced).toBe(true);
  });

  it("shows contra accounts as negatives within their type", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-01-02", ctx.acct("1500"), ctx.capital, "1200");
    await post(ctx, "2026-01-31", ctx.acct("5500"), ctx.acct("1510"), "100");
    const bs = await balanceSheet(db, ctx.companyId, { asOf: "2026-01-31" });
    expect(flat(bs.assets)).toEqual([
      ["1500", "1200.00"],
      ["1510", "-100.00"],
    ]);
    expect(bs.assets.total).toBe("1100.0000");
    expect(bs.currentYearEarnings).toBe("-100.0000");
    expect(bs.balanced).toBe(true);
  });
});

describe("cash flow statement", () => {
  const lines = (s: { lines: Array<{ code: string; label: string; amount: string }> }) =>
    s.lines.map((l) => [l.code, l.label, money(l.amount).toFixed(2)]);

  it("explains the change in cash from net profit and the other balance sheet accounts", async () => {
    const ctx = await freshCompany();
    const a = ctx.acct;
    // Before the period: the owner puts in 5,000.
    await post(ctx, "2026-01-05", ctx.cash, ctx.capital, "5000");
    // In the period (Feb to Mar):
    await post(ctx, "2026-02-01", ctx.receivable, ctx.revenue, "1200"); // sale on credit
    await post(ctx, "2026-02-10", ctx.cash, ctx.receivable, "700"); // part of it collected
    await post(ctx, "2026-02-12", ctx.rent, a("2010"), "400"); // rent bill, unpaid
    await post(ctx, "2026-02-15", a("1200"), ctx.cash, "300"); // stock bought for cash
    await post(ctx, "2026-02-20", a("5010"), a("1200"), "120"); // cost of goods sold
    await post(ctx, "2026-03-01", ctx.cash, a("2500"), "2000"); // loan received
    await post(ctx, "2026-03-05", a("1500"), ctx.cash, "1500"); // equipment bought
    await post(ctx, "2026-03-10", a("3020"), ctx.cash, "250"); // drawings
    await post(ctx, "2026-03-15", a("1010"), ctx.cash, "100"); // cash drawn from the bank: no cash flow
    await post(ctx, "2026-03-31", a("5500"), a("1510"), "50"); // depreciation
    await post(ctx, "2026-03-31", a("5900"), ctx.cash, "15"); // bank fee

    const cf = await cashFlow(db, ctx.companyId, { from: "2026-02-01", to: "2026-03-31" });
    const pl = await profitAndLoss(db, ctx.companyId, { from: "2026-02-01", to: "2026-03-31" });
    // 1,200 income - 400 rent - 120 COGS - 50 depreciation - 15 fees
    expect(money(cf.netProfit.amount).toFixed(2)).toBe("615.00");
    expect(cf.netProfit.amount).toBe(pl.netProfit.amount);

    expect(lines(cf.operating)).toEqual([
      ["1100", "Increase in Accounts Receivable", "-500.00"],
      ["1200", "Increase in Inventory", "-180.00"],
      ["1510", "Increase in Accumulated Depreciation", "50.00"],
      ["2010", "Increase in Accounts Payable", "400.00"],
    ]);
    expect(money(cf.operating.total).toFixed(2)).toBe("385.00");
    expect(lines(cf.investing)).toEqual([["1500", "Increase in Equipment", "-1500.00"]]);
    expect(lines(cf.financing)).toEqual([
      ["2500", "Increase in Loans Payable", "2000.00"],
      ["3020", "Increase in Owner's Drawings", "-250.00"],
    ]);
    expect(money(cf.financing.total).toFixed(2)).toBe("1750.00");

    expect(money(cf.netChange.amount).toFixed(2)).toBe("635.00");
    expect(money(cf.openingCash.amount).toFixed(2)).toBe("5000.00");
    expect(money(cf.closingCash.amount).toFixed(2)).toBe("5635.00");
    expect(cf.reconciles).toBe(true);
    // Both cash accounts are cash; the transfer between them is not a flow.
    expect(cf.cashAccounts.map((c) => [c.code, money(c.closing).toFixed(2)])).toEqual([
      ["1010", "100.00"],
      ["1020", "5535.00"],
    ]);
    const bs = await balanceSheet(db, ctx.companyId, { asOf: "2026-03-31" });
    expect(bs.balanced).toBe(true);
  });

  it("compares with the period before and still ties in both columns", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-01-05", ctx.cash, ctx.capital, "5000");
    await post(ctx, "2026-01-20", ctx.receivable, ctx.revenue, "800");
    await post(ctx, "2026-02-10", ctx.cash, ctx.receivable, "300");
    const cf = await cashFlow(db, ctx.companyId, { from: "2026-02-01", to: "2026-02-28", compare: true });
    expect(cf.compare).toEqual({ from: "2026-01-01", to: "2026-01-31" });
    expect(cf.netProfit).toEqual({ amount: "0.0000", compare: "800.0000" });
    // Receivables went up in January and down in February.
    expect(cf.operating.lines).toEqual([
      expect.objectContaining({ label: "Change in Accounts Receivable", amount: "300.0000", compare: "-800.0000" }),
    ]);
    expect(cf.financing.lines[0]).toMatchObject({ label: "Increase in Owner's Capital", amount: "0.0000", compare: "5000.0000" });
    expect(cf.netChange).toEqual({ amount: "300.0000", compare: "5000.0000" });
    expect(cf.openingCash).toEqual({ amount: "5000.0000", compare: "0.0000" });
    expect(cf.closingCash).toEqual({ amount: "5300.0000", compare: "5000.0000" });
    expect(cf.reconciles).toBe(true);
  });

  it("moves a line when the account's category changes, without changing the total", async () => {
    const ctx = await freshCompany();
    await post(ctx, "2026-01-05", ctx.cash, ctx.capital, "5000");
    await post(ctx, "2026-01-05", ctx.rent, ctx.acct("2100"), "100"); // tax accrued
    await post(ctx, "2026-01-10", ctx.acct("2100"), ctx.cash, "90"); // most of it paid
    const range = { from: "2026-01-06", to: "2026-01-31" };
    let cf = await cashFlow(db, ctx.companyId, range);
    expect(lines(cf.operating)).toEqual([["2100", "Decrease in Taxes Payable", "-90.00"]]);
    await updateAccount(db, ctx.companyId, ctx.acct("2100"), { cashFlowCategory: "financing" });
    cf = await cashFlow(db, ctx.companyId, range);
    expect(cf.operating.lines).toEqual([]);
    expect(lines(cf.financing)).toEqual([["2100", "Decrease in Taxes Payable", "-90.00"]]);
    expect(money(cf.netChange.amount).toFixed(2)).toBe("-90.00");
    expect(cf.reconciles).toBe(true);
  });

  it("gives accounts a sensible default category, and none to income and expenses", async () => {
    expect(defaultCashFlowCategory("asset", "Office Equipment")).toBe("investing");
    expect(defaultCashFlowCategory("asset", "Accumulated Depreciation - Equipment")).toBe("operating");
    expect(defaultCashFlowCategory("asset", "Prepaid Insurance")).toBe("operating");
    expect(defaultCashFlowCategory("liability", "Bank Loan")).toBe("financing");
    expect(defaultCashFlowCategory("liability", "Wages Payable")).toBe("operating");
    expect(defaultCashFlowCategory("equity", "Share Capital")).toBe("financing");
    expect(defaultCashFlowCategory("expense", "Loan Interest")).toBeNull();

    const ctx = await freshCompany();
    const vehicle = await createAccount(db, ctx.companyId, { code: "1520", name: "Vehicles", type: "asset" });
    expect(vehicle.cashFlowCategory).toBe("investing");
    const chosen = await createAccount(db, ctx.companyId, {
      code: "1530",
      name: "Deposits Paid",
      type: "asset",
      cashFlowCategory: "investing",
    });
    expect(chosen.cashFlowCategory).toBe("investing");
    const fees = await createAccount(db, ctx.companyId, { code: "5950", name: "Loan Fees", type: "expense" });
    expect(fees.cashFlowCategory).toBeNull();
    await expect(updateAccount(db, ctx.companyId, fees.id, { cashFlowCategory: "operating" })).rejects.toThrow(/cash flow category/);
  });
});

describe("aged receivables", () => {
  it("puts boundary days in the right bucket", () => {
    expect([0, -5, 1, 30, 31, 60, 61, 90, 91, 400].map(agingBucket)).toEqual([
      "current",
      "current",
      "d1_30",
      "d1_30",
      "d31_60",
      "d31_60",
      "d61_90",
      "d61_90",
      "d90_plus",
      "d90_plus",
    ]);
  });

  async function receivables() {
    const ctx = await freshCompany();
    const acme = await createCustomer(db, ctx.companyId, { name: "Acme" });
    const zeta = await createCustomer(db, ctx.companyId, { name: "Zeta" });
    const issue = (customerId: number, dueDate: string, price = "100", issueDate = "2026-03-01") =>
      createInvoice(
        db,
        ctx.companyId,
        {
          customerId,
          issueDate,
          dueDate,
          lines: [{ description: "Work", quantity: "1", unitPrice: price, revenueAccountId: ctx.revenue }],
        },
        { issue: true },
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
    return { ...ctx, acme, zeta, issue, pay };
  }

  it("ages balances by days past due, per customer, and matches the ledger", async () => {
    const r = await receivables();
    await r.issue(r.acme.id, "2026-06-30"); // due today: current
    await r.issue(r.acme.id, "2026-05-31"); // 30 days
    const partly = await r.issue(r.acme.id, "2026-05-01"); // 60 days
    await r.issue(r.zeta.id, "2026-03-31", "250"); // 91 days
    await r.issue(r.zeta.id, "2026-08-01", "70", "2026-07-15"); // issued after the date: left out
    await r.pay(r.acme.id, partly.id, "40", "2026-06-10");

    const ar = await agedReceivables(db, r.companyId, { asOf: "2026-06-30" });
    expect(ar.customers.map((c) => [c.name, c.total])).toEqual([
      ["Acme", "260.0000"],
      ["Zeta", "250.0000"],
    ]);
    expect(ar.customers[0].buckets).toMatchObject({ current: "100.0000", d1_30: "100.0000", d31_60: "60.0000" });
    expect(ar.customers[0].invoices.find((i) => i.id === partly.id)).toMatchObject({
      paid: "40.0000",
      balance: "60.0000",
      daysPastDue: 60,
    });
    expect(ar.totals).toEqual({
      current: "100.0000",
      d1_30: "100.0000",
      d31_60: "60.0000",
      d61_90: "0.0000",
      d90_plus: "250.0000",
    });
    expect(ar.total).toBe("510.0000");
    expect(ar.matches).toBe(true);
  });

  it("gives the invoice list's Outstanding and Overdue as of the date, for the stat cards", async () => {
    const r = await receivables();
    await r.issue(r.acme.id, "2026-06-30"); // due that day: outstanding, not overdue
    const partly = await r.issue(r.acme.id, "2026-05-01");
    await r.issue(r.zeta.id, "2026-08-01", "70", "2026-07-15"); // issued after the date: left out
    await r.pay(r.acme.id, partly.id, "40", "2026-06-10");

    const owed = owedOnInvoices(await agedReceivables(db, r.companyId, { asOf: "2026-06-30" }));
    expect(owed).toEqual({ outstanding: "160.0000", outstandingCount: 2, overdue: "60.0000", overdueCount: 1 });
  });

  it("rebuilds an earlier date: later payments and voids don't count yet", async () => {
    const r = await receivables();
    const paidLater = await r.issue(r.acme.id, "2026-06-01");
    const voidedLater = await r.issue(r.acme.id, "2026-06-01", "30");
    const paymentVoidedLater = await r.issue(r.acme.id, "2026-06-01", "50");
    await r.pay(r.acme.id, paidLater.id, "100", "2026-07-05");
    await voidInvoice(db, r.companyId, voidedLater.id, { date: "2026-07-02" });
    const p = await r.pay(r.acme.id, paymentVoidedLater.id, "50", "2026-06-15");
    await voidPayment(db, r.companyId, p.id, { date: "2026-07-03" });

    const before = await agedReceivables(db, r.companyId, { asOf: "2026-06-30" });
    expect(before.customers[0].invoices.map((i) => [i.label, i.balance])).toEqual([
      ["INV-0001", "100.0000"],
      ["INV-0002", "30.0000"],
    ]);
    expect(before.matches).toBe(true);

    const after = await agedReceivables(db, r.companyId, { asOf: "2026-07-10" });
    expect(after.customers[0].invoices.map((i) => [i.label, i.balance])).toEqual([["INV-0003", "50.0000"]]);
    expect(after.matches).toBe(true);
  });

  it("flags a manual entry to Accounts Receivable", async () => {
    const r = await receivables();
    await r.issue(r.acme.id, "2026-04-01");
    await post(r, "2026-04-02", r.receivable, r.revenue, "15");
    const ar = await agedReceivables(db, r.companyId, { asOf: "2026-04-30" });
    expect([ar.total, ar.ledgerBalance, ar.difference, ar.matches]).toEqual([
      "100.0000",
      "115.0000",
      "15.0000",
      false,
    ]);
  });
});

describe("audit log", () => {
  it("filters, pages newest first and shows only the company's own rows", async () => {
    const ctx = await freshCompany();
    const other = await freshCompany();
    for (let i = 1; i <= 5; i++) {
      await createCustomer(db, ctx.companyId, { name: `Customer ${i}` });
    }
    await createCustomer(db, other.companyId, { name: "Not ours" });

    const first = await listAuditLog(db, ctx.companyId, { entityType: "customer", limit: 2 });
    expect(first.rows).toHaveLength(2);
    expect(first.nextCursor).not.toBeNull();
    const second = await listAuditLog(db, ctx.companyId, { entityType: "customer", limit: 2, cursor: first.nextCursor! });
    const third = await listAuditLog(db, ctx.companyId, { entityType: "customer", limit: 2, cursor: second.nextCursor! });
    const ids = [...first.rows, ...second.rows, ...third.rows].map((r) => r.id);
    expect(ids).toHaveLength(5);
    expect([...ids].sort((a, b) => b - a)).toEqual(ids); // newest first, no repeats
    expect(third.nextCursor).toBeNull();

    const all = await listAuditLog(db, ctx.companyId, { limit: 500 });
    const otherRows = await listAuditLog(db, other.companyId, { entityType: "customer" });
    expect(otherRows.rows).toHaveLength(1);
    expect(all.rows.some((r) => otherRows.rows.some((o) => o.id === r.id))).toBe(false);

    const today = new Date().toISOString().slice(0, 10);
    expect((await listAuditLog(db, ctx.companyId, { entityType: "customer", from: today, to: today })).rows).toHaveLength(5);
    expect((await listAuditLog(db, ctx.companyId, { entityType: "customer", to: "2000-01-01" })).rows).toHaveLength(0);
  });
});

describe("CSV", () => {
  it("quotes commas, quotes and line breaks", () => {
    expect(csvCell('Smith, "Bob"')).toBe('"Smith, ""Bob"""');
    expect(csvCell("line 1\nline 2")).toBe('"line 1\nline 2"');
    expect(csvCell(null)).toBe("");
    expect(csvCell(12)).toBe("12");
    expect(toCsv(["a", "b"], [["1", "x,y"]])).toBe('﻿a,b\r\n1,"x,y"\r\n');
  });

  it("keeps text that looks like a formula from running", () => {
    expect(csvCell('=HYPERLINK("http://evil")')).toBe(`"'=HYPERLINK(""http://evil"")"`);
    expect(csvCell("+1+1")).toBe("'+1+1");
    expect(csvCell("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(csvCell("-2+3")).toBe("'-2+3");
    // Plain numbers stay numbers.
    expect(csvCell("-120.00")).toBe("-120.00");
    expect(csvCell("42")).toBe("42");
  });

  it("builds every export for a company, and refuses unknown or forbidden ones", async () => {
    const ctx = await freshCompany();
    const c = await createCustomer(db, ctx.companyId, { name: "=cmd|' /C calc'!A0" });
    await createInvoice(
      db,
      ctx.companyId,
      {
        customerId: c.id,
        issueDate: "2026-03-01",
        dueDate: "2026-03-31",
        lines: [{ description: "Work", quantity: "1", unitPrice: "100", revenueAccountId: ctx.revenue }],
      },
      { issue: true },
    );
    const base = { db, companyId: ctx.companyId, companyName: "Test & Co", canViewAudit: true, inventory: false };
    // These need to be told which account or customer; they are checked below and in their own tests.
    const needsParam = ["inventory-valuation", "general-ledger", "customer-statement"];
    for (const name of EXPORT_NAMES.filter((n) => !needsParam.includes(n))) {
      const file = await buildExport(name, { ...base, params: new URLSearchParams({ asOf: "2026-12-31" }) });
      expect(file.filename).toMatch(/^test-co-.+\.csv$/);
      expect(file.csv.startsWith("﻿")).toBe(true);
      expect(file.csv.split("\r\n")[0].length).toBeGreaterThan(1); // a header row, even with no records
    }
    const customers = await buildExport("customers", { ...base, params: new URLSearchParams() });
    expect(customers.csv).toContain("\r\n'=cmd|' /C calc'!A0,"); // neutralised by a leading apostrophe
    const ledger = await buildExport("general-ledger", {
      ...base,
      params: new URLSearchParams({ account: String(ctx.receivable) }),
    });
    expect(ledger.csv).toContain("100.00");

    const cash = await buildExport("cash-flow", { ...base, params: new URLSearchParams({ from: "2026-01-01", to: "2026-12-31" }) });
    expect(cash.csv).toContain("Increase in Accounts Receivable,-100.00");
    expect(cash.csv).toContain("Net change in cash,0.00");

    await expect(buildExport("nope", { ...base, params: new URLSearchParams() })).rejects.toBeInstanceOf(ExportNotFound);
    await expect(
      buildExport("audit-log", { ...base, canViewAudit: false, params: new URLSearchParams() }),
    ).rejects.toBeInstanceOf(ExportNotFound);
    await expect(
      buildExport("inventory-valuation", { ...base, params: new URLSearchParams() }),
    ).rejects.toBeInstanceOf(ExportNotFound);
  });
});
