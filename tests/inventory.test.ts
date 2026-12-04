import type { ResultSetHeader } from "mysql2";
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createItem, getItem, updateItem } from "@/lib/catalog/items";
import { hasFeature, listFeatures } from "@/lib/features";
import {
  costOut,
  createLocation,
  createReceipt,
  createSupplier,
  disableInventory,
  enableInventory,
  getInventorySettings,
  inventoryValuation,
  itemMovements,
  postAdjustment,
  postReceipt,
  postStockCount,
  postTransfer,
  updateLocation,
  voidReceipt,
} from "@/lib/inventory";
import { createCustomer, createInvoice, getInvoice, issueInvoice, voidInvoice } from "@/lib/invoicing";
import {
  closePeriod,
  createEntry,
  findPeriodForDate,
  getEntry,
  LedgerError,
  listAccounts,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import { setUpCompany } from "@/lib/ledger/setup";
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

/** A company with inventory on, a second location, a supplier, a customer and a stocked item. */
async function stockCompany() {
  const ctx = await freshCompany();
  const settings = await getInventorySettings(db, ctx.companyId);
  await enableInventory(db, ctx.companyId, settings);
  const { listLocations } = await import("@/lib/inventory");
  const [main] = await listLocations(db, ctx.companyId);
  const store = await createLocation(db, ctx.companyId, { code: "store", name: "Store" });
  const supplier = await createSupplier(db, ctx.companyId, { name: "Widget Wholesale" });
  const customer = await createCustomer(db, ctx.companyId, { name: "Buyer" });
  const sales = ctx.acct("4010");
  const widget = await createItem(db, ctx.companyId, {
    sku: "W-1",
    name: "Widget",
    salePrice: "10",
    revenueAccountId: sales,
    trackStock: true,
    reorderLevel: "3",
  });
  const inventory = settings.inventoryAccountId!;
  const cogs = settings.cogsAccountId!;
  const shrink = settings.adjustmentAccountId!;
  const payable = settings.payableAccountId!;

  const receive = (quantity: string, unitCost: string, date = "2026-03-01", locationId = main.id, post = true) =>
    createReceipt(
      db,
      ctx.companyId,
      {
        supplierId: supplier.id,
        locationId,
        receiptDate: date,
        creditAccountId: payable,
        lines: [{ itemId: widget.id, quantity, unitCost }],
      },
      { post },
    );
  const sell = (quantity: string, date = "2026-03-10", locationId: number | null = main.id) =>
    createInvoice(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: date,
        dueDate: date,
        locationId,
        lines: [{ description: "Widget", quantity, unitPrice: "10", revenueAccountId: sales, itemId: widget.id }],
      },
      { issue: true },
    );
  const reconcile = async () => {
    const v = await inventoryValuation(db, ctx.companyId);
    expect(v.difference, "inventory GL balance equals stock value").toBe("0.0000");
    expect((await trialBalance(db, ctx.companyId)).balanced).toBe(true);
    return v;
  };
  return { ...ctx, main, store, supplier, customer, sales, widget, inventory, cogs, shrink, payable, receive, sell, reconcile };
}

async function balance(companyId: number, accountId: number) {
  const { accountNet } = await import("@/lib/inventory");
  return money(await accountNet(db, companyId, accountId)).toFixed(2);
}

describe("weighted-average costing", () => {
  it("takes value in proportion, rounds half up to cents, and empties cleanly", () => {
    expect(costOut(money(20), money(120), money(5)).toFixed(2)).toBe("30.00");
    // 3 units worth 10.00: one unit costs 3.333 -> 3.33; the last one takes what is left.
    expect(costOut(money(3), money(10), money(1)).toFixed(2)).toBe("3.33");
    expect(costOut(money(1), money("3.34"), money(1)).toFixed(2)).toBe("3.34");
    expect(costOut(money(2), money("0.01"), money(1)).toFixed(2)).toBe("0.01"); // 0.005 rounds up, capped at value
    expect(() => costOut(money(1), money(1), money(2))).toThrow();
  });
});

