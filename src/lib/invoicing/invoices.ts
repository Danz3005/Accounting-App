import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  creditNotes,
  customers,
  invoiceLines,
  invoices,
  items,
  journalEntries,
  locations,
  stockMoves,
  taxCodes,
  users,
  type InvoiceStatus,
} from "@/db/schema";
import type Decimal from "decimal.js";
import { addDays, isIsoDate } from "@/lib/dates";
import { hasFeature } from "@/lib/features";
import { costOut } from "@/lib/inventory/costing";
import { assertActiveLocation } from "@/lib/inventory/locations";
import { formatQty, insertMoves, loadStockItems, StockLedger, stockAt } from "@/lib/inventory/moves";
import { formatMoney, money, toDbAmount } from "@/lib/money";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { bookDocument, draftRate } from "@/lib/currency/posting";
import { parseRate } from "@/lib/currency/convert";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { assertOpeningLines } from "@/lib/opening/rules";
import { applyTaxCodes, assertTaxCodeRates } from "@/lib/tax/codes";
import { recordDocumentTax, reverseDocumentTax } from "@/lib/tax/transactions";
import { formatCreditNoteNumber, formatInvoiceNumber, invoiceTotals, lineAmounts, parseInvoiceNumber, parseQuantityLike } from "./calc";
import { invoicePaidSql } from "./payments";
import { invoiceSettledBaseSql, invoiceSettledSql } from "./settled";

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const lineInput = z.object({
  description: z.string().trim().max(500).nullish(),
  quantity: z.union([z.string(), z.number()]).nullish(),
  unitPrice: z.union([z.string(), z.number()]).nullish(),
  taxRate: z.union([z.string(), z.number()]).nullish(),
  /** The tax code; its rate replaces any typed rate. */
  taxCodeId: z.coerce.number().int().nonnegative().nullish(),
  revenueAccountId: z.coerce.number().int().nonnegative().nullish(),
  /** A catalog item (product or service), optional. */
  itemId: z.coerce.number().int().nonnegative().nullish(),
});

const invoiceInput = z
  .object({
    customerId: z.coerce.number({ message: "Choose a customer" }).int().positive("Choose a customer"),
    issueDate: z.string().refine(isIsoDate, "Enter a valid issue date"),
    dueDate: z.string().refine(isIsoDate, "Enter a valid due date"),
    reference: z.string().trim().max(100).nullish(),
    notes: z.string().trim().max(2000).nullish(),
    /** Where stocked items ship from (inventory feature). */
    locationId: z.coerce.number().int().nonnegative().nullish(),
    /** Foreign-currency customers: the rate to book at; blank takes the rate table's when issued. */
    exchangeRate: z.union([z.string(), z.number()]).nullish(),
    lines: z.array(lineInput).max(200, "An invoice can have at most 200 lines"),
  })
  .refine((v) => v.dueDate >= v.issueDate, { message: "The due date cannot be before the issue date" });

export type InvoiceInput = z.input<typeof invoiceInput>;
export type InvoiceLineInput = z.input<typeof lineInput>;

export interface NormalizedInvoiceLine {
  lineNo: number;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxCodeId: number | null;
  amount: string;
  taxAmount: string;
  revenueAccountId: number;
  itemId: number | null;
}

export interface NormalizedInvoice {
  customerId: number;
  issueDate: string;
  dueDate: string;
  reference: string | null;
  notes: string | null;
  locationId: number | null;
  /** As typed; only kept for foreign-currency customers. */
  exchangeRate?: string | number | null;
  lines: NormalizedInvoiceLine[];
  subtotal: string;
  taxTotal: string;
  total: string;
}

const isBlankLine = (l: InvoiceLineInput) =>
  !l.description?.trim() && !String(l.quantity ?? "").trim() && !String(l.unitPrice ?? "").trim();

/**
 * Validates an invoice and computes its line amounts and totals. Completely
 * blank lines are dropped; every other line needs a description, a positive
 * quantity, a price, a tax rate between 0 and 100% and a revenue account.
 * A line with a tax code gets that code's rate when it is saved (`applyTaxCodes`).
 */
export function normalizeInvoice(input: InvoiceInput): NormalizedInvoice {
  const parsed = invoiceInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LedgerError("VALIDATION", issue.message, { path: issue.path });
  }
  const data = parsed.data;
  const { lines, subtotal, taxTotal, total } = normalizeLines(data.lines);
  return {
    customerId: data.customerId,
    issueDate: data.issueDate,
    dueDate: data.dueDate,
    reference: data.reference || null,
    notes: data.notes || null,
    locationId: data.locationId || null,
    exchangeRate: data.exchangeRate ?? null,
    lines,
    subtotal,
    taxTotal,
    total,
  };
}

/**
 * Validates document lines (invoices, credit notes, recurring schedules) and
 * computes their rounded amounts and totals. Blank lines are dropped.
 */
