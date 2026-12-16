import { and, asc, desc, eq, inArray, like, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  supplierCreditAllocations,
  supplierCredits,
  supplierPayments,
  supplierRefunds,
  suppliers,
  journalEntries,
  supplierPaymentAllocations,
  users,
  PAYMENT_METHODS,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { countAll, dateWithin, type ListWindow } from "@/lib/list-query";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { assertOpenPeriod } from "@/lib/inventory/moves";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { baseShare } from "@/lib/currency/convert";
import { allocateBase, bankSide, exchangeLine } from "@/lib/currency/settlement";
import { formatBillNumber, formatSupplierCreditNumber } from "./bills";
import {
  supplierCreditUnusedBaseSql,
  supplierCreditUnusedSql,
  supplierPaymentUnusedBaseSql,
  supplierPaymentUnusedSql,
} from "./settled";
import { formatSupplierPaymentNumber, lockOpenBills } from "./supplier-payments";

// Supplier credit: the part of a supplier payment not applied to bills, and
// the part of a posted supplier credit note not yet used. It stays in
// Accounts Payable (it is money the supplier owes back), so:
// - applying it to a bill posts nothing: it only adds an allocation row,
//   dated, so aged payables can be rebuilt as of any date. For a supplier in
//   a foreign currency the credit and the bill may be carried at different
//   rates: then the exchange difference (and only that) is posted, payable
//   against the exchange gain/loss account;
// - a refund from the supplier posts Dr bank / Cr payable (a refund document,
//   voided to correct).
// unused = amount - allocations - posted refunds, never below zero.

/** SRF-0001 */
export function formatSupplierRefundNumber(n: number | null | undefined): string {
  return `SRF-${String(n ?? 0).padStart(4, "0")}`;
}

export type SupplierCreditSourceType = "payment" | "credit_note";
export interface SupplierCreditSource {
  type: SupplierCreditSourceType;
  id: number;
}

/** "payment:12" or "credit-note:5", as used in URLs and forms. */
export function parseSupplierCreditSource(text: string | null | undefined): SupplierCreditSource | null {
  const m = /^(payment|credit-note):(\d{1,18})$/.exec(String(text ?? "").trim());
  if (!m) return null;
  return { type: m[1] === "payment" ? "payment" : "credit_note", id: Number(m[2]) };
}
export function supplierCreditSourceKey(s: SupplierCreditSource): string {
  return `${s.type === "payment" ? "payment" : "credit-note"}:${s.id}`;
}

export interface SupplierCreditSourceDetail {
  type: SupplierCreditSourceType;
  id: number;
  key: string;
  label: string;
  date: string;
  supplierId: number;
  supplierName: string;
  amount: string;
  unused: string;
  /** The supplier's currency (null = base), and the same two amounts in base currency. */
  currency: string | null;
  baseAmount: string;
  unusedBase: string;
}

/** Locks a credit source and works out what is left of it. */
async function lockSource(tx: Tx, companyId: number, source: SupplierCreditSource): Promise<SupplierCreditSourceDetail> {
  if (source.type === "payment") {
    const [p] = await tx
      .select()
      .from(supplierPayments)
      .where(and(eq(supplierPayments.companyId, companyId), eq(supplierPayments.id, source.id)))
      .for("update");
    if (!p) throw new LedgerError("NOT_FOUND", `Supplier payment ${source.id} not found.`);
    if (p.status !== "posted") throw new LedgerError("VALIDATION", `${formatSupplierPaymentNumber(p.paymentNumber)} is void.`);
    const [{ unused, unusedBase }] = await tx
      .select({ unused: supplierPaymentUnusedSql, unusedBase: supplierPaymentUnusedBaseSql })
      .from(supplierPayments)
      .where(eq(supplierPayments.id, p.id));
    return {
      ...source,
      key: supplierCreditSourceKey(source),
      label: formatSupplierPaymentNumber(p.paymentNumber),
      date: p.paymentDate,
      supplierId: p.supplierId,
      supplierName: "",
      amount: p.amount,
      unused: toDbAmount(money(unused)),
      currency: p.currency,
      baseAmount: p.baseAmount,
      unusedBase: toDbAmount(money(unusedBase)),
    };
  }
  const [c] = await tx
    .select()
    .from(supplierCredits)
    .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.id, source.id)))
    .for("update");
  if (!c) throw new LedgerError("NOT_FOUND", `Supplier credit note ${source.id} not found.`);
  if (c.status !== "posted") {
    throw new LedgerError("VALIDATION", `${formatSupplierCreditNumber(c.creditNumber)} is ${c.status === "void" ? "void" : "a draft"}.`);
  }
  const [{ unused, unusedBase }] = await tx
    .select({ unused: supplierCreditUnusedSql, unusedBase: supplierCreditUnusedBaseSql })
    .from(supplierCredits)
    .where(eq(supplierCredits.id, c.id));
  return {
    ...source,
    key: supplierCreditSourceKey(source),
    label: formatSupplierCreditNumber(c.creditNumber),
    date: c.creditDate,
    supplierId: c.supplierId,
    supplierName: "",
    amount: c.total,
    unused: toDbAmount(money(unused)),
    currency: c.currency,
    baseAmount: c.baseTotal,
    unusedBase: toDbAmount(money(unusedBase)),
  };
}

