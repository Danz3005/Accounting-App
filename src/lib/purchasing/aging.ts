import { and, asc, eq, isNotNull, lte, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { bills, companies, journalEntries, suppliers } from "@/db/schema";
import { addDays, isIsoDate } from "@/lib/dates";
import { openItemsRevaluation } from "@/lib/currency/revaluation";
import { accountNet } from "@/lib/inventory/module";
import { AGING_BUCKETS, agingBucket, dueBy, type AgingBucket } from "@/lib/invoicing/aging";
import { LedgerError } from "@/lib/ledger/errors";
import { money, sum, toDbAmount } from "@/lib/money";
import { formatBillNumber } from "./bills";

// Aged payables: what the company owed each supplier on a given date, by how
// far past due. Rebuilt from history like aged receivables: bills voided
// later still count, payments and credit notes made, applied or voided later
// do not. Supplier credit not yet used on the date (unapplied payments and
// credit notes) is taken off what is owed. The total must equal the Accounts
// Payable balance on that date.
//
// The company-wide report is in base currency: foreign bills count at the
// value they were booked at, and a revaluation shows as its own line on the
// one day it sits in the ledger. For one supplier the report is in that
// supplier's currency.

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const emptyBuckets = (): Record<AgingBucket, Decimal> =>
  Object.fromEntries(AGING_BUCKETS.map((b) => [b, money(0)])) as Record<AgingBucket, Decimal>;
const toStrings = (b: Record<AgingBucket, Decimal>) =>
  Object.fromEntries(AGING_BUCKETS.map((k) => [k, toDbAmount(b[k])])) as Record<AgingBucket, string>;

export interface AgedBill {
  id: number;
  label: string;
  supplierReference: string | null;
  billDate: string;
  dueDate: string;
  total: string;
  paid: string;
  balance: string;
  daysPastDue: number;
  bucket: AgingBucket;
  /** A foreign bill: its currency and the balance in it (the figures above are then in base currency). */
  currency: string | null;
  foreignBalance: string | null;
}

export interface AgedSupplier {
  supplierId: number;
  name: string;
  buckets: Record<AgingBucket, string>;
  /** Supplier credit not yet used on the date (unapplied payments and credit notes). */
  credit: string;
  /** What is owed, net of the credit. */
  total: string;
  bills: AgedBill[];
}

export interface AgedPayables {
  asOf: string;
  suppliers: AgedSupplier[];
  totals: Record<AgingBucket, string>;
  /** Unused supplier credit on the date, all suppliers. */
  credit: string;
  /** Unrealised exchange difference in payables on the date (more owed is positive). Zero unless a revaluation is dated asOf. */
  revaluation: string;
  total: string;
  /** The currency of the figures: null = the base currency, else the one supplier's currency. */
  currency: string | null;
  /** Accounts Payable in the ledger on the same date (credit balance). */
  ledgerBalance: string;
  difference: string;
  matches: boolean;
}

export async function agedPayables(
  db: Executor,
  companyId: number,
  opts: { asOf: string; supplierId?: number },
): Promise<AgedPayables> {
  const { asOf } = opts;
  if (!isIsoDate(asOf)) throw new LedgerError("VALIDATION", "Enter a valid as-of date.");

  // One supplier: in their own currency. Everyone: in base currency at booked values.
  let ownCurrency: string | null = null;
  if (opts.supplierId) {
    const [s] = await db
      .select({ currency: suppliers.currency })
      .from(suppliers)
      .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, opts.supplierId)));
    ownCurrency = s?.currency ?? null;
  }
  const inBase = !opts.supplierId;

  // Paid or credited on or before asOf by payments and credit notes that were
  // not voided by then (`col`: in the bill's currency, or the booked base value settled).
  const paidAsOfSql = (col: "amount" | "base_amount") => sql<string>`(COALESCE((
    SELECT SUM(spa.${sql.raw(col)}) FROM supplier_payment_allocations spa
    JOIN supplier_payments sp ON sp.id = spa.payment_id
    LEFT JOIN journal_entries pv ON pv.id = sp.void_entry_id
    WHERE spa.bill_id = bills.id AND spa.applied_date <= ${asOf}
      AND (sp.void_entry_id IS NULL OR pv.entry_date > ${asOf})), 0) + COALESCE((
    SELECT SUM(sca.${sql.raw(col)}) FROM supplier_credit_allocations sca
    JOIN supplier_credits sc ON sc.id = sca.credit_id
    LEFT JOIN journal_entries cv ON cv.id = sc.void_entry_id
    WHERE sca.bill_id = bills.id AND sca.applied_date <= ${asOf}
      AND (sc.void_entry_id IS NULL OR cv.entry_date > ${asOf})), 0))`;
  const voidEntry = alias(journalEntries, "void_entry");

  const conds: SQL[] = [
    eq(bills.companyId, companyId),
    isNotNull(bills.billNumber), // posted at some point (drafts have none)
    lte(bills.billDate, asOf),
    sql`(${bills.voidEntryId} IS NULL OR ${voidEntry.entryDate} > ${asOf})`,
  ];
  if (opts.supplierId) conds.push(eq(bills.supplierId, opts.supplierId));

  const [rows, [company]] = await Promise.all([
    db
      .select({
        id: bills.id,
        billNumber: bills.billNumber,
        supplierReference: bills.supplierReference,
        supplierId: bills.supplierId,
        supplierName: suppliers.name,
        billDate: bills.billDate,
        dueDate: bills.dueDate,
        total: bills.total,
        paid: paidAsOfSql("amount"),
        currency: bills.currency,
        baseTotal: bills.baseTotal,
        paidBase: paidAsOfSql("base_amount"),
      })
      .from(bills)
      .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
      .leftJoin(voidEntry, eq(voidEntry.id, bills.voidEntryId))
      .where(and(...conds))
      .orderBy(asc(suppliers.name), asc(bills.dueDate), asc(bills.billNumber)),
    db.select({ ap: companies.payableAccountId }).from(companies).where(eq(companies.id, companyId)),
  ]);

  const credits = await creditAsOf(db, companyId, asOf, inBase, opts.supplierId);
  type Row = { name: string; buckets: Record<AgingBucket, Decimal>; credit: Decimal; bills: AgedBill[] };
  const bySupplier = new Map<number, Row>();
  const supplierRow = (id: number, name: string) => {
    let s = bySupplier.get(id);
    if (!s) {
      s = { name, buckets: emptyBuckets(), credit: money(0), bills: [] };
      bySupplier.set(id, s);
    }
    return s;
  };
  const totals = emptyBuckets();
  for (const r of rows) {
    const ownBalance = money(r.total).minus(r.paid);
    if (ownBalance.lte(0)) continue;
    const balance = inBase ? money(r.baseTotal).minus(r.paidBase) : ownBalance;
    const daysPastDue = daysBetween(r.dueDate, asOf);
    const bucket = agingBucket(daysPastDue);
    const s = supplierRow(r.supplierId, r.supplierName);
    s.buckets[bucket] = s.buckets[bucket].plus(balance);
    totals[bucket] = totals[bucket].plus(balance);
    s.bills.push({
      id: r.id,
      label: formatBillNumber(r.billNumber),
      supplierReference: r.supplierReference,
      billDate: r.billDate,
      dueDate: r.dueDate,
      total: toDbAmount(money(inBase ? r.baseTotal : r.total)),
      paid: toDbAmount(money(inBase ? r.paidBase : r.paid)),
      balance: toDbAmount(balance),
      daysPastDue: Math.max(0, daysPastDue),
      bucket,
      currency: inBase ? r.currency : null,
      foreignBalance: inBase && r.currency ? toDbAmount(ownBalance) : null,
    });
  }

  let creditTotal = money(0);
  for (const cr of credits) {
    if (!cr.credit.gt(0)) continue;
    supplierRow(cr.supplierId, cr.name).credit = cr.credit;
    creditTotal = creditTotal.plus(cr.credit);
  }
  // A revaluation sits in payables for one day; the documents never change for it. A liability: credits minus debits.
  const revaluation =
    company?.ap && inBase ? (await openItemsRevaluation(db, companyId, company.ap, asOf)).neg() : money(0);
  const total = sum(AGING_BUCKETS.map((b) => totals[b]))
    .minus(creditTotal)
    .plus(revaluation);
  // The ledger check only makes sense for the whole company. AP is a liability: credits minus debits.
  const ledger =
    company?.ap && !opts.supplierId ? money(await accountNet(db, companyId, company.ap, asOf)).neg() : total;
  return {
    asOf,
    suppliers: [...bySupplier.entries()]
      .sort((a, b) => a[1].name.localeCompare(b[1].name))
      .map(([supplierId, s]) => ({
        supplierId,
        name: s.name,
        buckets: toStrings(s.buckets),
        credit: toDbAmount(s.credit),
        total: toDbAmount(sum(AGING_BUCKETS.map((b) => s.buckets[b])).minus(s.credit)),
        bills: s.bills,
      })),
    totals: toStrings(totals),
    credit: toDbAmount(creditTotal),
    revaluation: toDbAmount(revaluation),
    total: toDbAmount(total),
    currency: ownCurrency,
    ledgerBalance: toDbAmount(ledger),
    difference: toDbAmount(ledger.minus(total)),
    matches: ledger.eq(total),
  };
}

