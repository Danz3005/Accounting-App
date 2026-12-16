import { and, eq } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Executor } from "@/db";
import { accounts, companies } from "@/db/schema";
import { isIsoDate, lastDayOfMonth } from "@/lib/dates";
import { money, sum, toDbAmount } from "@/lib/money";
import { trend, type Trend } from "@/lib/trend";
import { LedgerError } from "./errors";
import { accountBalances, type AccountBalance } from "./reports";

// Financial statements built from posted entries only.
//
// The year-end close is computed, not posted: fiscal years are calendar
// years, and the balance sheet shows the profit of earlier years and of the
// current year as two equity lines. Income and expense accounts are never
// zeroed by closing entries, so a P&L works for any date range.

export interface StatementLine {
  accountId: number;
  code: string;
  name: string;
  /** Balance in the account's normal direction for the section. */
  amount: string;
  /** Same, for the comparison period (P&L with compare only). */
  compare: string | null;
}

export interface StatementGroup {
  /** The header account the lines sit under; null for accounts without one. */
  headerId: number | null;
  code: string | null;
  name: string | null;
  lines: StatementLine[];
  total: string;
  compareTotal: string | null;
}

export interface StatementSection {
  key: string;
  title: string;
  groups: StatementGroup[];
  total: string;
  compareTotal: string | null;
}

type Headers = Map<number, { code: string; name: string }>;

async function headerAccounts(db: Executor, companyId: number): Promise<Headers> {
  const rows = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.isPostable, false)));
  return new Map(rows.map((r) => [r.id, { code: r.code, name: r.name }]));
}

/**
 * Groups balances under their header accounts. amountOf gives the figure
 * for an account (signed for the section); compareOf the comparison figure.
 * Accounts that are zero in every column are left out.
 */
function section(
  key: string,
  title: string,
  rows: AccountBalance[],
  headers: Headers,
  amountOf: (accountId: number) => Decimal,
  compareOf: ((accountId: number) => Decimal) | null,
): StatementSection {
  const groups = new Map<number | null, StatementGroup>();
  for (const r of rows) {
    const amount = amountOf(r.accountId);
    const compare = compareOf ? compareOf(r.accountId) : null;
    if (amount.isZero() && (!compare || compare.isZero())) continue;
    const headerId = r.parentId && headers.has(r.parentId) ? r.parentId : null;
    let g = groups.get(headerId);
    if (!g) {
      const h = headerId ? headers.get(headerId)! : null;
      g = { headerId, code: h?.code ?? null, name: h?.name ?? null, lines: [], total: "0", compareTotal: null };
      groups.set(headerId, g);
    }
    g.lines.push({
      accountId: r.accountId,
      code: r.code,
      name: r.name,
      amount: toDbAmount(amount),
      compare: compare ? toDbAmount(compare) : null,
    });
  }
  const list = [...groups.values()].sort((a, b) => (a.code ?? "").localeCompare(b.code ?? ""));
  for (const g of list) {
    g.total = toDbAmount(sum(g.lines.map((l) => l.amount)));
    g.compareTotal = compareOf ? toDbAmount(sum(g.lines.map((l) => l.compare ?? "0"))) : null;
  }
  return {
    key,
    title,
    groups: list,
    total: toDbAmount(sum(list.map((g) => g.total))),
    compareTotal: compareOf ? toDbAmount(sum(list.map((g) => g.compareTotal ?? "0"))) : null,
  };
}

/** Balance per account in its normal direction, keyed by account id. */
const byAccount = (rows: AccountBalance[]) => new Map(rows.map((r) => [r.accountId, money(r.balance)]));

