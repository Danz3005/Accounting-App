import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { taxEstimates, users } from "@/db/schema";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { profitAndLoss } from "@/lib/ledger/statements";
import { runTx } from "@/lib/ledger/tx";
import { money } from "@/lib/money";
import { EMPTY_INPUTS, EstimateInputError, estimateTax, normalizeInputs, type EstimateInputs, type EstimateResult } from "./estimate";

// Reading and saving what was typed into a year's estimate. The profit is
// never saved: it is the year's profit & loss, read from posted entries.

function checkYear(year: number) {
  if (!Number.isInteger(year) || year < 1900 || year > 9999) throw new LedgerError("VALIDATION", "Enter a valid year.");
}

const text = (value: string) => (money(value).isZero() ? "" : money(value).toFixed(2));

export interface TaxEstimateView {
  year: number;
  /** Something was saved for this year. */
  saved: boolean;
  updatedAt: Date | null;
  updatedByName: string | null;
  inputs: EstimateInputs;
  result: EstimateResult;
}

/** The year's profit before zakat and tax: net profit of 1 January to 31 December. */
export async function yearProfit(db: Executor, companyId: number, year: number): Promise<string> {
  checkYear(year);
  const pl = await profitAndLoss(db, companyId, { from: `${year}-01-01`, to: `${year}-12-31` });
  return pl.netProfit.amount;
}

/** The estimate of a year: the saved inputs (none yet = blank) worked out on the year's profit as it is now. */
export async function getTaxEstimate(db: Executor, companyId: number, year: number): Promise<TaxEstimateView> {
  const profit = await yearProfit(db, companyId, year);
  const [row] = await db
    .select({ estimate: taxEstimates, updatedByName: users.name })
    .from(taxEstimates)
    .leftJoin(users, eq(users.id, taxEstimates.updatedBy))
    .where(and(eq(taxEstimates.companyId, companyId), eq(taxEstimates.year, year)));
  const inputs: EstimateInputs = row
    ? {
        zakatRate: money(row.estimate.zakatRate).isZero() ? "" : money(row.estimate.zakatRate).toFixed(money(row.estimate.zakatRate).decimalPlaces()),
        reliefs: row.estimate.reliefs ?? {},
        taxCharged: text(row.estimate.taxCharged),
        zakatPaid: text(row.estimate.zakatPaid),
      }
    : EMPTY_INPUTS;
  // Saved values were checked when saved; a relief whose limit changed since is simply limited again.
  const result = estimateTax(profit, inputs);
  return {
    year,
    saved: Boolean(row),
    updatedAt: row?.estimate.updatedAt ?? null,
    updatedByName: row?.updatedByName ?? null,
    inputs: normalizeInputs(inputs),
    result,
  };
}

/** Saves what was typed for a year, replacing what was there. Posts nothing. */
export async function saveTaxEstimate(db: Executor, companyId: number, year: number, raw: EstimateInputs): Promise<void> {
  checkYear(year);
  let inputs: EstimateInputs;
  try {
    inputs = normalizeInputs(raw);
  } catch (err) {
    if (err instanceof EstimateInputError) throw new LedgerError("VALIDATION", err.message);
    throw err;
  }
  const values = {
    zakatRate: money(inputs.zakatRate || 0).toFixed(4),
    reliefs: inputs.reliefs,
    taxCharged: money(inputs.taxCharged || 0).toFixed(4),
    zakatPaid: money(inputs.zakatPaid || 0).toFixed(4),
    updatedBy: currentActor()?.userId ?? null,
    updatedAt: new Date(),
  };
  await runTx(db, async (tx) => {
    await tx
      .insert(taxEstimates)
      .values({ companyId, year, ...values })
      .onDuplicateKeyUpdate({ set: values });
    const [row] = await tx
      .select({ id: taxEstimates.id })
      .from(taxEstimates)
      .where(and(eq(taxEstimates.companyId, companyId), eq(taxEstimates.year, year)));
    await writeAudit(tx, {
      companyId,
      entityType: "tax_estimate",
      entityId: row.id,
      action: "save",
      details: { year, zakatRate: inputs.zakatRate, taxCharged: inputs.taxCharged, zakatPaid: inputs.zakatPaid },
    });
  });
}