describe("the inventory module is optional", () => {
  it("is off by default: invoices work as before and inventory actions are refused", async () => {
    const ctx = await freshCompany();
    expect(await listFeatures(db, ctx.companyId)).toEqual([]);
    // Suppliers are for everyone (bills); stocked items need inventory.
    expect((await createSupplier(db, ctx.companyId, { name: "X" })).name).toBe("X");
    await expectLedgerError(
      createItem(db, ctx.companyId, { name: "Box", trackStock: true }),
      "FEATURE_DISABLED",
    );

    // The catalog works for everyone: a service item used on an invoice.
    const service = ctx.acct("4020");
    const consulting = await createItem(db, ctx.companyId, {
      name: "Consulting (hour)",
      salePrice: "150",
      revenueAccountId: service,
    });
    const customer = await createCustomer(db, ctx.companyId, { name: "Client" });
    const inv = await createInvoice(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: "2026-02-01",
        dueDate: "2026-02-15",
        locationId: 999, // ignored with inventory off
        lines: [{ description: "Consulting", quantity: "2", unitPrice: "150", revenueAccountId: service, itemId: consulting.id }],
      },
      { issue: true },
    );
    expect(inv).toMatchObject({ status: "issued", location: null, costOfGoods: null });
    expect(inv.lines[0]).toMatchObject({ itemId: consulting.id, itemName: "Consulting (hour)" });
    const entry = await getEntry(db, ctx.companyId, inv.journalEntry!.id);
    expect(entry.lines).toHaveLength(2); // Dr AR / Cr revenue only

    // Manual journals may still use 1200 Inventory while the module is off.
    const manual = await createEntry(
      db,
      ctx.companyId,
      { date: "2026-02-02", description: "Bought stock (periodic)", lines: [{ accountId: ctx.acct("1200"), debit: "50" }, { accountId: ctx.cash, credit: "50" }] },
      { post: true },
    );
    expect(manual.status).toBe("posted");
  });

  it("turning it on creates a location and makes Inventory a control account", async () => {
    const { companyId, inventory, main, cash } = await stockCompany();
    expect(await hasFeature(db, companyId, "inventory")).toBe(true);
    expect(main).toMatchObject({ code: "MAIN", name: "Main" });
    const inv = (await listAccounts(db, companyId)).find((a) => a.id === inventory)!;
    expect(inv.isControl).toBe(true);
    const err = await expectLedgerError(
      createEntry(
        db,
        companyId,
        { date: "2026-03-01", description: "By hand", lines: [{ accountId: inventory, debit: "5" }, { accountId: cash, credit: "5" }] },
        { post: true },
      ),
      "ACCOUNT_INVALID",
    );
    expect(err.message).toMatch(/control account/);
    // Drafts can't use it either.
    await expectLedgerError(
      createEntry(db, companyId, { date: "2026-03-01", description: "Draft", lines: [{ accountId: inventory, debit: "5" }] }),
      "ACCOUNT_INVALID",
    );
  });

  it("can be set up at company creation, and turned off only with no stock", async () => {
    const c = await setUpCompany(db, { name: `Inv Co ${Date.now()}`, years: [2026], inventory: true });
    expect(await hasFeature(db, c.id, "inventory")).toBe(true);

    const { companyId, receive, widget, main, shrink, inventory } = await stockCompany();
    await receive("2", "4");
    await expectLedgerError(disableInventory(db, companyId), "VALIDATION");
    await postAdjustment(db, companyId, {
      locationId: main.id,
      adjustmentDate: "2026-03-02",
      reason: "Write off",
      offsetAccountId: shrink,
      lines: [{ itemId: widget.id, quantity: "-2" }],
    });
    await disableInventory(db, companyId);
    expect(await hasFeature(db, companyId, "inventory")).toBe(false);
    expect((await listAccounts(db, companyId)).find((a) => a.id === inventory)!.isControl).toBe(false);
  });
});

