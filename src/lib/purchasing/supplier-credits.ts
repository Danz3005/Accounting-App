import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  billLines,
  bills,
  companies,
  items,
  journalEntries,
  locations,
  stockMoves,
  stockReceiptLines,
  stockReceipts,
  supplierCreditAllocations,
  supplierCreditLines,
  supplierCredits,
  supplierRefunds,
  suppliers,
  taxCodes,
  users,
  type BillStatus,
  type Company,
} from "@/db/schema";
import type Decimal from "decimal.js";
import { isIsoDate } from "@/lib/dates";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { hasFeature } from "@/lib/features";
import { costOut, docNumber } from "@/lib/inventory/costing";
import { assertActiveLocation } from "@/lib/inventory/locations";
import { assertUntouchedSince, formatQty, insertMoves, StockLedger, stockAt } from "@/lib/inventory/moves";
import { invoiceTotals } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { parseRate } from "@/lib/currency/convert";
import { bookDocument, draftRate } from "@/lib/currency/posting";
import { assertOpeningLines } from "@/lib/opening/rules";
import { applyTaxCodes, assertTaxCodeRates } from "@/lib/tax/codes";
import { recordDocumentTax, reverseDocumentTax } from "@/lib/tax/transactions";
import {
  assertLineAccounts,
  assertSupplier,
  billLineInput,
  formatBillNumber,
  formatSupplierCreditNumber,
  normalizeBillLines,
  type NormalizedBillLine,
} from "./bills";
import { allocateSupplierCreditWithinTx, formatSupplierRefundNumber } from "./credits";
import { billPaidSql, supplierCreditUnusedSql } from "./settled";

// Supplier credit notes: what a supplier gives back on a bill (a price
// correction, a discount after the fact, goods sent back and credited).
//
// They are bills in reverse. A draft is freely editable and touches no
// ledger. Posting assigns the next gapless number (SCN-0001) and posts
// Dr Accounts Payable / Cr each line's account / Cr sales tax (the tax that
// was reclaimed on the bill is given back). Posted credit notes are immutable
// and corrected by voiding (a reversing entry).
//
// A credit note may name the bill it corrects (same supplier, dated on or
// after it): the credit notes on one bill never add up to more than its
// total, a foreign one is booked at the bill's rate, and on posting it settles
// what is still owed on that bill. Whatever is left is supplier credit: it is
// applied to other bills or refunded by the supplier (credits.ts).
//
// Lines go to accounts, as on a bill. A line ticked "return from stock"
// (Inventory module) names a stocked item instead: posting takes the goods out
// of stock at the item's average cost (`costOut`, as a sale does) and credits
// Inventory in the same entry. What the supplier credits above or below that
// cost goes to the inventory adjustments account. Such a line carries no tax,
// like the stock receipt the goods came in on. Voiding puts the goods back at
// the value they left at, while none of the items has moved since.

const LINE_DOC = { line: "supplier credit note line", plural: "Supplier credit notes" };

