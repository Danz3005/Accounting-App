import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor, Tx } from "@/db";
import { items, recurringInvoiceLines, recurringInvoices, taxCodes, taxTransactions, type TaxCode } from "@/db/schema";
import { invoiceTotals, parseQuantityLike, roundCents } from "@/lib/invoicing/calc";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { money, toDbAmount } from "@/lib/money";
import { formatTaxRate } from "./format";

// Tax codes name the rates a company charges and is charged ("VAT12", 12%).
// A document line keeps the code and its own copy of the rate, so a posted
// document never changes. The rate of a code is fixed once it is on a posted
// document: for a new rate, add a new code and deactivate the old one.

const codeInput = z.object({
  code: z
    .string()
    .trim()
    .min(1, "Enter a code")
    .max(20, "A code can have at most 20 characters")
    .regex(/^[A-Za-z0-9][A-Za-z0-9 ._%-]*$/, "Use letters, digits, spaces and . _ % - in the code"),
  name: z.string().trim().min(1, "Enter a name").max(100),
  rate: z.union([z.string(), z.number()]),
  isActive: z.boolean().optional(),
});

export type TaxCodeInput = z.input<typeof codeInput>;

function normalize(input: TaxCodeInput) {
  const parsed = codeInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const rate = parseQuantityLike(parsed.data.rate);
  if (!rate || rate.gt(100)) throw new LedgerError("VALIDATION", "The rate must be between 0 and 100%.");
  return { code: parsed.data.code.toUpperCase(), name: parsed.data.name, rate: toDbAmount(rate), isActive: parsed.data.isActive };
}

export interface TaxCodeRow extends TaxCode {
  /** On a posted document: the rate can no longer change. */
  used: boolean;
}

/** The company's tax codes, by code. */
export async function listTaxCodes(db: Executor, companyId: number, opts: { activeOnly?: boolean } = {}): Promise<TaxCodeRow[]> {
  const rows = await db
    .select({
      code: taxCodes,
      // Table names are spelled out: without a join Drizzle writes bare column names, and `id` would be the subquery's own.
      used: sql<number>`EXISTS (SELECT 1 FROM tax_transactions tt WHERE tt.tax_code_id = tax_codes.id)`,
    })
    .from(taxCodes)
    .where(and(eq(taxCodes.companyId, companyId), ...(opts.activeOnly ? [eq(taxCodes.isActive, true)] : [])))
    .orderBy(asc(taxCodes.code));
  return rows.map((r) => ({ ...r.code, used: Boolean(Number(r.used)) }));
}

async function assertCodeFree(tx: Tx, companyId: number, code: string, exceptId: number | null) {
  const [taken] = await tx
    .select({ id: taxCodes.id })
    .from(taxCodes)
    .where(and(eq(taxCodes.companyId, companyId), eq(taxCodes.code, code)));
  if (taken && taken.id !== exceptId) throw new LedgerError("CONFLICT", `There is already a tax code ${code}.`);
}

export async function createTaxCode(db: Executor, companyId: number, input: TaxCodeInput): Promise<TaxCode> {
  const data = normalize(input);
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    await assertCodeFree(tx, companyId, data.code, null);
    const [{ id }] = await tx
      .insert(taxCodes)
      .values({ companyId, code: data.code, name: data.name, rate: data.rate, isActive: data.isActive ?? true })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "tax_code",
      entityId: id,
      action: "create",
      details: { code: data.code, name: data.name, rate: data.rate },
    });
    const [row] = await tx.select().from(taxCodes).where(eq(taxCodes.id, id));
    return row;
  });
}