/** What was owed on bills on the aging date (the bill list's figures as of that date), for the stat cards. */
export function owedOnBills(ap: AgedPayables) {
  const open = ap.suppliers.flatMap((s) => s.bills);
  return {
    outstanding: toDbAmount(sum(AGING_BUCKETS.map((b) => ap.totals[b]))),
    outstandingCount: open.length,
    overdue: toDbAmount(sum(AGING_BUCKETS.filter((b) => b !== "current").map((b) => ap.totals[b]))),
    overdueCount: open.filter((b) => b.daysPastDue > 0).length,
  };
}

/**
 * Bills to pay soon, from aged payables on `today`: overdue, due from today to
 * 7 days from today, and due 8 to `aheadDays` days from today (30 unless the
 * dashboard's period says otherwise). Each window has a count, what is still
 * owed (base currency) and, for the coming ones, the bill list's `due` filter
 * that shows the same bills.
 */
export function billsDueSoon(ap: AgedPayables, today: string, aheadDays = 30) {
  const open = ap.suppliers.flatMap((s) => s.bills);
  const between = (fromDays: number, toDays: number) => {
    const from = addDays(today, fromDays);
    return { ...dueBy(open.filter((b) => b.dueDate >= from), addDays(today, toDays)), due: `${fromDays}-${toDays}` };
  };
  return {
    overdue: dueBy(open, addDays(today, -1)),
    nextWeek: between(0, 7),
    later: between(8, Math.max(8, aheadDays)),
  };
}

