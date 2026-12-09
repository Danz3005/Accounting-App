import { z } from "zod";

// CSV imports of lists (customers, suppliers, products & services, the chart
// of accounts): which fields a file can carry and how its columns map to them. Pure (no database,
// no Node APIs): the import page previews a file in the browser with the same
// code the server imports it with.

export const IMPORT_KINDS = ["customers", "suppliers", "items", "accounts"] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

export const MAX_IMPORT_BYTES = 1_000_000;
export const MAX_IMPORT_ROWS = 2_000;

export interface ImportField {
  key: string;
  label: string;
  required?: boolean;
  /** Column names that mean this field, for the first guess. */
  hint: RegExp;
  /** What to put in the column, when it isn't obvious. */
  help?: string;
  /** Only offered when the company uses it. */
  needs?: "multiCurrency" | "inventory";
  /** Line breaks are kept (addresses). */
  multiline?: boolean;
}

const contact: ImportField[] = [
  { key: "email", label: "Email", hint: /e-?mail/i },
  { key: "phone", label: "Phone", hint: /phone|tel|mobile/i },
  { key: "address", label: "Address", hint: /address/i, multiline: true },
  { key: "taxId", label: "Tax ID", hint: /tax\s*(id|no|num)|vat\s*(id|no|num)|^(tin|ein|abn|gstin)$/i },
];
const currency: ImportField = {
  key: "currency",
  label: "Currency",
  hint: /currency/i,
  help: "A 3-letter code. Blank means the company's own currency.",
  needs: "multiCurrency",
};

