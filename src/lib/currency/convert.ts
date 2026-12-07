/**
 * Currency arithmetic. Pure and dependency-light (like invoicing/calc.ts), so
 * forms show exactly the base amounts the server will post.
 *
 * A rate is how many units of the base currency one unit of the foreign
 * currency is worth: base = foreign x rate, rounded half up to cents.
 */
import Decimal from "decimal.js";
import { money, normalizeAmountText } from "@/lib/money";

export const RATE_SCALE = 8;
const RATE_RE = /^\d{1,10}(\.\d{1,8})?$/;

/** Parses a positive rate with up to 8 decimals into a DB string ("1.10000000"). Null if invalid. */
export function parseRate(text: string | number | null | undefined): string | null {
  const t = normalizeAmountText(String(text ?? ""));
  if (!RATE_RE.test(t)) return null;
  const d = money(t);
  return d.gt(0) ? d.toFixed(RATE_SCALE) : null;
}

/** A rate for display: at least 4 decimals, no trailing zeros beyond that ("1.1000", "0.00672"). */
export function formatRate(rate: string | Decimal): string {
  const d = money(rate);
  return d.toFixed(Math.max(4, Math.min(RATE_SCALE, d.decimalPlaces())));
}

const cents = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/** A foreign amount in base currency at a rate, rounded half up to cents. */
export function toBase(amount: string | Decimal, rate: string | Decimal): Decimal {
  return cents(money(amount).times(rate));
}

/** The rate implied by a foreign amount and what it was worth in base currency (8 decimals). */
export function impliedRate(amount: string | Decimal, baseAmount: string | Decimal): string {
  return money(baseAmount).div(amount).toDecimalPlaces(RATE_SCALE, Decimal.ROUND_HALF_UP).toFixed(RATE_SCALE);
}

/**
 * The base value of `part` out of something booked as `whole` = `wholeBase`,
 * of which `left` = `leftBase` remains. A part gets its share, rounded to
 * cents; the part that uses up what is left takes all the base value left, so
 * the parts always add up to the whole exactly.
 */
export function baseShare(opts: {
  part: string | Decimal;
  whole: string | Decimal;
  wholeBase: string | Decimal;
  left: string | Decimal;
  leftBase: string | Decimal;
}): Decimal {
  const part = money(opts.part);
  const leftBase = money(opts.leftBase);
  if (part.gte(opts.left)) return leftBase;
  const share = cents(part.times(opts.wholeBase).div(opts.whole));
  // Never more than what is left (rounding on tiny remainders).
  return share.gt(leftBase) && leftBase.gte(0) ? leftBase : share;
}

/**
 * Converts the lines of a document so that they add up to `totalBase`
 * exactly: each amount is converted and rounded, and any cent of rounding
 * goes to the largest line.
 */
export function convertLines(amounts: Array<string | Decimal>, rate: string | Decimal, totalBase: string | Decimal): Decimal[] {
  const converted = amounts.map((a) => toBase(a, rate));
  if (converted.length === 0) return converted;
  const diff = money(totalBase).minus(converted.reduce<Decimal>((s, c) => s.plus(c), money(0)));
  if (!diff.isZero()) {
    let largest = 0;
    for (let i = 1; i < converted.length; i++) if (converted[i].abs().gt(converted[largest].abs())) largest = i;
    converted[largest] = converted[largest].plus(diff);
  }
  return converted;
}
