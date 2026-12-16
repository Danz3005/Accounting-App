import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { creditNotes, customerPayments, customerRefunds, invoices } from "@/db/schema";
import { addDays, isIsoDate } from "@/lib/dates";
import { flowColumns, readFlow, yearColumns, type Flow } from "@/lib/flow-stats";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import { TREND_DAYS } from "@/lib/trend";
import { runDate, type RecurringSummary } from "./recurring";
import { creditNoteUnusedBaseSql, creditNoteUnusedSql, paymentUnusedBaseSql, paymentUnusedSql } from "./settled";

// The figures in the boxes at the top of the Payments, Refunds, Credit notes and Recurring invoices
// lists. Read-only; amounts in base currency (foreign documents at their booked value) so they add up.

function assertToday(today: string) {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Enter a valid date.");
}

export interface PaymentStats {
  /** Posted payments received in the last 30 days (and the 30 days before). */
  received: Flow;
  /** Money on posted payments not yet applied to invoices or refunded. */
  unapplied: string;
  /** Posted payments with money left on them. */
  unappliedCount: number;
}

/** Payments received from customers. Void payments don't count. */
export async function paymentStats(db: Executor, companyId: number, today: string): Promise<PaymentStats> {
  assertToday(today);
  const posted = sql`${customerPayments.status} = 'posted'`;
  const [row] = await db
    .select({
      ...flowColumns(customerPayments.paymentDate, customerPayments.baseAmount, posted, today),
      unapplied: sql<string>`COALESCE(SUM(CASE WHEN ${posted} THEN ${paymentUnusedBaseSql} END), 0)`,
      unappliedCount: sql<string>`COALESCE(SUM(${posted} AND ${paymentUnusedSql} > 0), 0)`,
    })
    .from(customerPayments)
    .where(eq(customerPayments.companyId, companyId));
  return {
    received: readFlow(row),
    unapplied: toDbAmount(money(row.unapplied)),
    unappliedCount: Number(row.unappliedCount),
  };
}

export interface CreditNoteStats {
  /** Credit notes issued in the last 30 days (and the 30 days before). Opening credit notes don't count. */
  credited: Flow;
  /** Credit left on issued credit notes (opening ones too): not applied to invoices or refunded. */
  unused: string;
  /** Issued credit notes with credit left. */
  unusedCount: number;
  drafts: number;
}

/** Credit notes given to customers. Void ones don't count. */
export async function creditNoteStats(db: Executor, companyId: number, today: string): Promise<CreditNoteStats> {
  assertToday(today);
  const issued = sql`${creditNotes.status} = 'issued'`;
  const [row] = await db
    .select({
      // Opening credit notes were brought over from another system, not credited in the period.
      ...flowColumns(creditNotes.issueDate, creditNotes.baseTotal, sql`${issued} AND NOT ${creditNotes.isOpening}`, today),
      unused: sql<string>`COALESCE(SUM(CASE WHEN ${issued} THEN ${creditNoteUnusedBaseSql} END), 0)`,
      unusedCount: sql<string>`COALESCE(SUM(${issued} AND ${creditNoteUnusedSql} > 0), 0)`,
      drafts: sql<string>`COALESCE(SUM(${creditNotes.status} = 'draft'), 0)`,
    })
    .from(creditNotes)
    .where(eq(creditNotes.companyId, companyId));
  return {
    credited: readFlow(row),
    unused: toDbAmount(money(row.unused)),
    unusedCount: Number(row.unusedCount),
    drafts: Number(row.drafts),
  };
}

export interface RefundStats {
  /** Posted refunds paid in the last 30 days (and the 30 days before). */
  refunded: Flow;
  /** Posted refunds this calendar year, up to today. */
  thisYear: string;
  thisYearCount: number;
  /**
   * Credit customers hold that could be refunded: unused credit on posted payments and issued credit
   * notes (the same figure as aged receivables' credit on today).
   */
  creditHeld: string;
}

/** Credit paid back to customers. Void refunds don't count. */
export async function refundStats(db: Executor, companyId: number, today: string): Promise<RefundStats> {
  assertToday(today);
  const posted = sql`${customerRefunds.status} = 'posted'`;
  const [[row], [payments], [credits]] = await Promise.all([
    db
      .select({
        ...flowColumns(customerRefunds.refundDate, customerRefunds.baseAmount, posted, today),
        ...yearColumns(customerRefunds.refundDate, customerRefunds.baseAmount, posted, today),
      })
      .from(customerRefunds)
      .where(eq(customerRefunds.companyId, companyId)),
    db
      .select({ unused: sql<string>`COALESCE(SUM(${paymentUnusedBaseSql}), 0)` })
      .from(customerPayments)
      .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.status, "posted"))),
    db
      .select({ unused: sql<string>`COALESCE(SUM(${creditNoteUnusedBaseSql}), 0)` })
      .from(creditNotes)
      .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.status, "issued"))),
  ]);
  return {
    refunded: readFlow(row),
    thisYear: toDbAmount(money(row.yearTotal)),
    thisYearCount: Number(row.yearCount),
    creditHeld: toDbAmount(money(payments.unused).plus(credits.unused)),
  };
}

export interface RecurringStats {
  active: number;
  paused: number;
  finished: number;
  /** Active schedules with a run on or before today: Create due invoices makes their drafts. */
  due: number;
  /** Runs of active schedules up to `until` (due ones included), and what their invoices add up to. */
  upcomingCount: number;
  upcomingTotal: string;
  until: string;
  /** Runs left out of upcomingTotal: their customer is in a foreign currency, which has no base value yet. */
  upcomingForeign: number;
}

/** Most runs counted per schedule, so a schedule left unrun for years can't loop for long. */
const MAX_RUNS = 1000;

/**
 * Sums up the schedules listRecurring returns, as of today: what is running, what is due and what the
 * schedules will create in the next 30 days. Pure, so the page can use the list it already has.
 */
export function recurringStats(
  schedules: Array<
    Pick<
      RecurringSummary,
      "status" | "nextDate" | "runsCreated" | "startDate" | "endDate" | "frequency" | "intervalCount" | "total" | "currency"
    >
  >,
  today: string,
): RecurringStats {
  assertToday(today);
  const until = addDays(today, TREND_DAYS);
  let upcomingCount = 0;
  let upcomingForeign = 0;
  let upcomingTotal = money(0);
  for (const s of schedules) {
    if (s.status !== "active" || s.nextDate === null) continue;
    // Run n falls on start + n periods; the next one is run runsCreated (skipped runs count while paused).
    for (let n = s.runsCreated, i = 0; i < MAX_RUNS; n++, i++) {
      const d = runDate(s, n);
      if (d > until || (s.endDate && d > s.endDate)) break;
      upcomingCount++;
      if (s.currency) upcomingForeign++;
      else upcomingTotal = upcomingTotal.plus(s.total);
    }
  }
  const count = (status: RecurringSummary["status"]) => schedules.filter((s) => s.status === status).length;
  return {
    active: count("active"),
    paused: count("paused"),
    finished: count("finished"),
    due: schedules.filter((s) => s.status === "active" && s.nextDate !== null && s.nextDate <= today).length,
    upcomingCount,
    upcomingTotal: toDbAmount(upcomingTotal),
    until,
    upcomingForeign,
  };
}

/** Draft invoices that schedules created and nobody has issued (or deleted) yet. */
export async function recurringDraftCount(db: Executor, companyId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<string>`COUNT(*)` })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.status, "draft"), isNotNull(invoices.recurringInvoiceId)));
  return Number(row.n);
}