/** Renames, re-rates or (de)activates a code. The rate is fixed once the code is on a posted document. */
export async function updateTaxCode(db: Executor, companyId: number, taxCodeId: number, input: TaxCodeInput): Promise<TaxCode> {
  const data = normalize(input);
  return runTx(db, async (tx) => {
    await lockCompany(tx, companyId);
    const [before] = await tx
      .select()
      .from(taxCodes)
      .where(and(eq(taxCodes.companyId, companyId), eq(taxCodes.id, taxCodeId)));
    if (!before) throw new LedgerError("NOT_FOUND", "Tax code not found.");
    await assertCodeFree(tx, companyId, data.code, taxCodeId);
    if (data.rate !== before.rate) {
      const [used] = await tx
        .select({ id: taxTransactions.id })
        .from(taxTransactions)
        .where(eq(taxTransactions.taxCodeId, taxCodeId))
        .limit(1);
      if (used) {
        throw new LedgerError(
          "IMMUTABLE",
          `${before.code} is on posted documents, so its rate stays ${formatTaxRate(before.rate)}. Add a new tax code for the new rate and deactivate this one.`,
        );
      }
    }
    const isActive = data.isActive ?? before.isActive;
    await tx
      .update(taxCodes)
      .set({ code: data.code, name: data.name, rate: data.rate, isActive })
      .where(eq(taxCodes.id, taxCodeId));
    if (data.rate !== before.rate) {
      // The copies that are only defaults follow the code: catalog items and
      // schedule lines. Draft documents keep theirs until saved again
      // (assertTaxCodeRates), since their totals are stored.
      await tx
        .update(items)
        .set({ taxRate: data.rate })
        .where(and(eq(items.companyId, companyId), eq(items.taxCodeId, taxCodeId)));
      await tx
        .update(recurringInvoiceLines)
        .set({ taxRate: data.rate })
        .where(
          and(
            eq(recurringInvoiceLines.taxCodeId, taxCodeId),
            inArray(
              recurringInvoiceLines.recurringInvoiceId,
              tx.select({ id: recurringInvoices.id }).from(recurringInvoices).where(eq(recurringInvoices.companyId, companyId)),
            ),
          ),
        );
    }
    await writeAudit(tx, {
      companyId,
      entityType: "tax_code",
      entityId: taxCodeId,
      action: "update",
      details: {
        code: data.code,
        name: data.name,
        rate: data.rate,
        isActive,
        ...(data.rate !== before.rate ? { rateBefore: before.rate } : {}),
      },
    });
    const [row] = await tx.select().from(taxCodes).where(eq(taxCodes.id, taxCodeId));
    return row;
  });
}

// ---------------------------------------------------------------------------
// Tax codes on document lines
// ---------------------------------------------------------------------------

/** The tax codes with these ids, which must all belong to the company. */
export async function loadTaxCodes(
  db: Executor,
  companyId: number,
  ids: Array<number | null | undefined>,
  opts: { requireActive?: boolean } = {},
): Promise<Map<number, TaxCode>> {
  const wanted = [...new Set(ids.filter((v): v is number => Boolean(v)))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select()
    .from(taxCodes)
    .where(and(eq(taxCodes.companyId, companyId), inArray(taxCodes.id, wanted)));
  const byId = new Map(rows.map((c) => [c.id, c]));
  for (const id of wanted) {
    const c = byId.get(id);
    if (!c) throw new LedgerError("VALIDATION", "Choose a tax code of this company.");
    if (opts.requireActive && !c.isActive) {
      throw new LedgerError("VALIDATION", `Tax code ${c.code} is inactive. Choose another tax code.`);
    }
  }
  return byId;
}

interface TaxedLine {
  taxCodeId: number | null;
  taxRate: string;
  amount: string;
  taxAmount: string;
}

/**
 * Gives every line with a tax code that code's rate and recomputes its tax
 * and the document totals. Lines without a code keep the rate they came with.
 */
export async function applyTaxCodes<L extends TaxedLine, D extends { lines: L[]; subtotal: string; taxTotal: string; total: string }>(
  db: Executor,
  companyId: number,
  data: D,
  opts: { requireActive?: boolean } = {},
): Promise<D> {
  const codes = await loadTaxCodes(
    db,
    companyId,
    data.lines.map((l) => l.taxCodeId),
    opts,
  );
  if (codes.size === 0) return data;
  const lines = data.lines.map((l) => {
    const code = l.taxCodeId ? codes.get(l.taxCodeId) : undefined;
    if (!code) return l;
    return { ...l, taxRate: code.rate, taxAmount: toDbAmount(roundCents(money(l.amount).times(code.rate).div(100))) };
  });
  const totals = invoiceTotals(lines);
  return {
    ...data,
    lines,
    subtotal: toDbAmount(totals.subtotal),
    taxTotal: toDbAmount(totals.taxTotal),
    total: toDbAmount(totals.total),
  };
}

/**
 * Before posting: a draft saved under a rate that its tax code no longer has
 * must be saved again, so the document never shows one rate and its code another.
 * Invoices and bills pass `requireActive`: a code deactivated since the draft
 * was saved (or on a draft a schedule made) must be replaced first.
 */
export async function assertTaxCodeRates(
  db: Executor,
  companyId: number,
  lines: Array<{ taxCodeId: number | null; taxRate: string }>,
  opts: { requireActive?: boolean } = {},
): Promise<void> {
  const codes = await loadTaxCodes(
    db,
    companyId,
    lines.map((l) => l.taxCodeId),
    opts,
  );
  for (const l of lines) {
    const code = l.taxCodeId ? codes.get(l.taxCodeId) : undefined;
    if (code && !money(code.rate).eq(l.taxRate)) {
      throw new LedgerError(
        "VALIDATION",
        `Tax code ${code.code} is now ${formatTaxRate(code.rate)}, but this draft was saved at ${formatTaxRate(l.taxRate)}. Open the draft and save it again.`,
      );
    }
  }
}
