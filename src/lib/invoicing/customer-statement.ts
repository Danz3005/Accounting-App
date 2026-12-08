import { and, eq, isNotNull } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { creditNotes, customerPayments, customerRefunds, invoices, journalEntries } from "@/db/schema";
import { formatDate, isIsoDate } from "@/lib/dates";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import { agedReceivables, type AgingBucket } from "./aging";
import { formatCreditNoteNumber, formatInvoiceNumber } from "./calc";
import { getCustomer } from "./customers";
import { formatPaymentNumber, formatRefundNumber, PAYMENT_METHOD_LABELS } from "./payments";

// A customer's statement of account: the balance brought forward, then every
// invoice, credit note, payment and refund in a period with a running
// balance. It is rebuilt from the documents, in the customer's own currency
// (exchange differences and revaluations are base-only and never appear).
//
// A void is its own line on the void date, never a removed line, so a
// statement for a past period always reads the same. Applying credit to an
// invoice is not a line: it moves nothing in what the customer owes. Drafts
// never appear.
//
// The closing balance is what aged receivables shows for the customer on the
// same date (invoices owed less unused credit).

export const STATEMENT_KINDS = ["invoice", "credit_note", "payment", "refund"] as const;
export type StatementKind = (typeof STATEMENT_KINDS)[number];
export const STATEMENT_KIND_LABELS: Record<StatementKind, string> = {
  invoice: "Invoice",
  credit_note: "Credit note",
  payment: "Payment",
  refund: "Refund",
};

export interface StatementLine {
  date: string;
  kind: StatementKind;
  /** The line that takes a voided document back off, dated the void date. */
  voided: boolean;
  /** "Invoice", "Payment voided", ... */
  type: string;
  /** INV-0001, PAY-0001, ... */
  label: string;
  documentId: number;
  details: string;
  /** Adds to what the customer owes (zero when the line is a credit). */
  charge: string;
  /** Takes off what the customer owes (zero when the line is a charge). */
  credit: string;
  /** What the customer owes after this line. */
  balance: string;
}

export interface CustomerStatement {
  customer: { id: number; name: string; email: string | null; address: string | null; taxId: string | null };
  /** The customer's currency; null = the company's base currency. */
  currency: string | null;
  from: string;
  to: string;
  /** Owed at the start of the from date. */
  openingBalance: string;
  lines: StatementLine[];
  charges: string;
  credits: string;
  /** Owed at the end of the to date (negative: the customer is in credit). */
  closingBalance: string;
  /** Aged receivables for the customer on the to date. */
  aging: { buckets: Record<AgingBucket, string>; credit: string; total: string };
  /** The closing balance equals the aged receivables total. */
  agrees: boolean;
}

/** The period a statement page or download asks for: to = today, from = the first of that month, unless given. */
export function statementPeriod(params: { from?: string | null; to?: string | null }, today: string) {
  const to = params.to && isIsoDate(params.to) ? params.to : today;
  const from = params.from && isIsoDate(params.from) ? params.from : `${to.slice(0, 8)}01`;
  return { from, to };
}

interface Event {
  date: string;
  kind: StatementKind;
  voided: boolean;
  number: number;
  documentId: number;
  details: string;
  /** Positive: a charge. Negative: a credit. */
  amount: Decimal;
}

const KIND_ORDER: Record<StatementKind, number> = { invoice: 0, credit_note: 1, payment: 2, refund: 3 };
const LABEL: Record<StatementKind, (n: number) => string> = {
  invoice: formatInvoiceNumber,
  credit_note: formatCreditNoteNumber,
  payment: formatPaymentNumber,
  refund: formatRefundNumber,
};
const joined = (...parts: Array<string | null | undefined>) => parts.filter(Boolean).join(" · ");

