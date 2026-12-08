import Decimal from "decimal.js";
import { z } from "zod";
import { isoDate, parseStatementAmount, type MappedStatement } from "./mapping";

// Statement files that describe themselves: OFX / QFX (Open Financial
// Exchange, what most banks call "Money" or "Quicken Web Connect") and QIF
// (Quicken Interchange Format). Pure, like mapping.ts: the import page reads
// a file in the browser with the same code the server imports it with.
//
// Both end up as the same statement rows a CSV file gives, so everything
// after reading (duplicates, matching, reconciliation) is unchanged.

export const STATEMENT_FORMATS = ["csv", "ofx", "qif"] as const;
export type StatementFormat = (typeof STATEMENT_FORMATS)[number];

export const STATEMENT_FORMAT_LABELS: Record<StatementFormat, string> = {
  csv: "CSV",
  ofx: "OFX / QFX",
  qif: "QIF",
};

/** What the file says about itself. Shown to the user; only the currency is checked. */
export interface StatementInfo {
  /** The account number in the file, as the bank wrote it. */
  account: string | null;
  currency: string | null;
  from: string | null;
  to: string | null;
  closingBalance: string | null;
  closingDate: string | null;
  /** Things left out on purpose, in words (for example investment transactions). */
  notes: string[];
}

export interface ParsedStatement extends MappedStatement {
  format: StatementFormat;
  /** The whole file can't be used (for example it holds two accounts). */
  fileError: string | null;
  info: StatementInfo;
}

const noInfo = (): StatementInfo => ({
  account: null,
  currency: null,
  from: null,
  to: null,
  closingBalance: null,
  closingDate: null,
  notes: [],
});

/** OFX has an <OFX> element, QIF starts with a "!" header line; anything else is read as CSV. */
export function detectStatementFormat(text: string): StatementFormat {
  const head = text.replace(/^﻿/, "").slice(0, 20_000);
  if (/<OFX[\s>]/i.test(head)) return "ofx";
  const first = head.split(/\r\n|\r|\n/).find((l) => l.trim() !== "") ?? "";
  if (/^!(Type:|Account\b|Option:|Clear:)/i.test(first.trim())) return "qif";
  return "csv";
}

const clean = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim();

function describe(parts: Array<string | null | undefined>, fallback: string): string {
  const seen: string[] = [];
  for (const p of parts.map(clean)) {
    if (p && !seen.some((s) => s.toLowerCase() === p.toLowerCase())) seen.push(p);
  }
  return (seen.join(" · ") || fallback).slice(0, 500);
}

