import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  creditNoteAllocations,
  creditNoteLines,
  creditNotes,
  customerRefunds,
  customers,
  invoiceLines,
  invoices,
  items,
  journalEntries,
  locations,
  stockMoves,
  taxCodes,
  users,
  type CreditNoteStatus,
} from "@/db/schema";
import type Decimal from "decimal.js";
import { isIsoDate } from "@/lib/dates";
import { hasFeature } from "@/lib/features";
import { costOut } from "@/lib/inventory/costing";
import { assertActiveLocation } from "@/lib/inventory/locations";
import { assertUntouchedSince, formatQty, insertMoves } from "@/lib/inventory/moves";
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
import { formatCreditNoteNumber, formatInvoiceNumber, invoiceTotals, parseCreditNoteNumber } from "./calc";
import { allocateCreditWithinTx } from "./credits";
import {
  assertCustomer,
  assertItems,
  assertRevenueAccounts,
  normalizeLines,
  resolveLocation,
  type InvoiceLineInput,
  type NormalizedInvoiceLine,
} from "./invoices";
import { formatRefundNumber } from "./payments";
import { creditNoteUnusedSql, invoiceSettledSql } from "./settled";

// Credit notes: the opposite of an invoice. A draft touches no ledger.
// Issuing (inside runTx, company row locked) assigns the gapless credit note
// number and posts Dr revenue per account / Dr sales tax / Cr receivable.
// Lines ticked "return to stock" also put the goods back at the cost they
// left at on the linked invoice (Dr Inventory / Cr COGS, same entry). A
// credit note linked to an invoice settles that invoice's balance at once;
// whatever is left is customer credit (apply it later or refund it).
// Issued credit notes are immutable and corrected by voiding.
// A credit note is in its customer's currency. Linked to an invoice it is
// booked at that invoice's rate (crediting an invoice makes no exchange
// difference); on its own it takes its own date's rate.

const truthy = (v: unknown) => v === true || v === "on" || v === "true" || v === "1" || v === 1;

