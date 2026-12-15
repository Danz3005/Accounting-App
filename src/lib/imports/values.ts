import Decimal from "decimal.js";

// Reading dates and amounts typed in an uploaded CSV file, and decoding the
// file itself. Pure (no database, no Node APIs): the import pages preview a
// file in the browser with the same code the server imports it with.

export const DATE_FORMATS = ["dmy", "mdy", "ymd", "dmony"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];

export const DATE_FORMAT_LABELS: Record<DateFormat, string> = {
  dmy: "Day / Month / Year (31/01/2026)",
  mdy: "Month / Day / Year (01/31/2026)",
  ymd: "Year - Month - Day (2026-01-31)",
  dmony: "Day Month Year (31 Jan 2026)",
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** A real calendar date as YYYY-MM-DD, or null. Two-digit years are 20xx. */
export function isoDate(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (!(y >= 1900 && y <= 2200 && m >= 1 && m <= 12 && d >= 1 && d <= 31)) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** A date in a file as YYYY-MM-DD, or null when it doesn't fit the format. A time of day after it is ignored. */
export function parseDate(text: string, format: DateFormat): string | null {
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
 * An amount in a file as a signed decimal string, or null when the cell is
 * blank. Understands currency symbols, thousands separators, a decimal
 * comma, (brackets), a leading or trailing minus and CR / DR. Throws when
 * the text is not an amount. Never goes through a JS number.
 */
export function parseAmount(text: string, decimal: "." | ","): string | null {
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

/**
 * Decodes an uploaded text file. Older programs still write Windows-1252:
 * text that is not valid UTF-8 is read that way instead of losing its accents.
 */
export function decodeTextFile(bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
