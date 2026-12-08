/**
 * Tax code labels. Pure and dependency-light (like invoicing/calc.ts), so the
 * browser forms and the server show the same text.
 */
import { money } from "@/lib/money";

/** A stored percentage without needless zeros: "12.0000" -> "12%", "7.5000" -> "7.5%". */
export function formatTaxRate(rate: string): string {
  const d = money(rate);
  return `${d.toFixed(d.decimalPlaces())}%`;
}

/** "VAT12 (12%)": how a tax code reads in a list of choices. */
export function taxCodeLabel(c: { code: string; rate: string }): string {
  return `${c.code} (${formatTaxRate(c.rate)})`;
}

/**
 * How the tax on a line reads: its code when it has one, "No tax" for a zero
 * rate without a code, otherwise the bare rate (lines from before tax codes).
 */
export function lineTaxLabel(line: { taxRate: string; taxCode?: string | null }): string {
  if (line.taxCode) return `${line.taxCode} (${formatTaxRate(line.taxRate)})`;
  return money(line.taxRate).isZero() ? "No tax" : formatTaxRate(line.taxRate);
}