/** Accepts "SCN-0012", "scn12" or "12". */
export function parseSupplierCreditNumber(text: string): number | null {
  const m = /^(?:scn-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

const truthy = (v: unknown) => v === true || v === "on" || v === "true" || v === "1" || v === 1;

const creditLineInput = billLineInput.extend({
  /** The stocked item sent back (returned lines only). */
  itemId: z.coerce.number().int().nonnegative().nullish(),
  /** The goods leave stock when the credit note is posted. */
  returnFromStock: z.union([z.boolean(), z.string(), z.number()]).nullish(),
});

const creditInput = z.object({
  supplierId: z.coerce.number({ message: "Choose a supplier" }).int().positive("Choose a supplier"),
  /** The bill this corrects, if any. */
  billId: z.coerce.number().int().nonnegative().nullish(),
  /** Where returned goods leave stock from. */
  locationId: z.coerce.number().int().nonnegative().nullish(),
  creditDate: z.string().refine(isIsoDate, "Enter a valid credit note date"),
  /** The supplier's own credit note number. */
  supplierReference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  /** Foreign-currency suppliers, without a bill: the rate to book at; blank takes the rate table's when posted. */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  lines: z.array(creditLineInput).max(200, "A credit note can have at most 200 lines"),
});
export type SupplierCreditInput = z.input<typeof creditInput>;
export type NormalizedSupplierCreditLine = NormalizedBillLine & { itemId: number | null; returnFromStock: boolean };

/** Validates a supplier credit note and computes its lines with the invoice arithmetic. Blank lines are dropped. */
export function normalizeSupplierCredit(input: SupplierCreditInput) {
  const parsed = creditInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  // A returned line's account is the inventory account: the server fills it in.
  const { lines: plain, totals, rows } = normalizeBillLines(d.lines, { accountOptional: (l) => truthy(l.returnFromStock) });
  const lineErrors: Record<number, string> = {};
  const lines: NormalizedSupplierCreditLine[] = plain.map((l, n) => {
    const raw = d.lines[rows[n]];
    const returnFromStock = truthy(raw.returnFromStock);
    if (returnFromStock && !raw.itemId) lineErrors[rows[n]] = "Choose the item being returned";
    else if (returnFromStock && (l.taxCodeId || !money(l.taxRate).isZero())) {
      lineErrors[rows[n]] = "A returned line carries no tax. Put tax the supplier gives back on a line of its own.";
    }
    return { ...l, itemId: returnFromStock ? raw.itemId || null : null, returnFromStock };
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  return {
    supplierId: d.supplierId,
    billId: d.billId || null,
    locationId: d.locationId || null,
    creditDate: d.creditDate,
    supplierReference: d.supplierReference || null,
    notes: d.notes || null,
    exchangeRate: d.exchangeRate ?? null,
    lines,
    subtotal: toDbAmount(totals.subtotal),
    taxTotal: toDbAmount(totals.taxTotal),
    total: toDbAmount(totals.total),
  };
}
type NormalizedSupplierCredit = ReturnType<typeof normalizeSupplierCredit>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function lockCredit(tx: Tx, companyId: number, creditId: number) {
  const [row] = await tx
    .select()
    .from(supplierCredits)
    .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.id, creditId)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Supplier credit note ${creditId} not found.`);
  return row;
}

/** The linked bill must be a posted bill of the same supplier. */
async function assertLinkedBill(tx: Tx, companyId: number, supplierId: number, billId: number, lock = false) {
  const q = tx
    .select()
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)));
  const [bill] = lock ? await q.for("update") : await q;
  if (!bill) throw new LedgerError("VALIDATION", "The bill to credit was not found.");
  if (bill.supplierId !== supplierId) throw new LedgerError("VALIDATION", "The bill belongs to another supplier.");
  if (bill.status !== "posted") {
    throw new LedgerError("VALIDATION", `${formatBillNumber(bill.billNumber)} is ${bill.status === "void" ? "void" : "not posted"}.`);
  }
  return bill;
}

/** Credit notes may come from inactive suppliers (a supplier no longer used can still owe a credit). */
async function validateDraft(tx: Tx, companyId: number, company: Company, data: NormalizedSupplierCredit) {
  const supplier = await assertSupplier(tx, companyId, data.supplierId, { active: false });
  const bill = data.billId ? await assertLinkedBill(tx, companyId, data.supplierId, data.billId) : null;
  const ordinary = data.lines.filter((l) => !l.returnFromStock);
  if (ordinary.length) {
    await assertLineAccounts(
      tx,
      companyId,
      company,
      ordinary.map((l) => l.accountId),
      LINE_DOC,
    );
  }
  const returning = data.lines.filter((l) => l.returnFromStock);
  if (returning.length) {
    await assertReturnSetup(tx, companyId, company);
    if (!data.locationId) throw new LedgerError("VALIDATION", "Choose where the returned goods leave stock from.");
    await assertActiveLocation(tx, companyId, data.locationId);
    await loadReturnedItems(tx, companyId, returning);
  }
  return {
    // Only a credit note that returns goods keeps a location.
    locationId: returning.length ? data.locationId : null,
    // A returned line sits on the inventory account, whatever was sent.
    lines: data.lines.map((l) => (l.returnFromStock ? { ...l, accountId: company.inventoryAccountId! } : l)),
    currency: supplier.currency,
    // A linked credit note follows its bill's rate, whatever was typed.
    exchangeRate: bill ? (supplier.currency ? bill.exchangeRate : null) : draftRate(supplier.currency, data.exchangeRate, parseRate),
  };
}

async function replaceLines(tx: Tx, creditId: number, lines: NormalizedSupplierCreditLine[]) {
  await tx.delete(supplierCreditLines).where(eq(supplierCreditLines.creditId, creditId));
  await tx.insert(supplierCreditLines).values(lines.map((l) => ({ creditId, ...l })));
}

/** Returning goods needs the Inventory module with its accounts chosen. */
async function assertReturnSetup(
  tx: Tx,
  companyId: number,
  company: { inventoryAccountId: number | null; adjustmentAccountId: number | null },
) {
  if (!(await hasFeature(tx, companyId, "inventory"))) {
    throw new LedgerError("FEATURE_DISABLED", "Returning goods from stock needs the Inventory module.");
  }
  if (!company.inventoryAccountId || !company.adjustmentAccountId) {
    throw new LedgerError("VALIDATION", "Finish Inventory settings (inventory and adjustments accounts) first.");
  }
}

/**
 * The items of the returned lines, locked. They must track stock; an inactive
 * item can still be sent back (what is left of a discontinued product).
 */
async function loadReturnedItems(tx: Tx, companyId: number, lines: Array<{ itemId: number | null; lineNo: number }>) {
  const ids = [...new Set(lines.map((l) => l.itemId!))];
  const rows = await tx
    .select()
    .from(items)
    .where(and(eq(items.companyId, companyId), inArray(items.id, ids)))
    .for("update");
  const byId = new Map(rows.map((r) => [r.id, r]));
  const lineErrors: Record<number, string> = {};
  for (const l of lines) {
    const item = byId.get(l.itemId!);
    if (!item) lineErrors[l.lineNo - 1] = "Choose the item being returned";
    else if (!item.trackStock) lineErrors[l.lineNo - 1] = `${item.name} does not track stock, so there is nothing to take out`;
  }
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  return byId;
}

/**
 * Takes the returned lines out of stock at the items' average cost (value x
 * qty / on hand, the last units take the rest: `costOut`), one move per item.
 * Refuses when the location does not hold enough. Returns null when nothing
 * is returned.
 */
async function costReturnsOut(
  tx: Tx,
  companyId: number,
  company: { inventoryAccountId: number | null; adjustmentAccountId: number | null },
  locationId: number | null,
  lines: Array<{ itemId: number | null; quantity: string; accountId: number; returnFromStock: boolean; lineNo: number }>,
) {
  const returning = lines.filter((l) => l.returnFromStock);
  if (returning.length === 0) return null;
  await assertReturnSetup(tx, companyId, company);
  if (returning.some((l) => l.accountId !== company.inventoryAccountId)) {
    throw new LedgerError("VALIDATION", "The inventory account changed since this draft was saved. Open the draft and save it again.");
  }
  if (!locationId) throw new LedgerError("VALIDATION", "Choose where the returned goods leave stock from.");
  const location = await assertActiveLocation(tx, companyId, locationId);
  const itemsById = await loadReturnedItems(tx, companyId, returning);
  const available = await stockAt(tx, locationId, [...itemsById.keys()]);
  const ledger = new StockLedger(itemsById);
  const byItem = new Map<number, Decimal>();
  for (const l of returning) byItem.set(l.itemId!, (byItem.get(l.itemId!) ?? money(0)).plus(l.quantity));
  const lineErrors: Record<number, string> = {};
  const moves: Array<{ itemId: number; locationId: number; quantity: Decimal; value: Decimal }> = [];
  for (const [itemId, qty] of byItem) {
    const item = itemsById.get(itemId)!;
    const here = available.get(itemId)!;
    if (qty.gt(here)) {
      for (const l of returning.filter((x) => x.itemId === itemId)) {
        lineErrors[l.lineNo - 1] = `Only ${formatQty(here)} ${item.unit} of ${item.name} in stock at ${location.name}`;
      }
      continue;
    }
    const cost = costOut(ledger.onHand(itemId), ledger.valueOf(itemId), qty);
    ledger.apply(itemId, qty.neg(), cost.neg());
    moves.push({ itemId, locationId, quantity: qty.neg(), value: cost.neg() });
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError(
      "INSUFFICIENT_STOCK",
      `Not enough stock at ${location.name} to send these goods back. Return less, or choose the location they are at.`,
      { lineErrors },
    );
  }
  return {
    moves,
    /** The inventory value that leaves (positive). */
    value: moves.reduce((s, m) => s.minus(m.value), money(0)),
    inventoryAccountId: company.inventoryAccountId!,
    adjustmentAccountId: company.adjustmentAccountId!,
  };
}

/**
 * Posts a draft inside an open transaction: assigns the next gapless number,
 * posts the entry and settles the linked bill. Any failure rolls the whole
 * transaction back, number included.
 */
/** Posts a draft inside an open transaction (also used for opening supplier credit, see src/lib/opening). */
export async function postSupplierCreditWithinTx(tx: Tx, companyId: number, creditId: number) {
  const company = await lockCompany(tx, companyId);
  const sc = await lockCredit(tx, companyId, creditId);
  if (sc.status !== "draft") throw new LedgerError("IMMUTABLE", "This credit note has already been posted.");
  const supplier = await assertSupplier(tx, companyId, sc.supplierId, { active: false });
  const lines = await tx
    .select()
    .from(supplierCreditLines)
    .where(eq(supplierCreditLines.creditId, creditId))
    .orderBy(asc(supplierCreditLines.lineNo));
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line before posting.");
  const ordinary = lines.filter((l) => !l.returnFromStock);
  if (sc.isOpening) {
    // Credit brought over from another system: against the opening balance account, no tax, no bill, no stock.
    assertOpeningLines(company, lines);
    if (sc.billId) throw new LedgerError("VALIDATION", "An opening supplier credit is not linked to a bill.");
  } else {
    if (ordinary.length) {
      await assertLineAccounts(
        tx,
        companyId,
        company,
        ordinary.map((l) => l.accountId),
        LINE_DOC,
      );
    }
    // An inactive code is fine here: an old bill is credited at the rate it was charged at.
    await assertTaxCodeRates(tx, companyId, lines);
  }
  const totals = invoiceTotals(lines);
  if (!totals.total.gt(0)) throw new LedgerError("VALIDATION", "A credit note total must be greater than zero.");
  if (!company.payableAccountId) {
    throw new LedgerError("VALIDATION", "Choose an Accounts Payable account in Bill settings first.");
  }
  if (totals.taxTotal.gt(0) && !company.salesTaxAccountId) {
    throw new LedgerError("VALIDATION", "Choose a sales tax account in Invoice settings first: tax on a supplier credit note is given back there.");
  }

  let bill: Awaited<ReturnType<typeof assertLinkedBill>> | null = null;
  if (sc.billId) {
    bill = await assertLinkedBill(tx, companyId, sc.supplierId, sc.billId, true);
    const billLabel = formatBillNumber(bill.billNumber);
    if (sc.creditDate < bill.billDate) {
      throw new LedgerError("VALIDATION", `A credit note can't be dated before the bill it corrects (${billLabel}, ${bill.billDate}).`);
    }
    const [{ credited }] = await tx
      .select({ credited: sql<string>`COALESCE(SUM(${supplierCredits.total}), 0)` })
      .from(supplierCredits)
      .where(and(eq(supplierCredits.billId, bill.id), eq(supplierCredits.status, "posted")));
    const room = money(bill.total).minus(credited);
    if (totals.total.gt(room)) {
      throw new LedgerError(
        "VALIDATION",
        room.gt(0)
          ? `Credit notes on ${billLabel} can't add up to more than its total: at most ${formatMoney(room)} more can be credited.`
          : `${billLabel} has been credited in full already.`,
      );
    }
  }

  // Goods sent back leave stock at their average cost (null: nothing is returned).
  const stock = await costReturnsOut(tx, companyId, company, sc.locationId, lines);

  const number = company.nextSupplierCreditNumber;
  const label = formatSupplierCreditNumber(number);
  // One credit per account, in the order the accounts first appear. Returned lines are booked on their own below.
  const byAccount = new Map<number, ReturnType<typeof money>>();
  for (const l of ordinary) byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? money(0)).plus(l.amount));
  const returnedTotal = sum(lines.filter((l) => l.returnFromStock).map((l) => money(l.amount)));
  const memo = (sc.supplierReference ? `${supplier.name} ${sc.supplierReference}` : supplier.name).slice(0, 500);
  // The ledger is in base currency: converted at the bill's rate when linked,
  // else at the credit note's own.
  const lineAccounts = [...byAccount.keys()];
  const booked = await bookDocument(tx, companyId, {
    currency: sc.currency,
    date: sc.creditDate,
    typedRate: bill ? bill.exchangeRate : sc.exchangeRate,
    total: totals.total,
    parts: [...byAccount.values(), returnedTotal, totals.taxTotal],
  });
  const baseReturned = booked.baseParts[lineAccounts.length];
  const baseTax = booked.baseParts[lineAccounts.length + 1];
  // What the supplier credits for the goods, less the stock value that leaves:
  // positive is a gain (credited above cost), negative a loss.
  const difference = stock ? baseReturned.minus(stock.value) : money(0);
  const entry = await createEntry(
    tx,
    companyId,
    {
      date: sc.creditDate,
      description: `Supplier credit note ${label}: ${supplier.name}`.slice(0, 500),
      reference: [label, bill ? formatBillNumber(bill.billNumber) : null, sc.supplierReference].filter(Boolean).join(" / ").slice(0, 100),
      lines: [
        { accountId: company.payableAccountId, debit: toDbAmount(booked.baseTotal), memo: label, ...booked.openItem },
        ...lineAccounts
          .map((accountId, i) => ({ accountId, amount: booked.baseParts[i] }))
          .filter(({ amount }) => amount.gt(0))
          .map(({ accountId, amount }) => ({ accountId, credit: toDbAmount(amount), memo })),
        ...(stock && stock.value.gt(0)
          ? [{ accountId: stock.inventoryAccountId, credit: toDbAmount(stock.value), memo: `Goods returned on ${label}` }]
          : []),
        ...(stock && difference.gt(0)
          ? [{ accountId: stock.adjustmentAccountId, credit: toDbAmount(difference), memo: `Credited above stock cost on ${label}` }]
          : []),
        ...(stock && difference.lt(0)
          ? [{ accountId: stock.adjustmentAccountId, debit: toDbAmount(difference.neg()), memo: `Credited below stock cost on ${label}` }]
          : []),
        ...(baseTax.gt(0)
          ? [{ accountId: company.salesTaxAccountId!, credit: toDbAmount(baseTax), memo: `Tax on ${label}` }]
          : []),
      ],
    },
    { post: true, fx: true, allowControl: Boolean(stock) },
  );
  // The stock moves go in before the status changes (the trigger checks them against the lines).
  if (stock) {
    await insertMoves(
      tx,
      companyId,
      sc.creditDate,
      stock.moves.map((m) => ({ ...m, kind: "supplier_return" as const, supplierCreditId: creditId, journalEntryId: entry.id })),
    );
  }
  // A supplier credit note takes purchases and reclaimed tax back: negative rows on the tax report.
  if (!sc.isOpening) {
    await recordDocumentTax(tx, companyId, {
      ref: { supplierCreditId: creditId },
      side: "purchase",
      sign: -1,
      date: sc.creditDate,
      journalEntryId: entry.id,
      taxAccountId: company.salesTaxAccountId,
      exchangeRate: booked.rate,
      baseTotal: booked.baseTotal,
      baseTax,
      lines,
    });
  }
  await tx
    .update(supplierCredits)
    .set({
      status: "posted",
      creditNumber: number,
      subtotal: toDbAmount(totals.subtotal),
      taxTotal: toDbAmount(totals.taxTotal),
      total: toDbAmount(totals.total),
      exchangeRate: booked.rate,
      baseTotal: toDbAmount(booked.baseTotal),
      journalEntryId: entry.id,
      postedAt: new Date(),
      postedBy: currentActor()?.userId ?? null,
    })
    .where(eq(supplierCredits.id, creditId));
  await tx
    .update(companies)
    .set({ nextSupplierCreditNumber: number + 1 })
    .where(eq(companies.id, companyId));

  // Settle what is still owed on the corrected bill; the rest is supplier credit.
  let applied = money(0);
  if (bill) {
    const [{ paid }] = await tx.select({ paid: billPaidSql }).from(bills).where(eq(bills.id, bill.id));
    const balance = money(bill.total).minus(paid);
    applied = balance.lt(totals.total) ? balance : totals.total;
    if (applied.gt(0)) {
      await allocateSupplierCreditWithinTx(
        tx,
        company,
        {
          type: "credit_note",
          id: creditId,
          key: "",
          label,
          date: sc.creditDate,
          supplierId: sc.supplierId,
          supplierName: supplier.name,
          amount: toDbAmount(totals.total),
          unused: toDbAmount(totals.total),
          currency: sc.currency,
          baseAmount: toDbAmount(booked.baseTotal),
          unusedBase: toDbAmount(booked.baseTotal),
        },
        sc.creditDate,
        [{ billId: bill.id, amount: applied, row: 0 }],
      );
    }
  }
  await writeAudit(tx, {
    companyId,
    entityType: "supplier_credit",
    entityId: creditId,
    action: "post",
    details: {
      creditNumber: number,
      total: toDbAmount(totals.total),
      bill: bill ? formatBillNumber(bill.billNumber) : null,
      appliedToBill: toDbAmount(applied),
      journalEntryId: entry.id,
      ...(stock ? { returnedStockValue: toDbAmount(stock.value), returnDifference: toDbAmount(difference) } : {}),
      ...(booked.rate ? { currency: sc.currency, rate: booked.rate, baseTotal: toDbAmount(booked.baseTotal) } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Saves a new supplier credit note as a draft, or posts it straight away with post: true. */
export async function createSupplierCredit(
  db: Executor,
  companyId: number,
  input: SupplierCreditInput,
  opts: { post?: boolean } = {},
): Promise<SupplierCreditDetail> {
  const normalized = normalizeSupplierCredit(input);
  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const data = await applyTaxCodes(tx, companyId, normalized);
    const { currency, exchangeRate, locationId, lines } = await validateDraft(tx, companyId, company, data);
    const [{ id }] = await tx
      .insert(supplierCredits)
      .values({
        companyId,
        status: "draft",
        supplierId: data.supplierId,
        billId: data.billId,
        locationId,
        currency,
        exchangeRate,
        creditDate: data.creditDate,
        supplierReference: data.supplierReference,
        notes: data.notes,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await replaceLines(tx, id, lines);
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_credit",
      entityId: id,
      action: "create",
      details: { supplierId: data.supplierId, billId: data.billId, total: data.total, lines: data.lines.length },
    });
    if (opts.post) await postSupplierCreditWithinTx(tx, companyId, id);
    return id;
  });
  return getSupplierCredit(db, companyId, id);
}

/** Replaces a draft's header and lines. Posted credit notes cannot be edited. */
export async function updateSupplierCreditDraft(
  db: Executor,
  companyId: number,
  creditId: number,
  input: SupplierCreditInput,
  opts: { post?: boolean } = {},
): Promise<SupplierCreditDetail> {
  const normalized = normalizeSupplierCredit(input);
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const sc = await lockCredit(tx, companyId, creditId);
    if (sc.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Posted credit notes cannot be edited. Void the credit note instead.");
    }
    const data = await applyTaxCodes(tx, companyId, normalized);
    const { currency, exchangeRate, locationId, lines } = await validateDraft(tx, companyId, company, data);
    await tx
      .update(supplierCredits)
      .set({
        supplierId: data.supplierId,
        billId: data.billId,
        locationId,
        currency,
        exchangeRate,
        creditDate: data.creditDate,
        supplierReference: data.supplierReference,
        notes: data.notes,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
      })
      .where(eq(supplierCredits.id, creditId));
    await replaceLines(tx, creditId, lines);
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_credit",
      entityId: creditId,
      action: "update",
      details: { supplierId: data.supplierId, billId: data.billId, total: data.total, lines: data.lines.length },
    });
    if (opts.post) await postSupplierCreditWithinTx(tx, companyId, creditId);
  });
  return getSupplierCredit(db, companyId, creditId);
}

