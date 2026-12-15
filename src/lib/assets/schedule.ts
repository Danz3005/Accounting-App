import { and, asc, eq, isNull, lte } from "drizzle-orm";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { accounts, assetClasses, companies, depreciationRunLines, depreciationRuns, fixedAssets } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { LedgerError } from "@/lib/ledger/errors";
import { accountBalances } from "@/lib/ledger/reports";
import { money, sum, toDbAmount } from "@/lib/money";

// The fixed asset schedule: per class, what the assets were worth at the
// start of a year, what was added, depreciated and disposed of, and what they
// are worth at the end. It is rebuilt from the register as of the dates (a
// void run counts nowhere: it is reversed on its own date), and its closing
// cost and accumulated depreciation are compared with the ledger accounts.

export interface AssetScheduleRow {
  classId: number;
  className: string;
  rate: string;
  /** Net book value on 1 January. */
  opening: string;
  /** Assets bought in the year, at cost less any depreciation brought over with them. */
  additions: string;
  depreciation: string;
  /** Net book value of the assets disposed of in the year, when they left. */
  disposals: string;
  /** opening + additions - depreciation - disposals. */
  closing: string;
  closingCost: string;
  closingAccumulated: string;
}

export interface LedgerCheckRow {
  accountId: number;
  code: string;
  name: string;
  kind: "cost" | "accumulated";
  register: string;
  ledger: string;
  difference: string;
}

export interface AssetSchedule {
  year: number;
  from: string;
  to: string;
  rows: AssetScheduleRow[];
  totals: Omit<AssetScheduleRow, "classId" | "className" | "rate">;
  /** Closing cost and accumulated depreciation against the ledger accounts on the last day. */
  check: LedgerCheckRow[];
  reconciles: boolean;
}

interface RegisterAsset {
  id: number;
  classId: number;
  acquiredDate: string;
  disposedDate: string | null;
  cost: string;
  openingAccumulated: string;
}

/** Assets, and the posted depreciation on them up to a date. */
async function registerAsOf(db: Executor, companyId: number, asOf: string) {
  const [assets, lines] = await Promise.all([
    db
      .select({
        id: fixedAssets.id,
        classId: fixedAssets.classId,
        acquiredDate: fixedAssets.acquiredDate,
        disposedDate: fixedAssets.disposedDate,
        cost: fixedAssets.cost,
        openingAccumulated: fixedAssets.openingAccumulated,
      })
      .from(fixedAssets)
      .where(and(eq(fixedAssets.companyId, companyId), lte(fixedAssets.acquiredDate, asOf))),
    db
      .select({ assetId: depreciationRunLines.assetId, runDate: depreciationRuns.runDate, amount: depreciationRunLines.amount })
      .from(depreciationRunLines)
      .innerJoin(depreciationRuns, eq(depreciationRuns.id, depreciationRunLines.runId))
      .where(and(eq(depreciationRuns.companyId, companyId), eq(depreciationRuns.status, "posted"), lte(depreciationRuns.runDate, asOf))),
  ]);
  return { assets: assets as RegisterAsset[], lines };
}

const add = (map: Map<number, Decimal>, key: number, amount: Decimal | string) =>
  map.set(key, (map.get(key) ?? money(0)).plus(amount));

/** The schedule of one calendar year, with its check against the ledger on 31 December. */
export async function assetSchedule(db: Executor, companyId: number, opts: { year: number }): Promise<AssetSchedule> {
  if (!Number.isInteger(opts.year) || opts.year < 1900 || opts.year > 9999) {
    throw new LedgerError("VALIDATION", "Enter a valid year.");
  }
  const from = `${opts.year}-01-01`;
  const to = `${opts.year}-12-31`;
  const [{ assets, lines }, classes] = await Promise.all([
    registerAsOf(db, companyId, to),
    db
      .select({
        id: assetClasses.id,
        name: assetClasses.name,
        rate: assetClasses.rate,
        assetAccountId: assetClasses.assetAccountId,
        accumulatedAccountId: assetClasses.accumulatedAccountId,
      })
      .from(assetClasses)
      .where(eq(assetClasses.companyId, companyId))
      .orderBy(asc(assetClasses.name)),
  ]);

  // Depreciation per asset: before the year, and in it.
  const before = new Map<number, Decimal>();
  const during = new Map<number, Decimal>();
  for (const l of lines) add(l.runDate < from ? before : during, l.assetId, l.amount);
  const of = (map: Map<number, Decimal>, id: number) => map.get(id) ?? money(0);

  const opening = new Map<number, Decimal>();
  const additions = new Map<number, Decimal>();
  const depreciation = new Map<number, Decimal>();
  const disposals = new Map<number, Decimal>();
  const closingCost = new Map<number, Decimal>();
  const closingAccumulated = new Map<number, Decimal>();
  for (const a of assets) {
    // Gone before the year started: not in it at all.
    if (a.disposedDate && a.disposedDate < from) continue;
    const startValue = money(a.cost).minus(a.openingAccumulated);
    if (a.acquiredDate < from) add(opening, a.classId, startValue.minus(of(before, a.id)));
    else add(additions, a.classId, startValue);
    add(depreciation, a.classId, of(during, a.id));
    const accumulated = money(a.openingAccumulated).plus(of(before, a.id)).plus(of(during, a.id));
    if (a.disposedDate && a.disposedDate <= to) {
      add(disposals, a.classId, money(a.cost).minus(accumulated));
    } else {
      add(closingCost, a.classId, a.cost);
      add(closingAccumulated, a.classId, accumulated);
    }
  }

  const rows: AssetScheduleRow[] = classes
    .map((c) => {
      const closing = of(opening, c.id).plus(of(additions, c.id)).minus(of(depreciation, c.id)).minus(of(disposals, c.id));
      return {
        classId: c.id,
        className: c.name,
        rate: c.rate,
        opening: toDbAmount(of(opening, c.id)),
        additions: toDbAmount(of(additions, c.id)),
        depreciation: toDbAmount(of(depreciation, c.id)),
        disposals: toDbAmount(of(disposals, c.id)),
        closing: toDbAmount(closing),
        closingCost: toDbAmount(of(closingCost, c.id)),
        closingAccumulated: toDbAmount(of(closingAccumulated, c.id)),
      };
    })
    // A class with nothing in the year is left out.
    .filter((r) => [r.opening, r.additions, r.depreciation, r.disposals, r.closingCost].some((v) => !money(v).isZero()));
  const total = (key: keyof AssetSchedule["totals"]) => toDbAmount(sum(rows.map((r) => r[key])));

  const { check, reconciles } = await ledgerCheck(db, companyId, to, classes, closingCost, closingAccumulated);

  return {
    year: opts.year,
    from,
    to,
    rows,
    totals: {
      opening: total("opening"),
      additions: total("additions"),
      depreciation: total("depreciation"),
      disposals: total("disposals"),
      closing: total("closing"),
      closingCost: total("closingCost"),
      closingAccumulated: total("closingAccumulated"),
    },
    check,
    reconciles,
  };
}