/**
 * Inserts allocations of a source's credit to bills. The caller holds the
 * company lock and has checked the source; this checks the bills.
 *
 * Each allocation keeps two base values: what it settles of the bill's
 * booked value and what it uses of the credit's. When they differ (a foreign
 * supplier, credit and bill at different rates) the difference is posted
 * on `date` as a realised exchange gain or loss, and the entry is kept on the
 * allocation rows so voiding the payment or credit note reverses it.
 */
export async function allocateSupplierCreditWithinTx(
  tx: Tx,
  company: { id: number; payableAccountId: number | null; fxGainLossAccountId: number | null },
  source: SupplierCreditSourceDetail,
  date: string,
  allocs: Array<{ billId: number; amount: ReturnType<typeof money>; row: number }>,
) {
  const companyId = company.id;
  const rows = await lockOpenBills(tx, companyId, source.supplierId, date, allocs);
  const actor = currentActor()?.userId ?? null;
  if (allocs.length === 0) return { rows, fxEntryId: null, exchangeDifference: money(0) };
  let exchangeDifference = money(0);
  const split = allocateBase(
    { total: source.amount, baseTotal: source.baseAmount, left: source.unused, leftBase: source.unusedBase },
    allocs.map((a) => ({ amount: a.amount, target: rows.find((r) => r.id === a.billId)! })),
  );
  let fxEntryId: number | null = null;
  if (!split.difference.isZero()) {
    if (!company.payableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Payable account in Bill settings first.");
    }
    const billLabels = allocs.map((a) => formatBillNumber(rows.find((r) => r.id === a.billId)!.billNumber));
    // The credit leaves payables at its own value and the bills at theirs:
    // payables take the difference, no foreign amount moves. Bills booked
    // higher than the credit that settles them is a gain.
    const gain = split.difference.neg();
    const payable = { accountId: company.payableAccountId, memo: billLabels.join(", ").slice(0, 500), currency: source.currency, foreignAmount: "0" };
    const entry = await createEntry(
      tx,
      companyId,
      {
        date,
        description: `Exchange difference: ${source.label} applied to ${billLabels.join(", ")}`.slice(0, 500),
        reference: source.label,
        lines: [
          gain.gt(0) ? { ...payable, debit: toDbAmount(gain) } : { ...payable, credit: toDbAmount(gain.neg()) },
          ...exchangeLine(company, gain, `Exchange difference ${source.label}`),
        ],
      },
      { post: true, fx: true },
    );
    fxEntryId = entry.id;
    exchangeDifference = gain;
  }
  if (source.type === "payment") {
    await tx.insert(supplierPaymentAllocations).values(
      allocs.map((a, i) => ({
        paymentId: source.id,
        billId: a.billId,
        amount: toDbAmount(a.amount),
        baseAmount: toDbAmount(split.parts[i].targetBase),
        sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
        fxEntryId,
        appliedDate: date,
        createdBy: actor,
      })),
    );
  } else {
    await tx.insert(supplierCreditAllocations).values(
      allocs.map((a, i) => ({
        creditId: source.id,
        billId: a.billId,
        amount: toDbAmount(a.amount),
        baseAmount: toDbAmount(split.parts[i].targetBase),
        sourceBaseAmount: toDbAmount(split.parts[i].sourceBase),
        fxEntryId,
        appliedDate: date,
        createdBy: actor,
      })),
    );
  }
  return { rows, fxEntryId, exchangeDifference };
}

