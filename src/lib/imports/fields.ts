import { z } from "zod";
import { unguardCell } from "@/lib/csv";
import { DATE_FORMATS, parseDate, type DateFormat } from "@/lib/imports/values";

// CSV imports of lists (customers, suppliers, products & services, the chart
// of accounts) and of documents (invoices, bills, journal entries, and the
// unpaid invoices and bills brought over as opening documents): which fields
// a file can carry and how its columns map to them. Pure (no database, no
// Node APIs): the import page previews a file in the browser with the same
// code the server imports it with.

export const IMPORT_KINDS = [
  "customers",
  "suppliers",
  "items",
  "accounts",
  "invoices",
  "bills",
  "journal",
  "opening-customers",
  "opening-suppliers",
] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** Imports that make documents. The first three have one row per line and only ever make drafts. */
export const DOCUMENT_KINDS = ["invoices", "bills", "journal", "opening-customers", "opening-suppliers"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];
export type LineKind = "invoices" | "bills" | "journal";
export type OpeningImportKind = "opening-customers" | "opening-suppliers";
export type ListKind = Exclude<ImportKind, DocumentKind>;

export function isDocumentKind(kind: ImportKind): kind is DocumentKind {
  return (DOCUMENT_KINDS as readonly string[]).includes(kind);
}
/** One row per line: rows that share a number are one document. */
export function isLineKind(kind: ImportKind): kind is LineKind {
  return kind === "invoices" || kind === "bills" || kind === "journal";
}
export function isOpeningKind(kind: ImportKind): kind is OpeningImportKind {
  return kind === "opening-customers" || kind === "opening-suppliers";
}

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
  /**
   * Belongs to the document, not the line (the customer, the dates): needed
   * once per document, so it may be blank on the document's later rows.
   */
  once?: boolean;
  /** Holds dates, read in the mapping's date format. */
  date?: boolean;
}

const contact: ImportField[] = [
  { key: "email", label: "Email", hint: /e-?mail/i },
  { key: "phone", label: "Phone", hint: /phone|tel|mobile/i },
  { key: "address", label: "Address", hint: /address/i, multiline: true },
  { key: "taxId", label: "Tax ID", hint: /tax\s*(id|no|num)|vat\s*(id|no|num)|^(tin|ein|abn|gstin)$/i },
];
/** The export's Active column: an inactive record comes back inactive. */
const active: ImportField = { key: "active", label: "Active", hint: /^(is\s*)?active$/i, help: "yes or no. Blank means yes." };
const currency: ImportField = {
  key: "currency",
  label: "Currency",
  hint: /currency/i,
  help: "A 3-letter code. Blank means the company's own currency.",
  needs: "multiCurrency",
};

const NUMBER = String.raw`\.?\s*(number|no\.?|num\.?|#|id)`;
const taxFields: ImportField[] = [
  { key: "taxCode", label: "Tax code", hint: /tax\s*code|vat\s*code|^tax$/i, help: "The code of one of your tax codes, for example VAT20." },
  { key: "taxRate", label: "Tax %", hint: /tax\s*(%|rate|percent)|vat\s*(%|rate)/i, help: "Used when the row has no tax code." },
];
const documentEnd: ImportField[] = [
  { key: "notes", label: "Notes", hint: /^notes?$|comment/i, once: true },
  {
    key: "exchangeRate",
    label: "Exchange rate",
    hint: /exchange|fx\s*rate|^rate$/i,
    help: "For a customer or supplier in a foreign currency. Blank takes the rate table's.",
    needs: "multiCurrency",
    once: true,
  },
];
const openingFields = (party: "Customer" | "Supplier", partyHint: RegExp, numberHint: RegExp): ImportField[] => [
  { key: "party", label: party, required: true, hint: partyHint },
  { key: "number", label: "Number", required: true, hint: numberHint, help: "Its number in your old system. A second import skips the numbers already here." },
  {
    key: "amount",
    label: "Amount",
    required: true,
    // "Due" alone means the amount due; aged lists also have "Due date" and "Days past due".
    hint: /balance|outstanding|amount|^open|^(total\s+)?due$/i,
    help: "What is still open, tax included. A negative amount is unused credit.",
  },
  { key: "dueDate", label: "Due date", hint: /due/i, date: true, help: "The original due date. Blank means the opening date." },
  { key: "notes", label: "Notes", hint: /^notes?$|comment/i },
  {
    key: "exchangeRate",
    label: "Exchange rate",
    hint: /exchange|fx\s*rate|^rate$/i,
    help: "The rate your old system closed at. Blank takes the rate table's.",
    needs: "multiCurrency",
  },
];

