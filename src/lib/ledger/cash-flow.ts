import { eq } from "drizzle-orm";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { accounts, bankAccounts, type AccountType, type CashFlowCategory } from "@/db/schema";
import { addDays, isIsoDate } from "@/lib/dates";
import { money, sum, toDbAmount } from "@/lib/money";
import { LedgerError } from "./errors";
import { accountBalances, type AccountBalance } from "./reports";
import { previousPeriod } from "./statements";

// Cash flow statement, indirect method, built from posted entries only.
//
// "Cash" is the ledger accounts registered as bank accounts. Every entry
// balances, so over any period
//   change in cash = net profit - change in every other balance sheet account
// (with balances taken as debits minus credits). The statement is that
// identity laid out: net profit first, then each non-cash balance sheet
// account's movement under its cash flow category. It therefore always ties
// to the change in the bank balances, to the cent.
//
// Lines are classified by account, not by transaction: the profit on selling
// a fixed asset, say, stays inside net profit. The total is still exact.

export interface CashFlowLine {
  accountId: number;
  code: string;
  name: string;
  /** "Increase in Accounts Receivable", "Decrease in Loans Payable"... */
  label: string;
  /** Effect on cash: positive is cash in. */
  amount: string;
  compare: string | null;
}

export interface CashFlowSection {
  key: CashFlowCategory;
  title: string;
  lines: CashFlowLine[];
  /** Net cash from the section. For operating this includes net profit. */
  total: string;
  compareTotal: string | null;
}

type Figure = { amount: string; compare: string | null };

export interface CashFlow {
  from: string;
  to: string;
  compare: { from: string; to: string } | null;
  netProfit: Figure;
  operating: CashFlowSection;
  investing: CashFlowSection;
  financing: CashFlowSection;
  netChange: Figure;
  openingCash: Figure;
  closingCash: Figure;
  /** The cash and bank accounts the statement explains. */
  cashAccounts: Array<{ accountId: number; code: string; name: string; opening: string; closing: string }>;
  /** Opening cash + net change = closing cash, in every column. */
  reconciles: boolean;
}

const SECTION_TITLES: Record<CashFlowCategory, string> = {
  operating: "Operating activities",
  investing: "Investing activities",
  financing: "Financing activities",
};

const isBalanceSheet = (type: AccountType) => type === "asset" || type === "liability" || type === "equity";

/** Income minus expenses of a set of period balances. */
function profit(rows: AccountBalance[]): Decimal {
  return sum(rows.filter((r) => r.type === "income").map((r) => r.balance)).minus(
    sum(rows.filter((r) => r.type === "expense").map((r) => r.balance)),
  );
}

/**
 * Says which way the account's own balance moved, in the words a reader
 * expects: by the size of the balance, whichever side it is on. So more
 * accumulated depreciation (a credit balance in an asset account) is an
 * increase. direction is 1 (grew), -1 (shrank) or 0 (no movement).
 */
function label(name: string, direction: number, compareDirection: number): string {
  if (direction !== 0 && compareDirection !== 0 && direction !== compareDirection) return `Change in ${name}`;
  return `${(direction || compareDirection) > 0 ? "Increase" : "Decrease"} in ${name}`;
}

interface Period {
  /** Movement (debits minus credits) per account over the period. */
  activity: Map<number, Decimal>;
  netProfit: Decimal;
  openingCash: Decimal;
  closingCash: Decimal;
  opening: Map<number, Decimal>;
  closing: Map<number, Decimal>;
}

async function period(db: Executor, companyId: number, from: string, to: string, cash: Set<number>): Promise<Period> {
  const [during, before, after] = await Promise.all([
    accountBalances(db, companyId, { from, asOf: to }),
    accountBalances(db, companyId, { asOf: addDays(from, -1) }),
    accountBalances(db, companyId, { asOf: to }),
  ]);
  const nets = (rows: AccountBalance[]) => new Map(rows.map((r) => [r.accountId, money(r.net)]));
  const cashOf = (m: Map<number, Decimal>) => sum([...cash].map((id) => m.get(id) ?? money(0)));
  const opening = nets(before);
  const closing = nets(after);
  return {
    activity: nets(during),
    netProfit: profit(during),
    openingCash: cashOf(opening),
    closingCash: cashOf(closing),
    opening,
    closing,
  };
}

