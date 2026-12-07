/**
 * Invoice arithmetic. Pure and dependency-light so the browser form shows
 * exactly the totals the server will store and post.
 *
 * amount = quantity x unit price, rounded to cents (half up)
 * tax    = amount x tax rate %, rounded to cents (half up)
 * Totals are sums of the rounded line values, so the journal entry that
 * issuing posts always balances to the cent.
 */
import Decimal from "decimal.js";
import { money, normalizeAmountText, toDbAmount } from "@/lib/money";

const NUMBER_RE = /^\d{1,15}(\.\d{1,4})?$/;

/** Parses a non-negative decimal with up to 4 places (commas allowed). Returns null if invalid. */
export function parseQuantityLike(text: string | number | null | undefined): Decimal | null {
  const t = normalizeAmountText(String(text ?? ""));
  if (!NUMBER_RE.test(t)) return null;
  return money(t);
}

export function roundCents(d: Decimal): Decimal {
  return d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function lineAmounts(quantity: Decimal, unitPrice: Decimal, taxRate: Decimal) {
  const amount = roundCents(quantity.times(unitPrice));
  const taxAmount = roundCents(amount.times(taxRate).div(100));
  return { amount, taxAmount };
}

export function invoiceTotals(lines: Array<{ amount: Decimal | string; taxAmount: Decimal | string }>) {
  const subtotal = lines.reduce<Decimal>((s, l) => s.plus(l.amount), money(0));
  const taxTotal = lines.reduce<Decimal>((s, l) => s.plus(l.taxAmount), money(0));
  return { subtotal, taxTotal, total: subtotal.plus(taxTotal) };
}

export { toDbAmount };

/** INV-0001 */
export function formatInvoiceNumber(n: number | null | undefined): string {
  return n ? `INV-${String(n).padStart(4, "0")}` : "Draft";
}

/** CN-0001 */
export function formatCreditNoteNumber(n: number | null | undefined): string {
  return n ? `CN-${String(n).padStart(4, "0")}` : "Draft";
}

/** Accepts "CN-0012", "cn12" or "12". */
export function parseCreditNoteNumber(text: string): number | null {
  const m = /^(?:cn-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

/** Accepts "INV-0012", "inv12" or "12". */
export function parseInvoiceNumber(text: string): number | null {
  const m = /^(?:inv-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}
