import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  creditNotes,
  customerPayments,
  customerRefunds,
  customers,
  invoices,
  journalEntries,
  paymentAllocations,
  users,
  PAYMENT_METHODS,
  type PaymentMethod,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { accountNet } from "@/lib/inventory/module";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { formatInvoiceNumber, parseQuantityLike } from "./calc";
import { allocateBase, bankSide, exchangeLine } from "@/lib/currency/settlement";
import {
  creditNoteUnusedBaseSql,
  invoiceSettledBaseSql,
  invoiceSettledSql,
  paymentUnusedBaseSql,
  paymentUnusedSql,
} from "./settled";

export function formatRefundNumber(n: number | null | undefined): string {
  return `RFD-${String(n ?? 0).padStart(4, "0")}`;
}

// Customer payments: money received and applied to issued invoices.
// Recording one posts Dr deposit account / Cr receivable straight away; a
// payment is corrected only by voiding it (a reversing entry). Part of the
// amount (or all of it, for a deposit) may stay unapplied: that is customer
// credit, still in receivables, applied to invoices later or refunded (see
// credits.ts). No invoice can be paid beyond its balance. What an invoice
// has been paid is the sum of its allocations from posted payments and
// issued credit notes; invoices themselves are never changed by payments.

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  bank_transfer: "Bank transfer",
  cash: "Cash",
  card: "Card",
  cheque: "Cheque",
  other: "Other",
};

export function formatPaymentNumber(n: number | null | undefined): string {
  return `PAY-${String(n ?? 0).padStart(4, "0")}`;
}

const paymentInput = z.object({
  customerId: z.coerce.number({ message: "Choose a customer" }).int().positive("Choose a customer"),
  paymentDate: z.string().refine(isIsoDate, "Enter a valid payment date"),
  depositAccountId: z.coerce.number({ message: "Choose where the money went" }).int().positive("Choose where the money went"),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  amount: z.union([z.string(), z.number()]),
  /** Foreign-currency customers. Into an account in their currency: the rate (blank = the rate table's). */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  /** Into a base-currency account: the base amount that arrived (blank = at the rate table's rate). */
  baseAmount: z.union([z.string(), z.number()]).nullish(),
  allocations: z
    .array(z.object({ invoiceId: z.coerce.number().int().positive(), amount: z.union([z.string(), z.number()]).nullish() }))
    .max(200, "A payment can be applied to at most 200 invoices"),
});
export type PaymentInput = z.input<typeof paymentInput>;

/** Amount paid or credited per invoice (posted payments and issued credit notes). */
const paidSql = invoiceSettledSql;
export const invoicePaidSql = paidSql;

export async function assertDepositAccount(tx: Tx, companyId: number, accountId: number) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose where the money was deposited.");
  if (a.type !== "asset" || !a.isPostable || !a.isActive || a.isControl) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} can't receive payments. Choose a cash or bank account.`);
  }
  return a;
}

/**
 * Records a payment and posts it. Allocations (by index) may add up to less
 * than the amount: the rest stays with the customer as credit.
 */