const creditNoteInput = z.object({
  customerId: z.coerce.number({ message: "Choose a customer" }).int().positive("Choose a customer"),
  invoiceId: z.coerce.number().int().nonnegative().nullish(),
  issueDate: z.string().refine(isIsoDate, "Enter a valid date"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  locationId: z.coerce.number().int().nonnegative().nullish(),
  /** Foreign-currency customers, credit notes without an invoice: the rate to book at (blank = the rate table's). */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  lines: z.array(z.any()).max(200, "A credit note can have at most 200 lines"),
});

export type CreditNoteLineInput = InvoiceLineInput & { returnToStock?: boolean | string | null };
export type CreditNoteInput = Omit<z.input<typeof creditNoteInput>, "lines"> & { lines: CreditNoteLineInput[] };

interface NormalizedCreditNote {
  customerId: number;
  invoiceId: number | null;
  issueDate: string;
  reference: string | null;
  notes: string | null;
  locationId: number | null;
  exchangeRate: string | number | null;
  lines: Array<NormalizedInvoiceLine & { returnToStock: boolean }>;
  subtotal: string;
  taxTotal: string;
  total: string;
}

export function normalizeCreditNote(input: CreditNoteInput): NormalizedCreditNote {
  const parsed = creditNoteInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LedgerError("VALIDATION", issue.message, { path: issue.path });
  }
  const d = parsed.data;
  const raw = input.lines ?? [];
  const { lines, rows, subtotal, taxTotal, total } = normalizeLines(raw);
  const lineErrors: Record<number, string> = {};
  const out = lines.map((l, n) => {
    const returnToStock = truthy(raw[rows[n]]?.returnToStock);
    if (returnToStock && !l.itemId) lineErrors[rows[n]] = "Choose the item being returned";
    else if (returnToStock && !d.invoiceId) lineErrors[rows[n]] = "Returns need the invoice the goods were sold on";
    return { ...l, returnToStock };
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  return {
    customerId: d.customerId,
    invoiceId: d.invoiceId || null,
    issueDate: d.issueDate,
    reference: d.reference || null,
    notes: d.notes || null,
    locationId: d.locationId || null,
    exchangeRate: d.exchangeRate ?? null,
    lines: out,
    subtotal,
    taxTotal,
    total,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function lockCreditNote(tx: Tx, companyId: number, id: number) {
  const [row] = await tx
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.id, id)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Credit note ${id} not found.`);
  return row;
}

/** The linked invoice must be an issued invoice of the same customer. */
async function assertLinkedInvoice(tx: Tx, companyId: number, customerId: number, invoiceId: number, lock = false) {
  const q = tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
  const [inv] = lock ? await q.for("update") : await q;
  if (!inv) throw new LedgerError("VALIDATION", "The invoice to credit was not found.");
  if (inv.customerId !== customerId) throw new LedgerError("VALIDATION", "The invoice belongs to another customer.");
  if (inv.status !== "issued") {
    throw new LedgerError("VALIDATION", `${formatInvoiceNumber(inv.invoiceNumber)} is ${inv.status === "void" ? "void" : "not issued"}.`);
  }
  return inv;
}

/** Credit notes may go to inactive customers (crediting a lost customer is normal). */
async function validateDraft(tx: Tx, companyId: number, data: NormalizedCreditNote) {
  const customer = await assertCustomer(tx, companyId, data.customerId, { active: false });
  const invoice = data.invoiceId ? await assertLinkedInvoice(tx, companyId, data.customerId, data.invoiceId) : null;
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
  if (data.lines.some((l) => l.returnToStock) && !(await hasFeature(tx, companyId, "inventory"))) {
    throw new LedgerError("FEATURE_DISABLED", "Returning goods to stock needs the Inventory module.");
  }
  return {
    locationId: await resolveLocation(tx, companyId, data.locationId),
    currency: customer.currency,
    // A linked credit note follows its invoice's rate, whatever was typed.
    exchangeRate: invoice ? (customer.currency ? invoice.exchangeRate : null) : draftRate(customer.currency, data.exchangeRate, parseRate),
  };
}

async function replaceLines(tx: Tx, creditNoteId: number, lines: NormalizedCreditNote["lines"]) {
  await tx.delete(creditNoteLines).where(eq(creditNoteLines.creditNoteId, creditNoteId));
  await tx.insert(creditNoteLines).values(lines.map((l) => ({ creditNoteId, ...l })));
}

/**
 * What of each stocked item an invoice sold and what earlier credit notes
 * already returned: quantity and value (both positive).
 */
async function soldAndReturned(tx: Executor, invoiceId: number, excludeCreditNoteId?: number) {
  const sold = await tx
    .select({
      itemId: stockMoves.itemId,
      qty: sql<string>`-SUM(${stockMoves.quantity})`,
      value: sql<string>`-SUM(${stockMoves.value})`,
    })
    .from(stockMoves)
    .where(and(eq(stockMoves.invoiceId, invoiceId), eq(stockMoves.kind, "sale")))
    .groupBy(stockMoves.itemId);
  const returnedConds: SQL[] = [eq(creditNotes.invoiceId, invoiceId), eq(creditNotes.status, "issued")];
  if (excludeCreditNoteId) returnedConds.push(sql`${creditNotes.id} <> ${excludeCreditNoteId}`);
  const returned = await tx
    .select({
      itemId: stockMoves.itemId,
      qty: sql<string>`SUM(${stockMoves.quantity})`,
      value: sql<string>`SUM(${stockMoves.value})`,
    })
    .from(stockMoves)
    .innerJoin(creditNotes, eq(creditNotes.id, stockMoves.creditNoteId))
    .where(and(...returnedConds, eq(stockMoves.kind, "return")))
    .groupBy(stockMoves.itemId);
  const out = new Map<number, { soldQty: Decimal; soldValue: Decimal; returnedQty: Decimal; returnedValue: Decimal }>();
  for (const s of sold) {
    const r = returned.find((x) => x.itemId === s.itemId);
    out.set(s.itemId, {
      soldQty: money(s.qty),
      soldValue: money(s.value),
      returnedQty: money(r?.qty ?? 0),
      returnedValue: money(r?.value ?? 0),
    });
  }
  return out;
}

/**
 * Values the returned lines at the cost they left at on the invoice:
 * remaining value x qty / remaining qty, rounded half up; the last unit
 * returned takes whatever value is left (costOut, as for stock going out).
 */
async function costReturns(
  tx: Tx,
  companyId: number,
  company: { inventoryAccountId: number | null; cogsAccountId: number | null },
  invoiceId: number,
  creditNoteId: number,
  locationId: number | null,
  lines: Array<{ itemId: number | null; quantity: string; returnToStock: boolean; lineNo: number }>,
) {
  const returning = lines.filter((l) => l.returnToStock);
  if (returning.length === 0) return null;
  if (!(await hasFeature(tx, companyId, "inventory"))) {
    throw new LedgerError("FEATURE_DISABLED", "Returning goods to stock needs the Inventory module.");
  }
  if (!company.inventoryAccountId || !company.cogsAccountId) {
    throw new LedgerError("VALIDATION", "Finish Inventory settings (inventory and COGS accounts) first.");
  }
  if (!locationId) throw new LedgerError("VALIDATION", "Choose where the returned goods go back into stock.");
  await assertActiveLocation(tx, companyId, locationId);
  // Lock the items so averages and on-hand figures don't move under us.
  const itemRows = await tx
    .select()
    .from(items)
    .where(and(eq(items.companyId, companyId), inArray(items.id, returning.map((l) => l.itemId!))))
    .for("update");
  const history = await soldAndReturned(tx, invoiceId, creditNoteId);
  const lineErrors: Record<number, string> = {};
  const byItem = new Map<number, Decimal>();
  for (const l of returning) byItem.set(l.itemId!, (byItem.get(l.itemId!) ?? money(0)).plus(l.quantity));
  const moves: Array<{ itemId: number; locationId: number; quantity: Decimal; value: Decimal }> = [];
  for (const [itemId, qty] of byItem) {
    const item = itemRows.find((i) => i.id === itemId);
    const h = history.get(itemId);
    const firstLine = returning.find((l) => l.itemId === itemId)!.lineNo - 1;
    if (!item || !item.trackStock) {
      lineErrors[firstLine] = `${item?.name ?? "This item"} doesn't track stock`;
      continue;
    }
    if (!h) {
      lineErrors[firstLine] = `${item.name} was not sold from stock on this invoice`;
      continue;
    }
    const leftQty = h.soldQty.minus(h.returnedQty);
    const leftValue = h.soldValue.minus(h.returnedValue);
    if (qty.gt(leftQty)) {
      lineErrors[firstLine] = leftQty.gt(0)
        ? `Only ${formatQty(leftQty)} ${item.unit} of ${item.name} can still be returned`
        : `All the ${item.name} on this invoice has been returned already`;
      continue;
    }
    moves.push({ itemId, locationId, quantity: qty, value: costOut(leftQty, leftValue, qty) });
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError("VALIDATION", "Some returns can't be made.", { lineErrors });
  }
  const value = sum(moves.map((m) => m.value));
  return { moves, value, inventoryAccountId: company.inventoryAccountId, cogsAccountId: company.cogsAccountId };
}

/** Issues a draft inside an open transaction (also used for opening credit, see src/lib/opening). */
export async function issueCreditNoteWithinTx(tx: Tx, companyId: number, creditNoteId: number) {
  const company = await lockCompany(tx, companyId);
  const cn = await lockCreditNote(tx, companyId, creditNoteId);
  if (cn.status !== "draft") throw new LedgerError("IMMUTABLE", "This credit note has already been issued.");
  const customer = await assertCustomer(tx, companyId, cn.customerId, { active: false });
  const lines = await tx
    .select()
    .from(creditNoteLines)
    .where(eq(creditNoteLines.creditNoteId, creditNoteId))
    .orderBy(asc(creditNoteLines.lineNo));
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line before issuing.");
  if (cn.isOpening) {
    // Credit brought over from another system: against the opening balance account, no tax, no invoice.
    assertOpeningLines(company, lines.map((l) => ({ ...l, accountId: l.revenueAccountId })));
    if (cn.invoiceId || lines.some((l) => l.returnToStock)) {
      throw new LedgerError("VALIDATION", "An opening credit note is not linked to an invoice and returns no stock.");
    }
  } else {
    await assertRevenueAccounts(
      tx,
      companyId,
      lines.map((l) => l.revenueAccountId),
    );
    await assertTaxCodeRates(tx, companyId, lines);
  }
  const totals = invoiceTotals(lines);
  if (!totals.total.gt(0)) throw new LedgerError("VALIDATION", "A credit note total must be greater than zero.");
  if (!company.receivableAccountId) {
    throw new LedgerError("VALIDATION", "Choose an Accounts Receivable account in Invoice settings first.");
  }
  if (totals.taxTotal.gt(0) && !company.salesTaxAccountId) {
    throw new LedgerError("VALIDATION", "Choose a sales tax account in Invoice settings first.");
  }

  let invoice: Awaited<ReturnType<typeof assertLinkedInvoice>> | null = null;
  if (cn.invoiceId) {
    invoice = await assertLinkedInvoice(tx, companyId, cn.customerId, cn.invoiceId, true);
    const invLabel = formatInvoiceNumber(invoice.invoiceNumber);
    if (cn.issueDate < invoice.issueDate) {
      throw new LedgerError("VALIDATION", `A credit note can't be dated before the invoice it corrects (${invLabel}, ${invoice.issueDate}).`);
    }
    const [{ credited }] = await tx
      .select({ credited: sql<string>`COALESCE(SUM(${creditNotes.total}), 0)` })
      .from(creditNotes)
      .where(and(eq(creditNotes.invoiceId, invoice.id), eq(creditNotes.status, "issued")));
    const room = money(invoice.total).minus(credited);
    if (totals.total.gt(room)) {
      throw new LedgerError(
        "VALIDATION",
        room.gt(0)
          ? `Credit notes on ${invLabel} can't add up to more than its total: at most ${formatMoney(room)} more can be credited.`
          : `${invLabel} has been credited in full already.`,
      );
    }
  }

  const number = company.nextCreditNoteNumber;
  const label = formatCreditNoteNumber(number);
  if (!invoice && lines.some((l) => l.returnToStock)) {
    throw new LedgerError("VALIDATION", "Returns need the invoice the goods were sold on.");
  }
  const returns = invoice ? await costReturns(tx, companyId, company, invoice.id, cn.id, cn.locationId, lines) : null;

  const revenue = new Map<number, ReturnType<typeof money>>();
  for (const l of lines) revenue.set(l.revenueAccountId, (revenue.get(l.revenueAccountId) ?? money(0)).plus(l.amount));
  // The ledger is in base currency: converted at the invoice's rate when
  // linked, else at the credit note's own.
  const revenueAccounts = [...revenue.keys()];
  const booked = await bookDocument(tx, companyId, {
    currency: cn.currency,
    date: cn.issueDate,
    typedRate: invoice ? invoice.exchangeRate : cn.exchangeRate,
    total: totals.total,
    parts: [...revenue.values(), totals.taxTotal],
  });
  const baseTax = booked.baseParts[revenueAccounts.length];
  const entryLines = [
    ...revenueAccounts
      .map((accountId, i) => ({ accountId, amount: booked.baseParts[i] }))
      .filter(({ amount }) => amount.gt(0))
      .map(({ accountId, amount }) => ({ accountId, debit: toDbAmount(amount), memo: label })),
    ...(baseTax.gt(0)
      ? [{ accountId: company.salesTaxAccountId!, debit: toDbAmount(baseTax), memo: `Sales tax ${label}` }]
      : []),
    {
      accountId: company.receivableAccountId,
      credit: toDbAmount(booked.baseTotal),
      memo: customer.name.slice(0, 500),
      ...booked.openItem,
    },
    // Returned goods come back into Inventory at the cost they left at.
    ...(returns && returns.value.gt(0)
      ? [
          { accountId: returns.inventoryAccountId, debit: toDbAmount(returns.value), memo: `Returned goods ${label}` },
          { accountId: returns.cogsAccountId, credit: toDbAmount(returns.value), memo: `Cost of goods returned ${label}` },
        ]
      : []),
  ];
  const entry = await createEntry(
    tx,
    companyId,
    {
      date: cn.issueDate,
      description: `Credit note ${label}: ${customer.name}`.slice(0, 500),
      reference: (invoice ? `${label} / ${formatInvoiceNumber(invoice.invoiceNumber)}` : label).slice(0, 100),
      lines: entryLines,
    },
    { post: true, allowControl: Boolean(returns), fx: true },
  );
  if (returns) {
    await insertMoves(
      tx,
      companyId,
      cn.issueDate,
      returns.moves.map((m) => ({ ...m, kind: "return" as const, creditNoteId, journalEntryId: entry.id })),
    );
  }
  // A credit note takes sales and tax back: negative rows on the tax report.
  if (!cn.isOpening) {
    await recordDocumentTax(tx, companyId, {
      ref: { creditNoteId },
      side: "sale",
      sign: -1,
      date: cn.issueDate,
      journalEntryId: entry.id,
      taxAccountId: company.salesTaxAccountId,
      exchangeRate: booked.rate,
      baseTotal: booked.baseTotal,
      baseTax,
      lines,
    });
  }
  await tx
    .update(creditNotes)
    .set({
      status: "issued",
      creditNoteNumber: number,
      exchangeRate: booked.rate,
      baseTotal: toDbAmount(booked.baseTotal),
      journalEntryId: entry.id,
      issuedAt: new Date(),
      issuedBy: currentActor()?.userId ?? null,
    })
    .where(eq(creditNotes.id, creditNoteId));
  await tx
    .update(companies)
    .set({ nextCreditNoteNumber: number + 1 })
    .where(eq(companies.id, companyId));

  // Settle what is still owed on the corrected invoice; the rest is credit.
  let applied = money(0);
  if (invoice) {
    const [{ settled }] = await tx
      .select({ settled: invoiceSettledSql })
      .from(invoices)
      .where(eq(invoices.id, invoice.id));
    const balance = money(invoice.total).minus(settled);
    applied = balance.lt(totals.total) ? balance : totals.total;
    if (applied.gt(0)) {
      await allocateCreditWithinTx(
        tx,
        company,
        {
          type: "credit_note",
          id: creditNoteId,
          key: "",
          label,
          date: cn.issueDate,
          customerId: cn.customerId,
          customerName: customer.name,
          amount: toDbAmount(totals.total),
          unused: toDbAmount(totals.total),
          currency: cn.currency,
          baseAmount: toDbAmount(booked.baseTotal),
          unusedBase: toDbAmount(booked.baseTotal),
        },
        cn.issueDate,
        [{ invoiceId: invoice.id, amount: applied, row: 0 }],
      );
    }
  }
  await writeAudit(tx, {
    companyId,
    entityType: "credit_note",
    entityId: creditNoteId,
    action: "issue",
    details: {
      creditNoteNumber: number,
      total: toDbAmount(totals.total),
      invoice: invoice ? formatInvoiceNumber(invoice.invoiceNumber) : null,
      appliedToInvoice: toDbAmount(applied),
      returnedValue: returns ? toDbAmount(returns.value) : null,
      journalEntryId: entry.id,
      ...(booked.rate ? { currency: cn.currency, rate: booked.rate, baseTotal: toDbAmount(booked.baseTotal) } : {}),
    },
  });
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function createCreditNote(
  db: Executor,
  companyId: number,
  input: CreditNoteInput,
  opts: { issue?: boolean } = {},
): Promise<CreditNoteDetail> {
  const normalized = normalizeCreditNote(input);
  const id = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    // Inactive tax codes are allowed: a credit note corrects an invoice at the code it was issued with.
    const data = await applyTaxCodes(tx, companyId, normalized);
    const { locationId, currency, exchangeRate } = await validateDraft(tx, companyId, data);
    const [{ id }] = await tx
      .insert(creditNotes)
      .values({
        companyId,
        customerId: data.customerId,
        invoiceId: data.invoiceId,
        currency,
        exchangeRate,
        status: "draft",
        issueDate: data.issueDate,
        reference: data.reference,
        notes: data.notes,
        locationId,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await replaceLines(tx, id, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "credit_note",
      entityId: id,
      action: "create",
      details: { customerId: data.customerId, invoiceId: data.invoiceId, total: data.total, lines: data.lines.length },
    });
    if (opts.issue) await issueCreditNoteWithinTx(tx, companyId, id);
    return id;
  });
  return getCreditNote(db, companyId, id);
}

export async function updateCreditNoteDraft(
  db: Executor,
  companyId: number,
  creditNoteId: number,
  input: CreditNoteInput,
  opts: { issue?: boolean } = {},
): Promise<CreditNoteDetail> {
  const normalized = normalizeCreditNote(input);
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const cn = await lockCreditNote(tx, companyId, creditNoteId);
    if (cn.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Issued credit notes cannot be edited. Void the credit note instead.");
    }
    const data = await applyTaxCodes(tx, companyId, normalized);
    const { locationId, currency, exchangeRate } = await validateDraft(tx, companyId, data);
    await tx
      .update(creditNotes)
      .set({
        customerId: data.customerId,
        invoiceId: data.invoiceId,
        currency,
        exchangeRate,
        issueDate: data.issueDate,
        reference: data.reference,
        notes: data.notes,
        locationId,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
      })
      .where(eq(creditNotes.id, creditNoteId));
    await replaceLines(tx, creditNoteId, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "credit_note",
      entityId: creditNoteId,
      action: "update",
      details: { customerId: data.customerId, invoiceId: data.invoiceId, total: data.total, lines: data.lines.length },
    });
    if (opts.issue) await issueCreditNoteWithinTx(tx, companyId, creditNoteId);
  });
  return getCreditNote(db, companyId, creditNoteId);
}

