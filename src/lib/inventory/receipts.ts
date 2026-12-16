import { and, asc, desc, eq, inArray, like, or, type SQL } from "drizzle-orm";
import { countAll, dateWithin, likePattern, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  items,
  journalEntries,
  locations,
  stockMoves,
  stockReceiptLines,
  stockReceipts,
  suppliers,
  users,
  type ReceiptStatus,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, sum, toDbAmount } from "@/lib/money";
import { parseRate } from "@/lib/currency/convert";
import { bookDocument, draftRate } from "@/lib/currency/posting";
import { createBillForReceipt, receiptBillForVoid, voidReceiptBill } from "@/lib/purchasing/bills";
import { costIn, docNumber } from "./costing";
import { assertActiveLocation } from "./locations";
import { lockInventory } from "./module";
import { assertUntouchedSince, insertMoves, loadStockItems } from "./moves";

// Stock received from suppliers. Drafts are editable and touch nothing.
// Posting adds the stock and posts Dr Inventory / Cr payable (or cash).
// Posted on Accounts Payable, it also becomes a posted supplier bill that
// shares its journal entry (src/lib/purchasing/bills.ts).
// Voiding takes the stock back out and reverses the entry, but only while
// the received stock is untouched (otherwise post an adjustment) and its
// bill has no payments; the bill is voided with it.
// Unit costs are in the supplier's currency. Stock is always valued in base
// currency: each line is converted at the receipt's rate when it is posted.
// A foreign receipt goes on Accounts Payable (it becomes a bill).

const lineInput = z.object({
  itemId: z.coerce.number().int().nonnegative().nullish(),
  quantity: z.union([z.string(), z.number()]).nullish(),
  unitCost: z.union([z.string(), z.number()]).nullish(),
});

const receiptInput = z.object({
  supplierId: z.coerce.number({ message: "Choose a supplier" }).int().positive("Choose a supplier"),
  locationId: z.coerce.number({ message: "Choose a location" }).int().positive("Choose a location"),
  receiptDate: z.string().refine(isIsoDate, "Enter a valid date"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  creditAccountId: z.coerce.number({ message: "Choose how it is paid" }).int().positive("Choose how it is paid"),
  /** Foreign-currency suppliers: the rate to book at; blank takes the rate table's when posted. */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  lines: z.array(lineInput).max(200, "A receipt can have at most 200 lines"),
});
export type ReceiptInput = z.input<typeof receiptInput>;

export function normalizeReceipt(input: ReceiptInput) {
  const parsed = receiptInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const data = parsed.data;
  const lineErrors: Record<number, string> = {};
  const lines: Array<{ lineNo: number; itemId: number; quantity: string; unitCost: string; amount: string }> = [];
  data.lines.forEach((l, i) => {
    const blank = !l.itemId && !String(l.quantity ?? "").trim() && !String(l.unitCost ?? "").trim();
    if (blank) return;
    const quantity = parseQuantityLike(l.quantity);
    const unitCost = parseQuantityLike(l.unitCost);
    if (!l.itemId) lineErrors[i] = "Choose an item";
    else if (!quantity || quantity.lte(0)) lineErrors[i] = "Quantity must be a positive number (up to 4 decimals)";
    else if (!unitCost) lineErrors[i] = "Unit cost must be a number of zero or more (up to 4 decimals)";
    if (lineErrors[i]) return;
    lines.push({
      lineNo: lines.length + 1,
      itemId: l.itemId!,
      quantity: toDbAmount(quantity!),
      unitCost: toDbAmount(unitCost!),
      amount: toDbAmount(costIn(quantity!, unitCost!)),
    });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one item.");
  return {
    supplierId: data.supplierId,
    locationId: data.locationId,
    receiptDate: data.receiptDate,
    reference: data.reference || null,
    notes: data.notes || null,
    creditAccountId: data.creditAccountId,
    exchangeRate: data.exchangeRate ?? null,
    lines,
    total: toDbAmount(sum(lines.map((l) => l.amount))),
  };
}
type NormalizedReceipt = ReturnType<typeof normalizeReceipt>;

async function lockReceipt(tx: Tx, companyId: number, id: number) {
  const [row] = await tx
    .select()
    .from(stockReceipts)
    .where(and(eq(stockReceipts.companyId, companyId), eq(stockReceipts.id, id)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Stock receipt ${id} not found.`);
  return row;
}

/** Receipts credit a payable (liability) or a cash/bank (asset) account; never a control account. */
async function assertCreditAccount(tx: Tx, companyId: number, accountId: number) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose how the stock is paid for.");
  if (!["asset", "liability"].includes(a.type) || !a.isPostable || !a.isActive || a.isControl) {
    throw new LedgerError(
      "ACCOUNT_INVALID",
      `${a.code} ${a.name} can't pay for stock. Choose Accounts Payable or a cash/bank account.`,
    );
  }
}

async function validateReceipt(
  tx: Tx,
  companyId: number,
  data: { supplierId: number; locationId: number; creditAccountId: number; lines: Array<{ itemId: number }> },
) {
  const [supplier] = await tx
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, data.supplierId)));
  if (!supplier) throw new LedgerError("VALIDATION", "Choose a supplier.");
  if (!supplier.isActive) throw new LedgerError("VALIDATION", `${supplier.name} is inactive.`);
  await assertActiveLocation(tx, companyId, data.locationId);
  await assertCreditAccount(tx, companyId, data.creditAccountId);
  if (supplier.currency) {
    const [company] = await tx.select({ payableAccountId: companies.payableAccountId }).from(companies).where(eq(companies.id, companyId));
    if (data.creditAccountId !== company?.payableAccountId) {
      throw new LedgerError(
        "ACCOUNT_INVALID",
        `${supplier.name} is paid in ${supplier.currency}: put the receipt on Accounts Payable, then pay the bill with a supplier payment.`,
      );
    }
  }
  await loadStockItems(
    tx,
    companyId,
    data.lines.map((l) => l.itemId),
  );
  return supplier;
}