export async function recordPayment(db: Executor, companyId: number, input: PaymentInput) {
  const parsed = paymentInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const amount = parseQuantityLike(d.amount);
  if (!amount || amount.lte(0)) throw new LedgerError("VALIDATION", "Enter the amount received (above zero).");
  if (amount.decimalPlaces() > 2) throw new LedgerError("VALIDATION", "Amounts are in cents (2 decimals).");

  const lineErrors: Record<number, string> = {};
  const allocs: Array<{ invoiceId: number; amount: ReturnType<typeof money>; row: number }> = [];
  d.allocations.forEach((a, i) => {
    if (String(a.amount ?? "").trim() === "") return;
    const amt = parseQuantityLike(a.amount);
    if (!amt || amt.decimalPlaces() > 2) lineErrors[i] = "Enter an amount in cents (2 decimals)";
    else if (!amt.isZero()) allocs.push({ invoiceId: a.invoiceId, amount: amt, row: i });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some amounts are invalid.", { lineErrors });
  if (new Set(allocs.map((a) => a.invoiceId)).size !== allocs.length) {
    throw new LedgerError("VALIDATION", "Each invoice can appear only once.");
  }
  const applied = sum(allocs.map((a) => a.amount));
  if (applied.gt(amount)) {
    throw new LedgerError(
      "OVERPAYMENT",
      `The amounts applied (${formatMoney(applied)}) are more than the payment (${formatMoney(amount)}).`,
    );
  }

  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!company.receivableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Receivable account in Invoice settings first.");
    }
    const [customer] = await tx
      .select()
      .from(customers)
      .where(and(eq(customers.companyId, companyId), eq(customers.id, d.customerId)));
    if (!customer) throw new LedgerError("VALIDATION", "Choose a customer.");
    if (d.depositAccountId === company.receivableAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", "Payments can't be deposited to Accounts Receivable. Choose a cash or bank account.");
    }
    const depositAccount = await assertDepositAccount(tx, companyId, d.depositAccountId);

    const rows = await lockOpenInvoices(tx, companyId, customer.id, d.paymentDate, allocs, lineErrors);
    // What the money was worth in base currency, what the invoices were
    // booked at, and the realised exchange difference between the two.
    const bank = await bankSide(tx, companyId, {
      currency: customer.currency,
      account: depositAccount,
      date: d.paymentDate,
      amount,
      typedRate: d.exchangeRate,
      typedBaseAmount: d.baseAmount,
    });
    const split = allocateBase(
      { total: amount, baseTotal: bank.baseAmount, left: amount, leftBase: bank.baseAmount },
      allocs.map((a) => ({ amount: a.amount, target: rows.find((r) => r.id === a.invoiceId)! })),
    );

    const paymentNumber = company.nextPaymentNumber;
    const label = formatPaymentNumber(paymentNumber);
    const invoiceLabels = allocs.map((a) => formatInvoiceNumber(rows.find((r) => r.id === a.invoiceId)!.invoiceNumber));
    const unapplied = amount.minus(applied);
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: d.paymentDate,
        description: `Payment ${label}: ${customer.name}`.slice(0, 500),
        reference: (d.reference ? `${label} / ${d.reference}` : label).slice(0, 100),
        lines: [
          {
            accountId: d.depositAccountId,
            debit: toDbAmount(bank.baseAmount),
            memo: `${customer.name}`.slice(0, 500),
            ...bank.bankLine,
          },
          {
            accountId: company.receivableAccountId,
            // The invoices at their booked value, plus any credit at the payment's own rate.
            credit: toDbAmount(split.targetBase.plus(split.sourceLeftBase)),
            memo: [...invoiceLabels, ...(unapplied.gt(0) ? [`credit ${formatMoney(unapplied)}`] : [])]
              .join(", ")
              .slice(0, 500),
            ...(customer.currency ? { currency: customer.currency, foreignAmount: toDbAmount(amount) } : {}),
          },
          ...exchangeLine(company, split.difference, `Exchange difference ${label}`),
        ],
      },
      { post: true, fx: true },
    );
    const actor = currentActor()?.userId ?? null;
    const [{ id }] = await tx
      .insert(customerPayments)
      .values({
        companyId,
        paymentNumber,
        customerId: customer.id,
        paymentDate: d.paymentDate,
        depositAccountId: d.depositAccountId,
        method: d.method,
        reference: d.reference || null,
        notes: d.notes || null,
        amount: toDbAmount(amount),
        currency: customer.currency,
        exchangeRate: bank.rate,
        baseAmount: toDbAmount(bank.baseAmount),
        journalEntryId: entry.id,
        createdBy: actor,
      })
      .$returningId();
    if (allocs.length) {
      await tx.insert(paymentAllocations).values(
        allocs.map((a, i) => ({
          paymentId: id,
          invoiceId: a.invoiceId,
          amount: toDbAmount(a.amount),
          baseAmount: toDbAmount(split.parts[i].targetBase),
          sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
          appliedDate: d.paymentDate,
          createdBy: actor,
        })),
      );
    }
    await tx
      .update(companies)
      .set({ nextPaymentNumber: paymentNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "customer_payment",
      entityId: id,
      action: "post",
      details: {
        paymentNumber,
        amount: toDbAmount(amount),
        invoices: invoiceLabels,
        unapplied: toDbAmount(unapplied),
        journalEntryId: entry.id,
        ...(customer.currency
          ? {
              currency: customer.currency,
              rate: bank.rate,
              baseAmount: toDbAmount(bank.baseAmount),
              exchangeDifference: toDbAmount(split.difference),
            }
          : {}),
      },
    });
    return id;
  });
  return getPayment(db, companyId, id);
}

