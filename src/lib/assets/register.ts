import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import { accounts, assetClasses, depreciationRunLines, depreciationRuns, fixedAssets, type AssetClass, type FixedAsset } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { parseQuantityLike } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { isValidAmount, money, parseAmount, toDbAmount } from "@/lib/money";

// The fixed asset register: classes ("Office equipment", 20% a year, with the
// three accounts they use) and the assets in them. The register is a
// subledger of the asset and accumulated depreciation accounts. Adding,
// changing or disposing of an asset posts nothing: the purchase is already in
// the books (a bill line or a journal entry on the asset account), and a sale
// is a journal entry. Only depreciation runs post (./depreciation.ts).

// ---------------------------------------------------------------------------
// Classes
// ---------------------------------------------------------------------------

const classInput = z.object({
  name: z.string().trim().min(1, "Enter a name").max(120),
  rate: z.union([z.string(), z.number()]),
  assetAccountId: z.number().int().positive("Choose the asset account"),
  accumulatedAccountId: z.number().int().positive("Choose the accumulated depreciation account"),
  expenseAccountId: z.number().int().positive("Choose the depreciation expense account"),
  isActive: z.boolean().optional(),
});

export type AssetClassInput = z.input<typeof classInput>;

function normalizeClass(input: AssetClassInput) {
  const parsed = classInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const rate = parseQuantityLike(parsed.data.rate);
  if (!rate || rate.gt(100)) throw new LedgerError("VALIDATION", "The yearly rate must be between 0 and 100%.");
  if (rate.decimalPlaces() > 4) throw new LedgerError("VALIDATION", "The yearly rate can have up to 4 decimals.");
  if (parsed.data.assetAccountId === parsed.data.accumulatedAccountId) {
    throw new LedgerError("VALIDATION", "The asset account and the accumulated depreciation account must differ.");
  }
  return { ...parsed.data, rate: rate.toFixed(4) };
}

/** The three accounts of a class: postable, active, not control; cost and accumulated depreciation are assets, the charge an expense. */
async function assertClassAccounts(
  tx: Tx,
  companyId: number,
  receivableAccountId: number | null,
  data: { assetAccountId: number; accumulatedAccountId: number; expenseAccountId: number },
) {
  const wanted = [
    { id: data.assetAccountId, what: "asset account", type: "asset" as const },
    { id: data.accumulatedAccountId, what: "accumulated depreciation account", type: "asset" as const },
    { id: data.expenseAccountId, what: "depreciation expense account", type: "expense" as const },
  ];
  for (const w of wanted) {
    const [a] = await tx
      .select()
      .from(accounts)
      .where(and(eq(accounts.companyId, companyId), eq(accounts.id, w.id)));
    if (!a) throw new LedgerError("ACCOUNT_INVALID", `Choose the ${w.what}.`);
    const label = `${a.code} ${a.name}`;
    if (!a.isPostable || !a.isActive) throw new LedgerError("ACCOUNT_INVALID", `${label} must be an active account you can post to.`);
    if (a.isControl) throw new LedgerError("ACCOUNT_INVALID", `${label} is kept by a module and can't be used here.`);
    if (a.currency) throw new LedgerError("ACCOUNT_INVALID", `${label} is kept in ${a.currency}; choose an account in the base currency.`);
    if (a.id === receivableAccountId) throw new LedgerError("ACCOUNT_INVALID", `${label} is Accounts Receivable and can't be used here.`);
    if (a.type !== w.type) {
      throw new LedgerError(
        "ACCOUNT_INVALID",
        w.type === "asset" ? `The ${w.what} must be an asset account.` : `The ${w.what} must be an expense account.`,
      );
    }
  }
}

/** True once a posted run charged an asset of the class: its rate and accounts are then fixed. */
async function classDepreciated(tx: Executor, classId: number): Promise<boolean> {
  const [row] = await tx
    .select({ id: depreciationRunLines.id })
    .from(depreciationRunLines)
    .innerJoin(depreciationRuns, eq(depreciationRuns.id, depreciationRunLines.runId))
    .innerJoin(fixedAssets, eq(fixedAssets.id, depreciationRunLines.assetId))
    .where(and(eq(fixedAssets.classId, classId), eq(depreciationRuns.status, "posted")))
    .limit(1);
  return Boolean(row);
}