/**
 * Unused supplier credit per supplier on a date: payments and credit notes
 * dated on or before it and not voided by then, minus what had been applied
 * and refunded (by refunds not voided by then) on or before it.
 */
async function creditAsOf(db: Executor, companyId: number, asOf: string, inBase: boolean, supplierId?: number) {
  const bySupplier = supplierId ? sql`AND x.supplier_id = ${supplierId}` : sql``;
  // In base currency: what the credit is carried at (the source side of each allocation and refund).
  const amount = sql.raw(inBase ? "x.base_amount" : "x.amount");
  const noteTotal = sql.raw(inBase ? "x.base_total" : "x.total");
  const used = sql.raw(inBase ? "source_base_amount" : "amount");
  const refundedAsOf = (col: "payment_id" | "credit_id") => sql`COALESCE((
      SELECT SUM(r.${used}) FROM supplier_refunds r
      LEFT JOIN journal_entries rv ON rv.id = r.void_entry_id
      WHERE r.${sql.raw(col)} = x.id AND r.refund_date <= ${asOf}
        AND (r.void_entry_id IS NULL OR rv.entry_date > ${asOf})), 0)`;
  const [payments] = (await db.execute(sql`
    SELECT x.supplier_id AS supplierId, s.name AS name, SUM(${amount} - COALESCE((
        SELECT SUM(spa.${used}) FROM supplier_payment_allocations spa
        WHERE spa.payment_id = x.id AND spa.applied_date <= ${asOf}), 0) - ${refundedAsOf("payment_id")}) AS credit
      FROM supplier_payments x
      JOIN suppliers s ON s.id = x.supplier_id
      LEFT JOIN journal_entries xv ON xv.id = x.void_entry_id
     WHERE x.company_id = ${companyId} AND x.payment_date <= ${asOf}
       AND (x.void_entry_id IS NULL OR xv.entry_date > ${asOf}) ${bySupplier}
     GROUP BY x.supplier_id, s.name`)) as unknown as [Array<{ supplierId: number; name: string; credit: string }>];
  const [notes] = (await db.execute(sql`
    SELECT x.supplier_id AS supplierId, s.name AS name, SUM(${noteTotal} - COALESCE((
        SELECT SUM(sca.${used}) FROM supplier_credit_allocations sca
        WHERE sca.credit_id = x.id AND sca.applied_date <= ${asOf}), 0) - ${refundedAsOf("credit_id")}) AS credit
      FROM supplier_credits x
      JOIN suppliers s ON s.id = x.supplier_id
      LEFT JOIN journal_entries xv ON xv.id = x.void_entry_id
     WHERE x.company_id = ${companyId} AND x.credit_number IS NOT NULL AND x.credit_date <= ${asOf}
       AND (x.void_entry_id IS NULL OR xv.entry_date > ${asOf}) ${bySupplier}
     GROUP BY x.supplier_id, s.name`)) as unknown as [Array<{ supplierId: number; name: string; credit: string }>];
  const out = new Map<number, { supplierId: number; name: string; credit: Decimal }>();
  for (const r of [...payments, ...notes]) {
    const id = Number(r.supplierId);
    const prev = out.get(id);
    out.set(id, { supplierId: id, name: r.name, credit: (prev?.credit ?? money(0)).plus(r.credit ?? 0) });
  }
  return [...out.values()];
}
