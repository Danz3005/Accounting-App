import { and, eq } from "drizzle-orm";
import type Decimal from "decimal.js";
import type { Tx } from "@/db";
import { taxTransactions, type TaxSide } from "@/db/schema";
import { convertLines } from "@/lib/currency/convert";
import { money, toDbAmount } from "@/lib/money";

// What the tax report reads. Posting an invoice, credit note, bill or supplier credit note writes
// one row per tax code and rate on its lines, in base currency, in the same
// transaction as the journal entry; voiding writes the mirror rows on the
// reversing entry. Rows are immutable (triggers), like stock moves.

/** The document a tax row belongs to: exactly one of these. */
export type TaxDocumentRef =
  | { invoiceId: number }
  | { creditNoteId: number }
  | { billId: number }
  | { supplierCreditId: number };

const refColumn = (ref: TaxDocumentRef) =>
  "invoiceId" in ref
    ? eq(taxTransactions.invoiceId, ref.invoiceId)
    : "creditNoteId" in ref
      ? eq(taxTransactions.creditNoteId, ref.creditNoteId)
      : "supplierCreditId" in ref
        ? eq(taxTransactions.supplierCreditId, ref.supplierCreditId)
        : eq(taxTransactions.billId, ref.billId);

/**
 * Records the tax of a document being posted (before it is marked posted).
 *
 * `baseTotal` and `baseTax` are what the journal entry booked. The lines are
 * grouped by tax code and rate; a foreign document's groups are converted at
 * its rate so that net and tax add up to the booked amounts exactly (the
 * rounding cent goes to the largest group, as in `bookDocument`).
 */
export async function recordDocumentTax(
  tx: Tx,
  companyId: number,
  doc: {
    ref: TaxDocumentRef;
    side: TaxSide;
    /** -1 for credit notes (customer and supplier), which take sales or purchases and their tax back. */
    sign: 1 | -1;
    date: string;
    journalEntryId: number;
    /** The account the entry posted the tax to. */
    taxAccountId: number | null;
    /** The rate the document was booked at; null for base currency. */
    exchangeRate: string | null;
    baseTotal: Decimal;
    baseTax: Decimal;
    lines: Array<{ taxCodeId: number | null; taxRate: string; amount: string; taxAmount: string }>;
  },
): Promise<void> {
  const groups = new Map<string, { taxCodeId: number | null; rate: string; net: Decimal; tax: Decimal }>();
  for (const l of doc.lines) {
    const key = `${l.taxCodeId ?? 0}:${l.taxRate}`;
    const g = groups.get(key) ?? { taxCodeId: l.taxCodeId, rate: l.taxRate, net: money(0), tax: money(0) };
    g.net = g.net.plus(l.amount);
    g.tax = g.tax.plus(l.taxAmount);
    groups.set(key, g);
  }
  const list = [...groups.values()];
  if (list.length === 0) return;
  const nets = list.map((g) => g.net);
  const taxes = list.map((g) => g.tax);
  const baseNets = doc.exchangeRate ? convertLines(nets, doc.exchangeRate, doc.baseTotal.minus(doc.baseTax)) : nets;
  const baseTaxes = doc.exchangeRate ? convertLines(taxes, doc.exchangeRate, doc.baseTax) : taxes;
  await tx.insert(taxTransactions).values(
    list.map((g, i) => ({
      companyId,
      taxDate: doc.date,
      side: doc.side,
      taxCodeId: g.taxCodeId,
      rate: g.rate,
      net: toDbAmount(baseNets[i].times(doc.sign)),
      tax: toDbAmount(baseTaxes[i].times(doc.sign)),
      accountId: baseTaxes[i].isZero() ? null : doc.taxAccountId,
      journalEntryId: doc.journalEntryId,
      ...doc.ref,
    })),
  );
}

/**
 * Mirrors the tax of a document being voided (before it is marked void): the
 * rows of its own entry, negated, on the reversing entry and the void date.
 */
export async function reverseDocumentTax(
  tx: Tx,
  companyId: number,
  doc: { ref: TaxDocumentRef; entryId: number; reversalEntryId: number; date: string },
): Promise<void> {
  const rows = await tx
    .select()
    .from(taxTransactions)
    .where(and(eq(taxTransactions.companyId, companyId), refColumn(doc.ref), eq(taxTransactions.journalEntryId, doc.entryId)));
  if (rows.length === 0) return;
  await tx.insert(taxTransactions).values(
    rows.map((r) => ({
      companyId,
      taxDate: doc.date,
      side: r.side,
      taxCodeId: r.taxCodeId,
      rate: r.rate,
      net: toDbAmount(money(r.net).neg()),
      tax: toDbAmount(money(r.tax).neg()),
      accountId: r.accountId,
      journalEntryId: doc.reversalEntryId,
      invoiceId: r.invoiceId,
      creditNoteId: r.creditNoteId,
      billId: r.billId,
      supplierCreditId: r.supplierCreditId,
    })),
  );
}