export function normalizeLines(input: InvoiceLineInput[]) {
  const parsed = z.array(lineInput).max(200, "A document can have at most 200 lines").safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const lineErrors: Record<number, string> = {};
  const lines: NormalizedInvoiceLine[] = [];
  /** rows[n] is the input index that lines[n] came from (blank lines are dropped). */
  const rows: number[] = [];

  parsed.data.forEach((l, i) => {
    if (isBlankLine(l)) return;
    const description = l.description?.trim() ?? "";
    const quantity = parseQuantityLike(l.quantity);
    const unitPrice = parseQuantityLike(l.unitPrice);
    const taxRate = String(l.taxRate ?? "").trim() === "" ? money(0) : parseQuantityLike(l.taxRate);
    let error: string | undefined;
    if (!description) error = "Enter a description";
    else if (!quantity || quantity.lte(0)) error = "Quantity must be a positive number (up to 4 decimals)";
    else if (!unitPrice) error = "Price must be a number of zero or more (up to 4 decimals)";
    else if (!taxRate || taxRate.gt(100)) error = "Tax rate must be between 0 and 100%";
    else if (!l.revenueAccountId) error = "Choose a revenue account";
    if (error) {
      lineErrors[i] = error;
      return;
    }
    const { amount, taxAmount } = lineAmounts(quantity!, unitPrice!, taxRate!);
    lines.push({
      lineNo: lines.length + 1,
      description,
      quantity: toDbAmount(quantity!),
      unitPrice: toDbAmount(unitPrice!),
      taxRate: toDbAmount(taxRate!),
      taxCodeId: l.taxCodeId || null,
      amount: toDbAmount(amount),
      taxAmount: toDbAmount(taxAmount),
      revenueAccountId: l.revenueAccountId!,
      itemId: l.itemId || null,
    });
    rows.push(i);
  });

  if (Object.keys(lineErrors).length > 0) {
    throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  }
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line item.");

  const totals = invoiceTotals(lines);
  return {
    lines,
    rows,
    subtotal: toDbAmount(totals.subtotal),
    taxTotal: toDbAmount(totals.taxTotal),
    total: toDbAmount(totals.total),
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function lockInvoice(tx: Tx, companyId: number, invoiceId: number) {
  const [row] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Invoice ${invoiceId} not found.`);
  return row;
}

export async function assertCustomer(tx: Tx, companyId: number, customerId: number, opts: { active: boolean }) {
  const [c] = await tx
    .select()
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, customerId)));
  if (!c) throw new LedgerError("VALIDATION", "Choose a customer.");
  if (opts.active && !c.isActive) throw new LedgerError("VALIDATION", `${c.name} is inactive.`);
  return c;
}

/** Revenue accounts must be active, postable income accounts of this company. */
export async function assertRevenueAccounts(tx: Tx, companyId: number, accountIds: number[]) {
  const ids = [...new Set(accountIds)];
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, ids)));
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = byId.get(id);
    if (!a) throw new LedgerError("ACCOUNT_INVALID", `Account ${id} does not exist in this company.`);
    if (a.type !== "income") throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is not an income account.`);
    if (!a.isPostable) throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is a header account.`);
    if (!a.isActive) throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is inactive.`);
  }
}

/** Catalog items on the lines must be active items of this company. */
export async function assertItems(tx: Tx, companyId: number, itemIds: Array<number | null>) {
  const ids = [...new Set(itemIds.filter((v): v is number => v !== null))];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: items.id, name: items.name, isActive: items.isActive })
    .from(items)
    .where(and(eq(items.companyId, companyId), inArray(items.id, ids)));
  for (const id of ids) {
    const item = rows.find((r) => r.id === id);
    if (!item) throw new LedgerError("VALIDATION", `Item ${id} does not exist in this company.`);
    if (!item.isActive) throw new LedgerError("VALIDATION", `${item.name} is inactive.`);
  }
}

/** The ship-from location matters only with inventory on; otherwise it is dropped. */
export async function resolveLocation(tx: Tx, companyId: number, locationId: number | null): Promise<number | null> {
  if (!(await hasFeature(tx, companyId, "inventory"))) return null;
  if (!locationId) return null;
  return (await assertActiveLocation(tx, companyId, locationId)).id;
}

async function replaceLines(tx: Tx, invoiceId: number, lines: NormalizedInvoiceLine[]) {
  await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
  await tx.insert(invoiceLines).values(lines.map((l) => ({ invoiceId, ...l })));
}

/**
 * With inventory on, prices the stocked lines at weighted-average cost and
 * checks there is enough stock at the ship-from location. Returns null when
 * no line sells stocked goods (or inventory is off).
 */
