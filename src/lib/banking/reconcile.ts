import { and, asc, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  bankAccounts,
  bankReconciliationLines,
  bankReconciliations,
  bankStatementLines,
  journalEntries,
  journalLines,
  users,
} from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { formatMoney, money, parseSignedAmount, sum, toDbAmount } from "@/lib/money";
import { ledgerBalanceSql, lockBankAccount, onStatementSql, ownCreditSql, ownDebitSql } from "./accounts";

// Bank reconciliation, one statement at a time.
//
// A reconciliation says: "on this date the bank showed this balance". Lines
// of the bank's ledger account are ticked as cleared until the opening
// balance plus the cleared lines equals the statement's closing balance; only
// then can it be completed, and a completed reconciliation is locked.
//
// Nothing is posted and no journal line changes: cleared lines are rows in
// bank_reconciliation_lines pointing at posted lines. A line clears once.
// The opening balance is always the closing balance of the reconciliation
// before, so the chain starts at zero and
//   statement balance + lines not yet cleared = ledger balance on that date
// holds for every statement. For a bank account kept in a foreign currency
// all of this is in that currency (the lines' foreign amounts); revaluation
// lines, which move no money, are left out.

const startInput = z.object({
  statementDate: z.string().refine(isIsoDate, "Enter the statement's end date"),
  closingBalance: z.string(),
  notes: z.string().trim().max(1000).nullish(),
});
export type StartReconciliationInput = z.input<typeof startInput>;

function parseBalance(text: string): string {
  try {
    return parseSignedAmount(text);
  } catch {
    throw new LedgerError("VALIDATION", "Enter the statement's closing balance as a number, such as 1,250.00 or -80.00.");
  }
}

async function lockReconciliation(tx: Tx, companyId: number, id: number) {
  const [rec] = await tx
    .select()
    .from(bankReconciliations)
    .where(and(eq(bankReconciliations.companyId, companyId), eq(bankReconciliations.id, id)))
    .for("update");
  if (!rec) throw new LedgerError("NOT_FOUND", "Reconciliation not found.");
  return rec;
}

function assertOpen(rec: { status: string }) {
  if (rec.status !== "open") {
    throw new LedgerError("IMMUTABLE", "This reconciliation is completed and locked. Reopen it to make changes.");
  }
}

/** The last completed reconciliation of a bank account, if any. */
export async function lastReconciliation(db: Executor, bankAccountId: number) {
  const [last] = await db
    .select({
      id: bankReconciliations.id,
      statementDate: bankReconciliations.statementDate,
      closingBalance: bankReconciliations.closingBalance,
    })
    .from(bankReconciliations)
    .where(and(eq(bankReconciliations.bankAccountId, bankAccountId), eq(bankReconciliations.status, "completed")))
    .orderBy(desc(bankReconciliations.statementDate))
    .limit(1);
  return last ?? null;
}

export async function startReconciliation(
  db: Executor,
  companyId: number,
  bankAccountId: number,
  input: StartReconciliationInput,
): Promise<{ id: number }> {
  const data = startInput.parse(input);
  const closingBalance = parseBalance(data.closingBalance);
  const id = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const bank = await lockBankAccount(tx, companyId, bankAccountId);
    if (!bank.isActive) throw new LedgerError("VALIDATION", "This bank account is inactive.");
    const [open] = await tx
      .select({ id: bankReconciliations.id })
      .from(bankReconciliations)
      .where(and(eq(bankReconciliations.bankAccountId, bankAccountId), eq(bankReconciliations.status, "open")));
    if (open) {
      throw new LedgerError("CONFLICT", "This bank account already has a reconciliation in progress. Finish or discard it first.");
    }
    const last = await lastReconciliation(tx, bankAccountId);
    if (last && data.statementDate <= last.statementDate) {
      throw new LedgerError(
        "VALIDATION",
        `The statement date must be after ${last.statementDate}, the date of the last reconciliation.`,
      );
    }
    const [{ id }] = await tx
      .insert(bankReconciliations)
      .values({
        companyId,
        bankAccountId,
        statementDate: data.statementDate,
        openingBalance: last?.closingBalance ?? "0.0000",
        closingBalance,
        notes: data.notes || null,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "bank_reconciliation",
      entityId: id,
      action: "start",
      details: { bankAccountId, statementDate: data.statementDate, closingBalance },
    });
    return id;
  });
  return { id };
}

