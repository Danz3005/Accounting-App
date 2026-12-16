import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { accounts, CASH_FLOW_CATEGORIES, customers, items, suppliers, type AccountType, type CashFlowCategory } from "@/db/schema";
import { parseAmount } from "@/lib/imports/values";
import { createItem, updateItem } from "@/lib/catalog/items";
import { parseCsv } from "@/lib/csv";
import { listForeignCurrencies } from "@/lib/currency/currencies";
import { hasFeature } from "@/lib/features";
import { createCustomer, updateCustomer } from "@/lib/invoicing/customers";
import { ACCOUNT_TYPE_LABELS, createAccount, updateAccount } from "@/lib/ledger/accounts";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { createSupplier, updateSupplier } from "@/lib/purchasing/suppliers";
import { codeMaps, importDocuments } from "./documents";
import {
  IMPORT_LABELS,
  importFields,
  importKey,
  importMappingSchema,
  isDocumentKind,
  mapImportRows,
  MAX_IMPORT_BYTES,
  MAX_IMPORT_ROWS,
  readAccountType,
  type ImportKind,
  type ImportRow,
  type ListKind,
} from "./fields";

// Importing a list from a CSV file. Rows become ordinary records through the
// same functions the forms use (createCustomer, createSupplier, createItem,
// createAccount), so every rule applies. All or nothing: one row that can't
// be saved stops the import. A record that is already there (same name, same
// SKU for an item, same code for an account) is skipped, never changed, so a
// file can be imported again.
//
// Documents (invoices, bills, journal entries, opening documents) come in
// through the same door; how each is saved is in ./documents.
//
// The chart of accounts has two things of its own. Rows may name a parent
// that comes later in the file, so they are saved parents first. And a code
// that is already there as another kind of account (another type, or a
// header against an account you post to) stops the import instead of being
// skipped: balances loaded by code afterwards would land in the wrong place.

export interface RecordImportResult {
  imported: number;
  /** Rows left out because the record already exists, or is in the file twice. */
  skipped: number;
  errors: Array<{ row: number; message: string }>;
  /** Skipped rows worth a look: an account that is here under another name. Nothing is wrong with the file. */
  notes: Array<{ row: number; message: string }>;
}

/** Rolls a dry run back: thrown inside the transaction, caught around it. */
class DryRun extends Error {}

function readFile(kind: ImportKind, text: string, mappingInput: unknown, has: { multiCurrency: boolean; inventory: boolean }) {
  if (typeof text !== "string" || text.trim() === "") throw new LedgerError("VALIDATION", "Choose a CSV file to import.");
  if (Buffer.byteLength(text, "utf8") > MAX_IMPORT_BYTES) {
    throw new LedgerError("VALIDATION", "The file is larger than 1 MB. Split it into smaller files.");
  }
  const fields = importFields(kind, has);
  const parsed = importMappingSchema.safeParse(mappingInput);
  const unmapped = fields.find((f) => f.required && (!parsed.success || (parsed.data.columns[f.key] ?? null) === null));
  if (!parsed.success || unmapped) {
    throw new LedgerError("VALIDATION", `Choose which column holds the ${(unmapped ?? fields[0]).label.toLowerCase()}.`);
  }
  const cells = parseCsv(text);
  if (cells.length > MAX_IMPORT_ROWS + 1) {
    throw new LedgerError("VALIDATION", `The file has more than ${MAX_IMPORT_ROWS} rows. Split it into smaller files.`);
  }
  return { fields, mapping: parsed.data, mapped: mapImportRows(fields, cells, parsed.data) };
}

const YES = /^(y|yes|true|1|x)$/i;
const NO = /^(n|no|false|0)$/i;

/** A yes / no column; blank is the fallback. */
function readYesNo(text: string | undefined, label: string, blank: boolean): boolean {
  if (!text) return blank;
  if (YES.test(text)) return true;
  if (NO.test(text)) return false;
  throw new LedgerError("VALIDATION", `${label} "${text}" must be yes or no.`);
}

