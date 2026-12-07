import { describe, expect, it } from "vitest";
import {
  createCustomer,
  createDueInvoices,
  createRecurring,
  deleteRecurring,
  dueSchedulesCount,
  getInvoice,
  getRecurring,
  runDate,
  setRecurringPaused,
  updateCustomer,
  updateRecurring,
  upcomingDates,
  type RecurringInput,
} from "@/lib/invoicing";
import { LedgerError } from "@/lib/ledger";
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

describe("recurring dates", () => {
  const s = (startDate: string, frequency: "weekly" | "monthly" | "quarterly" | "yearly", intervalCount = 1) => ({
    startDate,
    frequency,
    intervalCount,
  });
  it("count from the start date and clamp to month end without drifting", () => {
    const monthly = s("2026-01-31", "monthly");
    expect([0, 1, 2, 3].map((n) => runDate(monthly, n))).toEqual(["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
    expect(runDate(s("2026-11-30", "quarterly"), 1)).toBe("2027-02-28");
    expect(runDate(s("2024-02-29", "yearly"), 1)).toBe("2025-02-28");
    expect(runDate(s("2024-02-29", "yearly"), 4)).toBe("2028-02-29");
    expect(runDate(s("2026-03-02", "weekly", 2), 3)).toBe("2026-04-13");
    expect(runDate(s("2026-01-15", "monthly", 2), 6)).toBe("2027-01-15");
    expect(upcomingDates({ ...s("2026-01-01", "monthly"), endDate: "2026-03-15" }, 0, 10)).toEqual([
      "2026-01-01",
      "2026-02-01",
      "2026-03-01",
    ]);
  });
});

async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Retainer Client" });
  const sales = ctx.acct("4010");
  const input = (over: Partial<RecurringInput> = {}): RecurringInput => ({
    customerId: customer.id,
    name: "Monthly retainer",
    frequency: "monthly",
    intervalCount: 1,
    startDate: "2026-01-15",
    dueDays: 14,
    lines: [{ description: "Retainer", quantity: "1", unitPrice: "500", taxRate: "10", revenueAccountId: sales }],
    ...over,
  });
  return { ...ctx, customer, sales, input };
}

describe("recurring invoices", () => {
  it("create one draft per due date, catching up, and never twice", async () => {
    const { companyId, input } = await setup();
    const s = await createRecurring(db, companyId, input());
    expect(s).toMatchObject({ status: "active", nextDate: "2026-01-15", total: "550.0000" });
    expect(await dueSchedulesCount(db, companyId, "2026-04-20")).toBe(1);

    const run = await createDueInvoices(db, companyId, "2026-04-20");
    expect(run.failed).toEqual([]);
    expect(run.created.map((c) => c.date)).toEqual(["2026-01-15", "2026-02-15", "2026-03-15", "2026-04-15"]);
    const first = await getInvoice(db, companyId, run.created[0].invoiceId);
    expect(first).toMatchObject({ status: "draft", issueDate: "2026-01-15", dueDate: "2026-01-29", total: "550.0000" });

    const after = await getRecurring(db, companyId, s.id);
    expect(after).toMatchObject({ runsCreated: 4, nextDate: "2026-05-15" });
    expect(after.invoices).toHaveLength(4);
    expect((await createDueInvoices(db, companyId, "2026-04-20")).created).toEqual([]);
    expect(await dueSchedulesCount(db, companyId, "2026-04-20")).toBe(0);
  });

  it("parallel runs create each draft once", async () => {
    const { companyId, input } = await setup();
    const s = await createRecurring(db, companyId, input({ startDate: "2026-01-01", frequency: "weekly" }));
    const runs = await Promise.all([1, 2, 3].map(() => createDueInvoices(db, companyId, "2026-02-01")));
    const dates = runs.flatMap((r) => r.created.map((c) => c.date)).sort();
    expect(dates).toEqual(["2026-01-01", "2026-01-08", "2026-01-15", "2026-01-22", "2026-01-29"]);
    expect((await getRecurring(db, companyId, s.id)).invoices).toHaveLength(5);
  });

  it("finish at the end date, skip runs missed while paused, and report broken schedules", async () => {
    const { companyId, input } = await setup();
    const ending = await createRecurring(db, companyId, input({ name: "Quarter", startDate: "2026-01-01", endDate: "2026-03-01" }));
    await createDueInvoices(db, companyId, "2026-12-01");
    expect(await getRecurring(db, companyId, ending.id)).toMatchObject({ status: "finished", nextDate: null, runsCreated: 3 });

    const paused = await createRecurring(db, companyId, input({ name: "Paused", startDate: "2026-02-15" }));
    await setRecurringPaused(db, companyId, paused.id, true, "2026-02-01");
    expect((await createDueInvoices(db, companyId, "2026-05-01")).created).toEqual([]);
    const resumed = await setRecurringPaused(db, companyId, paused.id, false, "2026-06-10");
    expect(resumed).toMatchObject({ status: "active", nextDate: "2026-06-15", runsCreated: 4 });
    expect(resumed.invoices).toHaveLength(0);

    // An inactive customer stops its schedule (reported), not the others.
    const other = await createCustomer(db, companyId, { name: "Gone" });
    const broken = await createRecurring(db, companyId, input({ name: "Broken", customerId: other.id, startDate: "2026-06-01" }));
    await updateCustomer(db, companyId, other.id, { name: "Gone", isActive: false });
    const run = await createDueInvoices(db, companyId, "2026-06-20");
    expect(run.failed.map((f) => f.scheduleId)).toEqual([broken.id]);
    expect(run.created.map((c) => c.scheduleId)).toEqual([paused.id]);
  });

  it("fix the start and frequency once run, and are kept once they created invoices", async () => {
    const { companyId, input } = await setup();
    const s = await createRecurring(db, companyId, input());
    await updateRecurring(db, companyId, s.id, input({ startDate: "2026-01-20" })); // not run yet: fine
    await createDueInvoices(db, companyId, "2026-01-31");
    await expectLedgerError(updateRecurring(db, companyId, s.id, input({ startDate: "2026-01-25" })), "VALIDATION");
    const edited = await updateRecurring(db, companyId, s.id, input({ startDate: "2026-01-20", dueDays: 30, endDate: "2026-01-31" }));
    expect(edited).toMatchObject({ status: "finished", nextDate: null });
    await expectLedgerError(deleteRecurring(db, companyId, s.id), "VALIDATION");
    const unused = await createRecurring(db, companyId, input({ name: "Never ran", startDate: "2027-01-01" }));
    await deleteRecurring(db, companyId, unused.id);
    await expectLedgerError(getRecurring(db, companyId, unused.id), "NOT_FOUND");
  });
});
