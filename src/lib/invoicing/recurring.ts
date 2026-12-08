import { and, asc, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import {
  accounts,
  customers,
  invoices,
  items,
  locations,
  recurringInvoiceLines,
  taxCodes,
  recurringInvoices,
  RECURRING_FREQUENCIES,
  type RecurringFrequency,
  type RecurringInvoice,
} from "@/db/schema";
import { addDays, addMonths, isIsoDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { loadTaxCodes } from "@/lib/tax/codes";
import { formatInvoiceNumber, invoiceTotals, lineAmounts } from "./calc";
import {
  assertCustomer,
  assertItems,
  assertRevenueAccounts,
  insertDraftWithinTx,
  normalizeLines,
  resolveLocation,
  type InvoiceLineInput,
} from "./invoices";
import { invoiceSettledSql } from "./settled";

// Recurring invoices: schedules that create draft invoices for review. Run n
// of a schedule falls on start + n periods, counted from the start date (so
// monthly from 31 Jan gives 28 Feb, then 31 Mar: dates never drift). Running
// a schedule creates one draft per due date up to today (at most
// MAX_CATCH_UP at a time) and moves the schedule on; the unique (schedule,
// run date) index on invoices makes a duplicate run impossible. Drafts post
// nothing until someone issues them.

export const MAX_CATCH_UP = 24;

export const FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

/** "Every 2 months", "Monthly"... */
export function describeFrequency(frequency: RecurringFrequency, every: number): string {
  if (every === 1) return FREQUENCY_LABELS[frequency];
  const unit = { weekly: "weeks", monthly: "months", quarterly: "quarters", yearly: "years" }[frequency];
  return `Every ${every} ${unit}`;
}

/** The date of run n (0 = the start date). */
export function runDate(s: { startDate: string; frequency: RecurringFrequency; intervalCount: number }, n: number): string {
  const k = n * s.intervalCount;
  const anchor = Number(s.startDate.slice(8, 10));
  switch (s.frequency) {
    case "weekly":
      return addDays(s.startDate, 7 * k);
    case "monthly":
      return addMonths(s.startDate, k, anchor);
    case "quarterly":
      return addMonths(s.startDate, 3 * k, anchor);
    case "yearly":
      return addMonths(s.startDate, 12 * k, anchor);
  }
}

/** The next `count` run dates from run `from`, stopping at the end date. */
export function upcomingDates(
  s: { startDate: string; endDate: string | null; frequency: RecurringFrequency; intervalCount: number },
  from: number,
  count: number,
): string[] {
  const out: string[] = [];
  for (let n = from; out.length < count; n++) {
    const d = runDate(s, n);
    if (s.endDate && d > s.endDate) break;
    out.push(d);
  }
  return out;
}

const scheduleInput = z
  .object({
    customerId: z.coerce.number({ message: "Choose a customer" }).int().positive("Choose a customer"),
    name: z.string().trim().min(1, "Give the schedule a name").max(200),
    frequency: z.enum(RECURRING_FREQUENCIES),
    intervalCount: z.coerce.number({ message: "Enter how often" }).int().min(1, "At least 1").max(52, "At most 52"),
    startDate: z.string().refine(isIsoDate, "Enter a valid start date"),
    endDate: z
      .string()
      .nullish()
      .transform((v) => (v && v.trim() ? v.trim() : null))
      .refine((v) => v === null || isIsoDate(v), "Enter a valid end date"),
    dueDays: z.coerce.number({ message: "Enter the days until due" }).int().min(0).max(365, "At most 365 days"),
    reference: z.string().trim().max(100).nullish(),
    notes: z.string().trim().max(2000).nullish(),
    locationId: z.coerce.number().int().nonnegative().nullish(),
    lines: z.array(z.any()).max(200),
  })
  .refine((v) => v.endDate === null || v.endDate >= v.startDate, { message: "The end date cannot be before the start date" });
export type RecurringInput = Omit<z.input<typeof scheduleInput>, "lines"> & { lines: InvoiceLineInput[] };

function normalizeSchedule(input: RecurringInput) {
  const parsed = scheduleInput.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new LedgerError("VALIDATION", issue.message, { path: issue.path });
  }
  const { lines } = normalizeLines(input.lines ?? []);
  return { ...parsed.data, reference: parsed.data.reference || null, notes: parsed.data.notes || null, lines };
}
type NormalizedSchedule = ReturnType<typeof normalizeSchedule>;

async function validateSchedule(tx: Tx, companyId: number, d: NormalizedSchedule) {
  await assertCustomer(tx, companyId, d.customerId, { active: true });
  await assertRevenueAccounts(
    tx,
    companyId,
    d.lines.map((l) => l.revenueAccountId),
  );
  await assertItems(
    tx,
    companyId,
    d.lines.map((l) => l.itemId),
  );
  return resolveLocation(tx, companyId, d.locationId ?? null);
}

async function replaceLines(tx: Tx, companyId: number, scheduleId: number, lines: NormalizedSchedule["lines"]) {
  // A line with a tax code shows that code's rate; each draft takes the code's rate of the day it is made.
  const codes = await loadTaxCodes(
    tx,
    companyId,
    lines.map((l) => l.taxCodeId),
    { requireActive: true },
  );
  await tx.delete(recurringInvoiceLines).where(eq(recurringInvoiceLines.recurringInvoiceId, scheduleId));
  await tx.insert(recurringInvoiceLines).values(
    lines.map((l) => ({
      recurringInvoiceId: scheduleId,
      lineNo: l.lineNo,
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      taxRate: (l.taxCodeId ? codes.get(l.taxCodeId)?.rate : undefined) ?? l.taxRate,
      taxCodeId: l.taxCodeId,
      revenueAccountId: l.revenueAccountId,
      itemId: l.itemId,
    })),
  );
}

async function lockSchedule(tx: Tx, companyId: number, id: number) {
  const [row] = await tx
    .select()
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.companyId, companyId), eq(recurringInvoices.id, id)))
    .for("update");
  if (!row) throw new LedgerError("NOT_FOUND", `Recurring invoice ${id} not found.`);
  return row;
}