export async function issueCreditNote(db: Executor, companyId: number, creditNoteId: number): Promise<CreditNoteDetail> {
  await runTx(db, (tx) => issueCreditNoteWithinTx(tx, companyId, creditNoteId));
  return getCreditNote(db, companyId, creditNoteId);
}

export async function deleteCreditNoteDraft(db: Executor, companyId: number, creditNoteId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const cn = await lockCreditNote(tx, companyId, creditNoteId);
    if (cn.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Issued credit notes cannot be deleted. Void the credit note instead.");
    }
    await tx.delete(creditNoteLines).where(eq(creditNoteLines.creditNoteId, creditNoteId));
    await tx.delete(creditNotes).where(eq(creditNotes.id, creditNoteId));
    await writeAudit(tx, {
      companyId,
      entityType: "credit_note",
      entityId: creditNoteId,
      action: "delete_draft",
      details: { customerId: cn.customerId, total: cn.total },
    });
  });
}

/**
 * Voids an issued credit note: posts the reversal, takes returned goods back
 * out at the value they came in at, and frees whatever it settled (those
 * invoices are owed again). Refused while it has refunds, or once returned
 * stock has moved.
 */
export async function voidCreditNote(
  db: Executor,
  companyId: number,
  creditNoteId: number,
  opts: { date: string },
): Promise<CreditNoteDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const cn = await lockCreditNote(tx, companyId, creditNoteId);
    if (cn.status === "draft") throw new LedgerError("VALIDATION", "Drafts are deleted, not voided.");
    if (cn.status === "void") throw new LedgerError("ALREADY_REVERSED", "This credit note is already void.");
    if (opts.date < cn.issueDate) throw new LedgerError("VALIDATION", "The void date cannot be before the credit note's date.");
    const [refund] = await tx
      .select({ n: customerRefunds.refundNumber })
      .from(customerRefunds)
      .where(and(eq(customerRefunds.creditNoteId, creditNoteId), eq(customerRefunds.status, "posted")))
      .limit(1);
    if (refund) {
      throw new LedgerError(
        "VALIDATION",
        `Refund ${formatRefundNumber(refund.n)} paid out part of this credit. Void the refund first, then void the credit note.`,
      );
    }
    const returned = await tx
      .select()
      .from(stockMoves)
      .where(and(eq(stockMoves.creditNoteId, creditNoteId), eq(stockMoves.kind, "return")));
    if (returned.length) {
      if (!(await hasFeature(tx, companyId, "inventory"))) {
        throw new LedgerError("FEATURE_DISABLED", "This credit note returned stock. Turn Inventory back on to void it.");
      }
      await assertUntouchedSince(
        tx,
        returned,
        (name) =>
          `${name} has moved since it was returned (sold, adjusted, transferred or received). Correct it with a stock adjustment instead.`,
      );
    }
    const label = formatCreditNoteNumber(cn.creditNoteNumber);
    const reversal = await reverseEntry(tx, companyId, cn.journalEntryId!, {
      date: opts.date,
      description: `Void of credit note ${label}`,
      fromDocument: true,
    });
    await reverseDocumentTax(tx, companyId, {
      ref: { creditNoteId },
      entryId: cn.journalEntryId!,
      reversalEntryId: reversal.id,
      date: opts.date,
    });
    // Credit applied at another rate posted its own exchange difference: undo those too.
    const applied = await tx
      .select({ fxEntryId: creditNoteAllocations.fxEntryId })
      .from(creditNoteAllocations)
      .where(eq(creditNoteAllocations.creditNoteId, creditNoteId));
    for (const fxEntryId of new Set(applied.map((a) => a.fxEntryId))) {
      if (!fxEntryId) continue;
      await reverseEntry(tx, companyId, fxEntryId, {
        date: opts.date,
        description: `Void of credit note ${label}: exchange difference`,
        fromDocument: true,
      });
    }
    await insertMoves(
      tx,
      companyId,
      opts.date,
      returned.map((m) => ({
        itemId: m.itemId,
        locationId: m.locationId,
        quantity: money(m.quantity).neg(),
        value: money(m.value).neg(),
        kind: "return_void" as const,
        creditNoteId,
        journalEntryId: reversal.id,
      })),
    );
    await tx
      .update(creditNotes)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(creditNotes.id, creditNoteId));
    await writeAudit(tx, {
      companyId,
      entityType: "credit_note",
      entityId: creditNoteId,
      action: "void",
      details: { creditNoteNumber: cn.creditNoteNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getCreditNote(db, companyId, creditNoteId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/**
 * A draft prefilled from an issued invoice: its lines, ship-from location as
 * the return location. Stocked lines show how much can still be returned.
 */
export async function creditNoteFromInvoice(db: Executor, companyId: number, invoiceId: number) {
  const [inv] = await db
    .select()
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.id, invoiceId)));
  if (!inv || inv.status !== "issued") throw new LedgerError("NOT_FOUND", "Only issued invoices can be credited.");
  const lines = await db
    .select()
    .from(invoiceLines)
    .where(eq(invoiceLines.invoiceId, invoiceId))
    .orderBy(asc(invoiceLines.lineNo));
  const history = await soldAndReturned(db, invoiceId);
  const [{ credited }] = await db
    .select({ credited: sql<string>`COALESCE(SUM(${creditNotes.total}), 0)` })
    .from(creditNotes)
    .where(and(eq(creditNotes.invoiceId, invoiceId), eq(creditNotes.status, "issued")));
  return {
    invoice: {
      id: inv.id,
      label: formatInvoiceNumber(inv.invoiceNumber),
      issueDate: inv.issueDate,
      total: inv.total,
      /** The invoice's currency (null = base) and booked rate: a credit note on it follows both. */
      currency: inv.currency,
      exchangeRate: inv.exchangeRate,
    },
    /** How much more can be credited on this invoice. */
    room: toDbAmount(money(inv.total).minus(credited)),
    input: {
      customerId: inv.customerId,
      invoiceId: inv.id,
      locationId: inv.locationId,
      lines: lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRate: l.taxRate,
        taxCodeId: l.taxCodeId,
        revenueAccountId: l.revenueAccountId,
        itemId: l.itemId,
        returnToStock: false,
      })),
    },
    /** Quantity of each stocked item still returnable. */
    returnable: Object.fromEntries(
      [...history].map(([itemId, h]) => [itemId, toDbAmount(h.soldQty.minus(h.returnedQty))]),
    ) as Record<number, string>,
  };
}