export async function postSupplierCredit(db: Executor, companyId: number, creditId: number): Promise<SupplierCreditDetail> {
  await runTx(db, (tx) => postSupplierCreditWithinTx(tx, companyId, creditId));
  return getSupplierCredit(db, companyId, creditId);
}

/** Drafts can be discarded. Posted credit notes are kept forever and voided instead. */
export async function deleteSupplierCreditDraft(db: Executor, companyId: number, creditId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const sc = await lockCredit(tx, companyId, creditId);
    if (sc.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Posted credit notes cannot be deleted. Void the credit note instead.");
    }
    await tx.delete(supplierCreditLines).where(eq(supplierCreditLines.creditId, creditId));
    await tx.delete(supplierCredits).where(eq(supplierCredits.id, creditId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_credit",
      entityId: creditId,
      action: "delete_draft",
      details: { supplierId: sc.supplierId, total: sc.total },
    });
  });
}

/**
 * Voids a posted supplier credit note by reversing its entry on the given
 * date: the bills it settled are open again. Not while a refund paid part of
 * it back.
 */
export async function voidSupplierCredit(
  db: Executor,
  companyId: number,
  creditId: number,
  opts: { date: string },
): Promise<SupplierCreditDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const sc = await lockCredit(tx, companyId, creditId);
    if (sc.status === "draft") throw new LedgerError("VALIDATION", "Drafts are deleted, not voided.");
    if (sc.status === "void") throw new LedgerError("ALREADY_REVERSED", "This credit note is already void.");
    if (opts.date < sc.creditDate) throw new LedgerError("VALIDATION", "The void date cannot be before the credit note's date.");
    const [refund] = await tx
      .select({ n: supplierRefunds.refundNumber })
      .from(supplierRefunds)
      .where(and(eq(supplierRefunds.creditId, creditId), eq(supplierRefunds.status, "posted")))
      .limit(1);
    if (refund) {
      throw new LedgerError(
        "VALIDATION",
        `Refund ${formatSupplierRefundNumber(refund.n)} paid back part of this credit. Void the refund first, then void the credit note.`,
      );
    }
    // Goods it sent back come in again at the value they left at: only while none of them has moved since.
    const returned = await tx
      .select()
      .from(stockMoves)
      .where(and(eq(stockMoves.supplierCreditId, creditId), eq(stockMoves.kind, "supplier_return")));
    if (returned.length) {
      if (!(await hasFeature(tx, companyId, "inventory"))) {
        throw new LedgerError("FEATURE_DISABLED", "This credit note returned stock. Turn Inventory back on to void it.");
      }
      await assertUntouchedSince(
        tx,
        returned,
        (name) =>
          `${name} has moved since it was sent back (sold, adjusted, transferred or received). Correct it with a stock adjustment instead.`,
      );
    }
    const label = formatSupplierCreditNumber(sc.creditNumber);
    const reversal = await reverseEntry(tx, companyId, sc.journalEntryId!, {
      date: opts.date,
      description: `Void of supplier credit note ${label}`,
      fromDocument: true,
    });
    await insertMoves(
      tx,
      companyId,
      opts.date,
      returned.map((m) => ({
        itemId: m.itemId,
        locationId: m.locationId,
        quantity: money(m.quantity).neg(),
        value: money(m.value).neg(),
        kind: "supplier_return_void" as const,
        supplierCreditId: creditId,
        journalEntryId: reversal.id,
      })),
    );
    await reverseDocumentTax(tx, companyId, {
      ref: { supplierCreditId: creditId },
      entryId: sc.journalEntryId!,
      reversalEntryId: reversal.id,
      date: opts.date,
    });
    // Credit applied at another rate posted its own exchange difference: undo those too.
    const applied = await tx
      .select({ fxEntryId: supplierCreditAllocations.fxEntryId })
      .from(supplierCreditAllocations)
      .where(eq(supplierCreditAllocations.creditId, creditId));
    for (const fxEntryId of new Set(applied.map((a) => a.fxEntryId))) {
      if (!fxEntryId) continue;
      await reverseEntry(tx, companyId, fxEntryId, {
        date: opts.date,
        description: `Void of supplier credit note ${label}: exchange difference`,
        fromDocument: true,
      });
    }
    await tx
      .update(supplierCredits)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(supplierCredits.id, creditId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_credit",
      entityId: creditId,
      action: "void",
      details: { creditNumber: sc.creditNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getSupplierCredit(db, companyId, creditId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

type PrefillLine = {
  description: string;
  /** Null on a returned line: it is always the inventory account. */
  accountId: number | null;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxCodeId: number | null;
  itemId: number | null;
  returnFromStock: boolean;
};
type PrefillBill = {
  id: number;
  label: string;
  billDate: string;
  total: string;
  supplierReference: string | null;
  /** The bill's currency (null = base) and booked rate: a credit note on it follows both. */
  currency: string | null;
  exchangeRate: string | null;
  /** A bill from a stock receipt has no lines of its own to copy. */
  fromReceipt: boolean;
};
/** What a new supplier credit note starts from: a bill, a stock receipt, or both. */
export type SupplierCreditPrefill = {
  /** The bill being credited; null for a return from a receipt paid in cash. */
  bill: PrefillBill | null;
  /** The stock receipt whose items are offered as returns (Inventory on). */
  receipt: { id: number; label: string } | null;
  /** How much more can be credited on the bill (null without one). */
  room: string | null;
  input: { supplierId: number; billId: number | null; locationId: number | null; lines: PrefillLine[] };
};

/** The lines of a posted stock receipt as returned lines: every item, at the quantity and cost it came in at. */
async function receiptReturnLines(db: Executor, receiptId: number): Promise<PrefillLine[]> {
  const rows = await db
    .select({
      itemId: stockReceiptLines.itemId,
      name: items.name,
      quantity: stockReceiptLines.quantity,
      unitCost: stockReceiptLines.unitCost,
    })
    .from(stockReceiptLines)
    .innerJoin(items, eq(items.id, stockReceiptLines.itemId))
    .where(eq(stockReceiptLines.receiptId, receiptId))
    .orderBy(asc(stockReceiptLines.lineNo));
  return rows.map((r) => ({
    description: r.name,
    accountId: null,
    quantity: r.quantity,
    unitPrice: r.unitCost,
    taxRate: "0",
    taxCodeId: null,
    itemId: r.itemId,
    returnFromStock: true,
  }));
}

/**
 * A draft prefilled from a posted bill: its lines and how much more can be
 * credited on it. A stock receipt's bill has no lines of its own: with
 * Inventory on, the receipt's items come as returned lines instead.
 */
export async function supplierCreditFromBill(
  db: Executor,
  companyId: number,
  billId: number,
): Promise<SupplierCreditPrefill & { bill: PrefillBill; room: string }> {
  const [bill] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)));
  if (!bill || bill.status !== "posted") throw new LedgerError("NOT_FOUND", "Only posted bills can be credited.");
  const lines = await db.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.lineNo));
  const [receipt] =
    bill.receiptId && (await hasFeature(db, companyId, "inventory"))
      ? await db.select().from(stockReceipts).where(eq(stockReceipts.id, bill.receiptId))
      : [];
  const returnLines = receipt ? await receiptReturnLines(db, receipt.id) : [];
  const [{ credited }] = await db
    .select({ credited: sql<string>`COALESCE(SUM(${supplierCredits.total}), 0)` })
    .from(supplierCredits)
    .where(and(eq(supplierCredits.billId, billId), eq(supplierCredits.status, "posted")));
  return {
    bill: {
      id: bill.id,
      label: formatBillNumber(bill.billNumber),
      billDate: bill.billDate,
      total: bill.total,
      supplierReference: bill.supplierReference,
      currency: bill.currency,
      exchangeRate: bill.exchangeRate,
      fromReceipt: bill.receiptId !== null,
    },
    receipt: receipt ? { id: receipt.id, label: docNumber("RCV", receipt.receiptNumber) } : null,
    room: toDbAmount(money(bill.total).minus(credited)),
    input: {
      supplierId: bill.supplierId,
      billId: bill.id,
      locationId: receipt?.locationId ?? null,
      lines: [
        ...lines.map((l) => ({
          description: l.description,
          accountId: l.accountId,
          quantity: l.quantity,
          unitPrice: l.unitPrice,
          taxRate: l.taxRate,
          taxCodeId: l.taxCodeId,
          itemId: null,
          returnFromStock: false,
        })),
        ...returnLines,
      ],
    },
  };
}

