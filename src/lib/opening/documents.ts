import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import {
  billLines,
  bills,
  creditNoteLines,
  creditNotes,
  customers,
  invoiceLines,
  invoices,
  supplierCreditLines,
  supplierCredits,
  suppliers,
} from "@/db/schema";
import { parseRate } from "@/lib/currency/convert";
import { draftRate } from "@/lib/currency/posting";
import { isIsoDate } from "@/lib/dates";
import { formatCreditNoteNumber, formatInvoiceNumber, parseQuantityLike } from "@/lib/invoicing/calc";
import { issueCreditNoteWithinTx } from "@/lib/invoicing/credit-notes";
import { creditNoteUnusedSql, invoiceSettledSql } from "@/lib/invoicing/settled";
import { assertCustomer, issueInvoiceWithinTx } from "@/lib/invoicing/invoices";
import { currentActor } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { assertSupplier, formatBillNumber, formatSupplierCreditNumber, postBillWithinTx } from "@/lib/purchasing/bills";
import { billPaidSql, supplierCreditUnusedSql } from "@/lib/purchasing/settled";
import { postSupplierCreditWithinTx } from "@/lib/purchasing/supplier-credits";

// What customers owed and what was owed to suppliers when the books moved
// here. Each unpaid invoice or bill of the old system comes over as one
// document for the amount still open, posted against the opening balance
// account with no tax (its revenue, cost and tax were reported in the old
// system). From then on it is an ordinary document: payments and credit are
// applied to it, it ages by its original due date, and it is corrected by
// voiding. Unused credit (a prepayment, an unapplied credit note) comes over
// as an opening credit note.

export const OPENING_KINDS = ["invoice", "credit-note", "bill", "supplier-credit"] as const;
export type OpeningKind = (typeof OPENING_KINDS)[number];

export const OPENING_KIND_LABELS: Record<OpeningKind, string> = {
  invoice: "Unpaid invoice",
  "credit-note": "Customer credit",
  bill: "Unpaid bill",
  "supplier-credit": "Supplier credit",
};

const documentInput = z.object({
  kind: z.enum(OPENING_KINDS),
  partyId: z.coerce.number({ message: "Choose who it is for" }).int().positive("Choose who it is for"),
  date: z.string().refine(isIsoDate, "Enter a valid opening date"),
  /** Invoices and bills: the original due date, which may be before the opening date. */
  dueDate: z.string().nullish(),
  /** The document's number in the old system. */
  reference: z.string().trim().max(100).nullish(),
  amount: z.union([z.string(), z.number()]),
  /** Foreign-currency customers and suppliers: the rate to book at; blank takes the rate table's. */
  exchangeRate: z.union([z.string(), z.number()]).nullish(),
  notes: z.string().trim().max(2000).nullish(),
});
export type OpeningDocumentInput = z.input<typeof documentInput>;

/** Creates and posts one opening document, all in one transaction. */
export async function createOpeningDocument(
  db: Executor,
  companyId: number,
  input: OpeningDocumentInput,
): Promise<{ kind: OpeningKind; id: number }> {
  const parsed = documentInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const data = parsed.data;
  const amount = parseQuantityLike(data.amount);
  if (!amount || !amount.gt(0)) throw new LedgerError("VALIDATION", "Enter the amount still open, greater than zero.");
  if (!amount.eq(amount.toDecimalPlaces(2))) throw new LedgerError("VALIDATION", "Enter the amount with at most 2 decimals.");
  const hasDue = data.kind === "invoice" || data.kind === "bill";
  const dueDate = hasDue ? data.dueDate || data.date : null;
  if (dueDate && !isIsoDate(dueDate)) throw new LedgerError("VALIDATION", "Enter a valid due date.");
  const reference = data.reference || null;
  const total = toDbAmount(amount);
  const description = (reference ? `Opening balance: ${reference}` : "Opening balance").slice(0, 500);
  const line = { lineNo: 1, description, quantity: "1.0000", unitPrice: total, taxRate: "0.0000", taxCodeId: null, amount: total, taxAmount: "0.0000" };
  const totals = { subtotal: total, taxTotal: "0.0000", total };
  const createdBy = currentActor()?.userId ?? null;

  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const accountId = company.openingBalanceAccountId;
    if (!accountId) throw new LedgerError("VALIDATION", "Choose the opening balance account first.");

    if (data.kind === "invoice" || data.kind === "credit-note") {
      const customer = await assertCustomer(tx, companyId, data.partyId, { active: false });
      const header = {
        companyId,
        customerId: customer.id,
        isOpening: true,
        status: "draft" as const,
        issueDate: data.date,
        reference,
        notes: data.notes || null,
        ...totals,
        currency: customer.currency,
        exchangeRate: draftRate(customer.currency, data.exchangeRate, parseRate),
        createdBy,
      };
      if (data.kind === "invoice") {
        const [{ id }] = await tx.insert(invoices).values({ ...header, dueDate: dueDate! }).$returningId();
        await tx.insert(invoiceLines).values({ invoiceId: id, ...line, revenueAccountId: accountId });
        await issueInvoiceWithinTx(tx, companyId, id);
        return id;
      }
      const [{ id }] = await tx.insert(creditNotes).values(header).$returningId();
      await tx.insert(creditNoteLines).values({ creditNoteId: id, ...line, revenueAccountId: accountId });
      await issueCreditNoteWithinTx(tx, companyId, id);
      return id;
    }

    const supplier = await assertSupplier(tx, companyId, data.partyId, { active: false });
    const header = {
      companyId,
      supplierId: supplier.id,
      isOpening: true,
      status: "draft" as const,
      supplierReference: reference,
      notes: data.notes || null,
      ...totals,
      currency: supplier.currency,
      exchangeRate: draftRate(supplier.currency, data.exchangeRate, parseRate),
      createdBy,
    };
    if (data.kind === "bill") {
      const [{ id }] = await tx.insert(bills).values({ ...header, billDate: data.date, dueDate: dueDate! }).$returningId();
      await tx.insert(billLines).values({ billId: id, ...line, accountId });
      await postBillWithinTx(tx, companyId, id);
      return id;
    }
    const [{ id }] = await tx.insert(supplierCredits).values({ ...header, creditDate: data.date }).$returningId();
    await tx.insert(supplierCreditLines).values({ creditId: id, ...line, accountId });
    await postSupplierCreditWithinTx(tx, companyId, id);
    return id;
  });
  return { kind: data.kind, id };
}

