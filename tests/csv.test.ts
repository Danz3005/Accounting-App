import { describe, expect, it } from "vitest";
import { detectDelimiter, parseCsv, toCsv } from "@/lib/csv";
import { guessMapping, mapStatementRows } from "@/lib/banking/mapping";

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

  it("guesses a mapping from the header and the dates", () => {
    const single = parseCsv("Date,Reference,Description,Amount\n31/01/2026,R1,Rent,-200.00\n15/02/2026,,Sale,50.00\n");
    const guess = guessMapping(single);
    expect(guess).toMatchObject({
      hasHeader: true,
      dateColumn: 0,
      dateFormat: "dmy",
      descriptionColumn: 2,
      referenceColumn: 1,
      amountMode: "single",
      amountColumn: 3,
    });
    expect(mapStatementRows(single, guess).rows.map((r) => r.amount)).toEqual(["-200.0000", "50.0000"]);

    const split = guessMapping(parseCsv("Posting Date,Details,Money Out,Money In\n2026-01-31,Rent,200.00,\n"));
    expect(split).toMatchObject({ dateFormat: "ymd", amountMode: "split", outColumn: 2, inColumn: 3, descriptionColumn: 1 });

    const bare = guessMapping(parseCsv("01/31/2026,Rent,-200.00\n02/15/2026,Sale,50.00\n"));
    expect(bare).toMatchObject({ hasHeader: false, dateFormat: "mdy", amountColumn: 2 });
  });
});
