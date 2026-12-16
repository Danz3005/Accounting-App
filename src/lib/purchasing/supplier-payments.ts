import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  bills,
  companies,
  journalEntries,
  supplierCredits,
  supplierPaymentAllocations,
  supplierPayments,
  supplierRefunds,
  suppliers,
  users,
  PAYMENT_METHODS,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { accountNet } from "@/lib/inventory/module";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { allocateBase, bankSide, exchangeLine } from "@/lib/currency/settlement";
import { formatBillNumber } from "./bills";
import {
  billPaidBaseSql,
  billPaidSql,
  supplierCreditUnusedBaseSql,
  supplierPaymentUnusedBaseSql,
  supplierPaymentUnusedSql,
} from "./settled";

// Supplier payments: money paid to suppliers and applied to posted bills.
// Recording one posts Dr Accounts Payable / Cr cash or bank straight away;
// a payment is corrected only by voiding it (a reversing entry). A bill never
// takes more than its balance; part-payments are fine. Part of the amount (or
// all of it, for a prepayment) may stay unapplied: that is supplier credit,
// still in payables, applied to bills later or refunded by the supplier (see
// credits.ts). Bills themselves are never changed by payments.
// A foreign supplier is paid in their currency, from an account in that
// currency or the base currency: Accounts Payable is debited at the bills'
// booked value (plus any credit at the payment's own rate), the bank credited
// with what was paid, and the difference is the realised exchange gain or loss.

export function formatSupplierPaymentNumber(n: number | null | undefined): string {
  return `BP-${String(n ?? 0).padStart(4, "0")}`;
}

const paymentInput = z.object({
  supplierId: z.coerce.number({ message: "Choose a supplier" }).int().positive("Choose a supplier"),
  paymentDate: z.string().refine(isIsoDate, "Enter a valid payment date"),
  paidFromAccountId: z.coerce
    .number({ message: "Choose where the money came from" })
    .int()
    .positive("Choose where the money came from"),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  amount: z.union([z.string(), z.number()]),
  /** Foreign-currency suppliers. From an account in their currency: the rate (blank = the rate table's). */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  /** From a base-currency account: the base amount that left it (blank = at the rate table's rate). */
  baseAmount: z.union([z.string(), z.number()]).nullish(),
  allocations: z
    .array(z.object({ billId: z.coerce.number().int().positive(), amount: z.union([z.string(), z.number()]).nullish() }))
    .max(200, "A payment can be applied to at most 200 bills"),
});
export type SupplierPaymentInput = z.input<typeof paymentInput>;

async function assertPaidFromAccount(tx: Tx, companyId: number, accountId: number, receivableId: number | null) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose where the money came from.");
  if (a.type !== "asset" || !a.isPostable || !a.isActive || a.isControl || a.id === receivableId) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} can't pay suppliers. Choose a cash or bank account.`);
  }
  return a;
}

/**
 * Locks the bills that money is being applied to and checks each can take its
 * amount: same supplier, posted, dated on or before `date`, and not beyond its
 * balance. Errors are reported per row (by allocation index).
 */
export async function lockOpenBills(
  tx: Tx,
  companyId: number,
  supplierId: number,
  date: string,
  allocs: Array<{ billId: number; amount: ReturnType<typeof money>; row: number }>,
  lineErrors: Record<number, string> = {},
) {
  if (allocs.length === 0) return [];
  const rows = await tx
    .select({
      id: bills.id,
      supplierId: bills.supplierId,
      status: bills.status,
      billNumber: bills.billNumber,
      billDate: bills.billDate,
      total: bills.total,
      baseTotal: bills.baseTotal,
    })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), inArray(bills.id, allocs.map((a) => a.billId))))
    .for("update");
  const settled = rows.length
    ? await tx
        .select({ id: bills.id, paid: billPaidSql, paidBase: billPaidBaseSql })
        .from(bills)
        .where(inArray(bills.id, rows.map((r) => r.id)))
    : [];
  for (const a of allocs) {
    const bill = rows.find((r) => r.id === a.billId);
    const label = bill ? formatBillNumber(bill.billNumber) : "";
    if (!bill || bill.supplierId !== supplierId) lineErrors[a.row] = "Not a bill of this supplier";
    else if (bill.status !== "posted") lineErrors[a.row] = `${label} is ${bill.status === "void" ? "void" : "not posted"}`;
    else if (date < bill.billDate) lineErrors[a.row] = `The date is before ${label}`;
    else {
      const due = money(bill.total).minus(settled.find((p) => p.id === bill.id)?.paid ?? 0);
      if (a.amount.gt(due)) lineErrors[a.row] = `Only ${formatMoney(due)} is due on ${label}`;
    }
  }
  if (Object.keys(lineErrors).length) {
    throw new LedgerError("OVERPAYMENT", "Some bills can't take these amounts.", { lineErrors });
  }
  // With what is still open of each bill, in its currency and at its booked base value.
  return rows.map((r) => {
    const p = settled.find((x) => x.id === r.id);
    return {
      ...r,
      left: money(r.total).minus(p?.paid ?? 0),
      leftBase: money(r.baseTotal).minus(p?.paidBase ?? 0),
    };
  });
}

