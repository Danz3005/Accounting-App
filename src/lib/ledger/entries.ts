import { and, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { countAll, dateWithin, likePattern, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  bills,
  creditNoteAllocations,
  creditNotes,
  customerPayments,
  customerRefunds,
  depreciationRuns,
  fxRevaluations,
  supplierCreditAllocations,
  supplierCredits,
  supplierPaymentAllocations,
  supplierPayments,
  supplierRefunds,
  invoices,
  journalEntries,
  journalLines,
  openingBalances,
  paymentAllocations,
  stockAdjustments,
  stockReceipts,
  users,
  type EntryStatus,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { money, parseAmount, sum, toDbAmount } from "@/lib/money";
import { currentActor, writeAudit } from "./audit";
import { LedgerError } from "./errors";
import { findPeriodForDate } from "./periods";
import { runTx } from "./tx";

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

const lineInput = z.object({
  accountId: z.coerce.number().int().positive("Choose an account"),
  debit: z.string().nullish(),
  credit: z.string().nullish(),
  memo: z.string().trim().max(500).nullish(),
  /** Foreign-currency lines only: the currency and the amount in it (see journal_lines). */
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullish(),
  foreignAmount: z.string().nullish(),
});

const entryInput = z.object({
  date: z.string().refine(isIsoDate, "Enter a valid date"),
  description: z.string().trim().min(1, "Description is required").max(500),
  reference: z.string().trim().max(100).nullish(),
  lines: z.array(lineInput),
});

export type EntryInput = z.input<typeof entryInput>;
export type EntryLineInput = z.input<typeof lineInput>;

export interface NormalizedLine {
  lineNo: number;
  accountId: number;
  debit: string;
  credit: string;
  memo: string | null;
  currency: string | null;
  foreignAmount: string | null;
}

export interface NormalizedEntry {
  date: string;
  description: string;
  reference: string | null;
  lines: NormalizedLine[];
  totalDebit: string;
  totalCredit: string;
  balanced: boolean;
}

/**
 * Validates and normalizes an entry. Every line must be a positive debit or
 * a positive credit. With requireBalanced (posting), the entry also needs at
 * least two lines and equal totals. Drafts may be incomplete.
 */
export function normalizeEntry(input: EntryInput, opts: { requireBalanced: boolean }): NormalizedEntry {
  const parsed = entryInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LedgerError("VALIDATION", issue.message, { path: issue.path });
  }
  const data = parsed.data;
  const lineErrors: Record<number, string> = {};
  const lines: NormalizedLine[] = data.lines.map((l, i) => {
    let debit = "0.0000";
    let credit = "0.0000";
    try {
      debit = parseAmount(l.debit);
      credit = parseAmount(l.credit);
    } catch {
      lineErrors[i] = "Amounts must be positive numbers with up to 4 decimals";
    }
    const d = money(debit);
    const c = money(credit);
    if (!lineErrors[i]) {
      if (d.gt(0) && c.gt(0)) lineErrors[i] = "A line can have a debit or a credit, not both";
      else if (d.isZero() && c.isZero()) lineErrors[i] = "Enter a debit or a credit amount";
    }
    // A foreign amount typed without a currency takes its account's currency when saved (fillLineCurrencies).
    const currency = l.currency || null;
    let foreignAmount: string | null = null;
    if (currency || String(l.foreignAmount ?? "").trim() !== "") {
      try {
        foreignAmount = parseAmount(l.foreignAmount);
      } catch {
        lineErrors[i] ??= `Enter the amount in ${currency ?? "the account's currency"} as a number with up to 4 decimals`;
      }
    }
    return { lineNo: i + 1, accountId: l.accountId, debit, credit, memo: l.memo || null, currency, foreignAmount };
  });

  if (Object.keys(lineErrors).length > 0) {
    throw new LedgerError("VALIDATION", "Some lines are invalid.", { lineErrors });
  }
  if (lines.length === 0) throw new LedgerError("VALIDATION", "Add at least one line.");

  const totalDebit = sum(lines.map((l) => l.debit));
  const totalCredit = sum(lines.map((l) => l.credit));
  const balanced = totalDebit.eq(totalCredit) && lines.length >= 2;

  if (opts.requireBalanced) {
    if (lines.length < 2) throw new LedgerError("VALIDATION", "A journal entry needs at least two lines.");
    if (!totalDebit.eq(totalCredit)) {
      throw new LedgerError(
        "UNBALANCED",
        `Debits (${totalDebit.toFixed(2)}) and credits (${totalCredit.toFixed(2)}) must be equal.`,
        { totalDebit: toDbAmount(totalDebit), totalCredit: toDbAmount(totalCredit) },
      );
    }
  }

  return {
    date: data.date,
    description: data.description,
    reference: data.reference || null,
    lines,
    totalDebit: toDbAmount(totalDebit),
    totalCredit: toDbAmount(totalCredit),
    balanced,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Every entry mutation locks the company row first. This serializes ledger
 * writes per company, keeps entry numbers gapless and rules out deadlocks.
 */
export async function lockCompany(tx: Tx, companyId: number) {
  const [company] = await tx.select().from(companies).where(eq(companies.id, companyId)).for("update");
  if (!company) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  return company;
}

async function lockEntry(tx: Tx, companyId: number, entryId: number) {
  const [entry] = await tx
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.companyId, companyId), eq(journalEntries.id, entryId)))
    .for("update");
  if (!entry) throw new LedgerError("NOT_FOUND", `Journal entry ${entryId} not found.`);
  return entry;
}

