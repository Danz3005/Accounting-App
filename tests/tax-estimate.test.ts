/**
 * The tax & zakat estimate: a calculator on the year's profit, with the
 * reliefs and limits of the CmPro workbook.
 */
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createEntry, LedgerError, trialBalance } from "@/lib/ledger";
import { money } from "@/lib/money";
import { EMPTY_INPUTS, EstimateInputError, estimateTax, getTaxEstimate, RELIEFS, saveTaxEstimate, yearProfit, type EstimateInputs } from "@/lib/tax-estimate";
import { db, freshCompany } from "./helpers";

const inputs = (patch: Partial<EstimateInputs> = {}): EstimateInputs => ({ ...EMPTY_INPUTS, ...patch });
const two = (v: string) => money(v).toFixed(2);
const allowed = (result: ReturnType<typeof estimateTax>, key: string) => two(result.reliefs.find((l) => l.key === key)!.allowed);

describe("the reliefs", () => {
  it("are the workbook's 25 items", () => {
    expect([...new Set(RELIEFS.map((r) => r.item))]).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(new Set(RELIEFS.map((r) => r.key)).size).toBe(RELIEFS.length);
    // Everyone gets the first one; nothing typed.
    const none = estimateTax("0", inputs());
    expect(two(none.totalReliefs)).toBe("9000.00");
    expect(allowed(none, "self")).toBe("9000.00");
  });

  it("are limited one by one", () => {
    const r = estimateTax("0", inputs({ reliefs: { lifestyle: "3,000", education_fees: "6999.99", socso: "250.01", sports: "500" } }));
    expect(allowed(r, "lifestyle")).toBe("2500.00");
    expect(r.reliefs.find((l) => l.key === "lifestyle")?.note).toBe("Limited");
    expect(allowed(r, "education_fees")).toBe("6999.99");
    expect(allowed(r, "socso")).toBe("250.00");
    expect(allowed(r, "sports")).toBe("500.00");
    expect(two(r.totalReliefs)).toBe("19249.99");
  });

  it("share one limit across serious disease, fertility, vaccination and examination", () => {
    const r = estimateTax(
      "0",
      inputs({ reliefs: { medical_serious: "7000", medical_vaccination: "1500", medical_examination: "800", medical_fertility: "300" } }),
    );
    // 7,000 + 300, then vaccination has its own 1,000 but only 700 is left, and the examination gets nothing.
    expect(["medical_serious", "medical_fertility", "medical_vaccination", "medical_examination"].map((k) => allowed(r, k))).toEqual([
      "7000.00",
      "300.00",
      "700.00",
      "0.00",
    ]);
    expect(two(r.totalReliefs)).toBe("17000.00");
    // On their own, vaccination and examination stop at 1,000 each.
    const small = estimateTax("0", inputs({ reliefs: { medical_vaccination: "1200", medical_examination: "1000" } }));
    expect([allowed(small, "medical_vaccination"), allowed(small, "medical_examination")]).toEqual(["1000.00", "1000.00"]);
  });

  it("count children, and share the parents' relief between the people claiming", () => {
    const r = estimateTax(
      "0",
      inputs({ reliefs: { child_under_18: "3", child_studying_diploma: "2", disabled_child: "1", parent_mother: "1", parent_father: "2" } }),
    );
    expect(allowed(r, "child_under_18")).toBe("6000.00");
    expect(allowed(r, "child_studying_diploma")).toBe("16000.00");
    expect(allowed(r, "disabled_child")).toBe("6000.00");
    expect([allowed(r, "parent_mother"), allowed(r, "parent_father")]).toEqual(["1500.00", "750.00"]);
    // Three people sharing 1,500 get 500 each.
    expect(allowed(estimateTax("0", inputs({ reliefs: { parent_mother: "3" } })), "parent_mother")).toBe("500.00");
  });

  it("take the parents' relief one way or the other, whichever is worth more", () => {
    const both = { parent_mother: "1", parent_father: "2" };
    const small = estimateTax("0", inputs({ reliefs: { ...both, parents_medical: "2000" } }));
    expect([allowed(small, "parents_medical"), allowed(small, "parent_mother"), allowed(small, "parent_father")]).toEqual(["0.00", "1500.00", "750.00"]);
    expect(two(small.totalReliefs)).toBe("11250.00");
    const large = estimateTax("0", inputs({ reliefs: { ...both, parents_medical: "9000" } }));
    expect([allowed(large, "parents_medical"), allowed(large, "parent_mother"), allowed(large, "parent_father")]).toEqual(["5000.00", "0.00", "0.00"]);
    expect(two(large.totalReliefs)).toBe("14000.00");
  });

  it("refuse what is not a figure", () => {
    const bad: Array<Record<string, string>> = [{ lifestyle: "-1" }, { lifestyle: "abc" }, { lifestyle: "1.234" }, { child_under_18: "1.5" }, { child_under_18: "100" }];
    for (const reliefs of bad) {
      expect(() => estimateTax("0", inputs({ reliefs }))).toThrow(EstimateInputError);
    }
    expect(() => estimateTax("0", inputs({ zakatRate: "101" }))).toThrow(EstimateInputError);
    expect(() => estimateTax("0", inputs({ taxCharged: "-5" }))).toThrow(EstimateInputError);
    // A key that is not a relief is ignored.
    expect(two(estimateTax("0", inputs({ reliefs: { nonsense: "5000" } })).totalReliefs)).toBe("9000.00");
  });
});