/** Net profit of a set of balances: income minus expenses. */
function netProfit(rows: AccountBalance[]): Decimal {
  return sum(rows.filter((r) => r.type === "income").map((r) => r.balance)).minus(
    sum(rows.filter((r) => r.type === "expense").map((r) => r.balance)),
  );
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * The period to compare from..to with:
 * - whole months: the same number of months just before (Jan–Mar → Oct–Dec);
 * - year to date (from 1 January): the same dates a year earlier;
 * - anything else: the same number of days just before.
 */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  if (fm === 1 && fd === 1 && ty === fy && to !== lastDayOfMonth(ty, tm)) {
    // Not a month end, so the same day exists a year earlier (29 Feb is a month end).
    return { from: `${fy - 1}-01-01`, to: `${fy - 1}-${String(tm).padStart(2, "0")}-${String(td).padStart(2, "0")}` };
  }
  if (fd === 1 && to === lastDayOfMonth(ty, tm)) {
    const months = (ty - fy) * 12 + (tm - fm) + 1;
    const start = new Date(Date.UTC(fy, fm - 1 - months, 1));
    const end = new Date(Date.UTC(fy, fm - 1, 0));
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  }
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  return { from: addDays(from, -days), to: addDays(from, -1) };
}

export interface ProfitAndLoss {
  from: string;
  to: string;
  compare: { from: string; to: string } | null;
  income: StatementSection;
  /** Cost of goods sold and inventory adjustments; empty without inventory accounts. */
  costOfSales: StatementSection;
  expenses: StatementSection;
  grossProfit: { amount: string; compare: string | null } | null;
  netProfit: { amount: string; compare: string | null };
}

export async function profitAndLoss(
  db: Executor,
  companyId: number,
  opts: { from: string; to: string; compare?: boolean },
): Promise<ProfitAndLoss> {
  if (!isIsoDate(opts.from) || !isIsoDate(opts.to)) throw new LedgerError("VALIDATION", "Enter a valid date range.");
  if (opts.from > opts.to) throw new LedgerError("VALIDATION", "The start date must be on or before the end date.");
  const prior = opts.compare ? previousPeriod(opts.from, opts.to) : null;
  const [rows, priorRows, headers, [company]] = await Promise.all([
    accountBalances(db, companyId, { from: opts.from, asOf: opts.to }),
    prior ? accountBalances(db, companyId, { from: prior.from, asOf: prior.to }) : Promise.resolve(null),
    headerAccounts(db, companyId),
    db
      .select({ cogs: companies.cogsAccountId, adjustments: companies.adjustmentAccountId })
      .from(companies)
      .where(eq(companies.id, companyId)),
  ]);
  const current = byAccount(rows);
  const before = priorRows ? byAccount(priorRows) : null;
  const amountOf = (id: number) => current.get(id) ?? money(0);
  const compareOf = before ? (id: number) => before.get(id) ?? money(0) : null;

  const cosIds = new Set([company?.cogs, company?.adjustments].filter((x): x is number => Boolean(x)));
  const income = section("income", "Income", rows.filter((r) => r.type === "income"), headers, amountOf, compareOf);
  const costOfSales = section(
    "cost-of-sales",
    "Cost of sales",
    rows.filter((r) => r.type === "expense" && cosIds.has(r.accountId)),
    new Map(), // no sub-heading: these sit under the Expenses header in the chart
    amountOf,
    compareOf,
  );
  const expenses = section(
    "expenses",
    "Expenses",
    rows.filter((r) => r.type === "expense" && !cosIds.has(r.accountId)),
    headers,
    amountOf,
    compareOf,
  );
  const diff = (a: string, b: string | null, c?: string | null) =>
    toDbAmount(money(a).minus(b ?? "0").minus(c ?? "0"));
  const hasCos = costOfSales.groups.length > 0;
  return {
    from: opts.from,
    to: opts.to,
    compare: prior,
    income,
    costOfSales,
    expenses,
    grossProfit: hasCos
      ? {
          amount: diff(income.total, costOfSales.total),
          compare: compareOf ? diff(income.compareTotal!, costOfSales.compareTotal) : null,
        }
      : null,
    netProfit: {
      amount: diff(income.total, costOfSales.total, expenses.total),
      compare: compareOf ? diff(income.compareTotal!, costOfSales.compareTotal, expenses.compareTotal) : null,
    },
  };
}

/** One profit and loss figure for two periods, and how it moved (percent null when the earlier figure is zero). */
export interface PeriodFigure {
  now: string;
  before: string;
  trend: Trend;
}

export interface PeriodComparison {
  income: PeriodFigure;
  /** Cost of sales and expenses together. */
  expenses: PeriodFigure;
  netProfit: PeriodFigure;
  /**
   * Gross profit as a percentage of income in the later period, one decimal
   * rounded half up. Null when it has no cost of sales section (every sale
   * would read 100%) or no income.
   */
  grossMargin: string | null;
}

