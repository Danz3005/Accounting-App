import { and, eq, inArray } from "drizzle-orm";
import type Decimal from "decimal.js";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import { accounts, bankStatementLines, companies, type BankAccount, type Company } from "@/db/schema";
import { ACCOUNT_TYPE_LABELS, listAccounts } from "@/lib/ledger/accounts";
import { createEntry, lockCompany, type EntryDetail } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { isValidAmount, money, normalizeAmountText, sum, toDbAmount } from "@/lib/money";
import { convertLines, toBase } from "@/lib/currency/convert";
import { requireRate } from "@/lib/currency/rates";
import { isIsoDate } from "@/lib/dates";
import { lockBankAccount } from "./accounts";
import { matchWithin } from "./statement";

// Simple money in and out of a bank account, booked without a document.
//
// Quick entry (postBankItem) books an item straight from a statement row,
// such as a bank fee, interest, drawings or a transfer to another bank
// account. Spend / receive money (recordBankMoney) books the same kind of
// item with no statement row: a cash purchase, a receipt typed in by hand.
//
// Both post an ordinary journal entry (Dr the chosen accounts / Cr bank for
// money out, the other way round for money in) through createEntry, so every
// ledger rule applies: open period, active postable accounts, no control
// accounts. Receivables and payables are refused here: they only move through
// payments, which keeps the customer and supplier balances in step with the
// ledger. There is no tax: an expense with tax to reclaim is a bill.
//
// An amount on a foreign bank account is in that currency: the entry is
// posted in base currency at the rate table's rate on its date, and the bank
// line keeps the foreign amount. A transfer to an account in another
// currency needs both amounts, so it is entered as a journal entry instead.

export const BANK_DIRECTIONS = ["out", "in"] as const;
export type BankDirection = (typeof BANK_DIRECTIONS)[number];

/** How many accounts one spend / receive money entry can be split over. */
export const MAX_BANK_MONEY_LINES = 50;

interface BankEntryLine {
  accountId: number;
  /** Positive, in the bank account's currency. */
  amount: Decimal;
  memo?: string | null;
}

/** Refuses with the message on the given line, so a form can show it next to that line. */
function lineError(code: LedgerError["code"], index: number, message: string): never {
  throw new LedgerError(code, message, { lineErrors: { [index]: message } });
}

/**
 * Posts the entry for money in or out of a bank account against one or more
 * other accounts. The caller holds the company and bank account locks.
 */
async function bankEntryWithinTx(
  tx: Tx,
  company: Company,
  bank: BankAccount,
  e: {
    date: string;
    direction: BankDirection;
    lines: BankEntryLine[];
    description: string;
    reference?: string | null;
    /** Booked from a statement row, which the journal entry is then matched to. */
    fromRow?: boolean;
  },
): Promise<EntryDetail> {
  const others = await tx
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, currency: accounts.currency })
    .from(accounts)
    .where(
      and(
        eq(accounts.companyId, company.id),
        inArray(accounts.id, [...new Set(e.lines.map((l) => l.accountId))]),
      ),
    );
  const byId = new Map(others.map((a) => [a.id, a]));
  const [bankLedger] = await tx.select({ currency: accounts.currency }).from(accounts).where(eq(accounts.id, bank.accountId));
  const currency = bankLedger?.currency ?? null;

  e.lines.forEach((l, i) => {
    if (l.accountId === bank.accountId) {
      lineError("ACCOUNT_INVALID", i, "Choose the account the money came from or went to, not the bank account itself.");
    }
    if (l.accountId === company.receivableAccountId) {
      lineError("ACCOUNT_INVALID", i, "Money from a customer is recorded as a payment, so it is applied to their invoices.");
    }
    if (l.accountId === company.payableAccountId) {
      lineError("ACCOUNT_INVALID", i, "Money paid to a supplier is recorded as a supplier payment, so it is applied to their bills.");
    }
    const other = byId.get(l.accountId);
    if (!other) lineError("ACCOUNT_INVALID", i, "Choose an account.");
    if (other.currency && other.currency !== currency) {
      lineError(
        "ACCOUNT_INVALID",
        i,
        `${other.code} ${other.name} is kept in ${other.currency}. Enter a transfer between currencies as a journal entry with both amounts${
          e.fromRow ? ", then match this row to it" : ""
        }.`,
      );
    }
  });

  // The amounts are in the bank account's currency; the ledger takes their base value.
  const total = sum(e.lines.map((l) => l.amount));
  let baseTotal = total;
  let baseParts = e.lines.map((l) => l.amount);
  if (currency) {
    const rate = await requireRate(tx, company.id, currency, e.date);
    baseTotal = toBase(total, rate);
    if (!baseTotal.gt(0)) throw new LedgerError("VALIDATION", "At this rate the amount is worth nothing in the base currency.");
    baseParts = convertLines(
      e.lines.map((l) => l.amount),
      rate,
      baseTotal,
    );
    baseParts.forEach((p, i) => {
      if (!p.gt(0)) lineError("VALIDATION", i, "At this rate the amount is worth nothing in the base currency.");
    });
  }
  const moneyIn = e.direction === "in";
  const side = (value: Decimal, debit: boolean) => (debit ? { debit: toDbAmount(value) } : { credit: toDbAmount(value) });
  const bankLine = {
    accountId: bank.accountId,
    ...side(baseTotal, moneyIn),
    ...(currency ? { currency, foreignAmount: toDbAmount(total) } : {}),
  };
  const otherLines = e.lines.map((l, i) => ({
    accountId: l.accountId,
    ...side(baseParts[i], !moneyIn),
    memo: l.memo ?? null,
    // A transfer to another account in the same foreign currency keeps the foreign amount there too.
    ...(currency && byId.get(l.accountId)?.currency ? { currency, foreignAmount: toDbAmount(l.amount) } : {}),
  }));
  return createEntry(
    tx,
    company.id,
    {
      date: e.date,
      description: e.description,
      reference: e.reference,
      // Debit first, as entries are usually written.
      lines: moneyIn ? [bankLine, ...otherLines] : [...otherLines, bankLine],
    },
    { post: true },
  );
}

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

    const amount = money(row.amount);
    const entry = await bankEntryWithinTx(tx, company, bank, {
      date: row.lineDate,
      direction: amount.gt(0) ? "in" : "out",
      lines: [{ accountId: data.accountId, amount: amount.abs() }],
      description: data.description || row.description,
      reference: row.reference,
      fromRow: true,
    });
    const posted = entry.lines.find((l) => l.accountId === bank.accountId);
    if (!posted) throw new LedgerError("VALIDATION", "The entry has no line on the bank account.");
    await matchWithin(tx, companyId, statementLineId, posted.id);
    return entry;
  });
}

