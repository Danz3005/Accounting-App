import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { accounts, bankStatementLines } from "@/db/schema";
import { createEntry, lockCompany, type EntryDetail } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { toBase } from "@/lib/currency/convert";
import { requireRate } from "@/lib/currency/rates";
import { lockBankAccount } from "./accounts";
import { matchWithin } from "./statement";

// Quick entry: books a simple item straight from a statement row, such as a
// bank fee, interest, drawings or a transfer to another bank account.
//
// It is an ordinary journal entry (Dr the chosen account / Cr bank for money
// out, the other way round for money in), dated on the row's date and posted
// through createEntry, so every ledger rule applies: open period, active
// postable accounts, no control accounts. Receivables and payables are
// refused here: they only move through payments, which keeps the customer
// and supplier balances in step with the ledger.
//
// A row of a foreign bank account is in that currency: the entry is posted
// in base currency at the rate table's rate on the row's date, and the bank
// line keeps the foreign amount. A transfer to an account in another
// currency needs both amounts, so it is entered as a journal entry instead.

const quickEntryInput = z.object({
  accountId: z.coerce.number({ message: "Choose an account" }).int().positive("Choose an account"),
  description: z.string().trim().max(500).nullish(),
});
export type QuickEntryInput = z.input<typeof quickEntryInput>;

export async function postBankItem(
  db: Executor,
  companyId: number,
  statementLineId: number,
  input: QuickEntryInput,
): Promise<EntryDetail> {
  const data = quickEntryInput.parse(input);
  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const [row] = await tx
      .select()
      .from(bankStatementLines)
      .where(and(eq(bankStatementLines.companyId, companyId), eq(bankStatementLines.id, statementLineId)))
      .for("update");
    if (!row) throw new LedgerError("NOT_FOUND", "Statement row not found.");
    if (row.journalLineId) throw new LedgerError("CONFLICT", "This row is already matched.");
    if (row.ignored) throw new LedgerError("VALIDATION", "This row is ignored. Restore it first.");
    const bank = await lockBankAccount(tx, companyId, row.bankAccountId);

    if (data.accountId === bank.accountId) {
      throw new LedgerError("ACCOUNT_INVALID", "Choose the account the money came from or went to, not the bank account itself.");
    }
    if (data.accountId === company.receivableAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", "Money from a customer is recorded as a payment, so it is applied to their invoices.");
    }
    if (data.accountId === company.payableAccountId) {
      throw new LedgerError("ACCOUNT_INVALID", "Money paid to a supplier is recorded as a supplier payment, so it is applied to their bills.");
    }
    const [other] = await tx
      .select({ id: accounts.id, code: accounts.code, name: accounts.name, currency: accounts.currency })
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), eq(accounts.id, data.accountId)));
    if (!other) throw new LedgerError("ACCOUNT_INVALID", "Choose an account.");
    const [bankLedger] = await tx.select({ currency: accounts.currency }).from(accounts).where(eq(accounts.id, bank.accountId));
    const currency = bankLedger?.currency ?? null;
    if (other.currency && other.currency !== currency) {
      throw new LedgerError(
        "ACCOUNT_INVALID",
        `${other.code} ${other.name} is kept in ${other.currency}. Enter a transfer between currencies as a journal entry with both amounts, then match this row to it.`,
      );
    }

    const amount = money(row.amount);
    // The statement's amount is in the bank account's currency; the ledger takes its base value.
    const foreign = currency ? { currency, foreignAmount: toDbAmount(amount.abs()) } : {};
    const base = currency ? toBase(amount.abs(), await requireRate(tx, companyId, currency, row.lineDate)) : amount.abs();
    if (!base.gt(0)) throw new LedgerError("VALIDATION", "At this rate the amount is worth nothing in the base currency.");
    const value = toDbAmount(base);
    const bankLine = { accountId: bank.accountId, ...(amount.gt(0) ? { debit: value } : { credit: value }), ...foreign };
    const otherLine = {
      accountId: data.accountId,
      ...(amount.gt(0) ? { credit: value } : { debit: value }),
      ...(other.currency ? foreign : {}),
    };
    const entry = await createEntry(
      tx,
      companyId,
      {
        date: row.lineDate,
        description: data.description || row.description,
        reference: row.reference,
        // Debit first, as entries are usually written.
        lines: amount.gt(0) ? [bankLine, otherLine] : [otherLine, bankLine],
      },
      { post: true },
    );
    const posted = entry.lines.find((l) => l.accountId === bank.accountId);
    if (!posted) throw new LedgerError("VALIDATION", "The entry has no line on the bank account.");
    await matchWithin(tx, companyId, statementLineId, posted.id);
    return entry;
  });
}
