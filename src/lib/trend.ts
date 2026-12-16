import Decimal from "decimal.js";
import { addDays } from "./dates";
import { money } from "./money";

/** Stat cards compare a balance with the same balance this many days earlier. */
export const TREND_DAYS = 30;

/** The day the stat cards compare a balance with: TREND_DAYS before today. */
export function trendDate(today: string): string {
  return addDays(today, -TREND_DAYS);
}

export interface Trend {
  /** now - before, exact ("12.5", "-3"). */
  change: string;
  /** The change as a percentage of before, one decimal rounded half up; null when before is zero. */
  percent: string | null;
  direction: "up" | "down" | "flat";
}

/** How a figure moved from before to now. Amounts are decimal strings, never JS floats. */
export function trend(now: string | number, before: string | number): Trend {
  const b = money(before);
  const diff = money(now).minus(b);
  let percent: string | null = null;
  if (!b.isZero()) {
    const p = diff.div(b.abs()).times(100).toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
    percent = p.isZero() ? "0.0" : p.toFixed(1);
  }
  return { change: diff.toString(), percent, direction: diff.isZero() ? "flat" : diff.isPositive() ? "up" : "down" };
}