/** Two profit and loss statements side by side, for the dashboard's this month against last month. */
export function comparePeriods(now: ProfitAndLoss, before: ProfitAndLoss): PeriodComparison {
  const expenses = (pl: ProfitAndLoss) => toDbAmount(money(pl.costOfSales.total).plus(pl.expenses.total));
  const figure = (a: string, b: string): PeriodFigure => ({
    now: toDbAmount(money(a)),
    before: toDbAmount(money(b)),
    trend: trend(a, b),
  });
  const income = money(now.income.total);
  const grossMargin =
    now.grossProfit && income.gt(0)
      ? money(now.grossProfit.amount).div(income).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP).toFixed(1)
      : null;
  return {
    income: figure(now.income.total, before.income.total),
    expenses: figure(expenses(now), expenses(before)),
    netProfit: figure(now.netProfit.amount, before.netProfit.amount),
    grossMargin,
  };
}

// ---------------------------------------------------------------------------
// Profit & loss by month: the twelve months of a year side by side
// ---------------------------------------------------------------------------

export interface MonthlyLine {
  accountId: number;
  code: string;
  name: string;
  /** January to December, in the account's normal direction for the section. */
  months: string[];
  total: string;
}

export interface MonthlyGroup {
  headerId: number | null;
  code: string | null;
  name: string | null;
  lines: MonthlyLine[];
  months: string[];
  total: string;
}

export interface MonthlySection {
  key: string;
  title: string;
  groups: MonthlyGroup[];
  months: string[];
  total: string;
}

export interface MonthlyResult {
  months: string[];
  total: string;
}

export interface ProfitAndLossByMonth {
  year: number;
  /** The first and last day of each month, January first. */
  months: Array<{ from: string; to: string }>;
  income: MonthlySection;
  costOfSales: MonthlySection;
  expenses: MonthlySection;
  grossProfit: MonthlyResult | null;
  netProfit: MonthlyResult;
}

/** Adds up columns: one figure per month over a list of rows. */
const addColumns = (rows: Array<{ months: string[] }>, count: number) =>
  Array.from({ length: count }, (_, m) => toDbAmount(sum(rows.map((r) => r.months[m]))));

/** `section` with a column per month. Accounts that are zero in every month are left out. */
function monthlySection(
  key: string,
  title: string,
  rows: AccountBalance[],
  headers: Headers,
  columns: Array<Map<number, Decimal>>,
): MonthlySection {
  const groups = new Map<number | null, MonthlyGroup>();
  for (const r of rows) {
    const amounts = columns.map((c) => c.get(r.accountId) ?? money(0));
    if (amounts.every((a) => a.isZero())) continue;
    const headerId = r.parentId && headers.has(r.parentId) ? r.parentId : null;
    let g = groups.get(headerId);
    if (!g) {
      const h = headerId ? headers.get(headerId)! : null;
      g = { headerId, code: h?.code ?? null, name: h?.name ?? null, lines: [], months: [], total: "0" };
      groups.set(headerId, g);
    }
    g.lines.push({
      accountId: r.accountId,
      code: r.code,
      name: r.name,
      months: amounts.map(toDbAmount),
      total: toDbAmount(sum(amounts)),
    });
  }
  const list = [...groups.values()].sort((a, b) => (a.code ?? "").localeCompare(b.code ?? ""));
  for (const g of list) {
    g.months = addColumns(g.lines, columns.length);
    g.total = toDbAmount(sum(g.months));
  }
  const months = addColumns(list, columns.length);
  return { key, title, groups: list, months, total: toDbAmount(sum(months)) };
}

/**
 * The profit & loss of one calendar year with a column per month and a total.
 * Each month is the same figure `profitAndLoss` gives for that month, so the
 * total column is the year's profit & loss.
 */
