import Decimal from "decimal.js";
import { roundCents } from "@/lib/invoicing/calc";
import { money, normalizeAmountText, toDbAmount } from "@/lib/money";
import { MAX_COUNT, RELIEF_POOLS, RELIEFS, type Relief } from "./reliefs";

// The tax & zakat estimate, as the workbook works it out:
//
//   profit before zakat and tax (from the year's profit & loss)
//   zakat due        = profit x the typed rate
//   reliefs          = each typed relief, up to its limit
//   chargeable income = profit - reliefs
//   tax charged      = typed by the user from the year's rate table
//   tax to pay       = tax charged - zakat already paid, never below zero
//
// It is a calculator: pure, nothing is posted and no report reads it.

/** What the user types, as text. Blank means nothing. */
export interface EstimateInputs {
  /** Percent of the profit. */
  zakatRate: string;
  /** Relief key -> an amount spent, a number of children or a number of people claiming. */
  reliefs: Record<string, string>;
  taxCharged: string;
  zakatPaid: string;
}

export const EMPTY_INPUTS: EstimateInputs = { zakatRate: "", reliefs: {}, taxCharged: "", zakatPaid: "" };

export interface ReliefLine {
  key: string;
  /** What was typed, tidied; blank when nothing. */
  typed: string;
  /** What counts towards the total. */
  allowed: string;
  /** Why less than what was typed counts, if so. */
  note: string | null;
}

export interface EstimateResult {
  profit: string;
  zakatRate: string;
  zakatDue: string;
  profitAfterZakat: string;
  reliefs: ReliefLine[];
  totalReliefs: string;
  /** Profit less reliefs, before zakat. Negative means no tax. */
  chargeableIncome: string;
  taxCharged: string;
  zakatPaid: string;
  taxPayable: string;
}

/** A problem with what was typed, naming the field. */
export class EstimateInputError extends Error {}

const NUMBER = /^\d+(\.\d+)?$/;

function amount(text: string | undefined, what: string): Decimal {
  const t = normalizeAmountText(String(text ?? ""));
  if (t === "") return money(0);
  if (!NUMBER.test(t)) throw new EstimateInputError(`${what}: enter an amount, zero or more.`);
  const d = money(t);
  if (d.decimalPlaces() > 2) throw new EstimateInputError(`${what}: use at most 2 decimals.`);
  if (d.gte("1e13")) throw new EstimateInputError(`${what}: the amount is too large.`);
  return d;
}

function count(text: string | undefined, what: string): number {
  const t = String(text ?? "").trim();
  if (t === "") return 0;
  if (!/^\d+$/.test(t) || Number(t) > MAX_COUNT) {
    throw new EstimateInputError(`${what}: enter a whole number from 0 to ${MAX_COUNT}.`);
  }
  return Number(t);
}

/** Checks what was typed and returns it tidied, ready to save. Throws EstimateInputError. */
export function normalizeInputs(raw: EstimateInputs): EstimateInputs {
  const rate = amountLike(raw.zakatRate, "Zakat rate");
  if (rate.gt(100)) throw new EstimateInputError("Zakat rate: enter a percentage from 0 to 100.");
  const reliefs: Record<string, string> = {};
  for (const r of RELIEFS) {
    if (r.kind === "fixed") continue;
    const typed = raw.reliefs?.[r.key];
    if (r.kind === "amount") {
      const d = amount(typed, r.label);
      if (!d.isZero()) reliefs[r.key] = d.toFixed(2);
    } else {
      const n = count(typed, r.label);
      if (n > 0) reliefs[r.key] = String(n);
    }
  }
  const taxCharged = amount(raw.taxCharged, "Tax charged");
  const zakatPaid = amount(raw.zakatPaid, "Zakat already paid");
  return {
    zakatRate: rate.isZero() ? "" : rate.toFixed(rate.decimalPlaces()),
    reliefs,
    taxCharged: taxCharged.isZero() ? "" : taxCharged.toFixed(2),
    zakatPaid: zakatPaid.isZero() ? "" : zakatPaid.toFixed(2),
  };
}

