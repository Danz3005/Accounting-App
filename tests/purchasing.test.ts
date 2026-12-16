import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { buildExport } from "@/lib/exports";
import { createItem } from "@/lib/catalog/items";
import { createReceipt, enableInventory, getInventorySettings, listLocations, voidReceipt } from "@/lib/inventory";
import { updateInvoiceSettings } from "@/lib/invoicing";
import {
  accountBalances,
  closePeriod,
  findPeriodForDate,
  getEntry,
  LedgerError,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import { money } from "@/lib/money";
import {
  agedPayables,
  billStats,
  createBill,
  createSupplier,
  deleteBillDraft,
  findBillForReceipt,
  getBill,
  getPurchaseSettings,
  listBills,
  countBills,
  openBills,
  payablesCheck,
  postBill,
  recordSupplierPayment,
  updateBillDraft,
  updatePurchaseSettings,
  voidBill,
  voidSupplierPayment,
  type BillInput,
  type SupplierPaymentInput,
} from "@/lib/purchasing";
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

async function balanceOf(companyId: number, accountId: number) {
  const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
  return b ? money(b.net).toFixed(2) : "0.00";
}

/** A company (no inventory) with two suppliers. */
async function setup() {
  const ctx = await freshCompany();
  const supplier = await createSupplier(db, ctx.companyId, { name: "Springfield Power", paymentTermsDays: 14 });
  const other = await createSupplier(db, ctx.companyId, { name: "Office Depot" });
  const utilities = ctx.acct("5300");
  const supplies = ctx.acct("5400");
  const payable = ctx.acct("2010");
  const tax = ctx.acct("2100");
  const bill = (over: Partial<BillInput> = {}): BillInput => ({
    supplierId: supplier.id,
    billDate: "2026-03-05",
    supplierReference: null,
    lines: [{ description: "Electricity March", accountId: utilities, quantity: "1", unitPrice: "100", taxRate: "12" }],
    ...over,
  });
  const post = (over: Partial<BillInput> = {}) => createBill(db, ctx.companyId, bill(over), { post: true });
  const pay = (over: Partial<SupplierPaymentInput> = {}): SupplierPaymentInput => ({
    supplierId: supplier.id,
    paymentDate: "2026-03-20",
    paidFromAccountId: ctx.cash,
    method: "bank_transfer",
    amount: "0",
    allocations: [],
    ...over,
  });
  return { ...ctx, supplier, other, utilities, supplies, payable, tax, bill, post, pay };
}

describe("supplier bills", () => {
  it("posting debits the line accounts and reclaims tax, crediting Accounts Payable", async () => {
    const { companyId, post, utilities, supplies, payable, tax, supplier } = await setup();
    const b = await post({
      supplierReference: "INV-881",
      lines: [
        { description: "Electricity", accountId: utilities, quantity: "1", unitPrice: "100", taxRate: "12" },
        { description: "Paper", accountId: supplies, quantity: "3", unitPrice: "3.335", taxRate: "12" },
        { description: "Water", accountId: utilities, unitPrice: "20" }, // quantity defaults to 1, no tax
      ],
    });
    // 100 + 10.01 (3 x 3.335 = 10.005 rounds up) + 20 = 130.01; tax 12.00 + 1.20 = 13.20
    expect(b).toMatchObject({ status: "posted", billNumber: 1, label: "BILL-0001", subtotal: "130.0100", taxTotal: "13.2000", total: "143.2100" });
    expect(b.dueDate).toBe("2026-03-19"); // supplier terms: 14 days
    expect(b.balanceDue).toBe("143.2100");
    const entry = await getEntry(db, companyId, b.journalEntry!.id);
    expect(entry.description).toBe(`Bill BILL-0001: ${supplier.name}`);
    const amounts = Object.fromEntries(entry.lines.map((l) => [l.accountId, [l.debit, l.credit]]));
    expect(amounts[utilities]).toEqual(["120.0000", "0.0000"]);
    expect(amounts[supplies]).toEqual(["10.0100", "0.0000"]);
    expect(amounts[tax]).toEqual(["13.2000", "0.0000"]);
    expect(amounts[payable]).toEqual(["0.0000", "143.2100"]);
    expect(await balanceOf(companyId, payable)).toBe("-143.21");
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
    // The entry belongs to the bill.
    await expectLedgerError(reverseEntry(db, companyId, b.journalEntry!.id, { date: "2026-03-06" }), "IMMUTABLE");
  });

  it("drafts touch no ledger, can be edited and deleted, and get a number only when posted", async () => {
    const { companyId, bill, payable, utilities } = await setup();
    const draft = await createBill(db, companyId, bill());
    expect(draft).toMatchObject({ status: "draft", billNumber: null, label: "Draft", total: "112.0000" });
    expect(await balanceOf(companyId, payable)).toBe("0.00");
    const edited = await updateBillDraft(db, companyId, draft.id, bill({
      dueDate: "2026-04-30",
      lines: [{ description: "Electricity", accountId: utilities, quantity: "2", unitPrice: "50" }],
    }));
    expect(edited).toMatchObject({ total: "100.0000", dueDate: "2026-04-30" });
    const posted = await postBill(db, companyId, draft.id);
    expect(posted.billNumber).toBe(1);
    await expectLedgerError(updateBillDraft(db, companyId, draft.id, bill()), "IMMUTABLE");
    await expectLedgerError(deleteBillDraft(db, companyId, draft.id), "IMMUTABLE");

    const other = await createBill(db, companyId, bill());
    await deleteBillDraft(db, companyId, other.id);
    await expectLedgerError(getBill(db, companyId, other.id), "NOT_FOUND");
    expect((await billStats(db, companyId, "2026-03-10")).drafts).toBe(0);
  });

  it("refuses bad lines, duplicate supplier invoices, closed periods and tax without a tax account", async () => {
    const { companyId, post, payable, tax, supplier, other, acct } = await setup();
    await expectLedgerError(post({ lines: [] }), "VALIDATION");
    await expectLedgerError(post({ dueDate: "2026-03-01" }), "VALIDATION");
    for (const accountId of [payable, tax, acct("1100"), acct("4010"), acct("3010"), acct("1000")]) {
      await expectLedgerError(post({ lines: [{ description: "x", accountId, unitPrice: "1" }] }), "ACCOUNT_INVALID");
    }
    await post({ supplierReference: "A-1" });
    await expectLedgerError(post({ supplierReference: "A-1" }), "VALIDATION");
    // The same number from another supplier is a different invoice.
    expect((await post({ supplierId: other.id, supplierReference: "A-1" })).billNumber).toBe(2);

    const period = await findPeriodForDate(db, companyId, "2026-01-15");
    await closePeriod(db, companyId, period!.id);
    await expectLedgerError(post({ billDate: "2026-01-15" }), "PERIOD_CLOSED");

    await updateInvoiceSettings(db, companyId, { receivableAccountId: acct("1100"), salesTaxAccountId: null });
    await expectLedgerError(post(), "VALIDATION");
    // Refused bills use up no number.
    expect((await post({ lines: [{ description: "No tax", accountId: acct("5300"), unitPrice: "5" }] })).billNumber).toBe(3);
    expect((await listBills(db, companyId, { today: "2026-03-10", supplierId: supplier.id })).length).toBe(2);
    // Bill-date period, paging and the count agree with the list.
    const today = "2026-03-10";
    expect(await countBills(db, companyId, { today })).toBe(3);
    expect(await countBills(db, companyId, { today, search: "a-1" })).toBe(2);
    expect(await countBills(db, companyId, { today, to: "2026-02-28" })).toBe(0);
    const all = await listBills(db, companyId, { today });
    expect((await listBills(db, companyId, { today, limit: 1, offset: 1 })).map((b) => b.id)).toEqual([all[1].id]);
  });

  it("voiding reverses the entry and is blocked while the bill has payments", async () => {
    const { companyId, post, pay, payable } = await setup();
    const b = await post();
    const p = await recordSupplierPayment(db, companyId, pay({ amount: "12", allocations: [{ billId: b.id, amount: "12" }] }));
    await expectLedgerError(voidBill(db, companyId, b.id, { date: "2026-03-25" }), "VALIDATION");
    await voidSupplierPayment(db, companyId, p.id, { date: "2026-03-25" });
    await expectLedgerError(voidBill(db, companyId, b.id, { date: "2026-03-01" }), "VALIDATION");
    const voided = await voidBill(db, companyId, b.id, { date: "2026-03-26" });
    expect(voided).toMatchObject({ status: "void", balanceDue: "0.0000" });
    expect(await balanceOf(companyId, payable)).toBe("0.00");
    await expectLedgerError(voidBill(db, companyId, b.id, { date: "2026-03-27" }), "ALREADY_REVERSED");
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
  });

  it("Accounts Payable can't change while bills are unpaid", async () => {
    const { companyId, post, pay, acct, cash } = await setup();
    expect(await getPurchaseSettings(db, companyId)).toMatchObject({ payableAccountId: acct("2010"), defaultPaymentAccountId: cash });
    const b = await post();
    await expectLedgerError(updatePurchaseSettings(db, companyId, { payableAccountId: acct("2500"), defaultPaymentAccountId: cash }), "VALIDATION");
    await recordSupplierPayment(db, companyId, pay({ amount: "112", allocations: [{ billId: b.id, amount: "112" }] }));
    const s = await updatePurchaseSettings(db, companyId, { payableAccountId: acct("2500"), defaultPaymentAccountId: acct("1010") });
    expect(s.payableAccountId).toBe(acct("2500"));
    await expectLedgerError(updatePurchaseSettings(db, companyId, { payableAccountId: acct("2500"), defaultPaymentAccountId: acct("1100") }), "VALIDATION");
  });
});

describe("supplier payments", () => {
  it("pays several bills, partly, and posts Dr AP / Cr bank", async () => {
    const { companyId, post, pay, payable, cash, utilities } = await setup();
    const b1 = await post(); // 112.00
    const b3 = await post({ billDate: "2026-03-06", lines: [{ description: "Gas", accountId: utilities, unitPrice: "50" }] });
    const p = await recordSupplierPayment(db, companyId, pay({
      amount: "130",
      reference: "TRF-1",
      allocations: [{ billId: b1.id, amount: "112" }, { billId: b3.id, amount: "18" }],
    }));
    expect(p).toMatchObject({ label: "BP-0001", amount: "130.0000", status: "posted" });
    expect(await balanceOf(companyId, payable)).toBe("-32.00");
    expect(await balanceOf(companyId, cash)).toBe("-130.00");
    expect((await getBill(db, companyId, b1.id)).balanceDue).toBe("0.0000");
    expect((await getBill(db, companyId, b3.id)).balanceDue).toBe("32.0000");
    expect((await openBills(db, companyId, b1.supplierId)).map((b) => b.id)).toEqual([b3.id]);
    expect((await listBills(db, companyId, { filter: "paid", today: "2026-03-20" })).map((b) => b.id)).toEqual([b1.id]);
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
    await expectLedgerError(reverseEntry(db, companyId, p.journalEntry!.id, { date: "2026-03-25" }), "IMMUTABLE");
  });

  it("refuses overpaying, applying more than was paid, another supplier's bills, drafts and early dates", async () => {
    const { companyId, post, pay, bill, other, acct } = await setup();
    const b = await post();
    await expectLedgerError(recordSupplierPayment(db, companyId, pay({ amount: "113", allocations: [{ billId: b.id, amount: "113" }] })), "OVERPAYMENT");
    await expectLedgerError(recordSupplierPayment(db, companyId, pay({ amount: "40", allocations: [{ billId: b.id, amount: "50" }] })), "OVERPAYMENT");
    await expectLedgerError(recordSupplierPayment(db, companyId, pay({ supplierId: other.id, amount: "10", allocations: [{ billId: b.id, amount: "10" }] })), "OVERPAYMENT");
    const draft = await createBill(db, companyId, bill());
    await expectLedgerError(recordSupplierPayment(db, companyId, pay({ amount: "10", allocations: [{ billId: draft.id, amount: "10" }] })), "OVERPAYMENT");
    await expectLedgerError(recordSupplierPayment(db, companyId, pay({ paymentDate: "2026-03-01", amount: "10", allocations: [{ billId: b.id, amount: "10" }] })), "OVERPAYMENT");
    for (const account of [acct("2010"), acct("1100"), acct("5300")]) {
      await expectLedgerError(recordSupplierPayment(db, companyId, pay({ paidFromAccountId: account, amount: "10", allocations: [{ billId: b.id, amount: "10" }] })), "ACCOUNT_INVALID");
    }
    // Nothing was recorded, so the next payment is still BP-0001.
    expect((await recordSupplierPayment(db, companyId, pay({ amount: "10", allocations: [{ billId: b.id, amount: "10" }] }))).paymentNumber).toBe(1);
  });

  it("parallel payments get unique, gapless numbers and never overpay a bill", async () => {
    const { companyId, post, pay } = await setup();
    const bs = [];
    for (let i = 0; i < 4; i++) bs.push(await post());
    const results = await Promise.allSettled(
      bs.flatMap((b) => [
        recordSupplierPayment(db, companyId, pay({ amount: "112", allocations: [{ billId: b.id, amount: "112" }] })),
        recordSupplierPayment(db, companyId, pay({ amount: "112", allocations: [{ billId: b.id, amount: "112" }] })),
      ]),
    );
    const ok = results.filter((r) => r.status === "fulfilled").map((r) => r.value.paymentNumber);
    expect(ok.sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    for (const b of bs) expect((await getBill(db, companyId, b.id)).balanceDue).toBe("0.0000");
  });

  it("voiding a payment reverses it and reopens the bills", async () => {
    const { companyId, post, pay, payable } = await setup();
    const b = await post();
    const p = await recordSupplierPayment(db, companyId, pay({ amount: "112", allocations: [{ billId: b.id, amount: "112" }] }));
    const voided = await voidSupplierPayment(db, companyId, p.id, { date: "2026-03-22" });
    expect(voided.status).toBe("void");
    const reversal = await getEntry(db, companyId, voided.voidEntry!.id);
    expect(reversal).toMatchObject({ status: "posted", reversalOf: { id: p.journalEntry!.id } });
    expect((await getBill(db, companyId, b.id)).balanceDue).toBe("112.0000");
    expect(await balanceOf(companyId, payable)).toBe("-112.00");
    await expectLedgerError(voidSupplierPayment(db, companyId, p.id, { date: "2026-03-23" }), "ALREADY_REVERSED");
  });
});

describe("stock receipts on account become bills", () => {
  async function stockSetup() {
    const ctx = await setup();
    const settings = await getInventorySettings(db, ctx.companyId);
    await enableInventory(db, ctx.companyId, settings);
    const [main] = await listLocations(db, ctx.companyId);
    const widget = await createItem(db, ctx.companyId, { name: "Widget", trackStock: true, revenueAccountId: ctx.acct("4010") });
    const receive = (creditAccountId: number, reference: string | null = "DN-7") =>
      createReceipt(
        db,
        ctx.companyId,
        {
          supplierId: ctx.supplier.id,
          locationId: main.id,
          receiptDate: "2026-03-02",
          reference,
          creditAccountId,
          lines: [{ itemId: widget.id, quantity: "10", unitCost: "4.5" }],
        },
        { post: true },
      );
    return { ...ctx, receive, inventory: settings.inventoryAccountId! };
  }

  it("a receipt on AP gets a posted bill sharing its entry; one paid from the bank gets none", async () => {
    const { companyId, receive, payable, cash, pay } = await stockSetup();
    const r = await receive(payable);
    const link = await findBillForReceipt(db, companyId, r.id);
    const b = await getBill(db, companyId, link!.id);
    expect(b).toMatchObject({ status: "posted", label: "BILL-0001", total: "45.0000", taxTotal: "0.0000", supplierReference: "DN-7", dueDate: "2026-03-16" });
    expect(b.journalEntry!.id).toBe(r.journalEntry!.id);
    expect(b.lines).toEqual([]);
    expect(b.receiptLines).toHaveLength(1);
    expect(await balanceOf(companyId, payable)).toBe("-45.00"); // posted once
    expect((await payablesCheck(db, companyId)).matches).toBe(true);

    const paidNow = await receive(cash, null);
    expect(await findBillForReceipt(db, companyId, paidNow.id)).toBeNull();

    // Receipt bills are voided through their receipt only.
    await expectLedgerError(voidBill(db, companyId, b.id, { date: "2026-03-05" }), "IMMUTABLE");
    // Paid like any bill.
    await recordSupplierPayment(db, companyId, pay({ amount: "45", allocations: [{ billId: b.id, amount: "45" }] }));
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
    expect((await trialBalance(db, companyId)).balanced).toBe(true);
  });

  it("voiding the receipt voids its bill, and is refused once the bill has payments", async () => {
    const { companyId, receive, payable, pay } = await stockSetup();
    const r1 = await receive(payable, "DN-1");
    const r1Bill = (await findBillForReceipt(db, companyId, r1.id))!;
    const voided = await voidReceipt(db, companyId, r1.id, { date: "2026-03-03" });
    const b1 = await getBill(db, companyId, r1Bill.id);
    expect(b1).toMatchObject({ status: "void" });
    expect(b1.voidEntry!.id).toBe(voided.voidEntry!.id);
    expect(await balanceOf(companyId, payable)).toBe("0.00");

    const r2 = await receive(payable, "DN-2");
    const b2 = (await findBillForReceipt(db, companyId, r2.id))!;
    expect(b2.billNumber).toBe(2);
    const p = await recordSupplierPayment(db, companyId, pay({ amount: "5", allocations: [{ billId: b2.id, amount: "5" }] }));
    await expectLedgerError(voidReceipt(db, companyId, r2.id, { date: "2026-03-21" }), "VALIDATION");
    await voidSupplierPayment(db, companyId, p.id, { date: "2026-03-21" });
    await voidReceipt(db, companyId, r2.id, { date: "2026-03-21" });
    expect((await getBill(db, companyId, b2.id)).status).toBe("void");
    expect((await payablesCheck(db, companyId)).matches).toBe(true);
  });
});

describe("aged payables", () => {
  it("buckets unpaid bills, rebuilds a past date and reconciles to Accounts Payable", async () => {
    const { companyId, post, pay, other, utilities } = await setup();
    const old = await post({ billDate: "2026-01-10", dueDate: "2026-01-20" }); // 112
    const recent = await post({ billDate: "2026-03-01", dueDate: "2026-03-31" }); // 112
    const otherBill = await post({ supplierId: other.id, billDate: "2026-02-01", dueDate: "2026-02-10", lines: [{ description: "Toner", accountId: utilities, unitPrice: "40" }] });
    const p = await recordSupplierPayment(db, companyId, pay({ paymentDate: "2026-03-15", amount: "62", allocations: [{ billId: old.id, amount: "62" }] }));

    const now = await agedPayables(db, companyId, { asOf: "2026-03-20" });
    // Old bill: 50 left, 59 days late; other bill: 38 days late; recent bill not yet due.
    expect(now.total).toBe("202.0000");
    expect(now.totals).toEqual({ current: "112.0000", d1_30: "0.0000", d31_60: "90.0000", d61_90: "0.0000", d90_plus: "0.0000" });
    expect(now.suppliers.map((s) => s.name)).toEqual(["Office Depot", "Springfield Power"]);
    expect(now.matches).toBe(true);

    // Before the payment, the old bill was owed in full.
    const before = await agedPayables(db, companyId, { asOf: "2026-03-10" });
    expect(before.total).toBe("264.0000");
    expect(before.matches).toBe(true);

    // Voids after the date don't change history.
    await voidSupplierPayment(db, companyId, p.id, { date: "2026-03-25" });
    await voidBill(db, companyId, otherBill.id, { date: "2026-03-26" });
    expect((await agedPayables(db, companyId, { asOf: "2026-03-20" })).total).toBe("202.0000");
    const later = await agedPayables(db, companyId, { asOf: "2026-03-31" });
    expect(later.total).toBe("224.0000");
    expect(later.matches).toBe(true);
    expect((await agedPayables(db, companyId, { asOf: "2026-03-31", supplierId: other.id })).suppliers).toEqual([]);
    expect(later.suppliers[0].bills.map((b) => b.id)).toEqual([old.id, recent.id]);
  });
});

describe("purchasing exports", () => {
  it("builds the bills, supplier payments, aged payables and suppliers CSVs", async () => {
    const { companyId, post, pay } = await setup();
    const b = await post({ supplierReference: "=HYPERLINK(1)" });
    await recordSupplierPayment(db, companyId, pay({ amount: "12", allocations: [{ billId: b.id, amount: "12" }] }));
    const base = { db, companyId, companyName: "Test", canViewAudit: false, inventory: false };
    const csv = async (name: string, params = new URLSearchParams()) => (await buildExport(name, { ...base, params })).csv;
    const bills = await csv("bills");
    expect(bills).toContain("BILL-0001");
    expect(bills).toContain("'=HYPERLINK(1)");
    expect(await csv("supplier-payments")).toContain("BP-0001");
    expect(await csv("aged-payables", new URLSearchParams({ asOf: "2026-03-20" }))).toContain("100.00");
    expect(await csv("suppliers")).toContain("Springfield Power,,,,,14,yes");
  });
});

describe("purchasing database guards", () => {
  const pool = () => getPool();
  const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
    expect(pool().query(sql, params)).rejects.toThrow(pattern);

  it("posted bills, their lines, payments and allocations are immutable", async () => {
    const { companyId, post, pay, bill } = await setup();
    const b = await post();
    const p = await recordSupplierPayment(db, companyId, pay({ amount: "12", allocations: [{ billId: b.id, amount: "12" }] }));
    await rawFails("UPDATE bills SET total = 1 WHERE id = ?", [b.id], /immutable/);
    await rawFails("DELETE FROM bills WHERE id = ?", [b.id], /cannot be deleted/);
    await rawFails("DELETE FROM bill_lines WHERE bill_id = ?", [b.id], /cannot be deleted/);
    await rawFails("UPDATE bill_lines SET amount = 1 WHERE bill_id = ?", [b.id], /replaced, not edited/);
    await rawFails(
      "INSERT INTO bill_lines (bill_id, line_no, description, account_id, quantity, unit_price) SELECT ?, 9, 'x', account_id, 1, 1 FROM bill_lines WHERE bill_id = ? LIMIT 1",
      [b.id, b.id],
      /cannot add lines/,
    );
    await rawFails("UPDATE bills SET status = 'void', void_entry_id = journal_entry_id, voided_at = NOW(3) WHERE id = ?", [b.id], /with payments cannot be voided/);
    await rawFails("UPDATE supplier_payments SET amount = 1 WHERE id = ?", [p.id], /immutable/);
    await rawFails("DELETE FROM supplier_payments WHERE id = ?", [p.id], /cannot be deleted/);
    await rawFails("UPDATE supplier_payment_allocations SET amount = 1 WHERE payment_id = ?", [p.id], /immutable/);
    await rawFails("DELETE FROM supplier_payment_allocations WHERE payment_id = ?", [p.id], /cannot be deleted/);
    // Allocations can't take a payment beyond its amount or a bill beyond its total.
    const b2 = await post();
    await rawFails("INSERT INTO supplier_payment_allocations (payment_id, bill_id, amount) VALUES (?, ?, 1)", [p.id, b2.id], /exceed the payment/);
    // Bills are born drafts, unless they mirror a posted receipt.
    await rawFails(
      "INSERT INTO bills (company_id, bill_number, status, supplier_id, bill_date, due_date, total, subtotal, journal_entry_id) SELECT company_id, 99, 'posted', supplier_id, bill_date, due_date, total, subtotal, journal_entry_id FROM bills WHERE id = ?",
      [b.id],
      /created as drafts/,
    );
    // A draft can't be posted without a posted entry or with totals that differ from its lines.
    const draft = await createBill(db, companyId, bill());
    await rawFails("UPDATE bills SET status = 'posted', bill_number = 98, journal_entry_id = ? , total = 1, subtotal = 1, tax_total = 0 WHERE id = ?", [b.journalEntry!.id, draft.id], /totals do not match/);
  });
});