export interface CreditNoteDetail {
  id: number;
  creditNoteNumber: number | null;
  label: string;
  status: CreditNoteStatus;
  /** Credit brought over from another system (no tax, posted against the opening balance account). */
  isOpening: boolean;
  issueDate: string;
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
  customer: { id: number; name: string; email: string | null; address: string | null; taxId: string | null; isActive: boolean };
  invoice: { id: number; label: string } | null;
  location: { id: number; name: string } | null;
  journalEntry: { id: number; entryNumber: number | null } | null;
  voidEntry: { id: number; entryNumber: number | null } | null;
  /** Value of goods returned to stock, when any. */
  returnedValue: string | null;
  /** Applied to invoices, refunded, and left as credit (issued only). */
  applied: string;
  refunded: string;
  unused: string;
  allocations: Array<{ invoiceId: number; label: string; amount: string; appliedDate: string }>;
  refunds: Array<{ id: number; label: string; refundDate: string; status: string; amount: string }>;
  createdBy: string | null;
  issuedBy: string | null;
  voidedBy: string | null;
  lines: Array<{
    id: number;
    lineNo: number;
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxCodeId: number | null;
    taxCode: string | null;
    amount: string;
    taxAmount: string;
    revenueAccountId: number;
    accountCode: string;
    accountName: string;
    itemId: number | null;
    itemName: string | null;
    sku: string | null;
    returnToStock: boolean;
  }>;
}

