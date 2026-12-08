/**
 * Supplier credits: credit notes received from suppliers, supplier credit
 * (unapplied payments and credit notes) applied to bills, and refunds paid
 * back by suppliers.
 */
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createBankAccount } from "@/lib/banking";
import { addCurrency, postRevaluation, previewRevaluation, setRate } from "@/lib/currency";
import { buildExport } from "@/lib/exports";
import {
  accountBalances,
  closePeriod,
  createAccount,
  findPeriodForDate,
  getEntry,
  LedgerError,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import { listAuditLog } from "@/lib/ledger/audit";
import { money } from "@/lib/money";
import {
  agedPayables,
  applySupplierCredit,
  createBill,
  createSupplier,
  createSupplierCredit,
  deleteSupplierCreditDraft,
  getBill,
  getSupplierCredit,
  getSupplierPayment,
  listSupplierCredits,
  listSupplierPayments,
  listSupplierRefunds,
  payablesCheck,
  postSupplierCredit,
  recordSupplierPayment,
  recordSupplierRefund,
  supplierCreditFromBill,
  supplierCreditSources,
  supplierCreditTotal,
  updatePurchaseSettings,
  updateSupplier,
  updateSupplierCreditDraft,
  voidBill,
  voidSupplierCredit,
  voidSupplierPayment,
  voidSupplierRefund,
  type SupplierCreditInput,
} from "@/lib/purchasing";
import { createTaxCode, listTaxTransactions, taxReport, updateTaxCode } from "@/lib/tax";
import { db, freshCompany } from "./helpers";

async function expectLedgerError(p: Promise<unknown>, code: LedgerError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected LedgerError ${code}`).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
  return err as LedgerError;
}

const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
  expect(getPool().query(sql, params)).rejects.toThrow(pattern);

/** One supplier with a posted bill of 112.00 (100 + 12% tax) dated 5 March. */
async function setup() {
  const ctx = await freshCompany();
  const { companyId, acct } = ctx;
  const supplier = await createSupplier(db, companyId, { name: "Springfield Power", paymentTermsDays: 14 });
  const other = await createSupplier(db, companyId, { name: "Office Depot" });
  const utilities = acct("5300");
  const payable = acct("2010");
  const tax = acct("2100");
  const bill = await createBill(
    db,
    companyId,
    {
      supplierId: supplier.id,
      billDate: "2026-03-05",
      supplierReference: "INV-881",
      lines: [{ description: "Electricity March", accountId: utilities, quantity: "1", unitPrice: "100", taxRate: "12" }],
    },
    { post: true },
  );
  const credit = (over: Partial<SupplierCreditInput> = {}): SupplierCreditInput => ({
    supplierId: supplier.id,
    creditDate: "2026-03-10",
    lines: [{ description: "Overcharge", accountId: utilities, quantity: "1", unitPrice: "20", taxRate: "12" }],
    ...over,
  });
  const post = (over: Partial<SupplierCreditInput> = {}) => createSupplierCredit(db, companyId, credit(over), { post: true });
  const pay = (amount: string, allocations: Array<{ billId: number; amount: string }>, paymentDate = "2026-03-12") =>
    recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate,
      paidFromAccountId: ctx.cash,
      method: "bank_transfer",
      amount,
      allocations,
    });
  const net = async (accountId: number) => {
    const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
    return b ? money(b.net).toFixed(2) : "0.00";
  };
  const lines = async (entryId: number) =>
    (await getEntry(db, companyId, entryId)).lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
  const checks = async (expected: Partial<Awaited<ReturnType<typeof payablesCheck>>> = {}) => {
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, ...expected });
    expect((await trialBalance(db, companyId)).balanced).toBe(true);
  };
  return { ...ctx, supplier, other, utilities, payable, tax, bill, credit, post, pay, net, lines, checks };
}

describe("supplier credit notes", () => {
  it("posts Dr AP / Cr the line accounts / Cr tax and settles the bill it corrects", async () => {
    const { companyId, supplier, bill, post, payable, utilities, tax, net, lines, checks } = await setup();
    const cn = await post({ billId: bill.id, supplierReference: "CR-17" });
    expect(cn).toMatchObject({
      status: "posted",
      creditNumber: 1,
      label: "SCN-0001",
      subtotal: "20.0000",
      taxTotal: "2.4000",
      total: "22.4000",
      baseTotal: "22.4000",
      currency: null,
      applied: "22.4000",
      unused: "0.0000",
      bill: { id: bill.id, label: "BILL-0001" },
    });
    expect(cn.allocations).toEqual([{ billId: bill.id, label: "BILL-0001", amount: "22.4000", appliedDate: "2026-03-10" }]);
    const entry = await getEntry(db, companyId, cn.journalEntry!.id);
    expect(entry.description).toBe(`Supplier credit note SCN-0001: ${supplier.name}`);
    expect(entry.reference).toBe("SCN-0001 / BILL-0001 / CR-17");
    expect(await lines(entry.id)).toEqual([
      [payable, "22.40", "0.00"],
      [utilities, "0.00", "20.00"],
      [tax, "0.00", "2.40"],
    ]);
    expect(await net(payable)).toBe("-89.60");
    expect(await net(utilities)).toBe("80.00");
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("89.6000");
    await checks({ unpaidBills: "89.6000", unusedCredit: "0.0000" });
    // The entry belongs to the credit note.
    await expectLedgerError(reverseEntry(db, companyId, cn.journalEntry!.id, { date: "2026-03-11" }), "IMMUTABLE");
    const audit = await listAuditLog(db, companyId, { entityType: "supplier_credit" });
    expect(audit.rows.map((a) => a.action)).toContain("post");
  });

  it("drafts touch no ledger, can be edited and deleted, and get a number only when posted", async () => {
    const { companyId, credit, utilities, payable, net } = await setup();
    const draft = await createSupplierCredit(db, companyId, credit());
    expect(draft).toMatchObject({ status: "draft", creditNumber: null, label: "Draft", total: "22.4000", unused: "0.0000" });
    expect(await net(payable)).toBe("-112.00");
    const edited = await updateSupplierCreditDraft(db, companyId, draft.id, credit({
      lines: [{ description: "Discount", accountId: utilities, quantity: "2", unitPrice: "15" }],
    }));
    expect(edited).toMatchObject({ status: "draft", total: "30.0000" });
    const second = await createSupplierCredit(db, companyId, credit());
    await deleteSupplierCreditDraft(db, companyId, second.id);
    await expectLedgerError(getSupplierCredit(db, companyId, second.id), "NOT_FOUND");
    const posted = await postSupplierCredit(db, companyId, draft.id);
    expect(posted).toMatchObject({ status: "posted", creditNumber: 1, unused: "30.0000" });
    await expectLedgerError(updateSupplierCreditDraft(db, companyId, draft.id, credit()), "IMMUTABLE");
    await expectLedgerError(deleteSupplierCreditDraft(db, companyId, draft.id), "IMMUTABLE");
    await expectLedgerError(postSupplierCredit(db, companyId, draft.id), "IMMUTABLE");
    expect((await listSupplierCredits(db, companyId, { filter: "unused" })).map((c) => c.label)).toEqual(["SCN-0001"]);
    expect((await listSupplierCredits(db, companyId, { search: "scn-1" })).map((c) => c.id)).toEqual([draft.id]);
  });

  it("never credits more than the bill's total, and keeps what is above the balance as supplier credit", async () => {
    const { companyId, supplier, other, bill, credit, post, pay, utilities, checks } = await setup();
    const from = await supplierCreditFromBill(db, companyId, bill.id);
    expect(from).toMatchObject({ room: "112.0000", input: { supplierId: supplier.id, billId: bill.id } });
    expect(from.input.lines).toHaveLength(1);

    const big = { description: "Full credit", accountId: utilities, quantity: "1", unitPrice: "100", taxRate: "12" };
    await expectLedgerError(post({ billId: bill.id, lines: [{ ...big, unitPrice: "101" }] }), "VALIDATION");
    await expectLedgerError(post({ billId: bill.id, creditDate: "2026-03-01" }), "VALIDATION");
    await expectLedgerError(post({ billId: bill.id, supplierId: other.id }), "VALIDATION");
    const draftBill = await createBill(db, companyId, {
      supplierId: supplier.id,
      billDate: "2026-03-06",
      lines: [{ description: "Gas", accountId: utilities, unitPrice: "50" }],
    });
    await expectLedgerError(createSupplierCredit(db, companyId, credit({ billId: draftBill.id })), "VALIDATION");

    // 100 paid, 12 still owed: a credit note of 22.40 settles the 12 and leaves 10.40 of credit.
    await pay("100", [{ billId: bill.id, amount: "100" }], "2026-03-08");
    const cn = await post({ billId: bill.id });
    expect(cn).toMatchObject({ applied: "12.0000", unused: "10.4000" });
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("0.0000");
    expect((await supplierCreditFromBill(db, companyId, bill.id)).room).toBe("89.6000");
    await checks({ unpaidBills: "0.0000", unusedCredit: "10.4000" });
    // 89.60 more can be credited, not 89.61.
    await expectLedgerError(post({ billId: bill.id, lines: [{ ...big, unitPrice: "80.01" }] }), "VALIDATION");
    const rest = await post({ billId: bill.id, lines: [{ ...big, unitPrice: "80" }] });
    expect(rest).toMatchObject({ label: "SCN-0002", total: "89.6000", applied: "0.0000", unused: "89.6000" });
    await expectLedgerError(post({ billId: bill.id, lines: [{ ...big, unitPrice: "1", taxRate: "0" }] }), "VALIDATION");
    await checks({ unusedCredit: "100.0000" });
  });

  it("voiding reverses the entry and reopens the bill; a credited bill can't be voided", async () => {
    const { companyId, bill, post, payable, net, checks } = await setup();
    const cn = await post({ billId: bill.id });
    await expectLedgerError(voidBill(db, companyId, bill.id, { date: "2026-03-20" }), "VALIDATION");
    await rawFails(
      "UPDATE bills SET status = 'void', voided_at = NOW(3), void_entry_id = journal_entry_id WHERE id = ?",
      [bill.id],
      /a bill with credit applied cannot be voided/,
    );
    await expectLedgerError(voidSupplierCredit(db, companyId, cn.id, { date: "2026-03-09" }), "VALIDATION");
    const voided = await voidSupplierCredit(db, companyId, cn.id, { date: "2026-03-20" });
    expect(voided).toMatchObject({ status: "void", unused: "0.0000" });
    const reversal = await getEntry(db, companyId, voided.voidEntry!.id);
    expect(reversal).toMatchObject({ status: "posted", entryDate: "2026-03-20", reversalOf: { id: cn.journalEntry!.id } });
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("112.0000");
    expect(await net(payable)).toBe("-112.00");
    await checks({ unpaidBills: "112.0000", unusedCredit: "0.0000" });
    await expectLedgerError(voidSupplierCredit(db, companyId, cn.id, { date: "2026-03-21" }), "ALREADY_REVERSED");
    // With the credit note void the bill can be voided again, and the number is not reused.
    await voidBill(db, companyId, bill.id, { date: "2026-03-22" });
    expect(await net(payable)).toBe("0.00");
  });

  it("takes purchases and reclaimed tax back on the tax report, and may use an inactive tax code", async () => {
    const { companyId, supplier, utilities, tax, checks } = await setup();
    const code = await createTaxCode(db, companyId, { code: "VAT12", name: "VAT 12%", rate: "12" });
    const taxed = { description: "Paper", accountId: utilities, quantity: "1", unitPrice: "200", taxCodeId: code.id };
    const b = await createBill(db, companyId, { supplierId: supplier.id, billDate: "2026-03-06", lines: [taxed] }, { post: true });
    await updateTaxCode(db, companyId, code.id, { code: "VAT12", name: "VAT 12%", rate: "12", isActive: false });
    // An old bill is credited at the rate it was charged at, even if the code is no longer used.
    const cn = await createSupplierCredit(
      db,
      companyId,
      { supplierId: supplier.id, billId: b.id, creditDate: "2026-03-15", lines: [{ ...taxed, unitPrice: "50" }] },
      { post: true },
    );
    expect(cn).toMatchObject({ total: "56.0000", taxTotal: "6.0000" });
    const range = { from: "2026-03-01", to: "2026-03-31" };
    const report = await taxReport(db, companyId, range);
    // Purchases: 100 + 200 - 50 net, 12 + 24 - 6 tax.
    expect(report.purchases).toMatchObject({ net: "250.0000", tax: "30.0000" });
    expect(report).toMatchObject({ netTax: "-30.0000", reconciles: true });
    expect(report.accounts.map((a) => a.id)).toEqual([tax]);
    const rows = await listTaxTransactions(db, companyId, range);
    expect(rows.find((r) => r.document === "SCN-0001")).toMatchObject({
      side: "purchase",
      href: `/supplier-credits/${cn.id}`,
      party: supplier.name,
      code: "VAT12",
      net: "-50.0000",
      tax: "-6.0000",
      isVoid: false,
    });

    await voidSupplierCredit(db, companyId, cn.id, { date: "2026-04-02" });
    const april = await taxReport(db, companyId, { from: "2026-04-01", to: "2026-04-30" });
    expect(april.purchases).toMatchObject({ net: "50.0000", tax: "6.0000" });
    expect(april.reconciles).toBe(true);
    // March is as it was reported.
    expect((await taxReport(db, companyId, range)).purchases).toMatchObject({ net: "250.0000", tax: "30.0000" });
    const mirror = (await listTaxTransactions(db, companyId, { from: "2026-04-01", to: "2026-04-30" }))[0];
    expect(mirror).toMatchObject({ document: "SCN-0001", isVoid: true, net: "50.0000", tax: "6.0000" });
    await checks();
  });

  it("posts concurrently with gapless numbers and never over-credits a bill", async () => {
    const { companyId, bill, credit, utilities } = await setup();
    const half = { description: "Half", accountId: utilities, quantity: "1", unitPrice: "56", taxRate: "0" };
    const drafts = [];
    for (let i = 0; i < 4; i++) drafts.push(await createSupplierCredit(db, companyId, credit({ billId: bill.id, lines: [half] })));
    const results = await Promise.allSettled(drafts.map((d) => postSupplierCredit(db, companyId, d.id)));
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value.creditNumber);
    expect(ok.sort()).toEqual([1, 2]); // 2 x 56 = the bill's 112
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("0.0000");
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
  });
});

describe("supplier credit", () => {
  it("keeps a prepayment and a credit note as credit, applied later on or after both dates", async () => {
    const { companyId, supplier, bill, post, pay, payable, cash, net, lines, checks } = await setup();
    // 150 paid, 100 of it for the bill: 50 stays as credit.
    const p = await pay("150", [{ billId: bill.id, amount: "100" }]);
    expect(p).toMatchObject({ unusedCredit: "50.0000", applied: "100.0000" });
    expect(await lines(p.journalEntry!.id)).toEqual([
      [payable, "150.00", "0.00"],
      [cash, "0.00", "150.00"],
    ]);
    expect(await net(payable)).toBe("38.00"); // 12 owed less 50 of credit
    await checks({ unpaidBills: "12.0000", unusedCredit: "50.0000" });
    expect((await listSupplierPayments(db, companyId)).map((x) => x.unused)).toEqual(["50.0000"]);
    // A credit note that corrects no bill is credit too.
    const cn = await post({ creditDate: "2026-03-14" });
    expect(cn).toMatchObject({ applied: "0.0000", unused: "22.4000", bill: null });
    expect(await supplierCreditTotal(db, companyId, supplier.id)).toBe("72.4000");
    expect((await supplierCreditSources(db, companyId, { supplierId: supplier.id })).map((s) => [s.key, s.label, s.unused])).toEqual([
      [`payment:${p.id}`, "BP-0001", "50.0000"],
      [`credit-note:${cn.id}`, "SCN-0001", "22.4000"],
    ]);

    const source = { type: "credit_note" as const, id: cn.id };
    await expectLedgerError(applySupplierCredit(db, companyId, source, { date: "2026-03-13", allocations: [{ billId: bill.id, amount: "5" }] }), "VALIDATION");
    await expectLedgerError(applySupplierCredit(db, companyId, source, { date: "2026-03-15", allocations: [{ billId: bill.id, amount: "13" }] }), "OVERPAYMENT");
    await expectLedgerError(applySupplierCredit(db, companyId, source, { date: "2026-03-15", allocations: [] }), "VALIDATION");
    const before = await net(payable);
    await applySupplierCredit(db, companyId, source, { date: "2026-03-15", allocations: [{ billId: bill.id, amount: "12" }] });
    // Nothing is posted: the credit and the bill are both in Accounts Payable.
    expect(await net(payable)).toBe(before);
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("0.0000");
    expect(await getSupplierCredit(db, companyId, cn.id)).toMatchObject({ applied: "12.0000", unused: "10.4000" });
    await checks({ unpaidBills: "0.0000", unusedCredit: "60.4000" });
    // More than the credit left is refused.
    const second = await createBill(
      db,
      companyId,
      { supplierId: supplier.id, billDate: "2026-03-16", lines: [{ description: "Gas", accountId: (await getBill(db, companyId, bill.id)).lines[0].accountId, unitPrice: "80" }] },
      { post: true },
    );
    await expectLedgerError(applySupplierCredit(db, companyId, source, { date: "2026-03-17", allocations: [{ billId: second.id, amount: "10.41" }] }), "OVERPAYMENT");
    await applySupplierCredit(db, companyId, { type: "payment", id: p.id }, { date: "2026-03-17", allocations: [{ billId: second.id, amount: "50" }] });
    const after = await getSupplierPayment(db, companyId, p.id);
    expect(after.unusedCredit).toBe("0.0000");
    expect(after.allocations.map((a) => [a.label, a.appliedDate, a.amount])).toEqual([
      ["BILL-0001", "2026-03-12", "100.0000"],
      ["BILL-0002", "2026-03-17", "50.0000"],
    ]);
    expect((await getBill(db, companyId, second.id)).balanceDue).toBe("30.0000");
    await checks({ unpaidBills: "30.0000", unusedCredit: "10.4000" });
  });

  it("is rebuilt as of a date in aged payables, reconciled to payables", async () => {
    const { companyId, supplier, bill, post, pay } = await setup();
    const deposit = await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-03-01",
      paidFromAccountId: (await freshIds(companyId)).cash,
      amount: "40",
      allocations: [],
    });
    const cn = await post({ creditDate: "2026-03-14" });
    await applySupplierCredit(db, companyId, { type: "payment", id: deposit.id }, { date: "2026-03-20", allocations: [{ billId: bill.id, amount: "40" }] });
    await pay("10", [{ billId: bill.id, amount: "10" }], "2026-03-25");
    // Before the bill: only the prepayment (AP is a debit of 40).
    expect(await agedPayables(db, companyId, { asOf: "2026-03-03" })).toMatchObject({ credit: "40.0000", total: "-40.0000", matches: true });
    // Bill posted, nothing applied.
    const mid = await agedPayables(db, companyId, { asOf: "2026-03-10" });
    expect(mid).toMatchObject({ credit: "40.0000", total: "72.0000", matches: true });
    expect(mid.suppliers[0]).toMatchObject({ credit: "40.0000", total: "72.0000" });
    // With the credit note: 62.40 of credit.
    expect(await agedPayables(db, companyId, { asOf: "2026-03-15" })).toMatchObject({ credit: "62.4000", total: "49.6000", matches: true });
    // Prepayment applied on the 20th: the bill is 72, credit is the note's 22.40.
    const late = await agedPayables(db, companyId, { asOf: "2026-03-22" });
    expect(late).toMatchObject({ credit: "22.4000", total: "49.6000", matches: true });
    expect(late.suppliers[0].bills.map((b) => [b.label, b.balance])).toEqual([["BILL-0001", "72.0000"]]);
    expect(await agedPayables(db, companyId, { asOf: "2026-03-31" })).toMatchObject({ credit: "22.4000", total: "39.6000", matches: true });
    // For one supplier too.
    expect(await agedPayables(db, companyId, { asOf: "2026-03-31", supplierId: supplier.id })).toMatchObject({ credit: "22.4000", total: "39.6000" });
    // A void later doesn't change earlier dates.
    await voidSupplierCredit(db, companyId, cn.id, { date: "2026-04-02" });
    expect(await agedPayables(db, companyId, { asOf: "2026-03-31" })).toMatchObject({ credit: "22.4000", total: "39.6000", matches: true });
    expect(await agedPayables(db, companyId, { asOf: "2026-04-02" })).toMatchObject({ credit: "0.0000", total: "62.0000", matches: true });
  });

  it("is refunded by the supplier, never beyond what is unused; refunded credit can't be voided", async () => {
    const { companyId, bill, post, pay, payable, cash, receivable, net, lines, checks } = await setup();
    const p = await pay("150", [{ billId: bill.id, amount: "112" }]); // 38 of credit
    const source = { type: "payment" as const, id: p.id };
    const refund = (amount: string, over: Partial<{ depositAccountId: number; refundDate: string }> = {}) =>
      recordSupplierRefund(db, companyId, source, { refundDate: "2026-03-14", depositAccountId: cash, amount, ...over });
    await expectLedgerError(refund("38.01"), "OVERPAYMENT");
    await expectLedgerError(refund("10", { depositAccountId: receivable }), "ACCOUNT_INVALID");
    await expectLedgerError(refund("10", { depositAccountId: payable }), "ACCOUNT_INVALID");
    await expectLedgerError(refund("10", { refundDate: "2026-03-01" }), "VALIDATION");
    await expectLedgerError(refund("0"), "VALIDATION");
    const r = await refund("30", {});
    expect(r).toMatchObject({ label: "SRF-0001", status: "posted", amount: "30.0000", source: { type: "payment", id: p.id, label: "BP-0001" } });
    expect(await lines(r.journalEntry!.id)).toEqual([
      [cash, "30.00", "0.00"],
      [payable, "0.00", "30.00"],
    ]);
    expect((await getSupplierPayment(db, companyId, p.id)).unusedCredit).toBe("8.0000");
    expect((await listSupplierRefunds(db, companyId)).map((x) => [x.label, x.sourceLabel, x.amount])).toEqual([["SRF-0001", "BP-0001", "30.0000"]]);
    await checks({ unpaidBills: "0.0000", unusedCredit: "8.0000" });
    await expectLedgerError(reverseEntry(db, companyId, r.journalEntry!.id, { date: "2026-03-15" }), "IMMUTABLE");

    await expectLedgerError(voidSupplierPayment(db, companyId, p.id, { date: "2026-03-20" }), "VALIDATION");
    await rawFails(
      "UPDATE supplier_payments SET status = 'void', voided_at = NOW(3), void_entry_id = journal_entry_id WHERE id = ?",
      [p.id],
      /with refunds cannot be voided/,
    );
    await voidSupplierRefund(db, companyId, r.id, { date: "2026-03-20" });
    await expectLedgerError(voidSupplierRefund(db, companyId, r.id, { date: "2026-03-21" }), "ALREADY_REVERSED");
    expect((await getSupplierPayment(db, companyId, p.id)).unusedCredit).toBe("38.0000");
    await voidSupplierPayment(db, companyId, p.id, { date: "2026-03-21" });
    expect((await getBill(db, companyId, bill.id)).balanceDue).toBe("112.0000");
    expect(await net(cash)).toBe("0.00");
    await checks({ unpaidBills: "112.0000", unusedCredit: "0.0000" });

    // A credit note's credit is refunded the same way, and then can't be voided.
    const cn = await post({ creditDate: "2026-03-22" });
    const r2 = await recordSupplierRefund(db, companyId, { type: "credit_note", id: cn.id }, {
      refundDate: "2026-03-23",
      depositAccountId: cash,
      amount: "22.40",
    });
    expect(r2).toMatchObject({ label: "SRF-0002", source: { type: "credit_note", label: "SCN-0001" } });
    expect(await getSupplierCredit(db, companyId, cn.id)).toMatchObject({ refunded: "22.4000", unused: "0.0000" });
    await expectLedgerError(voidSupplierCredit(db, companyId, cn.id, { date: "2026-03-24" }), "VALIDATION");
    await checks({ unusedCredit: "0.0000" });
  });

  it("can't be applied in a closed period, and keeps the Accounts Payable account fixed while unused", async () => {
    const { companyId, bill, pay, acct, cash } = await setup();
    const p = await pay("50", []);
    await expectLedgerError(
      updatePurchaseSettings(db, companyId, { payableAccountId: acct("2500"), defaultPaymentAccountId: cash }),
      "VALIDATION",
    );
    const march = await findPeriodForDate(db, companyId, "2026-03-31");
    await closePeriod(db, companyId, march!.id);
    await expectLedgerError(
      applySupplierCredit(db, companyId, { type: "payment", id: p.id }, { date: "2026-03-31", allocations: [{ billId: bill.id, amount: "10" }] }),
      "PERIOD_CLOSED",
    );
  });

  it("shows in the exports", async () => {
    const { company, companyId, bill, post, pay, cash } = await setup();
    const p = await pay("150", [{ billId: bill.id, amount: "112" }]);
    await post({ creditDate: "2026-03-14", supplierReference: "CR-9" });
    await recordSupplierRefund(db, companyId, { type: "payment", id: p.id }, { refundDate: "2026-03-15", depositAccountId: cash, amount: "8" });
    const csv = async (report: string, params: Record<string, string> = {}) =>
      (await buildExport(report, {
        db,
        companyId,
        companyName: company.name,
        canViewAudit: true,
        inventory: false,
        params: new URLSearchParams(params),
      })).csv;
    const credits = await csv("supplier-credits");
    expect(credits).toContain("SCN-0001");
    expect(credits).toContain("CR-9");
    expect(await csv("supplier-credits", { status: "draft" })).not.toContain("SCN-0001");
    expect(await csv("supplier-refunds")).toContain("SRF-0001");
    expect(await csv("supplier-payments")).toMatch(/BP-0001.*150\.00,30\.00/);
    // 38 - 8 refunded + 22.40 of credit, as one negative row.
    expect(await csv("aged-payables", { asOf: "2026-03-31" })).toMatch(/Springfield Power,Unused credit,.*-52\.40/);
  });
});

/** The cash account of a company (for tests that don't take it from setup). */
async function freshIds(companyId: number) {
  const all = await accountBalances(db, companyId);
  return { cash: all.find((a) => a.code === "1020")!.accountId };
}

describe("supplier credit in a foreign currency", () => {
  async function fxSetup() {
    const ctx = await freshCompany();
    const { companyId, acct } = ctx;
    await addCurrency(db, companyId, "EUR");
    for (const [date, rate] of [
      ["2026-01-01", "1.10"],
      ["2026-02-01", "1.15"],
      ["2026-03-01", "1.05"],
    ]) {
      await setRate(db, companyId, { currency: "EUR", date, rate });
    }
    const supplier = await createSupplier(db, companyId, { name: "Lieferant AG", currency: "EUR" });
    const all = await accountBalances(db, companyId);
    const fxGain = all.find((a) => a.code === "4910")!.accountId;
    const payable = acct("2010");
    const service = acct("5300");
    const net = async (accountId: number) => {
      const a = (await accountBalances(db, companyId)).find((r) => r.accountId === accountId)!;
      return money(a.totalDebit).minus(a.totalCredit).toFixed(2);
    };
    const lines = async (entryId: number) =>
      (await getEntry(db, companyId, entryId)).lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
    const bill = (amount: string, billDate: string) =>
      createBill(
        db,
        companyId,
        { supplierId: supplier.id, billDate, dueDate: billDate, lines: [{ description: "Service", accountId: service, quantity: "1", unitPrice: amount }] },
        { post: true },
      );
    const line = (amount: string) => ({ description: "Credit", accountId: service, quantity: "1", unitPrice: amount });
    const checks = async (asOfs: string[]) => {
      expect((await payablesCheck(db, companyId)).matches).toBe(true);
      for (const asOf of asOfs) expect(await agedPayables(db, companyId, { asOf }), asOf).toMatchObject({ matches: true });
      expect((await trialBalance(db, companyId)).balanced).toBe(true);
    };
    return { ...ctx, supplier, fxGain, payable, service, net, lines, bill, line, checks };
  }

  it("books a credit note on a bill at the bill's rate, and one of its own at its date's rate", async () => {
    const { companyId, supplier, payable, fxGain, service, bill, line, net, lines, checks } = await fxSetup();
    const b = await bill("200", "2026-01-15"); // 220.00 at 1.10
    // February's table rate is 1.15, but the note follows the bill: no exchange difference.
    const linked = await createSupplierCredit(
      db,
      companyId,
      { supplierId: supplier.id, billId: b.id, creditDate: "2026-02-20", exchangeRate: "1.30", lines: [line("50")] },
      { post: true },
    );
    expect(linked).toMatchObject({ currency: "EUR", exchangeRate: "1.10000000", total: "50.0000", baseTotal: "55.0000", unused: "0.0000" });
    const entry = await getEntry(db, companyId, linked.journalEntry!.id);
    expect(entry.lines.find((l) => l.accountId === payable)).toMatchObject({ debit: "55.0000", currency: "EUR", foreignAmount: "50.0000" });
    expect(entry.lines.find((l) => l.accountId === service)).toMatchObject({ credit: "55.0000", currency: null });
    expect(await net(payable)).toBe("-165.00");
    expect(await net(fxGain)).toBe("0.00");
    expect((await getBill(db, companyId, b.id)).balanceDue).toBe("150.0000");

    const alone = await createSupplierCredit(db, companyId, { supplierId: supplier.id, creditDate: "2026-02-20", lines: [line("20")] }, { post: true });
    expect(alone).toMatchObject({ exchangeRate: "1.15000000", baseTotal: "23.0000", unused: "20.0000" });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "165.0000", unusedCredit: "23.0000" });

    // Applying it to the bill (booked at 1.10): 22 of the bill for 23 of credit, a loss of 1.
    await applySupplierCredit(db, companyId, { type: "credit_note", id: alone.id }, { date: "2026-03-02", allocations: [{ billId: b.id, amount: "20" }] });
    const [alloc] = await getPool()
      .query("SELECT base_amount, source_base_amount, fx_entry_id FROM supplier_credit_allocations WHERE credit_id = ?", [alone.id])
      .then(([rows]) => rows as Array<{ base_amount: string; source_base_amount: string; fx_entry_id: number }>);
    expect(alloc).toMatchObject({ base_amount: "22.0000", source_base_amount: "23.0000" });
    expect(await lines(alloc.fx_entry_id)).toEqual([
      [payable, "0.00", "1.00"],
      [fxGain, "1.00", "0.00"],
    ]);
    // 220 - 55 - 22 = 143 owed, and no credit left.
    expect(await net(payable)).toBe("-143.00");
    expect(await payablesCheck(db, companyId)).toMatchObject({ unpaidBills: "143.0000", unusedCredit: "0.0000" });
    await expectLedgerError(reverseEntry(db, companyId, alloc.fx_entry_id, { date: "2026-03-03" }), "IMMUTABLE");
    await checks(["2026-01-31", "2026-02-20", "2026-02-28", "2026-03-02", "2026-03-31"]);

    // Voiding the credit note takes the exchange difference back with it.
    await voidSupplierCredit(db, companyId, alone.id, { date: "2026-03-10" });
    expect(await net(fxGain)).toBe("0.00");
    expect(await net(payable)).toBe("-165.00");
    await checks(["2026-03-09", "2026-03-10"]);
  });

  it("keeps an overpayment as credit at the payment's rate and takes a refund at the refund's rate", async () => {
    const { companyId, supplier, cash, payable, fxGain, bill, net, lines, checks } = await fxSetup();
    const eurLedger = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    await createBankAccount(db, companyId, { accountId: eurLedger.id, currency: "EUR" });
    const b = await bill("100", "2026-01-15"); // 110.00
    // 150 EUR for 180 USD (1.20): 100 settles the bill's 110 for 120 (a loss of 10), 50 is credit worth 60.
    const p = await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-01-20",
      paidFromAccountId: cash,
      amount: "150",
      baseAmount: "180",
      allocations: [{ billId: b.id, amount: "100" }],
    });
    expect(p).toMatchObject({ exchangeRate: "1.20000000", baseAmount: "180.0000", unusedCredit: "50.0000" });
    expect(await lines(p.journalEntry!.id)).toEqual([
      [payable, "170.00", "0.00"],
      [cash, "0.00", "180.00"],
      [fxGain, "10.00", "0.00"],
    ]);
    expect(await net(payable)).toBe("60.00");
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "0.0000", unusedCredit: "60.0000" });

    const source = { type: "payment" as const, id: p.id };
    // 20 EUR back into the euro account at 1.30: credit worth 24 brings 26, a gain of 2.
    const r1 = await recordSupplierRefund(db, companyId, source, {
      refundDate: "2026-02-01",
      depositAccountId: eurLedger.id,
      amount: "20",
      exchangeRate: "1.30",
    });
    expect(r1).toMatchObject({ currency: "EUR", exchangeRate: "1.30000000", baseAmount: "26.0000", sourceBaseAmount: "24.0000" });
    expect(await lines(r1.journalEntry!.id)).toEqual([
      [eurLedger.id, "26.00", "0.00"],
      [payable, "0.00", "24.00"],
      [fxGain, "0.00", "2.00"],
    ]);
    // The other 30 EUR into the dollar account as 33 USD: credit worth 36, a loss of 3.
    const r2 = await recordSupplierRefund(db, companyId, source, {
      refundDate: "2026-02-05",
      depositAccountId: cash,
      amount: "30",
      baseAmount: "33",
    });
    expect(r2).toMatchObject({ baseAmount: "33.0000", sourceBaseAmount: "36.0000" });
    expect(await net(payable)).toBe("0.00");
    expect(await net(fxGain)).toBe("11.00"); // 10 + 3 - 2 of losses
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "0.0000" });
    await checks(["2026-01-20", "2026-02-01", "2026-02-28"]);
  });

  it("is revalued with the rest of Accounts Payable, and the reports still tie", async () => {
    const { companyId, supplier, cash, payable, bill, net, checks } = await fxSetup();
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-31", rate: "1.20" });
    await bill("400", "2026-01-15"); // 440.00
    // 100 EUR paid ahead for 115 USD: credit worth 115.
    await recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate: "2026-01-20",
      paidFromAccountId: cash,
      amount: "100",
      baseAmount: "115",
      allocations: [],
    });
    expect(await net(payable)).toBe("-325.00");
    const preview = await previewRevaluation(db, companyId, "2026-01-31");
    // 300 EUR owed in all: 325 in the books, 360 at 1.20.
    expect(preview.rows.find((r) => r.kind === "payable")).toMatchObject({
      foreignBalance: "300.0000",
      baseBefore: "325.0000",
      baseAfter: "360.0000",
      adjustment: "35.0000",
    });
    await postRevaluation(db, companyId, { date: "2026-01-31" });
    expect(await agedPayables(db, companyId, { asOf: "2026-01-31" })).toMatchObject({
      matches: true,
      credit: "115.0000",
      revaluation: "35.0000",
      total: "360.0000",
    });
    expect(await agedPayables(db, companyId, { asOf: "2026-02-01" })).toMatchObject({ matches: true, total: "325.0000" });
    await checks(["2026-01-20", "2026-01-31", "2026-02-01"]);
  });

  it("fixes the supplier's currency once they have a credit note", async () => {
    const { companyId, supplier, line } = await fxSetup();
    await createSupplierCredit(db, companyId, { supplierId: supplier.id, creditDate: "2026-02-20", lines: [line("20")] });
    await expectLedgerError(updateSupplier(db, companyId, supplier.id, { name: supplier.name, currency: null }), "VALIDATION");
    await rawFails("UPDATE suppliers SET currency = NULL WHERE id = ?", [supplier.id], /currency cannot change/);
  });
});

describe("supplier credits are guarded in the database", () => {
  it("refuses changes to posted credit notes, allocations and refunds", async () => {
    const { companyId, supplier, bill, post, pay, cash, utilities } = await setup();
    const cn = await post({ creditDate: "2026-03-14" }); // 22.40 of credit
    await rawFails("UPDATE supplier_credits SET total = 1 WHERE id = ?", [cn.id], /immutable/);
    await rawFails("DELETE FROM supplier_credits WHERE id = ?", [cn.id], /cannot be deleted/);
    await rawFails("UPDATE supplier_credit_lines SET amount = 1 WHERE credit_id = ?", [cn.id], /replaced, not edited/);
    await rawFails("DELETE FROM supplier_credit_lines WHERE credit_id = ?", [cn.id], /cannot be deleted/);
    await rawFails(
      `INSERT INTO supplier_credits (company_id, supplier_id, status, credit_date, subtotal, tax_total, total, base_total)
       VALUES (?, ?, 'posted', '2026-03-15', 10, 0, 10, 10)`,
      [companyId, supplier.id],
      /created as drafts/,
    );
    // Allocations: not beyond the credit, the bill, or before the dates.
    const allocate = (amount: string, date: string) =>
      getPool().query(
        `INSERT INTO supplier_credit_allocations (credit_id, bill_id, amount, base_amount, source_base_amount, applied_date)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [cn.id, bill.id, amount, amount, amount, date],
      );
    await expect(allocate("22.41", "2026-03-15")).rejects.toThrow(/exceed the supplier credit note total/);
    await expect(allocate("10", "2026-03-13")).rejects.toThrow(/before the credit note or the bill date/);
    await allocate("10", "2026-03-15");
    await rawFails("UPDATE supplier_credit_allocations SET amount = 1 WHERE credit_id = ?", [cn.id], /immutable/);
    await rawFails("DELETE FROM supplier_credit_allocations WHERE credit_id = ?", [cn.id], /cannot be deleted/);
    // The bill has 102 left: a payment allocation can't take more.
    const p = await pay("120", []);
    await rawFails(
      "INSERT INTO supplier_payment_allocations (payment_id, bill_id, amount, base_amount, source_base_amount, applied_date) VALUES (?, ?, 102.01, 102.01, 102.01, '2026-03-20')",
      [p.id, bill.id],
      /exceed the bill total/,
    );

    const r = await recordSupplierRefund(db, companyId, { type: "payment", id: p.id }, { refundDate: "2026-03-14", depositAccountId: cash, amount: "100" });
    await rawFails(
      `INSERT INTO supplier_refunds (company_id, refund_number, supplier_id, refund_date, deposit_account_id, amount, base_amount, source_base_amount, payment_id, journal_entry_id)
       VALUES (?, 99, ?, '2026-03-15', ?, 21, 21, 21, ?, ?)`,
      [companyId, supplier.id, cash, p.id, r.journalEntry!.id],
      /exceed the unused credit/,
    );
    await rawFails(
      "INSERT INTO supplier_payment_allocations (payment_id, bill_id, amount, base_amount, source_base_amount, applied_date) VALUES (?, ?, 21, 21, 21, '2026-03-20')",
      [p.id, bill.id],
      /exceed the payment amount/,
    );
    await rawFails("UPDATE supplier_refunds SET amount = 1 WHERE id = ?", [r.id], /immutable/);
    await rawFails("DELETE FROM supplier_refunds WHERE id = ?", [r.id], /cannot be deleted/);
    // Tax rows of a supplier credit note are on the purchase side only.
    await rawFails(
      `INSERT INTO tax_transactions (company_id, tax_date, side, supplier_credit_id, journal_entry_id, rate, net, tax)
       VALUES (?, '2026-03-14', 'sale', ?, ?, 0, 1, 0)`,
      [companyId, cn.id, cn.journalEntry!.id],
      /./,
    );
    // A posted credit note can't lose its tax rows' balance: posting without them is refused.
    const draft = await createSupplierCredit(db, companyId, {
      supplierId: supplier.id,
      creditDate: "2026-03-16",
      lines: [{ description: "X", accountId: utilities, unitPrice: "5" }],
    });
    await rawFails(
      "UPDATE supplier_credits SET status = 'posted', credit_number = 77, base_total = total, journal_entry_id = ?, posted_at = NOW(3) WHERE id = ?",
      [cn.journalEntry!.id, draft.id],
      /tax transactions that add up/,
    );
  });
});