/** A rate: like an amount, with up to 4 decimals. */
function amountLike(text: string | undefined, what: string): Decimal {
  const t = normalizeAmountText(String(text ?? ""));
  if (t === "") return money(0);
  if (!NUMBER.test(t)) throw new EstimateInputError(`${what}: enter a percentage from 0 to 100.`);
  const d = money(t);
  if (d.decimalPlaces() > 4) throw new EstimateInputError(`${what}: use at most 4 decimals.`);
  return d;
}

/** What one relief gives before shared limits and either-or choices. */
function claimed(r: Relief, typed: string | undefined): { value: Decimal; note: string | null } {
  switch (r.kind) {
    case "fixed":
      return { value: money(r.amount), note: null };
    case "amount": {
      const spent = amount(typed, r.label);
      return spent.gt(r.limit) ? { value: money(r.limit), note: "Limited" } : { value: spent, note: null };
    }
    case "count":
      return { value: money(r.each).times(count(typed, r.label)), note: null };
    case "share": {
      const people = count(typed, r.label);
      return { value: people === 0 ? money(0) : roundCents(money(r.limit).div(people)), note: null };
    }
  }
}

/** The estimate for a profit and what was typed. Throws EstimateInputError when something typed is not valid. */
export function estimateTax(profit: string, raw: EstimateInputs): EstimateResult {
  const inputs = normalizeInputs(raw);
  const lines = RELIEFS.map((r) => ({ relief: r, typed: inputs.reliefs[r.key] ?? "", ...claimed(r, inputs.reliefs[r.key]) }));

  // Reliefs sharing one limit: taken in the list's order until the limit is used up.
  for (const [pool, { limit }] of Object.entries(RELIEF_POOLS)) {
    let left = money(limit);
    for (const l of lines) {
      if (l.relief.pool !== pool) continue;
      if (l.value.gt(left)) {
        l.value = left;
        l.note = "Limited with the others";
      }
      left = left.minus(l.value);
    }
  }

  // Either-or items: only the option worth more counts.
  const items = new Set(lines.filter((l) => l.relief.option).map((l) => l.relief.item));
  for (const item of items) {
    const total = (option: "a" | "b") =>
      lines.filter((l) => l.relief.item === item && l.relief.option === option).reduce((s, l) => s.plus(l.value), money(0));
    const dropped = total("a").gte(total("b")) ? "b" : "a";
    for (const l of lines) {
      if (l.relief.item === item && l.relief.option === dropped && !l.value.isZero()) {
        l.value = money(0);
        l.note = "The other option is worth more";
      }
    }
  }

  const totalReliefs = lines.reduce((s, l) => s.plus(l.value), money(0));
  const p = money(profit);
  const rate = money(inputs.zakatRate || 0);
  // No zakat on a loss.
  const zakatDue = p.gt(0) ? roundCents(p.times(rate).div(100)) : money(0);
  const taxCharged = money(inputs.taxCharged || 0);
  const zakatPaid = money(inputs.zakatPaid || 0);
  const taxPayable = Decimal.max(taxCharged.minus(zakatPaid), 0);

  return {
    profit: toDbAmount(p),
    zakatRate: inputs.zakatRate,
    zakatDue: toDbAmount(zakatDue),
    profitAfterZakat: toDbAmount(p.minus(zakatDue)),
    reliefs: lines.map((l) => ({ key: l.relief.key, typed: l.typed, allowed: toDbAmount(l.value), note: l.note })),
    totalReliefs: toDbAmount(totalReliefs),
    chargeableIncome: toDbAmount(p.minus(totalReliefs)),
    taxCharged: toDbAmount(taxCharged),
    zakatPaid: toDbAmount(zakatPaid),
    taxPayable: toDbAmount(taxPayable),
  };
}
