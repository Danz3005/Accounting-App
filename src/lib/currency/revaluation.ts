import type Decimal from "decimal.js";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  bankAccounts,
  companies,
  fxRevaluationLines,
  fxRevaluations,
  journalEntries,
  users,
  type RevaluationKind,
} from "@/db/schema";
import { addDays, formatDate, isIsoDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry, type EntryLineInput } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { toBase } from "./convert";
import { rateOn } from "./rates";

// Revaluation: the unrealised exchange gain or loss on what is still open in
// a foreign currency on a date (usually a month end).
//
// For each currency it compares what the books carry in base currency with
// the same foreign balance at the rate table's rate on that date:
// - receivables and payables: the difference is posted on the date and
//   undone the next day, so documents keep the rate they were booked at and
//   the gain or loss realised when they are settled stays exact;
// - foreign bank accounts: the difference is posted on the date and stays
//   (the bank balance simply has a new base value).
// The adjustment lines carry the currency with a foreign amount of zero: no
// money moves, so reconciliations never see them.
//
// Balances are read from the ledger itself: every receivable, payable and
// foreign bank line carries its currency and foreign amount.

export function formatRevaluationNumber(n: number | null | undefined): string {
  return `REV-${String(n ?? 0).padStart(4, "0")}`;
}

export interface RevaluationRow {
  kind: RevaluationKind;
  currency: string;
  /** Foreign bank accounts only. */
  bankAccountId: number | null;
  accountId: number;
  /** "Receivables", "Payables" or the bank account's name. */
  label: string;
  /** The open balance in the currency (payables as a positive amount owed). */
  foreignBalance: string;
  /** Null when the rate table has no rate for the currency on the date. */
  rate: string | null;
  baseBefore: string;
  baseAfter: string | null;
  /** after - before. For receivables and bank accounts a positive figure is a gain; for payables a loss. */
  adjustment: string | null;
}

/** Foreign and base balance per currency of one account's lines, as of a date. */
async function balancesByCurrency(db: Executor, companyId: number, accountId: number, date: string) {
  const [rows] = (await db.execute(sql`
    SELECT l.currency AS currency,
           COALESCE(SUM(CASE WHEN l.debit > 0 THEN l.foreign_amount ELSE -l.foreign_amount END), 0) AS fbalance,
           COALESCE(SUM(l.debit - l.credit), 0) AS bbalance
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
     WHERE e.company_id = ${companyId} AND e.status = 'posted' AND e.entry_date <= ${date}
       AND l.account_id = ${accountId} AND l.currency IS NOT NULL
     GROUP BY l.currency
     ORDER BY l.currency`)) as unknown as [Array<{ currency: string; fbalance: string; bbalance: string }>];
  return rows.map((r) => ({ currency: r.currency, foreign: money(r.fbalance), base: money(r.bbalance) }));
}

