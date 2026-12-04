import { and, count, eq, gt, sql } from "drizzle-orm";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  companies,
  companyFeatures,
  items,
  journalEntries,
  journalLines,
  locations,
  stockReceipts,
  type AccountType,
} from "@/db/schema";
import { hasFeature, requireFeature } from "@/lib/features";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { assertPayableChangeAllowed } from "@/lib/purchasing/settings";

// Switching the inventory module on and off, and its account settings.

export interface InventorySettings {
  inventoryAccountId: number | null;
  cogsAccountId: number | null;
  adjustmentAccountId: number | null;
  payableAccountId: number | null;
}

export async function getInventorySettings(db: Executor, companyId: number): Promise<InventorySettings> {
  const [row] = await db
    .select({
      inventoryAccountId: companies.inventoryAccountId,
      cogsAccountId: companies.cogsAccountId,
      adjustmentAccountId: companies.adjustmentAccountId,
      payableAccountId: companies.payableAccountId,
    })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!row) throw new LedgerError("NOT_FOUND", `Company ${companyId} not found.`);
  return row;
}

async function assertAccount(db: Executor, companyId: number, id: number | null, type: AccountType, what: string) {
  if (!id) throw new LedgerError("VALIDATION", `Choose the ${what} account.`);
  const [a] = await db
    .select()
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.id, id)));
  if (!a) throw new LedgerError("ACCOUNT_INVALID", `Choose a valid ${what} account.`);
  if (a.type !== type) {
    throw new LedgerError("ACCOUNT_INVALID", `The ${what} account must be a${type === "asset" || type === "expense" ? "n" : ""} ${type} account.`);
  }
  if (!a.isPostable || !a.isActive) {
    throw new LedgerError("ACCOUNT_INVALID", `${a.code} ${a.name} must be an active, postable account.`);
  }
  return a;
}

async function validateSettings(db: Executor, companyId: number, s: InventorySettings) {
  await assertAccount(db, companyId, s.inventoryAccountId, "asset", "inventory");
  await assertAccount(db, companyId, s.cogsAccountId, "expense", "cost of goods sold");
  await assertAccount(db, companyId, s.adjustmentAccountId, "expense", "inventory adjustments");
  if (s.payableAccountId) await assertAccount(db, companyId, s.payableAccountId, "liability", "accounts payable");
  if (s.cogsAccountId === s.adjustmentAccountId) {
    throw new LedgerError("ACCOUNT_INVALID", "Use separate accounts for cost of goods sold and inventory adjustments.");
  }
}

/** Balance of an account in the ledger (debits minus credits, posted entries only). */
export async function accountNet(db: Executor, companyId: number, accountId: number, asOf?: string): Promise<string> {
  const [row] = await db
    .select({ net: sql<string>`COALESCE(SUM(${journalLines.debit} - ${journalLines.credit}), 0)` })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .where(
      and(
        eq(journalEntries.companyId, companyId),
        eq(journalEntries.status, "posted"),
        eq(journalLines.accountId, accountId),
        ...(asOf ? [sql`${journalEntries.entryDate} <= ${asOf}`] : []),
      ),
    );
  return toDbAmount(money(row.net));
}

async function enableWithin(tx: Tx, companyId: number, settings: InventorySettings) {
  await lockCompany(tx, companyId);
  if (await hasFeature(tx, companyId, "inventory")) return;
  await validateSettings(tx, companyId, settings);
  const [current] = await tx.select({ ap: companies.payableAccountId }).from(companies).where(eq(companies.id, companyId));
  await assertPayableChangeAllowed(tx, companyId, current?.ap ?? null, settings.payableAccountId);
  await tx.update(companies).set(settings).where(eq(companies.id, companyId));
  // From now on only inventory documents may post to the inventory account.
  await tx.update(accounts).set({ isControl: true }).where(eq(accounts.id, settings.inventoryAccountId!));
  const [hasLocation] = await tx
    .select({ id: locations.id })
    .from(locations)
    .where(eq(locations.companyId, companyId))
    .limit(1);
  if (!hasLocation) await tx.insert(locations).values({ companyId, code: "MAIN", name: "Main" });
  await tx.insert(companyFeatures).values({ companyId, feature: "inventory", enabledBy: currentActor()?.userId ?? null });
  await writeAudit(tx, {
    companyId,
    entityType: "company",
    entityId: companyId,
    action: "enable_inventory",
    details: { ...settings },
  });
}