/** Corrects the closing balance or notes of a reconciliation in progress. */
export async function updateReconciliation(
  db: Executor,
  companyId: number,
  reconciliationId: number,
  input: { closingBalance: string; notes?: string | null },
): Promise<void> {
  const closingBalance = parseBalance(input.closingBalance);
  const notes = (input.notes ?? "").trim().slice(0, 1000) || null;
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    assertOpen(await lockReconciliation(tx, companyId, reconciliationId));
    await tx.update(bankReconciliations).set({ closingBalance, notes }).where(eq(bankReconciliations.id, reconciliationId));
  });
}

export interface ReconciliationLine {
  lineId: number;
  entryId: number;
  entryNumber: number;
  entryDate: string;
  description: string;
  reference: string | null;
  memo: string | null;
  /** Money in (a debit to the bank account) or money out (a credit); the other is zero. */
  moneyIn: string;
  moneyOut: string;
  cleared: boolean;
  /** The imported statement row matched to this line, if any. */
  statementLine: { id: number; date: string; description: string } | null;
  /** The entry was voided (a reversing entry exists), or is itself such a reversal. */
  voided: boolean;
  isReversal: boolean;
  /** The other half of a void, when both are still uncleared: together they cancel out. */
  cancelsWithLineId: number | null;
}

/**
 * The lines a reconciliation works with: for one in progress, every posted
 * line of the bank's ledger account up to the statement date that no other
 * reconciliation has cleared; for a completed one, the lines it cleared.
 */