const applyInput = z.object({
  date: z.string().refine(isIsoDate, "Enter a valid date"),
  allocations: z
    .array(z.object({ billId: z.coerce.number().int().positive(), amount: z.union([z.string(), z.number()]).nullish() }))
    .max(200),
});
export type ApplySupplierCreditInput = z.input<typeof applyInput>;

/** Parses allocation rows (blank and zero rows skipped); errors by row index. */
function parseAllocations(rows: Array<{ billId: number; amount?: string | number | null }>) {
  const lineErrors: Record<number, string> = {};
  const allocs: Array<{ billId: number; amount: ReturnType<typeof money>; row: number }> = [];
  rows.forEach((a, i) => {
    if (String(a.amount ?? "").trim() === "") return;
    const amt = parseQuantityLike(a.amount);
    if (!amt || amt.decimalPlaces() > 2) lineErrors[i] = "Enter an amount in cents (2 decimals)";
    else if (!amt.isZero()) allocs.push({ billId: a.billId, amount: amt, row: i });
  });
  if (Object.keys(lineErrors).length) throw new LedgerError("VALIDATION", "Some amounts are invalid.", { lineErrors });
  if (new Set(allocs.map((a) => a.billId)).size !== allocs.length) {
    throw new LedgerError("VALIDATION", "Each bill can appear only once.");
  }
  return allocs;
}

/**
 * Applies unused credit (from a payment or a credit note) to open bills of
 * the same supplier. Posts nothing for a base-currency supplier: payable
 * debit settles payable credit. For a foreign supplier only the exchange
 * difference between the credit's rate and the bills' is posted.
 */
export async function applySupplierCredit(db: Executor, companyId: number, source: SupplierCreditSource, input: ApplySupplierCreditInput) {
  const parsed = applyInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const allocs = parseAllocations(d.allocations);
  if (allocs.length === 0) throw new LedgerError("VALIDATION", "Enter an amount for at least one bill.");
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
    const { rows, fxEntryId, exchangeDifference } = await allocateSupplierCreditWithinTx(tx, company, src, d.date, allocs);
    await writeAudit(tx, {
      companyId,
      entityType: source.type === "payment" ? "supplier_payment" : "supplier_credit",
      entityId: source.id,
      action: "apply_credit",
      details: {
        date: d.date,
        amount: toDbAmount(total),
        bills: allocs.map((a) => formatBillNumber(rows.find((r) => r.id === a.billId)?.billNumber)),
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
  depositAccountId: z.coerce
    .number({ message: "Choose the account the refund was paid into" })
    .int()
    .positive("Choose the account the refund was paid into"),
  method: z.enum(PAYMENT_METHODS).default("bank_transfer"),
  reference: z.string().trim().max(100).nullish(),
  notes: z.string().trim().max(2000).nullish(),
  amount: z.union([z.string(), z.number()]),
  /** Foreign-currency suppliers. Into an account in their currency: the rate (blank = the rate table's). */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  /** Into a base-currency account: the base amount that arrived (blank = at the rate table's rate). */
  baseAmount: z.union([z.string(), z.number()]).nullish(),
});
export type SupplierRefundInput = z.input<typeof refundInput>;

/** Money can come back into any active, postable asset account that is not a control account or Accounts Receivable. */
async function assertRefundAccount(tx: Tx, companyId: number, accountId: number, receivableId: number | null) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose the account the refund was paid into.");
  if (a.type !== "asset" || !a.isPostable || !a.isActive || a.isControl || a.id === receivableId) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} can't take a refund. Choose a cash or bank account.`);
  }
  return a;
}