async function assertClassNameFree(tx: Tx, companyId: number, name: string, exceptId: number | null) {
  const [taken] = await tx
    .select({ id: assetClasses.id })
    .from(assetClasses)
    .where(and(eq(assetClasses.companyId, companyId), eq(assetClasses.name, name)));
  if (taken && taken.id !== exceptId) throw new LedgerError("CONFLICT", `There is already an asset class called ${name}.`);
}

export interface AssetClassRow extends AssetClass {
  /** A posted run charged one of its assets: the rate and accounts can no longer change. */
  depreciated: boolean;
  assets: number;
}

/** The company's asset classes, by name. */
export async function listAssetClasses(db: Executor, companyId: number, opts: { activeOnly?: boolean } = {}): Promise<AssetClassRow[]> {
  const rows = await db
    .select({
      cls: assetClasses,
      // Table names are spelled out: without a join Drizzle writes bare column names.
      depreciated: sql<number>`EXISTS (SELECT 1 FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id JOIN fixed_assets f ON f.id = l.asset_id WHERE f.class_id = asset_classes.id AND r.status = 'posted')`,
      assets: sql<number>`(SELECT COUNT(*) FROM fixed_assets f WHERE f.class_id = asset_classes.id)`,
    })
    .from(assetClasses)
    .where(and(eq(assetClasses.companyId, companyId), ...(opts.activeOnly ? [eq(assetClasses.isActive, true)] : [])))
    .orderBy(asc(assetClasses.name));
  return rows.map((r) => ({ ...r.cls, depreciated: Boolean(Number(r.depreciated)), assets: Number(r.assets) }));
}

export async function createAssetClass(db: Executor, companyId: number, input: AssetClassInput): Promise<AssetClass> {
  const data = normalizeClass(input);
  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    await assertClassNameFree(tx, companyId, data.name, null);
    await assertClassAccounts(tx, companyId, company.receivableAccountId, data);
    const [{ id }] = await tx
      .insert(assetClasses)
      .values({
        companyId,
        name: data.name,
        rate: data.rate,
        assetAccountId: data.assetAccountId,
        accumulatedAccountId: data.accumulatedAccountId,
        expenseAccountId: data.expenseAccountId,
        isActive: data.isActive ?? true,
      })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "asset_class",
      entityId: id,
      action: "create",
      details: { name: data.name, rate: data.rate },
    });
    const [row] = await tx.select().from(assetClasses).where(eq(assetClasses.id, id));
    return row;
  });
}

/** Renames or (de)activates a class. Its rate and accounts are fixed once one of its assets was depreciated. */
export async function updateAssetClass(db: Executor, companyId: number, classId: number, input: AssetClassInput): Promise<AssetClass> {
  const data = normalizeClass(input);
  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const [before] = await tx
      .select()
      .from(assetClasses)
      .where(and(eq(assetClasses.companyId, companyId), eq(assetClasses.id, classId)));
    if (!before) throw new LedgerError("NOT_FOUND", "Asset class not found.");
    await assertClassNameFree(tx, companyId, data.name, classId);
    const termsChanged =
      !money(data.rate).eq(before.rate) ||
      data.assetAccountId !== before.assetAccountId ||
      data.accumulatedAccountId !== before.accumulatedAccountId ||
      data.expenseAccountId !== before.expenseAccountId;
    if (termsChanged) {
      if (await classDepreciated(tx, classId)) {
        throw new LedgerError(
          "IMMUTABLE",
          `${before.name} has depreciated assets, so its rate and accounts are fixed. Add a new class for the new terms and deactivate this one.`,
        );
      }
      await assertClassAccounts(tx, companyId, company.receivableAccountId, data);
    }
    await tx
      .update(assetClasses)
      .set({
        name: data.name,
        rate: data.rate,
        assetAccountId: data.assetAccountId,
        accumulatedAccountId: data.accumulatedAccountId,
        expenseAccountId: data.expenseAccountId,
        isActive: data.isActive ?? before.isActive,
      })
      .where(eq(assetClasses.id, classId));
    await writeAudit(tx, {
      companyId,
      entityType: "asset_class",
      entityId: classId,
      action: "update",
      details: { name: data.name, rate: data.rate, isActive: data.isActive ?? before.isActive },
    });
    const [row] = await tx.select().from(assetClasses).where(eq(assetClasses.id, classId));
    return row;
  });
}