/** Lines may only use active, postable accounts of this company. */
async function assertAccountsUsable(tx: Tx, companyId: number, accountIds: number[]) {
  const ids = [...new Set(accountIds)];
  const rows = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, ids)));
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const id of ids) {
    const a = byId.get(id);
    if (!a) throw new LedgerError("ACCOUNT_INVALID", `Account ${id} does not exist in this company.`);
    if (!a.isPostable) {
      throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is a header account and cannot be posted to.`);
    }
    if (!a.isActive) throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is inactive.`);
  }
}

/**
 * Control accounts (e.g. Inventory) are fed only by their documents
 * (receipts, invoices, adjustments), never by manual journal entries.
 */
async function assertNoControlAccounts(tx: Tx, companyId: number, accountIds: number[]) {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return;
  const [control] = await tx
    .select({ code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, ids), eq(accounts.isControl, true)));
  if (control) {
    throw new LedgerError(
      "ACCOUNT_INVALID",
      `${control.code} ${control.name} is a control account kept by the inventory module. Use stock receipts, adjustments or invoices instead of a manual journal entry.`,
    );
  }
}

async function insertLines(tx: Tx, entryId: number, lines: NormalizedLine[]) {
  await tx.insert(journalLines).values(
    lines.map((l) => ({
      entryId,
      lineNo: l.lineNo,
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      memo: l.memo,
      currency: l.currency,
      foreignAmount: l.foreignAmount,
    })),
  );
}

/**
 * Lines typed by hand carry a foreign amount but no currency: it is the
 * currency of the line's account. A foreign amount on a base-currency
 * account is dropped (a stale field after the account was changed).
 */
async function fillLineCurrencies(tx: Tx, companyId: number, lines: NormalizedLine[]) {
  const pending = lines.filter((l) => !l.currency && l.foreignAmount !== null);
  if (pending.length === 0) return;
  const rows = await tx
    .select({ id: accounts.id, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), inArray(accounts.id, pending.map((l) => l.accountId))));
  for (const l of pending) {
    const currency = rows.find((a) => a.id === l.accountId)?.currency ?? null;
    if (currency) l.currency = currency;
    else l.foreignAmount = null;
  }
}

