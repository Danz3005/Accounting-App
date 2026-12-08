import Decimal from "decimal.js";
import { z } from "zod";

// How the columns of a bank's CSV file map to statement rows. Pure (no
// database, no Node APIs): the import page previews a file in the browser
// with the same code the server imports it with.

export const DATE_FORMATS = ["dmy", "mdy", "ymd", "dmony"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  dmy: "Day / Month / Year (31/01/2026)",
  mdy: "Month / Day / Year (01/31/2026)",
  ymd: "Year - Month - Day (2026-01-31)",
  dmony: "Day Month Year (31 Jan 2026)",
};

const column = z.number().int().min(0).max(99);

export const csvMappingSchema = z
  .object({
    hasHeader: z.boolean(),
    dateColumn: column,
    dateFormat: z.enum(DATE_FORMATS),
    descriptionColumn: column,
    referenceColumn: column.nullable(),
    /** single: one signed amount column. split: separate money in and money out columns. */
    amountMode: z.enum(["single", "split"]),
    amountColumn: column.nullable(),
    /** single only: the file shows money out as positive (some card statements do). */
    flipSign: z.boolean(),
    inColumn: column.nullable(),
    outColumn: column.nullable(),
    decimal: z.enum([".", ","]),
  })
  .refine((m) => (m.amountMode === "single" ? m.amountColumn !== null : m.inColumn !== null && m.outColumn !== null), {
    message: "Choose the amount column, or both the money in and money out columns.",
  });
export type CsvMapping = z.infer<typeof csvMappingSchema>;

export const MAX_STATEMENT_BYTES = 1_000_000;
export const MAX_STATEMENT_ROWS = 5_000;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A real calendar date as YYYY-MM-DD, or null. Two-digit years are 20xx. */
export function isoDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A statement date as YYYY-MM-DD, or null when it doesn't fit the format. A time of day after it is ignored. */
export function parseStatementDate(text: string, format: DateFormat): string | null {
  const t = text.trim();
  if (format === "dmony") {
    // 31 Jan 2026, 31-Jan-26, 31 January 2026
    const m = /^(\d{1,2})[\s\-/.]+([A-Za-z]{3,9})\.?[\s\-/.,]+(\d{2}|\d{4})\b/.exec(t);
    if (!m) return null;
    const month = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    return month < 0 ? null : isoDate(Number(m[3]), month + 1, Number(m[1]));
  }
  const m = /^(\d{1,4})[\-/.](\d{1,2})[\-/.](\d{1,4})(?:$|[\sT])/.exec(t);
  if (!m) return null;
  const [a, b, c] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (format === "ymd") return m[1].length === 4 ? isoDate(a, b, c) : null;
  if (m[1].length > 2 || m[3].length === 3) return null;
  return format === "dmy" ? isoDate(c, b, a) : isoDate(c, a, b);
}

const AMOUNT_RE = /^\d{1,15}(\.\d{1,4})?$/;

/**
 * A statement amount as a signed decimal string, or null when the cell is
 * blank. Understands currency symbols, thousands separators, a decimal
 * comma, (brackets), a leading or trailing minus and CR / DR. Throws when
 * the text is not an amount. Never goes through a JS number.
 */
export function parseStatementAmount(text: string, decimal: "." | ","): string | null {
  let t = text.replace(/[\s\u00A0]/g, "");
  if (t === "" || t === "-") return null;
  let negative = false;
  const suffix = /(CR|DR)$/i.exec(t);
  if (suffix) {
    negative = suffix[1].toUpperCase() === "DR";
    t = t.slice(0, -2);
  }
  if (/^\(.*\)$/.test(t)) {
    negative = true;
    t = t.slice(1, -1);
  }
  if (t.endsWith("-")) {
    negative = !negative;
    t = t.slice(0, -1);
  }
  // A sign and a currency symbol or code, in either order: -$12.00, $-12.00, 12.00 EUR.
  const currency = /^(?:[A-Z]{3}|[$€£¥₹])/;
  const sign = () => {
    if (t.startsWith("-")) negative = !negative;
    if (t.startsWith("-") || t.startsWith("+")) t = t.slice(1);
  };
  sign();
  t = t.replace(currency, "");
  sign();
  t = t.replace(/(?:[A-Z]{3}|[$€£¥₹])$/, "");
  t = decimal === "," ? t.replace(/[.']/g, "").replace(",", ".") : t.replace(/[,']/g, "");
  if (t.startsWith(".")) t = `0${t}`;
  if (!AMOUNT_RE.test(t)) throw new Error("not an amount");
  const d = new Decimal(t);
  return (negative ? d.neg() : d).toFixed(4);
}