/**
 * Locks the invoices that money is being applied to and checks each can
 * take its amount: same customer, issued, dated on or before `date`, and
 * not beyond its balance. Errors are reported per row (by allocation index).
 */
export async function lockOpenInvoices(
  tx: Tx,
  companyId: number,
  customerId: number,
  date: string,
  allocs: Array<{ invoiceId: number; amount: ReturnType<typeof money>; row: number }>,
  lineErrors: Record<number, string> = {},
) {
  if (allocs.length === 0) return [];
  const rows = await tx
    .select({
      id: invoices.id,
      customerId: invoices.customerId,
      status: invoices.status,
      invoiceNumber: invoices.invoiceNumber,
      issueDate: invoices.issueDate,
      total: invoices.total,
      baseTotal: invoices.baseTotal,
    })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), inArray(invoices.id, allocs.map((a) => a.invoiceId))))
    .for("update");
  const settled = await tx
    .select({ id: invoices.id, paid: paidSql, paidBase: invoiceSettledBaseSql })
    .from(invoices)
    .where(inArray(invoices.id, rows.map((r) => r.id)));
  for (const a of allocs) {
    const inv = rows.find((r) => r.id === a.invoiceId);
    const label = inv ? formatInvoiceNumber(inv.invoiceNumber) : "";
    if (!inv || inv.customerId !== customerId) lineErrors[a.row] = "Not an invoice of this customer";
    else if (inv.status !== "issued") lineErrors[a.row] = `${label} is ${inv.status === "void" ? "void" : "not issued"}`;
    else if (date < inv.issueDate) lineErrors[a.row] = `The date is before ${label} was issued`;
    else {
      const due = money(inv.total).minus(settled.find((p) => p.id === inv.id)?.paid ?? 0);
      if (a.amount.gt(due)) lineErrors[a.row] = `Only ${formatMoney(due)} is due on ${label}`;
    }
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError("OVERPAYMENT", "Some invoices can't take these amounts.", { lineErrors });
  }
  // With what is still open of each invoice, in its currency and at its booked base value.
  return rows.map((r) => {
    const s = settled.find((p) => p.id === r.id);
    return {
      ...r,
      left: money(r.total).minus(s?.paid ?? 0),
      leftBase: money(r.baseTotal).minus(s?.paidBase ?? 0),
    };
  });
}

