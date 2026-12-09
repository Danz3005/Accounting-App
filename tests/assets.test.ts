/**
 * Fixed assets: classes, the register, depreciation runs and the schedule.
 */
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import {
  assetSchedule,
  createAsset,
  createAssetClass,
  deleteAsset,
  depreciationDue,
  disposeAsset,
  findDepreciationRunForEntry,
  getAsset,
  getDepreciationRun,
  listAssetClasses,
  listAssets,
  listDepreciationRuns,
  postDepreciationRun,
  previewDepreciation,
  registerCheck,
  restoreAsset,
  suggestedRunDate,
  updateAsset,
  updateAssetClass,
  voidDepreciationRun,
} from "@/lib/assets";
import { accountBalances, closePeriod, createEntry, createFiscalYear, findPeriodForDate, getEntry, LedgerError, reverseEntry } from "@/lib/ledger";
import { money } from "@/lib/money";
import { db, freshCompany } from "./helpers";

async function expectLedgerError(p: Promise<unknown>, code: LedgerError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected LedgerError ${code}`).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
  return err as LedgerError;
}

const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
  expect(getPool().query(sql, params)).rejects.toThrow(pattern);

async function setup() {
  const ctx = await freshCompany();
  const { companyId, acct, cash } = ctx;
  const equipment = acct("1500");
  const accumulated = acct("1510");
  const expense = acct("5500");
  const cls = await createAssetClass(db, companyId, {
    name: "Office equipment",
    rate: "20",
    assetAccountId: equipment,
    accumulatedAccountId: accumulated,
    expenseAccountId: expense,
  });
  const net = async (accountId: number, asOf?: string) => {
    const b = (await accountBalances(db, companyId, asOf ? { asOf } : {})).find((x) => x.accountId === accountId);
    return b ? money(b.net).toFixed(2) : "0.00";
  };
  /** Buys an asset: the journal entry on the asset account, and the register row. */
  const buy = async (name: string, cost: string, date: string, extra: { openingAccumulated?: string; depreciationStartDate?: string } = {}) => {
    await createEntry(
      db,
      companyId,
      {
        date,
        description: `Bought ${name}`,
        lines: [
          { accountId: equipment, debit: cost },
          { accountId: cash, credit: cost },
        ],
      },
      { post: true },
    );
    return createAsset(db, companyId, { classId: cls.id, name, acquiredDate: date, cost, ...extra });
  };
  const lines = async (entryId: number) =>
    (await getEntry(db, companyId, entryId)).lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
  return { ...ctx, equipment, accumulated, expense, cls, net, buy, lines };
}

describe("asset classes", () => {
  it("take a rate and three accounts of the right kind", async () => {
    const { companyId, cls, equipment, accumulated, expense, receivable, rent, acct } = await setup();
    expect(cls.rate).toBe("20.0000");
    const input = { name: "Vehicles", rate: "25", assetAccountId: equipment, accumulatedAccountId: accumulated, expenseAccountId: expense };
    await expectLedgerError(createAssetClass(db, companyId, { ...input, name: "Office equipment" }), "CONFLICT");
    await expectLedgerError(createAssetClass(db, companyId, { ...input, rate: "101" }), "VALIDATION");
    await expectLedgerError(createAssetClass(db, companyId, { ...input, rate: "-1" }), "VALIDATION");
    await expectLedgerError(createAssetClass(db, companyId, { ...input, accumulatedAccountId: equipment }), "VALIDATION");
    // The cost and accumulated depreciation are assets, the charge an expense.
    await expectLedgerError(createAssetClass(db, companyId, { ...input, assetAccountId: rent }), "ACCOUNT_INVALID");
    await expectLedgerError(createAssetClass(db, companyId, { ...input, expenseAccountId: equipment }), "ACCOUNT_INVALID");
    // Never Accounts Receivable or a header.
    await expectLedgerError(createAssetClass(db, companyId, { ...input, assetAccountId: receivable }), "ACCOUNT_INVALID");
    await expectLedgerError(createAssetClass(db, companyId, { ...input, assetAccountId: acct("1000") }), "ACCOUNT_INVALID");
    // Land is not depreciated.
    const land = await createAssetClass(db, companyId, { ...input, name: "Land", rate: "0" });
    expect(land.rate).toBe("0.0000");
    expect((await listAssetClasses(db, companyId)).map((c) => c.name)).toEqual(["Land", "Office equipment"]);
    // The database agrees.
    await rawFails("UPDATE asset_classes SET expense_account_id = ? WHERE id = ?", [equipment, cls.id], /postable asset and expense accounts/);
    await rawFails("UPDATE asset_classes SET rate = 120 WHERE id = ?", [cls.id], /./);
  });

  it("keep their rate and accounts once an asset was depreciated", async () => {
    const { companyId, cls, equipment, accumulated, expense, buy } = await setup();
    const terms = { assetAccountId: equipment, accumulatedAccountId: accumulated, expenseAccountId: expense };
    const changed = await updateAssetClass(db, companyId, cls.id, { name: "Equipment", rate: "10", ...terms });
    expect([changed.name, changed.rate]).toEqual(["Equipment", "10.0000"]);
    await buy("Printer", "1200.00", "2026-01-10");
    await postDepreciationRun(db, companyId, { date: "2026-01-31" });
    await expectLedgerError(updateAssetClass(db, companyId, cls.id, { name: "Equipment", rate: "20", ...terms }), "IMMUTABLE");
    await rawFails("UPDATE asset_classes SET rate = 20 WHERE id = ?", [cls.id], /rate and accounts of a depreciated asset class are fixed/);
    // The name and the active flag still change.
    const renamed = await updateAssetClass(db, companyId, cls.id, { name: "Old equipment", rate: "10", ...terms, isActive: false });
    expect([renamed.name, renamed.isActive]).toEqual(["Old equipment", false]);
    const [row] = await listAssetClasses(db, companyId);
    expect([row.depreciated, row.assets]).toEqual([true, 1]);
    // No new asset in an inactive class.
    await expectLedgerError(
      createAsset(db, companyId, { classId: cls.id, name: "Scanner", acquiredDate: "2026-02-01", cost: "300" }),
      "VALIDATION",
    );
  });
});

describe("the charge", () => {
  const asset = { cost: "1000.0000", rate: "20.0000", depreciationStartDate: "2026-01-15", openingAccumulated: "0.0000", disposedDate: null, charged: "0.0000" };

  it("is cost x rate / 12 a month from the month of purchase, rounded half up", () => {
    expect(depreciationDue(asset, "2025-12-31").toFixed(2)).toBe("0.00");
    // 1000 x 20% / 12 = 16.666...
    expect(depreciationDue(asset, "2026-01-31").toFixed(2)).toBe("16.67");
    // Three months are 50.00 in all, not 3 x 16.67.
    expect(depreciationDue({ ...asset, charged: "16.6700" }, "2026-03-31").toFixed(2)).toBe("33.33");
    expect(depreciationDue({ ...asset, charged: "50.0000" }, "2026-03-31").toFixed(2)).toBe("0.00");
    // A full year is exactly the yearly rate.
    expect(depreciationDue(asset, "2026-12-31").toFixed(2)).toBe("200.00");
  });

  it("stops at the cost, less what was charged elsewhere", () => {
    expect(depreciationDue(asset, "2031-12-31").toFixed(2)).toBe("1000.00");
    expect(depreciationDue({ ...asset, charged: "990.0000" }, "2031-12-31").toFixed(2)).toBe("10.00");
    const broughtOver = { ...asset, openingAccumulated: "995.0000" };
    expect(depreciationDue(broughtOver, "2026-01-31").toFixed(2)).toBe("5.00");
    expect(depreciationDue({ ...broughtOver, charged: "5.0000" }, "2026-02-28").toFixed(2)).toBe("0.00");
  });

  it("leaves out the month of disposal and everything after", () => {
    const sold = { ...asset, disposedDate: "2026-03-10" };
    expect(depreciationDue(sold, "2026-02-28").toFixed(2)).toBe("33.33");
    expect(depreciationDue(sold, "2026-12-31").toFixed(2)).toBe("33.33");
    // Sold in the month it was bought: never charged.
    expect(depreciationDue({ ...asset, disposedDate: "2026-01-20" }, "2026-12-31").toFixed(2)).toBe("0.00");
  });
});

describe("depreciation runs", () => {
  it("post Dr expense / Cr accumulated depreciation and number without gaps", async () => {
    const { companyId, buy, expense, accumulated, lines, net } = await setup();
    const printer = await buy("Printer", "1000.00", "2026-01-15");
    const laptop = await buy("Laptop", "2400.00", "2026-02-03");
    expect(await suggestedRunDate(db, companyId, "2026-02-10")).toBe("2026-01-31");

    const first = await postDepreciationRun(db, companyId, { date: "2026-01-31", notes: "January" });
    expect(first.runNumber).toBe(1);
    expect(await lines(first.journalEntryId)).toEqual([
      [expense, "16.67", "0.00"],
      [accumulated, "0.00", "16.67"],
    ]);
    const entry = await getEntry(db, companyId, first.journalEntryId);
    expect([entry.status, entry.entryDate, entry.reference]).toEqual(["posted", "2026-01-31", "DEP-0001"]);
    expect(await suggestedRunDate(db, companyId, "2026-06-10")).toBe("2026-02-28");

    // March catches up February too: the printer 33.33, the laptop two months of 40.00.
    const preview = await previewDepreciation(db, companyId, "2026-03-31");
    expect(preview.lines.map((l) => [l.name, money(l.amount).toFixed(2), money(l.netBookValueAfter).toFixed(2)])).toEqual([
      ["Printer", "33.33", "950.00"],
      ["Laptop", "80.00", "2320.00"],
    ]);
    const second = await postDepreciationRun(db, companyId, { date: "2026-03-31" });
    expect(second.runNumber).toBe(2);
    expect(await lines(second.journalEntryId)).toEqual([
      [expense, "113.33", "0.00"],
      [accumulated, "0.00", "113.33"],
    ]);
    expect(await net(accumulated)).toBe("-130.00");
    expect(await net(expense)).toBe("130.00");

    const register = await listAssets(db, companyId);
    expect(register.map((a) => [a.name, money(a.accumulated).toFixed(2), money(a.netBookValue).toFixed(2)])).toEqual([
      ["Printer", "50.00", "950.00"],
      ["Laptop", "80.00", "2320.00"],
    ]);
    const detail = await getAsset(db, companyId, printer.id);
    expect(detail.history.map((h) => [h.runNumber, h.runDate, money(h.amount).toFixed(2)])).toEqual([
      [1, "2026-01-31", "16.67"],
      [2, "2026-03-31", "33.33"],
    ]);
    expect([detail.termsLocked, detail.canDelete]).toEqual([true, false]);
    expect((await getAsset(db, companyId, laptop.id)).history).toHaveLength(1);

    const run = await getDepreciationRun(db, companyId, second.id);
    expect([run.label, run.status, run.canVoid, run.assets, money(run.total).toFixed(2)]).toEqual(["DEP-0002", "posted", true, 2, "113.33"]);
    expect((await getDepreciationRun(db, companyId, first.id)).canVoid).toBe(false);
    expect((await findDepreciationRunForEntry(db, companyId, first.journalEntryId))?.label).toBe("DEP-0001");
  });

  it("are dated a month end, after the last one, in an open period", async () => {
    const { companyId, buy } = await setup();
    await buy("Printer", "1000.00", "2026-01-15");
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-01-30" }), "VALIDATION");
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "nonsense" }), "VALIDATION");
    await postDepreciationRun(db, companyId, { date: "2026-02-28" });
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-02-28" }), "VALIDATION");
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-01-31" }), "VALIDATION");
    const march = await findPeriodForDate(db, companyId, "2026-03-31");
    await closePeriod(db, companyId, march!.id);
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-03-31" }), "PERIOD_CLOSED");
    // The refused run took no number and left nothing behind.
    expect((await listDepreciationRuns(db, companyId)).map((r) => r.label)).toEqual(["DEP-0001"]);
    expect((await postDepreciationRun(db, companyId, { date: "2026-04-30" })).runNumber).toBe(2);
  });

  it("refuse a run with nothing to charge", async () => {
    const { companyId, buy } = await setup();
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-01-31" }), "VALIDATION");
    // Fully depreciated in another system but for 5.00.
    await buy("Old desk", "1000.00", "2026-01-05", { openingAccumulated: "995.00" });
    const run = await postDepreciationRun(db, companyId, { date: "2026-01-31" });
    expect(money((await getDepreciationRun(db, companyId, run.id)).total).toFixed(2)).toBe("5.00");
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-02-28" }), "VALIDATION");
    expect(money((await listAssets(db, companyId))[0].netBookValue).toFixed(2)).toBe("0.00");
  });

  it("start later for an asset brought over part-way", async () => {
    const { companyId, buy } = await setup();
    // Bought in 2024, depreciated elsewhere to the end of 2025, charged here from January 2026.
    await buy("Van", "12000.00", "2026-01-01", { openingAccumulated: "4800.00", depreciationStartDate: "2026-03-01" });
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-02-28" }), "VALIDATION");
    const run = await postDepreciationRun(db, companyId, { date: "2026-04-30" });
    // Two months of 12000 x 20% / 12.
    expect(money((await getDepreciationRun(db, companyId, run.id)).total).toFixed(2)).toBe("400.00");
  });

  it("are voided latest first, by reversing the entry on the run's date", async () => {
    const { companyId, buy, accumulated, expense, net } = await setup();
    const printer = await buy("Printer", "1000.00", "2026-01-15");
    const first = await postDepreciationRun(db, companyId, { date: "2026-01-31" });
    const second = await postDepreciationRun(db, companyId, { date: "2026-02-28" });
    await expectLedgerError(voidDepreciationRun(db, companyId, first.id), "IMMUTABLE");
    // A run's entry is reversed only through the run.
    const refused = await expectLedgerError(reverseEntry(db, companyId, second.journalEntryId, { date: "2026-02-28" }), "IMMUTABLE");
    expect(refused.message).toMatch(/depreciation run DEP-0002/);

    await voidDepreciationRun(db, companyId, second.id);
    await expectLedgerError(voidDepreciationRun(db, companyId, second.id), "ALREADY_REVERSED");
    const voided = await getDepreciationRun(db, companyId, second.id);
    expect([voided.status, voided.canVoid]).toEqual(["void", false]);
    const reversal = await getEntry(db, companyId, voided.voidEntry!.id);
    expect([reversal.status, reversal.entryDate]).toEqual(["posted", "2026-02-28"]);
    expect(await net(accumulated)).toBe("-16.67");
    expect(await net(expense)).toBe("16.67");
    expect((await findDepreciationRunForEntry(db, companyId, reversal.id))?.label).toBe("DEP-0002");
    // A reversal is never reversed itself.
    await expectLedgerError(reverseEntry(db, companyId, reversal.id, { date: "2026-02-28" }), "VALIDATION");

    // The asset is back to January, and the same month end can be run again under a new number.
    expect(money((await getAsset(db, companyId, printer.id)).accumulated).toFixed(2)).toBe("16.67");
    expect((await getDepreciationRun(db, companyId, first.id)).canVoid).toBe(true);
    const again = await postDepreciationRun(db, companyId, { date: "2026-02-28" });
    expect(again.runNumber).toBe(3);
    expect(await net(accumulated)).toBe("-33.33");
  });

  it("are guarded by the database too", async () => {
    const { companyId, buy, cls } = await setup();
    const printer = await buy("Printer", "100.00", "2026-01-15");
    const first = await postDepreciationRun(db, companyId, { date: "2026-01-31" });
    const second = await postDepreciationRun(db, companyId, { date: "2026-02-28" });
    await rawFails("UPDATE depreciation_run_lines SET amount = 1 WHERE run_id = ?", [first.id], /depreciation lines are immutable/);
    await rawFails("DELETE FROM depreciation_run_lines WHERE run_id = ?", [first.id], /depreciation lines are immutable/);
    await rawFails("DELETE FROM depreciation_runs WHERE id = ?", [first.id], /never deleted/);
    await rawFails("UPDATE depreciation_runs SET run_date = '2026-03-31' WHERE id = ?", [second.id], /immutable/);
    // Void needs the reversal of its entry, and only the latest run.
    await rawFails("UPDATE depreciation_runs SET status = 'void', void_entry_id = ? WHERE id = ?", [second.journalEntryId, first.id], /only the latest/);
    await rawFails("UPDATE depreciation_runs SET status = 'void', void_entry_id = ? WHERE id = ?", [first.journalEntryId, second.id], /needs the reversal of its entry/);
    // A run is a month end after the last, on its own posted entry.
    const insert =
      "INSERT INTO depreciation_runs (company_id, run_number, status, run_date, journal_entry_id) VALUES (?, 9, ?, ?, ?)";
    const draft = await createEntry(db, companyId, {
      date: "2026-03-31",
      description: "Not posted",
      lines: [
        { accountId: cls.expenseAccountId, debit: "1.00" },
        { accountId: cls.accumulatedAccountId, credit: "1.00" },
      ],
    });
    await rawFails(insert, [companyId, "posted", "2026-03-30", draft.id], /last day of a month/);
    await rawFails(insert, [companyId, "posted", "2026-03-31", draft.id], /needs its posted journal entry/);
    await rawFails(insert, [companyId, "void", "2026-03-31", draft.id], /starts posted/);
    // Never below zero: 100.00 at 20% has 96.67 left after two months.
    const line = "INSERT INTO depreciation_run_lines (company_id, run_id, asset_id, amount) VALUES (?, ?, ?, ?)";
    await rawFails(line, [companyId, second.id, printer.id, "1.00"], /./);
    const other = await buy("Scanner", "100.00", "2026-03-02");
    await rawFails(line, [companyId, second.id, other.id, "100.01"], /never depreciated below zero/);
    // A depreciated asset keeps its terms.
    await rawFails("UPDATE fixed_assets SET cost = 500 WHERE id = ?", [printer.id], /keeps its cost, class and dates/);
    await rawFails("UPDATE fixed_assets SET disposed_date = '2026-02-10' WHERE id = ?", [printer.id], /month already depreciated/);
    await rawFails("UPDATE fixed_assets SET cost = 0 WHERE id = ?", [other.id], /./);
  });
});

describe("the register", () => {
  it("lets an asset change until it is depreciated", async () => {
    const { companyId, cls, buy } = await setup();
    const input = { classId: cls.id, name: "Printer", acquiredDate: "2026-01-15", cost: "1000.00" };
    await expectLedgerError(createAsset(db, companyId, { ...input, name: " " }), "VALIDATION");
    await expectLedgerError(createAsset(db, companyId, { ...input, cost: "0" }), "VALIDATION");
    await expectLedgerError(createAsset(db, companyId, { ...input, cost: "abc" }), "VALIDATION");
    await expectLedgerError(createAsset(db, companyId, { ...input, openingAccumulated: "1000.01" }), "VALIDATION");
    await expectLedgerError(createAsset(db, companyId, { ...input, depreciationStartDate: "2026-01-14" }), "VALIDATION");
    await expectLedgerError(createAsset(db, companyId, { ...input, classId: 999999999 }), "VALIDATION");

    const printer = await buy("Printer", "1000.00", "2026-01-15");
    expect(printer.depreciationStartDate).toBe("2026-01-15");
    const changed = await updateAsset(db, companyId, printer.id, { ...input, cost: "1100.00", reference: "SN-1" });
    expect([money(changed.cost).toFixed(2), changed.reference]).toEqual(["1100.00", "SN-1"]);
    await updateAsset(db, companyId, printer.id, { ...input, reference: "SN-1" });

    await postDepreciationRun(db, companyId, { date: "2026-01-31" });
    await expectLedgerError(updateAsset(db, companyId, printer.id, { ...input, cost: "900.00" }), "IMMUTABLE");
    await expectLedgerError(updateAsset(db, companyId, printer.id, { ...input, acquiredDate: "2026-01-16" }), "IMMUTABLE");
    const renamed = await updateAsset(db, companyId, printer.id, { ...input, name: "Laser printer", notes: "Front office" });
    expect([renamed.name, renamed.notes, renamed.reference]).toEqual(["Laser printer", "Front office", null]);
    await expectLedgerError(deleteAsset(db, companyId, printer.id), "IMMUTABLE");

    // One entered by mistake goes; one in another company is not found.
    const mistake = await createAsset(db, companyId, { ...input, name: "Typo" });
    await deleteAsset(db, companyId, mistake.id);
    expect((await listAssets(db, companyId)).map((a) => a.name)).toEqual(["Laser printer"]);
    const other = await freshCompany();
    await expectLedgerError(getAsset(db, other.companyId, printer.id), "NOT_FOUND");
    await expectLedgerError(deleteAsset(db, other.companyId, printer.id), "NOT_FOUND");
    expect(await listAssets(db, other.companyId)).toEqual([]);
  });

  it("stops depreciating a disposed asset, and takes it out of the register", async () => {
    const { companyId, buy } = await setup();
    const printer = await buy("Printer", "1000.00", "2026-01-15");
    await postDepreciationRun(db, companyId, { date: "2026-02-28" });
    await expectLedgerError(disposeAsset(db, companyId, printer.id, { date: "2026-01-10" }), "VALIDATION");
    // February is already charged, and the month of disposal is not.
    await expectLedgerError(disposeAsset(db, companyId, printer.id, { date: "2026-02-20" }), "VALIDATION");
    await disposeAsset(db, companyId, printer.id, { date: "2026-04-10" });
    await expectLedgerError(disposeAsset(db, companyId, printer.id, { date: "2026-04-11" }), "CONFLICT");
    expect((await listAssets(db, companyId, { status: "held" })).length).toBe(0);
    expect((await listAssets(db, companyId, { status: "disposed" })).length).toBe(1);

    // March is the last month charged, whenever the run is.
    const run = await postDepreciationRun(db, companyId, { date: "2026-06-30" });
    expect(money((await getDepreciationRun(db, companyId, run.id)).total).toFixed(2)).toBe("16.67");
    await expectLedgerError(postDepreciationRun(db, companyId, { date: "2026-07-31" }), "VALIDATION");

    await restoreAsset(db, companyId, printer.id);
    await expectLedgerError(restoreAsset(db, companyId, printer.id), "CONFLICT");
    const back = await postDepreciationRun(db, companyId, { date: "2026-07-31" });
    // April to July: seven months are 116.67 in all, less the 50.00 charged to March.
    expect(money((await getDepreciationRun(db, companyId, back.id)).total).toFixed(2)).toBe("66.67");
  });

  it("agrees with the ledger when purchases and sales are in the books", async () => {
    const { companyId, cls, buy, equipment, accumulated, cash, rent } = await setup();
    await buy("Printer", "1000.00", "2026-01-15");
    await postDepreciationRun(db, companyId, { date: "2026-03-31" });
    const ok = await registerCheck(db, companyId, "2026-03-31");
    expect(ok.reconciles).toBe(true);
    expect(ok.check.map((c) => [c.kind, money(c.register).toFixed(2), money(c.ledger).toFixed(2)])).toEqual([
      ["cost", "1000.00", "1000.00"],
      ["accumulated", "50.00", "50.00"],
    ]);
    // Before the run, on its own date, there was nothing accumulated.
    expect((await registerCheck(db, companyId, "2026-02-28")).reconciles).toBe(true);

    // An asset in the register whose purchase is not in the books shows as a difference.
    const scanner = await createAsset(db, companyId, { classId: cls.id, name: "Scanner", acquiredDate: "2026-04-01", cost: "300.00" });
    const off = await registerCheck(db, companyId, "2026-04-30");
    expect(off.reconciles).toBe(false);
    expect(off.check.find((c) => c.kind === "cost")?.difference).toBe("-300.0000");
    await deleteAsset(db, companyId, scanner.id);

    // Selling the printer: the register drops it, and the journal entry takes it out of the ledger.
    const printer = (await listAssets(db, companyId))[0];
    await disposeAsset(db, companyId, printer.id, { date: "2026-04-20" });
    expect((await registerCheck(db, companyId, "2026-04-30")).reconciles).toBe(false);
    await createEntry(
      db,
      companyId,
      {
        date: "2026-04-20",
        description: "Sold the printer",
        lines: [
          { accountId: cash, debit: "900.00" },
          { accountId: accumulated, debit: "50.00" },
          { accountId: rent, debit: "50.00" },
          { accountId: equipment, credit: "1000.00" },
        ],
      },
      { post: true },
    );
    expect((await registerCheck(db, companyId, "2026-04-30")).reconciles).toBe(true);
    // As of a date before the sale it is still held.
    expect((await registerCheck(db, companyId, "2026-04-19")).reconciles).toBe(true);
  });
});

describe("the fixed asset schedule", () => {
  it("rolls each class from opening to closing value, year after year", async () => {
    const { companyId, buy, cash, equipment, accumulated, expense } = await setup();
    await createFiscalYear(db, companyId, 2027);
    const vehicles = await createAssetClass(db, companyId, {
      name: "Vehicles",
      rate: "25",
      assetAccountId: equipment,
      accumulatedAccountId: accumulated,
      expenseAccountId: expense,
    });
    const printer = await buy("Printer", "1000.00", "2026-01-15");
    await buy("Laptop", "2400.00", "2026-07-01");
    await createEntry(
      db,
      companyId,
      {
        date: "2026-03-01",
        description: "Bought the van",
        lines: [
          { accountId: equipment, debit: "20000.00" },
          { accountId: cash, credit: "20000.00" },
        ],
      },
      { post: true },
    );
    await createAsset(db, companyId, { classId: vehicles.id, name: "Van", acquiredDate: "2026-03-01", cost: "20000.00" });
    await postDepreciationRun(db, companyId, { date: "2026-12-31" });

    const y1 = await assetSchedule(db, companyId, { year: 2026 });
    const figures = (r: { opening: string; additions: string; depreciation: string; disposals: string; closing: string }) =>
      [r.opening, r.additions, r.depreciation, r.disposals, r.closing].map((v) => money(v).toFixed(2));
    expect(y1.rows.map((r) => [r.className, ...figures(r)])).toEqual([
      // Printer 12 months of 16.67 = 200.00, laptop 6 months of 40.00 = 240.00.
      ["Office equipment", "0.00", "3400.00", "440.00", "0.00", "2960.00"],
      // Ten months of 20000 x 25% / 12.
      ["Vehicles", "0.00", "20000.00", "4166.67", "0.00", "15833.33"],
    ]);
    expect(figures(y1.totals)).toEqual(["0.00", "23400.00", "4606.67", "0.00", "18793.33"]);
    expect(y1.reconciles).toBe(true);
    // Both classes share the accounts: one line each.
    expect(y1.check.map((c) => [c.kind, money(c.register).toFixed(2)])).toEqual([
      ["cost", "23400.00"],
      ["accumulated", "4606.67"],
    ]);

    // 2027: the printer is sold in May (charged to April), the rest run the whole year.
    await disposeAsset(db, companyId, printer.id, { date: "2027-05-12" });
    await postDepreciationRun(db, companyId, { date: "2027-12-31" });
    const y2 = await assetSchedule(db, companyId, { year: 2027 });
    expect(y2.rows.map((r) => [r.className, ...figures(r)])).toEqual([
      // Printer 4 months 66.67 (16 months are 266.67 in all), laptop 480.00; the printer leaves at 1000 - 266.67.
      ["Office equipment", "2960.00", "0.00", "546.67", "733.33", "1680.00"],
      ["Vehicles", "15833.33", "0.00", "5000.00", "0.00", "10833.33"],
    ]);
    expect(money(y2.totals.opening).toFixed(2)).toBe(money(y1.totals.closing).toFixed(2));
    // The sale is not in the books yet.
    expect(y2.reconciles).toBe(false);
    // The earlier year is unchanged by what happened later.
    expect(figures((await assetSchedule(db, companyId, { year: 2026 })).totals)).toEqual(figures(y1.totals));
    // A year before anything was bought is empty, and a year with nothing new still carries the assets.
    expect((await assetSchedule(db, companyId, { year: 2025 })).rows).toEqual([]);
    expect((await assetSchedule(db, companyId, { year: 2028 })).rows.map((r) => r.className)).toEqual(["Office equipment", "Vehicles"]);
    await expectLedgerError(assetSchedule(db, companyId, { year: 20260 }), "VALIDATION");
  });

  it("does not count a void run", async () => {
    const { companyId, buy } = await setup();
    await buy("Printer", "1000.00", "2026-01-15");
    const run = await postDepreciationRun(db, companyId, { date: "2026-06-30" });
    await voidDepreciationRun(db, companyId, run.id);
    const schedule = await assetSchedule(db, companyId, { year: 2026 });
    expect(money(schedule.totals.depreciation).toFixed(2)).toBe("0.00");
    expect(money(schedule.totals.closing).toFixed(2)).toBe("1000.00");
    expect(schedule.reconciles).toBe(true);
  });
});