export interface StatementRow {
  /** Line number in the file, starting at 1. */
  row: number;
  date: string;
  description: string;
  reference: string | null;
  /** Signed: positive is money in. */
  amount: string;
}

export interface MappedStatement {
  rows: StatementRow[];
  errors: Array<{ row: number; message: string }>;
  /** Rows without an amount (blank or zero): skipped, not errors. */
  blank: number;
}

const clean = (text: string | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

/** Applies a mapping to parsed CSV rows. Bad rows are reported, never guessed at. */
export function mapStatementRows(cells: string[][], mapping: CsvMapping): MappedStatement {
  const out: MappedStatement = { rows: [], errors: [], blank: 0 };
  cells.forEach((r, index) => {
    const row = index + 1;
    if (mapping.hasHeader && index === 0) return;
    if (r.every((c) => c.trim() === "")) return;
    const fail = (message: string) => out.errors.push({ row, message });

    let amount: Decimal;
    try {
      if (mapping.amountMode === "single") {
        const a = parseStatementAmount(r[mapping.amountColumn!] ?? "", mapping.decimal);
        amount = new Decimal(a ?? 0);
        if (mapping.flipSign) amount = amount.neg();
      } else {
        const moneyIn = parseStatementAmount(r[mapping.inColumn!] ?? "", mapping.decimal);
        const moneyOut = parseStatementAmount(r[mapping.outColumn!] ?? "", mapping.decimal);
        amount = new Decimal(moneyIn ?? 0).abs().minus(new Decimal(moneyOut ?? 0).abs());
      }
    } catch {
      return fail("The amount is not a number.");
    }
    const dateText = r[mapping.dateColumn] ?? "";
    const date = parseStatementDate(dateText, mapping.dateFormat);
    if (amount.isZero()) {
      // Balance lines and notes: no money moved. Only skipped when they are not a broken row.
      out.blank++;
      return;
    }
    if (!date) return fail(dateText.trim() ? `The date "${dateText.trim()}" doesn't fit the date format.` : "The date is missing.");

    const reference = mapping.referenceColumn === null ? "" : clean(r[mapping.referenceColumn]);
    const description = clean(r[mapping.descriptionColumn]) || reference || "(no description)";
    out.rows.push({
      row,
      date,
      description: description.slice(0, 500),
      reference: reference ? reference.slice(0, 100) : null,
      amount: amount.toFixed(4),
    });
  });
  return out;
}

const HEADER_HINTS: Record<"date" | "description" | "reference" | "amount" | "in" | "out", RegExp> = {
  date: /date/i,
  description: /desc|detail|narrat|memo|payee|particular|transaction$/i,
  reference: /ref|cheque|check\s*(no|num)|^id$/i,
  amount: /^amount|amount$|value/i,
  in: /credit|money\s*in|paid\s*in|deposit|receipt/i,
  out: /debit|money\s*out|paid\s*out|withdraw|payment/i,
};

/** A first guess at the mapping from the header names and the first rows, for the user to correct. */
export function guessMapping(cells: string[][]): CsvMapping {
  const first = cells[0] ?? [];
  const hasHeader = first.length > 0 && first.every((c) => c.trim() === "" || !/^[\d\s.,\-/()$€£+]+$/.test(c.trim()));
  const find = (re: RegExp) => {
    const i = hasHeader ? first.findIndex((c) => re.test(c.trim())) : -1;
    return i < 0 ? null : i;
  };
  const inColumn = find(HEADER_HINTS.in);
  const outColumn = find(HEADER_HINTS.out);
  const amountColumn = find(HEADER_HINTS.amount);
  const split = amountColumn === null && inColumn !== null && outColumn !== null && inColumn !== outColumn;
  const dateColumn = find(HEADER_HINTS.date) ?? 0;

  const sample = cells.slice(hasHeader ? 1 : 0, 25).map((r) => (r[dateColumn] ?? "").trim());
  const fits = (f: DateFormat) => sample.filter((s) => s && parseStatementDate(s, f)).length;
  const dateFormat = [...DATE_FORMATS].sort((a, b) => fits(b) - fits(a))[0];

  return {
    hasHeader,
    dateColumn,
    dateFormat,
    descriptionColumn: find(HEADER_HINTS.description) ?? Math.min(1, Math.max(0, first.length - 1)),
    referenceColumn: find(HEADER_HINTS.reference),
    amountMode: split ? "split" : "single",
    amountColumn: split ? null : (amountColumn ?? Math.max(0, first.length - 1)),
    flipSign: false,
    inColumn: split ? inColumn : null,
    outColumn: split ? outColumn : null,
    decimal: ".",
  };
}
