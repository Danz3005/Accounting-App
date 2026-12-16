import { describe, expect, it } from "vitest";
import { dateRangeBounds, parseDateRange } from "@/lib/dates";

describe("date range presets", () => {
  it("gives calendar bounds counted from today", () => {
    expect(dateRangeBounds("this-month", "2026-02-14")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(dateRangeBounds("last-month", "2026-01-31")).toEqual({ from: "2025-12-01", to: "2025-12-31" });
    expect(dateRangeBounds("this-quarter", "2026-12-09")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(dateRangeBounds("this-quarter", "2026-04-01")).toEqual({ from: "2026-04-01", to: "2026-06-30" });
    expect(dateRangeBounds("this-year", "2026-07-04")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(dateRangeBounds("all", "2026-07-04")).toEqual({});
  });

  it("falls back to all time for unknown values", () => {
    expect(parseDateRange("this-year")).toBe("this-year");
    expect(parseDateRange("bogus")).toBe("all");
    expect(parseDateRange(undefined)).toBe("all");
  });
});
