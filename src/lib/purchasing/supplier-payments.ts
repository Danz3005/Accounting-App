import { and, asc, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  bills,
  companies,
  journalEntries,
  supplierPaymentAllocations,
  supplierPayments,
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
import { billPaidBaseSql, billPaidSql, formatBillNumber } from "./bills";

// Supplier payments: money paid to suppliers and applied to posted bills.
// Recording one posts Dr Accounts Payable / Cr cash or bank straight away;
// a payment is corrected only by voiding it (a reversing entry). The whole
// amount must be applied: paying more than a bill's balance is refused,
// part-payments are fine. Bills themselves are never changed by payments.
// A foreign supplier is paid in their currency, from an account in that
// currency or the base currency: Accounts Payable is debited at the bills'
// booked value, the bank credited with what was paid, and the difference is
// the realised exchange gain or loss.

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

/** Paid per bill, in the bill's currency and at its booked base value (posted payments only). */
async function paidByBill(db: Executor, billIds: number[]): Promise<Map<number, { paid: string; paidBase: string }>> {
  if (billIds.length === 0) return new Map();
  const rows = await db
    .select({
      billId: supplierPaymentAllocations.billId,
      paid: sql<string>`SUM(${supplierPaymentAllocations.amount})`,
      paidBase: sql<string>`SUM(${supplierPaymentAllocations.baseAmount})`,
    })
    .from(supplierPaymentAllocations)
    .innerJoin(supplierPayments, eq(supplierPayments.id, supplierPaymentAllocations.paymentId))
    .where(and(inArray(supplierPaymentAllocations.billId, billIds), eq(supplierPayments.status, "posted")))
    .groupBy(supplierPaymentAllocations.billId);
  return new Map(rows.map((r) => [r.billId, { paid: r.paid, paidBase: r.paidBase }]));
}

/** Records a supplier payment and posts it. Allocations (by index) must add up to the amount. */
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
  if (allocs.length === 0) throw new LedgerError("VALIDATION", "Apply the payment to at least one bill.");
  if (new Set(allocs.map((a) => a.billId)).size !== allocs.length) {
    throw new LedgerError("VALIDATION", "Each bill can appear only once.");
  }
  const applied = sum(allocs.map((a) => a.amount));
  if (!applied.eq(amount)) {
    throw new LedgerError(
      "OVERPAYMENT",
      applied.lt(amount)
        ? `${formatMoney(amount.minus(applied))} of the payment is not applied to a bill. The whole amount must be applied.`
        : `The amounts applied (${formatMoney(applied)}) are more than the payment (${formatMoney(amount)}).`,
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
    const paid = await paidByBill(tx, rows.map((r) => r.id));
    for (const a of allocs) {
      const bill = rows.find((r) => r.id === a.billId);
      const label = bill ? formatBillNumber(bill.billNumber) : "";
      if (!bill || bill.supplierId !== supplier.id) lineErrors[a.row] = "Not a bill of this supplier";
      else if (bill.status !== "posted") lineErrors[a.row] = `${label} is ${bill.status === "void" ? "void" : "not posted"}`;
      else if (d.paymentDate < bill.billDate) lineErrors[a.row] = `The payment date is before ${label}`;
      else {
        const due = money(bill.total).minus(paid.get(bill.id)?.paid ?? 0);
        if (a.amount.gt(due)) lineErrors[a.row] = `Only ${formatMoney(due)} is due on ${label}`;
      }
    }
    if (Object.keys(lineErrors).length) {
      throw new LedgerError("OVERPAYMENT", "Some bills can't take these amounts.", { lineErrors });
    }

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
    const open = (billId: number) => {
      const bill = rows.find((r) => r.id === billId)!;
      const p = paid.get(billId);
      return {
        total: bill.total,
        baseTotal: bill.baseTotal,
        left: money(bill.total).minus(p?.paid ?? 0),
        leftBase: money(bill.baseTotal).minus(p?.paidBase ?? 0),
      };
    };
    const split = allocateBase(
      { total: amount, baseTotal: bank.baseAmount, left: amount, leftBase: bank.baseAmount },
      allocs.map((a) => ({ amount: a.amount, target: open(a.billId) })),
    );
    // Paying less base value than the bills were booked at is a gain.
    const gain = split.targetBase.minus(bank.baseAmount);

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
            debit: toDbAmount(split.targetBase),
            memo: billLabels.join(", ").slice(0, 500),
            ...(supplier.currency ? { currency: supplier.currency, foreignAmount: toDbAmount(amount) } : {}),
          },
          { accountId: d.paidFromAccountId, credit: toDbAmount(bank.baseAmount), memo: supplier.name.slice(0, 500), ...bank.bankLine },
          ...exchangeLine(company, gain, `Exchange difference ${label}`),
        ],
      },
      { post: true, fx: true },
    );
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
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await tx.insert(supplierPaymentAllocations).values(
      allocs.map((a, i) => ({
        paymentId: id,
        billId: a.billId,
        amount: toDbAmount(a.amount),
        // The booked value of the bill this settles.
        baseAmount: toDbAmount(split.parts[i].targetBase),
      })),
    );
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