async function loadLines(
  db: Executor,
  companyId: number,
  rec: { id: number; status: string; statementDate: string },
  ledgerAccountId: number,
): Promise<ReconciliationLine[]> {
  const reversal = alias(journalEntries, "reversal");
  const rows = await db
    .select({
      lineId: journalLines.id,
      lineNo: journalLines.lineNo,
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      reference: journalEntries.reference,
      reversalOfId: journalEntries.reversalOfId,
      reversedById: reversal.id,
      memo: journalLines.memo,
      debit: ownDebitSql,
      credit: ownCreditSql,
      clearedIn: bankReconciliationLines.reconciliationId,
      statementId: bankStatementLines.id,
      statementDate: bankStatementLines.lineDate,
      statementDescription: bankStatementLines.description,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .leftJoin(bankReconciliationLines, eq(bankReconciliationLines.journalLineId, journalLines.id))
    .leftJoin(bankStatementLines, eq(bankStatementLines.journalLineId, journalLines.id))
    .leftJoin(reversal, eq(reversal.reversalOfId, journalEntries.id))
    .where(
      and(
        eq(journalLines.accountId, ledgerAccountId),
        eq(journalEntries.companyId, companyId),
        eq(journalEntries.status, "posted"),
        onStatementSql,
        rec.status === "open"
          ? and(
              lte(journalEntries.entryDate, rec.statementDate),
              or(isNull(bankReconciliationLines.id), eq(bankReconciliationLines.reconciliationId, rec.id)),
            )
          : eq(bankReconciliationLines.reconciliationId, rec.id),
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNumber), asc(journalLines.lineNo));

  // A void mirrors its entry line for line, so the two halves share a line number.
  const byEntryLine = new Map(rows.map((r) => [`${r.entryId}:${r.lineNo}`, r.lineId]));
  return rows.map((r) => {
    const otherEntry = r.reversalOfId ?? r.reversedById;
    return {
      lineId: r.lineId,
      entryId: r.entryId,
      entryNumber: r.entryNumber ?? 0,
      entryDate: r.entryDate,
      description: r.description,
      reference: r.reference,
      memo: r.memo,
      moneyIn: r.debit,
      moneyOut: r.credit,
      cleared: r.clearedIn !== null,
      statementLine:
        r.statementId === null
          ? null
          : { id: r.statementId, date: r.statementDate!, description: r.statementDescription! },
      voided: r.reversedById !== null,
      isReversal: r.reversalOfId !== null,
      cancelsWithLineId: otherEntry ? (byEntryLine.get(`${otherEntry}:${r.lineNo}`) ?? null) : null,
    };
  });
}

async function header(db: Executor, companyId: number, reconciliationId: number) {
  const [rec] = await db
    .select({
      id: bankReconciliations.id,
      bankAccountId: bankReconciliations.bankAccountId,
      statementDate: bankReconciliations.statementDate,
      openingBalance: bankReconciliations.openingBalance,
      closingBalance: bankReconciliations.closingBalance,
      status: bankReconciliations.status,
      notes: bankReconciliations.notes,
      completedAt: bankReconciliations.completedAt,
      completedBy: users.name,
      ledgerAccountId: bankAccounts.accountId,
      accountCode: accounts.code,
      accountName: accounts.name,
    })
    .from(bankReconciliations)
    .innerJoin(bankAccounts, eq(bankAccounts.id, bankReconciliations.bankAccountId))
    .innerJoin(accounts, eq(accounts.id, bankAccounts.accountId))
    .leftJoin(users, eq(users.id, bankReconciliations.completedBy))
    .where(and(eq(bankReconciliations.companyId, companyId), eq(bankReconciliations.id, reconciliationId)));
  if (!rec) throw new LedgerError("NOT_FOUND", "Reconciliation not found.");
  return rec;
}

function totals(rec: { openingBalance: string; closingBalance: string }, lines: ReconciliationLine[]) {
  const cleared = lines.filter((l) => l.cleared);
  const clearedIn = sum(cleared.map((l) => l.moneyIn));
  const clearedOut = sum(cleared.map((l) => l.moneyOut));
  const clearedBalance = money(rec.openingBalance).plus(clearedIn).minus(clearedOut);
  return {
    clearedIn: toDbAmount(clearedIn),
    clearedOut: toDbAmount(clearedOut),
    clearedBalance: toDbAmount(clearedBalance),
    /** Statement closing balance minus the cleared balance; zero when reconciled. */
    difference: toDbAmount(money(rec.closingBalance).minus(clearedBalance)),
  };
}

export async function getReconciliation(db: Executor, companyId: number, reconciliationId: number) {
  const rec = await header(db, companyId, reconciliationId);
  const lines = await loadLines(db, companyId, rec, rec.ledgerAccountId);
  const [later] = await db
    .select({ id: bankReconciliations.id })
    .from(bankReconciliations)
    .where(
      and(
        eq(bankReconciliations.bankAccountId, rec.bankAccountId),
        gt(bankReconciliations.statementDate, rec.statementDate),
      ),
    )
    .limit(1);
  return { ...rec, lines, ...totals(rec, lines), isLatest: !later };
}
export type ReconciliationDetail = Awaited<ReturnType<typeof getReconciliation>>;

export async function listReconciliations(db: Executor, companyId: number, bankAccountId: number) {
  return db
    .select({
      id: bankReconciliations.id,
      statementDate: bankReconciliations.statementDate,
      openingBalance: bankReconciliations.openingBalance,
      closingBalance: bankReconciliations.closingBalance,
      status: bankReconciliations.status,
      completedAt: bankReconciliations.completedAt,
      completedBy: users.name,
      lines: sql<number>`(SELECT COUNT(*) FROM bank_reconciliation_lines c WHERE c.reconciliation_id = ${bankReconciliations.id})`,
    })
    .from(bankReconciliations)
    .leftJoin(users, eq(users.id, bankReconciliations.completedBy))
    .where(and(eq(bankReconciliations.companyId, companyId), eq(bankReconciliations.bankAccountId, bankAccountId)))
    .orderBy(desc(bankReconciliations.statementDate));
}

/** Ticks or unticks lines of a reconciliation in progress. */
export async function setCleared(
  db: Executor,
  companyId: number,
  reconciliationId: number,
  input: { lineIds: number[]; cleared: boolean },
): Promise<void> {
  const ids = [...new Set(input.lineIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return;
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rec = await lockReconciliation(tx, companyId, reconciliationId);
    assertOpen(rec);
    if (!input.cleared) {
      await tx
        .delete(bankReconciliationLines)
        .where(
          and(
            eq(bankReconciliationLines.reconciliationId, reconciliationId),
            inArray(bankReconciliationLines.journalLineId, ids),
          ),
        );
      return;
    }
    const bank = await lockBankAccount(tx, companyId, rec.bankAccountId);
    const candidates = new Map((await loadLines(tx, companyId, rec, bank.accountId)).map((l) => [l.lineId, l]));
    const toInsert: number[] = [];
    for (const id of ids) {
      const line = candidates.get(id);
      if (!line) {
        throw new LedgerError(
          "VALIDATION",
          "A line can't be cleared here: it is not on this bank account, is dated after the statement, or was cleared by another reconciliation.",
        );
      }
      if (!line.cleared) toInsert.push(id);
    }
    await insertCleared(tx, companyId, reconciliationId, toInsert);
  });
}

async function insertCleared(tx: Tx, companyId: number, reconciliationId: number, lineIds: number[]) {
  for (let i = 0; i < lineIds.length; i += 500) {
    await tx
      .insert(bankReconciliationLines)
      .values(lineIds.slice(i, i + 500).map((journalLineId) => ({ companyId, reconciliationId, journalLineId })));
  }
}

export type BulkTick = "matched" | "cancelled" | "all" | "none";

/**
 * Ticks many lines at once:
 * - matched: lines matched to an imported statement row dated up to the statement date;
 * - cancelled: both halves of a void that never reached the bank (they net to zero);
 * - all: every line listed; none: clears every tick.
 * Returns how many lines were newly ticked (or unticked, for none).
 */
export async function tickBulk(db: Executor, companyId: number, reconciliationId: number, which: BulkTick): Promise<number> {
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rec = await lockReconciliation(tx, companyId, reconciliationId);
    assertOpen(rec);
    const bank = await lockBankAccount(tx, companyId, rec.bankAccountId);
    const lines = await loadLines(tx, companyId, rec, bank.accountId);
    if (which === "none") {
      await tx.delete(bankReconciliationLines).where(eq(bankReconciliationLines.reconciliationId, reconciliationId));
      return lines.filter((l) => l.cleared).length;
    }
    const pick = lines.filter((l) => {
      if (l.cleared) return false;
      if (which === "all") return true;
      if (which === "cancelled") return l.cancelsWithLineId !== null;
      // A row matched to an entry that was voided since needs a new match, not a tick.
      return l.statementLine !== null && l.statementLine.date <= rec.statementDate && !l.voided && !l.isReversal;
    });
    await insertCleared(
      tx,
      companyId,
      reconciliationId,
      pick.map((l) => l.lineId),
    );
    return pick.length;
  });
}

