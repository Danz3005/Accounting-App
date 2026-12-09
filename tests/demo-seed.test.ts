/**
 * The demo data (`scripts/demo-data.ts`, `npm run db:seed-demo`): built once
 * on a fresh company, then every reconciliation the app promises is checked.
 * The seed goes through the same functions as the screens, so this is also
 * the one test that runs half a year of mixed activity through all of them.
 */
import { and, eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { bankReconciliations, journalEntries, stockMoves } from "@/db/schema";
import { registerUser } from "@/lib/auth/users";
import { reconciliationReport } from "@/lib/banking";
import { enableInventory, getInventorySettings, inventoryValuation } from "@/lib/inventory";
import { agedReceivables, receivablesCheck } from "@/lib/invoicing";
import { cashFlow, trialBalance } from "@/lib/ledger";
import { setUpCompany } from "@/lib/ledger/setup";
import { money } from "@/lib/money";
import { getOpeningAccount, listOpeningBalances, listOpeningDocuments, openingAccountBalance } from "@/lib/opening";
import { agedPayables, listSupplierCredits, listSupplierRefunds, payablesCheck } from "@/lib/purchasing";
import { taxReport } from "@/lib/tax";
import { DEMO_PARTS, seedDemo, type DemoPart } from "../scripts/demo-data";
import { db } from "./helpers";

/** The last day the demo books have activity. */
const END = "2026-12-03";

describe("the demo data", () => {
  let companyId = 0;
  let actor = { userId: 0, email: "" };
  let added: DemoPart[] = [];

  beforeAll(async () => {
    const user = await registerUser(db, {
      name: "Demo Owner",
      email: `demo-${process.pid}-${Date.now()}@example.test`,
      password: "correct horse battery staple",
    });
    const company = await setUpCompany(db, { name: `Demo Co ${process.pid}-${Date.now()}`, years: [2026, 2027], ownerUserId: user.id });
    companyId = company.id;
    actor = { userId: user.id, email: user.email };
    await enableInventory(db, companyId, await getInventorySettings(db, companyId));
    ({ added } = await seedDemo(db, companyId, actor, { log: () => {} }));
  }, 600_000);

  it("adds every part to a company without demo data", () => {
    expect(added).toEqual([...DEMO_PARTS]);
  });

  it("leaves the ledger in balance, with every entry made by the user", async () => {
    const tb = await trialBalance(db, companyId, { asOf: END });
    expect(tb.balanced).toBe(true);
    expect(money(tb.totalDebit).gt(100000)).toBe(true);
    const entries = await db
      .select({ createdBy: journalEntries.createdBy })
      .from(journalEntries)
      .where(eq(journalEntries.companyId, companyId));
    expect(entries.length).toBeGreaterThan(300);
    expect(entries.every((e) => e.createdBy === actor.userId)).toBe(true);
  });

  it("keeps receivables and payables equal to their accounts", async () => {
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, difference: "0.0000" });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, difference: "0.0000" });
    // Rebuilt as of a date: today, and the month end that carries the revaluation.
    for (const asOf of [END, "2026-11-30", "2026-08-31"]) {
      expect(await agedReceivables(db, companyId, { asOf }), `receivables ${asOf}`).toMatchObject({ matches: true });
      expect(await agedPayables(db, companyId, { asOf }), `payables ${asOf}`).toMatchObject({ matches: true });
    }
  });

  it("keeps stock, tax and cash tied to the ledger", async () => {
    for (const asOf of [END, "2026-09-30"]) {
      expect(await inventoryValuation(db, companyId, { asOf }), `stock ${asOf}`).toMatchObject({ reconciled: true });
    }
    for (const [from, to] of [["2026-06-01", END], ["2026-10-01", "2026-12-31"]]) {
      expect(await taxReport(db, companyId, { from, to }), `tax ${from}`).toMatchObject({ reconciles: true, difference: "0.0000" });
      expect(await cashFlow(db, companyId, { from, to }), `cash ${from}`).toMatchObject({ reconciles: true });
    }
  });

  it("leaves the completed bank reconciliation tied to the ledger", async () => {
    const recs = await db
      .select({ id: bankReconciliations.id, status: bankReconciliations.status })
      .from(bankReconciliations)
      .where(eq(bankReconciliations.companyId, companyId));
    // October is finished. November is still open: its statement has a fee and interest the books don't have yet.
    expect(recs.map((r) => r.status).sort()).toEqual(["completed", "open"]);
    const october = recs.find((r) => r.status === "completed")!;
    // What the later parts post on the bank account is dated in December, so October still ties.
    expect(await reconciliationReport(db, companyId, october.id)).toMatchObject({ reconciles: true });
  });

  it("has supplier credit: a credit note on a bill, returned stock, credit applied and a refund", async () => {
    const credits = await listSupplierCredits(db, companyId);
    expect(credits.map((c) => c.supplierReference).sort()).toEqual(["ATL-RMA-3318", "PR-CN-0417"]);
    expect(credits.every((c) => c.status === "posted" && c.billId !== null)).toBe(true);
    // The misprint allowance went straight onto its bill; nothing of it is left over.
    expect(credits.find((c) => c.supplierReference === "PR-CN-0417")).toMatchObject({ total: "41.0400", unused: "0.0000" });

    const returned = await db
      .select({ quantity: stockMoves.quantity })
      .from(stockMoves)
      .where(and(eq(stockMoves.companyId, companyId), eq(stockMoves.kind, "supplier_return")));
    expect(returned.map((m) => money(m.quantity).abs().toFixed(0))).toEqual(["2"]);

    // Paid 410.40 against a balance of 369.36: 23.76 went to the next bill, 17.28 came back.
    const refunds = await listSupplierRefunds(db, companyId);
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({ status: "posted", amount: "17.2800", reference: "PR-RF-1203" });

    // The deposit for an order not billed yet is the only supplier credit left, and aged payables shows it.
    expect(await payablesCheck(db, companyId)).toMatchObject({ unusedCredit: "500.0000" });
    expect(await agedPayables(db, companyId, { asOf: END })).toMatchObject({ credit: "500.0000", matches: true });
  });

  it("has opening balances that leave the opening balance account at zero", async () => {
    const account = await getOpeningAccount(db, companyId);
    expect(account).not.toBeNull();
    expect(await openingAccountBalance(db, companyId, account!.id)).toBe("0.0000");
    expect(await listOpeningBalances(db, companyId)).toHaveLength(1);

    const documents = await listOpeningDocuments(db, companyId);
    expect(documents.map((d) => [d.kind, d.reference, d.total, d.status])).toEqual([
      ["invoice", "OLD-0871", "1240.0000", "settled"],
      ["invoice", "OLD-0879", "860.0000", "open"],
      ["credit-note", "OLD-CR-031", "150.0000", "settled"],
      ["bill", "HR-5521", "700.0000", "settled"],
    ]);
    // An opening invoice may be due before its own date, and ages by that date.
    expect(documents[0]).toMatchObject({ date: "2026-06-01", dueDate: "2026-05-20" });
  });

  it("adds nothing the second time", async () => {
    const before = await db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.companyId, companyId));
    expect(await seedDemo(db, companyId, actor, { log: () => {} })).toEqual({ added: [] });
    const after = await db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.companyId, companyId));
    expect(after).toHaveLength(before.length);
  });

  it("needs the inventory module", async () => {
    const bare = await setUpCompany(db, { name: `Bare Co ${process.pid}-${Date.now()}`, years: [2026] });
    await expect(seedDemo(db, bare.id, actor, { log: () => {} })).rejects.toThrow(/Turn on Inventory/);
  });
});