export async function getCreditNote(db: Executor, companyId: number, creditNoteId: number): Promise<CreditNoteDetail> {
  const [cn] = await db
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.id, creditNoteId)));
  if (!cn) throw new LedgerError("NOT_FOUND", `Credit note ${creditNoteId} not found.`);
  const [customer] = await db.select().from(customers).where(eq(customers.id, cn.customerId));
  const lines = await db
    .select({
      id: creditNoteLines.id,
      lineNo: creditNoteLines.lineNo,
      description: creditNoteLines.description,
      quantity: creditNoteLines.quantity,
      unitPrice: creditNoteLines.unitPrice,
      taxRate: creditNoteLines.taxRate,
      taxCodeId: creditNoteLines.taxCodeId,
      taxCode: taxCodes.code,
      amount: creditNoteLines.amount,
      taxAmount: creditNoteLines.taxAmount,
      revenueAccountId: creditNoteLines.revenueAccountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      itemId: creditNoteLines.itemId,
      itemName: items.name,
      sku: items.sku,
      returnToStock: creditNoteLines.returnToStock,
    })
    .from(creditNoteLines)
    .innerJoin(accounts, eq(accounts.id, creditNoteLines.revenueAccountId))
    .leftJoin(items, eq(items.id, creditNoteLines.itemId))
    .leftJoin(taxCodes, eq(taxCodes.id, creditNoteLines.taxCodeId))
    .where(eq(creditNoteLines.creditNoteId, creditNoteId))
    .orderBy(asc(creditNoteLines.lineNo));
  const [invoice] = cn.invoiceId
    ? await db.select({ id: invoices.id, n: invoices.invoiceNumber }).from(invoices).where(eq(invoices.id, cn.invoiceId))
    : [];
  const [location] = cn.locationId
    ? await db.select({ id: locations.id, name: locations.name }).from(locations).where(eq(locations.id, cn.locationId))
    : [];
  const entryIds = [cn.journalEntryId, cn.voidEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(inArray(journalEntries.id, entryIds))
    : [];
  const userIds = [cn.createdBy, cn.issuedBy, cn.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const [ret] = await db
    .select({ n: sql<string>`COUNT(*)`, value: sql<string>`COALESCE(SUM(${stockMoves.value}), 0)` })
    .from(stockMoves)
    .where(and(eq(stockMoves.creditNoteId, creditNoteId), eq(stockMoves.kind, "return")));
  const allocations = await db
    .select({
      invoiceId: creditNoteAllocations.invoiceId,
      n: invoices.invoiceNumber,
      amount: creditNoteAllocations.amount,
      appliedDate: creditNoteAllocations.appliedDate,
    })
    .from(creditNoteAllocations)
    .innerJoin(invoices, eq(invoices.id, creditNoteAllocations.invoiceId))
    .where(eq(creditNoteAllocations.creditNoteId, creditNoteId))
    .orderBy(asc(creditNoteAllocations.appliedDate), asc(creditNoteAllocations.id));
  const refunds = await db
    .select({
      id: customerRefunds.id,
      n: customerRefunds.refundNumber,
      refundDate: customerRefunds.refundDate,
      status: customerRefunds.status,
      amount: customerRefunds.amount,
    })
    .from(customerRefunds)
    .where(eq(customerRefunds.creditNoteId, creditNoteId))
    .orderBy(asc(customerRefunds.refundDate), asc(customerRefunds.id));
  const applied = sum(allocations.map((a) => money(a.amount)));
  const refunded = sum(refunds.filter((r) => r.status === "posted").map((r) => money(r.amount)));
  const person = (id: number | null) => people.find((p) => p.id === id)?.name ?? null;
  const entry = (id: number | null) => entries.find((e) => e.id === id) ?? null;
  return {
    id: cn.id,
    creditNoteNumber: cn.creditNoteNumber,
    label: formatCreditNoteNumber(cn.creditNoteNumber),
    status: cn.status,
    isOpening: cn.isOpening,
    issueDate: cn.issueDate,
    reference: cn.reference,
    notes: cn.notes,
    subtotal: cn.subtotal,
    taxTotal: cn.taxTotal,
    total: cn.total,
    currency: cn.currency,
    exchangeRate: cn.exchangeRate,
    baseTotal: cn.baseTotal,
    issuedAt: cn.issuedAt,
    voidedAt: cn.voidedAt,
    customer: {
      id: customer.id,
      name: customer.name,
      email: customer.email,
      address: customer.address,
      taxId: customer.taxId,
      isActive: customer.isActive,
    },
    invoice: invoice ? { id: invoice.id, label: formatInvoiceNumber(invoice.n) } : null,
    location: location ?? null,
    journalEntry: entry(cn.journalEntryId),
    voidEntry: entry(cn.voidEntryId),
    returnedValue: Number(ret.n) > 0 ? toDbAmount(money(ret.value)) : null,
    applied: toDbAmount(applied),
    refunded: toDbAmount(refunded),
    unused: cn.status === "issued" ? toDbAmount(money(cn.total).minus(applied).minus(refunded)) : "0.0000",
    allocations: allocations.map((a) => ({
      invoiceId: a.invoiceId,
      label: formatInvoiceNumber(a.n),
      amount: a.amount,
      appliedDate: a.appliedDate,
    })),
    refunds: refunds.map((r) => ({ id: r.id, label: formatRefundNumber(r.n), refundDate: r.refundDate, status: r.status, amount: r.amount })),
    createdBy: person(cn.createdBy),
    issuedBy: person(cn.issuedBy),
    voidedBy: person(cn.voidedBy),
    lines,
  };
}

export type CreditNoteFilter = CreditNoteStatus | "unused" | "all";

export interface CreditNoteListOptions extends Omit<ListWindow, "limit" | "offset"> {
  filter?: CreditNoteFilter;
  search?: string;
  customerId?: number;
  invoiceId?: number;
}

function listCreditNotesConds(companyId: number, opts: CreditNoteListOptions): SQL[] {
  const conds: SQL[] = [eq(creditNotes.companyId, companyId)];
  const filter = opts.filter ?? "all";
  if (filter === "unused") conds.push(eq(creditNotes.status, "issued"), sql`${creditNoteUnusedSql} > 0`);
  else if (filter !== "all") conds.push(eq(creditNotes.status, filter));
  if (opts.customerId) conds.push(eq(creditNotes.customerId, opts.customerId));
  if (opts.invoiceId) conds.push(eq(creditNotes.invoiceId, opts.invoiceId));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const number = parseCreditNoteNumber(search);
    conds.push(
      or(
        like(customers.name, pattern),
        like(creditNotes.reference, pattern),
        ...(number !== null ? [eq(creditNotes.creditNoteNumber, number)] : []),
      )!,
    );
  }
  conds.push(...dateWithin(creditNotes.issueDate, opts));
  return conds;
}