/** The next run date from run index n, or null once past the end date. */
function nextFrom(s: Pick<RecurringInvoice, "startDate" | "endDate" | "frequency" | "intervalCount">, n: number) {
  const d = runDate(s, n);
  return s.endDate && d > s.endDate ? null : d;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function createRecurring(db: Executor, companyId: number, input: RecurringInput) {
  const d = normalizeSchedule(input);
  const id = await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const locationId = await validateSchedule(tx, companyId, d);
    const [{ id }] = await tx
      .insert(recurringInvoices)
      .values({
        companyId,
        customerId: d.customerId,
        name: d.name,
        frequency: d.frequency,
        intervalCount: d.intervalCount,
        startDate: d.startDate,
        endDate: d.endDate,
        runsCreated: 0,
        nextDate: d.startDate,
        status: "active",
        dueDays: d.dueDays,
        reference: d.reference,
        notes: d.notes,
        locationId,
        createdBy: currentActor()?.userId ?? null,
      })
      .$returningId();
    await replaceLines(tx, companyId, id, d.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "recurring_invoice",
      entityId: id,
      action: "create",
      details: { name: d.name, customerId: d.customerId, frequency: d.frequency, every: d.intervalCount, start: d.startDate },
    });
    return id;
  });
  return getRecurring(db, companyId, id);
}

/**
 * Edits a schedule. Lines, customer, terms and the end date can change at
 * any time (they apply to drafts created from now on). Once runs exist, the
 * start date and frequency are fixed: start a new schedule instead.
 */