/**
 * Records a supplier payment and posts it. Allocations (by index) may add up
 * to less than the amount: the rest stays with the supplier as credit.
 */
export async function recordSupplierPayment(db: Executor, companyId: number, input: SupplierPaymentInput) {
  const parsed = paymentInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const amount = parseQuantityLike(d.amount);
  if (!amount || amount.lte(0)) throw new LedgerError("VALIDATION", "Enter the amount paid (above zero).");
  if (amount.decimalPlaces() > 2) throw new LedgerError("VALIDATION", "Amounts are in cents (2 decimals).");

  const lineErrors: Record<number, string> = {};
  const allocs: Array<{ billId: number; amount: ReturnType<typeof money>; row: number }> = [];
  d.allocations.forEach((a, i) => {
    if (String(a.amount ?? "").trim() === "") return;
    const amt = parseQuantityLike(a.amount);
    if (!amt || amt.decimalPlaces() > 2) lineErrors[i] = "Enter an amount in cents (2 decimals)";
    else if (!amt.isZero()) allocs.push({ billId: a.billId, amount: amt, row: i });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some amounts are invalid.", { lineErrors });
  if (new Set(allocs.map((a) => a.billId)).size !== allocs.length) {
    throw new LedgerError("VALIDATION", "Each bill can appear only once.");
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
    if (!company.payableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Payable account in Bill settings first.");
    }
    const [supplier] = await tx
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, d.supplierId)));
    if (!supplier) throw new LedgerError("VALIDATION", "Choose a supplier.");
    const paidFrom = await assertPaidFromAccount(tx, companyId, d.paidFromAccountId, company.receivableAccountId);

    const rows = await lockOpenBills(tx, companyId, supplier.id, d.paymentDate, allocs, lineErrors);
    // What the money was worth in base currency, what the bills were booked
    // at, and the realised exchange difference between the two.
    const bank = await bankSide(tx, companyId, {
      currency: supplier.currency,
      account: paidFrom,
      date: d.paymentDate,
      amount,
      typedRate: d.exchangeRate,
      typedBaseAmount: d.baseAmount,
    });
    const split = allocateBase(
      { total: amount, baseTotal: bank.baseAmount, left: amount, leftBase: bank.baseAmount },
      allocs.map((a) => ({ amount: a.amount, target: rows.find((r) => r.id === a.billId)! })),
    );
    // Paying less base value than the bills were booked at is a gain.
    const gain = split.targetBase.minus(split.sourceBase);
    const unapplied = amount.minus(applied);

    const paymentNumber = company.nextSupplierPaymentNumber;
    const label = formatSupplierPaymentNumber(paymentNumber);
    const billLabels = allocs.map((a) => formatBillNumber(rows.find((r) => r.id === a.billId)!.billNumber));
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: d.paymentDate,
        description: `Supplier payment ${label}: ${supplier.name}`.slice(0, 500),
        reference: (d.reference ? `${label} / ${d.reference}` : label).slice(0, 100),
        lines: [
          {
            accountId: company.payableAccountId,
            // The bills at their booked value, plus any credit at the payment's own rate.
            debit: toDbAmount(split.targetBase.plus(split.sourceLeftBase)),
            memo: [...billLabels, ...(unapplied.gt(0) ? [`credit ${formatMoney(unapplied)}`] : [])].join(", ").slice(0, 500),
            ...(supplier.currency ? { currency: supplier.currency, foreignAmount: toDbAmount(amount) } : {}),
          },
          { accountId: d.paidFromAccountId, credit: toDbAmount(bank.baseAmount), memo: supplier.name.slice(0, 500), ...bank.bankLine },
          ...exchangeLine(company, gain, `Exchange difference ${label}`),
        ],
      },
      { post: true, fx: true },
    );
    const actor = currentActor()?.userId ?? null;
    const [{ id }] = await tx
      .insert(supplierPayments)
      .values({
        companyId,
        paymentNumber,
        supplierId: supplier.id,
        paymentDate: d.paymentDate,
        paidFromAccountId: d.paidFromAccountId,
        method: d.method,
        reference: d.reference || null,
        notes: d.notes || null,
        amount: toDbAmount(amount),
        currency: supplier.currency,
        exchangeRate: bank.rate,
        baseAmount: toDbAmount(bank.baseAmount),
        journalEntryId: entry.id,
        createdBy: actor,
      })
      .$returningId();
    if (allocs.length) {
      await tx.insert(supplierPaymentAllocations).values(
        allocs.map((a, i) => ({
          paymentId: id,
          billId: a.billId,
          amount: toDbAmount(a.amount),
          // The booked value of the bill this settles, and what the payment's share was worth.
          baseAmount: toDbAmount(split.parts[i].targetBase),
          sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
          appliedDate: d.paymentDate,
          createdBy: actor,
        })),
      );
    }
    await tx
      .update(companies)
      .set({ nextSupplierPaymentNumber: paymentNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_payment",
      entityId: id,
      action: "post",
      details: {
        paymentNumber,
        amount: toDbAmount(amount),
        bills: billLabels,
        unapplied: toDbAmount(unapplied),
        journalEntryId: entry.id,
        ...(supplier.currency
          ? { currency: supplier.currency, rate: bank.rate, baseAmount: toDbAmount(bank.baseAmount), exchangeDifference: toDbAmount(gain) }
          : {}),
      },
    });
    return id;
  });
  return getSupplierPayment(db, companyId, id);
}