/**
 * A draft prefilled from a posted stock receipt: its items as returned lines,
 * leaving from the receipt's location. A receipt on Accounts Payable has a
 * bill, and the credit note is linked to it; one paid in cash has none, so
 * the credit note becomes supplier credit (to get refunded).
 */
export async function supplierCreditFromReceipt(db: Executor, companyId: number, receiptId: number): Promise<SupplierCreditPrefill> {
  const [receipt] = await db
    .select()
    .from(stockReceipts)
    .where(and(eq(stockReceipts.companyId, companyId), eq(stockReceipts.id, receiptId)));
  if (!receipt || receipt.status !== "posted") throw new LedgerError("NOT_FOUND", "Only posted receipts can be returned.");
  if (!(await hasFeature(db, companyId, "inventory"))) throw new LedgerError("NOT_FOUND", "Inventory is turned off.");
  const [bill] = await db
    .select({ id: bills.id })
    .from(bills)
    .where(and(eq(bills.receiptId, receiptId), eq(bills.status, "posted")));
  if (bill) return supplierCreditFromBill(db, companyId, bill.id);
  return {
    bill: null,
    receipt: { id: receipt.id, label: docNumber("RCV", receipt.receiptNumber) },
    room: null,
    input: {
      supplierId: receipt.supplierId,
      billId: null,
      locationId: receipt.locationId,
      lines: await receiptReturnLines(db, receipt.id),
    },
  };
}