async function buildRows(db: Executor, companyId: number, date: string): Promise<RevaluationRow[]> {
  const [company] = await db
    .select({ receivable: companies.receivableAccountId, payable: companies.payableAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!company) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  const rates = new Map<string, string | null>();
  const rate = async (currency: string) => {
    if (!rates.has(currency)) rates.set(currency, await rateOn(db, companyId, currency, date));
    return rates.get(currency) ?? null;
  };
  const out: RevaluationRow[] = [];
  const add = async (
    row: Pick<RevaluationRow, "kind" | "currency" | "bankAccountId" | "accountId" | "label">,
    foreign: Decimal,
    base: Decimal,
  ) => {
    if (foreign.isZero() && base.isZero()) return;
    const r = await rate(row.currency);
    const after = r ? toBase(foreign, r) : null;
    out.push({
      ...row,
      foreignBalance: toDbAmount(foreign),
      rate: r,
      baseBefore: toDbAmount(base),
      baseAfter: after ? toDbAmount(after) : null,
      adjustment: after ? toDbAmount(after.minus(base)) : null,
    });
  };
  if (company.receivable) {
    for (const b of await balancesByCurrency(db, companyId, company.receivable, date)) {
      await add(
        { kind: "receivable", currency: b.currency, bankAccountId: null, accountId: company.receivable, label: "Receivables" },
        b.foreign,
        b.base,
      );
    }
  }
  if (company.payable) {
    // A liability: what is owed is credits minus debits.
    for (const b of await balancesByCurrency(db, companyId, company.payable, date)) {
      await add(
        { kind: "payable", currency: b.currency, bankAccountId: null, accountId: company.payable, label: "Payables" },
        b.foreign.neg(),
        b.base.neg(),
      );
    }
  }
  const banks = await db
    .select({ id: bankAccounts.id, accountId: bankAccounts.accountId, code: accounts.code, name: accounts.name, currency: accounts.currency })
    .from(bankAccounts)
    .innerJoin(accounts, eq(accounts.id, bankAccounts.accountId))
    .where(and(eq(bankAccounts.companyId, companyId), sql`${accounts.currency} IS NOT NULL`))
    .orderBy(asc(accounts.code));
  for (const bank of banks) {
    const [b] = await balancesByCurrency(db, companyId, bank.accountId, date);
    if (!b) continue;
    await add(
      { kind: "bank", currency: bank.currency!, bankAccountId: bank.id, accountId: bank.accountId, label: `${bank.code} ${bank.name}` },
      b.foreign,
      b.base,
    );
  }
  return out;
}

/** The last revaluation on record (not void), if any. */
export async function lastRevaluation(db: Executor, companyId: number) {
  const [last] = await db
    .select({ id: fxRevaluations.id, revaluationNumber: fxRevaluations.revaluationNumber, revaluationDate: fxRevaluations.revaluationDate })
    .from(fxRevaluations)
    .where(and(eq(fxRevaluations.companyId, companyId), eq(fxRevaluations.status, "posted")))
    .orderBy(desc(fxRevaluations.revaluationDate))
    .limit(1);
  return last ?? null;
}

/** What a revaluation on this date would post. Reads only. */
export async function previewRevaluation(db: Executor, companyId: number, date: string) {
  if (!isIsoDate(date)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const rows = await buildRows(db, companyId, date);
  const last = await lastRevaluation(db, companyId);
  const missingRates = [...new Set(rows.filter((r) => r.rate === null).map((r) => r.currency))];
  // Gain is positive: receivables and bank accounts worth more, payables worth less.
  const gain = rows.reduce<Decimal>(
    (s, r) => (r.adjustment === null ? s : r.kind === "payable" ? s.minus(r.adjustment) : s.plus(r.adjustment)),
    money(0),
  );
  return {
    date,
    rows,
    missingRates,
    netGain: toDbAmount(gain),
    nothingToPost: rows.every((r) => r.adjustment !== null && money(r.adjustment).isZero()),
    /** A revaluation must be dated after the last one. */
    blockedBy: last && date <= last.revaluationDate ? { ...last, label: formatRevaluationNumber(last.revaluationNumber) } : null,
  };
}
export type RevaluationPreview = Awaited<ReturnType<typeof previewRevaluation>>;

const revaluationInput = z.object({
  date: z.string().refine(isIsoDate, "Enter a valid date"),
  notes: z.string().trim().max(1000).nullish(),
});
export type RevaluationInput = z.input<typeof revaluationInput>;

/** One adjustment as two lines: the balance sheet account against the unrealised account. */
function adjustmentLines(row: RevaluationRow, unrealisedAccountId: number, rateText: string): EntryLineInput[] {
  const adj = money(row.adjustment!);
  // Receivables and bank accounts are assets (more value = debit); payables a liability (more owed = credit).
  const debitAccount = row.kind === "payable" ? adj.lt(0) : adj.gt(0);
  const value = toDbAmount(adj.abs());
  const memo = `${row.label} ${row.currency} at ${rateText}`.slice(0, 500);
  const item = { accountId: row.accountId, memo, currency: row.currency, foreignAmount: "0" };
  const other = { accountId: unrealisedAccountId, memo };
  return debitAccount
    ? [{ ...item, debit: value }, { ...other, credit: value }]
    : [{ ...other, debit: value }, { ...item, credit: value }];
}

const mirror = (lines: EntryLineInput[]): EntryLineInput[] =>
  lines.map((l) => ({ ...l, debit: l.credit, credit: l.debit }));

/** Posts a revaluation for the date at the rate table's rates. */
export async function postRevaluation(db: Executor, companyId: number, input: RevaluationInput) {
  const parsed = revaluationInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!company.fxUnrealisedAccountId) {
      throw new LedgerError("VALIDATION", "Choose the unrealised exchange gain/loss account under Settings → Currencies first.");
    }
    const last = await lastRevaluation(tx, companyId);
    if (last && d.date <= last.revaluationDate) {
      throw new LedgerError(
        "VALIDATION",
        `A revaluation must be dated after the last one (${formatRevaluationNumber(last.revaluationNumber)}, ${formatDate(last.revaluationDate)}).`,
      );
    }
    const rows = await buildRows(tx, companyId, d.date);
    const missing = [...new Set(rows.filter((r) => r.rate === null).map((r) => r.currency))];
    if (missing.length) {
      throw new LedgerError(
        "VALIDATION",
        `There is no ${missing.join(", ")} exchange rate on or before ${formatDate(d.date)}. Add one under Settings → Currencies.`,
      );
    }
    const changed = rows.filter((r) => !money(r.adjustment!).isZero());
    if (changed.length === 0) {
      throw new LedgerError("VALIDATION", "Nothing to revalue: every foreign balance is already at the rate for this date.");
    }

    const number = company.nextRevaluationNumber;
    const label = formatRevaluationNumber(number);
    const unrealised = company.fxUnrealisedAccountId;
    const openLines = changed.filter((r) => r.kind !== "bank").flatMap((r) => adjustmentLines(r, unrealised, r.rate!));
    const bankLines = changed.filter((r) => r.kind === "bank").flatMap((r) => adjustmentLines(r, unrealised, r.rate!));
    const nextDay = addDays(d.date, 1);
    let openItemsEntryId: number | null = null;
    let unwindEntryId: number | null = null;
    let bankEntryId: number | null = null;
    if (openLines.length) {
      const open = await createEntry(
        tx,
        companyId,
        { date: d.date, description: `Revaluation ${label}: receivables and payables`, reference: label, lines: openLines },
        { post: true, fx: true },
      );
      // Undone the next day: documents keep their booked rates.
      const unwind = await createEntry(
        tx,
        companyId,
        {
          date: nextDay,
          description: `Revaluation ${label}: receivables and payables back to booked rates`,
          reference: label,
          lines: mirror(openLines),
        },
        { post: true, fx: true },
      );
      openItemsEntryId = open.id;
      unwindEntryId = unwind.id;
    }
    if (bankLines.length) {
      const bank = await createEntry(
        tx,
        companyId,
        { date: d.date, description: `Revaluation ${label}: foreign bank accounts`, reference: label, lines: bankLines },
        { post: true, fx: true },
      );
      bankEntryId = bank.id;
    }
    const [{ id }] = await tx
      .insert(fxRevaluations)
      .values({
        companyId,
        revaluationNumber: number,
        revaluationDate: d.date,
        notes: d.notes || null,
        openItemsEntryId,
        unwindEntryId,
        bankEntryId,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await tx.insert(fxRevaluationLines).values(
      rows.map((r) => ({
        companyId,
        revaluationId: id,
        kind: r.kind,
        currency: r.currency,
        bankAccountId: r.bankAccountId,
        foreignBalance: r.foreignBalance,
        rate: r.rate!,
        baseBefore: r.baseBefore,
        baseAfter: r.baseAfter!,
        adjustment: r.adjustment!,
      })),
    );
    await tx
      .update(companies)
      .set({ nextRevaluationNumber: number + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "fx_revaluation",
      entityId: id,
      action: "post",
      details: { revaluationNumber: number, date: d.date, openItemsEntryId, unwindEntryId, bankEntryId },
    });
    return id;
  });
  return getRevaluation(db, companyId, id);
}

async function lockRevaluation(tx: Tx, companyId: number, id: number) {
  const [row] = await tx
    .select()
    .from(fxRevaluations)
    .where(and(eq(fxRevaluations.companyId, companyId), eq(fxRevaluations.id, id)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", "Revaluation not found.");
  return row;
}

/** Voids the latest revaluation: each of its entries is reversed on its own date. */
export async function voidRevaluation(db: Executor, companyId: number, id: number) {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rev = await lockRevaluation(tx, companyId, id);
    if (rev.status === "void") throw new LedgerError("ALREADY_REVERSED", "This revaluation is already void.");
    const last = await lastRevaluation(tx, companyId);
    if (last && last.id !== rev.id) {
      throw new LedgerError(
        "VALIDATION",
        `Only the latest revaluation can be voided. Void ${formatRevaluationNumber(last.revaluationNumber)} first.`,
      );
    }
    const label = formatRevaluationNumber(rev.revaluationNumber);
    const nextDay = addDays(rev.revaluationDate, 1);
    const reversals: number[] = [];
    for (const [entryId, date] of [
      [rev.openItemsEntryId, rev.revaluationDate],
      [rev.unwindEntryId, nextDay],
      [rev.bankEntryId, rev.revaluationDate],
    ] as Array<[number | null, string]>) {
      if (!entryId) continue;
      const reversal = await reverseEntry(tx, companyId, entryId, {
        date,
        description: `Void of revaluation ${label}`,
        fromDocument: true,
      });
      reversals.push(reversal.id);
    }
    await tx
      .update(fxRevaluations)
      .set({ status: "void", voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(fxRevaluations.id, id));
    await writeAudit(tx, {
      companyId,
      entityType: "fx_revaluation",
      entityId: id,
      action: "void",
      details: { revaluationNumber: rev.revaluationNumber, reversalEntryIds: reversals },
    });
  });
  return getRevaluation(db, companyId, id);
}

export async function getRevaluation(db: Executor, companyId: number, id: number) {
  const [rev] = await db
    .select()
    .from(fxRevaluations)
    .where(and(eq(fxRevaluations.companyId, companyId), eq(fxRevaluations.id, id)));
  if (!rev) throw new LedgerError("NOT_FOUND", "Revaluation not found.");
  const lines = await db
    .select({
      id: fxRevaluationLines.id,
      kind: fxRevaluationLines.kind,
      currency: fxRevaluationLines.currency,
      bankAccountId: fxRevaluationLines.bankAccountId,
      bankCode: accounts.code,
      bankName: accounts.name,
      foreignBalance: fxRevaluationLines.foreignBalance,
      rate: fxRevaluationLines.rate,
      baseBefore: fxRevaluationLines.baseBefore,
      baseAfter: fxRevaluationLines.baseAfter,
      adjustment: fxRevaluationLines.adjustment,
    })
    .from(fxRevaluationLines)
    .leftJoin(bankAccounts, eq(bankAccounts.id, fxRevaluationLines.bankAccountId))
    .leftJoin(accounts, eq(accounts.id, bankAccounts.accountId))
    .where(eq(fxRevaluationLines.revaluationId, id))
    .orderBy(asc(fxRevaluationLines.id));
  const entryIds = [rev.openItemsEntryId, rev.unwindEntryId, rev.bankEntryId].filter((v): v is number => v !== null);
  const entries = entryIds.length
    ? await db
        .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber, entryDate: journalEntries.entryDate })
        .from(journalEntries)
        .where(and(eq(journalEntries.companyId, companyId), inArray(journalEntries.id, entryIds)))
    : [];
  const userIds = [rev.createdBy, rev.voidedBy].filter((v): v is number => v !== null);
  const people = userIds.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  const last = rev.status === "posted" ? await lastRevaluation(db, companyId) : null;
  const gain = lines.reduce<Decimal>((s, l) => (l.kind === "payable" ? s.minus(l.adjustment) : s.plus(l.adjustment)), money(0));
  return {
    ...rev,
    label: formatRevaluationNumber(rev.revaluationNumber),
    lines: lines.map((l) => ({
      ...l,
      label: l.kind === "receivable" ? "Receivables" : l.kind === "payable" ? "Payables" : `${l.bankCode ?? ""} ${l.bankName ?? ""}`.trim(),
    })),
    netGain: toDbAmount(gain),
    openItemsEntry: entries.find((e) => e.id === rev.openItemsEntryId) ?? null,
    unwindEntry: entries.find((e) => e.id === rev.unwindEntryId) ?? null,
    bankEntry: entries.find((e) => e.id === rev.bankEntryId) ?? null,
    /** Only the latest one on record can be voided. */
    canVoid: rev.status === "posted" && last?.id === rev.id,
    createdByName: people.find((p) => p.id === rev.createdBy)?.name ?? null,
    voidedByName: people.find((p) => p.id === rev.voidedBy)?.name ?? null,
  };
}
export type RevaluationDetail = Awaited<ReturnType<typeof getRevaluation>>;