/** Voids a supplier payment: posts the reversal and reopens the bills it paid. */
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
    const label = formatSupplierPaymentNumber(p.paymentNumber);
    const reversal = await reverseEntry(tx, companyId, p.journalEntryId, {
      date: opts.date,
      description: `Void of supplier payment ${label}`,
      fromDocument: true,
    });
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
      /** The bill's booked value this settled. */
      baseAmount: supplierPaymentAllocations.baseAmount,
    })
    .from(supplierPaymentAllocations)
    .innerJoin(bills, eq(bills.id, supplierPaymentAllocations.billId))
    .where(eq(supplierPaymentAllocations.paymentId, paymentId))
    .orderBy(asc(bills.billNumber));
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
    journalEntry: entries.find((e) => e.id === r.payment.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === r.payment.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === r.payment.createdBy)?.name ?? null,
    voidedByName: people.find((p) => p.id === r.payment.voidedBy)?.name ?? null,
  };
}
export type SupplierPaymentDetail = Awaited<ReturnType<typeof getSupplierPayment>>;

export async function listSupplierPayments(
  db: Executor,
  companyId: number,
  opts: { supplierId?: number; search?: string; limit?: number } = {},
) {
  const conds: SQL[] = [eq(supplierPayments.companyId, companyId)];
  if (opts.supplierId) conds.push(eq(supplierPayments.supplierId, opts.supplierId));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const n = Number(search.replace(/^bp-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(supplierPayments.paymentNumber, n)] : [];
    conds.push(or(like(suppliers.name, pattern), like(supplierPayments.reference, pattern), ...byNumber)!);
  }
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
    })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .where(and(...conds))
    .orderBy(desc(supplierPayments.paymentDate), desc(supplierPayments.id))
    .limit(opts.limit ?? 500);
  return rows.map((r) => ({ ...r, label: formatSupplierPaymentNumber(r.paymentNumber) }));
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
    })
    .from(supplierPaymentAllocations)
    .innerJoin(supplierPayments, eq(supplierPayments.id, supplierPaymentAllocations.paymentId))
    .where(and(eq(supplierPaymentAllocations.billId, billId), eq(supplierPayments.companyId, companyId)))
    .orderBy(asc(supplierPayments.paymentDate), asc(supplierPayments.id));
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
 * Accounts Payable in the ledger vs what unpaid bills say is owed, in base
 * currency: foreign bills count at the value they were booked at.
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
  // A liability: its balance is credits minus debits.
  const ledger = company?.payableAccountId
    ? money(await accountNet(db, companyId, company.payableAccountId)).neg()
    : money(0);
  const unpaid = money(owed.total);
  return {
    ledgerBalance: toDbAmount(ledger),
    unpaidBills: toDbAmount(unpaid),
    difference: toDbAmount(ledger.minus(unpaid)),
    matches: ledger.eq(unpaid),
  };
}