export interface OpeningDocumentRow {
  kind: OpeningKind;
  id: number;
  label: string;
  href: string;
  partyId: number;
  party: string;
  date: string;
  dueDate: string | null;
  reference: string | null;
  status: "open" | "settled" | "void";
  total: string;
  /** What is still unpaid (invoices, bills) or unused (credit). */
  open: string;
  currency: string | null;
  /** In base currency, as booked. */
  baseTotal: string;
}

/** Every opening document, customers first, oldest first. Void ones are kept (they stay in the books). */
export async function listOpeningDocuments(db: Executor, companyId: number): Promise<OpeningDocumentRow[]> {
  const status = (docStatus: string, open: string): OpeningDocumentRow["status"] =>
    docStatus === "void" ? "void" : money(open).gt(0) ? "open" : "settled";
  const [inv, cn, bl, sc] = await Promise.all([
    db
      .select({
        id: invoices.id,
        n: invoices.invoiceNumber,
        partyId: invoices.customerId,
        party: customers.name,
        date: invoices.issueDate,
        dueDate: invoices.dueDate,
        reference: invoices.reference,
        docStatus: invoices.status,
        total: invoices.total,
        open: sql<string>`${invoices.total} - ${invoiceSettledSql}`,
        currency: invoices.currency,
        baseTotal: invoices.baseTotal,
      })
      .from(invoices)
      .innerJoin(customers, eq(customers.id, invoices.customerId))
      .where(and(eq(invoices.companyId, companyId), eq(invoices.isOpening, true)))
      .orderBy(invoices.id),
    db
      .select({
        id: creditNotes.id,
        n: creditNotes.creditNoteNumber,
        partyId: creditNotes.customerId,
        party: customers.name,
        date: creditNotes.issueDate,
        reference: creditNotes.reference,
        docStatus: creditNotes.status,
        total: creditNotes.total,
        open: creditNoteUnusedSql,
        currency: creditNotes.currency,
        baseTotal: creditNotes.baseTotal,
      })
      .from(creditNotes)
      .innerJoin(customers, eq(customers.id, creditNotes.customerId))
      .where(and(eq(creditNotes.companyId, companyId), eq(creditNotes.isOpening, true)))
      .orderBy(creditNotes.id),
    db
      .select({
        id: bills.id,
        n: bills.billNumber,
        partyId: bills.supplierId,
        party: suppliers.name,
        date: bills.billDate,
        dueDate: bills.dueDate,
        reference: bills.supplierReference,
        docStatus: bills.status,
        total: bills.total,
        open: sql<string>`${bills.total} - ${billPaidSql}`,
        currency: bills.currency,
        baseTotal: bills.baseTotal,
      })
      .from(bills)
      .innerJoin(suppliers, eq(suppliers.id, bills.supplierId))
      .where(and(eq(bills.companyId, companyId), eq(bills.isOpening, true)))
      .orderBy(bills.id),
    db
      .select({
        id: supplierCredits.id,
        n: supplierCredits.creditNumber,
        partyId: supplierCredits.supplierId,
        party: suppliers.name,
        date: supplierCredits.creditDate,
        reference: supplierCredits.supplierReference,
        docStatus: supplierCredits.status,
        total: supplierCredits.total,
        open: supplierCreditUnusedSql,
        currency: supplierCredits.currency,
        baseTotal: supplierCredits.baseTotal,
      })
      .from(supplierCredits)
      .innerJoin(suppliers, eq(suppliers.id, supplierCredits.supplierId))
      .where(and(eq(supplierCredits.companyId, companyId), eq(supplierCredits.isOpening, true)))
      .orderBy(supplierCredits.id),
  ]);
  return [
    ...inv.map((r) => ({ ...r, kind: "invoice" as const, label: formatInvoiceNumber(r.n), href: `/invoices/${r.id}`, status: status(r.docStatus, r.open) })),
    ...cn.map((r) => ({
      ...r,
      kind: "credit-note" as const,
      dueDate: null,
      label: formatCreditNoteNumber(r.n),
      href: `/credit-notes/${r.id}`,
      status: status(r.docStatus, r.open),
    })),
    ...bl.map((r) => ({ ...r, kind: "bill" as const, label: formatBillNumber(r.n), href: `/bills/${r.id}`, status: status(r.docStatus, r.open) })),
    ...sc.map((r) => ({
      ...r,
      kind: "supplier-credit" as const,
      dueDate: null,
      label: formatSupplierCreditNumber(r.n),
      href: `/supplier-credits/${r.id}`,
      status: status(r.docStatus, r.open),
    })),
  ].map(({ n: _n, docStatus: _s, ...r }) => ({ ...r, open: r.status === "void" ? "0.0000" : toDbAmount(money(r.open)), baseTotal: r.baseTotal ?? r.total }));
}
