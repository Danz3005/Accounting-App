import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import { baseShare, impliedRate, toBase } from "./convert";
import { documentRate, requireRate } from "./rates";

// Settling foreign documents: what the money was worth in base currency when
// it moved through the bank, what the invoices or bills were booked at, and
// the difference between the two (the realised exchange gain or loss).
// Base-currency customers and suppliers go through the same code: every base
// value then equals the amount and the difference is zero.

export interface BankSide {
  rate: string;
  baseAmount: Decimal;
  /** Spread onto the bank line of the entry: its foreign amount, for a foreign bank account. */
  bankLine: { currency?: string; foreignAmount?: string };
}

/**
 * The bank side of a payment or refund of `amount` in the document currency.
 * - Base-currency document: a base-currency account, base = amount.
 * - Foreign document into an account in the same currency: base = amount x
 *   rate (typed, or the rate table's on the date).
 * - Foreign document into a base-currency account: the base amount that
 *   actually moved is typed (or taken from the rate table); the rate follows.
 * Any other combination is refused.
 */
export async function bankSide(
  db: Executor,
  companyId: number,
  opts: {
    currency: string | null;
    account: { code: string; name: string; currency: string | null };
    date: string;
    amount: Decimal;
    typedRate?: string | number | null;
    typedBaseAmount?: string | number | null;
  },
): Promise<BankSide> {
  const { currency, account, amount } = opts;
  if (!currency) {
    if (account.currency) {
      throw new LedgerError(
        "ACCOUNT_INVALID",
        `${account.code} ${account.name} is a ${account.currency} account. Use a base-currency account, then record a transfer.`,
      );
    }
    return { rate: "1.00000000", baseAmount: amount, bankLine: {} };
  }
  if (account.currency === currency) {
    const typed = opts.typedRate === null || opts.typedRate === undefined ? null : String(opts.typedRate);
    const rate = await documentRate(db, companyId, currency, opts.date, typed);
    const baseAmount = toBase(amount, rate);
    if (!baseAmount.gt(0)) throw new LedgerError("VALIDATION", `At this rate the amount is worth nothing in the base currency. Check the ${currency} rate.`);
    return { rate, baseAmount, bankLine: { currency, foreignAmount: toDbAmount(amount) } };
  }
  if (account.currency) {
    throw new LedgerError(
      "ACCOUNT_INVALID",
      `${account.code} ${account.name} is a ${account.currency} account. Choose an account in ${currency} or in the base currency.`,
    );
  }
  let baseAmount: Decimal;
  if (String(opts.typedBaseAmount ?? "").trim() === "") {
    baseAmount = toBase(amount, await requireRate(db, companyId, currency, opts.date));
  } else {
    const typed = parseQuantityLike(opts.typedBaseAmount);
    if (!typed || typed.lte(0) || typed.decimalPlaces() > 2) {
      throw new LedgerError("VALIDATION", "Enter the amount in base currency that went through the bank (above zero, in cents).");
    }
    baseAmount = typed;
  }
  if (!baseAmount.gt(0)) throw new LedgerError("VALIDATION", "The amount in base currency must be above zero.");
  return { rate: impliedRate(amount, baseAmount), baseAmount, bankLine: {} };
}

export interface BaseTarget {
  /** The document's total and booked base value, and what is still open of each. */
  total: string | Decimal;
  baseTotal: string | Decimal;
  left: string | Decimal;
  leftBase: string | Decimal;
}

/**
 * Splits allocations into base values on both sides. For each allocation:
 * `targetBase` is what it settles of the invoice's (or bill's) booked value,
 * `sourceBase` what it uses of the payment's or credit's value. The part that
 * uses up a side takes all the base value left on it, so nothing is lost to
 * rounding. `difference` = source - target, in total.
 */
export function allocateBase(
  source: BaseTarget,
  allocations: Array<{ amount: Decimal; target: BaseTarget }>,
) {
  let left = money(source.left);
  let leftBase = money(source.leftBase);
  const parts = allocations.map((a) => {
    const targetBase = baseShare({
      part: a.amount,
      whole: a.target.total,
      wholeBase: a.target.baseTotal,
      left: a.target.left,
      leftBase: a.target.leftBase,
    });
    const sourceBase = baseShare({ part: a.amount, whole: source.total, wholeBase: source.baseTotal, left, leftBase });
    left = left.minus(a.amount);
    leftBase = leftBase.minus(sourceBase);
    return { targetBase, sourceBase };
  });
  const targetBase = parts.reduce<Decimal>((s, p) => s.plus(p.targetBase), money(0));
  const sourceBase = parts.reduce<Decimal>((s, p) => s.plus(p.sourceBase), money(0));
  return { parts, targetBase, sourceBase, difference: sourceBase.minus(targetBase), sourceLeftBase: leftBase };
}

/**
 * The entry line for a realised exchange difference: a gain is credited, a
 * loss debited, to the company's exchange gain/loss account. `gain` is
 * positive for a gain. Empty when there is no difference.
 */
export function exchangeLine(
  company: { fxGainLossAccountId: number | null },
  gain: Decimal,
  memo: string,
): Array<{ accountId: number; debit?: string; credit?: string; memo: string }> {
  if (gain.isZero()) return [];
  if (!company.fxGainLossAccountId) {
    throw new LedgerError("VALIDATION", "Choose the exchange gain/loss account under Settings → Currencies first.");
  }
  return [
    gain.gt(0)
      ? { accountId: company.fxGainLossAccountId, credit: toDbAmount(gain), memo }
      : { accountId: company.fxGainLossAccountId, debit: toDbAmount(gain.neg()), memo },
  ];
}
