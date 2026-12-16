import { and, asc, desc, eq, gt, or, sql } from "drizzle-orm";
import Decimal from "decimal.js";
import type { Executor } from "@/db";
import { assetClasses, companies, depreciationRunLines, depreciationRuns, fixedAssets, journalEntries, users } from "@/db/schema";
import { isIsoDate, lastDayOfMonth } from "@/lib/dates";
import { roundCents } from "@/lib/invoicing/calc";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { createEntry, lockCompany, reverseEntry, type EntryLineInput } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, sum, toDbAmount } from "@/lib/money";

// Depreciation runs. A run brings every asset's depreciation up to a month
// end and posts one journal entry: Dr depreciation expense / Cr accumulated
// depreciation, per class. Runs are numbered without gaps (DEP-0001), dated
// after the last one, immutable, and corrected by voiding the latest.
//
// Straight line on cost: by the end of month n (counted from the month
// depreciation starts) an asset has lost cost x yearly rate x n / 12, rounded
// half up to cents, and never more than its cost less what was already
// charged in another system. A run charges the difference between that and
// what posted runs charged so far, so a missed month, a late-entered asset
// and the last odd cents are all caught up by the next run.

export function formatDepreciationNumber(n: number | null | undefined): string {
  return `DEP-${String(n ?? 0).padStart(4, "0")}`;
}

/** Months since year 0, to count whole months between two dates. */
const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7)) - 1;

/** The last day of the month a date falls in. */
export const monthEnd = (iso: string) => lastDayOfMonth(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)));

export interface DepreciableAsset {
  cost: string;
  /** Percent of cost per year. */
  rate: string;
  depreciationStartDate: string;
  openingAccumulated: string;
  disposedDate: string | null;
  /** What posted runs charged so far. */
  charged: string;
}

/** What a run to `runDate` (a month end) charges on one asset; zero when it is up to date or fully depreciated. */
export function depreciationDue(asset: DepreciableAsset, runDate: string): Decimal {
  // The month of disposal is not charged.
  const last = asset.disposedDate ? Math.min(monthIndex(runDate), monthIndex(asset.disposedDate) - 1) : monthIndex(runDate);
  const months = last - monthIndex(asset.depreciationStartDate) + 1;
  if (months <= 0) return money(0);
  const depreciable = money(asset.cost).minus(asset.openingAccumulated);
  const byNow = Decimal.min(roundCents(money(asset.cost).times(asset.rate).times(months).div(1200)), depreciable);
  const due = byNow.minus(asset.charged);
  return due.gt(0) ? due : money(0);
}

export interface DepreciationPreviewLine {
  assetId: number;
  name: string;
  reference: string | null;
  classId: number;
  className: string;
  cost: string;
  /** Brought over plus charged, before this run. */
  accumulatedBefore: string;
  amount: string;
  netBookValueAfter: string;
}

export interface DepreciationPreview {
  date: string;
  lastRunDate: string | null;
  lines: DepreciationPreviewLine[];
  total: string;
  /** The journal entry the run would post. */
  entryLines: EntryLineInput[];
}

async function lastPostedRun(db: Executor, companyId: number) {
  const [run] = await db
    .select({ id: depreciationRuns.id, runDate: depreciationRuns.runDate, runNumber: depreciationRuns.runNumber })
    .from(depreciationRuns)
    .where(and(eq(depreciationRuns.companyId, companyId), eq(depreciationRuns.status, "posted")))
    .orderBy(desc(depreciationRuns.runDate), desc(depreciationRuns.id))
    .limit(1);
  return run ?? null;
}

/** The date to propose for the next run: the month end after the last run, else the end of last month. */
export async function suggestedRunDate(db: Executor, companyId: number, today: string): Promise<string> {
  const last = await lastPostedRun(db, companyId);
  const [y, m] = (last?.runDate ?? today).split("-").map(Number);
  // After a run: the next month. Without one: the month before today's.
  const next = last ? new Date(Date.UTC(y, m, 1)) : new Date(Date.UTC(y, m - 2, 1));
  return lastDayOfMonth(next.getUTCFullYear(), next.getUTCMonth() + 1);
}

