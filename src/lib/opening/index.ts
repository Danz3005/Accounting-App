import { and, asc, eq, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { bills, creditNotes, fiscalPeriods, invoices, openingBalances, supplierCredits } from "@/db/schema";
import { todayIso } from "@/lib/dates";

export * from "./rules";
export * from "./settings";
export * from "./balances";
export * from "./documents";

/**
 * The date to propose for the next opening figure: the one already in use
 * (the latest opening entry or document), else the first day of the earliest
 * open period, else today.
 */
export async function suggestedOpeningDate(db: Executor, companyId: number): Promise<string> {
  const latest = (table: typeof invoices | typeof creditNotes | typeof bills | typeof supplierCredits, column: string) =>
    sql<string | null>`(SELECT MAX(${sql.raw(column)}) FROM ${table} WHERE ${table.companyId} = ${companyId} AND ${table.isOpening} AND ${table.status} <> 'void')`;
  const [used] = await db
    .select({
      entry: sql<string | null>`(SELECT MAX(${openingBalances.openingDate}) FROM ${openingBalances} WHERE ${openingBalances.companyId} = ${companyId} AND ${openingBalances.status} = 'posted')`,
      invoice: latest(invoices, "issue_date"),
      creditNote: latest(creditNotes, "issue_date"),
      bill: latest(bills, "bill_date"),
      supplierCredit: latest(supplierCredits, "credit_date"),
    })
    .from(sql`DUAL`);
  const dates = Object.values(used ?? {}).filter((d): d is string => Boolean(d)).map((d) => String(d).slice(0, 10));
  if (dates.length > 0) return dates.sort().at(-1)!;
  const [period] = await db
    .select({ startDate: fiscalPeriods.startDate })
    .from(fiscalPeriods)
    .where(and(eq(fiscalPeriods.companyId, companyId), eq(fiscalPeriods.status, "open")))
    .orderBy(asc(fiscalPeriods.startDate))
    .limit(1);
  return period?.startDate ?? todayIso();
}