describe("the estimate", () => {
  it("follows the workbook's example: 78,000 chargeable, 6,080 tax", () => {
    // 87,000 profit less the 9,000 everyone gets. First 70,000 -> 4,400, the other 8,000 at 21% -> 1,680.
    const r = estimateTax("87000.0000", inputs({ zakatRate: "2.5", taxCharged: "6,080", zakatPaid: "1000" }));
    expect(two(r.zakatDue)).toBe("2175.00");
    expect(two(r.profitAfterZakat)).toBe("84825.00");
    expect(two(r.chargeableIncome)).toBe("78000.00");
    expect(two(r.taxCharged)).toBe("6080.00");
    expect(two(r.taxPayable)).toBe("5080.00");
    // Zakat paid above the tax leaves nothing to pay, never a negative.
    expect(two(estimateTax("87000", inputs({ taxCharged: "6080", zakatPaid: "7000" })).taxPayable)).toBe("0.00");
  });

  it("charges no zakat on a loss and shows the chargeable income below zero", () => {
    const r = estimateTax("-1500.0000", inputs({ zakatRate: "2.5" }));
    expect(two(r.zakatDue)).toBe("0.00");
    expect(two(r.profitAfterZakat)).toBe("-1500.00");
    expect(two(r.chargeableIncome)).toBe("-10500.00");
    expect(two(r.taxPayable)).toBe("0.00");
    // Zakat is rounded half up to cents.
    expect(two(estimateTax("1000.20", inputs({ zakatRate: "2.5" })).zakatDue)).toBe("25.01");
  });

  it("reads the year's profit from the ledger and keeps what was typed", async () => {
    const { companyId, cash, revenue, rent } = await freshCompany();
    const post = (date: string, debit: number, credit: number, amount: string) =>
      createEntry(db, companyId, { date, description: "Test", lines: [{ accountId: debit, debit: amount }, { accountId: credit, credit: amount }] }, { post: true });
    await post("2026-03-10", cash, revenue, "100000.00");
    await post("2026-06-30", rent, cash, "13000.00");
    expect(two(await yearProfit(db, companyId, 2026))).toBe("87000.00");

    const blank = await getTaxEstimate(db, companyId, 2026);
    expect([blank.saved, two(blank.result.profit), two(blank.result.chargeableIncome), blank.inputs]).toEqual([false, "87000.00", "78000.00", EMPTY_INPUTS]);

    await saveTaxEstimate(db, companyId, 2026, inputs({ zakatRate: "2.50", taxCharged: "6080", zakatPaid: "1,000", reliefs: { lifestyle: "3000", child_under_18: "2", sports: "" } }));
    const saved = await getTaxEstimate(db, companyId, 2026);
    expect(saved.saved).toBe(true);
    expect(saved.inputs).toEqual({ zakatRate: "2.5", taxCharged: "6080.00", zakatPaid: "1000.00", reliefs: { lifestyle: "3000.00", child_under_18: "2" } });
    expect([two(saved.result.zakatDue), two(saved.result.totalReliefs), two(saved.result.chargeableIncome), two(saved.result.taxPayable)]).toEqual([
      "2175.00",
      "15500.00",
      "71500.00",
      "5080.00",
    ]);
    // Saving again replaces the year; other years and other companies are their own.
    await saveTaxEstimate(db, companyId, 2026, inputs({ taxCharged: "100" }));
    const again = await getTaxEstimate(db, companyId, 2026);
    expect(again.inputs).toEqual({ zakatRate: "", taxCharged: "100.00", zakatPaid: "", reliefs: {} });
    const [[{ n }]] = (await getPool().query("SELECT COUNT(*) AS n FROM tax_estimates WHERE company_id = ?", [companyId])) as unknown as [[{ n: number }]];
    expect(Number(n)).toBe(1);
    expect((await getTaxEstimate(db, companyId, 2025)).saved).toBe(false);
    expect(two((await getTaxEstimate(db, companyId, 2025)).result.profit)).toBe("0.00");
    const other = await freshCompany();
    expect((await getTaxEstimate(db, other.companyId, 2026)).saved).toBe(false);

    // It posts nothing: the books are as they were.
    const tb = await trialBalance(db, companyId, { asOf: "2026-12-31" });
    expect(two(tb.totalDebit)).toBe("100000.00");

    const refuse = async (p: Promise<unknown>) => {
      const err = await p.then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(LedgerError);
      expect((err as LedgerError).code).toBe("VALIDATION");
    };
    await refuse(saveTaxEstimate(db, companyId, 2026, inputs({ reliefs: { lifestyle: "lots" } })));
    await refuse(saveTaxEstimate(db, companyId, 20260, inputs()));
    await expect(getPool().query("UPDATE tax_estimates SET zakat_rate = 150 WHERE company_id = ?", [companyId])).rejects.toThrow(/tax_estimates_rate_chk|CONSTRAINT/);
  });
});
