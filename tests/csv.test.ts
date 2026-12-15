import { describe, expect, it } from "vitest";
import { detectDelimiter, parseCsv, toCsv, unguardCell } from "@/lib/csv";
import { parseAmount, parseDate } from "@/lib/imports/values";

describe("reading CSV", () => {
  it("splits plain rows and drops only the final line break", () => {
    expect(parseCsv("a,b,c\n1,2,3\n")).toEqual([
      ["a", "b", "c"],
      ["1", "2", "3"],
    ]);
    expect(parseCsv("a,b\r\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("a\rb\r")).toEqual([["a"], ["b"]]);
    expect(parseCsv("")).toEqual([]);
  });

  it("keeps blank lines and empty cells, so row numbers match the file", () => {
    expect(parseCsv("a,b\n\n1,\n,2\n")).toEqual([["a", "b"], [""], ["1", ""], ["", "2"]]);
  });

  it("reads quoted cells with separators, quotes and line breaks inside", () => {
    expect(parseCsv('date,text,amount\n2026-01-05,"Smith, ""Bob""",10\n2026-01-06,"line 1\nline 2",20\n')).toEqual([
      ["date", "text", "amount"],
      ["2026-01-05", 'Smith, "Bob"', "10"],
      ["2026-01-06", "line 1\nline 2", "20"],
    ]);
    // A quote in the middle of an unquoted cell is just a character.
    expect(parseCsv('5" pipe,1\n')).toEqual([['5" pipe', "1"]]);
  });

  it("ignores a byte-order mark", () => {
    expect(parseCsv("﻿Date,Amount\n2026-01-05,1\n")[0]).toEqual(["Date", "Amount"]);
  });

  it("detects commas, semicolons and tabs", () => {
    expect(detectDelimiter("a,b,c\n")).toBe(",");
    expect(detectDelimiter("a;b;c\n1,5;2;3\n")).toBe(";");
    expect(detectDelimiter("a\tb\tc\n")).toBe("\t");
    expect(detectDelimiter('"x;y",b,c\n')).toBe(",");
    expect(parseCsv("Datum;Betrag\n05.01.2026;1.234,56\n")).toEqual([
      ["Datum", "Betrag"],
      ["05.01.2026", "1.234,56"],
    ]);
    expect(parseCsv("a\tb\n1\t2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
  });

  it("reads back what toCsv writes", () => {
    const rows = [
      ["2026-01-05", 'Smith, "Bob"', "-120.00"],
      ["2026-01-06", "two\nlines", "42"],
      ["2026-01-07", "", "0.10"],
    ];
    expect(parseCsv(toCsv(["Date", "Description", "Amount"], rows))).toEqual([["Date", "Description", "Amount"], ...rows]);
  });

  it("takes off the formula guard toCsv puts on text, and nothing else", () => {
    const text = ["+60 12-345 6789", "=SUM(A1)", "-", "@home", "-120.00", "'quoted'", "plain"];
    const [, written] = parseCsv(toCsv(["A", "B", "C", "D", "E", "F", "G"], [text]));
    expect(written).toEqual(["'+60 12-345 6789", "'=SUM(A1)", "'-", "'@home", "-120.00", "'quoted'", "plain"]);
    expect(written.map(unguardCell)).toEqual(text);
  });
});

describe("reading values from a file", () => {
  it("reads amounts as files write them, without floating point", () => {
    expect(parseAmount("1,234.56", ".")).toBe("1234.5600");
    expect(parseAmount("-1234.5", ".")).toBe("-1234.5000");
    expect(parseAmount("(200.00)", ".")).toBe("-200.0000");
    expect(parseAmount("$ 50.00", ".")).toBe("50.0000");
    expect(parseAmount("-$50.00", ".")).toBe("-50.0000");
    expect(parseAmount("€ 1.300,50", ",")).toBe("1300.5000");
    expect(parseAmount("12,50-", ",")).toBe("-12.5000");
    expect(parseAmount("75.00 DR", ".")).toBe("-75.0000");
    expect(parseAmount("75.00CR", ".")).toBe("75.0000");
    expect(parseAmount("0.10", ".")).toBe("0.1000");
    expect(parseAmount("  ", ".")).toBeNull();
    expect(() => parseAmount("abc", ".")).toThrow();
    expect(() => parseAmount("1.2.3", ".")).toThrow();
  });

  it("reads dates in the chosen format only", () => {
    expect(parseDate("31/01/2026", "dmy")).toBe("2026-01-31");
    expect(parseDate("01/31/2026", "mdy")).toBe("2026-01-31");
    expect(parseDate("2026-01-31", "ymd")).toBe("2026-01-31");
    expect(parseDate("2026-01-31 14:05:00", "ymd")).toBe("2026-01-31");
    expect(parseDate("5.1.26", "dmy")).toBe("2026-01-05");
    expect(parseDate("31 Jan 2026", "dmony")).toBe("2026-01-31");
    expect(parseDate("5-January-26", "dmony")).toBe("2026-01-05");
    expect(parseDate("31/01/2026", "mdy")).toBeNull(); // month 31
    expect(parseDate("30/02/2026", "dmy")).toBeNull();
    expect(parseDate("31/01/2026", "ymd")).toBeNull();
    expect(parseDate("soon", "dmy")).toBeNull();
  });
});
