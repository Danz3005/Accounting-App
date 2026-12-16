import { and, asc, desc, eq, inArray, like, or, type SQL } from "drizzle-orm";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  creditNoteAllocations,
  creditNotes,
  customerPayments,
  customerRefunds,
  customers,
  journalEntries,
  paymentAllocations,
  users,
  PAYMENT_METHODS,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { assertOpenPeriod } from "@/lib/inventory/moves";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { baseShare } from "@/lib/currency/convert";
import { allocateBase, bankSide, exchangeLine } from "@/lib/currency/settlement";
import { formatCreditNoteNumber, formatInvoiceNumber, parseQuantityLike } from "./calc";
import { assertDepositAccount, formatPaymentNumber, formatRefundNumber, lockOpenInvoices } from "./payments";
import { creditNoteUnusedBaseSql, creditNoteUnusedSql, paymentUnusedBaseSql, paymentUnusedSql } from "./settled";

// Customer credit: the part of a payment not applied to invoices, and the
// part of an issued credit note not yet used. It stays in Accounts
// Receivable (it is money the customer is owed back), so:
// - applying it to an invoice posts nothing: it only adds an allocation row,
//   dated, so aged receivables can be rebuilt as of any date. For a customer
//   in a foreign currency the credit and the invoice may be carried at
//   different rates: then the exchange difference (and only that) is posted,
//   receivable against the exchange gain/loss account;
// - refunding it posts Dr receivable / Cr bank (a refund document, voided to
//   correct).
// unused = amount - allocations - posted refunds, never below zero.

export type CreditSourceType = "payment" | "credit_note";
export interface CreditSource {
  type: CreditSourceType;
  id: number;
}

/** "payment:12" or "credit-note:5", as used in URLs and forms. */
export function parseCreditSource(text: string | null | undefined): CreditSource | null {
  const m = /^(payment|credit-note):(\d{1,18})$/.exec(String(text ?? "").trim());
  if (!m) return null;
  return { type: m[1] === "payment" ? "payment" : "credit_note", id: Number(m[2]) };
}
export function creditSourceKey(s: CreditSource): string {
  return `${s.type === "payment" ? "payment" : "credit-note"}:${s.id}`;
}

export interface CreditSourceDetail {
  type: CreditSourceType;
  id: number;
  key: string;
  label: string;
  date: string;
  customerId: number;
  customerName: string;
  amount: string;
  unused: string;
  /** The customer's currency (null = base), and the same two amounts in base currency. */
  currency: string | null;
  baseAmount: string;
  unusedBase: string;
}

/** Locks a credit source and works out what is left of it. */
async function lockSource(tx: Tx, companyId: number, source: CreditSource): Promise<CreditSourceDetail> {
  if (source.type === "payment") {
    const [p] = await tx
      .select()
      .from(customerPayments)
      .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.id, source.id)))
      .for("update");
    if (!p) throw new LedgerError("NOT_FOUND", `Payment ${source.id} not found.`);
    if (p.status !== "posted") throw new LedgerError("VALIDATION", `${formatPaymentNumber(p.paymentNumber)} is void.`);
    const [{ unused, unusedBase }] = await tx
      .select({ unused: paymentUnusedSql, unusedBase: paymentUnusedBaseSql })
      .from(customerPayments)
      .where(eq(customerPayments.id, p.id));
    return {
      ...source,
      key: creditSourceKey(source),
      label: formatPaymentNumber(p.paymentNumber),
      date: p.paymentDate,
      customerId: p.customerId,
      customerName: "",
      amount: p.amount,
      unused: toDbAmount(money(unused)),
      currency: p.currency,
      baseAmount: p.baseAmount,
      unusedBase: toDbAmount(money(unusedBase)),
    };
  }
  const [c] = await tx
    .select()
    .from(creditNotes)
    .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.id, source.id)))
    .for("update");
  if (!c) throw new LedgerError("NOT_FOUND", `Credit note ${source.id} not found.`);
  if (c.status !== "issued") {
    throw new LedgerError("VALIDATION", `${formatCreditNoteNumber(c.creditNoteNumber)} is ${c.status === "void" ? "void" : "a draft"}.`);
  }
  const [{ unused, unusedBase }] = await tx
    .select({ unused: creditNoteUnusedSql, unusedBase: creditNoteUnusedBaseSql })
    .from(creditNotes)
    .where(eq(creditNotes.id, c.id));
  return {
    ...source,
    key: creditSourceKey(source),
    label: formatCreditNoteNumber(c.creditNoteNumber),
    date: c.issueDate,
    customerId: c.customerId,
    customerName: "",
    amount: c.total,
    unused: toDbAmount(money(unused)),
    currency: c.currency,
    baseAmount: c.baseTotal,
    unusedBase: toDbAmount(money(unusedBase)),
  };
}

