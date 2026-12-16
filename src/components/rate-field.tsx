"use client";

import Link from "next/link";
import type Decimal from "decimal.js";
import { formatRate, parseRate, toBase } from "@/lib/currency/convert";
import { MULTI_CURRENCY_ENABLED } from "@/lib/currency/enabled";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { formatMoney, money } from "@/lib/money";
import { input, label } from "./ui";

/** The base currency, the foreign currencies in use and the rate table (newest first per currency). */
export interface FxData {
  base: string;
  foreign: string[];
  rates: Record<string, Array<{ date: string; rate: string }>>;
}

/** The rate table's rate on or before a date (like `rateOn` on the server). Null when there is none. */
export function tableRate(fx: FxData | undefined, currency: string | null | undefined, date: string): string | null {
  if (!fx || !currency || !date) return null;
  return fx.rates[currency]?.find((r) => r.date <= date)?.rate ?? null;
}

/**
 * The rate a form will book at: what was typed, otherwise the rate table's.
 * `invalid` when something was typed that isn't a rate.
 */
export function effectiveRate(
  fx: FxData | undefined,
  currency: string | null | undefined,
  date: string,
  typed: string,
): { rate: string | null; invalid: boolean; fromTable: boolean } {
  if (!currency) return { rate: null, invalid: false, fromTable: false };
  if (typed.trim() !== "") {
    const rate = parseRate(typed);
    return { rate, invalid: rate === null, fromTable: false };
  }
  return { rate: tableRate(fx, currency, date), invalid: false, fromTable: true };
}

/**
 * The exchange rate of a foreign-currency document. Blank takes the rate
 * table's rate on the document's date; the line below shows the rate in use
 * and what `amount` is worth in the base currency. Renders nothing for
 * base-currency documents.
 */