export const IMPORT_FIELDS: Record<ImportKind, ImportField[]> = {
  customers: [
    { key: "name", label: "Name", required: true, hint: /^(customer|client|company)?\s*name$|^customer$|^client$|^company$/i },
    ...contact,
    active,
    currency,
  ],
  suppliers: [
    { key: "name", label: "Name", required: true, hint: /^(supplier|vendor|company)?\s*name$|^supplier$|^vendor$|^company$/i },
    ...contact,
    { key: "paymentTermsDays", label: "Payment terms (days)", hint: /terms|days/i, help: "Days until a bill is due. Blank means 30." },
    active,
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
    active,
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
    { ...active, help: "yes or no. Blank means yes. An account that is here already keeps its own." },
  ],
  invoices: [
    {
      key: "number",
      label: "Invoice number",
      required: true,
      hint: new RegExp(`^(invoice|inv|document|doc)${NUMBER}$|^invoice$|^number$`, "i"),
      help: "Rows with the same number are one invoice. It is kept as the invoice's reference.",
    },
    { key: "customer", label: "Customer", required: true, hint: /^(customer|client|contact)(\s*name)?$/i, once: true },
    { key: "issueDate", label: "Issue date", required: true, hint: /^(issue|invoice)?\s*date$/i, once: true, date: true },
    { key: "dueDate", label: "Due date", hint: /due/i, once: true, date: true, help: "Blank means the issue date." },
    {
      key: "item",
      label: "Item",
      hint: /^(item|product|service|sku)(\s*(code|name))?$/i,
      help: "The SKU or name of a product or service. It fills in what the row leaves blank.",
    },
    { key: "description", label: "Description", hint: /desc|details/i },
    { key: "quantity", label: "Quantity", hint: /^(qty|quantity|units)$/i, help: "Blank means 1." },
    { key: "unitPrice", label: "Unit price", hint: /price|unit\s*(amount|cost)|^amount$/i },
    ...taxFields,
    { key: "revenueAccount", label: "Revenue account", hint: /account/i, help: "The code of an income account, for example 4000." },
    {
      key: "reference",
      label: "Reference",
      hint: /^(reference|ref\.?)$/i,
      once: true,
      help: "Kept as the invoice's reference. Blank takes the invoice number.",
    },
    ...documentEnd,
  ],
  bills: [
    {
      key: "number",
      label: "Supplier invoice",
      required: true,
      hint: new RegExp(`^(supplier|vendor)?\\s*(invoice|inv|bill|document|doc)(${NUMBER})?$|^reference$|^number$`, "i"),
      help: "The supplier's invoice number. Rows with the same supplier and number are one bill.",
    },
    { key: "supplier", label: "Supplier", required: true, hint: /^(supplier|vendor|contact)(\s*name)?$/i, once: true },
    { key: "billDate", label: "Bill date", required: true, hint: /^(bill|invoice)?\s*date$/i, once: true, date: true },
    { key: "dueDate", label: "Due date", hint: /due/i, once: true, date: true, help: "Blank means the bill date plus the supplier's payment terms." },
    { key: "description", label: "Description", required: true, hint: /desc|details/i },
    { key: "quantity", label: "Quantity", hint: /^(qty|quantity|units)$/i, help: "Blank means 1." },
    { key: "unitPrice", label: "Unit price", required: true, hint: /price|unit\s*(amount|cost)|^amount$|^cost$/i },
    { key: "account", label: "Account", required: true, hint: /account|^gl|^code$/i, help: "The code of an expense or asset account, for example 6100." },
    ...taxFields,
    ...documentEnd,
  ],
  journal: [
    {
      key: "number",
      label: "Entry",
      required: true,
      hint: new RegExp(`^(entry|journal)(${NUMBER})?$|^reference$|^ref\\.?$`, "i"),
      help: "Rows with the same entry number are one journal entry. It is kept as the entry's reference.",
    },
    { key: "date", label: "Date", required: true, hint: /^(entry|journal|posting)?\s*date$/i, once: true, date: true },
    { key: "description", label: "Description", required: true, hint: /^desc|narration|^details$/i, once: true },
    {
      key: "reference",
      label: "Reference",
      hint: /^(reference|ref\.?)$/i,
      once: true,
      help: "Kept as the entry's reference. Blank takes the entry number.",
    },
    {
      key: "accountCode",
      label: "Account code",
      required: true,
      hint: /^(account|acct|accnt|a\/c|gl)\.?\s*(code|number|no\.?|num\.?|#)$|^code$|^account$/i,
      help: "The code of the account the line posts to.",
    },
    { key: "debit", label: "Debit", hint: /^debit|^dr$/i },
    { key: "credit", label: "Credit", hint: /^credit|^cr$/i },
    { key: "memo", label: "Memo", hint: /memo|line\s*desc|^notes?$/i },
    {
      key: "foreignAmount",
      label: "Amount in currency",
      hint: /in currency|foreign/i,
      help: "Only for a line on a bank account kept in a foreign currency.",
      needs: "multiCurrency",
    },
  ],
  "opening-customers": openingFields(
    "Customer",
    /^(customer|client|contact)(\s*name)?$/i,
    new RegExp(`^(invoice|inv|document|doc|credit\\s*note)?${NUMBER}$|^invoice$|^reference$|^ref\\.?$`, "i"),
  ),
  "opening-suppliers": openingFields(
    "Supplier",
    /^(supplier|vendor|contact)(\s*name)?$/i,
    new RegExp(`^(supplier|vendor)?\\s*(invoice|inv|bill|document|doc)?${NUMBER}$|^invoice$|^bill$|^reference$|^ref\\.?$`, "i"),
  ),
};

export interface ImportLabels {
  title: string;
  one: string;
  many: string;
  /** The list the import ends on. */
  href: string;
  /** The import only makes drafts: nothing is issued or posted. */
  draft?: boolean;
}

export const IMPORT_LABELS: Record<ImportKind, ImportLabels> = {
  customers: { title: "Customers", one: "customer", many: "customers", href: "/customers" },
  suppliers: { title: "Suppliers", one: "supplier", many: "suppliers", href: "/suppliers" },
  items: { title: "Products & Services", one: "item", many: "items", href: "/items" },
  accounts: { title: "Chart of accounts", one: "account", many: "accounts", href: "/accounts" },
  invoices: { title: "Invoices", one: "invoice", many: "invoices", href: "/invoices", draft: true },
  bills: { title: "Bills", one: "bill", many: "bills", href: "/bills", draft: true },
  journal: { title: "Journal entries", one: "journal entry", many: "journal entries", href: "/journal", draft: true },
  "opening-customers": { title: "What customers owe", one: "opening document", many: "opening documents", href: "/settings/opening-balances" },
  "opening-suppliers": { title: "What you owe suppliers", one: "opening document", many: "opening documents", href: "/settings/opening-balances" },
};

/** Where an import ends: its list, showing the drafts when it only made drafts. */
export function importedHref(kind: ImportKind, result: { imported: number; skipped: number }): string {
  const { href, draft } = IMPORT_LABELS[kind];
  return `${href}?${draft ? "status=draft&" : ""}imported=${result.imported}&skipped=${result.skipped}`;
}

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
  /** How dates are written (documents only). */
  dateFormat: z.enum(DATE_FORMATS).default("ymd"),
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
    } else if (fields.some((f) => f.key === "name")) {
      // The first column is the name: the one thing every file has.
      columns.name = 0;
    }
  }
  return { hasHeader, decimal: ".", dateFormat: guessDateFormat(fields, cells, { hasHeader, columns }), columns };
}