/**
 * Foreign amounts on lines.
 * - A line on an account kept in a foreign currency (a foreign bank account)
 *   carries the amount in that currency.
 * - Any other line with a currency is the receivable or payable line of a
 *   foreign document, so only documents (`fx`) may write one.
 * - A zero foreign amount is a base-only adjustment (revaluation, exchange
 *   difference): documents only.
 */
async function assertLineCurrencies(
  tx: Tx,
  company: { id: number; receivableAccountId: number | null; payableAccountId: number | null },
  lines: Array<{ accountId: number; currency: string | null; foreignAmount: string | null }>,
  opts: { fx?: boolean },
) {
  const ids = [...new Set(lines.map((l) => l.accountId))];
  if (ids.length === 0) return;
  const rows = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.companyId, company.id), inArray(accounts.id, ids)));
  const byId = new Map(rows.map((a) => [a.id, a]));
  for (const l of lines) {
    const a = byId.get(l.accountId);
    if (!a) continue;
    if (a.currency) {
      if (l.currency !== a.currency) {
        throw new LedgerError("VALIDATION", `${a.code} ${a.name} is kept in ${a.currency}: enter the amount in ${a.currency} on its line.`);
      }
      if (!opts.fx && !money(l.foreignAmount ?? 0).gt(0)) {
        throw new LedgerError("VALIDATION", `Enter the amount in ${a.currency} on the ${a.code} ${a.name} line.`);
      }
    } else if (l.currency) {
      const openItems = a.id === company.receivableAccountId || a.id === company.payableAccountId;
      if (!opts.fx || !openItems) {
        throw new LedgerError("VALIDATION", `${a.code} ${a.name} is kept in the base currency: its line can't carry an amount in ${l.currency}.`);
      }
    }
  }
}

/**
 * Posts a draft inside an open transaction. Re-checks every rule against
 * what is stored, assigns the next gapless entry number, and records it.
 * The database triggers check the same rules again on the status change.
 */
async function postWithinTx(
  tx: Tx,
  companyId: number,
  entryId: number,
  opts: { allowControl?: boolean; fx?: boolean } = {},
) {
  const company = await lockCompany(tx, companyId);
  const entry = await lockEntry(tx, companyId, entryId);
  if (entry.status !== "draft") throw new LedgerError("IMMUTABLE", "This entry is already posted.");

  const lines = await tx.select().from(journalLines).where(eq(journalLines.entryId, entryId));
  if (lines.length < 2) throw new LedgerError("VALIDATION", "A journal entry needs at least two lines.");
  const totalDebit = sum(lines.map((l) => l.debit));
  const totalCredit = sum(lines.map((l) => l.credit));
  if (!totalDebit.eq(totalCredit)) {
    throw new LedgerError(
      "UNBALANCED",
      `Debits (${totalDebit.toFixed(2)}) and credits (${totalCredit.toFixed(2)}) must be equal.`,
    );
  }
  await assertAccountsUsable(
    tx,
    companyId,
    lines.map((l) => l.accountId),
  );
  if (!opts.allowControl) {
    await assertNoControlAccounts(
      tx,
      companyId,
      lines.map((l) => l.accountId),
    );
  }
  await assertLineCurrencies(tx, company, lines, opts);

  // The company lock taken above also blocks closing a period until we commit.
  const period = await findPeriodForDate(tx, companyId, entry.entryDate);
  if (!period) {
    throw new LedgerError("PERIOD_CLOSED", `No fiscal period covers ${entry.entryDate}. Create one first.`);
  }
  if (period.status !== "open") {
    throw new LedgerError("PERIOD_CLOSED", `The period ${period.name} is closed.`);
  }

  const entryNumber = company.nextEntryNumber;
  await tx
    .update(journalEntries)
    .set({ status: "posted", entryNumber, postedAt: new Date(), postedBy: currentActor()?.userId ?? null })
    .where(eq(journalEntries.id, entryId));
  await tx
    .update(companies)
    .set({ nextEntryNumber: entryNumber + 1 })
    .where(eq(companies.id, companyId));
  await writeAudit(tx, {
    companyId,
    entityType: "journal_entry",
    entityId: entryId,
    action: "post",
    details: { entryNumber, total: toDbAmount(totalDebit) },
  });
  return entryNumber;
}