const bankMoneyInput = z.object({
  direction: z.enum(BANK_DIRECTIONS, { message: "Choose money in or money out" }),
  date: z.string().refine(isIsoDate, "Enter a valid date"),
  description: z.string().trim().min(1, "Enter a description").max(500),
  reference: z.string().trim().max(100).nullish(),
  lines: z
    .array(
      z.object({
        accountId: z.coerce.number().int().nonnegative().nullish(),
        amount: z.union([z.string(), z.number()]).nullish(),
        memo: z.string().trim().max(500).nullish(),
      }),
    )
    .min(1, "Add at least one line")
    .max(MAX_BANK_MONEY_LINES, `One entry can have at most ${MAX_BANK_MONEY_LINES} lines`),
});
export type BankMoneyInput = z.input<typeof bankMoneyInput>;

/**
 * Spend or receive money on a bank account without a bill, an invoice or a
 * statement row: one posted journal entry between the bank account and the
 * accounts chosen. Correct it by reversing the entry.
 */
export async function recordBankMoney(db: Executor, companyId: number, bankAccountId: number, input: BankMoneyInput): Promise<EntryDetail> {
  const parsed = bankMoneyInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const data = parsed.data;
  const lineErrors: Record<number, string> = {};
  const lines: BankEntryLine[] = data.lines.map((l, i) => {
    const text = normalizeAmountText(String(l.amount ?? ""));
    const amount = isValidAmount(text) ? money(text) : money(0);
    if (!l.accountId) lineErrors[i] = "Choose an account";
    else if (!amount.gt(0)) lineErrors[i] = "Enter an amount above zero, with up to 4 decimals";
    return { accountId: l.accountId ?? 0, amount, memo: l.memo || null };
  });
  if (Object.keys(lineErrors).length > 0) {
    throw new LedgerError("VALIDATION", "Some lines are not complete.", { lineErrors });
  }
  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const bank = await lockBankAccount(tx, companyId, bankAccountId);
    if (!bank.isActive) throw new LedgerError("VALIDATION", "This bank account is inactive. Reactivate it first.");
    return bankEntryWithinTx(tx, company, bank, {
      date: data.date,
      direction: data.direction,
      lines,
      description: data.description,
      reference: data.reference || null,
    });
  });
}

export interface QuickEntryAccount {
  id: number;
  code: string;
  name: string;
  /** The account type, to group the choices. */
  group: string;
}

/**
 * The accounts quick entry and spend / receive money can post against: any
 * account an ordinary journal entry could use, except this bank account and
 * the receivable and payable accounts, which only move through payments.
 */
export async function quickEntryAccounts(db: Executor, companyId: number, bank: { accountId: number }): Promise<QuickEntryAccount[]> {
  const [[company], rows] = await Promise.all([
    db
      .select({ receivable: companies.receivableAccountId, payable: companies.payableAccountId })
      .from(companies)
      .where(eq(companies.id, companyId)),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  const blocked = new Set([bank.accountId, company?.receivable, company?.payable]);
  return rows
    .filter((a) => !a.isControl && !blocked.has(a.id))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, group: ACCOUNT_TYPE_LABELS[a.type] }));
}