async function costStockLines(
  tx: Tx,
  companyId: number,
  company: { inventoryAccountId: number | null; cogsAccountId: number | null },
  locationId: number | null,
  lines: Array<{ itemId: number | null; quantity: string }>,
) {
  if (!(await hasFeature(tx, companyId, "inventory"))) return null;
  const withItems = lines.map((l, i) => ({ ...l, row: i })).filter((l) => l.itemId !== null);
  if (withItems.length === 0) return null;
  const tracked = await tx
    .select()
    .from(items)
    .where(and(eq(items.companyId, companyId), inArray(items.id, withItems.map((l) => l.itemId!)), eq(items.trackStock, true)));
  const stockLines = withItems.filter((l) => tracked.some((t) => t.id === l.itemId));
  if (stockLines.length === 0) return null;
  if (!company.inventoryAccountId || !company.cogsAccountId) {
    throw new LedgerError("VALIDATION", "Finish Inventory settings (inventory and COGS accounts) first.");
  }
  if (!locationId) throw new LedgerError("VALIDATION", "Choose where the goods ship from.");
  const location = await assertActiveLocation(tx, companyId, locationId);
  const itemsById = await loadStockItems(
    tx,
    companyId,
    stockLines.map((l) => l.itemId!),
  );
  const available = await stockAt(
    tx,
    locationId,
    stockLines.map((l) => l.itemId!),
  );
  const ledger = new StockLedger(itemsById);
  const lineErrors: Record<number, string> = {};
  const moves: Array<{ itemId: number; locationId: number; quantity: Decimal; value: Decimal }> = [];
  for (const l of stockLines) {
    const item = itemsById.get(l.itemId!)!;
    const qty = money(l.quantity);
    const here = available.get(item.id)!;
    if (qty.gt(here)) {
      lineErrors[l.row] = `Only ${formatQty(here)} ${item.unit} of ${item.name} in stock at ${location.name}`;
      continue;
    }
    const cost = costOut(ledger.onHand(item.id), ledger.valueOf(item.id), qty);
    ledger.apply(item.id, qty.neg(), cost.neg());
    available.set(item.id, here.minus(qty));
    moves.push({ itemId: item.id, locationId, quantity: qty.neg(), value: cost.neg() });
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError(
      "INSUFFICIENT_STOCK",
      `Not enough stock at ${location.name} to issue this invoice. Receive more stock or ship from another location.`,
      { lineErrors },
    );
  }
  return {
    moves,
    cogs: moves.reduce((s, m) => s.minus(m.value), money(0)),
    inventoryAccountId: company.inventoryAccountId,
    cogsAccountId: company.cogsAccountId,
  };
}

/**
 * Issues a draft inside an open transaction: assigns the next gapless
 * invoice number and posts Dr Accounts Receivable / Cr Revenue (per
 * account) / Cr Taxes Payable. If posting fails (closed period, bad
 * account), the whole transaction rolls back, number included.
 */
