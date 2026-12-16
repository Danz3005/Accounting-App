import { and, asc, eq, gte, inArray, lt, lte, sql, type SQL } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, journalEntries, journalLines, type AccountType } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { money, sum, toDbAmount } from "@/lib/money";
import { getAccount, normalBalance } from "./accounts";
import { LedgerError } from "./errors";

/** Only posted entries count towards balances and reports. */
const posted = eq(journalEntries.status, "posted");

function checkDate(label: string, d?: string) {
  if (d !== undefined && !isIsoDate(d)) throw new LedgerError("VALIDATION", `Invalid ${label} date.`);
}

/**
 * The accounts ticked *Counts as cash* (`accounts.is_cash`) and their combined
 * balance from posted entries on a date: the dashboard's cash figure, the same
 * accounts the cash flow statement explains.
 */
export async function cashOnHand(
  db: Executor,
  companyId: number,
  asOf: string,
): Promise<{ total: string; accounts: Array<{ id: number; code: string; name: string }> }> {
  checkDate("as-of", asOf);
  const cash = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.isCash, true)))
    .orderBy(asc(accounts.code));
  if (cash.length === 0) return { total: toDbAmount(money(0)), accounts: [] };
  const [row] = await db
    .select({ total: sql<string>`COALESCE(SUM(${journalLines.debit} - ${journalLines.credit}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and(
        eq(journalEntries.companyId, companyId),
        posted,
        lte(journalEntries.entryDate, asOf),
        inArray(
          journalLines.accountId,
          cash.map((a) => a.id),
        ),
      ),
    );
  return { total: toDbAmount(money(row?.total ?? 0)), accounts: cash };
}

export interface CashOutlook {
  /** Cash and bank today (cashOnHand). */
  cash: string;
  /** Still owed on invoices due by the end of the window, overdue ones included. */
  comingIn: string;
  /** Still owed on bills due by the end of the window, overdue ones included. */
  goingOut: string;
  /** cash + comingIn - goingOut. */
  expected: string;
}

/**
 * The dashboard's cash outlook: cash today, plus what customers should pay,
 * less what is due to suppliers. An estimate by due dates; it assumes every
 * document is settled on time and in full.
 */
export function cashOutlook(cash: string, comingIn: string, goingOut: string): CashOutlook {
  return {
    cash: toDbAmount(money(cash)),
    comingIn: toDbAmount(money(comingIn)),
    goingOut: toDbAmount(money(goingOut)),
    expected: toDbAmount(money(cash).plus(comingIn).minus(goingOut)),
  };
}

export interface AccountBalance {
  accountId: number;
  code: string;
  name: string;
  type: AccountType;
  /** The header account it sits under, if any. */
  parentId: number | null;
  totalDebit: string;
  totalCredit: string;
  /** Debits minus credits. Positive means a debit balance. */
  net: string;
  /** Balance in the account's normal direction (positive is normal). */
  balance: string;
}

/**
 * Posted totals per postable account of the company, up to asOf (inclusive).
 * With from, only entries dated from that day on count (activity for a range).
 */
export async function accountBalances(
  db: Executor,
  companyId: number,
  opts: { from?: string; asOf?: string } = {},
): Promise<AccountBalance[]> {
  checkDate("from", opts.from);
  checkDate("as-of", opts.asOf);
  const joinCond: SQL[] = [eq(journalEntries.id, journalLines.entryId), posted];
  if (opts.from) joinCond.push(gte(journalEntries.entryDate, opts.from));
  if (opts.asOf) joinCond.push(lte(journalEntries.entryDate, opts.asOf));

  const rows = await db
    .select({
      accountId: accounts.id,
      code: accounts.code,
      name: accounts.name,
      type: accounts.type,
      parentId: accounts.parentId,
      totalDebit: sql<string>`COALESCE(SUM(CASE WHEN ${journalEntries.id} IS NOT NULL THEN ${journalLines.debit} END), 0)`,
      totalCredit: sql<string>`COALESCE(SUM(CASE WHEN ${journalEntries.id} IS NOT NULL THEN ${journalLines.credit} END), 0)`,
    })
    .from(accounts)
    .leftJoin(journalLines, eq(journalLines.accountId, accounts.id))
    .leftJoin(journalEntries, and(...joinCond))
    .where(and(eq(accounts.companyId, companyId), eq(accounts.isPostable, true)))
    .groupBy(accounts.id)
    .orderBy(asc(accounts.code));

  return rows.map((r) => {
    const net = money(r.totalDebit).minus(r.totalCredit);
    return {
      ...r,
      totalDebit: toDbAmount(money(r.totalDebit)),
      totalCredit: toDbAmount(money(r.totalCredit)),
      net: toDbAmount(net),
      balance: toDbAmount(normalBalance(r.type) === "debit" ? net : net.neg()),
    };
  });
}

export interface TrialBalance {
  asOf: string | null;
  rows: Array<AccountBalance & { debitBalance: string; creditBalance: string }>;
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}

/**
 * Each account's net balance in the debit or credit column. In a correct
 * double-entry ledger both columns always total the same.
 */
export async function trialBalance(
  db: Executor,
  companyId: number,
  opts: { asOf?: string; includeZero?: boolean } = {},
): Promise<TrialBalance> {
  const balances = await accountBalances(db, companyId, opts);
  const rows = balances
    .filter((b) => opts.includeZero || !money(b.net).isZero())
    .map((b) => {
      const net = money(b.net);
      return {
        ...b,
        debitBalance: toDbAmount(net.gt(0) ? net : money(0)),
        creditBalance: toDbAmount(net.lt(0) ? net.neg() : money(0)),
      };
    });
  const totalDebit = sum(rows.map((r) => r.debitBalance));
  const totalCredit = sum(rows.map((r) => r.creditBalance));
  return {
    asOf: opts.asOf ?? null,
    rows,
    totalDebit: toDbAmount(totalDebit),
    totalCredit: toDbAmount(totalCredit),
    balanced: totalDebit.eq(totalCredit),
  };
}

export interface LedgerLine {
  lineId: number;
  entryId: number;
  entryNumber: number;
  entryDate: string;
  description: string;
  memo: string | null;
  debit: string;
  credit: string;
  /** Foreign-currency lines: the currency and the amount in it (debit and credit stay in base currency). */
  currency: string | null;
  foreignAmount: string | null;
  /** Running balance in the account's normal direction. */
  balance: string;
}

export interface GeneralLedger {
  account: { id: number; code: string; name: string; type: AccountType; normal: "debit" | "credit" };
  from: string | null;
  to: string | null;
  openingBalance: string;
  lines: LedgerLine[];
  totalDebit: string;
  totalCredit: string;
  closingBalance: string;
}

/** Every posted line of one account in a date range, with running balance. */
export async function generalLedger(
  db: Executor,
  companyId: number,
  accountId: number,
  opts: { from?: string; to?: string } = {},
): Promise<GeneralLedger> {
  checkDate("from", opts.from);
  checkDate("to", opts.to);
  const account = await getAccount(db, companyId, accountId);
  const normal = normalBalance(account.type);
  const sign = (debit: string, credit: string) =>
    normal === "debit" ? money(debit).minus(credit) : money(credit).minus(debit);

  let opening = money(0);
  if (opts.from) {
    const [o] = await db
      .select({
        debit: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)`,
        credit: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)`,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .where(and(eq(journalLines.accountId, accountId), posted, lt(journalEntries.entryDate, opts.from)));
    opening = sign(o.debit, o.credit);
  }

  const conds: SQL[] = [eq(journalLines.accountId, accountId), posted];
  if (opts.from) conds.push(gte(journalEntries.entryDate, opts.from));
  if (opts.to) conds.push(lte(journalEntries.entryDate, opts.to));
  const rows = await db
    .select({
      lineId: journalLines.id,
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      memo: journalLines.memo,
      debit: journalLines.debit,
      credit: journalLines.credit,
      currency: journalLines.currency,
      foreignAmount: journalLines.foreignAmount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(...conds))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNumber), asc(journalLines.lineNo));

  let running = opening;
  const lines: LedgerLine[] = rows.map((r) => {
    running = running.plus(sign(r.debit, r.credit));
    return { ...r, entryNumber: r.entryNumber ?? 0, balance: toDbAmount(running) };
  });

  return {
    account: { id: account.id, code: account.code, name: account.name, type: account.type, normal },
    from: opts.from ?? null,
    to: opts.to ?? null,
    openingBalance: toDbAmount(opening),
    lines,
    totalDebit: toDbAmount(sum(rows.map((r) => r.debit))),
    totalCredit: toDbAmount(sum(rows.map((r) => r.credit))),
    closingBalance: toDbAmount(running),
  };
}

/** Every line of every journal entry (drafts included, with their status), oldest first, for export. */
export async function listJournalLines(db: Executor, companyId: number, opts: { from?: string; to?: string } = {}) {
  checkDate("from", opts.from);
  checkDate("to", opts.to);
  const conds: SQL[] = [eq(journalEntries.companyId, companyId)];
  if (opts.from) conds.push(gte(journalEntries.entryDate, opts.from));
  if (opts.to) conds.push(lte(journalEntries.entryDate, opts.to));
  return db
    .select({
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      status: journalEntries.status,
      description: journalEntries.description,
      reference: journalEntries.reference,
      lineNo: journalLines.lineNo,
      accountCode: accounts.code,
      accountName: accounts.name,
      debit: journalLines.debit,
      credit: journalLines.credit,
      memo: journalLines.memo,
      currency: journalLines.currency,
      foreignAmount: journalLines.foreignAmount,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(and(...conds))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.id), asc(journalLines.lineNo));
}