// ---------------------------------------------------------------------------
// Assets
// ---------------------------------------------------------------------------

export interface AssetInput {
  classId: number;
  name: string;
  reference?: string | null;
  acquiredDate: string;
  cost: string;
  /** The first month to depreciate here; blank means the month of purchase. */
  depreciationStartDate?: string | null;
  /** Depreciation already charged in another system; blank means none. */
  openingAccumulated?: string | null;
  notes?: string | null;
}

function normalizeAsset(input: AssetInput) {
  const name = String(input.name ?? "").trim();
  if (!name) throw new LedgerError("VALIDATION", "Enter a name for the asset.");
  if (name.length > 200) throw new LedgerError("VALIDATION", "The name can have at most 200 characters.");
  if (!Number.isSafeInteger(input.classId) || input.classId <= 0) throw new LedgerError("VALIDATION", "Choose an asset class.");
  if (!isIsoDate(input.acquiredDate)) throw new LedgerError("VALIDATION", "Enter the date the asset was bought.");
  const start = String(input.depreciationStartDate ?? "").trim() || input.acquiredDate;
  if (!isIsoDate(start)) throw new LedgerError("VALIDATION", "Enter a valid date to start depreciating from.");
  if (start < input.acquiredDate) throw new LedgerError("VALIDATION", "Depreciation can't start before the asset was bought.");
  const amount = (text: string | null | undefined, what: string) => {
    if (!isValidAmount(String(text ?? ""))) throw new LedgerError("VALIDATION", `Enter ${what} as a positive number.`);
    return parseAmount(text);
  };
  const cost = amount(input.cost, "the cost");
  if (!money(cost).gt(0)) throw new LedgerError("VALIDATION", "Enter what the asset cost.");
  const blank = String(input.openingAccumulated ?? "").trim() === "";
  const openingAccumulated = blank ? toDbAmount(money(0)) : amount(input.openingAccumulated, "the depreciation already charged");
  if (money(openingAccumulated).gt(cost)) {
    throw new LedgerError("VALIDATION", "The depreciation already charged can't be more than the cost.");
  }
  return {
    classId: input.classId,
    name,
    reference: String(input.reference ?? "").trim().slice(0, 100) || null,
    acquiredDate: input.acquiredDate,
    cost,
    depreciationStartDate: start,
    openingAccumulated,
    notes: String(input.notes ?? "").trim().slice(0, 1000) || null,
  };
}

async function lockAsset(tx: Tx, companyId: number, assetId: number): Promise<FixedAsset> {
  const [asset] = await tx
    .select()
    .from(fixedAssets)
    .where(and(eq(fixedAssets.companyId, companyId), eq(fixedAssets.id, assetId)))
    .for("update");
  if (!asset) throw new LedgerError("NOT_FOUND", "Asset not found.");
  return asset;
}

/** The latest month end a posted run charged the asset to, if any. */
async function lastChargedDate(tx: Executor, assetId: number): Promise<string | null> {
  const [row] = await tx
    .select({ last: sql<string | null>`MAX(${depreciationRuns.runDate})` })
    .from(depreciationRunLines)
    .innerJoin(depreciationRuns, eq(depreciationRuns.id, depreciationRunLines.runId))
    .where(and(eq(depreciationRunLines.assetId, assetId), eq(depreciationRuns.status, "posted")));
  return row?.last ? String(row.last).slice(0, 10) : null;
}

export async function createAsset(db: Executor, companyId: number, input: AssetInput): Promise<FixedAsset> {
  const data = normalizeAsset(input);
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [cls] = await tx
      .select()
      .from(assetClasses)
      .where(and(eq(assetClasses.companyId, companyId), eq(assetClasses.id, data.classId)));
    if (!cls) throw new LedgerError("VALIDATION", "Choose an asset class.");
    if (!cls.isActive) throw new LedgerError("VALIDATION", `${cls.name} is inactive. Choose an active asset class.`);
    const [{ id }] = await tx
      .insert(fixedAssets)
      .values({ companyId, ...data, createdBy: currentActor()?.userId ?? null })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "fixed_asset",
      entityId: id,
      action: "create",
      details: { name: data.name, class: cls.name, cost: data.cost, acquiredDate: data.acquiredDate },
    });
    const [row] = await tx.select().from(fixedAssets).where(eq(fixedAssets.id, id));
    return row;
  });
}