/** How many rows listCreditNotes would return with no limit. */
export async function countCreditNotes(db: Executor, companyId: number, opts: CreditNoteListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(creditNotes)
    .innerJoin(customers, eq(customers.id, creditNotes.customerId))
    .leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
    .where(and(...listCreditNotesConds(companyId, opts)));
  return Number(row.n);
}

export async function listCreditNotes(
  db: Executor,
  companyId: number,
  opts: CreditNoteListOptions & ListWindow = {},
) {
  const conds = listCreditNotesConds(companyId, opts);
  const rows = await db
    .select({
      id: creditNotes.id,
      creditNoteNumber: creditNotes.creditNoteNumber,
      status: creditNotes.status,
      issueDate: creditNotes.issueDate,
      reference: creditNotes.reference,
      total: creditNotes.total,
      currency: creditNotes.currency,
      exchangeRate: creditNotes.exchangeRate,
      baseTotal: creditNotes.baseTotal,
      unused: creditNoteUnusedSql,
      customerId: creditNotes.customerId,
      customerName: customers.name,
      invoiceId: creditNotes.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
    })
    .from(creditNotes)
    .innerJoin(customers, eq(customers.id, creditNotes.customerId))
    .leftJoin(invoices, eq(invoices.id, creditNotes.invoiceId))
    .where(and(...conds))
    .orderBy(desc(creditNotes.issueDate), desc(creditNotes.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({
    ...r,
    label: formatCreditNoteNumber(r.creditNoteNumber),
    invoiceLabel: r.invoiceId ? formatInvoiceNumber(r.invoiceNumber) : null,
    unused: r.status === "issued" ? toDbAmount(money(r.unused)) : "0.0000",
  }));
}
export type CreditNoteSummary = Awaited<ReturnType<typeof listCreditNotes>>[number];

/** The credit note a journal entry was posted for (on issue or void), if any. */
export async function findCreditNoteForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: creditNotes.id, creditNoteNumber: creditNotes.creditNoteNumber, status: creditNotes.status })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.companyId, companyId),
        or(eq(creditNotes.journalEntryId, entryId), eq(creditNotes.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatCreditNoteNumber(row.creditNoteNumber) } : null;
}