/** Voids a payment: posts the reversal and frees the invoices it paid. */
export async function voidPayment(db: Executor, companyId: number, paymentId: number, opts: { date: string }) {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [p] = await tx
      .select()
      .from(customerPayments)
      .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.id, paymentId)))
      .for("update");
    if (!p) throw new LedgerError("NOT_FOUND", `Payment ${paymentId} not found.`);
    if (p.status === "void") throw new LedgerError("ALREADY_REVERSED", "This payment is already void.");
    if (opts.date < p.paymentDate) throw new LedgerError("VALIDATION", "The void date cannot be before the payment date.");
    const [refund] = await tx
      .select({ n: customerRefunds.refundNumber })
      .from(customerRefunds)
      .where(and(eq(customerRefunds.paymentId, paymentId), eq(customerRefunds.status, "posted")))
      .limit(1);
    if (refund) {
      throw new LedgerError(
        "VALIDATION",
        `Refund ${formatRefundNumber(refund.n)} paid back part of this payment. Void the refund first, then void the payment.`,
      );
    }
    const label = formatPaymentNumber(p.paymentNumber);
    const reversal = await reverseEntry(tx, companyId, p.journalEntryId, {
      date: opts.date,
      description: `Void of payment ${label}`,
      fromDocument: true,
    });
    // Credit applied later at another rate posted its own exchange difference: undo those too.
    const applied = await tx
      .select({ fxEntryId: paymentAllocations.fxEntryId })
      .from(paymentAllocations)
      .where(eq(paymentAllocations.paymentId, paymentId));
    for (const fxEntryId of new Set(applied.map((a) => a.fxEntryId))) {
      if (!fxEntryId) continue;
      await reverseEntry(tx, companyId, fxEntryId, {
        date: opts.date,
        description: `Void of payment ${label}: exchange difference`,
        fromDocument: true,
      });
    }
    await tx
      .update(customerPayments)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(customerPayments.id, paymentId));
    await writeAudit(tx, {
      companyId,
      entityType: "customer_payment",
      entityId: paymentId,
      action: "void",
      details: { paymentNumber: p.paymentNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getPayment(db, companyId, paymentId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getPayment(db: Executor, companyId: number, paymentId: number) {
  const [r] = await db
    .select({
      payment: customerPayments,
      customerName: customers.name,
      depositAccount: { id: accounts.id, code: accounts.code, name: accounts.name },
    })
    .from(customerPayments)
    .innerJoin(customers, eq(customers.id, customerPayments.customerId))
    .innerJoin(accounts, eq(accounts.id, customerPayments.depositAccountId))
    .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.id, paymentId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Payment ${paymentId} not found.`);
  const allocations = await db
    .select({
      invoiceId: paymentAllocations.invoiceId,
      invoiceNumber: invoices.invoiceNumber,
      issueDate: invoices.issueDate,
      invoiceTotal: invoices.total,
      amount: paymentAllocations.amount,
      /** The invoice's booked value this settled, and what the payment's share was worth. */
      baseAmount: paymentAllocations.baseAmount,
      sourceBaseAmount: paymentAllocations.sourceBaseAmount,
      fxEntryId: paymentAllocations.fxEntryId,
      appliedDate: paymentAllocations.appliedDate,
    })
    .from(paymentAllocations)
    .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
    .where(eq(paymentAllocations.paymentId, paymentId))
    .orderBy(asc(paymentAllocations.appliedDate), asc(invoices.invoiceNumber));
  const refunds = await db
    .select({
      id: customerRefunds.id,
      refundNumber: customerRefunds.refundNumber,
      refundDate: customerRefunds.refundDate,
      status: customerRefunds.status,
      amount: customerRefunds.amount,
    })
    .from(customerRefunds)
    .where(eq(customerRefunds.paymentId, paymentId))
    .orderBy(asc(customerRefunds.refundDate), asc(customerRefunds.id));
  const entryIds = [r.payment.journalEntryId, r.payment.voidEntryId].filter((v): v is number => v !== null);
  const entries = await db
    .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
    .from(journalEntries)
    .where(inArray(journalEntries.id, entryIds));
  const userIds = [r.payment.createdBy, r.payment.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  return {
    ...r.payment,
    label: formatPaymentNumber(r.payment.paymentNumber),
    customerName: r.customerName,
    depositAccount: r.depositAccount,
    allocations: allocations.map((a) => ({ ...a, label: formatInvoiceNumber(a.invoiceNumber) })),
    refunds: refunds.map((r) => ({ ...r, label: formatRefundNumber(r.refundNumber) })),
    applied: toDbAmount(sum(allocations.map((a) => money(a.amount)))),
    refunded: toDbAmount(sum(refunds.filter((r) => r.status === "posted").map((r) => money(r.amount)))),
    /** Credit left to apply or refund (0 for void payments). */
    unusedCredit:
      r.payment.status === "posted"
        ? toDbAmount(
            money(r.payment.amount)
              .minus(sum(allocations.map((a) => money(a.amount))))
              .minus(sum(refunds.filter((x) => x.status === "posted").map((x) => money(x.amount)))),
          )
        : "0.0000",
    journalEntry: entries.find((e) => e.id === r.payment.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === r.payment.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === r.payment.createdBy)?.name ?? null,
    voidedByName: people.find((p) => p.id === r.payment.voidedBy)?.name ?? null,
  };
}
export type PaymentDetail = Awaited<ReturnType<typeof getPayment>>;

export interface PaymentListOptions extends Omit<ListWindow, "limit" | "offset"> {
  customerId?: number;
  search?: string;
  method?: PaymentMethod;
}

function listPaymentsConds(companyId: number, opts: PaymentListOptions): SQL[] {
  const conds: SQL[] = [eq(customerPayments.companyId, companyId)];
  if (opts.customerId) conds.push(eq(customerPayments.customerId, opts.customerId));
  if (opts.method) conds.push(eq(customerPayments.method, opts.method));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const n = Number(search.replace(/^pay-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(customerPayments.paymentNumber, n)] : [];
    conds.push(or(like(customers.name, pattern), like(customerPayments.reference, pattern), ...byNumber)!);
  }
  conds.push(...dateWithin(customerPayments.paymentDate, opts));
  return conds;
}

/** How many rows listPayments would return with no limit. */
export async function countPayments(db: Executor, companyId: number, opts: PaymentListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(customerPayments)
    .innerJoin(customers, eq(customers.id, customerPayments.customerId))
    .where(and(...listPaymentsConds(companyId, opts)));
  return Number(row.n);
}

export async function listPayments(
  db: Executor,
  companyId: number,
  opts: PaymentListOptions & ListWindow = {},
) {
  const conds = listPaymentsConds(companyId, opts);
  const rows = await db
    .select({
      id: customerPayments.id,
      paymentNumber: customerPayments.paymentNumber,
      status: customerPayments.status,
      paymentDate: customerPayments.paymentDate,
      method: customerPayments.method,
      reference: customerPayments.reference,
      amount: customerPayments.amount,
      currency: customerPayments.currency,
      exchangeRate: customerPayments.exchangeRate,
      baseAmount: customerPayments.baseAmount,
      unused: paymentUnusedSql,
      customerId: customerPayments.customerId,
      customerName: customers.name,
      depositAccountName: accounts.name,
    })
    .from(customerPayments)
    .innerJoin(customers, eq(customers.id, customerPayments.customerId))
    .innerJoin(accounts, eq(accounts.id, customerPayments.depositAccountId))
    .where(and(...conds))
    .orderBy(desc(customerPayments.paymentDate), desc(customerPayments.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  // The invoices each payment was applied to (a payment's allocations never change).
  const applied =
    rows.length === 0
      ? []
      : await db
          .selectDistinct({ paymentId: paymentAllocations.paymentId, invoiceId: invoices.id, invoiceNumber: invoices.invoiceNumber })
          .from(paymentAllocations)
          .innerJoin(invoices, eq(invoices.id, paymentAllocations.invoiceId))
          .where(
            and(
              eq(invoices.companyId, companyId),
              inArray(
                paymentAllocations.paymentId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .orderBy(asc(invoices.invoiceNumber));
  return rows.map((r) => ({
    ...r,
    label: formatPaymentNumber(r.paymentNumber),
    appliedTo: applied
      .filter((a) => a.paymentId === r.id)
      .map((a) => ({ id: a.invoiceId, label: formatInvoiceNumber(a.invoiceNumber) })),
    unused: r.status === "posted" ? toDbAmount(money(r.unused)) : "0.0000",
  }));
}

/** Issued invoices of a customer with something still due, oldest first. */
export async function openInvoices(db: Executor, companyId: number, customerId: number) {
  const rows = await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      issueDate: invoices.issueDate,
      dueDate: invoices.dueDate,
      total: invoices.total,
      currency: invoices.currency,
      exchangeRate: invoices.exchangeRate,
      paid: paidSql,
    })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.customerId, customerId), eq(invoices.status, "issued")))
    .orderBy(asc(invoices.issueDate), asc(invoices.invoiceNumber));
  return rows
    .map((r) => ({
      ...r,
      label: formatInvoiceNumber(r.invoiceNumber),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(money(r.total).minus(r.paid)),
    }))
    .filter((r) => money(r.balance).gt(0));
}

/** Posted payments applied to one invoice (for the invoice page). */
export async function paymentsForInvoice(db: Executor, companyId: number, invoiceId: number) {
  const rows = await db
    .select({
      id: customerPayments.id,
      paymentNumber: customerPayments.paymentNumber,
      paymentDate: customerPayments.paymentDate,
      method: customerPayments.method,
      status: customerPayments.status,
      amount: paymentAllocations.amount,
      appliedDate: paymentAllocations.appliedDate,
    })
    .from(paymentAllocations)
    .innerJoin(customerPayments, eq(customerPayments.id, paymentAllocations.paymentId))
    .where(and(eq(paymentAllocations.invoiceId, invoiceId), eq(customerPayments.companyId, companyId)))
    .orderBy(asc(paymentAllocations.appliedDate), asc(customerPayments.id));
  return rows.map((r) => ({ ...r, label: formatPaymentNumber(r.paymentNumber) }));
}

/** The payment a journal entry was posted for (on record or void), if any. */
export async function findPaymentForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: customerPayments.id, paymentNumber: customerPayments.paymentNumber, status: customerPayments.status })
    .from(customerPayments)
    .where(
      and(
        eq(customerPayments.companyId, companyId),
        or(eq(customerPayments.journalEntryId, entryId), eq(customerPayments.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatPaymentNumber(row.paymentNumber) } : null;
}

/**
 * Receivable balance in the ledger vs what the documents say: unpaid
 * invoices minus the customer credit not yet used (unapplied payments and
 * credit notes). In base currency: foreign documents count at the value they
 * were booked at.
 */
export async function receivablesCheck(db: Executor, companyId: number) {
  const [company] = await db
    .select({ receivableAccountId: companies.receivableAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const [owed] = await db
    .select({ total: sql<string>`COALESCE(SUM(${invoices.baseTotal} - ${invoiceSettledBaseSql}), 0)` })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.status, "issued")));
  const [payCredit] = await db
    .select({ total: sql<string>`COALESCE(SUM(${paymentUnusedBaseSql}), 0)` })
    .from(customerPayments)
    .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.status, "posted")));
  const [noteCredit] = await db
    .select({ total: sql<string>`COALESCE(SUM(${creditNoteUnusedBaseSql}), 0)` })
    .from(creditNotes)
    .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.status, "issued")));
  let ledger = money(0);
  if (company?.receivableAccountId) {
    ledger = money(await accountNet(db, companyId, company.receivableAccountId));
  }
  const unpaid = money(owed.total);
  const credit = money(payCredit.total).plus(noteCredit.total);
  const expected = unpaid.minus(credit);
  return {
    ledgerBalance: toDbAmount(ledger),
    unpaidInvoices: toDbAmount(unpaid),
    unusedCredit: toDbAmount(credit),
    difference: toDbAmount(ledger.minus(expected)),
    matches: ledger.eq(expected),
  };
}