/** Completes a reconciliation. Refused unless the cleared balance equals the statement's closing balance. */
export async function completeReconciliation(db: Executor, companyId: number, reconciliationId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rec = await lockReconciliation(tx, companyId, reconciliationId);
    assertOpen(rec);
    const bank = await lockBankAccount(tx, companyId, rec.bankAccountId);
    const t = totals(rec, await loadLines(tx, companyId, rec, bank.accountId));
    if (!money(t.difference).isZero()) {
      throw new LedgerError(
        "VALIDATION",
        `The reconciliation is out by ${formatMoney(t.difference)}: the cleared balance is ${formatMoney(t.clearedBalance)} and the statement shows ${formatMoney(rec.closingBalance)}. It can be finished only when the difference is zero.`,
      );
    }
    await tx
      .update(bankReconciliations)
      .set({ status: "completed", completedAt: new Date(), completedBy: currentActor()?.userId ?? null })
      .where(eq(bankReconciliations.id, reconciliationId));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_reconciliation",
      entityId: reconciliationId,
      action: "complete",
      details: { statementDate: rec.statementDate, closingBalance: rec.closingBalance },
    });
  });
}

/** Reopens the latest completed reconciliation of its bank account, so it can be corrected. */
export async function reopenReconciliation(db: Executor, companyId: number, reconciliationId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rec = await lockReconciliation(tx, companyId, reconciliationId);
    if (rec.status !== "completed") throw new LedgerError("VALIDATION", "This reconciliation is already in progress.");
    const [later] = await tx
      .select({ id: bankReconciliations.id })
      .from(bankReconciliations)
      .where(
        and(
          eq(bankReconciliations.bankAccountId, rec.bankAccountId),
          gt(bankReconciliations.statementDate, rec.statementDate),
        ),
      )
      .limit(1);
    if (later) {
      throw new LedgerError(
        "IMMUTABLE",
        "Only the latest reconciliation of a bank account can be reopened. Reopen or discard the later ones first.",
      );
    }
    await tx
      .update(bankReconciliations)
      .set({ status: "open", completedAt: null, completedBy: null })
      .where(eq(bankReconciliations.id, reconciliationId));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_reconciliation",
      entityId: reconciliationId,
      action: "reopen",
      details: { statementDate: rec.statementDate },
    });
  });
}

/** Throws away a reconciliation in progress (its ticks, not any ledger data). */
export async function discardReconciliation(db: Executor, companyId: number, reconciliationId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const rec = await lockReconciliation(tx, companyId, reconciliationId);
    assertOpen(rec);
    await tx.delete(bankReconciliationLines).where(eq(bankReconciliationLines.reconciliationId, reconciliationId));
    await tx.delete(bankReconciliations).where(eq(bankReconciliations.id, reconciliationId));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_reconciliation",
      entityId: reconciliationId,
      action: "discard",
      details: { bankAccountId: rec.bankAccountId, statementDate: rec.statementDate },
    });
  });
}

