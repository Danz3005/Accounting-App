import type Decimal from "decimal.js";
import type { Executor } from "@/db";
import { LedgerError } from "@/lib/ledger/errors";
import { money, toDbAmount } from "@/lib/money";
import { convertLines, toBase } from "./convert";
import { documentRate } from "./rates";

// How a document (invoice, credit note, bill, stock receipt) is booked in the
// base currency. Base-currency documents (currency NULL) pass through
// unchanged; foreign ones are converted at the document's rate so that the
// parts add up to the base total exactly.

export interface BookedDocument {
  /** NULL for base-currency documents. */
  rate: string | null;
  baseTotal: Decimal;
  /** The parts in base currency, in the order given; they add up to baseTotal. */
  baseParts: Decimal[];
  /** Spread onto the receivable or payable line of the entry: its foreign amount. */
  openItem: { currency?: string; foreignAmount?: string };
}

/**
 * `parts` are the amounts that make up `total` (revenue per account and tax,
 * for example), all in the document's currency.
 */
export async function bookDocument(
  db: Executor,
  companyId: number,
  doc: { currency: string | null; date: string; typedRate: string | null | undefined; total: string | Decimal; parts: Array<string | Decimal> },
): Promise<BookedDocument> {
  const total = money(doc.total);
  if (!doc.currency) {
    return { rate: null, baseTotal: total, baseParts: doc.parts.map((p) => money(p)), openItem: {} };
  }
  const rate = await documentRate(db, companyId, doc.currency, doc.date, doc.typedRate);
  const baseTotal = toBase(total, rate);
  if (!baseTotal.gt(0)) {
    throw new LedgerError("VALIDATION", `At this rate the total is worth nothing in the base currency. Check the ${doc.currency} exchange rate.`);
  }
  return {
    rate,
    baseTotal,
    baseParts: convertLines(doc.parts, rate, baseTotal),
    openItem: { currency: doc.currency, foreignAmount: toDbAmount(total) },
  };
}

/** A typed rate on a draft: NULL for base currency or blank (the rate table's is used when posted). */
export function draftRate(currency: string | null, typed: string | number | null | undefined, parse: (t: string) => string | null): string | null {
  if (!currency) return null;
  const text = String(typed ?? "").trim();
  if (!text) return null;
  const rate = parse(text);
  if (!rate) throw new LedgerError("VALIDATION", "Enter the exchange rate as a positive number with up to 8 decimals, or leave it blank.");
  return rate;
}