/**
 * Inserts allocations of a source's credit to invoices. The caller holds the
 * company lock and has checked the source; this checks the invoices.
 *
 * Each allocation keeps two base values: what it settles of the invoice's
 * booked value and what it uses of the credit's. When they differ (a foreign
 * customer, credit and invoice at different rates) the difference is posted
 * on `date` as a realised exchange gain or loss, and the entry is kept on the
 * allocation rows so voiding the payment or credit note reverses it.
 */
export async function allocateCreditWithinTx(
  tx: Tx,
  company: { id: number; receivableAccountId: number | null; fxGainLossAccountId: number | null },
  source: CreditSourceDetail,
  date: string,
  allocs: Array<{ invoiceId: number; amount: ReturnType<typeof money>; row: number }>,
) {
  const companyId = company.id;
  const rows = await lockOpenInvoices(tx, companyId, source.customerId, date, allocs);
  const actor = currentActor()?.userId ?? null;
  if (allocs.length === 0) return { rows, fxEntryId: null, exchangeDifference: money(0) };
  const split = allocateBase(
    { total: source.amount, baseTotal: source.baseAmount, left: source.unused, leftBase: source.unusedBase },
    allocs.map((a) => ({ amount: a.amount, target: rows.find((r) => r.id === a.invoiceId)! })),
  );
  let fxEntryId: number | null = null;
  if (!split.difference.isZero()) {
    if (!company.receivableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Receivable account in Invoice settings first.");
    }
    const invoiceLabels = allocs.map((a) => formatInvoiceNumber(rows.find((r) => r.id === a.invoiceId)!.invoiceNumber));
    const gain = split.difference;
    // The credit leaves receivables at its own value and the invoices at
    // theirs: receivables take the difference, no foreign amount moves.
    const receivable = { accountId: company.receivableAccountId, memo: invoiceLabels.join(", ").slice(0, 500), currency: source.currency, foreignAmount: "0" };
    const entry = await createEntry(
      tx,
      companyId,
      {
        date,
        description: `Exchange difference: ${source.label} applied to ${invoiceLabels.join(", ")}`.slice(0, 500),
        reference: source.label,
        lines: [
          gain.gt(0) ? { ...receivable, debit: toDbAmount(gain) } : { ...receivable, credit: toDbAmount(gain.neg()) },
          ...exchangeLine(company, gain, `Exchange difference ${source.label}`),
        ],
      },
      { post: true, fx: true },
    );
    fxEntryId = entry.id;
  }
  if (source.type === "payment") {
    await tx.insert(paymentAllocations).values(
      allocs.map((a, i) => ({
        paymentId: source.id,
        invoiceId: a.invoiceId,
        amount: toDbAmount(a.amount),
        baseAmount: toDbAmount(split.parts[i].targetBase),
        sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
        fxEntryId,
        appliedDate: date,
        createdBy: actor,
      })),
    );
  } else {
    await tx.insert(creditNoteAllocations).values(
      allocs.map((a, i) => ({
        creditNoteId: source.id,
        invoiceId: a.invoiceId,
        amount: toDbAmount(a.amount),
        baseAmount: toDbAmount(split.parts[i].targetBase),
        sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
        fxEntryId,
        appliedDate: date,
        createdBy: actor,
      })),
    );
  }
  return { rows, fxEntryId, exchangeDifference: split.difference };
}