/** Changes an asset. Once a posted run charged it, only its name, reference and notes can change. */
export async function updateAsset(db: Executor, companyId: number, assetId: number, input: AssetInput): Promise<FixedAsset> {
  const data = normalizeAsset(input);
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const before = await lockAsset(tx, companyId, assetId);
    const termsChanged =
      data.classId !== before.classId ||
      !money(data.cost).eq(before.cost) ||
      data.acquiredDate !== before.acquiredDate ||
      data.depreciationStartDate !== before.depreciationStartDate ||
      !money(data.openingAccumulated).eq(before.openingAccumulated);
    if (termsChanged) {
      if (await lastChargedDate(tx, assetId)) {
        throw new LedgerError(
          "IMMUTABLE",
          "This asset has been depreciated, so its class, cost and dates are fixed. Void the depreciation runs that charged it first.",
        );
      }
      const [cls] = await tx
        .select()
        .from(assetClasses)
        .where(and(eq(assetClasses.companyId, companyId), eq(assetClasses.id, data.classId)));
      if (!cls) throw new LedgerError("VALIDATION", "Choose an asset class.");
      if (!cls.isActive && data.classId !== before.classId) {
        throw new LedgerError("VALIDATION", `${cls.name} is inactive. Choose an active asset class.`);
      }
      if (before.disposedDate && before.disposedDate < data.acquiredDate) {
        throw new LedgerError("VALIDATION", "The asset can't be bought after it was disposed of.");
      }
    }
    await tx.update(fixedAssets).set(data).where(eq(fixedAssets.id, assetId));
    await writeAudit(tx, {
      companyId,
      entityType: "fixed_asset",
      entityId: assetId,
      action: "update",
      details: { name: data.name, cost: data.cost, acquiredDate: data.acquiredDate },
    });
    const [row] = await tx.select().from(fixedAssets).where(eq(fixedAssets.id, assetId));
    return row;
  });
}

/**
 * Marks an asset sold or scrapped. It leaves the register on that date and is
 * not depreciated from that month on. Nothing is posted: the sale (cost and
 * accumulated depreciation out, proceeds in, gain or loss) is a journal entry.
 */
export async function disposeAsset(db: Executor, companyId: number, assetId: number, opts: { date: string }): Promise<void> {
  if (!isIsoDate(opts.date)) throw new LedgerError("VALIDATION", "Enter the date the asset was disposed of.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const asset = await lockAsset(tx, companyId, assetId);
    if (asset.disposedDate) throw new LedgerError("CONFLICT", "This asset is already disposed of.");
    if (opts.date < asset.acquiredDate) throw new LedgerError("VALIDATION", "The disposal can't be before the asset was bought.");
    const charged = await lastChargedDate(tx, assetId);
    if (charged && charged >= `${opts.date.slice(0, 7)}-01`) {
      throw new LedgerError(
        "VALIDATION",
        `This asset is already depreciated to ${charged}. An asset is not depreciated in the month it is disposed of: void that run first, or use a later date.`,
      );
    }
    await tx.update(fixedAssets).set({ disposedDate: opts.date }).where(eq(fixedAssets.id, assetId));
    await writeAudit(tx, { companyId, entityType: "fixed_asset", entityId: assetId, action: "dispose", details: { date: opts.date } });
  });
}

/** Undoes a disposal entered by mistake. */
export async function restoreAsset(db: Executor, companyId: number, assetId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const asset = await lockAsset(tx, companyId, assetId);
    if (!asset.disposedDate) throw new LedgerError("CONFLICT", "This asset is not disposed of.");
    await tx.update(fixedAssets).set({ disposedDate: null }).where(eq(fixedAssets.id, assetId));
    await writeAudit(tx, { companyId, entityType: "fixed_asset", entityId: assetId, action: "restore", details: {} });
  });
}