export async function listRevaluations(db: Executor, companyId: number, opts: { limit?: number } = {}) {
  const rows = await db
    .select({
      id: fxRevaluations.id,
      revaluationNumber: fxRevaluations.revaluationNumber,
      status: fxRevaluations.status,
      revaluationDate: fxRevaluations.revaluationDate,
      notes: fxRevaluations.notes,
      // Gain positive: payables count the other way.
      netGain: sql<string>`COALESCE((SELECT SUM(CASE WHEN rl.kind = 'payable' THEN -rl.adjustment ELSE rl.adjustment END)
        FROM fx_revaluation_lines rl WHERE rl.revaluation_id = fx_revaluations.id), 0)`,
    })
    .from(fxRevaluations)
    .where(eq(fxRevaluations.companyId, companyId))
    .orderBy(desc(fxRevaluations.revaluationDate), desc(fxRevaluations.id))
    .limit(opts.limit ?? 200);
  return rows.map((r) => ({ ...r, label: formatRevaluationNumber(r.revaluationNumber), netGain: toDbAmount(money(r.netGain)) }));
}

/** The revaluation a journal entry belongs to (its own entries or their reversals), if any. */
export async function findRevaluationForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = (
    (await db.execute(sql`
      SELECT r.id AS id, r.revaluation_number AS revaluationNumber, r.status AS status
        FROM fx_revaluations r
        JOIN journal_entries e ON e.id = ${entryId} AND e.company_id = r.company_id
       WHERE r.company_id = ${companyId}
         AND (r.open_items_entry_id IN (e.id, e.reversal_of_id)
              OR r.unwind_entry_id IN (e.id, e.reversal_of_id)
              OR r.bank_entry_id IN (e.id, e.reversal_of_id))
       LIMIT 1`)) as unknown as [Array<{ id: number; revaluationNumber: number; status: string }>]
  )[0];
  return row ? { id: Number(row.id), status: row.status, label: formatRevaluationNumber(row.revaluationNumber) } : null;
}

/**
 * Revaluation still sitting in an account on a date: the open-items
 * adjustment between the revaluation date and its undo the next day. Signed
 * like the account's ledger balance (debits minus credits). The aged reports
 * add it so they tie to the ledger on any date.
 */
export async function openItemsRevaluation(db: Executor, companyId: number, accountId: number, asOf: string): Promise<Decimal> {
  const [rows] = (await db.execute(sql`
    SELECT COALESCE(SUM(l.debit - l.credit), 0) AS net
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.entry_id
      JOIN fx_revaluations r ON r.company_id = e.company_id
           AND (r.open_items_entry_id IN (e.id, e.reversal_of_id) OR r.unwind_entry_id IN (e.id, e.reversal_of_id))
     WHERE e.company_id = ${companyId} AND e.status = 'posted' AND e.entry_date <= ${asOf}
       AND l.account_id = ${accountId}`)) as unknown as [Array<{ net: string }>];
  return money(rows[0]?.net ?? 0);
}