/** Names the document (invoice, credit note, receipt, payment...) that posted an entry, if any. */
export async function documentOwningEntry(db: Executor, companyId: number, entryId: number): Promise<string | null> {
  const pad = (n: number | null) => String(n ?? 0).padStart(4, "0");
  const [invoice] = await db
    .select({ n: invoices.invoiceNumber })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), or(eq(invoices.journalEntryId, entryId), eq(invoices.voidEntryId, entryId))));
  if (invoice) return `invoice INV-${pad(invoice.n)}`;
  const [receipt] = await db
    .select({ n: stockReceipts.receiptNumber })
    .from(stockReceipts)
    .where(
      and(
        eq(stockReceipts.companyId, companyId),
        or(eq(stockReceipts.journalEntryId, entryId), eq(stockReceipts.voidEntryId, entryId)),
      ),
    );
  if (receipt) return `stock receipt RCV-${pad(receipt.n)}`;
  const [adjustment] = await db
    .select({ n: stockAdjustments.adjustmentNumber })
    .from(stockAdjustments)
    .where(and(eq(stockAdjustments.companyId, companyId), eq(stockAdjustments.journalEntryId, entryId)));
  if (adjustment) return `stock adjustment ADJ-${pad(adjustment.n)}`;
  const [payment] = await db
    .select({ n: customerPayments.paymentNumber })
    .from(customerPayments)
    .where(
      and(
        eq(customerPayments.companyId, companyId),
        or(eq(customerPayments.journalEntryId, entryId), eq(customerPayments.voidEntryId, entryId)),
      ),
    );
  if (payment) return `payment PAY-${pad(payment.n)}`;
  const [bill] = await db
    .select({ n: bills.billNumber })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), or(eq(bills.journalEntryId, entryId), eq(bills.voidEntryId, entryId))));
  if (bill) return `bill BILL-${pad(bill.n)}`;
  const [supplierPayment] = await db
    .select({ n: supplierPayments.paymentNumber })
    .from(supplierPayments)
    .where(
      and(
        eq(supplierPayments.companyId, companyId),
        or(eq(supplierPayments.journalEntryId, entryId), eq(supplierPayments.voidEntryId, entryId)),
      ),
    );
  if (supplierPayment) return `supplier payment BP-${pad(supplierPayment.n)}`;
  const [creditNote] = await db
    .select({ n: creditNotes.creditNoteNumber })
    .from(creditNotes)
    .where(
      and(
        eq(creditNotes.companyId, companyId),
        or(eq(creditNotes.journalEntryId, entryId), eq(creditNotes.voidEntryId, entryId)),
      ),
    );
  if (creditNote) return `credit note CN-${pad(creditNote.n)}`;
  const [refund] = await db
    .select({ n: customerRefunds.refundNumber })
    .from(customerRefunds)
    .where(
      and(
        eq(customerRefunds.companyId, companyId),
        or(eq(customerRefunds.journalEntryId, entryId), eq(customerRefunds.voidEntryId, entryId)),
      ),
    );
  if (refund) return `refund RFD-${pad(refund.n)}`;
  // The exchange difference posted when credit was applied belongs to the payment or credit note it came from.
  const [paymentFx] = await db
    .select({ n: customerPayments.paymentNumber })
    .from(paymentAllocations)
    .innerJoin(customerPayments, eq(customerPayments.id, paymentAllocations.paymentId))
    .where(and(eq(customerPayments.companyId, companyId), eq(paymentAllocations.fxEntryId, entryId)))
    .limit(1);
  if (paymentFx) return `payment PAY-${pad(paymentFx.n)} (credit applied to an invoice)`;
  const [creditNoteFx] = await db
    .select({ n: creditNotes.creditNoteNumber })
    .from(creditNoteAllocations)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteAllocations.creditNoteId))
    .where(and(eq(creditNotes.companyId, companyId), eq(creditNoteAllocations.fxEntryId, entryId)))
    .limit(1);
  if (creditNoteFx) return `credit note CN-${pad(creditNoteFx.n)} (credit applied to an invoice)`;
  const [supplierCredit] = await db
    .select({ n: supplierCredits.creditNumber })
    .from(supplierCredits)
    .where(
      and(
        eq(supplierCredits.companyId, companyId),
        or(eq(supplierCredits.journalEntryId, entryId), eq(supplierCredits.voidEntryId, entryId)),
      ),
    );
  if (supplierCredit) return `supplier credit note SCN-${pad(supplierCredit.n)}`;
  const [supplierRefund] = await db
    .select({ n: supplierRefunds.refundNumber })
    .from(supplierRefunds)
    .where(
      and(
        eq(supplierRefunds.companyId, companyId),
        or(eq(supplierRefunds.journalEntryId, entryId), eq(supplierRefunds.voidEntryId, entryId)),
      ),
    );
  if (supplierRefund) return `supplier refund SRF-${pad(supplierRefund.n)}`;
  const [supplierPaymentFx] = await db
    .select({ n: supplierPayments.paymentNumber })
    .from(supplierPaymentAllocations)
    .innerJoin(supplierPayments, eq(supplierPayments.id, supplierPaymentAllocations.paymentId))
    .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPaymentAllocations.fxEntryId, entryId)))
    .limit(1);
  if (supplierPaymentFx) return `supplier payment BP-${pad(supplierPaymentFx.n)} (credit applied to a bill)`;
  const [supplierCreditFx] = await db
    .select({ n: supplierCredits.creditNumber })
    .from(supplierCreditAllocations)
    .innerJoin(supplierCredits, eq(supplierCredits.id, supplierCreditAllocations.creditId))
    .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCreditAllocations.fxEntryId, entryId)))
    .limit(1);
  if (supplierCreditFx) return `supplier credit note SCN-${pad(supplierCreditFx.n)} (credit applied to a bill)`;
  const [revaluation] = await db
    .select({ n: fxRevaluations.revaluationNumber })
    .from(fxRevaluations)
    .where(
      and(
        eq(fxRevaluations.companyId, companyId),
        or(
          eq(fxRevaluations.openItemsEntryId, entryId),
          eq(fxRevaluations.unwindEntryId, entryId),
          eq(fxRevaluations.bankEntryId, entryId),
        ),
      ),
    );
  if (revaluation) return `revaluation REV-${pad(revaluation.n)}`;
  const [opening] = await db
    .select({ date: openingBalances.openingDate })
    .from(openingBalances)
    .where(
      and(
        eq(openingBalances.companyId, companyId),
        or(eq(openingBalances.journalEntryId, entryId), eq(openingBalances.voidEntryId, entryId)),
      ),
    );
  if (opening) return `the opening balances of ${opening.date}`;
  const [depreciation] = await db
    .select({ n: depreciationRuns.runNumber })
    .from(depreciationRuns)
    .where(
      and(
        eq(depreciationRuns.companyId, companyId),
        or(eq(depreciationRuns.journalEntryId, entryId), eq(depreciationRuns.voidEntryId, entryId)),
      ),
    );
  if (depreciation) return `depreciation run DEP-${pad(depreciation.n)}`;
  return null;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Saves a new entry as a draft, or posts it straight away with post: true. */