// ---------------------------------------------------------------------------
// OFX / QFX
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi, (whole, name: string) => {
    if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? whole;
    const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** The text of a leaf element. Works for SGML (no closing tag) and XML alike. */
function ofxField(block: string, tag: string): string | null {
  const m = new RegExp(`<${tag}>([^<\\r\\n]*)`, "i").exec(block);
  if (!m) return null;
  const value = clean(decodeEntities(m[1]));
  return value === "" ? null : value;
}

function ofxBlocks(text: string, tag: string, stop: string[] = []): string[] {
  // Aggregates must be closed, but files in the wild sometimes aren't: the next opening tag also ends one.
  const ends = [`</${tag}>`, `<${tag}>`, ...stop].map((e) => e.replace(/[/]/g, "\\/")).join("|");
  const re = new RegExp(`<${tag}>([\\s\\S]*?)(?=${ends}|$)`, "gi");
  return [...text.matchAll(re)].map((m) => m[1]);
}

/** YYYYMMDD, optionally followed by a time and a time zone, as the date the bank wrote. */
function ofxDate(text: string | null): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(text ?? "");
  return m ? isoDate(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

/** An OFX amount: signed, a point or a comma as the decimal mark, no thousands separators. Never a JS number. */
function ofxAmount(text: string | null): Decimal | null {
  let t = (text ?? "").replace(/\s/g, "").replace(",", ".");
  const negative = t.startsWith("-");
  if (t.startsWith("-") || t.startsWith("+")) t = t.slice(1);
  if (t.startsWith(".")) t = `0${t}`;
  if (!/^\d{1,15}(\.\d{0,4})?$/.test(t)) return null;
  const d = new Decimal(t);
  return negative ? d.neg() : d;
}

export function parseOfx(source: string): ParsedStatement {
  const out: ParsedStatement = {
    format: "ofx",
    rows: [],
    errors: [],
    blank: 0,
    fileError: null,
    info: noInfo(),
  };
  let text = source.replace(/^﻿/, "");
  // CDATA holds plain text: escape it so it reads like any other value.
  text = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, body: string) =>
    body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );
  const start = text.search(/<OFX[\s>]/i);
  if (start < 0) {
    out.fileError = "This is not an OFX file.";
    return out;
  }
  text = text.slice(start);

  // One statement per account: bank (STMTRS) or credit card (CCSTMTRS).
  let statements = [...ofxBlocks(text, "STMTRS"), ...ofxBlocks(text, "CCSTMTRS")];
  if (statements.length === 0) statements = [text];
  const withRows = statements.filter((s) => /<STMTTRN>/i.test(s));
  const accounts = new Set(withRows.map((s) => ofxField(s, "ACCTID") ?? ""));
  if (withRows.length > 1 && accounts.size > 1) {
    out.fileError = "This file holds statements of more than one account. Download one account at a time.";
    return out;
  }
  if (/<INVSTMTRS>/i.test(text)) out.info.notes.push("Investment statements in the file are left out.");
  const first = withRows[0] ?? statements[0];
  out.info.account = ofxField(first, "ACCTID");
  out.info.currency = ofxField(first, "CURDEF")?.toUpperCase() ?? null;
  out.info.from = ofxDate(ofxField(first, "DTSTART"));
  out.info.to = ofxDate(ofxField(first, "DTEND"));
  const balance = ofxBlocks(first, "LEDGERBAL")[0];
  if (balance) {
    out.info.closingBalance = ofxAmount(ofxField(balance, "BALAMT"))?.toFixed(4) ?? null;
    out.info.closingDate = ofxDate(ofxField(balance, "DTASOF"));
  }

  let n = 0;
  for (const statement of withRows) {
    for (const trn of ofxBlocks(statement, "STMTTRN", ["</BANKTRANLIST>"])) {
      const row = ++n;
      const fail = (message: string) => out.errors.push({ row, message });
      const amount = ofxAmount(ofxField(trn, "TRNAMT"));
      if (!amount) {
        fail("The amount is not a number.");
        continue;
      }
      if (amount.isZero()) {
        out.blank++;
        continue;
      }
      const posted = ofxField(trn, "DTPOSTED");
      const date = ofxDate(posted);
      if (!date) {
        fail(posted ? `The date "${posted}" is not a date.` : "The date is missing.");
        continue;
      }
      const reference = ofxField(trn, "CHECKNUM") ?? ofxField(trn, "REFNUM");
      out.rows.push({
        row,
        date,
        description: describe(
          [ofxField(trn, "NAME"), ofxField(trn, "MEMO")],
          reference ?? ofxField(trn, "TRNTYPE") ?? "(no description)",
        ),
        reference: reference ? reference.slice(0, 100) : null,
        amount: amount.toFixed(4),
      });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// QIF
// ---------------------------------------------------------------------------

// QIF doesn't say how its dates and numbers are written, so the user confirms.
export const QIF_DATE_FORMATS = ["mdy", "dmy", "ymd"] as const;
export type QifDateFormat = (typeof QIF_DATE_FORMATS)[number];

export const qifOptionsSchema = z.object({
  dateFormat: z.enum(QIF_DATE_FORMATS),
  decimal: z.enum([".", ","]),
});
export type QifOptions = z.infer<typeof qifOptionsSchema>;

/** Sections that hold money moving on one account. Everything else (categories, investments...) is not a statement. */
const QIF_STATEMENT_TYPES = new Set(["bank", "cash", "ccard", "oth a", "oth l"]);

/**
 * A QIF date: 1/31/2026, 31.01.26, 2026-01-31, and Quicken's 1/31'26 (an
 * apostrophe marks the 2000s). Other two-digit years are 19xx from 70 on.
 */
export function parseQifDate(text: string, format: QifDateFormat): string | null {
  const m = /^(\d{1,4})[/\-.](\d{1,2})([/\-.'])(\d{1,4})$/.exec(text.replace(/\s+/g, ""));
  if (!m) return null;
  const year = (digits: string, apostrophe: boolean) => {
    const y = Number(digits);
    if (digits.length > 2) return digits.length === 4 ? y : NaN;
    return apostrophe || y < 70 ? 2000 + y : 1900 + y;
  };
  if (format === "ymd") {
    if (m[1].length !== 4 || m[4].length > 2) return null;
    return isoDate(Number(m[1]), Number(m[2]), Number(m[4]));
  }
  if (m[1].length > 2) return null;
  const y = year(m[4], m[3] === "'");
  if (Number.isNaN(y)) return null;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return format === "dmy" ? isoDate(y, b, a) : isoDate(y, a, b);
}

interface QifRecord {
  row: number;
  fields: Map<string, string>;
}

/** The transactions of the statement sections, plus what was left out. */
function qifRecords(source: string): {
  records: QifRecord[];
  accounts: number;
  notes: string[];
} {
  const records: QifRecord[] = [];
  const notes: string[] = [];
  const accountsWithRows = new Set<number>();
  let account = 0;
  let section: "statement" | "account" | "other" = "other";
  let current: QifRecord | null = null;
  let investments = false;
  source
    .replace(/^﻿/, "")
    .split(/\r\n|\r|\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === "") return;
      if (line.startsWith("!")) {
        current = null;
        const type = /^!Type:(.*)$/i.exec(line)?.[1].trim().toLowerCase();
        if (/^!Account/i.test(line)) {
          account++;
          section = "account";
        } else if (type !== undefined) {
          section = QIF_STATEMENT_TYPES.has(type) ? "statement" : "other";
          if (type === "invst") investments = true;
        }
        return;
      }
      if (line === "^") {
        if (section === "statement" && current) {
          records.push(current);
          accountsWithRows.add(account);
        }
        current = null;
        return;
      }
      if (section !== "statement") return;
      current ??= { row: index + 1, fields: new Map() };
      // The first of each letter counts: split lines repeat S, E and $, never D, T, P, M or N.
      const key = line[0].toUpperCase();
      if (!current.fields.has(key)) current.fields.set(key, line.slice(1).trim());
    });
  if (investments) notes.push("Investment transactions in the file are left out.");
  return { records, accounts: accountsWithRows.size, notes };
}

export function parseQif(source: string, options: QifOptions): ParsedStatement {
  const out: ParsedStatement = {
    format: "qif",
    rows: [],
    errors: [],
    blank: 0,
    fileError: null,
    info: noInfo(),
  };
  const { records, accounts, notes } = qifRecords(source);
  out.info.notes = notes;
  if (accounts > 1) {
    out.fileError = "This file holds more than one account. Export one account at a time.";
    return out;
  }
  for (const { row, fields } of records) {
    const fail = (message: string) => out.errors.push({ row, message });
    let amount: Decimal;
    try {
      amount = new Decimal(parseStatementAmount(fields.get("T") ?? fields.get("U") ?? "", options.decimal) ?? 0);
    } catch {
      fail("The amount is not a number.");
      continue;
    }
    if (amount.isZero()) {
      out.blank++;
      continue;
    }
    const dateText = fields.get("D") ?? "";
    const date = parseQifDate(dateText, options.dateFormat);
    if (!date) {
      fail(dateText ? `The date "${dateText}" doesn't fit the date format.` : "The date is missing.");
      continue;
    }
    // N is a cheque or reference number, but also words like DEP or ATM: only numbers are a reference.
    const number = clean(fields.get("N"));
    const reference = /\d/.test(number) ? number.slice(0, 100) : null;
    out.rows.push({
      row,
      date,
      description: describe([fields.get("P"), fields.get("M")], reference ?? (number || "(no description)")),
      reference,
      amount: amount.toFixed(4),
    });
  }
  return out;
}

/**
 * A first guess at how a QIF file writes dates and numbers. `ambiguous` is
 * true when another day / month order fits the dates just as well: the user
 * has to say which it is.
 */
export function guessQifOptions(source: string): {
  options: QifOptions;
  ambiguous: boolean;
} {
  const { records } = qifRecords(source);
  const dates = records.map((r) => r.fields.get("D") ?? "").filter(Boolean);
  const fits = (f: QifDateFormat) => dates.filter((d) => parseQifDate(d, f)).length;
  const ranked = [...QIF_DATE_FORMATS].sort((a, b) => fits(b) - fits(a));
  const amounts = records.map((r) => (r.fields.get("T") ?? r.fields.get("U") ?? "").replace(/\s/g, ""));
  const comma = amounts.filter((a) => /,\d{1,2}$/.test(a)).length;
  const point = amounts.filter((a) => /\.\d{1,2}$/.test(a)).length;
  return {
    options: { dateFormat: ranked[0], decimal: comma > point ? "," : "." },
    ambiguous: dates.length > 0 && fits(ranked[0]) === fits(ranked[1]),
  };
}

/**
 * Decodes a statement file. Banks still write OFX and QIF in Windows-1252:
 * text that is not valid UTF-8 is read that way instead of losing its accents.
 */
export function decodeStatementFile(bytes: ArrayBuffer | Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}
