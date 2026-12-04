/**
 * Weighted-average costing. Pure functions, shared by every stock document.
 *
 * Each item keeps one quantity and one total value (company-wide, across all
 * locations); its average cost is value / quantity.
 * - Stock in adds its cost: qty x unit cost, rounded to cents (half up).
 * - Stock out removes value x qty_out / qty_on_hand, rounded to cents (half
 *   up). The last units out take all the remaining value, so no stray cents
 *   are left on an item with no stock.
 */
import Decimal from "decimal.js";
import { money } from "@/lib/money";

export function roundCents(d: Decimal): Decimal {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function costIn(quantity: Decimal, unitCost: Decimal): Decimal {
  return roundCents(quantity.times(unitCost));
}

/** The value that leaves with qtyOut units. Throws if there are not enough units. */
export function costOut(onHand: Decimal, value: Decimal, qtyOut: Decimal): Decimal {
  if (qtyOut.lte(0)) throw new Error("qtyOut must be positive");
  if (qtyOut.gt(onHand)) throw new Error("Not enough stock");
  if (qtyOut.eq(onHand)) return value;
  return Decimal.min(roundCents(value.times(qtyOut).div(onHand)), value);
}

/** Average unit cost, or null when there is no stock. */
export function averageCost(onHand: Decimal | string, value: Decimal | string): Decimal | null {
  const q = money(onHand);
  return q.gt(0) ? money(value).div(q) : null;
}

/** "RCV-0001" */
export function docNumber(prefix: string, n: number | null | undefined): string {
  return n ? `${prefix}-${String(n).padStart(4, "0")}` : "Draft";
}