export async function createEntry(
  db: Executor,
  companyId: number,
  input: EntryInput,
  /**
   * allowControl: only for documents that own a control account (inventory).
   * fx: only for documents, which may put foreign amounts on the receivable
   * and payable lines and post base-only adjustments to foreign accounts.
   */
  opts: { post?: boolean; allowControl?: boolean; fx?: boolean } = {},
): Promise<EntryDetail> {
  const data = normalizeEntry(input, { requireBalanced: Boolean(opts.post) });
  const id = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    await assertAccountsUsable(
      tx,
      companyId,
      data.lines.map((l) => l.accountId),
    );
    if (!opts.allowControl) {
      await assertNoControlAccounts(
        tx,
        companyId,
        data.lines.map((l) => l.accountId),
      );
    }
    const [{ id }] = await tx
      .insert(journalEntries)
      .values({
        companyId,
        entryDate: data.date,
        description: data.description,
        reference: data.reference,
        status: "draft",
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await fillLineCurrencies(tx, companyId, data.lines);
    await insertLines(tx, id, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "journal_entry",
      entityId: id,
      action: "create",
      details: { date: data.date, total: data.totalDebit, lines: data.lines.length },
    });
    if (opts.post) await postWithinTx(tx, companyId, id, { allowControl: opts.allowControl, fx: opts.fx });
    return id;
  });
  return getEntry(db, companyId, id);
}

