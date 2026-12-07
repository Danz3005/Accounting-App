import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createItem, getItem } from "@/lib/catalog/items";
import {
  createReceipt,
  enableInventory,
  getInventorySettings,
  inventoryValuation,
  listLocations,
} from "@/lib/inventory";
import {
  createCreditNote,
  createCustomer,
  createInvoice,
  creditNoteFromInvoice,
  customerCredits,
  getCreditNote,
  getInvoice,
  issueCreditNote,
  listCreditNotes,
  receivablesCheck,
  recordPayment,
  recordRefund,
  voidCreditNote,
  voidInvoice,
  voidRefund,
  type CreditNoteInput,
} from "@/lib/invoicing";
import { accountBalances, getEntry, LedgerError, trialBalance } from "@/lib/ledger";
import { money } from "@/lib/money";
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

async function balanceOf(companyId: number, accountId: number) {
  const b = (await accountBalances(db, companyId)).find((x) => x.accountId === accountId);
  return b ? money(b.net).toFixed(2) : "0.00";
}

/** One customer, sales at 4010, tax at 2100, and helpers for invoices and credit notes. */
async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Beta Retail" });
  const sales = ctx.acct("4010");
  const tax = ctx.acct("2100");
  const issue = (price: string, taxRate = "0", date = "2026-03-10") =>
    createInvoice(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: date,
        dueDate: "2026-04-09",
        lines: [{ description: "Goods", quantity: "1", unitPrice: price, taxRate, revenueAccountId: sales }],
      },
      { issue: true },
    );
  const credit = (over: Partial<CreditNoteInput> & { price?: string; taxRate?: string } = {}) =>
    createCreditNote(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: "2026-03-15",
        notes: "Price adjustment",
        lines: [
          { description: "Discount", quantity: "1", unitPrice: over.price ?? "10", taxRate: over.taxRate ?? "0", revenueAccountId: sales },
        ],
        ...over,
      },
      { issue: true },
    );
  return { ...ctx, customer, sales, tax, issue, credit };
}

