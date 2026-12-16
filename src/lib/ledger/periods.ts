import { and, asc, eq, gte, lte } from "drizzle-orm";
import type { Executor } from "@/db";
import { companies, fiscalPeriods, type FiscalPeriod } from "@/db/schema";
import { isIsoDate, lastDayOfMonth } from "@/lib/dates";
import { writeAudit } from "./audit";
import { LedgerError } from "./errors";
import { runTx } from "./tx";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export async function listPeriods(db: Executor, companyId: number): Promise<FiscalPeriod[]> {
  return db
    .select()
    .from(fiscalPeriods)
    .where(eq(fiscalPeriods.companyId, companyId))
    .orderBy(asc(fiscalPeriods.startDate));
}

/**
 * Creates twelve monthly periods for a calendar year. A year before the books'
 * first year (bringing over old books, catching up) needs `beforeBooks`: the
 * page asks first, so a mistyped year doesn't open twelve months by accident.
 */
export async function createFiscalYear(
  db: Executor,
  companyId: number,
  year: number,
  opts: { beforeBooks?: boolean } = {},
): Promise<FiscalPeriod[]> {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) {
    throw new LedgerError("VALIDATION", "Enter a valid year.");
  }
  await runTx(db, async (tx) => {
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
    const [existing] = await tx
      .select({ id: fiscalPeriods.id })
      .from(fiscalPeriods)
      .where(
        and(
          eq(fiscalPeriods.companyId, companyId),
          lte(fiscalPeriods.startDate, `${year}-12-31`),
          gte(fiscalPeriods.endDate, `${year}-01-01`),
        ),
      )
      .limit(1);
    if (existing) throw new LedgerError("CONFLICT", `Fiscal year ${year} already exists.`);
    const [first] = await tx
      .select({ startDate: fiscalPeriods.startDate })
      .from(fiscalPeriods)
      .where(eq(fiscalPeriods.companyId, companyId))
      .orderBy(asc(fiscalPeriods.startDate))
      .limit(1);
    const firstYear = first ? Number(first.startDate.slice(0, 4)) : null;
    if (firstYear !== null && year < firstYear && !opts.beforeBooks) {
      throw new LedgerError(
        "VALIDATION",
        `${year} is before your books start (${firstYear}). Confirm to add it anyway.`,
      );
    }
    for (let m = 1; m <= 12; m++) {
      const startDate = `${year}-${String(m).padStart(2, "0")}-01`;
      const [{ id }] = await tx
        .insert(fiscalPeriods)
        .values({ companyId, name: `${MONTHS[m - 1]} ${year}`, startDate, endDate: lastDayOfMonth(year, m) })
        .$returningId();
      await writeAudit(tx, { companyId, entityType: "fiscal_period", entityId: id, action: "create" });
    }
  });
  return db
    .select()
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.companyId, companyId),
        gte(fiscalPeriods.startDate, `${year}-01-01`),
        lte(fiscalPeriods.endDate, `${year}-12-31`),
      ),
    )
    .orderBy(asc(fiscalPeriods.startDate));
}

/**
 * This year's periods that ended before the current month began and are
 * still open: the dashboard asks for them to be closed. Pure.
 */
export function openEarlierPeriods<P extends Pick<FiscalPeriod, "status" | "startDate" | "endDate">>(periods: P[], today: string): P[] {
  const yearStart = `${today.slice(0, 4)}-01-01`;
  const monthStart = `${today.slice(0, 7)}-01`;
  return periods.filter((p) => p.status === "open" && p.startDate >= yearStart && p.endDate < monthStart);
}

/** The period containing a date (periods never overlap). */
export async function findPeriodForDate(
  db: Executor,
  companyId: number,
  date: string,
): Promise<FiscalPeriod | undefined> {
  if (!isIsoDate(date)) throw new LedgerError("VALIDATION", `Invalid date: ${date}`);
  const [row] = await db
    .select()
    .from(fiscalPeriods)
    .where(
      and(
        eq(fiscalPeriods.companyId, companyId),
        lte(fiscalPeriods.startDate, date),
        gte(fiscalPeriods.endDate, date),
      ),
    );
  return row;
}

async function setPeriodStatus(db: Executor, companyId: number, periodId: number, status: "open" | "closed") {
  return runTx(db, async (tx) => {
    // Postings lock the company row too, so a period cannot close while an
    // entry dated inside it is being posted (and vice versa).
    await tx.select({ id: companies.id }).from(companies).where(eq(companies.id, companyId)).for("update");
    const [period] = await tx
      .select()
      .from(fiscalPeriods)
      .where(and(eq(fiscalPeriods.companyId, companyId), eq(fiscalPeriods.id, periodId)))
      .for("update");
    if (!period) throw new LedgerError("NOT_FOUND", `Fiscal period ${periodId} not found.`);
    if (period.status === status) return period;
    await tx
      .update(fiscalPeriods)
      .set({ status, closedAt: status === "closed" ? new Date() : null })
      .where(eq(fiscalPeriods.id, periodId));
    await writeAudit(tx, {
      companyId,
      entityType: "fiscal_period",
      entityId: periodId,
      action: status === "closed" ? "close" : "reopen",
    });
    return { ...period, status };
  });
}

export function closePeriod(db: Executor, companyId: number, periodId: number) {
  return setPeriodStatus(db, companyId, periodId, "closed");
}

export function reopenPeriod(db: Executor, companyId: number, periodId: number) {
  return setPeriodStatus(db, companyId, periodId, "open");
}
