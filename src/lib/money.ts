import Decimal from "decimal.js";

/** Amounts are DECIMAL(19,4): up to 15 whole digits and 4 decimals. */
export const MONEY_SCALE = 4;
const MAX_WHOLE_DIGITS = 15;
const AMOUNT_RE = new RegExp(`^\\d{1,${MAX_WHOLE_DIGITS}}(\\.\\d{1,${MONEY_SCALE}})?$`);

// Exact decimal arithmetic. No rounding should ever happen in the ledger.
const D = Decimal.clone({ precision: 40, rounding: Decimal.ROUND_HALF_EVEN });

export type Money = Decimal;

export function money(value: string | number | Decimal = 0): Decimal {
  return new D(value);
}

/** True if the text is a valid non-negative amount (commas allowed as thousands separators). */
export function isValidAmount(text: string): boolean {
  return AMOUNT_RE.test(normalizeAmountText(text));
}

export function normalizeAmountText(text: string): string {
  return text.trim().replace(/,/g, "");
}

/**
 * Parses user input into a canonical DB string ("1234.5000").
 * Blank means zero. Throws on anything else that is not a valid amount.
 */
export function parseAmount(text: string | null | undefined): string {
  const t = normalizeAmountText(text ?? "");
  if (t === "") return toDbAmount(money(0));
  if (!AMOUNT_RE.test(t)) throw new Error(`Invalid amount: "${text}"`);
  return toDbAmount(money(t));
}

export function toDbAmount(value: Decimal): string {
  return value.toFixed(MONEY_SCALE);
}

export function sum(values: Array<string | Decimal>): Decimal {
  return values.reduce<Decimal>((acc, v) => acc.plus(v), money(0));
}

/** Display format: 1,234.56 (2 decimals unless more are significant). */
export function formatMoney(value: string | Decimal, opts: { blankZero?: boolean } = {}): string {
  const d = money(value);
  if (opts.blankZero && d.isZero()) return "";
  const decimals = d.decimalPlaces() > 2 ? d.decimalPlaces() : 2;
  const [whole, frac] = d.abs().toFixed(decimals).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${d.isNegative() ? "-" : ""}${grouped}${frac ? `.${frac}` : ""}`;
}

/** An amount with its currency code in front ("EUR 1,000.00"); no code for the base currency (null). */
export function inCurrency(value: string | Decimal, currency: string | null | undefined): string {
  return `${currency ? `${currency} ` : ""}${formatMoney(value)}`;
}

/**
 * Like parseAmount, but a leading minus is allowed: a bank balance can be
 * overdrawn. Returns a canonical DB string ("-1234.5000").
 */
export function parseSignedAmount(text: string | null | undefined): string {
  const t = (text ?? "").trim();
  const negative = t.startsWith("-");
  const abs = money(parseAmount(negative ? t.slice(1) : t));
  return toDbAmount(negative && !abs.isZero() ? abs.neg() : abs);
}