/** Issues a draft inside an open transaction (also used for opening invoices, see src/lib/opening). */
export async function issueInvoiceWithinTx(tx: Tx, companyId: number, invoiceId: number) {
  const company = await lockCompany(tx, companyId);
  const invoice = await lockInvoice(tx, companyId, invoiceId);
  if (invoice.status !== "draft") throw new LedgerError("IMMUTABLE", "This invoice has already been issued.");

  const customer = await assertCustomer(tx, companyId, invoice.customerId, { active: true });
  const lines = await tx
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line item before issuing.");
  if (invoice.isOpening) {
    // A balance brought over from another system: against the opening balance account, no tax.
    assertOpeningLines(company, lines.map((l) => ({ ...l, accountId: l.revenueAccountId })));
  } else {
    await assertRevenueAccounts(
      tx,
      companyId,
      lines.map((l) => l.revenueAccountId),
    );
    await assertTaxCodeRates(tx, companyId, lines, { requireActive: true });
  }

  const totals = invoiceTotals(lines);
  if (!totals.total.gt(0)) throw new LedgerError("VALIDATION", "An invoice total must be greater than zero.");
  if (!company.receivableAccountId) {
    throw new LedgerError("VALIDATION", "Choose an Accounts Receivable account in Invoice settings first.");
  }
  if (totals.taxTotal.gt(0) && !company.salesTaxAccountId) {
    throw new LedgerError("VALIDATION", "Choose a sales tax account in Invoice settings first.");
  }

  const invoiceNumber = company.nextInvoiceNumber;
  const label = formatInvoiceNumber(invoiceNumber);

  // One credit per revenue account, in the order the accounts first appear.
  const revenue = new Map<number, ReturnType<typeof money>>();
  for (const l of lines) revenue.set(l.revenueAccountId, (revenue.get(l.revenueAccountId) ?? money(0)).plus(l.amount));
  const stock = await costStockLines(tx, companyId, company, invoice.locationId, lines);
  // The ledger is in base currency: a foreign invoice is converted at its rate.
  const revenueAccounts = [...revenue.keys()];
  const booked = await bookDocument(tx, companyId, {
    currency: invoice.currency,
    date: invoice.issueDate,
    typedRate: invoice.exchangeRate,
    total: totals.total,
    parts: [...revenue.values(), totals.taxTotal],
  });
  const baseTax = booked.baseParts[revenueAccounts.length];
  const entryLines = [
    {
      accountId: company.receivableAccountId,
      debit: toDbAmount(booked.baseTotal),
      memo: customer.name.slice(0, 500),
      ...booked.openItem,
    },
    ...revenueAccounts
      .map((accountId, i) => ({ accountId, amount: booked.baseParts[i] }))
      .filter(({ amount }) => amount.gt(0))
      .map(({ accountId, amount }) => ({ accountId, credit: toDbAmount(amount), memo: label })),
    ...(baseTax.gt(0)
      ? [{ accountId: company.salesTaxAccountId!, credit: toDbAmount(baseTax), memo: `Sales tax ${label}` }]
      : []),
    // Perpetual inventory: the cost of the goods sold leaves Inventory in the same entry.
    ...(stock && stock.cogs.gt(0)
      ? [
          { accountId: stock.cogsAccountId, debit: toDbAmount(stock.cogs), memo: `Cost of goods sold ${label}` },
          { accountId: stock.inventoryAccountId, credit: toDbAmount(stock.cogs), memo: label },
        ]
      : []),
  ];

  const entry = await createEntry(
    tx,
    companyId,
    {
      date: invoice.issueDate,
      description: `Invoice ${label}: ${customer.name}`.slice(0, 500),
      reference: label,
      lines: entryLines,
    },
    { post: true, allowControl: Boolean(stock), fx: true },
  );
  if (stock) {
    await insertMoves(
      tx,
      companyId,
      invoice.issueDate,
      stock.moves.map((m) => ({ ...m, kind: "sale" as const, invoiceId, journalEntryId: entry.id })),
    );
  }
  if (!invoice.isOpening) {
    await recordDocumentTax(tx, companyId, {
      ref: { invoiceId },
      side: "sale",
      sign: 1,
      date: invoice.issueDate,
      journalEntryId: entry.id,
      taxAccountId: company.salesTaxAccountId,
      exchangeRate: booked.rate,
      baseTotal: booked.baseTotal,
      baseTax,
      lines,
    });
  }

  await tx
    .update(invoices)
    .set({
      status: "issued",
      invoiceNumber,
      exchangeRate: booked.rate,
      baseTotal: toDbAmount(booked.baseTotal),
      journalEntryId: entry.id,
      issuedAt: new Date(),
      issuedBy: currentActor()?.userId ?? null,
    })
    .where(eq(invoices.id, invoiceId));
  await tx
    .update(companies)
    .set({ nextInvoiceNumber: invoiceNumber + 1 })
    .where(eq(companies.id, companyId));
  await writeAudit(tx, {
    companyId,
    entityType: "invoice",
    entityId: invoiceId,
    action: "issue",
    details: {
      invoiceNumber,
      total: toDbAmount(totals.total),
      journalEntryId: entry.id,
      ...(booked.rate ? { currency: invoice.currency, rate: booked.rate, baseTotal: toDbAmount(booked.baseTotal) } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Saves a new invoice as a draft, or issues it straight away with issue: true. */
export async function createInvoice(
  db: Executor,
  companyId: number,
  input: InvoiceInput,
  opts: { issue?: boolean } = {},
): Promise<InvoiceDetail> {
  const data = normalizeInvoice(input);
  const id = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const id = await insertDraftWithinTx(tx, companyId, data);
    if (opts.issue) await issueInvoiceWithinTx(tx, companyId, id);
    return id;
  });
  return getInvoice(db, companyId, id);
}

/**
 * Inserts a validated draft (company row already locked). Recurring
 * schedules pass the run they create it for; the unique (schedule, date)
 * index makes a second copy of the same run impossible.
 */
export async function insertDraftWithinTx(
  tx: Tx,
  companyId: number,
  input: NormalizedInvoice,
  recurring?: { recurringInvoiceId: number; recurringDate: string },
): Promise<number> {
  // A schedule's draft is made even if a tax code was deactivated since: it is reviewed before issuing.
  const data = await applyTaxCodes(tx, companyId, input, { requireActive: !recurring });
  const customer = await assertCustomer(tx, companyId, data.customerId, { active: true });
  await assertRevenueAccounts(
    tx,
    companyId,
    data.lines.map((l) => l.revenueAccountId),
  );
  await assertItems(
    tx,
    companyId,
    data.lines.map((l) => l.itemId),
  );
  const locationId = await resolveLocation(tx, companyId, data.locationId);
  const [{ id }] = await tx
    .insert(invoices)
    .values({
      companyId,
      locationId,
      customerId: data.customerId,
      currency: customer.currency,
      exchangeRate: draftRate(customer.currency, data.exchangeRate, parseRate),
      status: "draft",
      issueDate: data.issueDate,
      dueDate: data.dueDate,
      reference: data.reference,
      notes: data.notes,
      subtotal: data.subtotal,
      taxTotal: data.taxTotal,
      total: data.total,
      createdBy: currentActor()?.userId ?? null,
      recurringInvoiceId: recurring?.recurringInvoiceId ?? null,
      recurringDate: recurring?.recurringDate ?? null,
    })
    .$returningId();
  await replaceLines(tx, id, data.lines);
  await writeAudit(tx, {
    companyId,
    entityType: "invoice",
    entityId: id,
    action: "create",
    details: {
      customerId: data.customerId,
      total: data.total,
      lines: data.lines.length,
      ...(recurring ? { recurringInvoiceId: recurring.recurringInvoiceId, runDate: recurring.recurringDate } : {}),
    },
  });
  return id;
}

/** Replaces a draft's header and lines. Issued invoices cannot be edited. */
export async function updateInvoiceDraft(
  db: Executor,
  companyId: number,
  invoiceId: number,
  input: InvoiceInput,
  opts: { issue?: boolean } = {},
): Promise<InvoiceDetail> {
  const normalized = normalizeInvoice(input);
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const invoice = await lockInvoice(tx, companyId, invoiceId);
    if (invoice.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Issued invoices cannot be edited. Void the invoice instead.");
    }
    const data = await applyTaxCodes(tx, companyId, normalized, { requireActive: true });
    const customer = await assertCustomer(tx, companyId, data.customerId, { active: true });
    await assertRevenueAccounts(
      tx,
      companyId,
      data.lines.map((l) => l.revenueAccountId),
    );
    await assertItems(
      tx,
      companyId,
      data.lines.map((l) => l.itemId),
    );
    await tx
      .update(invoices)
      .set({
        locationId: await resolveLocation(tx, companyId, data.locationId),
        customerId: data.customerId,
        currency: customer.currency,
        exchangeRate: draftRate(customer.currency, data.exchangeRate, parseRate),
        issueDate: data.issueDate,
        dueDate: data.dueDate,
        reference: data.reference,
        notes: data.notes,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
      })
      .where(eq(invoices.id, invoiceId));
    await replaceLines(tx, invoiceId, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "invoice",
      entityId: invoiceId,
      action: "update",
      details: { customerId: data.customerId, total: data.total, lines: data.lines.length },
    });
    if (opts.issue) await issueInvoiceWithinTx(tx, companyId, invoiceId);
  });
  return getInvoice(db, companyId, invoiceId);
}