function checkRunDate(date: string, lastRunDate: string | null) {
  if (!isIsoDate(date)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  if (date !== monthEnd(date)) throw new LedgerError("VALIDATION", "A depreciation run is dated the last day of a month.");
  if (lastRunDate && date <= lastRunDate) {
    throw new LedgerError("VALIDATION", `Depreciation is already posted to ${lastRunDate}. Choose a later month end, or void that run first.`);
  }
}

/**
 * Depreciation not yet posted up to the end of last month: the month end, the
 * last posted run and what a run to it would charge. Null when runs are up to
 * date or nothing is due (no assets, all fully depreciated or disposed of).
 * Changes nothing; the dashboard asks for the run.
 */
export async function depreciationBehind(
  db: Executor,
  companyId: number,
  today: string,
): Promise<{ upTo: string; lastRunDate: string | null; amount: string; assets: number } | null> {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Enter a valid date.");
  const [y, m] = today.split("-").map(Number);
  const upTo = m === 1 ? lastDayOfMonth(y - 1, 12) : lastDayOfMonth(y, m - 1);
  const last = await lastPostedRun(db, companyId);
  if (last && last.runDate >= upTo) return null;
  const preview = await previewDepreciation(db, companyId, upTo);
  if (money(preview.total).isZero()) return null;
  return { upTo, lastRunDate: preview.lastRunDate, amount: preview.total, assets: preview.lines.length };
}

/** What a run to `date` would charge, asset by asset, and the entry it would post. Changes nothing. */
export async function previewDepreciation(db: Executor, companyId: number, date: string): Promise<DepreciationPreview> {
  const last = await lastPostedRun(db, companyId);
  checkRunDate(date, last?.runDate ?? null);
  const assets = await db
    .select({
      assetId: fixedAssets.id,
      name: fixedAssets.name,
      reference: fixedAssets.reference,
      classId: fixedAssets.classId,
      className: assetClasses.name,
      rate: assetClasses.rate,
      expenseAccountId: assetClasses.expenseAccountId,
      accumulatedAccountId: assetClasses.accumulatedAccountId,
      cost: fixedAssets.cost,
      depreciationStartDate: fixedAssets.depreciationStartDate,
      openingAccumulated: fixedAssets.openingAccumulated,
      disposedDate: fixedAssets.disposedDate,
      charged: sql<string>`(SELECT COALESCE(SUM(l.amount), 0) FROM depreciation_run_lines l JOIN depreciation_runs r ON r.id = l.run_id WHERE l.asset_id = fixed_assets.id AND r.status = 'posted')`,
    })
    .from(fixedAssets)
    .innerJoin(assetClasses, eq(assetClasses.id, fixedAssets.classId))
    .where(eq(fixedAssets.companyId, companyId))
    .orderBy(asc(assetClasses.name), asc(fixedAssets.acquiredDate), asc(fixedAssets.id));

  const lines: DepreciationPreviewLine[] = [];
  const debits = new Map<number, Decimal>();
  const credits = new Map<number, Decimal>();
  for (const a of assets) {
    const amount = depreciationDue(a, date);
    if (amount.isZero()) continue;
    const before = money(a.openingAccumulated).plus(a.charged);
    lines.push({
      assetId: a.assetId,
      name: a.name,
      reference: a.reference,
      classId: a.classId,
      className: a.className,
      cost: a.cost,
      accumulatedBefore: toDbAmount(before),
      amount: toDbAmount(amount),
      netBookValueAfter: toDbAmount(money(a.cost).minus(before).minus(amount)),
    });
    debits.set(a.expenseAccountId, (debits.get(a.expenseAccountId) ?? money(0)).plus(amount));
    credits.set(a.accumulatedAccountId, (credits.get(a.accumulatedAccountId) ?? money(0)).plus(amount));
  }
  // Classes may share accounts, so the entry has one line per account.
  const entryLines: EntryLineInput[] = [
    ...[...debits].map(([accountId, amount]) => ({ accountId, debit: toDbAmount(amount), memo: "Depreciation" })),
    ...[...credits].map(([accountId, amount]) => ({ accountId, credit: toDbAmount(amount), memo: "Accumulated depreciation" })),
  ];
  return { date, lastRunDate: last?.runDate ?? null, lines, total: toDbAmount(sum(lines.map((l) => l.amount))), entryLines };
}

/** Posts depreciation up to a month end: the run, its lines and one journal entry. */
export async function postDepreciationRun(
  db: Executor,
  companyId: number,
  input: { date: string; notes?: string | null },
): Promise<{ id: number; runNumber: number; journalEntryId: number }> {
  const notes = String(input.notes ?? "").trim().slice(0, 1000) || null;
  return runTx(db, async (tx) => {
    const company = await lockCompany(tx, companyId);
    const preview = await previewDepreciation(tx, companyId, input.date);
    if (preview.lines.length === 0) {
      throw new LedgerError("VALIDATION", "Nothing to depreciate up to this date: every asset is up to date or fully depreciated.");
    }
    const runNumber = company.nextDepreciationNumber;
    const label = formatDepreciationNumber(runNumber);
    const entry = await createEntry(
      tx,
      companyId,
      { date: preview.date, description: `Depreciation ${label}`, reference: label, lines: preview.entryLines },
      { post: true },
    );
    const [{ id }] = await tx
      .insert(depreciationRuns)
      .values({
        companyId,
        runNumber,
        status: "posted",
        runDate: preview.date,
        notes,
        journalEntryId: entry.id,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await tx
      .insert(depreciationRunLines)
      .values(preview.lines.map((l) => ({ companyId, runId: id, assetId: l.assetId, amount: l.amount })));
    await tx
      .update(companies)
      .set({ nextDepreciationNumber: runNumber + 1 })
      .where(eq(companies.id, companyId));
    await writeAudit(tx, {
      companyId,
      entityType: "depreciation_run",
      entityId: id,
      action: "post",
      details: { runNumber, date: preview.date, assets: preview.lines.length, total: preview.total, journalEntryId: entry.id },
    });
    return { id, runNumber, journalEntryId: entry.id };
  });
}

/** Cancels the latest run by reversing its entry on the run's own date. The next run charges those months again. */
export async function voidDepreciationRun(db: Executor, companyId: number, runId: number): Promise<void> {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [run] = await tx
      .select()
      .from(depreciationRuns)
      .where(and(eq(depreciationRuns.companyId, companyId), eq(depreciationRuns.id, runId)))
      .for("update");
    if (!run) throw new LedgerError("NOT_FOUND", "Depreciation run not found.");
    if (run.status === "void") throw new LedgerError("ALREADY_REVERSED", "This depreciation run is already void.");
    const [later] = await tx
      .select({ runNumber: depreciationRuns.runNumber })
      .from(depreciationRuns)
      .where(and(eq(depreciationRuns.companyId, companyId), eq(depreciationRuns.status, "posted"), gt(depreciationRuns.runDate, run.runDate)))
      .limit(1);
    if (later) {
      throw new LedgerError("IMMUTABLE", `Only the latest depreciation run can be voided. Void ${formatDepreciationNumber(later.runNumber)} first.`);
    }
    const label = formatDepreciationNumber(run.runNumber);
    const reversal = await reverseEntry(tx, companyId, run.journalEntryId, {
      date: run.runDate,
      description: `Void of depreciation ${label}`,
      fromDocument: true,
    });
    await tx
      .update(depreciationRuns)
      .set({ status: "void", voidEntryId: reversal.id, voidedAt: new Date(), voidedBy: currentActor()?.userId ?? null })
      .where(eq(depreciationRuns.id, runId));
    await writeAudit(tx, {
      companyId,
      entityType: "depreciation_run",
      entityId: runId,
      action: "void",
      details: { runNumber: run.runNumber, voidEntryId: reversal.id },
    });
  });
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export interface DepreciationRunRow {
  id: number;
  runNumber: number;
  label: string;
  status: "posted" | "void";
  runDate: string;
  notes: string | null;
  assets: number;
  total: string;
}

export async function listDepreciationRuns(db: Executor, companyId: number): Promise<DepreciationRunRow[]> {
  const rows = await db
    .select({
      id: depreciationRuns.id,
      runNumber: depreciationRuns.runNumber,
      status: depreciationRuns.status,
      runDate: depreciationRuns.runDate,
      notes: depreciationRuns.notes,
      assets: sql<number>`(SELECT COUNT(*) FROM depreciation_run_lines l WHERE l.run_id = depreciation_runs.id)`,
      total: sql<string>`(SELECT COALESCE(SUM(l.amount), 0) FROM depreciation_run_lines l WHERE l.run_id = depreciation_runs.id)`,
    })
    .from(depreciationRuns)
    .where(eq(depreciationRuns.companyId, companyId))
    .orderBy(desc(depreciationRuns.runDate), desc(depreciationRuns.id));
  return rows.map((r) => ({ ...r, label: formatDepreciationNumber(r.runNumber), assets: Number(r.assets), total: toDbAmount(money(r.total)) }));
}

export interface DepreciationRunDetail extends DepreciationRunRow {
  /** The latest posted run: the only one that can be voided. */
  canVoid: boolean;
  createdByName: string | null;
  voidedByName: string | null;
  entry: { id: number; entryNumber: number | null };
  voidEntry: { id: number; entryNumber: number | null } | null;
  lines: Array<{ assetId: number; name: string; reference: string | null; className: string; cost: string; amount: string }>;
}

export async function getDepreciationRun(db: Executor, companyId: number, runId: number): Promise<DepreciationRunDetail> {
  const row = (await listDepreciationRuns(db, companyId)).find((r) => r.id === runId);
  if (!row) throw new LedgerError("NOT_FOUND", "Depreciation run not found.");
  const [[run], lines, last] = await Promise.all([
    db
      .select({
        journalEntryId: depreciationRuns.journalEntryId,
        voidEntryId: depreciationRuns.voidEntryId,
        createdBy: depreciationRuns.createdBy,
        voidedBy: depreciationRuns.voidedBy,
      })
      .from(depreciationRuns)
      .where(eq(depreciationRuns.id, runId)),
    db
      .select({
        assetId: fixedAssets.id,
        name: fixedAssets.name,
        reference: fixedAssets.reference,
        className: assetClasses.name,
        cost: fixedAssets.cost,
        amount: depreciationRunLines.amount,
      })
      .from(depreciationRunLines)
      .innerJoin(fixedAssets, eq(fixedAssets.id, depreciationRunLines.assetId))
      .innerJoin(assetClasses, eq(assetClasses.id, fixedAssets.classId))
      .where(eq(depreciationRunLines.runId, runId))
      .orderBy(asc(assetClasses.name), asc(fixedAssets.acquiredDate), asc(fixedAssets.id)),
    lastPostedRun(db, companyId),
  ]);
  const entryIds = [run.journalEntryId, run.voidEntryId].filter((x): x is number => x !== null);
  const userIds = [run.createdBy, run.voidedBy].filter((x): x is number => x !== null);
  const [entries, people] = await Promise.all([
    db
      .select({ id: journalEntries.id, entryNumber: journalEntries.entryNumber })
      .from(journalEntries)
      .where(or(...entryIds.map((id) => eq(journalEntries.id, id)))),
    userIds.length
      ? db
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(or(...userIds.map((id) => eq(users.id, id))))
      : Promise.resolve([]),
  ]);
  const entryOf = (id: number | null) => (id === null ? null : (entries.find((e) => e.id === id) ?? { id, entryNumber: null }));
  const nameOf = (id: number | null) => people.find((p) => p.id === id)?.name ?? null;
  return {
    ...row,
    canVoid: row.status === "posted" && last?.id === runId,
    createdByName: nameOf(run.createdBy),
    voidedByName: nameOf(run.voidedBy),
    entry: entryOf(run.journalEntryId)!,
    voidEntry: entryOf(run.voidEntryId),
    lines,
  };
}

/** The depreciation run an entry belongs to (as its entry or the void's reversal), if any. */
export async function findDepreciationRunForEntry(db: Executor, companyId: number, entryId: number) {
  const [row] = await db
    .select({ id: depreciationRuns.id, runNumber: depreciationRuns.runNumber, status: depreciationRuns.status })
    .from(depreciationRuns)
    .where(
      and(eq(depreciationRuns.companyId, companyId), or(eq(depreciationRuns.journalEntryId, entryId), eq(depreciationRuns.voidEntryId, entryId))),
    );
  return row ? { ...row, label: formatDepreciationNumber(row.runNumber) } : null;
}