export async function profitAndLossByMonth(
  db: Executor,
  companyId: number,
  opts: { year: number },
): Promise<ProfitAndLossByMonth> {
  if (!Number.isInteger(opts.year) || opts.year < 1900 || opts.year > 9999) {
    throw new LedgerError("VALIDATION", "Enter a valid year.");
  }
  const months = Array.from({ length: 12 }, (_, m) => ({
    from: `${opts.year}-${String(m + 1).padStart(2, "0")}-01`,
    to: lastDayOfMonth(opts.year, m + 1),
  }));
  const [perMonth, headers, [company]] = await Promise.all([
    Promise.all(months.map((m) => accountBalances(db, companyId, { from: m.from, asOf: m.to }))),
    headerAccounts(db, companyId),
    db
      .select({ cogs: companies.cogsAccountId, adjustments: companies.adjustmentAccountId })
      .from(companies)
      .where(eq(companies.id, companyId)),
  ]);
  // Every month lists the same postable accounts; the first gives their order, type and header.
  const rows = perMonth[0];
  const columns = perMonth.map(byAccount);

  const cosIds = new Set([company?.cogs, company?.adjustments].filter((x): x is number => Boolean(x)));
  const income = monthlySection("income", "Income", rows.filter((r) => r.type === "income"), headers, columns);
  const costOfSales = monthlySection(
    "cost-of-sales",
    "Cost of sales",
    rows.filter((r) => r.type === "expense" && cosIds.has(r.accountId)),
    new Map(), // no sub-heading, as on the profit & loss
    columns,
  );
  const expenses = monthlySection(
    "expenses",
    "Expenses",
    rows.filter((r) => r.type === "expense" && !cosIds.has(r.accountId)),
    headers,
    columns,
  );
  const result = (...less: MonthlySection[]): MonthlyResult => {
    const perMonthResult = months.map((_, m) =>
      toDbAmount(less.reduce((left, s) => left.minus(s.months[m]), money(income.months[m]))),
    );
    return { months: perMonthResult, total: toDbAmount(sum(perMonthResult)) };
  };
  return {
    year: opts.year,
    months,
    income,
    costOfSales,
    expenses,
    grossProfit: costOfSales.groups.length > 0 ? result(costOfSales) : null,
    netProfit: result(costOfSales, expenses),
  };
}

export interface BalanceSheet {
  asOf: string;
  assets: StatementSection;
  liabilities: StatementSection;
  equity: StatementSection;
  /** Profit of all years before the as-of year (part of retained earnings). */
  priorYearsEarnings: string;
  /** Profit from 1 January of the as-of year to the as-of date. */
  currentYearEarnings: string;
  totalEquity: string;
  totalLiabilitiesAndEquity: string;
  balanced: boolean;
}

export async function balanceSheet(db: Executor, companyId: number, opts: { asOf: string }): Promise<BalanceSheet> {
  if (!isIsoDate(opts.asOf)) throw new LedgerError("VALIDATION", "Enter a valid as-of date.");
  const yearStart = `${opts.asOf.slice(0, 4)}-01-01`;
  const [rows, earlier, headers] = await Promise.all([
    accountBalances(db, companyId, { asOf: opts.asOf }),
    accountBalances(db, companyId, { asOf: addDays(yearStart, -1) }),
    headerAccounts(db, companyId),
  ]);
  const current = byAccount(rows);
  const amountOf = (id: number) => current.get(id) ?? money(0);
  const of = (type: AccountBalance["type"]) => rows.filter((r) => r.type === type);

  const assets = section("assets", "Assets", of("asset"), headers, amountOf, null);
  const liabilities = section("liabilities", "Liabilities", of("liability"), headers, amountOf, null);
  const equity = section("equity", "Equity", of("equity"), headers, amountOf, null);
  const prior = netProfit(earlier);
  const thisYear = netProfit(rows).minus(prior);
  const totalEquity = money(equity.total).plus(prior).plus(thisYear);
  const totalLe = money(liabilities.total).plus(totalEquity);
  return {
    asOf: opts.asOf,
    assets,
    liabilities,
    equity,
    priorYearsEarnings: toDbAmount(prior),
    currentYearEarnings: toDbAmount(thisYear),
    totalEquity: toDbAmount(totalEquity),
    totalLiabilitiesAndEquity: toDbAmount(totalLe),
    balanced: money(assets.total).eq(totalLe),
  };
}
