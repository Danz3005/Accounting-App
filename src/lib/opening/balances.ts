import { and, desc, eq, or, sql } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, companies, journalEntries, journalLines, openingBalances, users, type Account } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry, type EntryLineInput } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, parseAmount, toDbAmount } from "@/lib/money";

// The account balances brought over from another system (the old trial
// balance), posted as one journal entry. Whatever the lines don't balance by
// goes to the opening balance account. Receivables, payables and stock are
// not part of it: they come over as opening invoices, bills, credit notes
// and opening stock, which post to the same opening balance account.

export interface OpeningLineInput {
  accountId: number;
  debit?: string | null;
  credit?: string | null;
  /** Accounts kept in a foreign currency: the balance in that currency. */
  foreignAmount?: string | null;
}

export interface OpeningBalancesInput {
  date: string;
  notes?: string | null;
  lines: OpeningLineInput[];
}

export interface OpeningAccountRow {
  id: number;
  code: string;
  name: string;
  type: Account["type"];
  currency: string | null;
}

/**
 * The accounts an opening entry may carry: active and postable, without
 * Accounts Receivable, Accounts Payable, control accounts (stock) and the
 * opening balance account itself.
 */
export async function openingAccounts(db: Executor, companyId: number): Promise<{ rows: OpeningAccountRow[]; excluded: OpeningAccountRow[] }> {
  const company = await companyRoles(db, companyId);
  const all = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, type: accounts.type, currency: accounts.currency, isControl: accounts.isControl })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.isPostable, true), eq(accounts.isActive, true)))
    .orderBy(accounts.code);
  const rows: OpeningAccountRow[] = [];
  const excluded: OpeningAccountRow[] = [];
  for (const { isControl, ...a } of all) {
    if (a.id === company.openingBalanceAccountId) continue;
    if (isControl || a.id === company.receivableAccountId || a.id === company.payableAccountId) excluded.push(a);
    else rows.push(a);
  }
  return { rows, excluded };
}

async function companyRoles(db: Executor, companyId: number) {
  const [c] = await db
    .select({
      openingBalanceAccountId: companies.openingBalanceAccountId,
      receivableAccountId: companies.receivableAccountId,
      payableAccountId: companies.payableAccountId,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!c) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  return c;
}

/** Posts the opening entry. Blank lines are dropped; the difference goes to the opening balance account. */
export async function postOpeningBalances(db: Executor, companyId: number, input: OpeningBalancesInput): Promise<{ id: number; journalEntryId: number }> {
  if (!isIsoDate(input.date)) throw new LedgerError("VALIDATION", "Enter a valid opening date.");
  const notes = (input.notes ?? "").trim().slice(0, 1000) || null;
  const lineErrors: Record<number, string> = {};
  const typed: Array<{ row: number; accountId: number; debit: string; credit: string; foreignAmount: string | null }> = [];
  input.lines.forEach((l, row) => {
    const blank = (v: unknown) => String(v ?? "").trim() === "";
    if (blank(l.debit) && blank(l.credit) && blank(l.foreignAmount)) return;
    try {
      const debit = parseAmount(l.debit);
      const credit = parseAmount(l.credit);
      const foreignAmount = blank(l.foreignAmount) ? null : parseAmount(l.foreignAmount);
      if (money(debit).gt(0) && money(credit).gt(0)) lineErrors[row] = "Enter a debit or a credit, not both";
      else if (money(debit).isZero() && money(credit).isZero()) lineErrors[row] = "Enter the balance as a debit or a credit";
      else typed.push({ row, accountId: Number(l.accountId), debit, credit, foreignAmount });
    } catch {
      lineErrors[row] = "Amounts must be positive numbers with up to 4 decimals";
    }
  });
  if (Object.keys(lineErrors).length > 0) throw new LedgerError("VALIDATION", "Some balances are invalid.", { lineErrors });
  if (typed.length === 0) throw new LedgerError("VALIDATION", "Enter at least one account balance.");
  if (new Set(typed.map((l) => l.accountId)).size !== typed.length) {
    throw new LedgerError("VALIDATION", "Each account can appear once.");
  }

  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    if (!company.openingBalanceAccountId) {
      throw new LedgerError("VALIDATION", "Choose the opening balance account first.");
    }
    const { rows: allowed, excluded } = await openingAccounts(tx, companyId);
    const byId = new Map(allowed.map((a) => [a.id, a]));
    for (const l of typed) {
      const a = byId.get(l.accountId);
      if (a) {
        if (a.currency && !money(l.foreignAmount ?? 0).gt(0)) {
          lineErrors[l.row] = `Enter the balance in ${a.currency} too`;
        }
        continue;
      }
      const out = excluded.find((x) => x.id === l.accountId);
      if (out && out.id === company.receivableAccountId) {
        throw new LedgerError("ACCOUNT_INVALID", `${out.code} ${out.name}: enter what customers owe as opening invoices, not here.`);
      }
      if (out && out.id === company.payableAccountId) {
        throw new LedgerError("ACCOUNT_INVALID", `${out.code} ${out.name}: enter what you owe suppliers as opening bills, not here.`);
      }
      if (out) throw new LedgerError("ACCOUNT_INVALID", `${out.code} ${out.name} is kept by the inventory module: enter it as opening stock.`);
      throw new LedgerError("ACCOUNT_INVALID", "Choose active, postable accounts of this company.");
    }
    if (Object.keys(lineErrors).length > 0) throw new LedgerError("VALIDATION", "Some balances are invalid.", { lineErrors });

    const lines: EntryLineInput[] = typed.map((l) => ({
      accountId: l.accountId,
      debit: l.debit,
      credit: l.credit,
      memo: "Opening balance",
      ...(byId.get(l.accountId)?.currency ? { currency: byId.get(l.accountId)!.currency, foreignAmount: l.foreignAmount } : {}),
    }));
    const difference = typed.reduce((d, l) => d.plus(l.debit).minus(l.credit), money(0));
    if (!difference.isZero()) {
      lines.push({
        accountId: company.openingBalanceAccountId,
        ...(difference.gt(0) ? { credit: toDbAmount(difference) } : { debit: toDbAmount(difference.neg()) }),
        memo: "Balancing amount",
      });
    }
    if (lines.length < 2) throw new LedgerError("VALIDATION", "Enter at least one account balance.");
    const entry = await createEntry(
      tx,
      companyId,
      { date: input.date, description: "Opening balances", reference: "OPENING", lines },
      { post: true },
    );
    const [{ id }] = await tx
      .insert(openingBalances)
      .values({
        companyId,
        status: "posted",
        openingDate: input.date,
        notes,
        journalEntryId: entry.id,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "opening_balance",
      entityId: id,
      action: "post",
      details: { date: input.date, accounts: typed.length, balancing: toDbAmount(difference.neg()), journalEntryId: entry.id },
    });
    return { id, journalEntryId: entry.id };
  });
}

