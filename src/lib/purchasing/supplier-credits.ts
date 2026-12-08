import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  billLines,
  bills,
  companies,
  journalEntries,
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
import { isIsoDate } from "@/lib/dates";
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
// Lines go to accounts, as on a bill. Stock is not returned here: goods sent
// back to a supplier leave stock with a stock adjustment.

const LINE_DOC = { line: "supplier credit note line", plural: "Supplier credit notes" };

/** Accepts "SCN-0012", "scn12" or "12". */
export function parseSupplierCreditNumber(text: string): number | null {
  const m = /^(?:scn-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

const creditInput = z.object({
  supplierId: z.coerce.number({ message: "Choose a supplier" }).int().positive("Choose a supplier"),
  /** The bill this corrects, if any. */
  billId: z.coerce.number().int().nonnegative().nullish(),
  creditDate: z.string().refine(isIsoDate, "Enter a valid credit note date"),
  /** The supplier's own credit note number. */
  supplierReference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  /** Foreign-currency suppliers, without a bill: the rate to book at; blank takes the rate table's when posted. */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  lines: z.array(billLineInput).max(200, "A credit note can have at most 200 lines"),
});
export type SupplierCreditInput = z.input<typeof creditInput>;

/** Validates a supplier credit note and computes its lines with the invoice arithmetic. Blank lines are dropped. */
export function normalizeSupplierCredit(input: SupplierCreditInput) {
  const parsed = creditInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const { lines, totals } = normalizeBillLines(d.lines);
  return {
    supplierId: d.supplierId,
    billId: d.billId || null,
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
  await assertLineAccounts(
    tx,
    companyId,
    company,
    data.lines.map((l) => l.accountId),
    LINE_DOC,
  );
  return {
    currency: supplier.currency,
    // A linked credit note follows its bill's rate, whatever was typed.
    exchangeRate: bill ? (supplier.currency ? bill.exchangeRate : null) : draftRate(supplier.currency, data.exchangeRate, parseRate),
  };
}

async function replaceLines(tx: Tx, creditId: number, lines: NormalizedBillLine[]) {
  await tx.delete(supplierCreditLines).where(eq(supplierCreditLines.creditId, creditId));
  await tx.insert(supplierCreditLines).values(lines.map((l) => ({ creditId, ...l })));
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
  if (sc.isOpening) {
    // Credit brought over from another system: against the opening balance account, no tax, no bill.
    assertOpeningLines(company, lines);
    if (sc.billId) throw new LedgerError("VALIDATION", "An opening supplier credit is not linked to a bill.");
  } else {
    await assertLineAccounts(
      tx,
      companyId,
      company,
      lines.map((l) => l.accountId),
      LINE_DOC,
    );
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

  const number = company.nextSupplierCreditNumber;
  const label = formatSupplierCreditNumber(number);
  // One credit per account, in the order the accounts first appear.
  const byAccount = new Map<number, ReturnType<typeof money>>();
  for (const l of lines) byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? money(0)).plus(l.amount));
  const memo = (sc.supplierReference ? `${supplier.name} ${sc.supplierReference}` : supplier.name).slice(0, 500);
  // The ledger is in base currency: converted at the bill's rate when linked,
  // else at the credit note's own.
  const lineAccounts = [...byAccount.keys()];
  const booked = await bookDocument(tx, companyId, {
    currency: sc.currency,
    date: sc.creditDate,
    typedRate: bill ? bill.exchangeRate : sc.exchangeRate,
    total: totals.total,
    parts: [...byAccount.values(), totals.taxTotal],
  });
  const baseTax = booked.baseParts[lineAccounts.length];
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
        ...(baseTax.gt(0)
          ? [{ accountId: company.salesTaxAccountId!, credit: toDbAmount(baseTax), memo: `Tax on ${label}` }]
          : []),
      ],
    },
    { post: true, fx: true },
  );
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
    const { currency, exchangeRate } = await validateDraft(tx, companyId, company, data);
    const [{ id }] = await tx
      .insert(supplierCredits)
      .values({
        companyId,
        status: "draft",
        supplierId: data.supplierId,
        billId: data.billId,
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
    await replaceLines(tx, id, data.lines);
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
    const { currency, exchangeRate } = await validateDraft(tx, companyId, company, data);
    await tx
      .update(supplierCredits)
      .set({
        supplierId: data.supplierId,
        billId: data.billId,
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
    await replaceLines(tx, creditId, data.lines);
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
    const label = formatSupplierCreditNumber(sc.creditNumber);
    const reversal = await reverseEntry(tx, companyId, sc.journalEntryId!, {
      date: opts.date,
      description: `Void of supplier credit note ${label}`,
      fromDocument: true,
    });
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

/** A draft prefilled from a posted bill: its lines and how much more can be credited on it. */
export async function supplierCreditFromBill(db: Executor, companyId: number, billId: number) {
  const [bill] = await db
    .select()
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)));
  if (!bill || bill.status !== "posted") throw new LedgerError("NOT_FOUND", "Only posted bills can be credited.");
  const lines = await db.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.lineNo));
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
      /** The bill's currency (null = base) and booked rate: a credit note on it follows both. */
      currency: bill.currency,
      exchangeRate: bill.exchangeRate,
      /** A bill from a stock receipt has no lines of its own to copy. */
      fromReceipt: bill.receiptId !== null,
    },
    /** How much more can be credited on this bill. */
    room: toDbAmount(money(bill.total).minus(credited)),
    input: {
      supplierId: bill.supplierId,
      billId: bill.id,
      lines: lines.map((l) => ({
        description: l.description,
        accountId: l.accountId,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        taxRate: l.taxRate,
        taxCodeId: l.taxCodeId,
      })),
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
    })
    .from(supplierCreditLines)
    .innerJoin(accounts, eq(accounts.id, supplierCreditLines.accountId))
    .leftJoin(taxCodes, eq(taxCodes.id, supplierCreditLines.taxCodeId))
    .where(eq(supplierCreditLines.creditId, creditId))
    .orderBy(asc(supplierCreditLines.lineNo));
  const [bill] = c.billId
    ? await db.select({ id: bills.id, n: bills.billNumber, total: bills.total }).from(bills).where(eq(bills.id, c.billId))
    : [];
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

/** Supplier credit notes, newest first. Search matches the number, the supplier and the supplier's reference. */
export async function listSupplierCredits(
  db: Executor,
  companyId: number,
  opts: { filter?: SupplierCreditFilter; search?: string; supplierId?: number; billId?: number; limit?: number } = {},
) {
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
    .limit(opts.limit ?? 500);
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