async function replaceLines(tx: Tx, receiptId: number, lines: NormalizedReceipt["lines"]) {
  await tx.delete(stockReceiptLines).where(eq(stockReceiptLines.receiptId, receiptId));
  // Base value: the amount itself for now; a foreign receipt converts it when posted.
  await tx.insert(stockReceiptLines).values(lines.map((l) => ({ receiptId, ...l, baseAmount: l.amount })));
}

async function postWithinTx(tx: Tx, companyId: number, receiptId: number) {
  const company = await lockInventory(tx, companyId);
  const receipt = await lockReceipt(tx, companyId, receiptId);
  if (receipt.status !== "draft") throw new LedgerError("IMMUTABLE", "This receipt has already been posted.");
  const lines = await tx
    .select()
    .from(stockReceiptLines)
    .where(eq(stockReceiptLines.receiptId, receiptId))
    .orderBy(asc(stockReceiptLines.lineNo));
  const supplier = await validateReceipt(tx, companyId, { ...receipt, lines });
  const total = sum(lines.map((l) => l.amount));
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one item before posting.");
  if (!total.gt(0)) throw new LedgerError("VALIDATION", "A receipt total must be greater than zero.");

  // Stock is valued in base currency: each line at the receipt's rate, adding up to the base total.
  const booked = await bookDocument(tx, companyId, {
    currency: supplier.currency,
    date: receipt.receiptDate,
    typedRate: receipt.exchangeRate,
    total,
    parts: lines.map((l) => l.amount),
  });
  if (booked.rate) {
    // Receipt lines are replaced, never edited (trigger): put them back with their base values.
    await tx.delete(stockReceiptLines).where(eq(stockReceiptLines.receiptId, receiptId));
    await tx
      .insert(stockReceiptLines)
      .values(lines.map(({ id: _id, ...l }, i) => ({ ...l, baseAmount: toDbAmount(booked.baseParts[i]) })));
  }

  const receiptNumber = company.nextReceiptNumber;
  const label = docNumber("RCV", receiptNumber);
  const entry = await createEntry(
    tx,
    companyId,
    {
      date: receipt.receiptDate,
      description: `Stock receipt ${label}: ${supplier.name}`.slice(0, 500),
      reference: receipt.reference ? `${label} / ${receipt.reference}`.slice(0, 100) : label,
      lines: [
        { accountId: company.inventoryAccountId, debit: toDbAmount(booked.baseTotal), memo: label },
        {
          accountId: receipt.creditAccountId,
          credit: toDbAmount(booked.baseTotal),
          memo: supplier.name.slice(0, 500),
          ...booked.openItem,
        },
      ],
    },
    { post: true, allowControl: true, fx: true },
  );
  await insertMoves(
    tx,
    companyId,
    receipt.receiptDate,
    lines.map((l, i) => ({
      itemId: l.itemId,
      locationId: receipt.locationId,
      quantity: money(l.quantity),
      value: booked.baseParts[i],
      kind: "receipt",
      receiptId,
      journalEntryId: entry.id,
    })),
  );
  await tx
    .update(stockReceipts)
    .set({
      status: "posted",
      receiptNumber,
      currency: supplier.currency,
      exchangeRate: booked.rate,
      baseTotal: toDbAmount(booked.baseTotal),
      journalEntryId: entry.id,
      postedAt: new Date(),
      postedBy: currentActor()?.userId ?? null,
    })
    .where(eq(stockReceipts.id, receiptId));
  await tx
    .update(companies)
    .set({ nextReceiptNumber: receiptNumber + 1 })
    .where(eq(companies.id, companyId));
  await writeAudit(tx, {
    companyId,
    entityType: "stock_receipt",
    entityId: receiptId,
    action: "post",
    details: {
      receiptNumber,
      total: toDbAmount(total),
      journalEntryId: entry.id,
      ...(booked.rate ? { currency: supplier.currency, rate: booked.rate, baseTotal: toDbAmount(booked.baseTotal) } : {}),
    },
  });
  const posted = await lockReceipt(tx, companyId, receiptId);
  await createBillForReceipt(tx, companyId, company, posted, supplier);
}