export async function issueInvoice(db: Executor, companyId: number, invoiceId: number): Promise<InvoiceDetail> {
  await runTx(db, (tx) => issueInvoiceWithinTx(tx, companyId, invoiceId));
  return getInvoice(db, companyId, invoiceId);
}

/** Drafts can be discarded. Issued invoices are kept forever and voided instead. */
export async function deleteInvoiceDraft(db: Executor, companyId: number, invoiceId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const invoice = await lockInvoice(tx, companyId, invoiceId);
    if (invoice.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Issued invoices cannot be deleted. Void the invoice instead.");
    }
    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    await tx.delete(invoices).where(eq(invoices.id, invoiceId));
    await writeAudit(tx, {
      companyId,
      entityType: "invoice",
      entityId: invoiceId,
      action: "delete_draft",
      details: { customerId: invoice.customerId, total: invoice.total },
    });
  });
}

/**
 * Voids an issued invoice by reversing its journal entry on the given date.
 * The invoice keeps its number and stays on file, marked void.
 */
export async function voidInvoice(
  db: Executor,
  companyId: number,
  invoiceId: number,
  opts: { date: string },
): Promise<InvoiceDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const invoice = await lockInvoice(tx, companyId, invoiceId);
    if (invoice.status === "draft") throw new LedgerError("VALIDATION", "Drafts are deleted, not voided.");
    if (invoice.status === "void") throw new LedgerError("ALREADY_REVERSED", "This invoice is already void.");
    if (opts.date < invoice.issueDate) {
      throw new LedgerError("VALIDATION", "The void date cannot be before the invoice's issue date.");
    }
    const [{ paid }] = await tx.select({ paid: invoicePaidSql }).from(invoices).where(eq(invoices.id, invoiceId));
    if (money(paid).gt(0)) {
      throw new LedgerError(
        "VALIDATION",
        `${formatMoney(paid)} has been paid or credited on this invoice. Void its payments and credit notes first, then void the invoice.`,
      );
    }
    const [credited] = await tx
      .select({ n: creditNotes.creditNoteNumber })
      .from(creditNotes)
      .where(and(eq(creditNotes.invoiceId, invoiceId), eq(creditNotes.status, "issued")))
      .limit(1);
    if (credited) {
      throw new LedgerError(
        "VALIDATION",
        `Credit note ${formatCreditNoteNumber(credited.n)} corrects this invoice. Void the credit note first, then void the invoice.`,
      );
    }
    const label = formatInvoiceNumber(invoice.invoiceNumber);
    const sold = await tx
      .select()
      .from(stockMoves)
      .where(and(eq(stockMoves.invoiceId, invoiceId), eq(stockMoves.kind, "sale")));
    if (sold.length && !(await hasFeature(tx, companyId, "inventory"))) {
      throw new LedgerError("FEATURE_DISABLED", "This invoice sold stock. Turn Inventory back on to void it.");
    }
    const reversal = await reverseEntry(tx, companyId, invoice.journalEntryId!, {
      date: opts.date,
      description: `Void of invoice ${label}`,
      fromDocument: true,
    });
    await reverseDocumentTax(tx, companyId, {
      ref: { invoiceId },
      entryId: invoice.journalEntryId!,
      reversalEntryId: reversal.id,
      date: opts.date,
    });
    // The goods come back at exactly the cost they left at, matching the reversal.
    await insertMoves(
      tx,
      companyId,
      opts.date,
      sold.map((m) => ({
        itemId: m.itemId,
        locationId: m.locationId,
        quantity: money(m.quantity).neg(),
        value: money(m.value).neg(),
        kind: "sale_void" as const,
        invoiceId,
        journalEntryId: reversal.id,
      })),
    );
    await tx
      .update(invoices)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date() })
      .where(eq(invoices.id, invoiceId));
    await writeAudit(tx, {
      companyId,
      entityType: "invoice",
      entityId: invoiceId,
      action: "void",
      details: { invoiceNumber: invoice.invoiceNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getInvoice(db, companyId, invoiceId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface InvoiceDetail {
  id: number;
  companyId: number;
  invoiceNumber: number | null;
  label: string;
  status: InvoiceStatus;
  /** A balance brought over from another system (no tax, posted against the opening balance account). */
  isOpening: boolean;
  issueDate: string;
  dueDate: string;
  reference: string | null;
  notes: string | null;
  subtotal: string;
  taxTotal: string;
  total: string;
  /** The document's currency (null = the base currency), the rate it was booked at and its base value. */
  currency: string | null;
  exchangeRate: string | null;
  baseTotal: string;
  issuedAt: Date | null;
  voidedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  customer: {
    id: number;
    name: string;
    email: string | null;
    phone: string | null;
    address: string | null;
    taxId: string | null;
    isActive: boolean;
  };
  journalEntry: { id: number; entryNumber: number | null } | null;
  voidEntry: { id: number; entryNumber: number | null } | null;
  /** Ship-from location (inventory feature). */
  location: { id: number; name: string } | null;
  /** Cost of the stocked goods sold, when the invoice moved stock. */
  costOfGoods: string | null;
  /** Settled by posted customer payments and issued credit notes. */
  amountPaid: string;
  /** The recurring schedule that created this invoice, if any. */
  recurringInvoiceId: number | null;
  /** Total minus paid for issued invoices; 0 for drafts and void invoices. */
  balanceDue: string;
  createdBy: string | null;
  issuedBy: string | null;
  lines: Array<{
    id: number;
    lineNo: number;
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxCodeId: number | null;
    /** The tax code's short label, when the line has one. */
    taxCode: string | null;
    amount: string;
    taxAmount: string;
    revenueAccountId: number;
    accountCode: string;
    accountName: string;
    itemId: number | null;
    itemName: string | null;
    sku: string | null;
  }>;
}

export async function getInvoice(db: Executor, companyId: number, invoiceId: number): Promise<InvoiceDetail> {
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
  if (!inv) throw new LedgerError("NOT_FOUND", `Invoice ${invoiceId} not found.`);

  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, inv.customerId)));
  const lines = await db
    .select({
      id: invoiceLines.id,
      lineNo: invoiceLines.lineNo,
      description: invoiceLines.description,
      quantity: invoiceLines.quantity,
      unitPrice: invoiceLines.unitPrice,
      taxRate: invoiceLines.taxRate,
      taxCodeId: invoiceLines.taxCodeId,
      taxCode: taxCodes.code,
      amount: invoiceLines.amount,
      taxAmount: invoiceLines.taxAmount,
      revenueAccountId: invoiceLines.revenueAccountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      itemId: invoiceLines.itemId,
      itemName: items.name,
      sku: items.sku,
    })
    .from(invoiceLines)
    .innerJoin(accounts, eq(accounts.id, invoiceLines.revenueAccountId))
    .leftJoin(items, eq(items.id, invoiceLines.itemId))
    .leftJoin(taxCodes, eq(taxCodes.id, invoiceLines.taxCodeId))
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));

  const entryIds = [inv.journalEntryId, inv.voidEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(and(eq(journalEntries.companyId, companyId), inArray(journalEntries.id, entryIds)))
    : [];
  const userIds = [inv.createdBy, inv.issuedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const entry = (id: number | null) => entries.find((e) => e.id === id) ?? null;
  const [location] = inv.locationId
    ? await db.select({ id: locations.id, name: locations.name }).from(locations).where(eq(locations.id, inv.locationId))
    : [];
  const [cogs] = await db
    .select({ n: sql<string>`COUNT(*)`, total: sql<string>`COALESCE(-SUM(${stockMoves.value}), 0)` })
    .from(stockMoves)
    .where(and(eq(stockMoves.invoiceId, invoiceId), eq(stockMoves.kind, "sale")));
  const person = (id: number | null) => people.find((p) => p.id === id)?.name ?? null;
  const [{ paid }] = await db.select({ paid: invoicePaidSql }).from(invoices).where(eq(invoices.id, invoiceId));

  return {
    id: inv.id,
    companyId: inv.companyId,
    invoiceNumber: inv.invoiceNumber,
    label: formatInvoiceNumber(inv.invoiceNumber),
    status: inv.status,
    isOpening: inv.isOpening,
    issueDate: inv.issueDate,
    dueDate: inv.dueDate,
    reference: inv.reference,
    notes: inv.notes,
    subtotal: inv.subtotal,
    taxTotal: inv.taxTotal,
    total: inv.total,
    currency: inv.currency,
    exchangeRate: inv.exchangeRate,
    baseTotal: inv.baseTotal,
    issuedAt: inv.issuedAt,
    voidedAt: inv.voidedAt,
    createdAt: inv.createdAt,
    updatedAt: inv.updatedAt,
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      phone: customer.phone,
      address: customer.address,
      taxId: customer.taxId,
      isActive: customer.isActive,
    },
    journalEntry: entry(inv.journalEntryId),
    voidEntry: entry(inv.voidEntryId),
    location: location ?? null,
    costOfGoods: Number(cogs.n) > 0 ? toDbAmount(money(cogs.total)) : null,
    amountPaid: toDbAmount(money(paid)),
    recurringInvoiceId: inv.recurringInvoiceId,
    balanceDue: inv.status === "issued" ? toDbAmount(money(inv.total).minus(paid)) : "0.0000",
    createdBy: person(inv.createdBy),
    issuedBy: person(inv.issuedBy),
    lines,
  };
}

