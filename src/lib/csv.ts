import Decimal from "decimal.js";

// CSV files for spreadsheets: RFC 4180 quoting, CRLF line ends and a UTF-8
// byte-order mark so Excel reads accents correctly.
//
// Text that a spreadsheet would run as a formula (starting with = + - @, a
// tab or a carriage return) is prefixed with ' so it stays text. Plain
// numbers, such as -120.00, are left alone: they are data, not formulas.

export type CsvValue = string | number | boolean | Decimal | null | undefined;

const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: CsvValue): string {
  if (value === null || value === undefined) return "";
  let text = value instanceof Decimal ? value.toFixed() : String(value);
  if (typeof value === "string" && FORMULA_START.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const GUARDED = /^'(?=[=+\-@\t\r])/;

/**
 * Undoes csvCell's formula guard when a file comes back in: "'+60 12-345"
 * is "+60 12-345" again. Spreadsheets drop a typed apostrophe when they save
 * a CSV, so one in front of = + - @ is always the guard.
 */
export function unguardCell(text: string): string {
  return text.replace(GUARDED, "");
}

export function toCsv(headers: string[], rows: CsvValue[][]): string {
  const lines = [headers, ...rows].map((r) => r.map(csvCell).join(","));
  return `﻿${lines.join("\r\n")}\r\n`;
}

/** A stored amount ("120.0000") as plain money for a spreadsheet ("120.00"); keeps extra places if used. */
export function csvMoney(value: string | Decimal | null | undefined): string {
  if (value === null || value === undefined) return "";
  const d = new Decimal(value);
  return d.toFixed(Math.max(2, d.decimalPlaces()));
}

/** A quantity without trailing zeros ("2.5000" → "2.5"). */
export function csvQty(value: string | Decimal | null | undefined): string {
  if (value === null || value === undefined) return "";
  return new Decimal(value).toFixed();
}

// ---------------------------------------------------------------------------
// Reading CSV (record imports and the opening trial balance file). Pure, so
// the browser preview and the server import read a file the same way.
// ---------------------------------------------------------------------------

export type CsvDelimiter = "," | ";" | "\t";

/** The separator that splits the first line into the most columns (quotes respected). */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts: Record<CsvDelimiter, number> = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text.replace(/^\uFEFF/, "")) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) {
      if (counts[","] + counts[";"] + counts["\t"] > 0) break; // skip leading blank lines
    } else if (!quoted && (ch === "," || ch === ";" || ch === "\t")) counts[ch]++;
  }
  if (counts[";"] > counts[","] && counts[";"] >= counts["\t"]) return ";";
  if (counts["\t"] > counts[","]) return "\t";
  return ",";
}

/**
 * Splits CSV text into rows of cells: RFC 4180 quoting ("" inside quotes,
 * line breaks inside quotes), CRLF / LF / CR line ends, an optional
 * byte-order mark. Cells are returned as written (not trimmed); blank lines
 * come back as a row with one empty cell, so row numbers match the file.
 */
export function parseCsv(text: string, opts: { delimiter?: CsvDelimiter } = {}): string[][] {
  const src = text.replace(/^\uFEFF/, "");
  const delimiter = opts.delimiter ?? detectDelimiter(src);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
  };
  while (i < src.length) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else cell += ch;
      i++;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      endRow();
    } else cell += ch;
    i++;
  }
  // The last line, unless the file ended with a line break.
  if (cell !== "" || row.length > 0) endRow();
  return rows;
}