describe("stock receipts", () => {
  it("posts Dr Inventory / Cr Payable, adds stock, and averages the cost", async () => {
    const { companyId, receive, widget, inventory, payable, main, reconcile } = await stockCompany();
    const r1 = await receive("10", "5");
    expect(r1).toMatchObject({ status: "posted", receiptNumber: 1, label: "RCV-0001", total: "50.0000" });
    const entry = await getEntry(db, companyId, r1.journalEntry!.id);
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [inventory, "50.0000", "0.0000"],
      [payable, "0.0000", "50.0000"],
    ]);
    await receive("10", "7");
    const item = await getItem(db, companyId, widget.id);
    expect([item.quantityOnHand, item.inventoryValue]).toEqual(["20.0000", "120.0000"]);
    const v = await reconcile();
    expect(v.rows[0]).toMatchObject({ quantity: "20.0000", value: "120.0000", averageCost: "6.0000" });
    expect(v.rows[0].byLocation[main.id]).toBe("20.0000");
  });

  it("drafts touch nothing; posting validates; void only while the stock is untouched", async () => {
    const { companyId, receive, sell, widget, reconcile } = await stockCompany();
    const draft = await receive("4", "2.5", "2026-03-01", undefined, false);
    expect((await getItem(db, companyId, widget.id)).quantityOnHand).toBe("0.0000");
    const posted = await postReceipt(db, companyId, draft.id);

    const second = await receive("1", "3");
    const voided = await voidReceipt(db, companyId, second.id, { date: "2026-03-02" });
    expect(voided.status).toBe("void");
    expect((await getItem(db, companyId, widget.id)).quantityOnHand).toBe("4.0000");
    await reconcile();

    await sell("1");
    const err = await expectLedgerError(voidReceipt(db, companyId, draft.id, { date: "2026-03-20" }), "VALIDATION");
    expect(err.message).toMatch(/has moved since/);
    // Its entry can't be reversed by hand either.
    await expectLedgerError(reverseEntry(db, companyId, posted.journalEntry!.id, { date: "2026-03-20" }), "IMMUTABLE");
  });
});

describe("selling from stock", () => {
  it("posts COGS at average cost in the invoice entry, and voiding returns the goods at that cost", async () => {
    const { companyId, receive, sell, widget, cogs, inventory, reconcile } = await stockCompany();
    await receive("10", "5");
    await receive("10", "7");
    const inv = await sell("5");
    expect(inv.costOfGoods).toBe("30.0000");
    const entry = await getEntry(db, companyId, inv.journalEntry!.id);
    expect(entry.lines.slice(-2).map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [cogs, "30.0000", "0.0000"],
      [inventory, "0.0000", "30.0000"],
    ]);
    expect(entry.totalDebit).toBe(entry.totalCredit);
    expect(await balance(companyId, cogs)).toBe("30.00");
    await reconcile();

    await voidInvoice(db, companyId, inv.id, { date: "2026-03-15" });
    const item = await getItem(db, companyId, widget.id);
    expect([item.quantityOnHand, item.inventoryValue]).toEqual(["20.0000", "120.0000"]);
    expect(await balance(companyId, cogs)).toBe("0.00");
    await reconcile();
    const moves = await itemMovements(db, companyId, widget.id);
    expect(moves.map((m) => m.kind)).toEqual(["receipt", "receipt", "sale", "sale_void"]);
  });

  it("blocks issuing without enough stock at the ship-from location, and uses no number", async () => {
    const { companyId, receive, customer, sales, widget, main, store } = await stockCompany();
    await receive("3", "5");
    const draft = await createInvoice(db, companyId, {
      customerId: customer.id,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      locationId: store.id,
      lines: [{ description: "Widget", quantity: "2", unitPrice: "10", revenueAccountId: sales, itemId: widget.id }],
    });
    const err = await expectLedgerError(issueInvoice(db, companyId, draft.id), "INSUFFICIENT_STOCK");
    expect(err.details?.lineErrors).toEqual({ 0: "Only 0 each of Widget in stock at Store" });

    const noLocation = await createInvoice(db, companyId, {
      customerId: customer.id,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      lines: [{ description: "Widget", quantity: "1", unitPrice: "10", revenueAccountId: sales, itemId: widget.id }],
    });
    await expectLedgerError(issueInvoice(db, companyId, noLocation.id), "VALIDATION");

    const ok = await createInvoice(db, companyId, {
      customerId: customer.id,
      issueDate: "2026-03-10",
      dueDate: "2026-03-10",
      locationId: main.id,
      lines: [
        { description: "Widget", quantity: "2", unitPrice: "10", revenueAccountId: sales, itemId: widget.id },
        { description: "Widget again", quantity: "2", unitPrice: "10", revenueAccountId: sales, itemId: widget.id },
      ],
    });
    // 2 + 2 > 3: the second line is short.
    const short = await expectLedgerError(issueInvoice(db, companyId, ok.id), "INSUFFICIENT_STOCK");
    expect(Object.keys(short.details?.lineErrors as object)).toEqual(["1"]);
    expect((await getInvoice(db, companyId, ok.id)).status).toBe("draft");
  });

  it("refuses to void a stock-selling invoice while inventory is off", async () => {
    const { companyId, receive, sell, widget, main, shrink } = await stockCompany();
    await receive("2", "5");
    const inv = await sell("2");
    await disableInventory(db, companyId); // no stock left, so allowed
    await expectLedgerError(voidInvoice(db, companyId, inv.id, { date: "2026-03-20" }), "FEATURE_DISABLED");
    void widget;
    void main;
    void shrink;
  });
});