export interface InvoiceSummary {
  id: number;
  invoiceNumber: number | null;
  label: string;
  status: InvoiceStatus;
  issueDate: string;
  dueDate: string;
  reference: string | null;
  total: string;
  /** The invoice's currency (null = base), the rate it was booked at and its base value. */
  currency: string | null;
  exchangeRate: string | null;
  baseTotal: string;
  customerId: number;
  customerName: string;
  /** Applied from posted payments. */
  paid: string;
  /** Still owed (issued invoices only; 0 otherwise). */
  balance: string;
  /** Issued, not fully paid and past its due date. */
  overdue: boolean;
}

/** "unsent": issued, still owed and never emailed (no `sent` row in document_emails); opening invoices aren't counted. */
export type InvoiceFilter = InvoiceStatus | "overdue" | "unpaid" | "paid" | "unsent" | "all";

/** No email of this invoice ever went out (correlated on `invoices.id`). */
const neverEmailedSql = sql`NOT EXISTS (SELECT 1 FROM document_emails de WHERE de.invoice_id = ${invoices.id} AND de.status = 'sent')`;

export interface InvoiceListOptions {
  filter?: InvoiceFilter;
  search?: string;
  customerId?: number;
  /** Issue date on/after (YYYY-MM-DD). */
  from?: string;
  /** Issue date on/before (YYYY-MM-DD). */
  to?: string;
  today: string;
}