export async function updateRecurring(db: Executor, companyId: number, id: number, input: RecurringInput) {
  const d = normalizeSchedule(input);
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const s = await lockSchedule(tx, companyId, id);
    if (
      s.runsCreated > 0 &&
      (s.startDate !== d.startDate || s.frequency !== d.frequency || s.intervalCount !== d.intervalCount)
    ) {
      throw new LedgerError(
        "VALIDATION",
        "This schedule has already run, so its start date and frequency are fixed. Set an end date and create a new schedule instead.",
      );
    }
    const locationId = await validateSchedule(tx, companyId, d);
    const next = nextFrom({ ...s, endDate: d.endDate, startDate: d.startDate, frequency: d.frequency, intervalCount: d.intervalCount }, s.runsCreated);
    const status = next === null ? "finished" : s.status === "finished" ? "active" : s.status;
    await tx
      .update(recurringInvoices)
      .set({
        customerId: d.customerId,
        name: d.name,
        frequency: d.frequency,
        intervalCount: d.intervalCount,
        startDate: d.startDate,
        endDate: d.endDate,
        nextDate: next,
        status,
        dueDays: d.dueDays,
        reference: d.reference,
        notes: d.notes,
        locationId,
      })
      .where(eq(recurringInvoices.id, id));
    await replaceLines(tx, companyId, id, d.lines);
    await writeAudit(tx, {
      companyId,
      entityType: "recurring_invoice",
      entityId: id,
      action: "update",
      details: { name: d.name, customerId: d.customerId, end: d.endDate, lines: d.lines.length },
    });
  });
  return getRecurring(db, companyId, id);
}

/**
 * Pauses or resumes a schedule. Resuming skips the runs that fell due while
 * it was paused (dates before `today`); it does not create them.
 */
export async function setRecurringPaused(db: Executor, companyId: number, id: number, paused: boolean, today: string) {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Invalid date.");
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const s = await lockSchedule(tx, companyId, id);
    if (s.status === "finished") throw new LedgerError("VALIDATION", "This schedule has finished. Extend its end date to restart it.");
    if (paused === (s.status === "paused")) return;
    let n = s.runsCreated;
    let skipped = 0;
    if (!paused) {
      while (runDate(s, n) < today) {
        n++;
        skipped++;
      }
    }
    const next = nextFrom(s, n);
    await tx
      .update(recurringInvoices)
      .set({ status: paused ? "paused" : next === null ? "finished" : "active", runsCreated: n, nextDate: next })
      .where(eq(recurringInvoices.id, id));
    await writeAudit(tx, {
      companyId,
      entityType: "recurring_invoice",
      entityId: id,
      action: paused ? "pause" : "resume",
      details: paused ? {} : { skipped, next },
    });
  });
  return getRecurring(db, companyId, id);
}

/** Deletes a schedule that has not created any invoice yet. */
export async function deleteRecurring(db: Executor, companyId: number, id: number) {
  await runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const s = await lockSchedule(tx, companyId, id);
    const [made] = await tx
      .select({ id: invoices.id })
      .from(invoices)
      .where(eq(invoices.recurringInvoiceId, id))
      .limit(1);
    if (made) {
      throw new LedgerError("VALIDATION", "This schedule has created invoices, so it is kept. Pause it or set an end date instead.");
    }
    await tx.delete(recurringInvoiceLines).where(eq(recurringInvoiceLines.recurringInvoiceId, id));
    await tx.delete(recurringInvoices).where(eq(recurringInvoices.id, id));
    await writeAudit(tx, { companyId, entityType: "recurring_invoice", entityId: id, action: "delete", details: { name: s.name } });
  });
}

export interface RunResult {
  created: Array<{ scheduleId: number; name: string; invoiceId: number; date: string }>;
  failed: Array<{ scheduleId: number; name: string; message: string }>;
}

/**
 * Creates the draft invoices that active schedules owe up to `today`. Each
 * schedule runs in its own transaction, so one broken schedule (inactive
 * customer, deleted account...) doesn't stop the others; its error is
 * reported and it stays due.
 */
