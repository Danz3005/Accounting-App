import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import {
  ACCOUNT_TYPES,
  CASH_FLOW_CATEGORIES,
  accounts,
  companies,
  journalLines,
  type Account,
  type AccountType,
} from "@/db/schema";
import { writeAudit } from "./audit";
import { defaultCashFlowCategory, hasCashFlowCategory } from "./cash-flow-category";
import { LedgerError, translateDbError } from "./errors";

/** Assets and expenses grow with debits; the rest grow with credits. */
export function normalBalance(type: AccountType): "debit" | "credit" {
  return type === "asset" || type === "expense" ? "debit" : "credit";
}

export const ACCOUNT_TYPE_LABELS: Record<AccountType, string> = {
  asset: "Asset",
  liability: "Liability",
  equity: "Equity",
  income: "Income",
  expense: "Expense",
};

const accountInput = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Code is required")
    .max(20)
    .regex(/^[A-Za-z0-9.\-]+$/, "Code may contain letters, digits, dots and dashes"),
  name: z.string().trim().min(1, "Name is required").max(200),
  type: z.enum(ACCOUNT_TYPES),
  parentId: z.number().int().positive().nullable().optional(),
  isPostable: z.boolean().default(true),
  /** Balance sheet accounts only; left out, it is chosen from the type and name. */
  cashFlowCategory: z.enum(CASH_FLOW_CATEGORIES).nullable().optional(),
  description: z.string().trim().max(500).nullable().optional(),
});
export type AccountInput = z.input<typeof accountInput>;

export async function listAccounts(
  db: Executor,
  companyId: number,
  opts: { activeOnly?: boolean; postableOnly?: boolean } = {},
): Promise<Account[]> {
  const conds = [eq(accounts.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(accounts.isActive, true));
  if (opts.postableOnly) conds.push(eq(accounts.isPostable, true));
  return db
    .select()
    .from(accounts)
    .where(and(...conds))
    .orderBy(asc(accounts.code));
}

export async function getAccount(db: Executor, companyId: number, id: number): Promise<Account> {
  const [row] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", `Account ${id} not found.`);
  return row;
}

async function checkParent(db: Executor, companyId: number, type: AccountType, parentId: number) {
  const parent = await getAccount(db, companyId, parentId);
  if (parent.isPostable) {
    throw new LedgerError("ACCOUNT_INVALID", "The parent must be a header (non-postable) account.");
  }
  if (parent.type !== type) {
    throw new LedgerError("ACCOUNT_INVALID", "An account must have the same type as its parent.");
  }
}

export async function createAccount(db: Executor, companyId: number, input: AccountInput): Promise<Account> {
  const data = accountInput.parse(input);
  if (data.parentId) await checkParent(db, companyId, data.type, data.parentId);
  const cashFlowCategory = hasCashFlowCategory(data.type)
    ? (data.cashFlowCategory ?? defaultCashFlowCategory(data.type, data.name))
    : null;
  try {
    const [{ id }] = await db
      .insert(accounts)
      .values({
        ...data,
        companyId,
        parentId: data.parentId ?? null,
        cashFlowCategory,
        description: data.description || null,
      })
      .$returningId();
    await writeAudit(db, { companyId, entityType: "account", entityId: id, action: "create", details: data });
    return getAccount(db, companyId, id);
  } catch (err) {
    translateDbError(err);
  }
}

const accountUpdate = z.object({
  name: z.string().trim().min(1, "Name is required").max(200).optional(),
  description: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
  cashFlowCategory: z.enum(CASH_FLOW_CATEGORIES).optional(),
  /** Counts as cash in the cash flow statement: postable, non-control asset accounts, never Accounts Receivable. */
  isCash: z.boolean().optional(),
});

/**
 * Only descriptive fields, the active flag, the cash flow category and the
 * cash flag can change. Code, type and postability are fixed once created,
 * so history keeps its meaning. (The category and the cash flag only decide
 * how the cash flow statement shows the account; no posted figure changes.)
 */
export async function updateAccount(
  db: Executor,
  companyId: number,
  id: number,
  input: z.input<typeof accountUpdate>,
): Promise<Account> {
  const data = accountUpdate.parse(input);
  const before = await getAccount(db, companyId, id);
  if (data.cashFlowCategory && !hasCashFlowCategory(before.type)) {
    throw new LedgerError("VALIDATION", "Only asset, liability and equity accounts have a cash flow category.");
  }
  if (data.isCash && !before.isCash) {
    if (before.type !== "asset" || !before.isPostable || before.isControl) {
      throw new LedgerError("VALIDATION", "Only a postable asset account that is not a control account can count as cash.");
    }
    const [company] = await db
      .select({ receivableAccountId: companies.receivableAccountId })
      .from(companies)
      .where(eq(companies.id, companyId));
    if (company?.receivableAccountId === id) {
      throw new LedgerError("VALIDATION", "Accounts Receivable can't count as cash.");
    }
  }
  try {
    await db
      .update(accounts)
      .set({ ...data, description: data.description === undefined ? undefined : data.description || null })
      .where(and(eq(accounts.companyId, companyId), eq(accounts.id, id)));
  } catch (err) {
    translateDbError(err);
  }
  await writeAudit(db, {
    companyId,
    entityType: "account",
    entityId: id,
    action: data.isActive === false && before.isActive ? "deactivate" : "update",
    details: {
      before: { name: before.name, isActive: before.isActive, cashFlowCategory: before.cashFlowCategory, isCash: before.isCash },
      after: data,
    },
  });
  return getAccount(db, companyId, id);
}

/** True if any journal line (draft or posted) uses the account. */
export async function accountHasActivity(db: Executor, accountId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: journalLines.id })
    .from(journalLines)
    .where(eq(journalLines.accountId, accountId))
    .limit(1);
  return Boolean(row);
}
