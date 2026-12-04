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
