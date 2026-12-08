"use client";

import { money } from "@/lib/money";
import { formatTaxRate, taxCodeLabel } from "@/lib/tax/format";
import { input } from "./ui";

export interface TaxCodeOption {
  id: number;
  code: string;
  name: string;
  /** Percent as stored, e.g. "12.0000". */
  rate: string;
  isActive: boolean;
}

/** What a line (or catalog item) holds: a tax code id, or a bare rate from before tax codes. Both as text. */
export interface TaxChoice {
  taxCodeId: string;
  taxRate: string;
}

/** A stored rate as form text: "12.0000" -> "12", zero -> "". */
export function taxRateText(stored: string): string {
  const d = money(stored);
  return d.isZero() ? "" : d.toFixed(d.decimalPlaces());
}

/**
 * The tax of a saved line as the form holds it. A line with a code shows the
 * code's rate as it is now (the server applies the same on save).
 */
export function taxChoice(codes: TaxCodeOption[], line: { taxCodeId?: number | null; taxRate: string }): TaxChoice {
  const code = line.taxCodeId ? codes.find((c) => c.id === line.taxCodeId) : undefined;
  return code ? { taxCodeId: String(code.id), taxRate: taxRateText(code.rate) } : { taxCodeId: "", taxRate: taxRateText(line.taxRate) };
}

const BARE_RATE = "rate";

/**
 * Picks the tax of a line: "No tax" or one of the company's active tax codes.
 * A code that was deactivated stays selectable on the line that has it, and a
 * rate saved without a code (before tax codes) stays until another is chosen.
 */
export function TaxSelect({
  codes,
  value,
  onChange,
  ariaLabel,
  id,
}: {
  codes: TaxCodeOption[];
  value: TaxChoice;
  onChange: (next: TaxChoice) => void;
  ariaLabel?: string;
  id?: string;
}) {
  const bareRate = !value.taxCodeId && value.taxRate.trim() !== "" && !money(value.taxRate || 0).isZero();
  const options = codes.filter((c) => c.isActive || String(c.id) === value.taxCodeId);
  return (
    <select
      id={id}
      aria-label={ariaLabel}
      value={value.taxCodeId || (bareRate ? BARE_RATE : "")}
      onChange={(e) => {
        const v = e.target.value;
        if (v === BARE_RATE) return;
        const code = codes.find((c) => String(c.id) === v);
        onChange(code ? { taxCodeId: v, taxRate: taxRateText(code.rate) } : { taxCodeId: "", taxRate: "" });
      }}
      className={input}
    >
      <option value="">No tax</option>
      {bareRate && <option value={BARE_RATE}>{formatTaxRate(value.taxRate)} (no tax code)</option>}
      {options.map((c) => (
        <option key={c.id} value={c.id} title={c.name}>
          {taxCodeLabel(c)}
          {c.isActive ? "" : " · inactive"}
        </option>
      ))}
    </select>
  );
}
