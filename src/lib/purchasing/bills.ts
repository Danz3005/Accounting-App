import { and, asc, desc, eq, inArray, like, ne, or, sql, type SQL } from "drizzle-orm";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  billLines,
  bills,
  companies,
  items,
  journalEntries,
  stockReceiptLines,
  stockReceipts,
  supplierCredits,
  suppliers,
  taxCodes,
  users,
  type BillStatus,
  type Company,
  type StockReceipt,
  type Supplier,
} from "@/db/schema";
import { addDays, isIsoDate } from "@/lib/dates";
import { invoiceTotals, lineAmounts, parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, toDbAmount } from "@/lib/money";
import { parseRate } from "@/lib/currency/convert";
import { bookDocument, draftRate } from "@/lib/currency/posting";
import { assertOpeningLines } from "@/lib/opening/rules";
import { applyTaxCodes, assertTaxCodeRates } from "@/lib/tax/codes";
import { recordDocumentTax, reverseDocumentTax } from "@/lib/tax/transactions";
import { billPaidBaseSql, billPaidSql } from "./settled";

// Supplier bills: what the company owes its suppliers.
//
// A draft is freely editable and touches no ledger. Posting assigns the next
// gapless bill number and posts Dr each line's account / Dr sales tax (tax on
// purchases is reclaimed) / Cr Accounts Payable. Posted bills are immutable
// and corrected by voiding (a reversing entry) or by a supplier credit note; a
// bill with posted payments or credit notes can't be voided. A stock receipt posted on Accounts Payable gets a posted
// bill sharing its journal entry: that bill has no lines of its own and is
// voided only by voiding the receipt. What a bill has been paid is derived
// from allocations of posted supplier payments and credit notes (settled.ts);
// bills never change for it.
// A bill is in its supplier's currency: the ledger takes it at the bill's
// rate, and the bill keeps that rate and its base value for good.

/** BILL-0001 */
export function formatBillNumber(n: number | null | undefined): string {
  return n ? `BILL-${String(n).padStart(4, "0")}` : "Draft";
}

/** SCN-0001: a supplier credit note. */
export function formatSupplierCreditNumber(n: number | null | undefined): string {
  return n ? `SCN-${String(n).padStart(4, "0")}` : "Draft";
}

/** Accepts "BILL-0012", "bill12" or "12". */
export function parseBillNumber(text: string): number | null {
  const m = /^(?:bill-?)?0*(\d{1,9})$/i.exec(text.trim());
  return m ? Number(m[1]) : null;
}

export { billPaidBaseSql, billPaidSql } from "./settled";

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

export const billLineInput = z.object({
  description: z.string().trim().max(500).nullish(),
  accountId: z.coerce.number().int().nonnegative().nullish(),
  quantity: z.union([z.string(), z.number()]).nullish(),
  unitPrice: z.union([z.string(), z.number()]).nullish(),
  taxRate: z.union([z.string(), z.number()]).nullish(),
  /** The tax code; its rate replaces any typed rate. */
  taxCodeId: z.coerce.number().int().nonnegative().nullish(),
});

const billInput = z.object({
  supplierId: z.coerce.number({ message: "Choose a supplier" }).int().positive("Choose a supplier"),
  billDate: z.string().refine(isIsoDate, "Enter a valid bill date"),
  /** Blank: the bill date plus the supplier's payment terms. */
  dueDate: z
    .string()
    .nullish()
    .refine((v) => !v || isIsoDate(v), "Enter a valid due date"),
  supplierReference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  /** Foreign-currency suppliers: the rate to book at; blank takes the rate table's when posted. */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  lines: z.array(billLineInput).max(200, "A bill can have at most 200 lines"),
});

export type BillInput = z.input<typeof billInput>;
export type BillLineInput = z.input<typeof billLineInput>;

export interface NormalizedBillLine {
  lineNo: number;
  description: string;
  accountId: number;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxCodeId: number | null;
  amount: string;
  taxAmount: string;
}

const isBlankLine = (l: BillLineInput) =>
  !l.description?.trim() && !String(l.quantity ?? "").trim() && !String(l.unitPrice ?? "").trim();

/**
 * Validates a bill and computes its lines with the invoice arithmetic
 * (amount = qty x price, tax = amount x rate, each rounded half up to cents).
 * Blank lines are dropped.
 */