/** Replaces a draft's header and lines. Posted entries cannot be edited. */
export async function updateDraft(
  db: Executor,
  companyId: number,
  entryId: number,
  input: EntryInput,
  opts: { post?: boolean } = {},
): Promise<EntryDetail> {
  const data = normalizeEntry(input, { requireBalanced: Boolean(opts.post) });
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const entry = await lockEntry(tx, companyId, entryId);
    if (entry.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Posted entries cannot be edited. Reverse the entry instead.");
    }
    await assertAccountsUsable(
      tx,
      companyId,
      data.lines.map((l) => l.accountId),
    );
    await assertNoControlAccounts(
      tx,
      companyId,
      data.lines.map((l) => l.accountId),
    );
    await tx.delete(journalLines).where(eq(journalLines.entryId, entryId));
    await tx
      .update(journalEntries)
      .set({ entryDate: data.date, description: data.description, reference: data.reference })
      .where(eq(journalEntries.id, entryId));
    await fillLineCurrencies(tx, companyId, data.lines);
    await insertLines(tx, entryId, data.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "journal_entry",
      entityId: entryId,
      action: "update",
      details: { date: data.date, total: data.totalDebit, lines: data.lines.length },
    });
    if (opts.post) await postWithinTx(tx, companyId, entryId);
  });
  return getEntry(db, companyId, entryId);
}

export async function postEntry(db: Executor, companyId: number, entryId: number): Promise<EntryDetail> {
  await runTx(db, (tx) => postWithinTx(tx, companyId, entryId));
  return getEntry(db, companyId, entryId);
}

/** Drafts can be discarded. Posted entries can never be deleted. */
export async function deleteDraft(db: Executor, companyId: number, entryId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const entry = await lockEntry(tx, companyId, entryId);
    if (entry.status !== "draft") {
      throw new LedgerError("IMMUTABLE", "Posted entries cannot be deleted. Reverse the entry instead.");
    }
    await tx.delete(journalLines).where(eq(journalLines.entryId, entryId));
    await tx.delete(journalEntries).where(eq(journalEntries.id, entryId));
    await writeAudit(tx, {
      companyId,
      entityType: "journal_entry",
      entityId: entryId,
      action: "delete_draft",
      details: { description: entry.description, date: entry.entryDate },
    });
  });
}

/**
 * Cancels a posted entry by posting its mirror image (debits and credits
 * swapped) on the given date. The original stays untouched.
 */