/** The WHERE conditions shared by listInvoices and countInvoices (the query joins customers). */
function invoiceListConds(companyId: number, opts: InvoiceListOptions): SQL[] {
  const conds: SQL[] = [eq(invoices.companyId, companyId)];
  const filter = opts.filter ?? "all";
  const owing = sql`${invoices.total} > ${invoicePaidSql}`;
  if (filter === "overdue") {
    conds.push(eq(invoices.status, "issued"), sql`${invoices.dueDate} < ${opts.today}`, owing);
  } else if (filter === "unpaid") {
    conds.push(eq(invoices.status, "issued"), owing);
  } else if (filter === "paid") {
    conds.push(eq(invoices.status, "issued"), sql`${invoices.total} <= ${invoicePaidSql}`);
  } else if (filter === "unsent") {
    conds.push(eq(invoices.status, "issued"), owing, eq(invoices.isOpening, false), neverEmailedSql);
  } else if (filter !== "all") {
    conds.push(eq(invoices.status, filter));
  }
  if (opts.customerId) conds.push(eq(invoices.customerId, opts.customerId));
  if (opts.from && isIsoDate(opts.from)) conds.push(sql`${invoices.issueDate} >= ${opts.from}`);
  if (opts.to && isIsoDate(opts.to)) conds.push(sql`${invoices.issueDate} <= ${opts.to}`);
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const number = parseInvoiceNumber(search);
    conds.push(
      or(
        like(customers.name, pattern),
        like(invoices.reference, pattern),
        ...(number !== null ? [eq(invoices.invoiceNumber, number)] : []),
      )!,
    );
  }
  return conds;
}

/** How many invoices listInvoices would return with no limit. */
export async function countInvoices(db: Executor, companyId: number, opts: InvoiceListOptions): Promise<number> {
  const [row] = await db
    .select({ n: sql<string>`COUNT(*)` })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(...invoiceListConds(companyId, opts)));
  return Number(row.n);
}

/** Lists invoices, newest first. Search matches invoice number, customer and reference. */
export async function listInvoices(
  db: Executor,
  companyId: number,
  opts: InvoiceListOptions & { limit?: number; offset?: number },
): Promise<InvoiceSummary[]> {
  const conds = invoiceListConds(companyId, opts);
  const rows = await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      status: invoices.status,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      reference: invoices.reference,
      total: invoices.total,
      currency: invoices.currency,
      exchangeRate: invoices.exchangeRate,
      baseTotal: invoices.baseTotal,
      customerId: invoices.customerId,
      customerName: customers.name,
      paid: invoicePaidSql,
    })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(...conds))
    .orderBy(desc(invoices.issueDate), desc(invoices.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => {
    const balance = r.status === "issued" ? money(r.total).minus(r.paid) : money(0);
    return {
      ...r,
      label: formatInvoiceNumber(r.invoiceNumber),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(balance),
      overdue: balance.gt(0) && r.dueDate < opts.today,
    };
  });
}

export interface InvoiceStats {
  drafts: number;
  /** What the drafts add up to. Only base-currency drafts: a foreign one has no base value until it is issued. */
  draftsTotal: string;
  outstandingCount: number;
  outstanding: string;
  overdueCount: number;
  overdue: string;
}

/** What customers still owe: issued invoices minus the payments applied to them. */
export async function invoiceStats(db: Executor, companyId: number, today: string): Promise<InvoiceStats> {
  const [row] = await db
    .select({
      drafts: sql<string>`COALESCE(SUM(${invoices.status} = 'draft'), 0)`,
      draftsTotal: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.status} = 'draft' AND ${invoices.currency} IS NULL THEN ${invoices.total} END), 0)`,
      outstandingCount: sql<string>`COALESCE(SUM(${invoices.status} = 'issued' AND ${invoices.total} > ${invoicePaidSql}), 0)`,
      // Amounts are in base currency (foreign invoices at their booked value), so currencies can be added up.
      outstanding: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.status} = 'issued' THEN ${invoices.baseTotal} - ${invoiceSettledBaseSql} END), 0)`,
      overdueCount: sql<string>`COALESCE(SUM(${invoices.status} = 'issued' AND ${invoices.total} > ${invoicePaidSql} AND ${invoices.dueDate} < ${today}), 0)`,
      overdue: sql<string>`COALESCE(SUM(CASE WHEN ${invoices.status} = 'issued' AND ${invoices.dueDate} < ${today} THEN ${invoices.baseTotal} - ${invoiceSettledBaseSql} END), 0)`,
    })
    .from(invoices)
    .where(eq(invoices.companyId, companyId));
  return {
    drafts: Number(row.drafts),
    draftsTotal: toDbAmount(money(row.draftsTotal)),
    outstandingCount: Number(row.outstandingCount),
    outstanding: toDbAmount(money(row.outstanding)),
    overdueCount: Number(row.overdueCount),
    overdue: toDbAmount(money(row.overdue)),
  };
}

