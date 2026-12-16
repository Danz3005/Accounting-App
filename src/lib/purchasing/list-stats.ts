import { and, eq, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { supplierCredits, supplierPayments, supplierRefunds } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { flowColumns, readFlow, yearColumns, type Flow } from "@/lib/flow-stats";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import {
  supplierCreditUnusedBaseSql,
  supplierCreditUnusedSql,
  supplierPaymentUnusedBaseSql,
  supplierPaymentUnusedSql,
} from "./settled";

// The figures in the boxes at the top of the supplier tabs of Payments (Made), Refunds (Received) and
// Credit notes (Supplier): the mirror of src/lib/invoicing/list-stats.ts. Read-only, in base currency.

function assertToday(today: string) {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Enter a valid date.");
}

export interface SupplierPaymentStats {
  /** Posted payments made in the last 30 days (and the 30 days before). */
  paid: Flow;
  /** Money on posted supplier payments not yet applied to bills or refunded. */
  unapplied: string;
  unappliedCount: number;
}

/** Payments made to suppliers. Void payments don't count. */
export async function supplierPaymentStats(db: Executor, companyId: number, today: string): Promise<SupplierPaymentStats> {
  assertToday(today);
  const posted = sql`${supplierPayments.status} = 'posted'`;
  const [row] = await db
    .select({
      ...flowColumns(supplierPayments.paymentDate, supplierPayments.baseAmount, posted, today),
      unapplied: sql<string>`COALESCE(SUM(CASE WHEN ${posted} THEN ${supplierPaymentUnusedBaseSql} END), 0)`,
      unappliedCount: sql<string>`COALESCE(SUM(${posted} AND ${supplierPaymentUnusedSql} > 0), 0)`,
    })
    .from(supplierPayments)
    .where(eq(supplierPayments.companyId, companyId));
  return {
    paid: readFlow(row),
    unapplied: toDbAmount(money(row.unapplied)),
    unappliedCount: Number(row.unappliedCount),
  };
}

export interface SupplierCreditStats {
  /** Supplier credit notes posted in the last 30 days (and the 30 days before). Opening ones don't count. */
  credited: Flow;
  /** Credit left on posted supplier credit notes (opening ones too): not applied to bills or refunded. */
  unused: string;
  unusedCount: number;
  drafts: number;
}

/** Credit notes received from suppliers. Void ones don't count. */
export async function supplierCreditStats(db: Executor, companyId: number, today: string): Promise<SupplierCreditStats> {
  assertToday(today);
  const posted = sql`${supplierCredits.status} = 'posted'`;
  const [row] = await db
    .select({
      // Opening credit notes were brought over from another system, not credited in the period.
      ...flowColumns(supplierCredits.creditDate, supplierCredits.baseTotal, sql`${posted} AND NOT ${supplierCredits.isOpening}`, today),
      unused: sql<string>`COALESCE(SUM(CASE WHEN ${posted} THEN ${supplierCreditUnusedBaseSql} END), 0)`,
      unusedCount: sql<string>`COALESCE(SUM(${posted} AND ${supplierCreditUnusedSql} > 0), 0)`,
      drafts: sql<string>`COALESCE(SUM(${supplierCredits.status} = 'draft'), 0)`,
    })
    .from(supplierCredits)
    .where(eq(supplierCredits.companyId, companyId));
  return {
    credited: readFlow(row),
    unused: toDbAmount(money(row.unused)),
    unusedCount: Number(row.unusedCount),
    drafts: Number(row.drafts),
  };
}

export interface SupplierRefundStats {
  /** Posted refunds received from suppliers in the last 30 days (and the 30 days before). */
  received: Flow;
  /** Posted refunds this calendar year, up to today. */
  thisYear: string;
  thisYearCount: number;
  /**
   * Supplier credit the company holds that suppliers could pay back: unused credit on posted supplier
   * payments and supplier credit notes (the same figure as aged payables' credit on today).
   */
  creditHeld: string;
}

/** Money suppliers paid back. Void refunds don't count. */
export async function supplierRefundStats(db: Executor, companyId: number, today: string): Promise<SupplierRefundStats> {
  assertToday(today);
  const posted = sql`${supplierRefunds.status} = 'posted'`;
  const [[row], [payments], [credits]] = await Promise.all([
    db
      .select({
        ...flowColumns(supplierRefunds.refundDate, supplierRefunds.baseAmount, posted, today),
        ...yearColumns(supplierRefunds.refundDate, supplierRefunds.baseAmount, posted, today),
      })
      .from(supplierRefunds)
      .where(eq(supplierRefunds.companyId, companyId)),
    db
      .select({ unused: sql<string>`COALESCE(SUM(${supplierPaymentUnusedBaseSql}), 0)` })
      .from(supplierPayments)
      .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.status, "posted"))),
    db
      .select({ unused: sql<string>`COALESCE(SUM(${supplierCreditUnusedBaseSql}), 0)` })
      .from(supplierCredits)
      .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.status, "posted"))),
  ]);
  return {
    received: readFlow(row),
    thisYear: toDbAmount(money(row.yearTotal)),
    thisYearCount: Number(row.yearCount),
    creditHeld: toDbAmount(money(payments.unused).plus(credits.unused)),
  };
}