export function normalizeBill(input: BillInput) {
  const parsed = billInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  if (d.dueDate && d.dueDate < d.billDate) throw new LedgerError("VALIDATION", "The due date cannot be before the bill date.");
  const { lines, totals } = normalizeBillLines(d.lines);
  return {
    supplierId: d.supplierId,
    billDate: d.billDate,
    dueDate: d.dueDate || null,
    supplierReference: d.supplierReference || null,
    notes: d.notes || null,
    exchangeRate: d.exchangeRate ?? null,
    lines,
    subtotal: toDbAmount(totals.subtotal),
    taxTotal: toDbAmount(totals.taxTotal),
    total: toDbAmount(totals.total),
  };
}
type NormalizedBill = ReturnType<typeof normalizeBill>;

/** The lines of a bill or supplier credit note, validated and computed. Blank lines are dropped. */
export function normalizeBillLines<L extends z.output<typeof billLineInput>>(
  input: L[],
  opts: { /** Lines whose account the server fills in (stock returned on a supplier credit note). */ accountOptional?: (line: L) => boolean } = {},
) {
  const lineErrors: Record<number, string> = {};
  const lines: NormalizedBillLine[] = [];
  /** The input row each kept line came from. */
  const rows: number[] = [];
  input.forEach((l, i) => {
    if (isBlankLine(l)) return;
    const description = l.description?.trim() ?? "";
    const quantity = String(l.quantity ?? "").trim() === "" ? money(1) : parseQuantityLike(l.quantity);
    const unitPrice = parseQuantityLike(l.unitPrice);
    const taxRate = String(l.taxRate ?? "").trim() === "" ? money(0) : parseQuantityLike(l.taxRate);
    let error: string | undefined;
    if (!description) error = "Enter a description";
    else if (!quantity || quantity.lte(0)) error = "Quantity must be a positive number (up to 4 decimals)";
    else if (!unitPrice) error = "Price must be a number of zero or more (up to 4 decimals)";
    else if (!taxRate || taxRate.gt(100)) error = "Tax rate must be between 0 and 100%";
    else if (!l.accountId && !opts.accountOptional?.(l)) error = "Choose an account";
    if (error) {
      lineErrors[i] = error;
      return;
    }
    const { amount, taxAmount } = lineAmounts(quantity!, unitPrice!, taxRate!);
    lines.push({
      lineNo: lines.length + 1,
      description,
      accountId: l.accountId || 0,
      quantity: toDbAmount(quantity!),
      unitPrice: toDbAmount(unitPrice!),
      taxRate: toDbAmount(taxRate!),
      taxCodeId: l.taxCodeId || null,
      amount: toDbAmount(amount),
      taxAmount: toDbAmount(taxAmount),
    });
    rows.push(i);
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line.");
  return { lines, totals: invoiceTotals(lines), rows };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function lockBill(tx: Tx, companyId: number, billId: number) {
  const [row] = await tx
    .select()
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Bill ${billId} not found.`);
  return row;
}

export async function assertSupplier(tx: Tx, companyId: number, supplierId: number, opts: { active: boolean }) {
  const [s] = await tx
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, supplierId)));
  if (!s) throw new LedgerError("VALIDATION", "Choose a supplier.");
  if (opts.active && !s.isActive) throw new LedgerError("VALIDATION", `${s.name} is inactive.`);
  return s;
}

/**
 * A bill line can be debited to any active, postable account except control
 * accounts (stock comes in through receipts), Accounts Payable, Accounts
 * Receivable and the sales tax account (tax goes in the tax column), and
 * never to income or equity. Supplier credit note lines follow the same rule.
 */
export async function assertLineAccounts(
  tx: Tx,
  companyId: number,
  company: Company,
  accountIds: number[],
  doc: { line: string; plural: string } = { line: "bill line", plural: "Bills" },
) {
  const ids = [...new Set(accountIds)];
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, ids)));
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = byId.get(id);
    if (!a) throw new LedgerError("ACCOUNT_INVALID", `Account ${id} does not exist in this company.`);
    const name = `${a.code} ${a.name}`;
    if (!a.isPostable) throw new LedgerError("ACCOUNT_INVALID", `${name} is a header account.`);
    if (!a.isActive) throw new LedgerError("ACCOUNT_INVALID", `${name} is inactive.`);
    if (a.isControl) {
      throw new LedgerError("ACCOUNT_INVALID", `${name} is a control account. Stock is bought with a stock receipt.`);
    }
    if (a.type === "income" || a.type === "equity") {
      throw new LedgerError("ACCOUNT_INVALID", `${name} is an ${a.type} account. ${doc.plural} go to expense or asset accounts.`);
    }
    if (id === company.payableAccountId || id === company.receivableAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", `${name} can't be used on a ${doc.line}.`);
    }
    if (id === company.salesTaxAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", `${name} is the sales tax account. Enter tax as a rate on the line instead.`);
    }
  }
}

/** The supplier's invoice number may appear only once per supplier among bills that aren't void. */
async function assertUniqueReference(
  tx: Tx,
  companyId: number,
  supplierId: number,
  reference: string | null,
  exceptBillId: number | null,
) {
  if (!reference) return;
  const [dup] = await tx
    .select({ id: bills.id, billNumber: bills.billNumber })
    .from(bills)
    .where(
      and(
        eq(bills.companyId, companyId),
        eq(bills.supplierId, supplierId),
        eq(bills.supplierReference, reference),
        ne(bills.status, "void"),
        ...(exceptBillId ? [ne(bills.id, exceptBillId)] : []),
      ),
    )
    .limit(1);
  if (dup) {
    throw new LedgerError(
      "VALIDATION",
      `This supplier's invoice ${reference} is already entered (${dup.billNumber ? formatBillNumber(dup.billNumber) : "a draft bill"}).`,
    );
  }
}

async function replaceLines(tx: Tx, billId: number, lines: NormalizedBillLine[]) {
  await tx.delete(billLines).where(eq(billLines.billId, billId));
  await tx.insert(billLines).values(lines.map((l) => ({ billId, ...l })));
}

async function validateDraft(tx: Tx, companyId: number, company: Company, data: NormalizedBill, billId: number | null) {
  const supplier = await assertSupplier(tx, companyId, data.supplierId, { active: true });
  await assertLineAccounts(
    tx,
    companyId,
    company,
    data.lines.map((l) => l.accountId),
  );
  await assertUniqueReference(tx, companyId, data.supplierId, data.supplierReference, billId);
  const dueDate = data.dueDate ?? addDays(data.billDate, supplier.paymentTermsDays);
  return { supplier, dueDate, currency: supplier.currency, exchangeRate: draftRate(supplier.currency, data.exchangeRate, parseRate) };
}

/**
 * Posts a draft inside an open transaction: assigns the next gapless bill
 * number and posts the entry. Any failure (closed period, bad account) rolls
 * the whole transaction back, number included.
 */
/** Posts a draft inside an open transaction (also used for opening bills, see src/lib/opening). */
export async function postBillWithinTx(tx: Tx, companyId: number, billId: number) {
  const company = await lockCompany(tx, companyId);
  const bill = await lockBill(tx, companyId, billId);
  if (bill.status !== "draft") throw new LedgerError("IMMUTABLE", "This bill has already been posted.");
  const supplier = await assertSupplier(tx, companyId, bill.supplierId, { active: true });
  const lines = await tx.select().from(billLines).where(eq(billLines.billId, billId)).orderBy(asc(billLines.lineNo));
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line before posting.");
  if (bill.isOpening) {
    // A balance brought over from another system: against the opening balance account, no tax.
    assertOpeningLines(company, lines);
  } else {
    await assertLineAccounts(
      tx,
      companyId,
      company,
      lines.map((l) => l.accountId),
    );
    await assertTaxCodeRates(tx, companyId, lines, { requireActive: true });
  }
  await assertUniqueReference(tx, companyId, bill.supplierId, bill.supplierReference, billId);
  const totals = invoiceTotals(lines);
  if (!totals.total.gt(0)) throw new LedgerError("VALIDATION", "A bill total must be greater than zero.");
  if (!company.payableAccountId) {
    throw new LedgerError("VALIDATION", "Choose an Accounts Payable account in Bill settings first.");
  }
  if (totals.taxTotal.gt(0) && !company.salesTaxAccountId) {
    throw new LedgerError("VALIDATION", "Choose a sales tax account in Invoice settings first: tax on bills is reclaimed there.");
  }

  const billNumber = company.nextBillNumber;
  const label = formatBillNumber(billNumber);
  // One debit per account, in the order the accounts first appear.
  const byAccount = new Map<number, ReturnType<typeof money>>();
  for (const l of lines) byAccount.set(l.accountId, (byAccount.get(l.accountId) ?? money(0)).plus(l.amount));
  const memo = (bill.supplierReference ? `${supplier.name} ${bill.supplierReference}` : supplier.name).slice(0, 500);
  // The ledger is in base currency: a foreign bill is converted at its rate.
  const lineAccounts = [...byAccount.keys()];
  const booked = await bookDocument(tx, companyId, {
    currency: bill.currency,
    date: bill.billDate,
    typedRate: bill.exchangeRate,
    total: totals.total,
    parts: [...byAccount.values(), totals.taxTotal],
  });
  const baseTax = booked.baseParts[lineAccounts.length];
  const entry = await createEntry(
    tx,
    companyId,
    {
      date: bill.billDate,
      description: `Bill ${label}: ${supplier.name}`.slice(0, 500),
      reference: (bill.supplierReference ? `${label} / ${bill.supplierReference}` : label).slice(0, 100),
      lines: [
        ...lineAccounts
          .map((accountId, i) => ({ accountId, amount: booked.baseParts[i] }))
          .filter(({ amount }) => amount.gt(0))
          .map(({ accountId, amount }) => ({ accountId, debit: toDbAmount(amount), memo })),
        ...(baseTax.gt(0)
          ? [{ accountId: company.salesTaxAccountId!, debit: toDbAmount(baseTax), memo: `Tax on ${label}` }]
          : []),
        { accountId: company.payableAccountId, credit: toDbAmount(booked.baseTotal), memo: label, ...booked.openItem },
      ],
    },
    { post: true, fx: true },
  );
  // Tax on a bill is reclaimed: it is the purchases side of the tax report.
  if (!bill.isOpening) {
    await recordDocumentTax(tx, companyId, {
      ref: { billId },
      side: "purchase",
      sign: 1,
      date: bill.billDate,
      journalEntryId: entry.id,
      taxAccountId: company.salesTaxAccountId,
      exchangeRate: booked.rate,
      baseTotal: booked.baseTotal,
      baseTax,
      lines,
    });
  }
  await tx
    .update(bills)
    .set({
      status: "posted",
      billNumber,
      subtotal: toDbAmount(totals.subtotal),
      taxTotal: toDbAmount(totals.taxTotal),
      total: toDbAmount(totals.total),
      exchangeRate: booked.rate,
      baseTotal: toDbAmount(booked.baseTotal),
      journalEntryId: entry.id,
      postedAt: new Date(),
      postedBy: currentActor()?.userId ?? null,
    })
    .where(eq(bills.id, billId));
  await tx
    .update(companies)
    .set({ nextBillNumber: billNumber + 1 })
    .where(eq(companies.id, companyId));
  await writeAudit(tx, {
    companyId,
    entityType: "bill",
    entityId: billId,
    action: "post",
    details: {
      billNumber,
      total: toDbAmount(totals.total),
      journalEntryId: entry.id,
      ...(booked.rate ? { currency: bill.currency, rate: booked.rate, baseTotal: toDbAmount(booked.baseTotal) } : {}),
    },
  });
}

/**
 * A bill can only be voided while nothing settles or corrects it: no posted
 * payment or credit applied to it, and no posted supplier credit note on it.
 */
async function assertNotSettled(tx: Executor, bill: { id: number }, what: string, then: string) {
  const [credit] = await tx
    .select({ n: supplierCredits.creditNumber })
    .from(supplierCredits)
    .where(and(eq(supplierCredits.billId, bill.id), eq(supplierCredits.status, "posted")))
    .limit(1);
  if (credit) {
    throw new LedgerError(
      "VALIDATION",
      `Credit note ${formatSupplierCreditNumber(credit.n)} corrects ${what}. Void the credit note first, ${then}.`,
    );
  }
  const [{ paid }] = await tx.select({ paid: billPaidSql }).from(bills).where(eq(bills.id, bill.id));
  if (money(paid).gt(0)) {
    throw new LedgerError(
      "VALIDATION",
      `${formatMoney(paid)} has been paid or credited on ${what}. Void its payments and credit notes first, ${then}.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Saves a new bill as a draft, or posts it straight away with post: true. */
export async function createBill(
  db: Executor,
  companyId: number,
  input: BillInput,
  opts: { post?: boolean } = {},
): Promise<BillDetail> {
  const normalized = normalizeBill(input);
  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const data = await applyTaxCodes(tx, companyId, normalized, { requireActive: true });
    const { dueDate, currency, exchangeRate } = await validateDraft(tx, companyId, company, data, null);
    const [{ id }] = await tx
      .insert(bills)
      .values({
        companyId,
        status: "draft",
        supplierId: data.supplierId,
        currency,
        exchangeRate,
        billDate: data.billDate,
        dueDate,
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
      entityType: "bill",
      entityId: id,
      action: "create",
      details: { supplierId: data.supplierId, total: data.total, lines: data.lines.length },
    });
    if (opts.post) await postBillWithinTx(tx, companyId, id);
    return id;
  });
  return getBill(db, companyId, id);
}

/** Replaces a draft's header and lines. Posted bills cannot be edited. */
export async function updateBillDraft(
  db: Executor,
  companyId: number,
  billId: number,
  input: BillInput,
  opts: { post?: boolean } = {},
): Promise<BillDetail> {
  const normalized = normalizeBill(input);
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const bill = await lockBill(tx, companyId, billId);
    if (bill.status !== "draft") throw new LedgerError("IMMUTABLE", "Posted bills cannot be edited. Void the bill instead.");
    const data = await applyTaxCodes(tx, companyId, normalized, { requireActive: true });
    const { dueDate, currency, exchangeRate } = await validateDraft(tx, companyId, company, data, billId);
    await tx
      .update(bills)
      .set({
        supplierId: data.supplierId,
        currency,
        exchangeRate,
        billDate: data.billDate,
        dueDate,
        supplierReference: data.supplierReference,
        notes: data.notes,
        subtotal: data.subtotal,
        taxTotal: data.taxTotal,
        total: data.total,
      })
      .where(eq(bills.id, billId));
    await replaceLines(tx, billId, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "bill",
      entityId: billId,
      action: "update",
      details: { supplierId: data.supplierId, total: data.total, lines: data.lines.length },
    });
    if (opts.post) await postBillWithinTx(tx, companyId, billId);
  });
  return getBill(db, companyId, billId);
}

export async function postBill(db: Executor, companyId: number, billId: number): Promise<BillDetail> {
  await runTx(db, (tx) => postBillWithinTx(tx, companyId, billId));
  return getBill(db, companyId, billId);
}

/** Drafts can be discarded. Posted bills are kept forever and voided instead. */
export async function deleteBillDraft(db: Executor, companyId: number, billId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const bill = await lockBill(tx, companyId, billId);
    if (bill.status !== "draft") throw new LedgerError("IMMUTABLE", "Posted bills cannot be deleted. Void the bill instead.");
    await tx.delete(billLines).where(eq(billLines.billId, billId));
    await tx.delete(bills).where(eq(bills.id, billId));
    await writeAudit(tx, {
      companyId,
      entityType: "bill",
      entityId: billId,
      action: "delete_draft",
      details: { supplierId: bill.supplierId, total: bill.total },
    });
  });
}

/** Voids a posted bill by reversing its entry on the given date. Not for receipt bills or bills with payments or credit notes. */
export async function voidBill(db: Executor, companyId: number, billId: number, opts: { date: string }): Promise<BillDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const bill = await lockBill(tx, companyId, billId);
    if (bill.status === "draft") throw new LedgerError("VALIDATION", "Drafts are deleted, not voided.");
    if (bill.status === "void") throw new LedgerError("ALREADY_REVERSED", "This bill is already void.");
    if (bill.receiptId) {
      const [r] = await tx
        .select({ n: stockReceipts.receiptNumber })
        .from(stockReceipts)
        .where(eq(stockReceipts.id, bill.receiptId));
      throw new LedgerError(
        "IMMUTABLE",
        `This bill came from stock receipt RCV-${String(r?.n ?? 0).padStart(4, "0")}. Void the receipt instead.`,
      );
    }
    if (opts.date < bill.billDate) throw new LedgerError("VALIDATION", "The void date cannot be before the bill date.");
    await assertNotSettled(tx, bill, "this bill", "then void the bill");
    const label = formatBillNumber(bill.billNumber);
    const reversal = await reverseEntry(tx, companyId, bill.journalEntryId!, {
      date: opts.date,
      description: `Void of bill ${label}`,
      fromDocument: true,
    });
    await reverseDocumentTax(tx, companyId, {
      ref: { billId },
      entryId: bill.journalEntryId!,
      reversalEntryId: reversal.id,
      date: opts.date,
    });
    await tx
      .update(bills)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date() })
      .where(eq(bills.id, billId));
    await writeAudit(tx, {
      companyId,
      entityType: "bill",
      entityId: billId,
      action: "void",
      details: { billNumber: bill.billNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getBill(db, companyId, billId);
}

// ---------------------------------------------------------------------------
// Bills that come from stock receipts (called by src/lib/inventory/receipts.ts)
// ---------------------------------------------------------------------------

/**
 * Inside the receipt's posting transaction (company locked, receipt already
 * marked posted): a receipt credited to Accounts Payable becomes a posted
 * bill sharing its journal entry. Returns the bill id, or null for a receipt
 * paid from cash or bank.
 */
export async function createBillForReceipt(
  tx: Tx,
  companyId: number,
  company: Company,
  receipt: StockReceipt,
  supplier: Supplier,
): Promise<number | null> {
  if (!company.payableAccountId || receipt.creditAccountId !== company.payableAccountId) return null;
  const billNumber = company.nextBillNumber;
  const [{ id }] = await tx
    .insert(bills)
    .values({
      companyId,
      billNumber,
      status: "posted",
      supplierId: supplier.id,
      billDate: receipt.receiptDate,
      dueDate: addDays(receipt.receiptDate, supplier.paymentTermsDays),
      supplierReference: receipt.reference,
      subtotal: receipt.total,
      taxTotal: "0.0000",
      total: receipt.total,
      // The receipt's currency, rate and base value (what its entry credited to payables).
      currency: receipt.currency,
      exchangeRate: receipt.exchangeRate,
      baseTotal: receipt.baseTotal,
      receiptId: receipt.id,
      journalEntryId: receipt.journalEntryId,
      postedAt: new Date(),
      createdBy: currentActor()?.userId ?? null,
      postedBy: currentActor()?.userId ?? null,
    })
    .$returningId();
  await tx
    .update(companies)
    .set({ nextBillNumber: billNumber + 1 })
    .where(eq(companies.id, companyId));
  company.nextBillNumber = billNumber + 1;
  await writeAudit(tx, {
    companyId,
    entityType: "bill",
    entityId: id,
    action: "post",
    details: { billNumber, total: receipt.total, receiptId: receipt.id, journalEntryId: receipt.journalEntryId },
  });
  return id;
}

/** Before voiding a receipt: its bill (if any) must have no payments or credit notes. Returns the bill to void. */
export async function receiptBillForVoid(tx: Tx, receiptId: number) {
  const [bill] = await tx.select().from(bills).where(eq(bills.receiptId, receiptId)).for("update");
  if (!bill || bill.status !== "posted") return null;
  await assertNotSettled(tx, bill, `bill ${formatBillNumber(bill.billNumber)} for this receipt`, "then void the receipt");
  return bill;
}

/** Voids a receipt's bill with the receipt's reversal (same transaction, before the receipt is marked void). */
export async function voidReceiptBill(tx: Tx, companyId: number, billId: number, reversalId: number, date: string) {
  await tx
    .update(bills)
    .set({ status: "void", voidEntryId: reversalId, voidedAt: new Date() })
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)));
  await writeAudit(tx, {
    companyId,
    entityType: "bill",
    entityId: billId,
    action: "void",
    details: { date, voidEntryId: reversalId, byReceipt: true },
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getBill(db: Executor, companyId: number, billId: number) {
  const [r] = await db
    .select({ bill: bills, supplier: suppliers, paid: billPaidSql })
    .from(bills)
    .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
    .where(and(eq(bills.companyId, companyId), eq(bills.id, billId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Bill ${billId} not found.`);
  const b = r.bill;
  const lines = await db
    .select({
      id: billLines.id,
      lineNo: billLines.lineNo,
      description: billLines.description,
      accountId: billLines.accountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      quantity: billLines.quantity,
      unitPrice: billLines.unitPrice,
      taxRate: billLines.taxRate,
      taxCodeId: billLines.taxCodeId,
      taxCode: taxCodes.code,
      amount: billLines.amount,
      taxAmount: billLines.taxAmount,
    })
    .from(billLines)
    .innerJoin(accounts, eq(accounts.id, billLines.accountId))
    .leftJoin(taxCodes, eq(taxCodes.id, billLines.taxCodeId))
    .where(eq(billLines.billId, billId))
    .orderBy(asc(billLines.lineNo));
  // A receipt bill shows the receipt's items instead of lines of its own.
  const [receipt] = b.receiptId
    ? await db
        .select({ id: stockReceipts.id, receiptNumber: stockReceipts.receiptNumber, status: stockReceipts.status })
        .from(stockReceipts)
        .where(eq(stockReceipts.id, b.receiptId))
    : [];
  const receiptLines = b.receiptId
    ? await db
        .select({
          lineNo: stockReceiptLines.lineNo,
          itemId: stockReceiptLines.itemId,
          itemName: items.name,
          sku: items.sku,
          unit: items.unit,
          quantity: stockReceiptLines.quantity,
          unitCost: stockReceiptLines.unitCost,
          amount: stockReceiptLines.amount,
        })
        .from(stockReceiptLines)
        .innerJoin(items, eq(items.id, stockReceiptLines.itemId))
        .where(eq(stockReceiptLines.receiptId, b.receiptId))
        .orderBy(asc(stockReceiptLines.lineNo))
    : [];
  const entryIds = [b.journalEntryId, b.voidEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(and(eq(journalEntries.companyId, companyId), inArray(journalEntries.id, entryIds)))
    : [];
  const userIds = [b.createdBy, b.postedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const paid = money(r.paid);
  return {
    ...b,
    label: formatBillNumber(b.billNumber),
    supplier: {
      id: r.supplier.id,
      name: r.supplier.name,
      email: r.supplier.email,
      isActive: r.supplier.isActive,
      currency: r.supplier.currency,
    },
    lines,
    receipt: receipt ? { ...receipt, label: `RCV-${String(receipt.receiptNumber ?? 0).padStart(4, "0")}` } : null,
    receiptLines,
    amountPaid: toDbAmount(paid),
    balanceDue: b.status === "posted" ? toDbAmount(money(b.total).minus(paid)) : "0.0000",
    journalEntry: entries.find((e) => e.id === b.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === b.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === b.createdBy)?.name ?? null,
    postedByName: people.find((p) => p.id === b.postedBy)?.name ?? null,
  };
}
export type BillDetail = Awaited<ReturnType<typeof getBill>>;

export type BillFilter = BillStatus | "unpaid" | "paid" | "overdue" | "all";

export interface BillSummary {
  id: number;
  billNumber: number | null;
  label: string;
  status: BillStatus;
  billDate: string;
  dueDate: string;
  supplierReference: string | null;
  total: string;
  /** The bill's currency (null = base), the rate it was booked at and its base value. */
  currency: string | null;
  exchangeRate: string | null;
  baseTotal: string;
  supplierId: number;
  supplierName: string;
  receiptId: number | null;
  paid: string;
  balance: string;
  overdue: boolean;
}

export interface BillListOptions extends Omit<ListWindow, "limit" | "offset"> {
  filter?: BillFilter;
  search?: string;
  supplierId?: number;
  today: string;
  /** Due on or after / on or before (YYYY-MM-DD): the `due` filter, see parseDueWindow. */
  dueFrom?: string;
  dueTo?: string;
}

/** The longest `due` window the bill list accepts, in days. */
const MAX_DUE_DAYS = 366;

/**
 * The bill list's `due` filter: "0-7" is due from today to 7 days from today,
 * "8-30" from 8 to 30 days from today (the dashboard's "Bills due soon").
 * Null for anything else.
 */
export function parseDueWindow(value: unknown, today: string): { key: string; from: string; to: string } | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,3})-(\d{1,3})$/.exec(value);
  if (!m) return null;
  const [fromDays, toDays] = [Number(m[1]), Number(m[2])];
  if (fromDays > toDays || toDays > MAX_DUE_DAYS) return null;
  return { key: value, from: addDays(today, fromDays), to: addDays(today, toDays) };
}

function listBillsConds(companyId: number, opts: BillListOptions): SQL[] {
  const conds: SQL[] = [eq(bills.companyId, companyId)];
  const filter = opts.filter ?? "all";
  const owing = sql`${bills.total} > ${billPaidSql}`;
  if (filter === "overdue") conds.push(eq(bills.status, "posted"), sql`${bills.dueDate} < ${opts.today}`, owing);
  else if (filter === "unpaid") conds.push(eq(bills.status, "posted"), owing);
  else if (filter === "paid") conds.push(eq(bills.status, "posted"), sql`${bills.total} <= ${billPaidSql}`);
  else if (filter !== "all") conds.push(eq(bills.status, filter));
  if (opts.supplierId) conds.push(eq(bills.supplierId, opts.supplierId));
  if (opts.dueFrom && isIsoDate(opts.dueFrom)) conds.push(sql`${bills.dueDate} >= ${opts.dueFrom}`);
  if (opts.dueTo && isIsoDate(opts.dueTo)) conds.push(sql`${bills.dueDate} <= ${opts.dueTo}`);
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const number = parseBillNumber(search);
    conds.push(
      or(
        like(suppliers.name, pattern),
        like(bills.supplierReference, pattern),
        ...(number !== null ? [eq(bills.billNumber, number)] : []),
      )!,
    );
  }
  conds.push(...dateWithin(bills.billDate, opts));
  return conds;
}

