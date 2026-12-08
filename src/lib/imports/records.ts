import { eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { accounts, customers, items, suppliers } from "@/db/schema";
import { parseStatementAmount } from "@/lib/banking/mapping";
import { createItem } from "@/lib/catalog/items";
import { parseCsv } from "@/lib/csv";
import { listForeignCurrencies } from "@/lib/currency/currencies";
import { hasFeature } from "@/lib/features";
import { createCustomer } from "@/lib/invoicing/customers";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { createSupplier } from "@/lib/purchasing/suppliers";
import { listTaxCodes } from "@/lib/tax/codes";
import {
  IMPORT_LABELS,
  importFields,
  importKey,
  importMappingSchema,
  mapImportRows,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  type ImportKind,
  type ImportRow,
} from "./fields";

// Importing a list from a CSV file. Rows become ordinary records through the
// same functions the forms use (createCustomer, createSupplier, createItem),
// so every rule applies. All or nothing: one row that can't be saved stops
// the import. A record that is already there (same name, or same SKU for an
// item) is skipped, never changed, so a file can be imported again.

export interface RecordImportResult {
  imported: number;
  /** Rows left out because the record already exists, or is in the file twice. */
  skipped: number;
  errors: Array<{ row: number; message: string }>;
}

/** Rolls a dry run back: thrown inside the transaction, caught around it. */
class DryRun extends Error {}

function readFile(kind: ImportKind, text: string, mappingInput: unknown, has: { multiCurrency: boolean; inventory: boolean }) {
  if (typeof text !== "string" || text.trim() === "") throw new LedgerError("VALIDATION", "Choose a CSV file to import.");
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) {
    throw new LedgerError("VALIDATION", "The file is larger than 1 MB. Split it into smaller files.");
  }
  const parsed = importMappingSchema.safeParse(mappingInput);
  if (!parsed.success) throw new LedgerError("VALIDATION", "Choose which column holds the name.");
  const fields = importFields(kind, has);
  if (fields.some((f) => f.required && (parsed.data.columns[f.key] ?? null) === null)) {
    throw new LedgerError("VALIDATION", "Choose which column holds the name.");
  }
  const cells = parseCsv(text);
  if (cells.length > MAX_IMPORT_ROWS + 1) {
    throw new LedgerError("VALIDATION", `The file has more than ${MAX_IMPORT_ROWS} rows. Split it into smaller files.`);
  }
  return { mapping: parsed.data, mapped: mapImportRows(fields, cells, parsed.data) };
}

const YES = /^(y|yes|true|1|x)$/i;
const NO = /^(n|no|false|0)$/i;

/** Turns the item rows' text (tax code, account code, yes / no, prices) into what createItem takes. */
async function itemReader(db: Executor, companyId: number, decimal: "." | ",") {
  const [codes, accountRows] = await Promise.all([
    listTaxCodes(db, companyId),
    db.select({ id: accounts.id, code: accounts.code }).from(accounts).where(eq(accounts.companyId, companyId)),
  ]);
  const taxCodes = new Map(codes.map((c) => [c.code.toLowerCase(), c.id]));
  const accountIds = new Map(accountRows.map((a) => [a.code.toLowerCase(), a.id]));
  const number = (text: string, what: string) => {
    if (!text) return null;
    try {
      // Reads 1,234.50 and $12 the way a statement amount is read; a percent sign is fine on a rate.
      return parseStatementAmount(text.replace(/%$/, ""), decimal);
    } catch {
      throw new LedgerError("VALIDATION", `${what} "${text}" is not a number.`);
    }
  };
  return (v: Record<string, string>) => {
    let taxCodeId: number | null = null;
    if (v.taxCode) {
      taxCodeId = taxCodes.get(v.taxCode.toLowerCase()) ?? null;
      if (!taxCodeId) throw new LedgerError("VALIDATION", `There is no tax code "${v.taxCode}". Add it under Settings → Tax codes first.`);
    }
    let revenueAccountId: number | null = null;
    if (v.revenueAccount) {
      revenueAccountId = accountIds.get(v.revenueAccount.toLowerCase()) ?? null;
      if (!revenueAccountId) throw new LedgerError("VALIDATION", `There is no account with the code "${v.revenueAccount}".`);
    }
    let trackStock = false;
    if (v.trackStock) {
      if (YES.test(v.trackStock)) trackStock = true;
      else if (!NO.test(v.trackStock)) throw new LedgerError("VALIDATION", `Track stock "${v.trackStock}" must be yes or no.`);
    }
    return {
      sku: v.sku,
      name: v.name,
      description: v.description,
      unit: v.unit,
      salePrice: number(v.salePrice, "The sale price"),
      taxRate: taxCodeId ? null : number(v.taxRate, "The tax rate"),
      taxCodeId,
      revenueAccountId,
      trackStock,
      reorderLevel: number(v.reorderLevel, "The reorder level"),
    };
  };
}