/** Removes an asset entered by mistake. Only one no run ever charged (void runs keep their lines). */
export async function deleteAsset(db: Executor, companyId: number, assetId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const asset = await lockAsset(tx, companyId, assetId);
    const [line] = await tx
      .select({ id: depreciationRunLines.id })
      .from(depreciationRunLines)
      .where(eq(depreciationRunLines.assetId, assetId))
      .limit(1);
    if (line) {
      throw new LedgerError("IMMUTABLE", "This asset is on a depreciation run, so it can't be deleted. Mark it as disposed of instead.");
    }
    await tx.delete(fixedAssets).where(eq(fixedAssets.id, assetId));
    await writeAudit(tx, { companyId, entityType: "fixed_asset", entityId: assetId, action: "delete", details: { name: asset.name, cost: asset.cost } });
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface AssetRow {
  id: number;
  name: string;
  reference: string | null;
  classId: number;
  className: string;
  rate: string;
  acquiredDate: string;
  depreciationStartDate: string;
  disposedDate: string | null;
  cost: string;
  openingAccumulated: string;
  /** Charged by posted runs. */
  charged: string;
  /** Brought over plus charged. */
  accumulated: string;
  netBookValue: string;
  notes: string | null;
}

/** Posted depreciation per asset. Spelled with table names: it is used as a subquery. */
const chargedSql = sql<string>`(SELECT COALESCE(SUM(l.amount), 0) FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id WHERE l.asset_id = fixed_assets.id AND r.status = 'posted')`;

/** The register as it stands now: every asset with what has been charged on it. */
export async function listAssets(
  db: Executor,
  companyId: number,
  opts: { status?: "held" | "disposed" | "all" } = {},
): Promise<AssetRow[]> {
  const status = opts.status ?? "all";
  const rows = await db
    .select({
      id: fixedAssets.id,
      name: fixedAssets.name,
      reference: fixedAssets.reference,
      classId: fixedAssets.classId,
      className: assetClasses.name,
      rate: assetClasses.rate,
      acquiredDate: fixedAssets.acquiredDate,
      depreciationStartDate: fixedAssets.depreciationStartDate,
      disposedDate: fixedAssets.disposedDate,
      cost: fixedAssets.cost,
      openingAccumulated: fixedAssets.openingAccumulated,
      charged: chargedSql,
      notes: fixedAssets.notes,
    })
    .from(fixedAssets)
    .innerJoin(assetClasses, eq(assetClasses.id, fixedAssets.classId))
    .where(
      and(
        eq(fixedAssets.companyId, companyId),
        ...(status === "held" ? [sql`${fixedAssets.disposedDate} IS NULL`] : []),
        ...(status === "disposed" ? [sql`${fixedAssets.disposedDate} IS NOT NULL`] : []),
      ),
    )
    .orderBy(asc(assetClasses.name), asc(fixedAssets.acquiredDate), asc(fixedAssets.id));
  return rows.map((r) => {
    const accumulated = money(r.openingAccumulated).plus(r.charged);
    return {
      ...r,
      charged: toDbAmount(money(r.charged)),
      accumulated: toDbAmount(accumulated),
      netBookValue: toDbAmount(money(r.cost).minus(accumulated)),
    };
  });
}

export interface AssetDetail extends AssetRow {
  classActive: boolean;
  /** Fixed once a posted run charged the asset. */
  termsLocked: boolean;
  /** Never on a run, so it can still be deleted. */
  canDelete: boolean;
  history: Array<{ runId: number; runNumber: number; runDate: string; status: "posted" | "void"; amount: string }>;
}

export async function getAsset(db: Executor, companyId: number, assetId: number): Promise<AssetDetail> {
  const row = (await listAssets(db, companyId)).find((a) => a.id === assetId);
  if (!row) throw new LedgerError("NOT_FOUND", "Asset not found.");
  const [history, [cls]] = await Promise.all([
    db
      .select({
        runId: depreciationRuns.id,
        runNumber: depreciationRuns.runNumber,
        runDate: depreciationRuns.runDate,
        status: depreciationRuns.status,
        amount: depreciationRunLines.amount,
      })
      .from(depreciationRunLines)
      .innerJoin(depreciationRuns, eq(depreciationRuns.id, depreciationRunLines.runId))
      .where(and(eq(depreciationRunLines.companyId, companyId), eq(depreciationRunLines.assetId, assetId)))
      .orderBy(asc(depreciationRuns.runDate), asc(depreciationRuns.id)),
    db.select({ isActive: assetClasses.isActive }).from(assetClasses).where(eq(assetClasses.id, row.classId)),
  ]);
  return {
    ...row,
    classActive: cls?.isActive ?? false,
    termsLocked: history.some((h) => h.status === "posted"),
    canDelete: history.length === 0,
    history,
  };
}