/** Records unused supplier credit paid back by the supplier: Dr bank / Cr payable, posted at once. */
export async function recordSupplierRefund(db: Executor, companyId: number, source: SupplierCreditSource, input: SupplierRefundInput) {
  const parsed = refundInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const amount = parseQuantityLike(d.amount);
  if (!amount || amount.lte(0)) throw new LedgerError("VALIDATION", "Enter the amount refunded (above zero).");
  if (amount.decimalPlaces() > 2) throw new LedgerError("VALIDATION", "Amounts are in cents (2 decimals).");

  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!company.payableAccountId) {
      throw new LedgerError("VALIDATION", "Set the Accounts Payable account in Bill settings first.");
    }
    const src = await lockSource(tx, companyId, source);
    if (d.refundDate < src.date) throw new LedgerError("VALIDATION", `The refund date cannot be before ${src.label} (${src.date}).`);
    if (amount.gt(src.unused)) {
      throw new LedgerError("OVERPAYMENT", `Only ${formatMoney(src.unused)} of ${src.label} is unused and can be refunded.`);
    }
    const depositAccount = await assertRefundAccount(tx, companyId, d.depositAccountId, company.receivableAccountId);
    const [supplier] = await tx.select().from(suppliers).where(eq(suppliers.id, src.supplierId));
    // What the credit was carried at, what the refund was worth in base
    // currency, and the realised exchange difference between the two.
    const bank = await bankSide(tx, companyId, {
      currency: src.currency,
      account: depositAccount,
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
    // Getting back more base value than the credit was carried at is a gain.
    const gain = bank.baseAmount.minus(sourceBase);

    const refundNumber = company.nextSupplierRefundNumber;
    const label = formatSupplierRefundNumber(refundNumber);
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: d.refundDate,
        description: `Supplier refund ${label}: ${supplier.name}`.slice(0, 500),
        reference: (d.reference ? `${label} / ${d.reference}` : label).slice(0, 100),
        lines: [
          { accountId: d.depositAccountId, debit: toDbAmount(bank.baseAmount), memo: supplier.name.slice(0, 500), ...bank.bankLine },
          {
            accountId: company.payableAccountId,
            credit: toDbAmount(sourceBase),
            memo: `Credit from ${src.label}`,
            ...(src.currency ? { currency: src.currency, foreignAmount: toDbAmount(amount) } : {}),
          },
          ...exchangeLine(company, gain, `Exchange difference ${label}`),
        ],
      },
      { post: true, fx: true },
    );
    const actor = currentActor()?.userId ?? null;
    const [{ id }] = await tx
      .insert(supplierRefunds)
      .values({
        companyId,
        refundNumber,
        supplierId: src.supplierId,
        refundDate: d.refundDate,
        depositAccountId: d.depositAccountId,
        method: d.method,
        reference: d.reference || null,
        notes: d.notes || null,
        amount: toDbAmount(amount),
        currency: src.currency,
        exchangeRate: bank.rate,
        baseAmount: toDbAmount(bank.baseAmount),
        sourceBaseAmount: toDbAmount(sourceBase),
        paymentId: source.type === "payment" ? source.id : null,
        creditId: source.type === "credit_note" ? source.id : null,
        journalEntryId: entry.id,
        createdBy: actor,
      })
      .$returningId();
    await tx
      .update(companies)
      .set({ nextSupplierRefundNumber: refundNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_refund",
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
  return getSupplierRefund(db, companyId, id);
}

/** Voids a refund: posts the reversal, and the credit is available again. */
export async function voidSupplierRefund(db: Executor, companyId: number, refundId: number, opts: { date: string }) {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [r] = await tx
      .select()
      .from(supplierRefunds)
      .where(and(eq(supplierRefunds.companyId, companyId), eq(supplierRefunds.id, refundId)))
      .for("update");
    if (!r) throw new LedgerError("NOT_FOUND", `Supplier refund ${refundId} not found.`);
    if (r.status === "void") throw new LedgerError("ALREADY_REVERSED", "This refund is already void.");
    if (opts.date < r.refundDate) throw new LedgerError("VALIDATION", "The void date cannot be before the refund date.");
    const label = formatSupplierRefundNumber(r.refundNumber);
    const reversal = await reverseEntry(tx, companyId, r.journalEntryId, {
      date: opts.date,
      description: `Void of supplier refund ${label}`,
      fromDocument: true,
    });
    await tx
      .update(supplierRefunds)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(supplierRefunds.id, refundId));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier_refund",
      entityId: refundId,
      action: "void",
      details: { refundNumber: r.refundNumber, date: opts.date, voidEntryId: reversal.id },
    });
  });
  return getSupplierRefund(db, companyId, refundId);
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** A credit source with what is left of it (for the apply and refund forms). */
export async function getSupplierCreditSource(db: Executor, companyId: number, source: SupplierCreditSource): Promise<SupplierCreditSourceDetail> {
  const list = await supplierCreditSources(db, companyId, { source, includeUsed: true });
  const found = list[0];
  if (!found) throw new LedgerError("NOT_FOUND", "That credit was not found.");
  return found;
}