describe("adjustments, counts and transfers", () => {
  it("adjusts at average cost against the adjustment account, and counts post the differences", async () => {
    const { companyId, receive, widget, main, shrink, inventory, reconcile } = await stockCompany();
    await receive("10", "5");
    await receive("10", "7");
    const adj = await postAdjustment(db, companyId, {
      locationId: main.id,
      adjustmentDate: "2026-03-05",
      reason: "Damaged in storage",
      offsetAccountId: shrink,
      lines: [{ itemId: widget.id, quantity: "-2" }],
    });
    expect(adj).toMatchObject({ label: "ADJ-0001", valueChange: "-12.0000" });
    const entry = await getEntry(db, companyId, adj.journalEntry!.id);
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [shrink, "12.0000", "0.0000"],
      [inventory, "0.0000", "12.0000"],
    ]);

    const count = await postStockCount(db, companyId, {
      locationId: main.id,
      date: "2026-03-31",
      counts: [{ itemId: widget.id, counted: "17" }],
    });
    expect(count).toMatchObject({ kind: "count", valueChange: "-6.0000" });
    expect(count.lines[0]).toMatchObject({ quantity: "-1.0000", expectedQuantity: "18.0000", countedQuantity: "17.0000" });
    await expectLedgerError(
      postStockCount(db, companyId, { locationId: main.id, date: "2026-03-31", counts: [{ itemId: widget.id, counted: "17" }] }),
      "VALIDATION",
    );
    // Found stock comes in at the average cost.
    const found = await postAdjustment(db, companyId, {
      locationId: main.id,
      adjustmentDate: "2026-03-31",
      reason: "Found",
      offsetAccountId: shrink,
      lines: [{ itemId: widget.id, quantity: "1" }],
    });
    expect(found.valueChange).toBe("6.0000");
    await reconcile();
  });

  it("records opening stock against equity, or as already in the ledger", async () => {
    const { companyId, widget, main, capital, reconcile } = await stockCompany();
    await postAdjustment(db, companyId, {
      kind: "opening",
      locationId: main.id,
      adjustmentDate: "2026-01-01",
      reason: "Opening stock",
      offsetAccountId: capital,
      lines: [{ itemId: widget.id, quantity: "5", unitCost: "4" }],
    });
    await reconcile();
    const already = await postAdjustment(db, companyId, {
      kind: "opening",
      locationId: main.id,
      adjustmentDate: "2026-01-01",
      reason: "Recorded before",
      offsetAccountId: null,
      lines: [{ itemId: widget.id, quantity: "1", unitCost: "4" }],
    });
    expect(already.journalEntry).toBeNull();
    const v = await inventoryValuation(db, companyId);
    expect(v.difference).toBe("-4.0000"); // the ledger does not hold that 4.00 here
    await expectLedgerError(
      postAdjustment(db, companyId, {
        locationId: main.id,
        adjustmentDate: "2026-01-02",
        reason: "x",
        offsetAccountId: null,
        lines: [{ itemId: widget.id, quantity: "-1" }],
      }),
      "VALIDATION",
    );
  });

  it("transfers move quantity only, never more than is there", async () => {
    const { companyId, receive, widget, main, store, reconcile } = await stockCompany();
    await receive("10", "5");
    const t = await postTransfer(db, companyId, {
      fromLocationId: main.id,
      toLocationId: store.id,
      transferDate: "2026-03-03",
      lines: [{ itemId: widget.id, quantity: "4" }],
    });
    expect(t.label).toBe("TRF-0001");
    const v = await reconcile();
    expect(v.rows[0].byLocation).toEqual({ [main.id]: "6.0000", [store.id]: "4.0000" });
    expect(v.rows[0].value).toBe("50.0000");
    await expectLedgerError(
      postTransfer(db, companyId, {
        fromLocationId: store.id,
        toLocationId: main.id,
        transferDate: "2026-03-03",
        lines: [{ itemId: widget.id, quantity: "5" }],
      }),
      "INSUFFICIENT_STOCK",
    );
    await expectLedgerError(updateLocation(db, companyId, store.id, { name: "Store", isActive: false }), "VALIDATION");
  });

  it("a transfer can move all of an item's stock to another location", async () => {
    const { companyId, receive, widget, main, store, reconcile } = await stockCompany();
    await receive("10", "5");
    await postTransfer(db, companyId, {
      fromLocationId: main.id,
      toLocationId: store.id,
      transferDate: "2026-03-03",
      lines: [{ itemId: widget.id, quantity: "10" }],
    });
    const v = await reconcile();
    expect(v.rows[0].byLocation).toEqual({ [main.id]: "0.0000", [store.id]: "10.0000" });
    expect(v.rows[0].value).toBe("50.0000");
  });

  it("closed periods block every stock document, transfers included", async () => {
    const { companyId, receive, widget, main, store } = await stockCompany();
    await receive("5", "5");
    const period = await findPeriodForDate(db, companyId, "2026-04-15");
    await closePeriod(db, companyId, period!.id);
    await expectLedgerError(receive("1", "1", "2026-04-15"), "PERIOD_CLOSED");
    await expectLedgerError(
      postTransfer(db, companyId, {
        fromLocationId: main.id,
        toLocationId: store.id,
        transferDate: "2026-04-15",
        lines: [{ itemId: widget.id, quantity: "1" }],
      }),
      "PERIOD_CLOSED",
    );
  });

  it("a full mixed sequence keeps the ledger equal to the stock value", async () => {
    const s = await stockCompany();
    await s.receive("10", "5");
    await s.receive("10", "7");
    await postTransfer(db, s.companyId, {
      fromLocationId: s.main.id,
      toLocationId: s.store.id,
      transferDate: "2026-03-04",
      lines: [{ itemId: s.widget.id, quantity: "4" }],
    });
    const inv = await s.sell("5");
    await s.sell("4", "2026-03-11", s.store.id);
    await postStockCount(db, s.companyId, {
      locationId: s.main.id,
      date: "2026-03-20",
      counts: [{ itemId: s.widget.id, counted: "10" }],
    });
    await voidInvoice(db, s.companyId, inv.id, { date: "2026-03-21" });
    const v = await s.reconcile();
    expect(v.rows[0].byLocation).toEqual({ [s.main.id]: "15.0000", [s.store.id]: "0.0000" });
  });

  it("numbers stock documents gaplessly under parallel posting", async () => {
    const { companyId, supplier, main, payable, widget } = await stockCompany();
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        createReceipt(
          db,
          companyId,
          {
            supplierId: supplier.id,
            locationId: main.id,
            receiptDate: "2026-03-01",
            creditAccountId: payable,
            lines: [{ itemId: widget.id, quantity: "1", unitCost: "1" }],
          },
          { post: true },
        ),
      ),
    );
    expect(results.map((r) => r.receiptNumber).sort((a, b) => a! - b!)).toEqual([1, 2, 3, 4, 5, 6]);
    expect((await getItem(db, companyId, widget.id)).quantityOnHand).toBe("6.0000");
  });
});