/**
 * Issued invoices still owed that were never emailed (the list's "unsent"
 * filter): how many, and what is still owed on them in base currency.
 */
export async function unsentInvoices(db: Executor, companyId: number, today: string): Promise<{ count: number; total: string }> {
  const [row] = await db
    .select({
      n: sql<string>`COUNT(*)`,
      total: sql<string>`COALESCE(SUM(${invoices.baseTotal} - ${invoiceSettledBaseSql}), 0)`,
    })
    .from(invoices)
    .innerJoin(customers, eq(customers.id, invoices.customerId))
    .where(and(...invoiceListConds(companyId, { filter: "unsent", today })));
  return { count: Number(row.n), total: toDbAmount(money(row.total)) };
}

/**
 * How long customers take to pay: over the invoices settled in full in the
 * `days` up to today, the average number of days from the invoice date to the
 * day the last payment or credit that settled it was applied, rounded to whole
 * days (half up). Opening invoices are left out (their date is when they were
 * brought over), and so are invoices settled by credit notes alone (cancelled,
 * not paid). averageDays is null when there are none.
 */
export async function daysToGetPaid(
  db: Executor,
  companyId: number,
  today: string,
  days = 90,
): Promise<{ invoices: number; averageDays: number | null }> {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const since = addDays(today, -days);
  const paidBy = sql`(SELECT MAX(pa.applied_date) FROM payment_allocations pa
      JOIN customer_payments cp ON cp.id = pa.payment_id
      WHERE pa.invoice_id = invoices.id AND cp.status = 'posted')`;
  const creditedBy = sql`(SELECT MAX(ca.applied_date) FROM credit_note_allocations ca
      JOIN credit_notes cn ON cn.id = ca.credit_note_id
      WHERE ca.invoice_id = invoices.id AND cn.status = 'issued')`;
  const [rows] = (await db.execute(sql`
    SELECT COUNT(*) AS n, COALESCE(SUM(DATEDIFF(t.settled_on, t.issue_date)), 0) AS days
      FROM (
        SELECT invoices.issue_date, GREATEST(${paidBy}, COALESCE(${creditedBy}, '1000-01-01')) AS settled_on
          FROM invoices
         WHERE invoices.company_id = ${companyId}
           AND invoices.status = 'issued'
           AND NOT invoices.is_opening
           AND invoices.total > 0
           AND invoices.total <= ${invoiceSettledSql}
           AND ${paidBy} IS NOT NULL
      ) t
     WHERE t.settled_on BETWEEN ${since} AND ${today}`)) as unknown as [Array<{ n: string | number; days: string | number }>];
  const n = Number(rows[0]?.n ?? 0);
  if (n === 0) return { invoices: 0, averageDays: null };
  // Whole days: the integer division rounded half up, without floating point.
  const total = Number(rows[0].days);
  return { invoices: n, averageDays: Math.floor((2 * total + n) / (2 * n)) };
}

/** The invoice a journal entry was posted for (on issue or void), if any. */
export async function findInvoiceForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: invoices.id, invoiceNumber: invoices.invoiceNumber, status: invoices.status })
    .from(invoices)
    .where(
      and(
        eq(invoices.companyId, companyId),
        or(eq(invoices.journalEntryId, entryId), eq(invoices.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatInvoiceNumber(row.invoiceNumber) } : null;
}

/**
 * The lines of the given invoices with what the CSV import reads (codes and
 * SKUs, not ids), for the lines export. Void and opening invoices are left
 * out: one would come back as a live draft, the other belongs in the opening
 * import. Keyed by invoice, lines in order.
 */
export async function invoiceLinesForExport(db: Executor, companyId: number, invoiceIds: number[]) {
  const out = new Map<number, Array<{ notes: string | null; item: string | null; description: string; quantity: string; unitPrice: string; taxCode: string | null; taxRate: string; revenueAccount: string }>>();
  for (let i = 0; i < invoiceIds.length; i += 1000) {
    const rows = await db
      .select({
        invoiceId: invoiceLines.invoiceId,
        notes: invoices.notes,
        itemSku: items.sku,
        itemName: items.name,
        description: invoiceLines.description,
        quantity: invoiceLines.quantity,
        unitPrice: invoiceLines.unitPrice,
        taxCode: taxCodes.code,
        taxRate: invoiceLines.taxRate,
        revenueAccount: accounts.code,
      })
      .from(invoiceLines)
      .innerJoin(invoices, eq(invoices.id, invoiceLines.invoiceId))
      .innerJoin(accounts, eq(accounts.id, invoiceLines.revenueAccountId))
      .leftJoin(taxCodes, eq(taxCodes.id, invoiceLines.taxCodeId))
      .leftJoin(items, eq(items.id, invoiceLines.itemId))
      .where(
        and(
          eq(invoices.companyId, companyId),
          inArray(invoices.id, invoiceIds.slice(i, i + 1000)),
          sql`${invoices.status} <> 'void'`,
          eq(invoices.isOpening, false),
        ),
      )
      .orderBy(asc(invoiceLines.invoiceId), asc(invoiceLines.lineNo));
    for (const r of rows) {
      const list = out.get(r.invoiceId) ?? [];
      list.push({ ...r, item: r.itemSku || r.itemName });
      out.set(r.invoiceId, list);
    }
  }
  return out;
}
