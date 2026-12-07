import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { bankAccounts, bankStatementLines } from "@/db/schema";
import { money } from "@/lib/money";

// A payment recorded from a bank statement row starts with what the bank
// already tells us: the date, the amount and the bank account. The values
// are read from the row itself, never from the URL.

export interface BankPrefill {
  statementLineId: number;
  bankAccountId: number;
  /** The bank's ledger account: where the money was deposited or paid from. */
  accountId: number;
  date: string;
  /** Always positive, in cents ("120.00"). */
  amount: string;
  description: string;
}

/**
 * The statement row a payment form was opened from (?statementLine=ID), if
 * it is still waiting for a match and moves money the right way: "in" for
 * customer payments, "out" for supplier payments.
 */
export async function bankPrefill(
  db: Executor,
  companyId: number,
  raw: unknown,
  direction: "in" | "out",
): Promise<BankPrefill | null> {
  const id = Number(raw);
  if (typeof raw !== "string" || !Number.isSafeInteger(id) || id <= 0) return null;
  const [row] = await db
    .select({
      id: bankStatementLines.id,
      bankAccountId: bankStatementLines.bankAccountId,
      accountId: bankAccounts.accountId,
      date: bankStatementLines.lineDate,
      amount: bankStatementLines.amount,
      description: bankStatementLines.description,
      journalLineId: bankStatementLines.journalLineId,
      ignored: bankStatementLines.ignored,
    })
    .from(bankStatementLines)
    .innerJoin(bankAccounts, eq(bankAccounts.id, bankStatementLines.bankAccountId))
    .where(and(eq(bankStatementLines.companyId, companyId), eq(bankStatementLines.id, id)));
  if (!row || row.journalLineId !== null || row.ignored) return null;
  const amount = money(row.amount);
  if (direction === "in" ? !amount.gt(0) : !amount.lt(0)) return null;
  return {
    statementLineId: row.id,
    bankAccountId: row.bankAccountId,
    accountId: row.accountId,
    date: row.date,
    amount: amount.abs().toFixed(2),
    description: row.description,
  };
}