export async function createReceipt(
  db: Executor,
  companyId: number,
  input: ReceiptInput,
  opts: { post?: boolean } = {},
): Promise<ReceiptDetail> {
  const data = normalizeReceipt(input);
  const id = await runTx(db, async (tx) => {
    await lockInventory(tx, companyId);
    const supplier = await validateReceipt(tx, companyId, data);
    const { lines, exchangeRate, ...header } = data;
    const [{ id }] = await tx
      .insert(stockReceipts)
      .values({
        ...header,
        currency: supplier.currency,
        exchangeRate: draftRate(supplier.currency, exchangeRate, parseRate),
        companyId,
        status: "draft",
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await replaceLines(tx, id, lines);
    await writeAudit(tx, {
      companyId,
      entityType: "stock_receipt",
      entityId: id,
      action: "create",
      details: { total: data.total, lines: lines.length },
    });
    if (opts.post) await postWithinTx(tx, companyId, id);
    return id;
  });
  return getReceipt(db, companyId, id);
}

export async function updateReceiptDraft(
  db: Executor,
  companyId: number,
  receiptId: number,
  input: ReceiptInput,
  opts: { post?: boolean } = {},
): Promise<ReceiptDetail> {
  const data = normalizeReceipt(input);
  await runTx(db, async (tx) => {
    await lockInventory(tx, companyId);
    const receipt = await lockReceipt(tx, companyId, receiptId);
    if (receipt.status !== "draft") throw new LedgerError("IMMUTABLE", "Posted receipts cannot be edited. Void it instead.");
    const supplier = await validateReceipt(tx, companyId, data);
    const { lines, exchangeRate, ...header } = data;
    await tx
      .update(stockReceipts)
      .set({ ...header, currency: supplier.currency, exchangeRate: draftRate(supplier.currency, exchangeRate, parseRate) })
      .where(eq(stockReceipts.id, receiptId));
    await replaceLines(tx, receiptId, lines);
    await writeAudit(tx, {
      companyId,
      entityType: "stock_receipt",
      entityId: receiptId,
      action: "update",
      details: { total: data.total, lines: lines.length },
    });
    if (opts.post) await postWithinTx(tx, companyId, receiptId);
  });
  return getReceipt(db, companyId, receiptId);
}

export async function postReceipt(db: Executor, companyId: number, receiptId: number): Promise<ReceiptDetail> {
  await runTx(db, (tx) => postWithinTx(tx, companyId, receiptId));
  return getReceipt(db, companyId, receiptId);
}

export async function deleteReceiptDraft(db: Executor, companyId: number, receiptId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const receipt = await lockReceipt(tx, companyId, receiptId);
    if (receipt.status !== "draft") throw new LedgerError("IMMUTABLE", "Posted receipts cannot be deleted. Void it instead.");
    await tx.delete(stockReceiptLines).where(eq(stockReceiptLines.receiptId, receiptId));
    await tx.delete(stockReceipts).where(eq(stockReceipts.id, receiptId));
    await writeAudit(tx, { companyId, entityType: "stock_receipt", entityId: receiptId, action: "delete_draft" });
  });
}

