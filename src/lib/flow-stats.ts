import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { addDays } from "./dates";
import { money, toDbAmount } from "./money";
import { TREND_DAYS } from "./trend";

/*
 * Flow stats: money that moved in a period (payments received, refunds, credit notes), as opposed to a
 * balance on a date. A list page's box shows the last TREND_DAYS days up to today against the
 * TREND_DAYS before them, so a payment dated today counts and the two windows never overlap.
 */

/** The last TREND_DAYS days up to today (inclusive) and the TREND_DAYS before them. */
export function flowWindows(today: string) {
  const from = addDays(today, -(TREND_DAYS - 1));
  return { from, to: today, beforeFrom: addDays(from, -TREND_DAYS), beforeTo: addDays(from, -1) };
}

/** Money moved in the last TREND_DAYS days, in base currency, and in the TREND_DAYS before. */
export interface Flow {
  /** Documents in the last TREND_DAYS days. */
  count: number;
  total: string;
  /** What the TREND_DAYS before them added up to. */
  before: string;
}

/**
 * Select columns for a Flow over one table: `date` is the document's date column, `amount` its value in
 * base currency and `counts` the condition for a document to count (posted, not void, not opening...).
 */
export function flowColumns(date: AnyColumn, amount: AnyColumn, counts: SQL, today: string) {
  const w = flowWindows(today);
  const inNow = sql`(${counts}) AND ${date} BETWEEN ${w.from} AND ${w.to}`;
  const inBefore = sql`(${counts}) AND ${date} BETWEEN ${w.beforeFrom} AND ${w.beforeTo}`;
  return {
    flowCount: sql<string>`COALESCE(SUM(${inNow}), 0)`,
    flowTotal: sql<string>`COALESCE(SUM(CASE WHEN ${inNow} THEN ${amount} END), 0)`,
    flowBefore: sql<string>`COALESCE(SUM(CASE WHEN ${inBefore} THEN ${amount} END), 0)`,
  };
}

/** Reads the columns of flowColumns back. */
export function readFlow(row: { flowCount: string; flowTotal: string; flowBefore: string }): Flow {
  return {
    count: Number(row.flowCount),
    total: toDbAmount(money(row.flowTotal)),
    before: toDbAmount(money(row.flowBefore)),
  };
}

/** Select columns summing `amount` over the calendar year to date (fiscal years are calendar years). */
export function yearColumns(date: AnyColumn, amount: AnyColumn, counts: SQL, today: string) {
  const inYear = sql`(${counts}) AND ${date} BETWEEN ${`${today.slice(0, 4)}-01-01`} AND ${today}`;
  return {
    yearCount: sql<string>`COALESCE(SUM(${inYear}), 0)`,
    yearTotal: sql<string>`COALESCE(SUM(CASE WHEN ${inYear} THEN ${amount} END), 0)`,
  };
}