describe("credit notes", () => {
  it("post Dr revenue / Dr tax / Cr receivable, settle the invoice and leave the rest as credit", async () => {
    const { companyId, sales, tax, receivable, cash, customer, issue, credit } = await setup();
    const inv = await issue("100", "10"); // 110.00
    await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: "2026-03-12",
      depositAccountId: cash,
      amount: "50",
      allocations: [{ invoiceId: inv.id, amount: "50" }],
    });
    const cn = await credit({ invoiceId: inv.id, price: "80", taxRate: "10" }); // 88.00
    expect(cn).toMatchObject({ creditNoteNumber: 1, label: "CN-0001", status: "issued", total: "88.0000" });
    const entry = await getEntry(db, companyId, cn.journalEntry!.id);
    const lines = entry.lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
    expect(lines).toEqual([
      [sales, "80.00", "0.00"],
      [tax, "8.00", "0.00"],
      [receivable, "0.00", "88.00"],
    ]);
    // 60 was still owed: that is settled, the other 28 is customer credit.
    expect(cn.applied).toBe("60.0000");
    expect(cn.unused).toBe("28.0000");
    const after = await getInvoice(db, companyId, inv.id);
    expect(after.balanceDue).toBe("0.0000");
    expect(await balanceOf(companyId, receivable)).toBe("-28.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ unpaidInvoices: "0.0000", unusedCredit: "28.0000", matches: true });
    expect((await customerCredits(db, companyId, { customerId: customer.id })).map((c) => [c.label, c.unused])).toEqual([
      ["CN-0001", "28.0000"],
    ]);
    expect((await listCreditNotes(db, companyId, { filter: "unused" })).map((c) => c.label)).toEqual(["CN-0001"]);
  });

  it("can't credit more than the invoice, block voiding the invoice, and copy its lines", async () => {
    const { companyId, issue, credit } = await setup();
    const inv = await issue("100");
    const draft = await creditNoteFromInvoice(db, companyId, inv.id);
    expect(draft.room).toBe("100.0000");
    expect(draft.input.lines).toHaveLength(1);
    await credit({ invoiceId: inv.id, price: "60" });
    await expectLedgerError(credit({ invoiceId: inv.id, price: "50" }), "VALIDATION"); // only 40 left
    expect((await creditNoteFromInvoice(db, companyId, inv.id)).room).toBe("40.0000");
    await credit({ invoiceId: inv.id, price: "40" });
    await expectLedgerError(voidInvoice(db, companyId, inv.id, { date: "2026-03-20" }), "VALIDATION");
    await rawFails(
      "UPDATE invoices SET status = 'void', void_entry_id = journal_entry_id, voided_at = NOW(3) WHERE id = ?",
      [inv.id],
      /with credit notes cannot be voided/,
    );
    // Dated before the invoice: refused, and no number is used up.
    await expectLedgerError(credit({ invoiceId: inv.id, price: "1", issueDate: "2026-03-01" }), "VALIDATION");
    expect((await credit({ price: "5" })).label).toBe("CN-0003");
  });

  it("voiding frees what it settled, and is refused while the credit has been refunded", async () => {
    const { companyId, cash, receivable, issue, credit } = await setup();
    const inv = await issue("100");
    const cn = await credit({ invoiceId: inv.id, price: "100" });
    expect((await getInvoice(db, companyId, inv.id)).balanceDue).toBe("0.0000");
    await voidCreditNote(db, companyId, cn.id, { date: "2026-03-20" });
    expect((await getInvoice(db, companyId, inv.id)).balanceDue).toBe("100.0000");
    expect(await balanceOf(companyId, receivable)).toBe("100.00");

    // A stand-alone credit note is all credit; refund part of it.
    const loose = await credit({ price: "30" });
    expect(loose.unused).toBe("30.0000");
    const refund = await recordRefund(db, companyId, { type: "credit_note", id: loose.id }, {
      refundDate: "2026-03-18",
      paidFromAccountId: cash,
      amount: "10",
    });
    expect(refund.label).toBe("RFD-0001");
    expect((await getCreditNote(db, companyId, loose.id)).unused).toBe("20.0000");
    await expectLedgerError(voidCreditNote(db, companyId, loose.id, { date: "2026-03-20" }), "VALIDATION");
    await voidRefund(db, companyId, refund.id, { date: "2026-03-20" });
    await voidCreditNote(db, companyId, loose.id, { date: "2026-03-20" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "0.0000" });
    expect((await trialBalance(db, companyId)).balanced).toBe(true);
  });

  it("numbers are gapless when issued in parallel", async () => {
    const { companyId, customer, sales } = await setup();
    const drafts = await Promise.all(
      Array.from({ length: 5 }, () =>
        createCreditNote(db, companyId, {
          customerId: customer.id,
          issueDate: "2026-03-15",
          lines: [{ description: "x", quantity: "1", unitPrice: "1", revenueAccountId: sales }],
        }),
      ),
    );
    const issued = await Promise.all(drafts.map((d) => issueCreditNote(db, companyId, d.id)));
    expect(issued.map((c) => c.creditNoteNumber).sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it("are guarded in the database", async () => {
    const { companyId, issue, credit, customer } = await setup();
    const inv = await issue("100");
    const cn = await credit({ price: "20" });
    await rawFails(
      "INSERT INTO credit_notes (company_id, customer_id, status, issue_date) VALUES (?, ?, 'issued', '2026-03-01')",
      [companyId, customer.id],
      /created as drafts/,
    );
    await rawFails("UPDATE credit_notes SET total = 1, subtotal = 1 WHERE id = ?", [cn.id], /immutable/);
    await rawFails("DELETE FROM credit_notes WHERE id = ?", [cn.id], /cannot be deleted/);
    await rawFails("DELETE FROM credit_note_lines WHERE credit_note_id = ?", [cn.id], /cannot be deleted/);
    await rawFails(
      "INSERT INTO credit_note_allocations (credit_note_id, invoice_id, amount, applied_date) VALUES (?, ?, 25, '2026-03-20')",
      [cn.id, inv.id],
      /exceed the credit note total/,
    );
    await rawFails(
      "INSERT INTO credit_note_allocations (credit_note_id, invoice_id, amount, applied_date) VALUES (?, ?, 5, '2026-03-01')",
      [cn.id, inv.id],
      /before the credit note or the invoice date/,
    );
    await getPool().query(
      "INSERT INTO credit_note_allocations (credit_note_id, invoice_id, amount, applied_date) VALUES (?, ?, 5, '2026-03-20')",
      [cn.id, inv.id],
    );
    await rawFails("UPDATE credit_note_allocations SET amount = 1 WHERE credit_note_id = ?", [cn.id], /immutable/);
    await rawFails("DELETE FROM credit_note_allocations WHERE credit_note_id = ?", [cn.id], /cannot be deleted/);
  });
});

/** Inventory on, a stocked widget, and three widgets bought for 10.00 in total, then sold. */
async function stockSetup() {
  const ctx = await setup();
  const settings = await getInventorySettings(db, ctx.companyId);
  await enableInventory(db, ctx.companyId, settings);
  const [main] = await listLocations(db, ctx.companyId);
  const { createSupplier } = await import("@/lib/inventory");
  const supplier = await createSupplier(db, ctx.companyId, { name: "Widget Wholesale" });
  const widget = await createItem(db, ctx.companyId, {
    sku: "W-1",
    name: "Widget",
    salePrice: "10",
    revenueAccountId: ctx.sales,
    trackStock: true,
  });
  await createReceipt(
    db,
    ctx.companyId,
    {
      supplierId: supplier.id,
      locationId: main.id,
      receiptDate: "2026-03-01",
      creditAccountId: ctx.cash,
      lines: [{ itemId: widget.id, quantity: "3", unitCost: "3.3333" }], // 10.00
    },
    { post: true },
  );
  const inv = await createInvoice(
    db,
    ctx.companyId,
    {
      customerId: ctx.customer.id,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      locationId: main.id,
      lines: [{ description: "Widget", quantity: "3", unitPrice: "10", revenueAccountId: ctx.sales, itemId: widget.id }],
    },
    { issue: true },
  );
  const returnLine = (quantity: string) => ({
    description: "Widget returned",
    quantity,
    unitPrice: "10",
    revenueAccountId: ctx.sales,
    itemId: widget.id,
    returnToStock: true,
  });
  const reconcile = async () => {
    expect((await inventoryValuation(db, ctx.companyId)).difference).toBe("0.0000");
    expect((await trialBalance(db, ctx.companyId)).balanced).toBe(true);
  };
  return { ...ctx, settings, main, widget, inv, returnLine, reconcile };
}

describe("returns on credit notes", () => {
  it("bring goods back at the cost they left at; the last unit takes the rest", async () => {
    const { companyId, settings, main, widget, inv, credit, returnLine, reconcile } = await stockSetup();
    const first = await credit({ invoiceId: inv.id, locationId: main.id, lines: [returnLine("1")] });
    expect(first.returnedValue).toBe("3.3300");
    const entry = await getEntry(db, companyId, first.journalEntry!.id);
    const inventoryLine = entry.lines.find((l) => l.accountId === settings.inventoryAccountId);
    const cogsLine = entry.lines.find((l) => l.accountId === settings.cogsAccountId);
    expect(money(inventoryLine!.debit).toFixed(2)).toBe("3.33");
    expect(money(cogsLine!.credit).toFixed(2)).toBe("3.33");
    await reconcile();

    const rest = await credit({ invoiceId: inv.id, locationId: main.id, lines: [returnLine("2")] });
    expect(rest.returnedValue).toBe("6.6700"); // 10.00 - 3.33
    expect(money((await getItem(db, companyId, widget.id)).quantityOnHand).toFixed(0)).toBe("3");
    await reconcile();

    const err = await expectLedgerError(credit({ invoiceId: inv.id, locationId: main.id, lines: [returnLine("1")] }), "VALIDATION");
    expect(err.message).toMatch(/at most 0\.00 more|credited in full/);
  });

  it("can't return more than was sold, without the invoice, or once the stock has moved", async () => {
    const { companyId, main, inv, credit, returnLine, reconcile, customer, sales, widget } = await stockSetup();
    const tooMany = await expectLedgerError(
      credit({ invoiceId: inv.id, locationId: main.id, lines: [{ ...returnLine("4"), unitPrice: "1" }] }),
      "VALIDATION",
    );
    expect(tooMany.details?.lineErrors).toEqual({ 0: "Only 3 each of Widget can still be returned" });
    await expectLedgerError(credit({ lines: [returnLine("1")] }), "VALIDATION"); // no invoice

    const cn = await credit({ invoiceId: inv.id, locationId: main.id, lines: [returnLine("1")] });
    // Sell the returned widget again: the credit note can no longer be voided.
    await createInvoice(
      db,
      companyId,
      {
        customerId: customer.id,
        issueDate: "2026-03-20",
        dueDate: "2026-03-20",
        locationId: main.id,
        lines: [{ description: "Widget", quantity: "1", unitPrice: "10", revenueAccountId: sales, itemId: widget.id }],
      },
      { issue: true },
    );
    const moved = await expectLedgerError(voidCreditNote(db, companyId, cn.id, { date: "2026-03-25" }), "VALIDATION");
    expect(moved.message).toMatch(/has moved since/);
    await reconcile();
  });

  it("voiding takes the returned goods back out at the same value", async () => {
    const { companyId, main, inv, credit, returnLine, reconcile, widget } = await stockSetup();
    const cn = await credit({ invoiceId: inv.id, locationId: main.id, lines: [returnLine("2")] });
    expect(money((await getItem(db, companyId, widget.id)).quantityOnHand).toFixed(0)).toBe("2");
    await voidCreditNote(db, companyId, cn.id, { date: "2026-03-20" });
    expect(money((await getItem(db, companyId, widget.id)).quantityOnHand).toFixed(0)).toBe("0");
    expect((await getInvoice(db, companyId, inv.id)).balanceDue).toBe("30.0000");
    await reconcile();
  });
});