/** How many rows listBills would return with no limit. */
export async function countBills(db: Executor, companyId: number, opts: BillListOptions): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(bills)
    .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
    .where(and(...listBillsConds(companyId, opts)));
  return Number(row.n);
}

/** Bills, newest first. Search matches bill number, supplier and the supplier's reference. */
export async function listBills(
  db: Executor,
  companyId: number,
  opts: BillListOptions & ListWindow,
): Promise<BillSummary[]> {
  const conds = listBillsConds(companyId, opts);
  const rows = await db
    .select({
      id: bills.id,
      billNumber: bills.billNumber,
      status: bills.status,
      billDate: bills.billDate,
      dueDate: bills.dueDate,
      supplierReference: bills.supplierReference,
      total: bills.total,
      currency: bills.currency,
      exchangeRate: bills.exchangeRate,
      baseTotal: bills.baseTotal,
      supplierId: bills.supplierId,
      supplierName: suppliers.name,
      receiptId: bills.receiptId,
      paid: billPaidSql,
    })
    .from(bills)
    .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
    .where(and(...conds))
    .orderBy(desc(bills.billDate), desc(bills.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => {
    const balance = r.status === "posted" ? money(r.total).minus(r.paid) : money(0);
    return {
      ...r,
      label: formatBillNumber(r.billNumber),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(balance),
      overdue: balance.gt(0) && r.dueDate < opts.today,
    };
  });
}

export interface BillStats {
  drafts: number;
  /** What the drafts add up to. Only base-currency drafts: a foreign one has no base value until it is posted. */
  draftsTotal: string;
  outstandingCount: number;
  outstanding: string;
  overdueCount: number;
  overdue: string;
}

/** What the company still owes suppliers: posted bills minus payments applied to them. */
export async function billStats(
  db: Executor,
  companyId: number,
  today: string,
  opts: { supplierId?: number } = {},
): Promise<BillStats> {
  const [row] = await db
    .select({
      drafts: sql<string>`COALESCE(SUM(${bills.status} = 'draft'), 0)`,
      draftsTotal: sql<string>`COALESCE(SUM(CASE WHEN ${bills.status} = 'draft' AND ${bills.currency} IS NULL THEN ${bills.total} END), 0)`,
      outstandingCount: sql<string>`COALESCE(SUM(${bills.status} = 'posted' AND ${bills.total} > ${billPaidSql}), 0)`,
      // Amounts are in base currency (foreign bills at their booked value), so currencies can be added up.
      outstanding: sql<string>`COALESCE(SUM(CASE WHEN ${bills.status} = 'posted' THEN ${bills.baseTotal} - ${billPaidBaseSql} END), 0)`,
      overdueCount: sql<string>`COALESCE(SUM(${bills.status} = 'posted' AND ${bills.total} > ${billPaidSql} AND ${bills.dueDate} < ${today}), 0)`,
      overdue: sql<string>`COALESCE(SUM(CASE WHEN ${bills.status} = 'posted' AND ${bills.dueDate} < ${today} THEN ${bills.baseTotal} - ${billPaidBaseSql} END), 0)`,
    })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), ...(opts.supplierId ? [eq(bills.supplierId, opts.supplierId)] : [])));
  return {
    drafts: Number(row.drafts),
    draftsTotal: toDbAmount(money(row.draftsTotal)),
    outstandingCount: Number(row.outstandingCount),
    outstanding: toDbAmount(money(row.outstanding)),
    overdueCount: Number(row.overdueCount),
    overdue: toDbAmount(money(row.overdue)),
  };
}