export interface OutstandingLine {
  lineId: number;
  entryId: number;
  entryNumber: number;
  entryDate: string;
  description: string;
  reference: string | null;
  moneyIn: string;
  moneyOut: string;
}

/**
 * The reconciliation report of a statement:
 *   statement balance + outstanding deposits - outstanding payments
 *     = ledger balance on the statement date.
 * Outstanding lines are rebuilt as of the statement: posted lines dated up
 * to it that no reconciliation up to that date has cleared. Later
 * reconciliations don't change an old report.
 */
export async function reconciliationReport(db: Executor, companyId: number, reconciliationId: number) {
  const rec = await header(db, companyId, reconciliationId);
  const rows = await db
    .select({
      lineId: journalLines.id,
      entryId: journalEntries.id,
      entryNumber: journalEntries.entryNumber,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      reference: journalEntries.reference,
      debit: ownDebitSql,
      credit: ownCreditSql,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and(
        eq(journalLines.accountId, rec.ledgerAccountId),
        eq(journalEntries.companyId, companyId),
        eq(journalEntries.status, "posted"),
        onStatementSql,
        lte(journalEntries.entryDate, rec.statementDate),
        sql`NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines c
                          JOIN bank_reconciliations r ON r.id = c.reconciliation_id
                         WHERE c.journal_line_id = ${journalLines.id} AND r.statement_date <= ${rec.statementDate})`,
      ),
    )
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.entryNumber), asc(journalLines.lineNo));
  const [{ ledgerBalance }] = await db
    // The id is passed as a value: in a single-table query a column would lose its table prefix.
    .select({ ledgerBalance: ledgerBalanceSql(rec.ledgerAccountId, rec.statementDate) })
    .from(bankAccounts)
    .where(eq(bankAccounts.id, rec.bankAccountId));

  const line = (r: (typeof rows)[number]): OutstandingLine => ({
    lineId: r.lineId,
    entryId: r.entryId,
    entryNumber: r.entryNumber ?? 0,
    entryDate: r.entryDate,
    description: r.description,
    reference: r.reference,
    moneyIn: r.debit,
    moneyOut: r.credit,
  });
  const deposits = rows.filter((r) => money(r.debit).gt(0)).map(line);
  const payments = rows.filter((r) => money(r.credit).gt(0)).map(line);
  const depositsTotal = sum(deposits.map((l) => l.moneyIn));
  const paymentsTotal = sum(payments.map((l) => l.moneyOut));
  const adjusted = money(rec.closingBalance).plus(depositsTotal).minus(paymentsTotal);
  return {
    reconciliation: rec,
    statementBalance: rec.closingBalance,
    outstandingDeposits: deposits,
    outstandingPayments: payments,
    depositsTotal: toDbAmount(depositsTotal),
    paymentsTotal: toDbAmount(paymentsTotal),
    /** Statement balance adjusted for the outstanding lines. */
    adjustedBalance: toDbAmount(adjusted),
    ledgerBalance: toDbAmount(money(ledgerBalance)),
    reconciles: adjusted.eq(ledgerBalance),
  };
}
export type ReconciliationReport = Awaited<ReturnType<typeof reconciliationReport>>;

/** The reconciliation that cleared each of these journal lines (completed ones only), for the journal entry page. */
export async function clearedLines(db: Executor, companyId: number, lineIds: number[]) {
  if (lineIds.length === 0) return new Map<number, { reconciliationId: number; bankAccountId: number; statementDate: string }>();
  const rows = await db
    .select({
      lineId: bankReconciliationLines.journalLineId,
      reconciliationId: bankReconciliations.id,
      bankAccountId: bankReconciliations.bankAccountId,
      statementDate: bankReconciliations.statementDate,
    })
    .from(bankReconciliationLines)
    .innerJoin(bankReconciliations, eq(bankReconciliations.id, bankReconciliationLines.reconciliationId))
    .where(
      and(
        eq(bankReconciliationLines.companyId, companyId),
        eq(bankReconciliations.status, "completed"),
        inArray(bankReconciliationLines.journalLineId, lineIds),
      ),
    );
  return new Map(rows.map((r) => [r.lineId, r]));
}