/**
 * Payments and credit notes with credit left, oldest first. Filter by
 * supplier, or ask for one source (includeUsed keeps it even when used up).
 */
export async function supplierCreditSources(
  db: Executor,
  companyId: number,
  opts: { supplierId?: number; source?: SupplierCreditSource; includeUsed?: boolean } = {},
): Promise<SupplierCreditSourceDetail[]> {
  const out: SupplierCreditSourceDetail[] = [];
  if (!opts.source || opts.source.type === "payment") {
    const conds: SQL[] = [eq(supplierPayments.companyId, companyId), eq(supplierPayments.status, "posted")];
    if (opts.supplierId) conds.push(eq(supplierPayments.supplierId, opts.supplierId));
    if (opts.source) conds.push(eq(supplierPayments.id, opts.source.id));
    const rows = await db
      .select({
        id: supplierPayments.id,
        number: supplierPayments.paymentNumber,
        date: supplierPayments.paymentDate,
        supplierId: supplierPayments.supplierId,
        supplierName: suppliers.name,
        amount: supplierPayments.amount,
        unused: supplierPaymentUnusedSql,
        currency: supplierPayments.currency,
        baseAmount: supplierPayments.baseAmount,
        unusedBase: supplierPaymentUnusedBaseSql,
      })
      .from(supplierPayments)
      .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
      .where(and(...conds))
      .orderBy(asc(supplierPayments.paymentDate), asc(supplierPayments.id));
    for (const r of rows) {
      out.push({
        type: "payment",
        id: r.id,
        key: supplierCreditSourceKey({ type: "payment", id: r.id }),
        label: formatSupplierPaymentNumber(r.number),
        date: r.date,
        supplierId: r.supplierId,
        supplierName: r.supplierName,
        amount: r.amount,
        unused: toDbAmount(money(r.unused)),
        currency: r.currency,
        baseAmount: r.baseAmount,
        unusedBase: toDbAmount(money(r.unusedBase)),
      });
    }
  }
  if (!opts.source || opts.source.type === "credit_note") {
    const conds: SQL[] = [eq(supplierCredits.companyId, companyId), eq(supplierCredits.status, "posted")];
    if (opts.supplierId) conds.push(eq(supplierCredits.supplierId, opts.supplierId));
    if (opts.source) conds.push(eq(supplierCredits.id, opts.source.id));
    const rows = await db
      .select({
        id: supplierCredits.id,
        number: supplierCredits.creditNumber,
        date: supplierCredits.creditDate,
        supplierId: supplierCredits.supplierId,
        supplierName: suppliers.name,
        amount: supplierCredits.total,
        unused: supplierCreditUnusedSql,
        currency: supplierCredits.currency,
        baseAmount: supplierCredits.baseTotal,
        unusedBase: supplierCreditUnusedBaseSql,
      })
      .from(supplierCredits)
      .innerJoin(suppliers, eq(suppliers.id, supplierCredits.supplierId))
      .where(and(...conds))
      .orderBy(asc(supplierCredits.creditDate), asc(supplierCredits.id));
    for (const r of rows) {
      out.push({
        type: "credit_note",
        id: r.id,
        key: supplierCreditSourceKey({ type: "credit_note", id: r.id }),
        label: formatSupplierCreditNumber(r.number),
        date: r.date,
        supplierId: r.supplierId,
        supplierName: r.supplierName,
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

/** Total unused credit per supplier (one supplier, or all of them). */
export async function creditBySupplier(db: Executor, companyId: number): Promise<Map<number, string>> {
  const credits = await supplierCreditSources(db, companyId);
  const map = new Map<number, ReturnType<typeof money>>();
  for (const c of credits) map.set(c.supplierId, (map.get(c.supplierId) ?? money(0)).plus(c.unused));
  return new Map([...map].map(([k, v]) => [k, toDbAmount(v)]));
}

/** Credit note allocations to one bill (for the bill page). */
export async function creditsForBill(db: Executor, companyId: number, billId: number) {
  const rows = await db
    .select({
      id: supplierCredits.id,
      creditNumber: supplierCredits.creditNumber,
      status: supplierCredits.status,
      amount: supplierCreditAllocations.amount,
      appliedDate: supplierCreditAllocations.appliedDate,
    })
    .from(supplierCreditAllocations)
    .innerJoin(supplierCredits, eq(supplierCredits.id, supplierCreditAllocations.creditId))
    .where(and(eq(supplierCreditAllocations.billId, billId), eq(supplierCredits.companyId, companyId)))
    .orderBy(asc(supplierCreditAllocations.appliedDate), asc(supplierCreditAllocations.id));
  return rows.map((r) => ({ ...r, label: formatSupplierCreditNumber(r.creditNumber) }));
}

export async function getSupplierRefund(db: Executor, companyId: number, refundId: number) {
  const [r] = await db
    .select({
      refund: supplierRefunds,
      supplierName: suppliers.name,
      depositAccount: { id: accounts.id, code: accounts.code, name: accounts.name },
    })
    .from(supplierRefunds)
    .innerJoin(suppliers, eq(suppliers.id, supplierRefunds.supplierId))
    .innerJoin(accounts, eq(accounts.id, supplierRefunds.depositAccountId))
    .where(and(eq(supplierRefunds.companyId, companyId), eq(supplierRefunds.id, refundId)));
  if (!r) throw new LedgerError("NOT_FOUND", `Supplier refund ${refundId} not found.`);
  const f = r.refund;
  let source: { type: SupplierCreditSourceType; id: number; label: string };
  if (f.paymentId) {
    const [p] = await db.select({ n: supplierPayments.paymentNumber }).from(supplierPayments).where(eq(supplierPayments.id, f.paymentId));
    source = { type: "payment", id: f.paymentId, label: formatSupplierPaymentNumber(p?.n) };
  } else {
    const [c] = await db.select({ n: supplierCredits.creditNumber }).from(supplierCredits).where(eq(supplierCredits.id, f.creditId!));
    source = { type: "credit_note", id: f.creditId!, label: formatSupplierCreditNumber(c?.n) };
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
    label: formatSupplierRefundNumber(f.refundNumber),
    supplierName: r.supplierName,
    depositAccount: r.depositAccount,
    source,
    journalEntry: entries.find((e) => e.id === f.journalEntryId) ?? null,
    voidEntry: entries.find((e) => e.id === f.voidEntryId) ?? null,
    createdByName: people.find((p) => p.id === f.createdBy)?.name ?? null,
    voidedByName: people.find((p) => p.id === f.voidedBy)?.name ?? null,
  };
}
export type SupplierRefundDetail = Awaited<ReturnType<typeof getSupplierRefund>>;

export interface SupplierRefundListOptions extends Omit<ListWindow, "limit" | "offset"> {
  supplierId?: number;
  search?: string;
  method?: (typeof PAYMENT_METHODS)[number];
}

function listSupplierRefundsConds(companyId: number, opts: SupplierRefundListOptions): SQL[] {
  const conds: SQL[] = [eq(supplierRefunds.companyId, companyId)];
  if (opts.supplierId) conds.push(eq(supplierRefunds.supplierId, opts.supplierId));
  if (opts.method) conds.push(eq(supplierRefunds.method, opts.method));
  const search = opts.search?.trim();
  if (search) {
    const pattern = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const n = Number(search.replace(/^srf-?/i, ""));
    const byNumber = Number.isSafeInteger(n) && n > 0 ? [eq(supplierRefunds.refundNumber, n)] : [];
    conds.push(or(like(suppliers.name, pattern), like(supplierRefunds.reference, pattern), ...byNumber)!);
  }
  conds.push(...dateWithin(supplierRefunds.refundDate, opts));
  return conds;
}

/** How many rows listSupplierRefunds would return with no limit. */
export async function countSupplierRefunds(db: Executor, companyId: number, opts: SupplierRefundListOptions = {}): Promise<number> {
  const [row] = await db
    .select({ n: countAll })
    .from(supplierRefunds)
    .innerJoin(suppliers, eq(suppliers.id, supplierRefunds.supplierId))
    .where(and(...listSupplierRefundsConds(companyId, opts)));
  return Number(row.n);
}

export async function listSupplierRefunds(
  db: Executor,
  companyId: number,
  opts: SupplierRefundListOptions & ListWindow = {},
) {
  const conds = listSupplierRefundsConds(companyId, opts);
  const rows = await db
    .select({
      id: supplierRefunds.id,
      refundNumber: supplierRefunds.refundNumber,
      status: supplierRefunds.status,
      refundDate: supplierRefunds.refundDate,
      method: supplierRefunds.method,
      reference: supplierRefunds.reference,
      amount: supplierRefunds.amount,
      currency: supplierRefunds.currency,
      exchangeRate: supplierRefunds.exchangeRate,
      baseAmount: supplierRefunds.baseAmount,
      supplierId: supplierRefunds.supplierId,
      supplierName: suppliers.name,
      paymentNumber: supplierPayments.paymentNumber,
      creditNumber: supplierCredits.creditNumber,
      paymentId: supplierRefunds.paymentId,
      creditId: supplierRefunds.creditId,
      depositAccountName: accounts.name,
    })
    .from(supplierRefunds)
    .innerJoin(suppliers, eq(suppliers.id, supplierRefunds.supplierId))
    .innerJoin(accounts, eq(accounts.id, supplierRefunds.depositAccountId))
    .leftJoin(supplierPayments, eq(supplierPayments.id, supplierRefunds.paymentId))
    .leftJoin(supplierCredits, eq(supplierCredits.id, supplierRefunds.creditId))
    .where(and(...conds))
    .orderBy(desc(supplierRefunds.refundDate), desc(supplierRefunds.id))
    .limit(opts.limit ?? 500)
    .offset(opts.offset ?? 0);
  return rows.map((r) => ({
    ...r,
    label: formatSupplierRefundNumber(r.refundNumber),
    sourceLabel: r.paymentNumber !== null ? formatSupplierPaymentNumber(r.paymentNumber) : formatSupplierCreditNumber(r.creditNumber),
  }));
}

/** The refund a journal entry was posted for (on record or void), if any. */
export async function findSupplierRefundForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: supplierRefunds.id, refundNumber: supplierRefunds.refundNumber, status: supplierRefunds.status })
    .from(supplierRefunds)
    .where(
      and(
        eq(supplierRefunds.companyId, companyId),
        or(eq(supplierRefunds.journalEntryId, entryId), eq(supplierRefunds.voidEntryId, entryId)),
      ),
    );
  return row ? { ...row, label: formatSupplierRefundNumber(row.refundNumber) } : null;
}

/** Total unused credit of one supplier. */
export async function supplierCreditTotal(db: Executor, companyId: number, supplierId: number): Promise<string> {
  const credits = await supplierCreditSources(db, companyId, { supplierId });
  return toDbAmount(sum(credits.map((c) => money(c.unused))));
}