/** The date format most of the file's dates fit, from the first rows of its date columns. */
export function guessDateFormat(
  fields: ImportField[],
  cells: string[][],
  mapping: { hasHeader: boolean; columns: Record<string, number | null> },
): DateFormat {
  const dateColumns = fields.filter((f) => f.date).map((f) => mapping.columns[f.key]).filter((i): i is number => typeof i === "number");
  const sample = cells
    .slice(mapping.hasHeader ? 1 : 0, 50)
    .flatMap((r) => dateColumns.map((i) => (r[i] ?? "").trim()))
    .filter(Boolean);
  const fits = (f: DateFormat) => sample.filter((text) => parseDate(text, f)).length;
  // Year first wins a tie, then day first: 03/04/2026 can't be told apart, and most of the world writes the day first.
  const order: DateFormat[] = ["ymd", "dmy", "mdy", "dmony"];
  return [...order].sort((a, b) => fits(b) - fits(a))[0];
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
      // The app's own export guards text that starts like a formula ('+60...): it comes back as written.
      const text = i === null || i === undefined ? "" : unguardCell((r[i] ?? "").trim());
      values[f.key] = f.multiline ? text.replace(/\r\n?/g, "\n").trim() : text.replace(/\s+/g, " ").trim();
    }
    // A document's own fields may be blank after its first row: the grouping checks those.
    const missing = fields.find((f) => f.required && !f.once && !values[f.key]);
    if (missing) {
      out.errors.push({ row, message: `The ${missing.label.toLowerCase()} is missing.` });
      return;
    }
    out.rows.push({ row, values });
  });
  return out;
}