export async function customerStatement(
  db: Executor,
  companyId: number,
  customerId: number,
  opts: { from: string; to: string },
): Promise<CustomerStatement> {
  const { from, to } = opts;
  if (!isIsoDate(from) || !isIsoDate(to)) throw new LedgerError("VALIDATION", "Enter valid statement dates.");
  if (from > to) throw new LedgerError("VALIDATION", "The statement's start date is after its end date.");
  const customer = await getCustomer(db, companyId, customerId);

  const voidEntry = alias(journalEntries, "void_entry");
  const linked = alias(invoices, "linked_invoice");
  const [invoiceRows, noteRows, paymentRows, refundRows, aging] = await Promise.all([
    db
      .select({
        id: invoices.id,
        number: invoices.invoiceNumber,
        date: invoices.issueDate,
        dueDate: invoices.dueDate,
        reference: invoices.reference,
        isOpening: invoices.isOpening,
        amount: invoices.total,
        voidDate: voidEntry.entryDate,
      })
      .from(invoices)
      .leftJoin(voidEntry, eq(voidEntry.id, invoices.voidEntryId))
      .where(and(eq(invoices.companyId, companyId), eq(invoices.customerId, customerId), isNotNull(invoices.invoiceNumber))),
    db
      .select({
        id: creditNotes.id,
        number: creditNotes.creditNoteNumber,
        date: creditNotes.issueDate,
        reference: creditNotes.reference,
        isOpening: creditNotes.isOpening,
        invoiceNumber: linked.invoiceNumber,
        amount: creditNotes.total,
        voidDate: voidEntry.entryDate,
      })
      .from(creditNotes)
      .leftJoin(voidEntry, eq(voidEntry.id, creditNotes.voidEntryId))
      .leftJoin(linked, eq(linked.id, creditNotes.invoiceId))
      .where(
        and(eq(creditNotes.companyId, companyId), eq(creditNotes.customerId, customerId), isNotNull(creditNotes.creditNoteNumber)),
      ),
    db
      .select({
        id: customerPayments.id,
        number: customerPayments.paymentNumber,
        date: customerPayments.paymentDate,
        reference: customerPayments.reference,
        method: customerPayments.method,
        amount: customerPayments.amount,
        voidDate: voidEntry.entryDate,
      })
      .from(customerPayments)
      .leftJoin(voidEntry, eq(voidEntry.id, customerPayments.voidEntryId))
      .where(and(eq(customerPayments.companyId, companyId), eq(customerPayments.customerId, customerId))),
    db
      .select({
        id: customerRefunds.id,
        number: customerRefunds.refundNumber,
        date: customerRefunds.refundDate,
        reference: customerRefunds.reference,
        amount: customerRefunds.amount,
        voidDate: voidEntry.entryDate,
      })
      .from(customerRefunds)
      .leftJoin(voidEntry, eq(voidEntry.id, customerRefunds.voidEntryId))
      .where(and(eq(customerRefunds.companyId, companyId), eq(customerRefunds.customerId, customerId))),
    agedReceivables(db, companyId, { asOf: to, customerId }),
  ]);

  // Every document is one event when it is issued and, if voided, one more that takes it back.
  const events: Event[] = [];
  const add = (
    kind: StatementKind,
    sign: 1 | -1,
    r: { id: number; number: number | null; date: string; amount: string; voidDate: string | null },
    details: string,
  ) => {
    const amount = money(r.amount).times(sign);
    const number = r.number ?? 0;
    events.push({ date: r.date, kind, voided: false, number, documentId: r.id, details, amount });
    if (r.voidDate) {
      events.push({ date: r.voidDate, kind, voided: true, number, documentId: r.id, details: "Voided", amount: amount.negated() });
    }
  };
  for (const r of invoiceRows) {
    add("invoice", 1, r, joined(r.isOpening ? "Opening balance" : null, `Due ${formatDate(r.dueDate)}`, r.reference));
  }
  for (const r of noteRows) {
    add(
      "credit_note",
      -1,
      r,
      joined(r.isOpening ? "Opening balance" : null, r.invoiceNumber ? `For ${formatInvoiceNumber(r.invoiceNumber)}` : null, r.reference),
    );
  }
  for (const r of paymentRows) add("payment", -1, r, joined(PAYMENT_METHOD_LABELS[r.method], r.reference));
  for (const r of refundRows) add("refund", 1, r, joined("Credit paid back", r.reference));

  // Oldest first. On one day documents come before voids, and voids undo in reverse (a payment before its invoice).
  events.sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      Number(a.voided) - Number(b.voided) ||
      (a.voided ? KIND_ORDER[b.kind] - KIND_ORDER[a.kind] : KIND_ORDER[a.kind] - KIND_ORDER[b.kind]) ||
      a.number - b.number,
  );

  let balance = money(0);
  let charges = money(0);
  let credits = money(0);
  let opening = money(0);
  const lines: StatementLine[] = [];
  for (const e of events) {
    if (e.date > to) break;
    balance = balance.plus(e.amount);
    if (e.date < from) {
      opening = balance;
      continue;
    }
    const charge = e.amount.gt(0) ? e.amount : money(0);
    const credit = e.amount.lt(0) ? e.amount.negated() : money(0);
    charges = charges.plus(charge);
    credits = credits.plus(credit);
    lines.push({
      date: e.date,
      kind: e.kind,
      voided: e.voided,
      type: `${STATEMENT_KIND_LABELS[e.kind]}${e.voided ? " voided" : ""}`,
      label: LABEL[e.kind](e.number),
      documentId: e.documentId,
      details: e.details,
      charge: toDbAmount(charge),
      credit: toDbAmount(credit),
      balance: toDbAmount(balance),
    });
  }

  return {
    customer: { id: customer.id, name: customer.name, email: customer.email, address: customer.address, taxId: customer.taxId },
    currency: customer.currency,
    from,
    to,
    openingBalance: toDbAmount(opening),
    lines,
    charges: toDbAmount(charges),
    credits: toDbAmount(credits),
    closingBalance: toDbAmount(balance),
    aging: { buckets: aging.totals, credit: aging.credit, total: aging.total },
    agrees: balance.eq(aging.total),
  };
}