export async function createDueInvoices(
  db: Executor,
  companyId: number,
  today: string,
  opts: { scheduleId?: number } = {},
): Promise<RunResult> {
  if (!isIsoDate(today)) throw new LedgerError("VALIDATION", "Invalid date.");
  const due = await db
    .select({ id: recurringInvoices.id, name: recurringInvoices.name })
    .from(recurringInvoices)
    .where(
      and(
        eq(recurringInvoices.companyId, companyId),
        eq(recurringInvoices.status, "active"),
        lte(recurringInvoices.nextDate, today),
        ...(opts.scheduleId ? [eq(recurringInvoices.id, opts.scheduleId)] : []),
      ),
    )
    .orderBy(asc(recurringInvoices.nextDate), asc(recurringInvoices.id));
  const result: RunResult = { created: [], failed: [] };
  for (const row of due) {
    try {
      const made = await runTx(db, async (tx) => {
        await lockCompany(tx, companyId);
        // Re-read under the lock: a parallel run may have moved it on already.
        const s = await lockSchedule(tx, companyId, row.id);
        if (s.status !== "active" || !s.nextDate || s.nextDate > today) return [];
        const lines = await tx
          .select()
          .from(recurringInvoiceLines)
          .where(eq(recurringInvoiceLines.recurringInvoiceId, s.id))
          .orderBy(asc(recurringInvoiceLines.lineNo));
        const normalized = normalizeLines(lines);
        const out: RunResult["created"] = [];
        let n = s.runsCreated;
        let next: string | null = s.nextDate;
        while (next !== null && next <= today && out.length < MAX_CATCH_UP) {
          const invoiceId = await insertDraftWithinTx(
            tx,
            companyId,
            {
              customerId: s.customerId,
              issueDate: next,
              dueDate: addDays(next, s.dueDays),
              reference: s.reference,
              notes: s.notes,
              locationId: s.locationId,
              lines: normalized.lines,
              subtotal: normalized.subtotal,
              taxTotal: normalized.taxTotal,
              total: normalized.total,
            },
            { recurringInvoiceId: s.id, recurringDate: next },
          );
          out.push({ scheduleId: s.id, name: s.name, invoiceId, date: next });
          n++;
          next = nextFrom(s, n);
        }
        await tx
          .update(recurringInvoices)
          .set({ runsCreated: n, nextDate: next, status: next === null ? "finished" : "active" })
          .where(eq(recurringInvoices.id, s.id));
        await writeAudit(tx, {
          companyId,
          entityType: "recurring_invoice",
          entityId: s.id,
          action: "run",
          details: { created: out.map((o) => o.date), invoiceIds: out.map((o) => o.invoiceId), next },
        });
        return out;
      });
      result.created.push(...made);
    } catch (err) {
      if (!(err instanceof LedgerError)) throw err;
      result.failed.push({ scheduleId: row.id, name: row.name, message: err.message });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

/** Active schedules with a run due on or before `today`. */
export async function dueSchedulesCount(db: Executor, companyId: number, today: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<string>`COUNT(*)` })
    .from(recurringInvoices)
    .where(
      and(
        eq(recurringInvoices.companyId, companyId),
        eq(recurringInvoices.status, "active"),
        lte(recurringInvoices.nextDate, today),
      ),
    );
  return Number(row.n);
}

export async function listRecurring(db: Executor, companyId: number, opts: { customerId?: number } = {}) {
  const rows = await db
    .select({
      schedule: recurringInvoices,
      customerName: customers.name,
      currency: customers.currency,
      invoicesCreated: sql<string>`(SELECT COUNT(*) FROM invoices i WHERE i.recurring_invoice_id = ${recurringInvoices.id})`,
    })
    .from(recurringInvoices)
    .innerJoin(customers, eq(customers.id, recurringInvoices.customerId))
    .where(
      and(
        eq(recurringInvoices.companyId, companyId),
        ...(opts.customerId ? [eq(recurringInvoices.customerId, opts.customerId)] : []),
      ),
    )
    .orderBy(asc(recurringInvoices.status), asc(recurringInvoices.nextDate), asc(recurringInvoices.name));
  const ids = rows.map((r) => r.schedule.id);
  const lines = ids.length
    ? await db.select().from(recurringInvoiceLines).where(inArray(recurringInvoiceLines.recurringInvoiceId, ids))
    : [];
  return rows.map((r) => ({
    ...r.schedule,
    customerName: r.customerName,
    /** The customer's currency: every invoice of the schedule is in it (null = base). */
    currency: r.currency,
    invoicesCreated: Number(r.invoicesCreated),
    describe: describeFrequency(r.schedule.frequency, r.schedule.intervalCount),
    total: toDbAmount(scheduleTotal(lines.filter((l) => l.recurringInvoiceId === r.schedule.id)).total),
  }));
}
export type RecurringSummary = Awaited<ReturnType<typeof listRecurring>>[number];

function scheduleTotal(lines: Array<{ quantity: string; unitPrice: string; taxRate: string }>) {
  return invoiceTotals(lines.map((l) => lineAmounts(money(l.quantity), money(l.unitPrice), money(l.taxRate))));
}

export async function getRecurring(db: Executor, companyId: number, id: number) {
  const [s] = await db
    .select()
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.companyId, companyId), eq(recurringInvoices.id, id)));
  if (!s) throw new LedgerError("NOT_FOUND", `Recurring invoice ${id} not found.`);
  const [customer] = await db
    .select({ id: customers.id, name: customers.name, currency: customers.currency })
    .from(customers)
    .where(eq(customers.id, s.customerId));
  const lines = await db
    .select({
      line: recurringInvoiceLines,
      accountCode: accounts.code,
      accountName: accounts.name,
      itemName: items.name,
      taxCode: taxCodes.code,
    })
    .from(recurringInvoiceLines)
    .innerJoin(accounts, eq(accounts.id, recurringInvoiceLines.revenueAccountId))
    .leftJoin(items, eq(items.id, recurringInvoiceLines.itemId))
    .leftJoin(taxCodes, eq(taxCodes.id, recurringInvoiceLines.taxCodeId))
    .where(eq(recurringInvoiceLines.recurringInvoiceId, id))
    .orderBy(asc(recurringInvoiceLines.lineNo));
  const [location] = s.locationId
    ? await db.select({ id: locations.id, name: locations.name }).from(locations).where(eq(locations.id, s.locationId))
    : [];
  const made = await db
    .select({
      id: invoices.id,
      invoiceNumber: invoices.invoiceNumber,
      status: invoices.status,
      issueDate: invoices.issueDate,
      recurringDate: invoices.recurringDate,
      total: invoices.total,
      paid: invoiceSettledSql,
    })
    .from(invoices)
    .where(and(eq(invoices.companyId, companyId), eq(invoices.recurringInvoiceId, id)))
    .orderBy(desc(invoices.recurringDate));
  const withAmounts = lines.map((l) => {
    const { amount, taxAmount } = lineAmounts(money(l.line.quantity), money(l.line.unitPrice), money(l.line.taxRate));
    return { ...l.line, accountCode: l.accountCode, accountName: l.accountName, itemName: l.itemName, taxCode: l.taxCode, amount: toDbAmount(amount), taxAmount: toDbAmount(taxAmount) };
  });
  const totals = invoiceTotals(withAmounts);
  return {
    ...s,
    customer,
    location: location ?? null,
    describe: describeFrequency(s.frequency, s.intervalCount),
    upcoming: s.status === "active" ? upcomingDates(s, s.runsCreated, 5) : [],
    lines: withAmounts,
    subtotal: toDbAmount(totals.subtotal),
    taxTotal: toDbAmount(totals.taxTotal),
    total: toDbAmount(totals.total),
    invoices: made.map((m) => ({
      ...m,
      label: formatInvoiceNumber(m.invoiceNumber),
      balance: m.status === "issued" ? toDbAmount(money(m.total).minus(m.paid)) : "0.0000",
    })),
  };
}
export type RecurringDetail = Awaited<ReturnType<typeof getRecurring>>;