export interface ImportDocument {
  /** The file line of the document's first row. */
  row: number;
  number: string;
  /** The document's own fields (customer, dates, notes): the first value given on any of its rows. */
  header: Record<string, string>;
  /** Every row of the document, in the file's order. */
  lines: ImportRow[];
}

/**
 * Puts the rows of a file with one row per line into documents. Rows with the
 * same number are one document (for bills, the same supplier and number: two
 * suppliers may use the same invoice number). A document's own fields are
 * taken from the first row that gives them; a later row that says otherwise
 * is an error, and so is a document that never gives a needed one. Documents
 * with an error are left out.
 */
export function groupImportRows(
  kind: LineKind,
  fields: ImportField[],
  rows: ImportRow[],
): { documents: ImportDocument[]; errors: Array<{ row: number; message: string }> } {
  const one = IMPORT_LABELS[kind].one;
  const once = fields.filter((f) => f.once);
  const errors: Array<{ row: number; message: string }> = [];
  const byKey = new Map<string, ImportDocument>();
  const latest = new Map<string, ImportDocument>();
  const bad = new Set<ImportDocument>();
  const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
  for (const r of rows) {
    const number = r.values.number.toLowerCase();
    const supplier = kind === "bills" ? (r.values.supplier ?? "").toLowerCase() : "";
    // A bill row without a supplier belongs to the bill with that number above it.
    let doc = kind === "bills" && !supplier ? latest.get(number) : byKey.get(`${number}\n${supplier}`);
    if (!doc) {
      doc = { row: r.row, number: r.values.number, header: {}, lines: [] };
      byKey.set(`${number}\n${supplier}`, doc);
    }
    latest.set(number, doc);
    doc.lines.push(r);
    for (const f of once) {
      const value = r.values[f.key] ?? "";
      if (!value) continue;
      const first = doc.header[f.key];
      if (first === undefined) doc.header[f.key] = value;
      else if (!same(first, value)) {
        bad.add(doc);
        errors.push({
          row: r.row,
          message: `${f.label} "${value}" is not the "${first}" that row ${doc.row} gives for ${one} ${doc.number}. Rows with the same number are one ${one}.`,
        });
      }
    }
  }
  const documents: ImportDocument[] = [];
  for (const doc of new Set(byKey.values())) {
    const missing = once.find((f) => f.required && !doc.header[f.key]);
    if (missing) {
      errors.push({ row: doc.row, message: `The ${missing.label.toLowerCase()} is missing.` });
      continue;
    }
    if (bad.has(doc)) continue;
    for (const f of once) doc.header[f.key] ??= "";
    documents.push(doc);
  }
  errors.sort((a, b) => a.row - b.row);
  return { documents, errors };
}

/** The key two rows share when they are the same record: an account's code, the SKU of an item that has one, otherwise the name. */
export function importKey(kind: ListKind, values: { name?: string | null; sku?: string | null; code?: string | null }): string {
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
  const what = `${names.draft ? "draft " : ""}${imported === 1 ? names.one : names.many}`;
  return `Imported ${imported} ${what}.${already}${names.draft ? " Nothing is posted until you check and post them." : ""}`;
}