/** Cancels an opening entry by posting its reversal. Enter the right balances again afterwards. */
export async function voidOpeningBalances(db: Executor, companyId: number, id: number, opts: { date: string }): Promise<void> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter a valid void date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [row] = await tx
      .select()
      .from(openingBalances)
      .where(and(eq(openingBalances.companyId, companyId), eq(openingBalances.id, id)))
      .for("update");
    if (!row) throw new LedgerError("NOT_FOUND", "Those opening balances were not found.");
    if (row.status === "void") throw new LedgerError("ALREADY_REVERSED", "These opening balances are already void.");
    if (opts.date < row.openingDate) throw new LedgerError("VALIDATION", "The void date cannot be before the opening date.");
    const reversal = await reverseEntry(tx, companyId, row.journalEntryId, {
      date: opts.date,
      description: `Void of the opening balances of ${row.openingDate}`,
      fromDocument: true,
    });
    await tx
      .update(openingBalances)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(openingBalances.id, id));
    await writeAudit(tx, {
      companyId,
      entityType: "opening_balance",
      entityId: id,
      action: "void",
      details: { date: opts.date, voidEntryId: reversal.id },
    });
  });
}

export interface OpeningBalanceRow {
  id: number;
  status: "posted" | "void";
  openingDate: string;
  notes: string | null;
  journalEntryId: number;
  entryNumber: number | null;
  voidEntryId: number | null;
  /** Debits of the entry (= its credits). */
  total: string;
  accounts: number;
  createdBy: string | null;
}

export async function listOpeningBalances(db: Executor, companyId: number): Promise<OpeningBalanceRow[]> {
  return db
    .select({
      id: openingBalances.id,
      status: openingBalances.status,
      openingDate: openingBalances.openingDate,
      notes: openingBalances.notes,
      journalEntryId: openingBalances.journalEntryId,
      entryNumber: journalEntries.entryNumber,
      voidEntryId: openingBalances.voidEntryId,
      total: sql<string>`(SELECT COALESCE(SUM(l.debit), 0) FROM journal_lines l WHERE l.entry_id = ${openingBalances.journalEntryId})`,
      accounts: sql<number>`(SELECT COUNT(*) FROM journal_lines l WHERE l.entry_id = ${openingBalances.journalEntryId})`.mapWith(Number),
      createdBy: users.name,
    })
    .from(openingBalances)
    .innerJoin(journalEntries, eq(journalEntries.id, openingBalances.journalEntryId))
    .leftJoin(users, eq(users.id, openingBalances.createdBy))
    .where(eq(openingBalances.companyId, companyId))
    .orderBy(desc(openingBalances.openingDate), desc(openingBalances.id));
}

/** The opening balances an entry belongs to (as their entry or the void's reversal), if any. */
export async function findOpeningBalanceForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: openingBalances.id, openingDate: openingBalances.openingDate, status: openingBalances.status })
    .from(openingBalances)
    .where(
      and(eq(openingBalances.companyId, companyId), or(eq(openingBalances.journalEntryId, entryId), eq(openingBalances.voidEntryId, entryId))),
    );
  return row ?? null;
}

/** What the opening balance account holds now (credits less debits, posted entries). Zero when everything brought over balances. */
export async function openingAccountBalance(db: Executor, companyId: number, accountId: number): Promise<string> {
  const [row] = await db
    .select({ balance: sql<string>`COALESCE(SUM(${journalLines.credit} - ${journalLines.debit}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(and(eq(journalEntries.companyId, companyId), eq(journalEntries.status, "posted"), eq(journalLines.accountId, accountId)));
  return toDbAmount(money(row.balance));
}
