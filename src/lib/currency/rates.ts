import { and, desc, eq, lte } from "drizzle-orm";
import type { Executor } from "@/db";
import { companyCurrencies, exchangeRates } from "@/db/schema";
import { formatDate, isIsoDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { parseRate } from "./convert";

// The rate table: base currency units per 1 unit of a foreign currency, from
// a date on. It only proposes rates: every posted document keeps the rate it
// was booked at, so changing the table never changes the books.

/** Adds a rate for a date, or corrects the one already there. */
export async function setRate(
  db: Executor,
  companyId: number,
  input: { currency: string; date: string; rate: string },
): Promise<void> {
  const currency = input.currency.trim().toUpperCase();
  if (!isIsoDate(input.date)) throw new LedgerError("VALIDATION", "Enter the date the rate applies from.");
  const rate = parseRate(input.rate);
  if (!rate) throw new LedgerError("VALIDATION", "Enter the rate as a positive number with up to 8 decimals, such as 1.0850.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [enabled] = await tx
      .select({ currency: companyCurrencies.currency })
      .from(companyCurrencies)
      .where(and(eq(companyCurrencies.companyId, companyId), eq(companyCurrencies.currency, currency)));
    if (!enabled) throw new LedgerError("VALIDATION", `${currency} is not one of this company's currencies.`);
    const [existing] = await tx
      .select({ id: exchangeRates.id, rate: exchangeRates.rate })
      .from(exchangeRates)
      .where(
        and(eq(exchangeRates.companyId, companyId), eq(exchangeRates.currency, currency), eq(exchangeRates.rateDate, input.date)),
      );
    let id: number;
    if (existing) {
      id = existing.id;
      await tx.update(exchangeRates).set({ rate }).where(eq(exchangeRates.id, id));
    } else {
      [{ id }] = await tx
        .insert(exchangeRates)
        .values({ companyId, currency, rateDate: input.date, rate, createdBy: currentActor()?.userId ?? null })
        .$returningId();
    }
    await writeAudit(tx, {
      companyId,
      entityType: "exchange_rate",
      entityId: id,
      action: existing ? "update" : "create",
      details: { currency, date: input.date, rate, ...(existing ? { before: existing.rate } : {}) },
    });
  });
}

export async function deleteRate(db: Executor, companyId: number, rateId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [row] = await tx
      .select()
      .from(exchangeRates)
      .where(and(eq(exchangeRates.companyId, companyId), eq(exchangeRates.id, rateId)));
    if (!row) throw new LedgerError("NOT_FOUND", "Rate not found.");
    await tx.delete(exchangeRates).where(eq(exchangeRates.id, rateId));
    await writeAudit(tx, {
      companyId,
      entityType: "exchange_rate",
      entityId: rateId,
      action: "delete",
      details: { currency: row.currency, date: row.rateDate, rate: row.rate },
    });
  });
}

export async function listRates(db: Executor, companyId: number, opts: { currency?: string; limit?: number } = {}) {
  const conds = [eq(exchangeRates.companyId, companyId)];
  if (opts.currency) conds.push(eq(exchangeRates.currency, opts.currency));
  return db
    .select({ id: exchangeRates.id, currency: exchangeRates.currency, date: exchangeRates.rateDate, rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(and(...conds))
    .orderBy(desc(exchangeRates.rateDate), exchangeRates.currency)
    .limit(opts.limit ?? 500);
}

/** The latest rate on or before the date, or null when the table has none. */
export async function rateOn(db: Executor, companyId: number, currency: string, date: string): Promise<string | null> {
  const [row] = await db
    .select({ rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(and(eq(exchangeRates.companyId, companyId), eq(exchangeRates.currency, currency), lte(exchangeRates.rateDate, date)))
    .orderBy(desc(exchangeRates.rateDate))
    .limit(1);
  return row?.rate ?? null;
}

/** Like rateOn, but a missing rate is an error that says what to add. */
export async function requireRate(db: Executor, companyId: number, currency: string, date: string): Promise<string> {
  const rate = await rateOn(db, companyId, currency, date);
  if (!rate) {
    throw new LedgerError(
      "VALIDATION",
      `There is no ${currency} exchange rate on or before ${formatDate(date)}. Add one under Settings → Currencies, or type the rate on the document.`,
    );
  }
  return rate;
}

/**
 * The rate a document is booked at: the one typed on it, otherwise the rate
 * table's for its date. Base-currency documents (currency NULL) have rate 1.
 */
export async function documentRate(
  db: Executor,
  companyId: number,
  currency: string | null,
  date: string,
  typed: string | null | undefined,
): Promise<string> {
  if (!currency) return "1.00000000";
  if (typed !== null && typed !== undefined && String(typed).trim() !== "") {
    const rate = parseRate(typed);
    if (!rate) throw new LedgerError("VALIDATION", "Enter the exchange rate as a positive number with up to 8 decimals.");
    return rate;
  }
  return requireRate(db, companyId, currency, date);
}

/** The proposed rate per foreign currency on a date (for forms). Currencies without a rate are left out. */
export async function proposedRates(db: Executor, companyId: number, currencies: string[], date: string) {
  const out: Record<string, string> = {};
  for (const c of currencies) {
    const r = await rateOn(db, companyId, c, date);
    if (r) out[c] = r;
  }
  return out;
}

/**
 * The whole rate table per currency, newest first, for forms: the browser
 * looks up the rate on a document's date the same way `rateOn` does.
 */
export async function rateTable(db: Executor, companyId: number): Promise<Record<string, Array<{ date: string; rate: string }>>> {
  const rows = await db
    .select({ currency: exchangeRates.currency, date: exchangeRates.rateDate, rate: exchangeRates.rate })
    .from(exchangeRates)
    .where(eq(exchangeRates.companyId, companyId))
    .orderBy(exchangeRates.currency, desc(exchangeRates.rateDate));
  const out: Record<string, Array<{ date: string; rate: string }>> = {};
  for (const r of rows) (out[r.currency] ??= []).push({ date: r.date, rate: r.rate });
  return out;
}
