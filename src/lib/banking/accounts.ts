import { and, asc, eq, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  bankAccounts,
  bankReconciliations,
  bankStatementImports,
  companies,
  BANK_ACCOUNT_KINDS,
  type BankAccountKind,
} from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { csvMappingSchema, type CsvMapping } from "./mapping";

// Bank accounts: the cash and bank ledger accounts that are reconciled
// against statements and count as cash in the cash flow statement. A bank
// account is only a label on a ledger account; the money is still posted to
// that account like any other.

export const BANK_ACCOUNT_KIND_LABELS: Record<BankAccountKind, string> = {
  bank: "Bank account",
  cash: "Cash",
};

const bankAccountInput = z.object({
  accountId: z.coerce.number({ message: "Choose the ledger account" }).int().positive("Choose the ledger account"),
  kind: z.enum(BANK_ACCOUNT_KINDS).default("bank"),
  bankName: z.string().trim().max(200).nullish(),
  numberTail: z
    .string()
    .trim()
    .regex(/^\d{0,4}$/, "Enter up to the last 4 digits of the account number")
    .nullish(),
});
export type BankAccountInput = z.input<typeof bankAccountInput>;

const bankAccountUpdate = bankAccountInput.omit({ accountId: true }).extend({ isActive: z.boolean().optional() });
export type BankAccountUpdate = z.input<typeof bankAccountUpdate>;

/** Posted balance of a ledger account (debits minus credits), optionally up to a date. */
export const ledgerBalanceSql = (accountId: unknown, asOf?: unknown) =>
  asOf === undefined
    ? sql<string>`(SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = ${accountId} AND e.status = 'posted')`
    : sql<string>`(SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l
        JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = ${accountId} AND e.status = 'posted' AND e.entry_date <= ${asOf})`;

const selection = {
  id: bankAccounts.id,
  accountId: bankAccounts.accountId,
  kind: bankAccounts.kind,
  bankName: bankAccounts.bankName,
  numberTail: bankAccounts.numberTail,
  csvMapping: bankAccounts.csvMapping,
  isActive: bankAccounts.isActive,
  code: accounts.code,
  name: accounts.name,
  accountActive: accounts.isActive,
};

function withMapping<T extends { csvMapping: unknown }>(row: T): Omit<T, "csvMapping"> & { csvMapping: CsvMapping | null } {
  const parsed = csvMappingSchema.safeParse(row.csvMapping);
  return { ...row, csvMapping: parsed.success ? parsed.data : null };
}

export async function getBankAccount(db: Executor, companyId: number, id: number) {
  const [row] = await db
    .select(selection)
    .from(bankAccounts)
    .innerJoin(accounts, eq(accounts.id, bankAccounts.accountId))
    .where(and(eq(bankAccounts.companyId, companyId), eq(bankAccounts.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", "Bank account not found.");
  return withMapping(row);
}
export type BankAccountDetail = Awaited<ReturnType<typeof getBankAccount>>;

/** Locks the bank account row, so its reconciliations and matches change one at a time. */
export async function lockBankAccount(tx: Tx, companyId: number, id: number) {
  const [row] = await tx
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.companyId, companyId), eq(bankAccounts.id, id)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", "Bank account not found.");
  return row;
}

/**
 * Every bank and cash account with its book balance, where its
 * reconciliation stands and how much is waiting for attention.
 */
export async function listBankAccounts(db: Executor, companyId: number, opts: { activeOnly?: boolean } = {}) {
  const conds = [eq(bankAccounts.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(bankAccounts.isActive, true));
  const rows = await db
    .select({
      ...selection,
      balance: ledgerBalanceSql(bankAccounts.accountId),
      lastReconciledDate: sql<string | null>`(SELECT DATE_FORMAT(MAX(r.statement_date), '%Y-%m-%d') FROM bank_reconciliations r
         WHERE r.bank_account_id = ${bankAccounts.id} AND r.status = 'completed')`,
      lastReconciledBalance: sql<string | null>`(SELECT r.closing_balance FROM bank_reconciliations r
         WHERE r.bank_account_id = ${bankAccounts.id} AND r.status = 'completed'
         ORDER BY r.statement_date DESC LIMIT 1)`,
      openReconciliationId: sql<number | null>`(SELECT r.id FROM bank_reconciliations r
         WHERE r.bank_account_id = ${bankAccounts.id} AND r.status = 'open' LIMIT 1)`,
      toReview: sql<number>`(SELECT COUNT(*) FROM bank_statement_lines s
         WHERE s.bank_account_id = ${bankAccounts.id} AND s.journal_line_id IS NULL AND s.ignored = 0)`,
      uncleared: sql<number>`(SELECT COUNT(*) FROM journal_lines l
         JOIN journal_entries e ON e.id = l.entry_id
        WHERE l.account_id = ${bankAccounts.accountId} AND e.status = 'posted'
          AND NOT EXISTS (SELECT 1 FROM bank_reconciliation_lines c
                            JOIN bank_reconciliations r ON r.id = c.reconciliation_id
                           WHERE c.journal_line_id = l.id AND r.status = 'completed'))`,
    })
    .from(bankAccounts)
    .innerJoin(accounts, eq(accounts.id, bankAccounts.accountId))
    .where(and(...conds))
    .orderBy(asc(accounts.code));
  return rows.map((r) => ({
    ...withMapping(r),
    openReconciliationId: r.openReconciliationId === null ? null : Number(r.openReconciliationId),
    toReview: Number(r.toReview),
    uncleared: Number(r.uncleared),
  }));
}
export type BankAccountSummary = Awaited<ReturnType<typeof listBankAccounts>>[number];

/** Statement rows waiting for a match across all bank accounts (for the dashboard). */
export async function bankRowsToReview(db: Executor, companyId: number): Promise<number> {
  const [row] = await db
    .select({
      n: sql<number>`(SELECT COUNT(*) FROM bank_statement_lines s
         WHERE s.company_id = ${companyId} AND s.journal_line_id IS NULL AND s.ignored = 0)`,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  return Number(row?.n ?? 0);
}

/** The ledger accounts that are cash: every registered bank account, active or not. */
export async function cashAccountIds(db: Executor, companyId: number): Promise<number[]> {
  const rows = await db
    .select({ accountId: bankAccounts.accountId })
    .from(bankAccounts)
    .where(eq(bankAccounts.companyId, companyId));
  return rows.map((r) => r.accountId);
}

/** Asset accounts that can still become a bank account. */
export async function availableLedgerAccounts(db: Executor, companyId: number) {
  const [company] = await db
    .select({ receivable: companies.receivableAccountId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const taken = await cashAccountIds(db, companyId);
  const exclude = [...taken, ...(company?.receivable ? [company.receivable] : [])];
  return db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name })
    .from(accounts)
    .where(
      and(
        eq(accounts.companyId, companyId),
        eq(accounts.type, "asset"),
        eq(accounts.isPostable, true),
        eq(accounts.isActive, true),
        eq(accounts.isControl, false),
        exclude.length ? notInArray(accounts.id, exclude) : undefined,
      ),
    )
    .orderBy(asc(accounts.code));
}

async function assertLedgerAccount(tx: Tx, companyId: number, accountId: number, receivableAccountId: number | null) {
  const [a] = await tx
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, accountId)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", "Choose the ledger account.");
  if (a.type !== "asset" || !a.isPostable || !a.isActive) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} can't be a bank account. Choose an active asset account.`);
  }
  if (a.isControl) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} is a control account and can't be a bank account.`);
  }
  if (a.id === receivableAccountId) {
    throw new LedgerError("ACCOUNT_INVALID", "The receivable account can't be a bank account.");
  }
  const [taken] = await tx.select({ id: bankAccounts.id }).from(bankAccounts).where(eq(bankAccounts.accountId, accountId));
  if (taken) throw new LedgerError("CONFLICT", `${a.code} ${a.name} is already a bank account.`);
  return a;
}