export async function reverseEntry(
  db: Executor,
  companyId: number,
  entryId: number,
  /** fromDocument: only the owning document's void (invoice, receipt) may reverse its entry. */
  opts: { date: string; description?: string; fromDocument?: boolean },
): Promise<EntryDetail> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid reversal date.");
  const reversalId = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const original = await lockEntry(tx, companyId, entryId);
    if (original.status !== "posted") {
      throw new LedgerError("VALIDATION", "Only posted entries can be reversed. Delete the draft instead.");
    }
    if (original.reversalOfId) {
      throw new LedgerError("VALIDATION", "This entry is itself a reversal and cannot be reversed.");
    }
    const [existing] = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(eq(journalEntries.reversalOfId, entryId));
    if (existing) throw new LedgerError("ALREADY_REVERSED", "This entry has already been reversed.");
    if (!opts.fromDocument) {
      // Reversing a document's entry by hand would leave the document (and
      // its stock) out of step with the ledger: void the document instead.
      const owner = await documentOwningEntry(tx, companyId, entryId);
      if (owner) throw new LedgerError("IMMUTABLE", `This entry was posted by ${owner}. Void or correct it there instead.`);
    }

    const lines = await tx
      .select()
      .from(journalLines)
      .where(eq(journalLines.entryId, entryId))
      .orderBy(journalLines.lineNo);
    const [{ id }] = await tx
      .insert(journalEntries)
      .values({
        companyId,
        entryDate: opts.date,
        description: opts.description?.trim() || `Reversal of #${original.entryNumber}: ${original.description}`.slice(0, 500),
        reference: original.reference,
        status: "draft",
        reversalOfId: entryId,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await insertLines(
      tx,
      id,
      lines.map((l) => ({
        lineNo: l.lineNo,
        accountId: l.accountId,
        debit: l.credit,
        credit: l.debit,
        memo: l.memo,
        currency: l.currency,
        foreignAmount: l.foreignAmount,
      })),
    );
    await writeAudit(tx, {
      companyId,
      entityType: "journal_entry",
      entityId: id,
      action: "create_reversal",
      details: { reversalOf: entryId, originalNumber: original.entryNumber },
    });
    // A mirror image of a posted entry keeps its foreign amounts, whatever they are.
    await postWithinTx(tx, companyId, id, { allowControl: opts.fromDocument, fx: true });
    return id;
  });
  return getEntry(db, companyId, reversalId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface EntryDetail {
  id: number;
  companyId: number;
  entryNumber: number | null;
  entryDate: string;
  description: string;
  reference: string | null;
  status: EntryStatus;
  postedAt: Date | null;
  createdAt: Date;
  reversalOf: { id: number; entryNumber: number | null } | null;
  reversedBy: { id: number; entryNumber: number | null } | null;
  createdBy: { id: number; name: string } | null;
  postedBy: { id: number; name: string } | null;
  totalDebit: string;
  totalCredit: string;
  lines: Array<{
    id: number;
    lineNo: number;
    accountId: number;
    accountCode: string;
    accountName: string;
    debit: string;
    credit: string;
    memo: string | null;
    /** Foreign-currency lines: the currency and the amount in it. */
    currency: string | null;
    foreignAmount: string | null;
    /** The currency the account is kept in (a foreign bank account), if not the base currency. */
    accountCurrency: string | null;
  }>;
}

export async function getEntry(db: Executor, companyId: number, entryId: number): Promise<EntryDetail> {
  const [entry] = await db
    .select()
    .from(journalEntries)
    .where(and(eq(journalEntries.companyId, companyId), eq(journalEntries.id, entryId)));
  if (!entry) throw new LedgerError("NOT_FOUND", `Journal entry ${entryId} not found.`);

  const lines = await db
    .select({
      id: journalLines.id,
      lineNo: journalLines.lineNo,
      accountId: journalLines.accountId,
      accountCode: accounts.code,
      accountName: accounts.name,
      debit: journalLines.debit,
      credit: journalLines.credit,
      memo: journalLines.memo,
      currency: journalLines.currency,
      foreignAmount: journalLines.foreignAmount,
      accountCurrency: accounts.currency,
    })
    .from(journalLines)
    .innerJoin(accounts, eq(accounts.id, journalLines.accountId))
    .where(eq(journalLines.entryId, entryId))
    .orderBy(journalLines.lineNo);

  const [reversedBy] = await db
    .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
    .from(journalEntries)
    .where(eq(journalEntries.reversalOfId, entryId));
  const [reversalOf] = entry.reversalOfId
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
        .from(journalEntries)
        .where(eq(journalEntries.id, entry.reversalOfId))
    : [];

  const people = await namesById(
    db,
    [entry.createdBy, entry.postedBy].filter((x): x is number => x !== null),
  );
  const person = (id: number | null) => (id && people.has(id) ? { id, name: people.get(id)! } : null);

  return {
    id: entry.id,
    companyId: entry.companyId,
    entryNumber: entry.entryNumber,
    entryDate: entry.entryDate,
    description: entry.description,
    reference: entry.reference,
    status: entry.status,
    postedAt: entry.postedAt,
    createdAt: entry.createdAt,
    reversalOf: reversalOf ?? null,
    reversedBy: reversedBy ?? null,
    createdBy: person(entry.createdBy),
    postedBy: person(entry.postedBy),
    totalDebit: toDbAmount(sum(lines.map((l) => l.debit))),
    totalCredit: toDbAmount(sum(lines.map((l) => l.credit))),
    lines,
  };
}

async function namesById(db: Executor, ids: number[]): Promise<Map<number, string>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(inArray(users.id, [...new Set(ids)]));
  return new Map(rows.map((r) => [r.id, r.name]));
}