/** The bill a journal entry was posted for (on posting or void), if any. Receipt bills share the receipt's entry. */
export async function findBillForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: bills.id, billNumber: bills.billNumber, status: bills.status })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), or(eq(bills.journalEntryId, entryId), eq(bills.voidEntryId, entryId))));
  return row ? { ...row, label: formatBillNumber(row.billNumber) } : null;
}

/** The bill created for a stock receipt, if any. */
export async function findBillForReceipt(db: Executor, companyId: number, receiptId: number) {
  const [row] = await db
    .select({ id: bills.id, billNumber: bills.billNumber, status: bills.status })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.receiptId, receiptId)));
  return row ? { ...row, label: formatBillNumber(row.billNumber) } : null;
}

/**
 * The lines of the given bills with what the CSV import reads (codes, not
 * ids), for the lines export. Void and opening bills are left out (one would
 * come back as a live draft, the other belongs in the opening import), and
 * so are receipt bills, which have no lines. Keyed by bill, lines in order.
 */
export async function billLinesForExport(db: Executor, companyId: number, billIds: number[]) {
  const out = new Map<number, Array<{ notes: string | null; description: string; quantity: string; unitPrice: string; account: string; taxCode: string | null; taxRate: string }>>();
  for (let i = 0; i < billIds.length; i += 1000) {
    const rows = await db
      .select({
        billId: billLines.billId,
        notes: bills.notes,
        description: billLines.description,
        quantity: billLines.quantity,
        unitPrice: billLines.unitPrice,
        account: accounts.code,
        taxCode: taxCodes.code,
        taxRate: billLines.taxRate,
      })
      .from(billLines)
      .innerJoin(bills, eq(bills.id, billLines.billId))
      .innerJoin(accounts, eq(accounts.id, billLines.accountId))
      .leftJoin(taxCodes, eq(taxCodes.id, billLines.taxCodeId))
      .where(and(eq(bills.companyId, companyId), inArray(bills.id, billIds.slice(i, i + 1000)), ne(bills.status, "void"), eq(bills.isOpening, false)))
      .orderBy(asc(billLines.billId), asc(billLines.lineNo));
    for (const r of rows) {
      const list = out.get(r.billId) ?? [];
      list.push(r);
      out.set(r.billId, list);
    }
  }
  return out;
}