export const IMPORT_FIELDS: Record<ImportKind, ImportField[]> = {
  customers: [
    { key: "name", label: "Name", required: true, hint: /^(customer|client|company)?\s*name$|^customer$|^client$|^company$/i },
    ...contact,
    currency,
  ],
  suppliers: [
    { key: "name", label: "Name", required: true, hint: /^(supplier|vendor|company)?\s*name$|^supplier$|^vendor$|^company$/i },
    ...contact,
    { key: "paymentTermsDays", label: "Payment terms (days)", hint: /terms|days/i, help: "Days until a bill is due. Blank means 30." },
    currency,
  ],
  items: [
    { key: "sku", label: "SKU", hint: /sku|^(item|product)?\s*code$|part\s*(no|num)/i },
    { key: "name", label: "Name", required: true, hint: /^(item|product|service)?\s*name$|^item$|^product$|^service$/i },
    { key: "description", label: "Description", hint: /desc/i },
    { key: "salePrice", label: "Sale price", hint: /price/i },
    { key: "unit", label: "Unit", hint: /^unit$|uom|unit of/i, help: "For example each, hour, kg. Blank means each." },
    { key: "taxCode", label: "Tax code", hint: /tax\s*code|vat\s*code|^tax$/i, help: "The code of one of your tax codes, for example VAT20." },
    { key: "taxRate", label: "Tax %", hint: /tax\s*(%|rate|percent)|vat\s*(%|rate)/i, help: "Used when the row has no tax code." },
    {
      key: "revenueAccount",
      label: "Revenue account",
      hint: /account/i,
      help: "The code of an income account, for example 4000.",
    },
    { key: "trackStock", label: "Track stock", hint: /track|stocked|inventory/i, help: "yes or no.", needs: "inventory" },
    { key: "reorderLevel", label: "Reorder level", hint: /reorder/i, needs: "inventory" },
  ],
  accounts: [
    { key: "code", label: "Code", required: true, hint: /^(account|acct|accnt|a\/c|gl)?\.?\s*(code|number|no\.?|num\.?|#)$/i },
    { key: "name", label: "Name", required: true, hint: /^(account\s*)?name$|^account$/i },
    {
      key: "type",
      label: "Type",
      required: true,
      hint: /^(account\s*)?type$/i,
      help: "Asset, Liability, Equity, Income or Expense. Type names from other systems (Revenue, Fixed Asset, Cost of Goods Sold...) are understood.",
    },
    {
      key: "parentCode",
      label: "Parent code",
      hint: /parent|sub-?account of/i,
      help: "The code of the header account it sits under, already here or in the file.",
    },
    { key: "header", label: "Header", hint: /header|heading/i, help: "yes for an account that only groups others. Blank means no." },
    {
      key: "cashFlow",
      label: "Cash flow",
      hint: /cash\s*flow/i,
      help: "Operating, Investing or Financing. Blank is chosen from the type and name.",
    },
    { key: "description", label: "Description", hint: /desc|notes?$/i },
  ],
};

export const IMPORT_LABELS: Record<ImportKind, { title: string; one: string; many: string; href: string }> = {
  customers: { title: "Customers", one: "customer", many: "customers", href: "/customers" },
  suppliers: { title: "Suppliers", one: "supplier", many: "suppliers", href: "/suppliers" },
  items: { title: "Products & Services", one: "item", many: "items", href: "/items" },
  accounts: { title: "Chart of accounts", one: "account", many: "accounts", href: "/accounts" },
};

export type ImportAccountType = "asset" | "liability" | "equity" | "income" | "expense";

/**
 * Reads an account type as it is written here or in another system
 * ("Revenue", "Fixed Asset", "Accounts Payable", "Cost of Goods Sold").
 * Null when it can't be placed. The order matters: "Accounts Payable" is a
 * liability before it is an account, "Cost of Sales" an expense before a sale.
 */
export function readAccountType(text: string): ImportAccountType | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (/liabilit|payable|credit card|loan|borrowing|mortgage|deferred (income|revenue)|unearned/.test(t)) return "liability";
  if (/equity|capital|retained|reserve/.test(t)) return "equity";
  if (/cost of|expense|overhead|depreciation|amorti[sz]ation|direct cost/.test(t)) return "expense";
  if (/income|revenue|sales|turnover/.test(t)) return "income";
  if (/asset|bank|cash|receivable|inventory|stock|prepayment|prepaid/.test(t)) return "asset";
  return null;
}

export function isImportKind(value: unknown): value is ImportKind {
  return (IMPORT_KINDS as readonly unknown[]).includes(value);
}

/** The fields a company can import: currency and stock fields only when it uses them. */
export function importFields(kind: ImportKind, has: { multiCurrency: boolean; inventory: boolean }): ImportField[] {
  return IMPORT_FIELDS[kind].filter((f) => !f.needs || has[f.needs]);
}

const column = z.number().int().min(0).max(199);

export const importMappingSchema = z.object({
  hasHeader: z.boolean(),
  /** How prices are written: 1,234.56 or 1.234,56. */
  decimal: z.enum([".", ","]),
  /** Field key → column, or null when the file doesn't have it. */
  columns: z.record(z.string(), column.nullable()),
});
export type ImportMapping = z.infer<typeof importMappingSchema>;

/** A first guess from the header names, for the user to correct. Each column is used once. */
export function guessImportMapping(fields: ImportField[], cells: string[][]): ImportMapping {
  // Some systems mark the columns they need with a star ("*Code").
  const first = (cells[0] ?? []).map((c) => c.trim().replace(/^\*+\s*/, ""));
  // A header row names its columns: no cell looks like an email address or a number.
  const hasHeader = first.length > 0 && first.some((c) => fields.some((f) => f.hint.test(c))) && !first.some((c) => /@|^\d+([.,]\d+)?$/.test(c));
  const taken = new Set<number>();
  const columns: Record<string, number | null> = {};
  for (const f of fields) {
    const i = hasHeader ? first.findIndex((c, index) => !taken.has(index) && f.hint.test(c)) : -1;
    columns[f.key] = i < 0 ? null : i;
    if (i >= 0) taken.add(i);
  }
  if (!hasHeader) {
    if (fields.some((f) => f.key === "code")) {
      // A chart without column names usually reads code, name, type.
      columns.code = 0;
      columns.name = first.length > 1 ? 1 : null;
      const type = first.findIndex((c, index) => index > 1 && readAccountType(c) !== null);
      columns.type = type < 0 ? null : type;
    } else {
      // The first column is the name: the one thing every file has.
      columns.name = 0;
    }
  }
  return { hasHeader, decimal: ".", columns };
}

export interface ImportRow {
  /** Line number in the file, starting at 1. */
  row: number;
  values: Record<string, string>;
}

export interface MappedImport {
  rows: ImportRow[];
  errors: Array<{ row: number; message: string }>;
}

/** Applies a mapping to parsed CSV rows: text only, nothing is looked up or converted here. */
export function mapImportRows(fields: ImportField[], cells: string[][], mapping: ImportMapping): MappedImport {
  const out: MappedImport = { rows: [], errors: [] };
  cells.forEach((r, index) => {
    if (mapping.hasHeader && index === 0) return;
    if (r.every((c) => c.trim() === "")) return;
    const row = index + 1;
    const values: Record<string, string> = {};
    for (const f of fields) {
      const i = mapping.columns[f.key];
      const text = i === null || i === undefined ? "" : (r[i] ?? "");
      values[f.key] = f.multiline ? text.replace(/\r\n?/g, "\n").trim() : text.replace(/\s+/g, " ").trim();
    }
    const missing = fields.find((f) => f.required && !values[f.key]);
    if (missing) {
      out.errors.push({ row, message: `The ${missing.label.toLowerCase()} is missing.` });
      return;
    }
    out.rows.push({ row, values });
  });
  return out;
}

/** The key two rows share when they are the same record: an account's code, the SKU of an item that has one, otherwise the name. */
export function importKey(kind: ImportKind, values: { name?: string | null; sku?: string | null; code?: string | null }): string {
  if (kind === "accounts") return `code:${(values.code ?? "").trim().toLowerCase()}`;
  const sku = kind === "items" ? (values.sku ?? "").trim().toLowerCase() : "";
  return sku ? `sku:${sku}` : `name:${(values.name ?? "").trim().toLowerCase()}`;
}

/** Shown on a list page after an import: how many rows were added and skipped. */
export function importedMessage(kind: ImportKind, sp: Record<string, string | string[] | undefined>): string | null {
  const imported = typeof sp.imported === "string" ? Number(sp.imported) : NaN;
  const skipped = typeof sp.skipped === "string" ? Number(sp.skipped) : 0;
  if (!Number.isInteger(imported) || imported < 0) return null;
  const names = IMPORT_LABELS[kind];
  const already = Number.isInteger(skipped) && skipped > 0 ? ` ${skipped} already there ${skipped === 1 ? "was" : "were"} skipped.` : "";
  if (imported === 0) return `Nothing new: every ${names.one} in that file is already here.`;
  return `Imported ${imported} ${imported === 1 ? names.one : names.many}.${already}`;
}