export interface EntrySummary {
  id: number;
  entryNumber: number | null;
  entryDate: string;
  description: string;
  reference: string | null;
  status: EntryStatus;
  reversalOfId: number | null;
  isReversed: boolean;
  totalDebit: string;
  totalCredit: string;
  lineCount: number;
}

export interface EntryListOptions extends Omit<ListWindow, "limit" | "offset"> {
  status?: EntryStatus;
  /** Entry number (12 or #12), description or reference. */
  search?: string;
}

function listEntriesConds(companyId: number, opts: EntryListOptions): SQL[] {
  const conds: SQL[] = [eq(journalEntries.companyId, companyId), ...dateWithin(journalEntries.entryDate, opts)];
  if (opts.status) conds.push(eq(journalEntries.status, opts.status));
  const search = opts.search?.trim();
  if (search) {
    const n = Number(search.replace(/^#/, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(journalEntries.entryNumber, n)] : [];
    conds.push(or(like(journalEntries.description, likePattern(search)), like(journalEntries.reference, likePattern(search)), ...byNumber)!);
  }
  return conds;
}

/** How many entries listEntries would return with no limit. */
export async function countEntries(db: Executor, companyId: number, opts: EntryListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(journalEntries)
    .where(and(...listEntriesConds(companyId, opts)));
  return Number(row.n);
}

export async function listEntries(
  db: Executor,
  companyId: number,
  opts: EntryListOptions & ListWindow = {},
): Promise<EntrySummary[]> {
  const reversals = sql`(SELECT COUNT(*) FROM journal_entries r WHERE r.reversal_of_id = ${journalEntries.id})`;
  const conds = listEntriesConds(companyId, opts);
  const rows = await db
    .select({
      id: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      reference: journalEntries.reference,
      status: journalEntries.status,
      reversalOfId: journalEntries.reversalOfId,
      reversedCount: sql<number>`${reversals}`.mapWith(Number),
      totalDebit: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)`,
      totalCredit: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)`,
      lineCount: sql<number>`COUNT(${journalLines.id})`.mapWith(Number),
    })
    .from(journalEntries)
    .leftJoin(journalLines, eq(journalLines.entryId, journalEntries.id))
    .where(and(...conds))
    .groupBy(journalEntries.id)
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.id))
    .limit(opts.limit ?? 100)
    .offset(opts.offset ?? 0);

  return rows.map(({ reversedCount, ...r }) => ({
    ...r,
    isReversed: reversedCount > 0,
    totalDebit: toDbAmount(money(r.totalDebit)),
    totalCredit: toDbAmount(money(r.totalCredit)),
  }));
}