describe("items", () => {
  it("can't stop tracking or be deactivated while holding stock", async () => {
    const { companyId, receive, widget } = await stockCompany();
    await receive("1", "1");
    await expectLedgerError(updateItem(db, companyId, widget.id, { name: "Widget", trackStock: false }), "VALIDATION");
    await expectLedgerError(updateItem(db, companyId, widget.id, { name: "Widget", isActive: false }), "VALIDATION");
    await expectLedgerError(createItem(db, companyId, { name: "Dup", sku: "W-1" }), "CONFLICT");
  });
});

describe("inventory database guards", () => {
  const pool = () => getPool();
  const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
    expect(pool().query(sql, params)).rejects.toThrow(pattern);

  it("stock levels change only through immutable stock moves", async () => {
    const { companyId, receive, widget, main } = await stockCompany();
    const r = await receive("5", "2");
    await rawFails("UPDATE items SET quantity_on_hand = 99 WHERE id = ?", [widget.id], /only through stock moves/);
    await rawFails("UPDATE item_stock SET quantity = 99 WHERE item_id = ?", [widget.id], /only through stock moves/);
    await rawFails("DELETE FROM item_stock WHERE item_id = ?", [widget.id], /only through stock moves/);
    await rawFails("UPDATE stock_moves SET quantity = 1 WHERE item_id = ?", [widget.id], /immutable/);
    await rawFails("DELETE FROM stock_moves WHERE item_id = ?", [widget.id], /cannot be deleted/);
    await rawFails(
      "INSERT INTO stock_moves (company_id, item_id, location_id, move_date, kind, quantity, value) VALUES (?, ?, ?, '2026-03-02', 'adjustment', -6, -12)",
      [companyId, widget.id, main.id],
      /not enough stock/,
    );
    await rawFails("UPDATE stock_receipts SET total = 1 WHERE id = ?", [r.id], /immutable/);
    await rawFails("DELETE FROM stock_receipts WHERE id = ?", [r.id], /cannot be deleted/);
    await rawFails("DELETE FROM items WHERE id = ?", [widget.id], /cannot be deleted/);
    // A raw move that is valid goes through and updates the caches.
    const [ok] = await pool().query<ResultSetHeader>(
      "INSERT INTO stock_moves (company_id, item_id, location_id, move_date, kind, quantity, value) VALUES (?, ?, ?, '2026-03-02', 'adjustment', -1, -2)",
      [companyId, widget.id, main.id],
    );
    expect(ok.affectedRows).toBe(1);
    expect((await getItem(db, companyId, widget.id)).quantityOnHand).toBe("4.0000");
  });

  it("stock moves can't cross companies", async () => {
    const a = await stockCompany();
    const b = await stockCompany();
    await rawFails(
      "INSERT INTO stock_moves (company_id, item_id, location_id, move_date, kind, quantity, value) VALUES (?, ?, ?, '2026-03-02', 'adjustment', 1, 1)",
      [a.companyId, a.widget.id, b.main.id],
      /same company/,
    );
  });
});