export async function cashFlow(
  db: Executor,
  companyId: number,
  opts: { from: string; to: string; compare?: boolean },
): Promise<CashFlow> {
  if (!isIsoDate(opts.from) || !isIsoDate(opts.to)) throw new LedgerError("VALIDATION", "Enter a valid date range.");
  if (opts.from > opts.to) throw new LedgerError("VALIDATION", "The start date must be on or before the end date.");
  const prior = opts.compare ? previousPeriod(opts.from, opts.to) : null;

  const [chart, cashRows] = await Promise.all([
    db
      .select({
        id: accounts.id,
        code: accounts.code,
        name: accounts.name,
        type: accounts.type,
        isPostable: accounts.isPostable,
        category: accounts.cashFlowCategory,
      })
      .from(accounts)
      .where(eq(accounts.companyId, companyId))
      .orderBy(accounts.code),
    db.select({ accountId: bankAccounts.accountId }).from(bankAccounts).where(eq(bankAccounts.companyId, companyId)),
  ]);
  const cash = new Set(cashRows.map((r) => r.accountId));
  const [current, before] = await Promise.all([
    period(db, companyId, opts.from, opts.to, cash),
    prior ? period(db, companyId, prior.from, prior.to, cash) : Promise.resolve(null),
  ]);

  // Cash effect of an account's movement: a credit movement brings cash in.
  const effect = (p: Period, id: number) => (p.activity.get(id) ?? money(0)).neg();
  /** Whether the account's balance grew (1) or shrank (-1) in size over the period. */
  const direction = (p: Period | null, id: number, type: AccountType): number => {
    if (!p) return 0;
    const moved = p.activity.get(id) ?? money(0);
    if (moved.isZero()) return 0;
    const size = (p.closing.get(id) ?? money(0)).abs().cmp((p.opening.get(id) ?? money(0)).abs());
    // Same size on the other side of zero: fall back to the account's normal side.
    return size !== 0 ? size : (moved.gt(0) ? 1 : -1) * (type === "asset" ? 1 : -1);
  };
  const section = (key: CashFlowCategory): CashFlowSection => {
    const lines: CashFlowLine[] = [];
    for (const a of chart) {
      if (!a.isPostable || !isBalanceSheet(a.type) || cash.has(a.id)) continue;
      if ((a.category ?? "operating") !== key) continue;
      const amount = effect(current, a.id);
      const compare = before ? effect(before, a.id) : null;
      if (amount.isZero() && (!compare || compare.isZero())) continue;
      lines.push({
        accountId: a.id,
        code: a.code,
        name: a.name,
        label: label(a.name, direction(current, a.id, a.type), direction(before, a.id, a.type)),
        amount: toDbAmount(amount),
        compare: compare ? toDbAmount(compare) : null,
      });
    }
    const base = key === "operating" ? current.netProfit : money(0);
    const compareBase = key === "operating" && before ? before.netProfit : money(0);
    return {
      key,
      title: SECTION_TITLES[key],
      lines,
      total: toDbAmount(base.plus(sum(lines.map((l) => l.amount)))),
      compareTotal: before ? toDbAmount(compareBase.plus(sum(lines.map((l) => l.compare ?? "0")))) : null,
    };
  };
  const operating = section("operating");
  const investing = section("investing");
  const financing = section("financing");
  const netChange = sum([operating.total, investing.total, financing.total]);
  const compareChange = before
    ? sum([operating.compareTotal ?? "0", investing.compareTotal ?? "0", financing.compareTotal ?? "0"])
    : null;

  const figure = (now: Decimal, then: Decimal | null | undefined): Figure => ({
    amount: toDbAmount(now),
    compare: then ? toDbAmount(then) : null,
  });
  return {
    from: opts.from,
    to: opts.to,
    compare: prior,
    netProfit: figure(current.netProfit, before?.netProfit),
    operating,
    investing,
    financing,
    netChange: figure(netChange, compareChange),
    openingCash: figure(current.openingCash, before?.openingCash),
    closingCash: figure(current.closingCash, before?.closingCash),
    cashAccounts: chart
      .filter((a) => cash.has(a.id))
      .map((a) => ({
        accountId: a.id,
        code: a.code,
        name: a.name,
        opening: toDbAmount(current.opening.get(a.id) ?? money(0)),
        closing: toDbAmount(current.closing.get(a.id) ?? money(0)),
      })),
    reconciles:
      current.openingCash.plus(netChange).eq(current.closingCash) &&
      (!before || before.openingCash.plus(compareChange!).eq(before.closingCash)),
  };
}