export async function createBankAccount(db: Executor, companyId: number, input: BankAccountInput) {
  const data = bankAccountInput.parse(input);
  const id = await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const account = await assertLedgerAccount(tx, companyId, data.accountId, company.receivableAccountId);
    const [{ id }] = await tx
      .insert(bankAccounts)
      .values({
        companyId,
        accountId: data.accountId,
        kind: data.kind,
        bankName: data.bankName || null,
        numberTail: data.numberTail || null,
      })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "bank_account",
      entityId: id,
      action: "create",
      details: { account: `${account.code} ${account.name}`, kind: data.kind },
    });
    return id;
  });
  return getBankAccount(db, companyId, id);
}

/** The ledger account is fixed; everything else can change. */
export async function updateBankAccount(db: Executor, companyId: number, id: number, input: BankAccountUpdate) {
  const data = bankAccountUpdate.parse(input);
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const before = await lockBankAccount(tx, companyId, id);
    await tx
      .update(bankAccounts)
      .set({
        kind: data.kind,
        bankName: data.bankName || null,
        numberTail: data.numberTail || null,
        ...(data.isActive === undefined ? {} : { isActive: data.isActive }),
      })
      .where(eq(bankAccounts.id, id));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_account",
      entityId: id,
      action: data.isActive === false && before.isActive ? "deactivate" : "update",
      details: { kind: data.kind, bankName: data.bankName || null, isActive: data.isActive ?? before.isActive },
    });
  });
  return getBankAccount(db, companyId, id);
}

/** Only a bank account without reconciliations or imports can be removed; otherwise deactivate it. */
export async function deleteBankAccount(db: Executor, companyId: number, id: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const row = await lockBankAccount(tx, companyId, id);
    const [rec] = await tx
      .select({ id: bankReconciliations.id })
      .from(bankReconciliations)
      .where(eq(bankReconciliations.bankAccountId, id))
      .limit(1);
    const [imp] = await tx
      .select({ id: bankStatementImports.id })
      .from(bankStatementImports)
      .where(eq(bankStatementImports.bankAccountId, id))
      .limit(1);
    if (rec || imp) {
      throw new LedgerError(
        "IMMUTABLE",
        "This bank account has reconciliations or imported statements, so it can't be removed. Deactivate it instead.",
      );
    }
    await tx.delete(bankAccounts).where(eq(bankAccounts.id, id));
    await writeAudit(tx, {
      companyId,
      entityType: "bank_account",
      entityId: id,
      action: "delete",
      details: { accountId: row.accountId },
    });
  });
}

/** Remembers the CSV mapping last used for the account. */
export async function saveCsvMapping(tx: Tx, bankAccountId: number, mapping: CsvMapping) {
  await tx.update(bankAccounts).set({ csvMapping: mapping }).where(eq(bankAccounts.id, bankAccountId));
}