async function existingKeys(db: Executor, companyId: number, kind: ImportKind): Promise<Set<string>> {
  const keys = new Set<string>();
  if (kind === "items") {
    const rows = await db.select({ name: items.name, sku: items.sku }).from(items).where(eq(items.companyId, companyId));
    for (const r of rows) {
      // An item is found by its SKU and by its name: a file may carry either.
      keys.add(importKey(kind, { name: r.name }));
      if (r.sku) keys.add(importKey(kind, r));
    }
    return keys;
  }
  const table = kind === "customers" ? customers : suppliers;
  const rows = await db.select({ name: table.name }).from(table).where(eq(table.companyId, companyId));
  for (const r of rows) keys.add(importKey(kind, r));
  return keys;
}

/**
 * Imports a CSV file of customers, suppliers or items. With `dryRun` it does
 * everything and rolls back, so the check reports exactly what the import
 * would do (including the rules only the database knows).
 */
export async function importRecords(
  db: Executor,
  companyId: number,
  kind: ImportKind,
  input: { fileName?: string; text: string; mapping: unknown },
  opts: { dryRun?: boolean } = {},
): Promise<RecordImportResult> {
  const has = {
    multiCurrency: (await listForeignCurrencies(db, companyId)).length > 0,
    inventory: await hasFeature(db, companyId, "inventory"),
  };
  const { mapping, mapped } = readFile(kind, input.text, input.mapping, has);
  if (mapped.rows.length === 0 && mapped.errors.length === 0) {
    throw new LedgerError("VALIDATION", `The file has no ${IMPORT_LABELS[kind].many}.`);
  }
  let result: RecordImportResult = { imported: 0, skipped: 0, errors: [] };

  const save = async (tx: Executor, row: ImportRow, toItem: Awaited<ReturnType<typeof itemReader>>) => {
    const v = row.values;
    if (kind === "customers") await createCustomer(tx, companyId, v as { name: string });
    else if (kind === "suppliers") await createSupplier(tx, companyId, v as { name: string });
    else await createItem(tx, companyId, toItem(v));
  };

  try {
    await runTx(db, async (tx) => {
      // Counted afresh on every attempt: a deadlock runs this again.
      result = { imported: 0, skipped: 0, errors: [...mapped.errors] };
      const toItem = await itemReader(tx, companyId, mapping.decimal);
      const seen = await existingKeys(tx, companyId, kind);
      for (const row of mapped.rows) {
        const keys = [importKey(kind, row.values), ...(kind === "items" ? [importKey(kind, { name: row.values.name })] : [])];
        if (keys.some((k) => seen.has(k))) {
          result.skipped++;
          continue;
        }
        try {
          await save(tx, row, toItem);
          result.imported++;
          for (const k of keys) seen.add(k);
        } catch (err) {
          // A rule said no: report the row and keep reading, so one check lists every problem.
          if (!(err instanceof LedgerError)) throw err;
          result.errors.push({ row: row.row, message: err.message });
        }
      }
      result.errors.sort((a, b) => a.row - b.row);
      if (result.errors.length > 0 || opts.dryRun) throw new DryRun();
      if (result.imported > 0) {
        await writeAudit(tx, {
          companyId,
          entityType: "company",
          entityId: companyId,
          action: `import_${kind}`,
          details: { fileName: (input.fileName ?? "").slice(0, 255), imported: result.imported, skipped: result.skipped },
        });
      }
    });
  } catch (err) {
    if (!(err instanceof DryRun)) throw err;
  }
  if (result.errors.length > 0 && !opts.dryRun) {
    const shown = result.errors.slice(0, 5).map((e) => `Row ${e.row}: ${e.message}`);
    const more = result.errors.length > 5 ? ` (and ${result.errors.length - 5} more)` : "";
    throw new LedgerError("VALIDATION", `Nothing was imported. ${shown.join(" ")}${more}`);
  }
  return result;
}
