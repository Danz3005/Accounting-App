import { describe, expect, it } from "vitest";
import { trend, trendDate } from "@/lib/trend";

describe("stat card trends", () => {
  it("gives the change and its percentage of the earlier figure, rounded half up", () => {
    expect(trend("150.1900", "100.0000")).toEqual({ change: "50.19", percent: "50.2", direction: "up" });
    expect(trend("90", "120")).toEqual({ change: "-30", percent: "-25.0", direction: "down" });
    expect(trend("100.05", "100")).toMatchObject({ percent: "0.1" });
  });

  it("measures the percentage against the size of a negative earlier figure", () => {
    // From -200 to -100 is up by 100, which is half of 200.
    expect(trend("-100", "-200")).toEqual({ change: "100", percent: "50.0", direction: "up" });
  });

  it("has no percentage when the earlier figure was zero", () => {
    expect(trend("150.19", "0")).toEqual({ change: "150.19", percent: null, direction: "up" });
    expect(trend("0", "0")).toEqual({ change: "0", percent: null, direction: "flat" });
  });

  it("never shows a tiny fall as -0.0%", () => {
    expect(trend("99999.99", "100000")).toMatchObject({ percent: "0.0", direction: "down" });
  });

  it("works with counts", () => {
    expect(trend(3, 2)).toEqual({ change: "1", percent: "50.0", direction: "up" });
  });

  it("compares with 30 days earlier", () => {
    expect(trendDate("2026-12-08")).toBe("2026-11-08");
    expect(trendDate("2026-03-01")).toBe("2026-01-30");
  });
});