export async function getSupplierCredit(db: Executor, companyId: number, creditId: number) {
  const [r] = await db
    .select({ credit: supplierCredits, supplier: suppliers })
    .from(supplierCredits)
    .innerJoin(suppliers, eq(suppliers.id, supplierCredits.supplierId))
    .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.id, creditId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Supplier credit note ${creditId} not found.`);
  const c = r.credit;
  const lines = await db
    .select({
      id: supplierCreditLines.id,
      lineNo: supplierCreditLines.lineNo,
      description: supplierCreditLines.description,
      accountId: supplierCreditLines.accountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      quantity: supplierCreditLines.quantity,
      unitPrice: supplierCreditLines.unitPrice,
      taxRate: supplierCreditLines.taxRate,
      taxCodeId: supplierCreditLines.taxCodeId,
      taxCode: taxCodes.code,
      amount: supplierCreditLines.amount,
      taxAmount: supplierCreditLines.taxAmount,
      itemId: supplierCreditLines.itemId,
      itemName: items.name,
      itemUnit: items.unit,
      returnFromStock: supplierCreditLines.returnFromStock,
    })
    .from(supplierCreditLines)
    .innerJoin(accounts, eq(accounts.id, supplierCreditLines.accountId))
    .leftJoin(taxCodes, eq(taxCodes.id, supplierCreditLines.taxCodeId))
    .leftJoin(items, eq(items.id, supplierCreditLines.itemId))
    .where(eq(supplierCreditLines.creditId, creditId))
    .orderBy(asc(supplierCreditLines.lineNo));
  const [bill] = c.billId
    ? await db.select({ id: bills.id, n: bills.billNumber, total: bills.total }).from(bills).where(eq(bills.id, c.billId))
    : [];
  const [location] = c.locationId
    ? await db.select({ id: locations.id, name: locations.name }).from(locations).where(eq(locations.id, c.locationId))
    : [];
  // What the returned goods were worth in stock when they left (base currency), per item.
  const returned = await db
    .select({ itemId: stockMoves.itemId, quantity: stockMoves.quantity, value: stockMoves.value })
    .from(stockMoves)
    .where(and(eq(stockMoves.supplierCreditId, creditId), eq(stockMoves.kind, "supplier_return")));
  const returnedValue = sum(returned.map((m) => money(m.value).neg()));
  const entryIds = [c.journalEntryId, c.voidEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(and(eq(journalEntries.companyId, companyId), inArray(journalEntries.id, entryIds)))
    : [];
  const userIds = [c.createdBy, c.postedBy, c.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const allocations = await db
    .select({
      billId: supplierCreditAllocations.billId,
      n: bills.billNumber,
      amount: supplierCreditAllocations.amount,
      appliedDate: supplierCreditAllocations.appliedDate,
    })
    .from(supplierCreditAllocations)
    .innerJoin(bills, eq(bills.id, supplierCreditAllocations.billId))
    .where(eq(supplierCreditAllocations.creditId, creditId))
    .orderBy(asc(supplierCreditAllocations.appliedDate), asc(supplierCreditAllocations.id));
  const refunds = await db
    .select({
      id: supplierRefunds.id,
      n: supplierRefunds.refundNumber,
      refundDate: supplierRefunds.refundDate,
      status: supplierRefunds.status,
      amount: supplierRefunds.amount,
    })
    .from(supplierRefunds)
    .where(eq(supplierRefunds.creditId, creditId))
    .orderBy(asc(supplierRefunds.refundDate), asc(supplierRefunds.id));
  const applied = sum(allocations.map((a) => money(a.amount)));
  const refunded = sum(refunds.filter((x) => x.status === "posted").map((x) => money(x.amount)));
  const person = (id: number | null) => people.find((p) => p.id === id)?.name ?? null;
  const entry = (id: number | null) => entries.find((e) => e.id === id) ?? null;
  return {
    ...c,
    label: formatSupplierCreditNumber(c.creditNumber),
    supplier: {
      id: r.supplier.id,
      name: r.supplier.name,
      email: r.supplier.email,
      isActive: r.supplier.isActive,
      currency: r.supplier.currency,
    },
    bill: bill ? { id: bill.id, label: formatBillNumber(bill.n), total: bill.total } : null,
    lines,
    /** Where returned goods leave stock from (null: nothing is returned). */
    location: location ?? null,
    /**
     * The goods a posted credit note took out of stock: quantity and the
     * inventory value that left, in base currency (null while draft, or when
     * nothing is returned). `difference` is what the supplier credited for
     * them less that value, which went to the inventory adjustments account
     * (null for a foreign credit note: its lines are not in base currency).
     */
    returned: returned.length
      ? {
          items: returned.map((m) => ({ itemId: m.itemId, quantity: toDbAmount(money(m.quantity).neg()), value: toDbAmount(money(m.value).neg()) })),
          value: toDbAmount(returnedValue),
          difference: c.currency
            ? null
            : toDbAmount(sum(lines.filter((l) => l.returnFromStock).map((l) => money(l.amount))).minus(returnedValue)),
        }
      : null,
    applied: toDbAmount(applied),
    refunded: toDbAmount(refunded),
    /** Credit left to apply or get refunded (0 unless posted). */
    unused: c.status === "posted" ? toDbAmount(money(c.total).minus(applied).minus(refunded)) : "0.0000",
    allocations: allocations.map((a) => ({
      billId: a.billId,
      label: formatBillNumber(a.n),
      amount: a.amount,
      appliedDate: a.appliedDate,
    })),
    refunds: refunds.map((x) => ({
      id: x.id,
      label: formatSupplierRefundNumber(x.n),
      refundDate: x.refundDate,
      status: x.status,
      amount: x.amount,
    })),
    journalEntry: entry(c.journalEntryId),
    voidEntry: entry(c.voidEntryId),
    createdByName: person(c.createdBy),
    postedByName: person(c.postedBy),
    voidedByName: person(c.voidedBy),
  };
}
export type SupplierCreditDetail = Awaited<ReturnType<typeof getSupplierCredit>>;

export type SupplierCreditFilter = BillStatus | "unused" | "all";

export interface SupplierCreditListOptions extends Omit<ListWindow, "limit" | "offset"> {
  filter?: SupplierCreditFilter;
  search?: string;
  supplierId?: number;
  billId?: number;
}

function listSupplierCreditsConds(companyId: number, opts: SupplierCreditListOptions): SQL[] {
  const conds: SQL[] = [eq(supplierCredits.companyId, companyId)];
  const filter = opts.filter ?? "all";
  if (filter === "unused") conds.push(eq(supplierCredits.status, "posted"), sql`${supplierCreditUnusedSql} > 0`);
  else if (filter !== "all") conds.push(eq(supplierCredits.status, filter));
  if (opts.supplierId) conds.push(eq(supplierCredits.supplierId, opts.supplierId));
  if (opts.billId) conds.push(eq(supplierCredits.billId, opts.billId));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const number = parseSupplierCreditNumber(search);
    conds.push(
      or(
        like(suppliers.name, pattern),
        like(supplierCredits.supplierReference, pattern),
        ...(number !== null ? [eq(supplierCredits.creditNumber, number)] : []),
      )!,
    );
  }
  conds.push(...dateWithin(supplierCredits.creditDate, opts));
  return conds;
}

/** How many rows listSupplierCredits would return with no limit. */
export async function countSupplierCredits(db: Executor, companyId: number, opts: SupplierCreditListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(supplierCredits)
    .innerJoin(suppliers, eq(suppliers.id, supplierCredits.supplierId))
    .where(and(...listSupplierCreditsConds(companyId, opts)));
  return Number(row.n);
}

/** Supplier credit notes, newest first. Search matches the number, the supplier and the supplier's reference. */
export async function listSupplierCredits(
  db: Executor,
  companyId: number,
  opts: SupplierCreditListOptions & ListWindow = {},
) {
  const conds = listSupplierCreditsConds(companyId, opts);
  const rows = await db
    .select({
      id: supplierCredits.id,
      creditNumber: supplierCredits.creditNumber,
      status: supplierCredits.status,
      creditDate: supplierCredits.creditDate,
      supplierReference: supplierCredits.supplierReference,
      total: supplierCredits.total,
      currency: supplierCredits.currency,
      exchangeRate: supplierCredits.exchangeRate,
      baseTotal: supplierCredits.baseTotal,
      unused: supplierCreditUnusedSql,
      supplierId: supplierCredits.supplierId,
      supplierName: suppliers.name,
      billId: supplierCredits.billId,
      billNumber: bills.billNumber,
    })
    .from(supplierCredits)
    .innerJoin(suppliers, eq(suppliers.id, supplierCredits.supplierId))
    .leftJoin(bills, eq(bills.id, supplierCredits.billId))
    .where(and(...conds))
    .orderBy(desc(supplierCredits.creditDate), desc(supplierCredits.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({
    ...r,
    label: formatSupplierCreditNumber(r.creditNumber),
    billLabel: r.billId ? formatBillNumber(r.billNumber) : null,
    unused: r.status === "posted" ? toDbAmount(money(r.unused)) : "0.0000",
  }));
}
export type SupplierCreditSummary = Awaited<ReturnType<typeof listSupplierCredits>>[number];

/** The supplier credit note a journal entry was posted for (on posting or void), if any. */
export async function findSupplierCreditForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: supplierCredits.id, creditNumber: supplierCredits.creditNumber, status: supplierCredits.status })
    .from(supplierCredits)
    .where(
      and(
        eq(supplierCredits.companyId, companyId),
        or(eq(supplierCredits.journalEntryId, entryId), eq(supplierCredits.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatSupplierCreditNumber(row.creditNumber) } : null;
}