/**
 * Voids a posted receipt: takes its stock back out at the cost it came in
 * at, and reverses its entry. Only while none of its items has moved since,
 * so every average stays exact; otherwise correct it with an adjustment.
 */
export async function voidReceipt(
  db: Executor,
  companyId: number,
  receiptId: number,
  opts: { date: string },
): Promise<ReceiptDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockInventory(tx, companyId);
    const receipt = await lockReceipt(tx, companyId, receiptId);
    if (receipt.status === "draft") throw new LedgerError("VALIDATION", "Drafts are deleted, not voided.");
    if (receipt.status === "void") throw new LedgerError("ALREADY_REVERSED", "This receipt is already void.");
    if (opts.date < receipt.receiptDate) {
      throw new LedgerError("VALIDATION", "The void date cannot be before the receipt date.");
    }
    const moves = await tx.select().from(stockMoves).where(eq(stockMoves.receiptId, receiptId));
    await assertUntouchedSince(
      tx,
      moves,
      (name) =>
        `${name} has moved since this receipt (sold, adjusted, transferred or received again). Correct it with a stock adjustment instead.`,
    );
    const bill = await receiptBillForVoid(tx, receiptId);
    const label = docNumber("RCV", receipt.receiptNumber);
    const reversal = await reverseEntry(tx, companyId, receipt.journalEntryId!, {
      date: opts.date,
      description: `Void of stock receipt ${label}`,
      fromDocument: true,
    });
    if (bill) await voidReceiptBill(tx, companyId, bill.id, reversal.id, opts.date);
    await insertMoves(
      tx,
      companyId,
      opts.date,
      moves.map((m) => ({
        itemId: m.itemId,
        locationId: m.locationId,
        quantity: money(m.quantity).neg(),
        value: money(m.value).neg(),
        kind: "receipt_void",
        receiptId,
        journalEntryId: reversal.id,
      })),
    );
    await tx
      .update(stockReceipts)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date() })
      .where(eq(stockReceipts.id, receiptId));
    await writeAudit(tx, {
      companyId,
      entityType: "stock_receipt",
      entityId: receiptId,
      action: "void",
      details: { receiptNumber: receipt.receiptNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getReceipt(db, companyId, receiptId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getReceipt(db: Executor, companyId: number, receiptId: number) {
  const [r] = await db
    .select({
      receipt: stockReceipts,
      supplierName: suppliers.name,
      locationName: locations.name,
      creditAccount: { id: accounts.id, code: accounts.code, name: accounts.name },
    })
    .from(stockReceipts)
    .innerJoin(suppliers, eq(suppliers.id, stockReceipts.supplierId))
    .innerJoin(locations, eq(locations.id, stockReceipts.locationId))
    .innerJoin(accounts, eq(accounts.id, stockReceipts.creditAccountId))
    .where(and(eq(stockReceipts.companyId, companyId), eq(stockReceipts.id, receiptId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Stock receipt ${receiptId} not found.`);
  const lines = await db
    .select({
      id: stockReceiptLines.id,
      lineNo: stockReceiptLines.lineNo,
      itemId: stockReceiptLines.itemId,
      itemName: items.name,
      sku: items.sku,
      unit: items.unit,
      quantity: stockReceiptLines.quantity,
      unitCost: stockReceiptLines.unitCost,
      amount: stockReceiptLines.amount,
      baseAmount: stockReceiptLines.baseAmount,
    })
    .from(stockReceiptLines)
    .innerJoin(items, eq(items.id, stockReceiptLines.itemId))
    .where(eq(stockReceiptLines.receiptId, receiptId))
    .orderBy(asc(stockReceiptLines.lineNo));
  const entryIds = [r.receipt.journalEntryId, r.receipt.voidEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(inArray(journalEntries.id, entryIds))
    : [];
  const userIds = [r.receipt.createdBy, r.receipt.postedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  return {
    ...r.receipt,
    label: docNumber("RCV", r.receipt.receiptNumber),
    supplierName: r.supplierName,
    locationName: r.locationName,
    creditAccount: r.creditAccount,
    lines,
    journalEntry: entries.find((e) => e.id === r.receipt.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === r.receipt.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === r.receipt.createdBy)?.name ?? null,
    postedByName: people.find((p) => p.id === r.receipt.postedBy)?.name ?? null,
  };
}
export type ReceiptDetail = Awaited<ReturnType<typeof getReceipt>>;

export interface ReceiptListOptions extends Omit<ListWindow, "limit" | "offset"> {
  status?: ReceiptStatus;
  /** Receipt number (RCV-0001), supplier or reference. */
  search?: string;
}

function listReceiptsConds(companyId: number, opts: ReceiptListOptions): SQL[] {
  const conds: SQL[] = [eq(stockReceipts.companyId, companyId)];
  if (opts.status) conds.push(eq(stockReceipts.status, opts.status));
  const search = opts.search?.trim();
  if (search) {
    const n = Number(search.replace(/^rcv-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(stockReceipts.receiptNumber, n)] : [];
    conds.push(or(like(suppliers.name, likePattern(search)), like(stockReceipts.reference, likePattern(search)), ...byNumber)!);
  }
  conds.push(...dateWithin(stockReceipts.receiptDate, opts));
  return conds;
}

/** How many rows listReceipts would return with no limit. */
export async function countReceipts(db: Executor, companyId: number, opts: ReceiptListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(stockReceipts)
    .innerJoin(suppliers, eq(suppliers.id, stockReceipts.supplierId))
    .innerJoin(locations, eq(locations.id, stockReceipts.locationId))
    .where(and(...listReceiptsConds(companyId, opts)));
  return Number(row.n);
}

export async function listReceipts(
  db: Executor,
  companyId: number,
  opts: ReceiptListOptions & ListWindow = {},
) {
  const conds = listReceiptsConds(companyId, opts);
  const rows = await db
    .select({
      id: stockReceipts.id,
      receiptNumber: stockReceipts.receiptNumber,
      status: stockReceipts.status,
      receiptDate: stockReceipts.receiptDate,
      reference: stockReceipts.reference,
      total: stockReceipts.total,
      currency: stockReceipts.currency,
      baseTotal: stockReceipts.baseTotal,
      supplierName: suppliers.name,
      locationName: locations.name,
    })
    .from(stockReceipts)
    .innerJoin(suppliers, eq(suppliers.id, stockReceipts.supplierId))
    .innerJoin(locations, eq(locations.id, stockReceipts.locationId))
    .where(and(...conds))
    .orderBy(desc(stockReceipts.receiptDate), desc(stockReceipts.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({ ...r, label: docNumber("RCV", r.receiptNumber) }));
}