/**
 * Turns inventory on: saves its accounts, makes the inventory account a
 * control account and creates the first location ("Main").
 */
export function enableInventory(db: Executor, companyId: number, settings: InventorySettings): Promise<void> {
  return runTx(db, (tx) => enableWithin(tx, companyId, settings));
}

/** Turns inventory off. Only with no stock on hand and no draft receipts; all history is kept. */
export async function disableInventory(db: Executor, companyId: number): Promise<void> {
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    await requireFeature(tx, companyId, "inventory");
    const [stocked] = await tx
      .select({ name: items.name })
      .from(items)
      .where(and(eq(items.companyId, companyId), gt(items.quantityOnHand, "0")))
      .limit(1);
    if (stocked) {
      throw new LedgerError("VALIDATION", `${stocked.name} still has stock. Adjust all stock to zero before turning inventory off.`);
    }
    const [drafts] = await tx
      .select({ n: count() })
      .from(stockReceipts)
      .where(and(eq(stockReceipts.companyId, companyId), eq(stockReceipts.status, "draft")));
    if (drafts.n > 0) throw new LedgerError("VALIDATION", "Post or delete the draft stock receipts first.");
    if (company.inventoryAccountId) {
      await tx.update(accounts).set({ isControl: false }).where(eq(accounts.id, company.inventoryAccountId));
    }
    await tx
      .delete(companyFeatures)
      .where(and(eq(companyFeatures.companyId, companyId), eq(companyFeatures.feature, "inventory")));
    await writeAudit(tx, { companyId, entityType: "company", entityId: companyId, action: "disable_inventory" });
  });
}

/** Changes the accounts. The inventory account can only change while no stock is held. */
export async function updateInventorySettings(
  db: Executor,
  companyId: number,
  settings: InventorySettings,
): Promise<InventorySettings> {
  await runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    await requireFeature(tx, companyId, "inventory");
    await validateSettings(tx, companyId, settings);
    await assertPayableChangeAllowed(tx, companyId, company.payableAccountId, settings.payableAccountId);
    if (settings.inventoryAccountId !== company.inventoryAccountId) {
      const [stocked] = await tx
        .select({ id: items.id })
        .from(items)
        .where(and(eq(items.companyId, companyId), gt(items.quantityOnHand, "0")))
        .limit(1);
      if (stocked) {
        throw new LedgerError("VALIDATION", "The inventory account can't change while stock is on hand: its value is held there.");
      }
      if (company.inventoryAccountId) {
        await tx.update(accounts).set({ isControl: false }).where(eq(accounts.id, company.inventoryAccountId));
      }
      await tx.update(accounts).set({ isControl: true }).where(eq(accounts.id, settings.inventoryAccountId!));
    }
    await tx.update(companies).set(settings).where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "company",
      entityId: companyId,
      action: "inventory_settings",
      details: { ...settings },
    });
  });
  return getInventorySettings(db, companyId);
}

/** Inventory settings and document numbers, read under the company lock. */
export async function lockInventory(tx: Tx, companyId: number) {
  const company = await lockCompany(tx, companyId);
  await requireFeature(tx, companyId, "inventory");
  if (!company.inventoryAccountId || !company.cogsAccountId || !company.adjustmentAccountId) {
    throw new LedgerError("VALIDATION", "Finish Inventory settings (inventory, COGS and adjustment accounts) first.");
  }
  return company as typeof company & { inventoryAccountId: number; cogsAccountId: number; adjustmentAccountId: number };
}