export function RateField({
  id,
  fx,
  currency,
  date,
  value,
  onChange,
  amount,
  amountLabel = "Total",
  fixed,
  className = "",
}: {
  id: string;
  fx: FxData | undefined;
  currency: string | null | undefined;
  date: string;
  value: string;
  onChange: (next: string) => void;
  /** In the document's currency; its base value is shown when a rate is known. */
  amount?: string | Decimal | null;
  amountLabel?: string;
  /** A rate that can't be changed (a credit note takes its invoice's rate), with the reason. */
  fixed?: { rate: string; why: string };
  className?: string;
}) {
  if (!fx || !currency) return null;
  const eff = fixed ? { rate: fixed.rate, invalid: false, fromTable: false } : effectiveRate(fx, currency, date, value);
  const proposed = tableRate(fx, currency, date);
  const worth = eff.rate && amount !== null && amount !== undefined && money(amount).gt(0) ? toBase(amount, eff.rate) : null;
  return (
    <div className={className}>
      <label className={label} htmlFor={id}>
        Exchange rate ({currency} → {fx.base})
      </label>
      <input
        id={id}
        inputMode="decimal"
        disabled={Boolean(fixed)}
        value={fixed ? formatRate(fixed.rate) : value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={proposed ? formatRate(proposed) : "e.g. 1.0850"}
        aria-invalid={eff.invalid || undefined}
        className={`${input} tabular-nums`}
        aria-describedby={`${id}-help`}
      />
      <p id={`${id}-help`} className={`mt-1 text-xs ${eff.invalid || !eff.rate ? "text-red-700" : "text-neutral-500"}`}>
        {eff.invalid ? (
          "Enter a positive number with up to 8 decimals."
        ) : !eff.rate ? (
          <>
            No {currency} rate on or before this date. Type one here
            {MULTI_CURRENCY_ENABLED && (
              <>
                {" "}
                or add it under{" "}
                <Link href="/settings/currencies" className="underline">
                  Settings → Currencies
                </Link>
              </>
            )}
            .
          </>
        ) : (
          <>
            1 {currency} = {formatRate(eff.rate)} {fx.base}
            {fixed ? ` (${fixed.why})` : eff.fromTable ? " (from the rate table)" : ""}
            {worth && ` · ${amountLabel} = ${fx.base} ${formatMoney(worth)}`}
          </>
        )}
      </p>
    </div>
  );
}

/** Whether the bank side of a foreign payment or refund is filled in well enough to post. */
export function bankSideOk(
  fx: FxData | undefined,
  currency: string | null | undefined,
  accountCurrency: string | null | undefined,
  date: string,
  rateText: string,
  baseText: string,
): boolean {
  if (!currency) return true;
  if (accountCurrency === currency) {
    const eff = effectiveRate(fx, currency, date, rateText);
    return !eff.invalid && eff.rate !== null;
  }
  if (baseText.trim() === "") return tableRate(fx, currency, date) !== null;
  const typed = parseQuantityLike(baseText);
  return typed !== null && typed.gt(0) && typed.decimalPlaces() <= 2;
}

/**
 * The bank side of a payment or refund in a foreign currency, once the bank
 * account is chosen:
 * - an account in the same currency: the exchange rate (blank = the rate table's);
 * - a base-currency account: the base amount that actually went through it
 *   (blank = at the rate table's rate); the rate follows from it.
 * Renders nothing for base-currency customers and suppliers.
 */
export function BankSideFields({
  id,
  fx,
  currency,
  accountCurrency,
  date,
  amount,
  rateText,
  onRate,
  baseText,
  onBase,
  verb,
  className = "",
}: {
  id: string;
  fx: FxData | undefined;
  currency: string | null | undefined;
  /** The chosen cash account's currency: null = base, undefined = none chosen yet. */
  accountCurrency: string | null | undefined;
  date: string;
  /** The payment or refund amount, in `currency`. */
  amount: Decimal;
  rateText: string;
  onRate: (next: string) => void;
  baseText: string;
  onBase: (next: string) => void;
  /** "arrived in" or "left": how the money moved through the base-currency account. */
  verb: string;
  className?: string;
}) {
  if (!fx || !currency || accountCurrency === undefined) return null;
  if (accountCurrency === currency) {
    return (
      <RateField
        id={id}
        className={className}
        fx={fx}
        currency={currency}
        date={date}
        value={rateText}
        onChange={onRate}
        amount={amount}
        amountLabel="Worth"
      />
    );
  }
  const proposed = tableRate(fx, currency, date);
  const typed = baseText.trim() === "" ? null : parseQuantityLike(baseText);
  const bad = baseText.trim() !== "" && (typed === null || typed.lte(0) || typed.decimalPlaces() > 2);
  const missing = baseText.trim() === "" && !proposed;
  const base = typed && !bad ? typed : proposed && amount.gt(0) ? toBase(amount, proposed) : null;
  return (
    <div className={className}>
      <label className={label} htmlFor={id}>
        Amount in {fx.base}
      </label>
      <input
        id={id}
        inputMode="decimal"
        autoComplete="off"
        value={baseText}
        onChange={(e) => onBase(e.target.value)}
        placeholder={proposed && amount.gt(0) ? toBase(amount, proposed).toFixed(2) : "0.00"}
        aria-invalid={bad || missing || undefined}
        className={`${input} text-right tabular-nums`}
        aria-describedby={`${id}-help`}
      />
      <p id={`${id}-help`} className={`mt-1 text-xs ${bad || missing ? "text-red-700" : "text-neutral-500"}`}>
        {bad ? (
          `Enter the ${fx.base} amount that ${verb} the account, in cents.`
        ) : missing ? (
          <>
            Enter the {fx.base} amount that {verb} the account (there is no {currency} rate on or before this date).
          </>
        ) : (
          <>
            What {verb} this {fx.base} account.{" "}
            {typed && base && amount.gt(0)
              ? `That is 1 ${currency} = ${formatRate(money(base).div(amount).toDecimalPlaces(8).toFixed(8))} ${fx.base}.`
              : proposed
                ? `Blank uses the rate table: 1 ${currency} = ${formatRate(proposed)} ${fx.base}.`
                : "Blank uses the rate table."}
          </>
        )}
      </p>
    </div>
  );
}