/** Voids a supplier payment: posts the reversal and reopens the bills it paid. Not while a refund paid part of it back. */
export async function voidSupplierPayment(db: Executor, companyId: number, paymentId: number, opts: { date: string }) {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [p] = await tx
      .select()
      .from(supplierPayments)
      .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.id, paymentId)))
      .for("update");
    if (!p) throw new LedgerError("NOT_FOUND", `Supplier payment ${paymentId} not found.`);
    if (p.status === "void") throw new LedgerError("ALREADY_REVERSED", "This payment is already void.");
    if (opts.date < p.paymentDate) throw new LedgerError("VALIDATION", "The void date cannot be before the payment date.");
    const [refund] = await tx
      .select({ n: supplierRefunds.refundNumber })
      .from(supplierRefunds)
      .where(and(eq(supplierRefunds.paymentId, paymentId), eq(supplierRefunds.status, "posted")))
      .limit(1);
    if (refund) {
      throw new LedgerError(
        "VALIDATION",
        `Refund SRF-${String(refund.n).padStart(4, "0")} paid back part of this payment. Void the refund first, then void the payment.`,
      );
    }
    const label = formatSupplierPaymentNumber(p.paymentNumber);
    const reversal = await reverseEntry(tx, companyId, p.journalEntryId, {
      date: opts.date,
      description: `Void of supplier payment ${label}`,
      fromDocument: true,
    });
    // Credit applied later at another rate posted its own exchange difference: undo those too.
    const applied = await tx
      .select({ fxEntryId: supplierPaymentAllocations.fxEntryId })
      .from(supplierPaymentAllocations)
      .where(eq(supplierPaymentAllocations.paymentId, paymentId));
    for (const fxEntryId of new Set(applied.map((a) => a.fxEntryId))) {
      if (!fxEntryId) continue;
      await reverseEntry(tx, companyId, fxEntryId, {
        date: opts.date,
        description: `Void of supplier payment ${label}: exchange difference`,
        fromDocument: true,
      });
    }
    await tx
      .update(supplierPayments)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(supplierPayments.id, paymentId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_payment",
      entityId: paymentId,
      action: "void",
      details: { paymentNumber: p.paymentNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getSupplierPayment(db, companyId, paymentId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export async function getSupplierPayment(db: Executor, companyId: number, paymentId: number) {
  const [r] = await db
    .select({
      payment: supplierPayments,
      supplierName: suppliers.name,
      paidFromAccount: { id: accounts.id, code: accounts.code, name: accounts.name },
    })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .innerJoin(accounts, eq(accounts.id, supplierPayments.paidFromAccountId))
    .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.id, paymentId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Supplier payment ${paymentId} not found.`);
  const allocations = await db
    .select({
      billId: supplierPaymentAllocations.billId,
      billNumber: bills.billNumber,
      billDate: bills.billDate,
      supplierReference: bills.supplierReference,
      billTotal: bills.total,
      amount: supplierPaymentAllocations.amount,
      /** The bill's booked value this settled, and what the payment's share was worth. */
      baseAmount: supplierPaymentAllocations.baseAmount,
      sourceBaseAmount: supplierPaymentAllocations.sourceBaseAmount,
      fxEntryId: supplierPaymentAllocations.fxEntryId,
      appliedDate: supplierPaymentAllocations.appliedDate,
    })
    .from(supplierPaymentAllocations)
    .innerJoin(bills, eq(bills.id, supplierPaymentAllocations.billId))
    .where(eq(supplierPaymentAllocations.paymentId, paymentId))
    .orderBy(asc(supplierPaymentAllocations.appliedDate), asc(bills.billNumber));
  const refunds = await db
    .select({
      id: supplierRefunds.id,
      refundNumber: supplierRefunds.refundNumber,
      refundDate: supplierRefunds.refundDate,
      status: supplierRefunds.status,
      amount: supplierRefunds.amount,
    })
    .from(supplierRefunds)
    .where(eq(supplierRefunds.paymentId, paymentId))
    .orderBy(asc(supplierRefunds.refundDate), asc(supplierRefunds.id));
  const entryIds = [r.payment.journalEntryId, r.payment.voidEntryId].filter((v): v is number => v !== null);
  const entries = await db
    .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
    .from(journalEntries)
    .where(and(eq(journalEntries.companyId, companyId), inArray(journalEntries.id, entryIds)));
  const userIds = [r.payment.createdBy, r.payment.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  return {
    ...r.payment,
    label: formatSupplierPaymentNumber(r.payment.paymentNumber),
    supplierName: r.supplierName,
    paidFromAccount: r.paidFromAccount,
    allocations: allocations.map((a) => ({ ...a, label: formatBillNumber(a.billNumber) })),
    refunds: refunds.map((x) => ({ ...x, label: `SRF-${String(x.refundNumber).padStart(4, "0")}` })),
    applied: toDbAmount(sum(allocations.map((a) => money(a.amount)))),
    refunded: toDbAmount(sum(refunds.filter((x) => x.status === "posted").map((x) => money(x.amount)))),
    /** Credit left to apply or get refunded (0 for void payments). */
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
export type SupplierPaymentDetail = Awaited<ReturnType<typeof getSupplierPayment>>;

export interface SupplierPaymentListOptions extends Omit<ListWindow, "limit" | "offset"> {
  supplierId?: number;
  search?: string;
  method?: (typeof PAYMENT_METHODS)[number];
}

function listSupplierPaymentsConds(companyId: number, opts: SupplierPaymentListOptions): SQL[] {
  const conds: SQL[] = [eq(supplierPayments.companyId, companyId)];
  if (opts.supplierId) conds.push(eq(supplierPayments.supplierId, opts.supplierId));
  if (opts.method) conds.push(eq(supplierPayments.method, opts.method));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const n = Number(search.replace(/^bp-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(supplierPayments.paymentNumber, n)] : [];
    conds.push(or(like(suppliers.name, pattern), like(supplierPayments.reference, pattern), ...byNumber)!);
  }
  conds.push(...dateWithin(supplierPayments.paymentDate, opts));
  return conds;
}

/** How many rows listSupplierPayments would return with no limit. */
export async function countSupplierPayments(db: Executor, companyId: number, opts: SupplierPaymentListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .where(and(...listSupplierPaymentsConds(companyId, opts)));
  return Number(row.n);
}

export async function listSupplierPayments(
  db: Executor,
  companyId: number,
  opts: SupplierPaymentListOptions & ListWindow = {},
) {
  const conds = listSupplierPaymentsConds(companyId, opts);
  const rows = await db
    .select({
      id: supplierPayments.id,
      paymentNumber: supplierPayments.paymentNumber,
      status: supplierPayments.status,
      paymentDate: supplierPayments.paymentDate,
      method: supplierPayments.method,
      reference: supplierPayments.reference,
      amount: supplierPayments.amount,
      currency: supplierPayments.currency,
      exchangeRate: supplierPayments.exchangeRate,
      baseAmount: supplierPayments.baseAmount,
      supplierId: supplierPayments.supplierId,
      supplierName: suppliers.name,
      unused: supplierPaymentUnusedSql,
      paidFromAccountName: accounts.name,
    })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .innerJoin(accounts, eq(accounts.id, supplierPayments.paidFromAccountId))
    .where(and(...conds))
    .orderBy(desc(supplierPayments.paymentDate), desc(supplierPayments.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  // The bills each payment was applied to (a payment's allocations never change).
  const applied =
    rows.length === 0
      ? []
      : await db
          .selectDistinct({ paymentId: supplierPaymentAllocations.paymentId, billId: bills.id, billNumber: bills.billNumber })
          .from(supplierPaymentAllocations)
          .innerJoin(bills, eq(bills.id, supplierPaymentAllocations.billId))
          .where(
            and(
              eq(bills.companyId, companyId),
              inArray(
                supplierPaymentAllocations.paymentId,
                rows.map((r) => r.id),
              ),
            ),
          )
          .orderBy(asc(bills.billNumber));
  return rows.map((r) => ({
    ...r,
    label: formatSupplierPaymentNumber(r.paymentNumber),
    appliedTo: applied
      .filter((a) => a.paymentId === r.id)
      .map((a) => ({ id: a.billId, label: formatBillNumber(a.billNumber) })),
    /** Credit left to apply or get refunded (0 for void payments). */
    unused: r.status === "posted" ? toDbAmount(money(r.unused)) : "0.0000",
  }));
}

/** Posted bills of a supplier with something still due, oldest first. */
export async function openBills(db: Executor, companyId: number, supplierId: number) {
  const rows = await db
    .select({
      id: bills.id,
      billNumber: bills.billNumber,
      billDate: bills.billDate,
      dueDate: bills.dueDate,
      supplierReference: bills.supplierReference,
      total: bills.total,
      currency: bills.currency,
      exchangeRate: bills.exchangeRate,
      paid: billPaidSql,
    })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.supplierId, supplierId), eq(bills.status, "posted")))
    .orderBy(asc(bills.dueDate), asc(bills.billNumber));
  return rows
    .map((r) => ({
      ...r,
      label: formatBillNumber(r.billNumber),
      paid: toDbAmount(money(r.paid)),
      balance: toDbAmount(money(r.total).minus(r.paid)),
    }))
    .filter((r) => money(r.balance).gt(0));
}

/** Payments applied to one bill (for the bill page), void ones included. */
export async function paymentsForBill(db: Executor, companyId: number, billId: number) {
  const rows = await db
    .select({
      id: supplierPayments.id,
      paymentNumber: supplierPayments.paymentNumber,
      paymentDate: supplierPayments.paymentDate,
      method: supplierPayments.method,
      status: supplierPayments.status,
      amount: supplierPaymentAllocations.amount,
      appliedDate: supplierPaymentAllocations.appliedDate,
    })
    .from(supplierPaymentAllocations)
    .innerJoin(supplierPayments, eq(supplierPayments.id, supplierPaymentAllocations.paymentId))
    .where(and(eq(supplierPaymentAllocations.billId, billId), eq(supplierPayments.companyId, companyId)))
    .orderBy(asc(supplierPaymentAllocations.appliedDate), asc(supplierPayments.id));
  return rows.map((r) => ({ ...r, label: formatSupplierPaymentNumber(r.paymentNumber) }));
}

/** The supplier payment a journal entry was posted for (on record or void), if any. */
export async function findSupplierPaymentForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: supplierPayments.id, paymentNumber: supplierPayments.paymentNumber, status: supplierPayments.status })
    .from(supplierPayments)
    .where(
      and(
        eq(supplierPayments.companyId, companyId),
        or(eq(supplierPayments.journalEntryId, entryId), eq(supplierPayments.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatSupplierPaymentNumber(row.paymentNumber) } : null;
}

/**
 * Accounts Payable in the ledger vs what the documents say: unpaid bills
 * minus the supplier credit not yet used (unapplied payments and credit
 * notes). In base currency: foreign documents count at the value they were
 * booked at.
 */
export async function payablesCheck(db: Executor, companyId: number) {
  const [company] = await db
    .select({ payableAccountId: companies.payableAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const [owed] = await db
    .select({ total: sql<string>`COALESCE(SUM(${bills.baseTotal} - ${billPaidBaseSql}), 0)` })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.status, "posted")));
  const [payCredit] = await db
    .select({ total: sql<string>`COALESCE(SUM(${supplierPaymentUnusedBaseSql}), 0)` })
    .from(supplierPayments)
    .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.status, "posted")));
  const [noteCredit] = await db
    .select({ total: sql<string>`COALESCE(SUM(${supplierCreditUnusedBaseSql}), 0)` })
    .from(supplierCredits)
    .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.status, "posted")));
  // A liability: its balance is credits minus debits.
  const ledger = company?.payableAccountId
    ? money(await accountNet(db, companyId, company.payableAccountId)).neg()
    : money(0);
  const unpaid = money(owed.total);
  const credit = money(payCredit.total).plus(noteCredit.total);
  const expected = unpaid.minus(credit);
  return {
    ledgerBalance: toDbAmount(ledger),
    unpaidBills: toDbAmount(unpaid),
    unusedCredit: toDbAmount(credit),
    difference: toDbAmount(ledger.minus(expected)),
    matches: ledger.eq(expected),
  };
}
