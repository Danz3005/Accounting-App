import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  char,
  check,
  date,
  datetime,
  decimal,
  foreignKey,
  index,
  int,
  json,
  mysqlEnum,
  mysqlTable,
  primaryKey,
  smallint,
  uniqueIndex,
  varchar,
  type AnyMySqlColumn,
} from "drizzle-orm/mysql-core";

/**
 * Money is always DECIMAL(19,4), read and written as strings.
 * Never convert amounts to JS numbers: use decimal.js (see src/lib/money.ts).
 */
const money = (name: string) =>
  decimal(name, { precision: 19, scale: 4, mode: "string" }).notNull().default("0.0000");

const createdAt = () =>
  datetime("created_at", { mode: "date", fsp: 3 })
    .notNull()
    .default(sql`CURRENT_TIMESTAMP(3)`);

const idRef = (name: string) => bigint(name, { mode: "number", unsigned: true });
const pk = () => idRef("id").autoincrement().primaryKey();

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ENTRY_STATUSES = ["draft", "posted"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const MEMBER_ROLES = ["owner", "member"] as const;
export type MemberRole = (typeof MEMBER_ROLES)[number];

// ---------------------------------------------------------------------------
// Users and sessions
// ---------------------------------------------------------------------------
export const users = mysqlTable("users", {
  id: pk(),
  /** Stored lower-cased and trimmed. */
  email: varchar("email", { length: 254 }).notNull().unique("users_email_uq"),
  name: varchar("name", { length: 200 }).notNull(),
  /** argon2id, PHC string format. Never select this outside the auth module. */
  passwordHash: varchar("password_hash", { length: 255 }).notNull(),
  failedLoginCount: int("failed_login_count", { unsigned: true }).notNull().default(0),
  lockedUntil: datetime("locked_until", { mode: "date", fsp: 3 }),
  lastLoginAt: datetime("last_login_at", { mode: "date", fsp: 3 }),
  createdAt: createdAt(),
});

/**
 * Server-side sessions. The cookie holds a random token; only its SHA-256
 * hash is stored, so a leaked sessions table cannot be replayed.
 */
export const sessions = mysqlTable(
  "sessions",
  {
    id: char("id", { length: 64 }).primaryKey(),
    userId: idRef("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: datetime("expires_at", { mode: "date", fsp: 3 }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

// ---------------------------------------------------------------------------
// Companies. Every ledger row belongs to exactly one company.
// ---------------------------------------------------------------------------
export const companies = mysqlTable("companies", {
  id: pk(),
  name: varchar("name", { length: 200 }).notNull(),
  baseCurrency: char("base_currency", { length: 3 }).notNull().default("USD"),
  /** Next gapless journal number. Locked FOR UPDATE while posting. */
  nextEntryNumber: int("next_entry_number", { unsigned: true }).notNull().default(1),
  /** Next gapless invoice number, assigned when an invoice is issued. */
  nextInvoiceNumber: int("next_invoice_number", { unsigned: true }).notNull().default(1),
  /** Invoice settings: where issued invoices post the receivable and the sales tax. */
  receivableAccountId: idRef("receivable_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  salesTaxAccountId: idRef("sales_tax_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  createdAt: createdAt(),
});

/** Who can access which company's books. */
export const companyMembers = mysqlTable(
  "company_members",
  {
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    userId: idRef("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    role: mysqlEnum("role", MEMBER_ROLES).notNull().default("member"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.userId] }), index("company_members_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------------------
// Chart of accounts
// ---------------------------------------------------------------------------
export const accounts = mysqlTable(
  "accounts",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    code: varchar("code", { length: 20 }).notNull(),
    name: varchar("name", { length: 200 }).notNull(),
    type: mysqlEnum("type", ACCOUNT_TYPES).notNull(),
    parentId: idRef("parent_id"),
    /** Header (summary) accounts group others and cannot receive postings. */
    isPostable: boolean("is_postable").notNull().default(true),
    isActive: boolean("is_active").notNull().default(true),
    description: varchar("description", { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("accounts_company_code_uq").on(t.companyId, t.code),
    index("accounts_company_type_idx").on(t.companyId, t.type),
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id], name: "accounts_parent_fk" }).onDelete(
      "restrict",
    ),
  ],
);

// ---------------------------------------------------------------------------
// Fiscal periods. Postings are only allowed into an open period.
// ---------------------------------------------------------------------------
export const fiscalPeriods = mysqlTable(
  "fiscal_periods",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 50 }).notNull(),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }).notNull(),
    status: mysqlEnum("status", ["open", "closed"]).notNull().default("open"),
    closedAt: datetime("closed_at", { mode: "date", fsp: 3 }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("fiscal_periods_company_start_uq").on(t.companyId, t.startDate),
    check("fiscal_periods_dates_chk", sql`${t.endDate} >= ${t.startDate}`),
  ],
);

// ---------------------------------------------------------------------------
// Journal entries (header) and lines.
// A posted entry is immutable. Database triggers (see the custom migration)
// refuse any update or delete of a posted entry or its lines, and refuse to
// post an entry whose debits and credits differ.
// ---------------------------------------------------------------------------
export const journalEntries = mysqlTable(
  "journal_entries",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    /** Assigned, gapless, when the entry is posted. NULL while draft. */
    entryNumber: int("entry_number", { unsigned: true }),
    entryDate: date("entry_date", { mode: "string" }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    reference: varchar("reference", { length: 100 }),
    status: mysqlEnum("status", ENTRY_STATUSES).notNull().default("draft"),
    /** Set on a reversing entry: the posted entry it cancels. Unique, so an entry is reversed at most once. */
    reversalOfId: idRef("reversal_of_id"),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    postedBy: idRef("posted_by").references(() => users.id, { onDelete: "restrict" }),
    postedAt: datetime("posted_at", { mode: "date", fsp: 3 }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("journal_entries_company_number_uq").on(t.companyId, t.entryNumber),
    uniqueIndex("journal_entries_reversal_of_uq").on(t.reversalOfId),
    index("journal_entries_company_date_idx").on(t.companyId, t.entryDate),
    foreignKey({
      columns: [t.reversalOfId],
      foreignColumns: [t.id],
      name: "journal_entries_reversal_fk",
    }).onDelete("restrict"),
    check(
      "journal_entries_posted_chk",
      sql`(${t.status} = 'draft' AND ${t.entryNumber} IS NULL AND ${t.postedAt} IS NULL)
        OR (${t.status} = 'posted' AND ${t.entryNumber} IS NOT NULL AND ${t.postedAt} IS NOT NULL)`,
    ),
  ],
);

export const journalLines = mysqlTable(
  "journal_lines",
  {
    id: pk(),
    entryId: idRef("entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    accountId: idRef("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    debit: money("debit"),
    credit: money("credit"),
    memo: varchar("memo", { length: 500 }),
  },
  (t) => [
    uniqueIndex("journal_lines_entry_line_uq").on(t.entryId, t.lineNo),
    index("journal_lines_account_idx").on(t.accountId),
    // Each line is a debit OR a credit: positive, never both, never neither.
    check(
      "journal_lines_one_side_chk",
      sql`(${t.debit} > 0 AND ${t.credit} = 0) OR (${t.credit} > 0 AND ${t.debit} = 0)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Customers and invoices.
// A draft invoice is freely editable and touches nothing in the ledger.
// Issuing assigns a gapless number, freezes the invoice and posts a journal
// entry (Dr receivable / Cr revenue / Cr sales tax). Voiding posts the
// reversal. Database triggers (see the invoice triggers migration) refuse
// edits to issued or void invoices.
// ---------------------------------------------------------------------------
export const INVOICE_STATUSES = ["draft", "issued", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const customers = mysqlTable(
  "customers",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 200 }).notNull(),
    email: varchar("email", { length: 254 }),
    phone: varchar("phone", { length: 50 }),
    /** Billing address, as printed on invoices (multi-line). */
    address: varchar("address", { length: 1000 }),
    taxId: varchar("tax_id", { length: 50 }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("customers_company_name_idx").on(t.companyId, t.name)],
);

export const invoices = mysqlTable(
  "invoices",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    customerId: idRef("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    /** Assigned, gapless, when issued. NULL while draft. */
    invoiceNumber: int("invoice_number", { unsigned: true }),
    status: mysqlEnum("status", INVOICE_STATUSES).notNull().default("draft"),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    /** Stored totals (recomputed from the lines on every save). */
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    /** The journal entry posted on issue, and its reversal if voided. */
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    issuedAt: datetime("issued_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    issuedBy: idRef("issued_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("invoices_company_number_uq").on(t.companyId, t.invoiceNumber),
    index("invoices_company_status_idx").on(t.companyId, t.status),
    index("invoices_customer_idx").on(t.customerId),
    check("invoices_dates_chk", sql`${t.dueDate} >= ${t.issueDate}`),
    check(
      "invoices_status_chk",
      sql`(${t.status} = 'draft' AND ${t.invoiceNumber} IS NULL AND ${t.journalEntryId} IS NULL)
        OR (${t.status} = 'issued' AND ${t.invoiceNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NULL)
        OR (${t.status} = 'void' AND ${t.invoiceNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NOT NULL)`,
    ),
    check("invoices_totals_chk", sql`${t.total} = ${t.subtotal} + ${t.taxTotal} AND ${t.subtotal} >= 0 AND ${t.taxTotal} >= 0`),
  ],
);

export const invoiceLines = mysqlTable(
  "invoice_lines",
  {
    id: pk(),
    invoiceId: idRef("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 19, scale: 4, mode: "string" }).notNull(),
    unitPrice: decimal("unit_price", { precision: 19, scale: 4, mode: "string" }).notNull(),
    /** Percent, e.g. 12.0000 for 12%. */
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** quantity x unit price, rounded to cents. */
    amount: money("amount"),
    /** amount x tax rate, rounded to cents. */
    taxAmount: money("tax_amount"),
    revenueAccountId: idRef("revenue_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
  },
  (t) => [
    uniqueIndex("invoice_lines_invoice_line_uq").on(t.invoiceId, t.lineNo),
    check(
      "invoice_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitPrice} >= 0 AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100 AND ${t.amount} >= 0 AND ${t.taxAmount} >= 0`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Audit log. Written in the same transaction as the change it records.
// ---------------------------------------------------------------------------
export const auditLog = mysqlTable(
  "audit_log",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    entityType: varchar("entity_type", { length: 50 }).notNull(),
    entityId: idRef("entity_id").notNull(),
    action: varchar("action", { length: 50 }).notNull(),
    /** The signed-in user who made the change (NULL for scripts and seeds). */
    actorUserId: idRef("actor_user_id").references(() => users.id, { onDelete: "restrict" }),
    /** The actor's email at the time, kept even if the user is renamed. */
    actor: varchar("actor", { length: 200 }),
    details: json("details"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_entity_idx").on(t.companyId, t.entityType, t.entityId)],
);

export type User = typeof users.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type CompanyMember = typeof companyMembers.$inferSelect;
export type Company = typeof companies.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type FiscalPeriod = typeof fiscalPeriods.$inferSelect;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
export type Customer = typeof customers.$inferSelect;
export type Invoice = typeof invoices.$inferSelect;
export type InvoiceLine = typeof invoiceLines.$inferSelect;