/** Turns the item rows' text (tax code, account code, yes / no, prices) into what createItem takes. */
async function itemReader(db: Executor, companyId: number, decimal: "." | ",") {
  const { taxCodes, accountIds } = await codeMaps(db, companyId);
  const number = (text: string, what: string) => {
    if (!text) return null;
    try {
      // Reads 1,234.50 and $12 the way a statement amount is read; a percent sign is fine on a rate.
      return parseAmount(text.replace(/%$/, ""), decimal);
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
    const trackStock = readYesNo(v.trackStock, "Track stock", false);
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

interface KnownAccount {
  id: number;
  code: string;
  name: string;
  type: AccountType;
  isPostable: boolean;
  /** Created by this import (the same code twice in a file is the same row twice). */
  fromFile: boolean;
}

/** The company's accounts by code, lower case: the database compares codes without regard to case. */
async function accountsByCode(db: Executor, companyId: number): Promise<Map<string, KnownAccount>> {
  const rows = await db
    .select({ id: accounts.id, code: accounts.code, name: accounts.name, type: accounts.type, isPostable: accounts.isPostable })
    .from(accounts)
    .where(eq(accounts.companyId, companyId));
  return new Map(rows.map((r) => [r.code.toLowerCase(), { ...r, fromFile: false }]));
}

/** Turns an account row's text into what createAccount takes (the parent stays a code until it is looked up). */
function readAccountRow(v: Record<string, string>) {
  const type = readAccountType(v.type);
  if (!type) {
    throw new LedgerError("VALIDATION", `The type "${v.type}" is not one of Asset, Liability, Equity, Income or Expense.`);
  }
  const isPostable = !readYesNo(v.header, "Header", false);
  let cashFlowCategory: CashFlowCategory | undefined;
  if (v.cashFlow) {
    cashFlowCategory = CASH_FLOW_CATEGORIES.find((c) => v.cashFlow.toLowerCase().startsWith(c));
    if (!cashFlowCategory) {
      throw new LedgerError("VALIDATION", `Cash flow "${v.cashFlow}" must be Operating, Investing or Financing.`);
    }
  }
  const isActive = readYesNo(v.active, "Active", true);
  return { code: v.code, name: v.name, type, isPostable, parentCode: v.parentCode ?? "", cashFlowCategory, description: v.description || null, isActive };
}

/**
 * Account rows with every parent before its children, otherwise in the
 * file's order. Rows whose parent codes go round in a circle are errors.
 */
function parentsFirst(rows: ImportRow[]): { rows: ImportRow[]; errors: Array<{ row: number; message: string }> } {
  const code = (text: string | undefined) => (text ?? "").trim().toLowerCase();
  const byCode = new Map<string, ImportRow>();
  for (const r of rows) if (!byCode.has(code(r.values.code))) byCode.set(code(r.values.code), r);
  const state = new Map<ImportRow, "placing" | "placed" | "left out">();
  const ordered: ImportRow[] = [];
  const errors: Array<{ row: number; message: string }> = [];
  const place = (r: ImportRow): "placing" | "placed" | "left out" => {
    const seen = state.get(r);
    if (seen) return seen;
    state.set(r, "placing");
    const parent = byCode.get(code(r.values.parentCode));
    let result: "placed" | "left out" = "placed";
    if (parent) {
      // A row that names itself, or a parent still being placed, closes a circle.
      const above = parent === r ? "placing" : place(parent);
      if (above === "placing") {
        errors.push({ row: r.row, message: `Account ${r.values.code} is under ${r.values.parentCode}, which is under it in turn. Check the parent codes.` });
        result = "left out";
      } else if (above === "left out") {
        errors.push({ row: r.row, message: `Its parent ${r.values.parentCode} can't be imported (see row ${parent.row}).` });
        result = "left out";
      }
    }
    state.set(r, result);
    if (result === "placed") ordered.push(r);
    return result;
  };
  for (const r of rows) place(r);
  return { rows: ordered, errors };
}

async function existingKeys(db: Executor, companyId: number, kind: Exclude<ListKind, "accounts">): Promise<Set<string>> {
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
 * Imports a CSV file of a list or of documents. With `dryRun` it does
 * everything and rolls back, so the check reports exactly what the import
 * would do (including the rules only the database knows). For documents
 * `imported` and `skipped` count documents, not rows.
 */
export async function importRecords(
  db: Executor,
  companyId: number,
  kind: ImportKind,
  /** openingDate: the date the two opening imports post on. */
  input: { fileName?: string; text: string; mapping: unknown; openingDate?: string | null },
  opts: { dryRun?: boolean } = {},
): Promise<RecordImportResult> {
  const has = {
    multiCurrency: (await listForeignCurrencies(db, companyId)).length > 0,
    inventory: await hasFeature(db, companyId, "inventory"),
  };
  const { fields, mapping, mapped } = readFile(kind, input.text, input.mapping, has);
  if (mapped.rows.length === 0 && mapped.errors.length === 0) {
    throw new LedgerError("VALIDATION", `The file has no ${IMPORT_LABELS[kind].many}.`);
  }
  let result: RecordImportResult = { imported: 0, skipped: 0, errors: [], notes: [] };

  /**
   * One account row: skipped when the code is already there (a note if under
   * another name), refused when it is there as another kind of account,
   * otherwise created under its parent. Returns whether it was created.
   */
  const saveAccount = async (
    tx: Executor,
    row: ImportRow,
    known: Map<string, KnownAccount>,
    failed: Map<string, number>,
    /** Accounts created here that the file marks inactive: made inactive once every row is in. */
    inactive: number[],
  ) => {
    const a = readAccountRow(row.values);
    const key = a.code.toLowerCase();
    const there = known.get(key);
    if (there?.fromFile) return false;
    if (there) {
      const here = `${there.code} ${there.name}`;
      if (there.type !== a.type) {
        throw new LedgerError(
          "VALIDATION",
          `${here} is already here as ${ACCOUNT_TYPE_LABELS[there.type]}; the file has ${a.code} as ${ACCOUNT_TYPE_LABELS[a.type]}. Give it another code in the file.`,
        );
      }
      if (there.isPostable !== a.isPostable) {
        throw new LedgerError(
          "VALIDATION",
          there.isPostable
            ? `${here} is already here as an account you post to; the file has it as a header. Give it another code in the file.`
            : `${here} is already here as a header; the file has it as an account you post to. Give it another code in the file.`,
        );
      }
      if (there.name.trim().toLowerCase() !== a.name.toLowerCase()) {
        result.notes.push({ row: row.row, message: `${there.code} is "${there.name}" here and "${a.name}" in the file. It is left as it is.` });
      }
      return false;
    }
    let parentId: number | null = null;
    if (a.parentCode) {
      const parent = known.get(a.parentCode.toLowerCase());
      if (!parent) {
        const failedRow = failed.get(a.parentCode.toLowerCase());
        throw new LedgerError(
          "VALIDATION",
          failedRow
            ? `Its parent ${a.parentCode} can't be imported (see row ${failedRow}).`
            : `There is no account with the code "${a.parentCode}" to put it under.`,
        );
      }
      parentId = parent.id;
    }
    try {
      const created = await createAccount(tx, companyId, {
        code: a.code,
        name: a.name,
        type: a.type,
        isPostable: a.isPostable,
        parentId,
        cashFlowCategory: a.cashFlowCategory,
        description: a.description,
      });
      known.set(key, { id: created.id, code: created.code, name: created.name, type: created.type, isPostable: created.isPostable, fromFile: true });
      if (!a.isActive) inactive.push(created.id);
      return true;
    } catch (err) {
      // The form shows these next to its fields; here they belong to the row.
      if (err instanceof z.ZodError) throw new LedgerError("VALIDATION", err.issues[0]?.message ?? "This account can't be saved.");
      throw err;
    }
  };

  /**
   * One list row, created by its form's function. An inactive row is then
   * made inactive by its edit form's function, as a person would.
   */
  const save = async (tx: Executor, list: ListKind, row: ImportRow, toItem: Awaited<ReturnType<typeof itemReader>>) => {
    const v = row.values;
    const active = readYesNo(v.active, "Active", true);
    if (list === "customers") {
      const c = await createCustomer(tx, companyId, v as { name: string });
      if (!active) await updateCustomer(tx, companyId, c.id, { ...(v as { name: string }), isActive: false });
    } else if (list === "suppliers") {
      const s = await createSupplier(tx, companyId, v as { name: string });
      if (!active) await updateSupplier(tx, companyId, s.id, { ...(v as { name: string }), isActive: false });
    } else {
      const item = await createItem(tx, companyId, toItem(v));
      if (!active) await updateItem(tx, companyId, item.id, { ...toItem(v), isActive: false });
    }
  };

  try {
    await runTx(db, async (tx) => {
      // Counted afresh on every attempt: a deadlock runs this again.
      result = { imported: 0, skipped: 0, errors: [...mapped.errors], notes: [] };
      if (isDocumentKind(kind)) {
        await importDocuments(tx, companyId, kind, fields, mapped.rows, mapping, { openingDate: input.openingDate }, result);
      } else if (kind === "accounts") {
        const known = await accountsByCode(tx, companyId);
        // Codes whose row could not be saved, so their children say why they can't be either.
        const failed = new Map<string, number>();
        const ordered = parentsFirst(mapped.rows);
        result.errors.push(...ordered.errors);
        const inactive: number[] = [];
        for (const row of ordered.rows) {
          try {
            if (await saveAccount(tx, row, known, failed, inactive)) result.imported++;
            else result.skipped++;
          } catch (err) {
            if (!(err instanceof LedgerError)) throw err;
            result.errors.push({ row: row.row, message: err.message });
            failed.set(importKey(kind, row.values).slice("code:".length), row.row);
          }
        }
        // Only accounts this import created: one already here keeps its own active flag, as it keeps everything else.
        for (const id of inactive) await updateAccount(tx, companyId, id, { isActive: false });
      } else {
        const toItem = await itemReader(tx, companyId, mapping.decimal);
        const seen = await existingKeys(tx, companyId, kind);
        for (const row of mapped.rows) {
          const keys = [importKey(kind, row.values), ...(kind === "items" ? [importKey(kind, { name: row.values.name })] : [])];
          if (keys.some((k) => seen.has(k))) {
            result.skipped++;
            continue;
          }
          try {
            await save(tx, kind, row, toItem);
            result.imported++;
            for (const k of keys) seen.add(k);
          } catch (err) {
            // A rule said no: report the row and keep reading, so one check lists every problem.
            if (!(err instanceof LedgerError)) throw err;
            result.errors.push({ row: row.row, message: err.message });
          }
        }
      }
      result.errors.sort((a, b) => a.row - b.row);
      result.notes.sort((a, b) => a.row - b.row);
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