const applyInput = z.object({
  date: z.string().refine(isIsoDate, "Enter a valid date"),
  allocations: z
    .array(z.object({ invoiceId: z.coerce.number().int().positive(), amount: z.union([z.string(), z.number()]).nullish() }))
    .max(200),
});
export type ApplyCreditInput = z.input<typeof applyInput>;

/** Parses allocation rows (blank and zero rows skipped); errors by row index. */
function parseAllocations(rows: Array<{ invoiceId: number; amount?: string | number | null }>) {
  const lineErrors: Record<number, string> = {};
  const allocs: Array<{ invoiceId: number; amount: ReturnType<typeof money>; row: number }> = [];
  rows.forEach((a, i) => {
    if (String(a.amount ?? "").trim() === "") return;
    const amt = parseQuantityLike(a.amount);
    if (!amt || amt.decimalPlaces() > 2) lineErrors[i] = "Enter an amount in cents (2 decimals)";
    else if (!amt.isZero()) allocs.push({ invoiceId: a.invoiceId, amount: amt, row: i });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some amounts are invalid.", { lineErrors });
  if (new Set(allocs.map((a) => a.invoiceId)).size !== allocs.length) {
    throw new LedgerError("VALIDATION", "Each invoice can appear only once.");
  }
  return allocs;
}

/**
 * Applies unused credit (from a payment or a credit note) to open invoices of
 * the same customer. Posts nothing for a base-currency customer: receivable
 * credit settles receivable debit. For a foreign customer only the exchange
 * difference between the credit's rate and the invoices' is posted.
 */
export async function applyCredit(db: Executor, companyId: number, source: CreditSource, input: ApplyCreditInput) {
  const parsed = applyInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const allocs = parseAllocations(d.allocations);
  if (allocs.length === 0) throw new LedgerError("VALIDATION", "Enter an amount for at least one invoice.");
  const total = sum(allocs.map((a) => a.amount));

  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const src = await lockSource(tx, companyId, source);
    if (d.date < src.date) throw new LedgerError("VALIDATION", `The date cannot be before ${src.label} (${src.date}).`);
    await assertOpenPeriod(tx, companyId, d.date);
    if (total.gt(src.unused)) {
      throw new LedgerError(
        "OVERPAYMENT",
        `Only ${formatMoney(src.unused)} of ${src.label} is unused; you applied ${formatMoney(total)}.`,
      );
    }
    const { rows, fxEntryId, exchangeDifference } = await allocateCreditWithinTx(tx, company, src, d.date, allocs);
    await writeAudit(tx, {
      companyId,
      entityType: source.type === "payment" ? "customer_payment" : "credit_note",
      entityId: source.id,
      action: "apply_credit",
      details: {
        date: d.date,
        amount: toDbAmount(total),
        invoices: allocs.map((a) => formatInvoiceNumber(rows.find((r) => r.id === a.invoiceId)?.invoiceNumber)),
        ...(fxEntryId ? { exchangeDifference: toDbAmount(exchangeDifference), journalEntryId: fxEntryId } : {}),
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

const refundInput = z.object({
  refundDate: z.string().refine(isIsoDate, "Enter a valid refund date"),
  paidFromAccountId: z.coerce.number({ message: "Choose the account the refund is paid from" }).int().positive("Choose the account the refund is paid from"),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  amount: z.union([z.string(), z.number()]),
  /** Foreign-currency customers. From an account in their currency: the rate (blank = the rate table's). */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  /** From a base-currency account: the base amount that left it (blank = at the rate table's rate). */
  baseAmount: z.union([z.string(), z.number()]).nullish(),
});
export type RefundInput = z.input<typeof refundInput>;

/** Pays unused credit back to the customer: Dr receivable / Cr bank, posted at once. */
export async function recordRefund(db: Executor, companyId: number, source: CreditSource, input: RefundInput) {
  const parsed = refundInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const amount = parseQuantityLike(d.amount);
  if (!amount || amount.lte(0)) throw new LedgerError("VALIDATION", "Enter the amount refunded (above zero).");
  if (amount.decimalPlaces() > 2) throw new LedgerError("VALIDATION", "Amounts are in cents (2 decimals).");

  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!company.receivableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Receivable account in Invoice settings first.");
    }
    const src = await lockSource(tx, companyId, source);
    if (d.refundDate < src.date) throw new LedgerError("VALIDATION", `The refund date cannot be before ${src.label} (${src.date}).`);
    if (amount.gt(src.unused)) {
      throw new LedgerError("OVERPAYMENT", `Only ${formatMoney(src.unused)} of ${src.label} is unused and can be refunded.`);
    }
    if (d.paidFromAccountId === company.receivableAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", "Refunds can't be paid from Accounts Receivable. Choose a cash or bank account.");
    }
    const paidFrom = await assertDepositAccount(tx, companyId, d.paidFromAccountId);
    const [customer] = await tx.select().from(customers).where(eq(customers.id, src.customerId));
    // What the credit was carried at, what the refund cost in base currency,
    // and the realised exchange difference between the two.
    const bank = await bankSide(tx, companyId, {
      currency: src.currency,
      account: paidFrom,
      date: d.refundDate,
      amount,
      typedRate: d.exchangeRate,
      typedBaseAmount: d.baseAmount,
    });
    const sourceBase = baseShare({
      part: amount,
      whole: src.amount,
      wholeBase: src.baseAmount,
      left: src.unused,
      leftBase: src.unusedBase,
    });
    // Paying back less base value than the credit was carried at is a gain.
    const gain = sourceBase.minus(bank.baseAmount);

    const refundNumber = company.nextRefundNumber;
    const label = formatRefundNumber(refundNumber);
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: d.refundDate,
        description: `Refund ${label}: ${customer.name}`.slice(0, 500),
        reference: (d.reference ? `${label} / ${d.reference}` : label).slice(0, 100),
        lines: [
          {
            accountId: company.receivableAccountId,
            debit: toDbAmount(sourceBase),
            memo: `Credit from ${src.label}`,
            ...(src.currency ? { currency: src.currency, foreignAmount: toDbAmount(amount) } : {}),
          },
          { accountId: d.paidFromAccountId, credit: toDbAmount(bank.baseAmount), memo: customer.name.slice(0, 500), ...bank.bankLine },
          ...exchangeLine(company, gain, `Exchange difference ${label}`),
        ],
      },
      { post: true, fx: true },
    );
    const actor = currentActor()?.userId ?? null;
    const [{ id }] = await tx
      .insert(customerRefunds)
      .values({
        companyId,
        refundNumber,
        customerId: src.customerId,
        refundDate: d.refundDate,
        paidFromAccountId: d.paidFromAccountId,
        method: d.method,
        reference: d.reference || null,
        notes: d.notes || null,
        amount: toDbAmount(amount),
        currency: src.currency,
        exchangeRate: bank.rate,
        baseAmount: toDbAmount(bank.baseAmount),
        sourceBaseAmount: toDbAmount(sourceBase),
        paymentId: source.type === "payment" ? source.id : null,
        creditNoteId: source.type === "credit_note" ? source.id : null,
        journalEntryId: entry.id,
        createdBy: actor,
      })
      .$returningId();
    await tx
      .update(companies)
      .set({ nextRefundNumber: refundNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "customer_refund",
      entityId: id,
      action: "post",
      details: {
        refundNumber,
        amount: toDbAmount(amount),
        source: src.label,
        journalEntryId: entry.id,
        ...(src.currency
          ? { currency: src.currency, rate: bank.rate, baseAmount: toDbAmount(bank.baseAmount), exchangeDifference: toDbAmount(gain) }
          : {}),
      },
    });
    return id;
  });
  return getRefund(db, companyId, id);
}

/** Voids a refund: posts the reversal, and the credit is available again. */
export async function voidRefund(db: Executor, companyId: number, refundId: number, opts: { date: string }) {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [r] = await tx
      .select()
      .from(customerRefunds)
      .where(and(eq(customerRefunds.companyId, companyId), eq(customerRefunds.id, refundId)))
      .for("update");
    if (!r) throw new LedgerError("NOT_FOUND", `Refund ${refundId} not found.`);
    if (r.status === "void") throw new LedgerError("ALREADY_REVERSED", "This refund is already void.");
    if (opts.date < r.refundDate) throw new LedgerError("VALIDATION", "The void date cannot be before the refund date.");
    const label = formatRefundNumber(r.refundNumber);
    const reversal = await reverseEntry(tx, companyId, r.journalEntryId, {
      date: opts.date,
      description: `Void of refund ${label}`,
      fromDocument: true,
    });
    await tx
      .update(customerRefunds)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(customerRefunds.id, refundId));
    await writeAudit(tx, {
      companyId,
      entityType: "customer_refund",
      entityId: refundId,
      action: "void",
      details: { refundNumber: r.refundNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getRefund(db, companyId, refundId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** A credit source with what is left of it (for the apply and refund forms). */
export async function getCreditSource(db: Executor, companyId: number, source: CreditSource): Promise<CreditSourceDetail> {
  const list = await customerCredits(db, companyId, { source, includeUsed: true });
  const found = list[0];
  if (!found) throw new LedgerError("NOT_FOUND", "That credit was not found.");
  return found;
}

/**
 * Payments and credit notes with credit left, oldest first. Filter by
 * customer, or ask for one source (includeUsed keeps it even when used up).
 */
export async function customerCredits(
  db: Executor,
  companyId: number,
  opts: { customerId?: number; source?: CreditSource; includeUsed?: boolean } = {},
): Promise<CreditSourceDetail[]> {
  const out: CreditSourceDetail[] = [];
  if (!opts.source || opts.source.type === "payment") {
    const conds: SQL[] = [eq(customerPayments.companyId, companyId), eq(customerPayments.status, "posted")];
    if (opts.customerId) conds.push(eq(customerPayments.customerId, opts.customerId));
    if (opts.source) conds.push(eq(customerPayments.id, opts.source.id));
    const rows = await db
      .select({
        id: customerPayments.id,
        number: customerPayments.paymentNumber,
        date: customerPayments.paymentDate,
        customerId: customerPayments.customerId,
        customerName: customers.name,
        amount: customerPayments.amount,
        unused: paymentUnusedSql,
        currency: customerPayments.currency,
        baseAmount: customerPayments.baseAmount,
        unusedBase: paymentUnusedBaseSql,
      })
      .from(customerPayments)
      .innerJoin(customers, eq(customers.id, customerPayments.customerId))
      .where(and(...conds))
      .orderBy(asc(customerPayments.paymentDate), asc(customerPayments.id));
    for (const r of rows) {
      out.push({
        type: "payment",
        id: r.id,
        key: creditSourceKey({ type: "payment", id: r.id }),
        label: formatPaymentNumber(r.number),
        date: r.date,
        customerId: r.customerId,
        customerName: r.customerName,
        amount: r.amount,
        unused: toDbAmount(money(r.unused)),
        currency: r.currency,
        baseAmount: r.baseAmount,
        unusedBase: toDbAmount(money(r.unusedBase)),
      });
    }
  }
  if (!opts.source || opts.source.type === "credit_note") {
    const conds: SQL[] = [eq(creditNotes.companyId, companyId), eq(creditNotes.status, "issued")];
    if (opts.customerId) conds.push(eq(creditNotes.customerId, opts.customerId));
    if (opts.source) conds.push(eq(creditNotes.id, opts.source.id));
    const rows = await db
      .select({
        id: creditNotes.id,
        number: creditNotes.creditNoteNumber,
        date: creditNotes.issueDate,
        customerId: creditNotes.customerId,
        customerName: customers.name,
        amount: creditNotes.total,
        unused: creditNoteUnusedSql,
        currency: creditNotes.currency,
        baseAmount: creditNotes.baseTotal,
        unusedBase: creditNoteUnusedBaseSql,
      })
      .from(creditNotes)
      .innerJoin(customers, eq(customers.id, creditNotes.customerId))
      .where(and(...conds))
      .orderBy(asc(creditNotes.issueDate), asc(creditNotes.id));
    for (const r of rows) {
      out.push({
        type: "credit_note",
        id: r.id,
        key: creditSourceKey({ type: "credit_note", id: r.id }),
        label: formatCreditNoteNumber(r.number),
        date: r.date,
        customerId: r.customerId,
        customerName: r.customerName,
        amount: r.amount,
        unused: toDbAmount(money(r.unused)),
        currency: r.currency,
        baseAmount: r.baseAmount,
        unusedBase: toDbAmount(money(r.unusedBase)),
      });
    }
  }
  return out
    .filter((c) => opts.includeUsed || money(c.unused).gt(0))
    .sort((a, b) => (a.date === b.date ? a.label.localeCompare(b.label) : a.date < b.date ? -1 : 1));
}

/** Total unused credit per customer (one customer, or all of them). */
export async function creditByCustomer(db: Executor, companyId: number): Promise<Map<number, string>> {
  const credits = await customerCredits(db, companyId);
  const map = new Map<number, ReturnType<typeof money>>();
  for (const c of credits) map.set(c.customerId, (map.get(c.customerId) ?? money(0)).plus(c.unused));
  return new Map([...map].map(([k, v]) => [k, toDbAmount(v)]));
}

/** Credit note allocations to one invoice (for the invoice page). */
export async function creditsForInvoice(db: Executor, companyId: number, invoiceId: number) {
  const rows = await db
    .select({
      id: creditNotes.id,
      creditNoteNumber: creditNotes.creditNoteNumber,
      status: creditNotes.status,
      amount: creditNoteAllocations.amount,
      appliedDate: creditNoteAllocations.appliedDate,
    })
    .from(creditNoteAllocations)
    .innerJoin(creditNotes, eq(creditNotes.id, creditNoteAllocations.creditNoteId))
    .where(and(eq(creditNoteAllocations.invoiceId, invoiceId), eq(creditNotes.companyId, companyId)))
    .orderBy(asc(creditNoteAllocations.appliedDate), asc(creditNoteAllocations.id));
  return rows.map((r) => ({ ...r, label: formatCreditNoteNumber(r.creditNoteNumber) }));
}

export async function getRefund(db: Executor, companyId: number, refundId: number) {
  const [r] = await db
    .select({
      refund: customerRefunds,
      customerName: customers.name,
      paidFromAccount: { id: accounts.id, code: accounts.code, name: accounts.name },
    })
    .from(customerRefunds)
    .innerJoin(customers, eq(customers.id, customerRefunds.customerId))
    .innerJoin(accounts, eq(accounts.id, customerRefunds.paidFromAccountId))
    .where(and(eq(customerRefunds.companyId, companyId), eq(customerRefunds.id, refundId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Refund ${refundId} not found.`);
  const f = r.refund;
  let source: { type: CreditSourceType; id: number; label: string };
  if (f.paymentId) {
    const [p] = await db.select({ n: customerPayments.paymentNumber }).from(customerPayments).where(eq(customerPayments.id, f.paymentId));
    source = { type: "payment", id: f.paymentId, label: formatPaymentNumber(p?.n) };
  } else {
    const [c] = await db.select({ n: creditNotes.creditNoteNumber }).from(creditNotes).where(eq(creditNotes.id, f.creditNoteId!));
    source = { type: "credit_note", id: f.creditNoteId!, label: formatCreditNoteNumber(c?.n) };
  }
  const entryIds = [f.journalEntryId, f.voidEntryId].filter((v): v is number => v !== null);
  const entries = await db
    .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
    .from(journalEntries)
    .where(inArray(journalEntries.id, entryIds));
  const userIds = [f.createdBy, f.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  return {
    ...f,
    label: formatRefundNumber(f.refundNumber),
    customerName: r.customerName,
    paidFromAccount: r.paidFromAccount,
    source,
    journalEntry: entries.find((e) => e.id === f.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === f.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === f.createdBy)?.name ?? null,
    voidedByName: people.find((p) => p.id === f.voidedBy)?.name ?? null,
  };
}
export type RefundDetail = Awaited<ReturnType<typeof getRefund>>;

export interface RefundListOptions extends Omit<ListWindow, "limit" | "offset"> {
  customerId?: number;
  search?: string;
  method?: (typeof PAYMENT_METHODS)[number];
}

function listRefundsConds(companyId: number, opts: RefundListOptions): SQL[] {
  const conds: SQL[] = [eq(customerRefunds.companyId, companyId)];
  if (opts.customerId) conds.push(eq(customerRefunds.customerId, opts.customerId));
  if (opts.method) conds.push(eq(customerRefunds.method, opts.method));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const n = Number(search.replace(/^rfd-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(customerRefunds.refundNumber, n)] : [];
    conds.push(or(like(customers.name, pattern), like(customerRefunds.reference, pattern), ...byNumber)!);
  }
  conds.push(...dateWithin(customerRefunds.refundDate, opts));
  return conds;
}

/** How many rows listRefunds would return with no limit. */
export async function countRefunds(db: Executor, companyId: number, opts: RefundListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(customerRefunds)
    .innerJoin(customers, eq(customers.id, customerRefunds.customerId))
    .leftJoin(customerPayments, eq(customerPayments.id, customerRefunds.paymentId))
    .leftJoin(creditNotes, eq(creditNotes.id, customerRefunds.creditNoteId))
    .where(and(...listRefundsConds(companyId, opts)));
  return Number(row.n);
}

export async function listRefunds(
  db: Executor,
  companyId: number,
  opts: RefundListOptions & ListWindow = {},
) {
  const conds = listRefundsConds(companyId, opts);
  const rows = await db
    .select({
      id: customerRefunds.id,
      refundNumber: customerRefunds.refundNumber,
      status: customerRefunds.status,
      refundDate: customerRefunds.refundDate,
      method: customerRefunds.method,
      reference: customerRefunds.reference,
      amount: customerRefunds.amount,
      currency: customerRefunds.currency,
      exchangeRate: customerRefunds.exchangeRate,
      baseAmount: customerRefunds.baseAmount,
      customerId: customerRefunds.customerId,
      customerName: customers.name,
      paymentNumber: customerPayments.paymentNumber,
      creditNoteNumber: creditNotes.creditNoteNumber,
      paymentId: customerRefunds.paymentId,
      creditNoteId: customerRefunds.creditNoteId,
      paidFromAccountName: accounts.name,
    })
    .from(customerRefunds)
    .innerJoin(customers, eq(customers.id, customerRefunds.customerId))
    .innerJoin(accounts, eq(accounts.id, customerRefunds.paidFromAccountId))
    .leftJoin(customerPayments, eq(customerPayments.id, customerRefunds.paymentId))
    .leftJoin(creditNotes, eq(creditNotes.id, customerRefunds.creditNoteId))
    .where(and(...conds))
    .orderBy(desc(customerRefunds.refundDate), desc(customerRefunds.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({
    ...r,
    label: formatRefundNumber(r.refundNumber),
    sourceLabel: r.paymentNumber !== null ? formatPaymentNumber(r.paymentNumber) : formatCreditNoteNumber(r.creditNoteNumber),
  }));
}

/** The refund a journal entry was posted for (on record or void), if any. */
export async function findRefundForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: customerRefunds.id, refundNumber: customerRefunds.refundNumber, status: customerRefunds.status })
    .from(customerRefunds)
    .where(
      and(
        eq(customerRefunds.companyId, companyId),
        or(eq(customerRefunds.journalEntryId, entryId), eq(customerRefunds.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatRefundNumber(row.refundNumber) } : null;
}

/** Total unused credit of one customer. */
export async function customerCreditTotal(db: Executor, companyId: number, customerId: number): Promise<string> {
  const credits = await customerCredits(db, companyId, { customerId });
  return toDbAmount(sum(credits.map((c) => money(c.unused))));
}