/**
 * Compares the register with the ledger on a date. Classes may share
 * accounts, so it is per account: cost is a debit balance, accumulated
 * depreciation a credit balance on an asset account.
 */
async function ledgerCheck(
  db: Executor,
  companyId: number,
  asOf: string,
  classes: Array<{ id: number; assetAccountId: number; accumulatedAccountId: number }>,
  costByClass: Map<number, Decimal>,
  accumulatedByClass: Map<number, Decimal>,
) {
  const cost = new Map<number, Decimal>();
  const accumulated = new Map<number, Decimal>();
  for (const c of classes) {
    add(cost, c.assetAccountId, costByClass.get(c.id) ?? money(0));
    add(accumulated, c.accumulatedAccountId, accumulatedByClass.get(c.id) ?? money(0));
  }
  const balances = new Map((await accountBalances(db, companyId, { asOf })).map((b) => [b.accountId, b]));
  const check: LedgerCheckRow[] = [];
  for (const [kind, register] of [["cost", cost], ["accumulated", accumulated]] as const) {
    for (const [accountId, value] of register) {
      const b = balances.get(accountId);
      if (!b) continue;
      const ledger = kind === "cost" ? money(b.net) : money(b.net).neg();
      check.push({
        accountId,
        code: b.code,
        name: b.name,
        kind,
        register: toDbAmount(value),
        ledger: toDbAmount(ledger),
        difference: toDbAmount(ledger.minus(value)),
      });
    }
  }
  check.sort((a, b) => a.code.localeCompare(b.code) || a.kind.localeCompare(b.kind));
  return { check, reconciles: check.every((c) => money(c.difference).isZero()) };
}

/**
 * The register against the ledger on a date, for the register page and the
 * dashboard: per account, what the register holds and what the ledger says.
 */
export async function registerCheck(db: Executor, companyId: number, asOf: string) {
  if (!isIsoDate(asOf)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const [{ assets, lines }, classes] = await Promise.all([
    registerAsOf(db, companyId, asOf),
    db
      .select({ id: assetClasses.id, assetAccountId: assetClasses.assetAccountId, accumulatedAccountId: assetClasses.accumulatedAccountId })
      .from(assetClasses)
      .where(eq(assetClasses.companyId, companyId)),
  ]);
  const charged = new Map<number, Decimal>();
  for (const l of lines) add(charged, l.assetId, l.amount);
  const cost = new Map<number, Decimal>();
  const accumulated = new Map<number, Decimal>();
  for (const a of assets) {
    if (a.disposedDate && a.disposedDate <= asOf) continue;
    add(cost, a.classId, a.cost);
    add(accumulated, a.classId, money(a.openingAccumulated).plus(charged.get(a.id) ?? money(0)));
  }
  return { asOf, ...(await ledgerCheck(db, companyId, asOf, classes, cost, accumulated)) };
}

/** The accounts a class may use, for the class form: postable, active, non-control, in the base currency, not Accounts Receivable. */
export async function assetClassAccounts(db: Executor, companyId: number) {
  const [[company], rows] = await Promise.all([
    db.select({ receivableAccountId: companies.receivableAccountId }).from(companies).where(eq(companies.id, companyId)),
    db
      .select({ id: accounts.id, code: accounts.code, name: accounts.name, type: accounts.type })
      .from(accounts)
      .where(
        and(
          eq(accounts.companyId, companyId),
          eq(accounts.isPostable, true),
          eq(accounts.isActive, true),
          eq(accounts.isControl, false),
          isNull(accounts.currency),
        ),
      )
      .orderBy(asc(accounts.code)),
  ]);
  return {
    assets: rows.filter((r) => r.type === "asset" && r.id !== company?.receivableAccountId),
    expenses: rows.filter((r) => r.type === "expense"),
  };
}
