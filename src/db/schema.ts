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

/**
 * Exchange rates: how many units of the base currency one unit of the
 * foreign currency is worth. Strings, like money.
 */
const fxRate = (name: string) => decimal(name, { precision: 18, scale: 8, mode: "string" });
/** An ISO 4217 code. */
const currencyCode = (name = "currency") => char(name, { length: 3 });

const idRef = (name: string) => bigint(name, { mode: "number", unsigned: true });
const pk = () => idRef("id").autoincrement().primaryKey();

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

/**
 * Where a balance sheet account's movements show on the cash flow statement.
 * Income and expense accounts have none (they are in net profit); accounts
 * registered as bank accounts are the cash itself.
 */
export const CASH_FLOW_CATEGORIES = ["operating", "investing", "financing"] as const;
export type CashFlowCategory = (typeof CASH_FLOW_CATEGORIES)[number];

export const ENTRY_STATUSES = ["draft", "posted"] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

/**
 * What a person may do in a company's books (see src/lib/auth/permissions.ts):
 * owner (everything), accountant (the books, closing periods and accounting
 * settings), member (day-to-day bookkeeping) and viewer (read only).
 */
export const MEMBER_ROLES = ["owner", "accountant", "member", "viewer"] as const;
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
  /** Inventory settings (used when the inventory feature is on). */
  inventoryAccountId: idRef("inventory_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  cogsAccountId: idRef("cogs_account_id").references((): AnyMySqlColumn => accounts.id, { onDelete: "restrict" }),
  adjustmentAccountId: idRef("adjustment_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  payableAccountId: idRef("payable_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  /** Next gapless numbers for stock documents. */
  nextReceiptNumber: int("next_receipt_number", { unsigned: true }).notNull().default(1),
  nextAdjustmentNumber: int("next_adjustment_number", { unsigned: true }).notNull().default(1),
  nextTransferNumber: int("next_transfer_number", { unsigned: true }).notNull().default(1),
  /** Next gapless customer payment number (PAY-0001). */
  nextPaymentNumber: int("next_payment_number", { unsigned: true }).notNull().default(1),
  /** Where customer payments are deposited by default (a cash or bank account). */
  defaultDepositAccountId: idRef("default_deposit_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  /** Next gapless supplier bill number (BILL-0001), assigned when a bill is posted. */
  nextBillNumber: int("next_bill_number", { unsigned: true }).notNull().default(1),
  /** Next gapless supplier payment number (BP-0001). */
  nextSupplierPaymentNumber: int("next_supplier_payment_number", { unsigned: true }).notNull().default(1),
  /** Where supplier payments are paid from by default (a cash or bank account). */
  defaultPaymentAccountId: idRef("default_payment_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  /** Next gapless credit note number (CN-0001), assigned when a credit note is issued. */
  nextCreditNoteNumber: int("next_credit_note_number", { unsigned: true }).notNull().default(1),
  /** Next gapless customer refund number (RFD-0001). */
  nextRefundNumber: int("next_refund_number", { unsigned: true }).notNull().default(1),
  /** Next gapless supplier credit note number (SCN-0001), assigned when it is posted. */
  nextSupplierCreditNumber: int("next_supplier_credit_number", { unsigned: true }).notNull().default(1),
  /** Next gapless supplier refund number (SRF-0001). */
  nextSupplierRefundNumber: int("next_supplier_refund_number", { unsigned: true }).notNull().default(1),
  /** Multi-currency: where realised (settlement) and unrealised (revaluation) exchange differences post. */
  fxGainLossAccountId: idRef("fx_gain_loss_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  fxUnrealisedAccountId: idRef("fx_unrealised_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  /** Next gapless revaluation number (REV-0001). */
  nextRevaluationNumber: int("next_revaluation_number", { unsigned: true }).notNull().default(1),
  /** Opening balances: the equity account everything brought over from another system is balanced against. */
  openingBalanceAccountId: idRef("opening_balance_account_id").references((): AnyMySqlColumn => accounts.id, {
    onDelete: "restrict",
  }),
  /** Next gapless depreciation run number (DEP-0001). */
  nextDepreciationNumber: int("next_depreciation_number", { unsigned: true }).notNull().default(1),
  createdAt: createdAt(),
});

/**
 * Optional modules a company has switched on (e.g. inventory). A row means
 * enabled; switching off deletes it (the audit log keeps the history).
 */
export const FEATURES = ["inventory"] as const;
export type Feature = (typeof FEATURES)[number];

export const companyFeatures = mysqlTable(
  "company_features",
  {
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    feature: mysqlEnum("feature", FEATURES).notNull(),
    enabledAt: createdAt(),
    enabledBy: idRef("enabled_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.feature] })],
);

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
    /**
     * Control accounts (e.g. Inventory while the inventory feature is on) are
     * fed only by their sub-ledger documents, never by manual journal entries.
     */
    isControl: boolean("is_control").notNull().default(false),
    /** Cash flow statement section; set for asset, liability and equity accounts only. */
    cashFlowCategory: mysqlEnum("cash_flow_category", CASH_FLOW_CATEGORIES),
    /**
     * Set for a foreign-currency bank account: every line on it carries the
     * amount in this currency. NULL = the company's base currency.
     */
    currency: currencyCode(),
    description: varchar("description", { length: 500 }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("accounts_company_code_uq").on(t.companyId, t.code),
    index("accounts_company_type_idx").on(t.companyId, t.type),
    check(
      "accounts_cash_flow_chk",
      sql`(${t.type} IN ('income', 'expense')) = (${t.cashFlowCategory} IS NULL)`,
    ),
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
    /**
     * Foreign-currency lines (a foreign bank account, or the receivable /
     * payable line of a foreign document): the amount in that currency, on
     * the same side as the base amount. Zero for a base-only adjustment
     * (revaluation, exchange difference). Both NULL for base-currency lines.
     */
    currency: currencyCode(),
    foreignAmount: decimal("foreign_amount", { precision: 19, scale: 4, mode: "string" }),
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
    check(
      "journal_lines_foreign_chk",
      sql`(${t.currency} IS NULL AND ${t.foreignAmount} IS NULL) OR (${t.currency} IS NOT NULL AND COALESCE(${t.foreignAmount}, -1) >= 0)`,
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
    /** Everything of this customer is in this currency (NULL = the base currency); fixed once they have documents. */
    currency: currencyCode(),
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
    /**
     * An opening balance brought over from another system: one line on the
     * opening balance account, no tax and no tax transactions. The due date may be before the issue date.
     */
    isOpening: boolean("is_opening").notNull().default(false),
    /** Where stocked items ship from (inventory feature only). */
    locationId: idRef("location_id").references((): AnyMySqlColumn => locations.id, { onDelete: "restrict" }),
    /** Stored totals (recomputed from the lines on every save). */
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    /** Foreign documents: the currency (NULL = base), the rate it was booked at (NULL for base currency, and on a draft that takes the rate table's when posted) and, once posted, the total in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate"),
    baseTotal: money("base_total"),
    /** The journal entry posted on issue, and its reversal if voided. */
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    issuedAt: datetime("issued_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    issuedBy: idRef("issued_by").references(() => users.id, { onDelete: "restrict" }),
    /** The recurring schedule that created this invoice, and for which run date. */
    recurringInvoiceId: idRef("recurring_invoice_id").references((): AnyMySqlColumn => recurringInvoices.id, {
      onDelete: "restrict",
    }),
    recurringDate: date("recurring_date", { mode: "string" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("invoices_company_number_uq").on(t.companyId, t.invoiceNumber),
    uniqueIndex("invoices_recurring_run_uq").on(t.recurringInvoiceId, t.recurringDate),
    index("invoices_company_status_idx").on(t.companyId, t.status),
    index("invoices_customer_idx").on(t.customerId),
    check("invoices_dates_chk", sql`${t.dueDate} >= ${t.issueDate} OR ${t.isOpening}`),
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
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    /** quantity x unit price, rounded to cents. */
    amount: money("amount"),
    /** amount x tax rate, rounded to cents. */
    taxAmount: money("tax_amount"),
    revenueAccountId: idRef("revenue_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    /** The catalog item this line sells, if any. */
    itemId: idRef("item_id").references((): AnyMySqlColumn => items.id, { onDelete: "restrict" }),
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
// ---------------------------------------------------------------------------
// Customer payments: money received, applied to issued invoices. Posted at
// once (Dr deposit account / Cr receivable); corrected by voiding.
// ---------------------------------------------------------------------------
export const PAYMENT_STATUSES = ["posted", "void"] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];
export const PAYMENT_METHODS = ["bank_transfer", "cash", "card", "cheque", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const customerPayments = mysqlTable(
  "customer_payments",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    paymentNumber: int("payment_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", PAYMENT_STATUSES).notNull().default("posted"),
    customerId: idRef("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    paymentDate: date("payment_date", { mode: "string" }).notNull(),
    depositAccountId: idRef("deposit_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    method: mysqlEnum("method", PAYMENT_METHODS).notNull().default("bank_transfer"),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    amount: money("amount"),
    /** The currency of the amount (NULL = base), the rate, and what moved through the bank in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate").notNull().default("1.00000000"),
    baseAmount: money("base_amount"),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("customer_payments_company_number_uq").on(t.companyId, t.paymentNumber),
    index("customer_payments_customer_idx").on(t.customerId),
    check("customer_payments_amount_chk", sql`${t.amount} > 0`),
    check(
      "customer_payments_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL AND ${t.voidedAt} IS NULL)
        OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

export const paymentAllocations = mysqlTable(
  "payment_allocations",
  {
    id: pk(),
    paymentId: idRef("payment_id")
      .notNull()
      .references(() => customerPayments.id, { onDelete: "restrict" }),
    invoiceId: idRef("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    amount: money("amount"),
    /** Base currency: what this settled of the invoice's booked value, and what it used of the source's. Their difference is the realised exchange gain or loss. */
    baseAmount: money("base_amount"),
    sourceBaseAmount: money("source_base_amount"),
    /** The entry posting that difference, for credit applied after the source was posted. */
    fxEntryId: idRef("fx_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    /** When the money was applied: the payment date, or later for credit applied afterwards. */
    appliedDate: date("applied_date", { mode: "string" }).notNull(),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    index("payment_allocations_payment_idx").on(t.paymentId),
    index("payment_allocations_invoice_idx").on(t.invoiceId),
    check("payment_allocations_amount_chk", sql`${t.amount} > 0`),
  ],
);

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
  (t) => [
    index("audit_log_entity_idx").on(t.companyId, t.entityType, t.entityId),
    // The viewer pages newest first by id.
    index("audit_log_company_id_idx").on(t.companyId, t.id),
  ],
);

// ---------------------------------------------------------------------------
// Products & services catalog (every company) and inventory (optional).
// Stock moves are the immutable quantity ledger. A database trigger applies
// each move to the cached quantities and value on items and item_stock, and
// refuses to let either go negative. Every move that changes value posts a
// journal entry in the same transaction, so the Inventory account always
// equals the value of stock on hand.
// ---------------------------------------------------------------------------
const qty = (name: string) => decimal(name, { precision: 19, scale: 4, mode: "string" });

export const items = mysqlTable(
  "items",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    sku: varchar("sku", { length: 50 }),
    name: varchar("name", { length: 200 }).notNull(),
    description: varchar("description", { length: 500 }),
    unit: varchar("unit", { length: 20 }).notNull().default("each"),
    salePrice: qty("sale_price").notNull().default("0.0000"),
    /** Percent, e.g. 12.0000 for 12%. */
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    revenueAccountId: idRef("revenue_account_id").references(() => accounts.id, { onDelete: "restrict" }),
    /** Stocked item (inventory feature). False for services and non-stock products. */
    trackStock: boolean("track_stock").notNull().default(false),
    reorderLevel: qty("reorder_level"),
    /** Cached by the stock_moves trigger. Average cost = value / quantity. */
    quantityOnHand: qty("quantity_on_hand").notNull().default("0.0000"),
    inventoryValue: money("inventory_value"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("items_company_sku_uq").on(t.companyId, t.sku),
    index("items_company_name_idx").on(t.companyId, t.name),
    check(
      "items_stock_chk",
      sql`${t.quantityOnHand} >= 0 AND ${t.inventoryValue} >= 0 AND (${t.quantityOnHand} > 0 OR ${t.inventoryValue} = 0)
        AND (${t.trackStock} = 1 OR ${t.quantityOnHand} = 0) AND ${t.salePrice} >= 0
        AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100`,
    ),
  ],
);

export const locations = mysqlTable(
  "locations",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    code: varchar("code", { length: 20 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("locations_company_code_uq").on(t.companyId, t.code)],
);

/** Quantity of each item at each location. Cached by the stock_moves trigger. */
export const itemStock = mysqlTable(
  "item_stock",
  {
    itemId: idRef("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    locationId: idRef("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    quantity: qty("quantity").notNull().default("0.0000"),
  },
  (t) => [
    primaryKey({ columns: [t.itemId, t.locationId] }),
    index("item_stock_location_idx").on(t.locationId),
    check("item_stock_qty_chk", sql`${t.quantity} >= 0`),
  ],
);

export const suppliers = mysqlTable(
  "suppliers",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 200 }).notNull(),
    email: varchar("email", { length: 254 }),
    phone: varchar("phone", { length: 50 }),
    address: varchar("address", { length: 1000 }),
    taxId: varchar("tax_id", { length: 50 }),
    /** Everything of this supplier is in this currency (NULL = the base currency); fixed once they have documents. */
    currency: currencyCode(),
    /** Days from the bill date to its due date, unless a bill says otherwise. */
    paymentTermsDays: smallint("payment_terms_days", { unsigned: true }).notNull().default(30),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [index("suppliers_company_name_idx").on(t.companyId, t.name)],
);

export const RECEIPT_STATUSES = ["draft", "posted", "void"] as const;
export type ReceiptStatus = (typeof RECEIPT_STATUSES)[number];

/** Stock received from a supplier: Dr Inventory / Cr payable (or cash). */
export const stockReceipts = mysqlTable(
  "stock_receipts",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    receiptNumber: int("receipt_number", { unsigned: true }),
    status: mysqlEnum("status", RECEIPT_STATUSES).notNull().default("draft"),
    supplierId: idRef("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    locationId: idRef("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    receiptDate: date("receipt_date", { mode: "string" }).notNull(),
    /** The supplier's invoice or delivery note number. */
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    /** Credited on posting: Accounts Payable, or a cash/bank account if paid now. */
    creditAccountId: idRef("credit_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    total: money("total"),
    /** Foreign documents: the currency (NULL = base), the rate it was booked at (NULL for base currency, and on a draft that takes the rate table's when posted) and, once posted, the total in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate"),
    baseTotal: money("base_total"),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    postedAt: datetime("posted_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    postedBy: idRef("posted_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("stock_receipts_company_number_uq").on(t.companyId, t.receiptNumber),
    index("stock_receipts_company_status_idx").on(t.companyId, t.status),
    check(
      "stock_receipts_status_chk",
      sql`(${t.status} = 'draft' AND ${t.receiptNumber} IS NULL AND ${t.journalEntryId} IS NULL)
        OR (${t.status} = 'posted' AND ${t.receiptNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NULL)
        OR (${t.status} = 'void' AND ${t.receiptNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NOT NULL)`,
    ),
    check("stock_receipts_total_chk", sql`${t.total} >= 0`),
  ],
);

export const stockReceiptLines = mysqlTable(
  "stock_receipt_lines",
  {
    id: pk(),
    receiptId: idRef("receipt_id")
      .notNull()
      .references(() => stockReceipts.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    itemId: idRef("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    quantity: qty("quantity").notNull(),
    unitCost: qty("unit_cost").notNull(),
    /** quantity x unit cost, rounded to cents. */
    amount: money("amount"),
    /** The line's value in base currency: what the stock is carried at. */
    baseAmount: money("base_amount"),
  },
  (t) => [
    uniqueIndex("stock_receipt_lines_line_uq").on(t.receiptId, t.lineNo),
    check(
      "stock_receipt_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitCost} >= 0 AND ${t.amount} >= 0`,
    ),
  ],
);

export const ADJUSTMENT_KINDS = ["adjustment", "count", "opening"] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

/**
 * Quantity corrections (damage, shrinkage, stock counts, opening stock).
 * Posted when saved; a mistake is corrected by another adjustment.
 * offset_account_id NULL means the value is already in the ledger (opening
 * stock for books that recorded inventory by hand), so no entry is posted.
 */
export const stockAdjustments = mysqlTable(
  "stock_adjustments",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    adjustmentNumber: int("adjustment_number", { unsigned: true }).notNull(),
    kind: mysqlEnum("kind", ADJUSTMENT_KINDS).notNull().default("adjustment"),
    locationId: idRef("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    adjustmentDate: date("adjustment_date", { mode: "string" }).notNull(),
    reason: varchar("reason", { length: 500 }).notNull(),
    offsetAccountId: idRef("offset_account_id").references(() => accounts.id, { onDelete: "restrict" }),
    /** Net change in inventory value (positive = increase). */
    valueChange: money("value_change"),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("stock_adjustments_company_number_uq").on(t.companyId, t.adjustmentNumber)],
);

export const stockAdjustmentLines = mysqlTable(
  "stock_adjustment_lines",
  {
    id: pk(),
    adjustmentId: idRef("adjustment_id")
      .notNull()
      .references(() => stockAdjustments.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    itemId: idRef("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    /** Signed: positive adds stock, negative removes it. */
    quantity: qty("quantity").notNull(),
    /** Signed value change, at average cost for removals. */
    value: money("value"),
    /** For a stock count: the quantity the system expected and the quantity counted. */
    expectedQuantity: qty("expected_quantity"),
    countedQuantity: qty("counted_quantity"),
  },
  (t) => [
    uniqueIndex("stock_adjustment_lines_line_uq").on(t.adjustmentId, t.lineNo),
    check("stock_adjustment_lines_qty_chk", sql`${t.quantity} <> 0`),
  ],
);

/** Moves quantity between locations. No journal entry: the value stays in Inventory. */
export const stockTransfers = mysqlTable(
  "stock_transfers",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    transferNumber: int("transfer_number", { unsigned: true }).notNull(),
    fromLocationId: idRef("from_location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    toLocationId: idRef("to_location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    transferDate: date("transfer_date", { mode: "string" }).notNull(),
    notes: varchar("notes", { length: 500 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("stock_transfers_company_number_uq").on(t.companyId, t.transferNumber),
    check("stock_transfers_locations_chk", sql`${t.fromLocationId} <> ${t.toLocationId}`),
  ],
);

export const stockTransferLines = mysqlTable(
  "stock_transfer_lines",
  {
    id: pk(),
    transferId: idRef("transfer_id")
      .notNull()
      .references(() => stockTransfers.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    itemId: idRef("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    quantity: qty("quantity").notNull(),
  },
  (t) => [
    uniqueIndex("stock_transfer_lines_line_uq").on(t.transferId, t.lineNo),
    check("stock_transfer_lines_qty_chk", sql`${t.quantity} > 0`),
  ],
);

export const STOCK_MOVE_KINDS = [
  "receipt",
  "receipt_void",
  "sale",
  "sale_void",
  "adjustment",
  "transfer_out",
  "transfer_in",
  "return",
  "return_void",
  /** Goods sent back to a supplier on a supplier credit note, and the void that puts them back. */
  "supplier_return",
  "supplier_return_void",
] as const;
export type StockMoveKind = (typeof STOCK_MOVE_KINDS)[number];

/** The immutable quantity ledger. Never updated or deleted. */
export const stockMoves = mysqlTable(
  "stock_moves",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    itemId: idRef("item_id")
      .notNull()
      .references(() => items.id, { onDelete: "restrict" }),
    locationId: idRef("location_id")
      .notNull()
      .references(() => locations.id, { onDelete: "restrict" }),
    moveDate: date("move_date", { mode: "string" }).notNull(),
    kind: mysqlEnum("kind", STOCK_MOVE_KINDS).notNull(),
    /** Signed: positive in, negative out. */
    quantity: qty("quantity").notNull(),
    /** Signed change in inventory value. Zero for transfers. */
    value: money("value"),
    receiptId: idRef("receipt_id").references(() => stockReceipts.id, { onDelete: "restrict" }),
    invoiceId: idRef("invoice_id").references(() => invoices.id, { onDelete: "restrict" }),
    adjustmentId: idRef("adjustment_id").references(() => stockAdjustments.id, { onDelete: "restrict" }),
    transferId: idRef("transfer_id").references(() => stockTransfers.id, { onDelete: "restrict" }),
    creditNoteId: idRef("credit_note_id").references((): AnyMySqlColumn => creditNotes.id, { onDelete: "restrict" }),
    supplierCreditId: idRef("supplier_credit_id").references((): AnyMySqlColumn => supplierCredits.id, { onDelete: "restrict" }),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_moves_item_idx").on(t.itemId, t.id),
    index("stock_moves_company_date_idx").on(t.companyId, t.moveDate),
    index("stock_moves_invoice_idx").on(t.invoiceId),
    index("stock_moves_receipt_idx").on(t.receiptId),
    index("stock_moves_credit_note_idx").on(t.creditNoteId),
    index("stock_moves_supplier_credit_idx").on(t.supplierCreditId),
    check("stock_moves_qty_chk", sql`${t.quantity} <> 0`),
  ],
);

// ---------------------------------------------------------------------------
// Purchasing: supplier bills and supplier payments.
// A draft bill touches no ledger. Posting assigns a gapless number and posts
// Dr expense/asset per line / Dr sales tax (reclaimed) / Cr Accounts Payable.
// A stock receipt posted on Accounts Payable gets a posted bill that shares
// the receipt's journal entry (receipt_id set, no lines of its own); it is
// voided only by voiding the receipt. Supplier payments post Dr AP / Cr
// bank at once and are corrected by voiding. Triggers in the purchasing
// triggers migration duplicate these rules.
// ---------------------------------------------------------------------------
export const BILL_STATUSES = ["draft", "posted", "void"] as const;
export type BillStatus = (typeof BILL_STATUSES)[number];

export const bills = mysqlTable(
  "bills",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    /** Assigned, gapless, when posted. NULL while draft. */
    billNumber: int("bill_number", { unsigned: true }),
    status: mysqlEnum("status", BILL_STATUSES).notNull().default("draft"),
    supplierId: idRef("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    billDate: date("bill_date", { mode: "string" }).notNull(),
    dueDate: date("due_date", { mode: "string" }).notNull(),
    /** The supplier's own invoice number. */
    supplierReference: varchar("supplier_reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    /** Foreign documents: the currency (NULL = base), the rate it was booked at (NULL for base currency, and on a draft that takes the rate table's when posted) and, once posted, the total in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate"),
    baseTotal: money("base_total"),
    /**
     * An opening balance brought over from another system: one line on the
     * opening balance account, no tax and no tax transactions. The due date may be before the bill date.
     */
    isOpening: boolean("is_opening").notNull().default(false),
    /** Set for a bill created by posting a stock receipt on account. */
    receiptId: idRef("receipt_id").references(() => stockReceipts.id, { onDelete: "restrict" }),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    postedAt: datetime("posted_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    postedBy: idRef("posted_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("bills_company_number_uq").on(t.companyId, t.billNumber),
    uniqueIndex("bills_receipt_uq").on(t.receiptId),
    index("bills_company_status_idx").on(t.companyId, t.status),
    index("bills_supplier_idx").on(t.supplierId),
    check("bills_dates_chk", sql`${t.dueDate} >= ${t.billDate} OR ${t.isOpening}`),
    check(
      "bills_status_chk",
      sql`(${t.status} = 'draft' AND ${t.billNumber} IS NULL AND ${t.journalEntryId} IS NULL AND ${t.receiptId} IS NULL)
        OR (${t.status} = 'posted' AND ${t.billNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NULL)
        OR (${t.status} = 'void' AND ${t.billNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NOT NULL)`,
    ),
    check("bills_totals_chk", sql`${t.total} = ${t.subtotal} + ${t.taxTotal} AND ${t.subtotal} >= 0 AND ${t.taxTotal} >= 0`),
  ],
);

export const billLines = mysqlTable(
  "bill_lines",
  {
    id: pk(),
    billId: idRef("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    /** The expense (or asset) account the line is debited to. */
    accountId: idRef("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    quantity: decimal("quantity", { precision: 19, scale: 4, mode: "string" }).notNull(),
    unitPrice: decimal("unit_price", { precision: 19, scale: 4, mode: "string" }).notNull(),
    /** Percent, e.g. 12.0000 for 12%. */
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    /** quantity x unit price, rounded to cents. */
    amount: money("amount"),
    /** amount x tax rate, rounded to cents. */
    taxAmount: money("tax_amount"),
  },
  (t) => [
    uniqueIndex("bill_lines_bill_line_uq").on(t.billId, t.lineNo),
    check(
      "bill_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitPrice} >= 0 AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100 AND ${t.amount} >= 0 AND ${t.taxAmount} >= 0`,
    ),
  ],
);

export const supplierPayments = mysqlTable(
  "supplier_payments",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    paymentNumber: int("payment_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", PAYMENT_STATUSES).notNull().default("posted"),
    supplierId: idRef("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    paymentDate: date("payment_date", { mode: "string" }).notNull(),
    /** The cash or bank account the money left. */
    paidFromAccountId: idRef("paid_from_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    method: mysqlEnum("method", PAYMENT_METHODS).notNull().default("bank_transfer"),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    amount: money("amount"),
    /** The currency of the amount (NULL = base), the rate, and what moved through the bank in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate").notNull().default("1.00000000"),
    baseAmount: money("base_amount"),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("supplier_payments_company_number_uq").on(t.companyId, t.paymentNumber),
    index("supplier_payments_supplier_idx").on(t.supplierId),
    check("supplier_payments_amount_chk", sql`${t.amount} > 0`),
    check(
      "supplier_payments_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL AND ${t.voidedAt} IS NULL)
        OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

export const supplierPaymentAllocations = mysqlTable(
  "supplier_payment_allocations",
  {
    id: pk(),
    paymentId: idRef("payment_id")
      .notNull()
      .references(() => supplierPayments.id, { onDelete: "restrict" }),
    billId: idRef("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "restrict" }),
    amount: money("amount"),
    /** Base currency: what this settled of the bill's booked value, and what it used of the payment's. Their difference is the realised exchange gain or loss. */
    baseAmount: money("base_amount"),
    sourceBaseAmount: money("source_base_amount"),
    /** The entry posting that difference, for credit applied after the payment was posted. */
    fxEntryId: idRef("fx_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    /** When the money was applied: the payment date, or later for credit applied afterwards. */
    appliedDate: date("applied_date", { mode: "string" }).notNull(),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    index("supplier_payment_allocations_payment_idx").on(t.paymentId),
    index("supplier_payment_allocations_bill_idx").on(t.billId),
    check("supplier_payment_allocations_amount_chk", sql`${t.amount} > 0`),
  ],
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
export type Item = typeof items.$inferSelect;
export type Location = typeof locations.$inferSelect;
export type Supplier = typeof suppliers.$inferSelect;
export type StockReceipt = typeof stockReceipts.$inferSelect;
export type StockAdjustment = typeof stockAdjustments.$inferSelect;
export type StockTransfer = typeof stockTransfers.$inferSelect;
export type StockMove = typeof stockMoves.$inferSelect;
export type CustomerPayment = typeof customerPayments.$inferSelect;
export type PaymentAllocation = typeof paymentAllocations.$inferSelect;
export type Bill = typeof bills.$inferSelect;
export type BillLine = typeof billLines.$inferSelect;
export type SupplierPayment = typeof supplierPayments.$inferSelect;

// ---------------------------------------------------------------------------
// Credit notes: the opposite of an invoice. A draft touches no ledger.
// Issuing assigns a gapless number and posts Dr revenue / Dr sales tax /
// Cr receivable; lines ticked "return to stock" also post Dr Inventory /
// Cr COGS at the cost the goods left at on the linked invoice. Issued credit
// notes are corrected by voiding. Their amount settles invoices (credit note
// allocations) or is refunded; what is left is customer credit.
// ---------------------------------------------------------------------------
export const CREDIT_NOTE_STATUSES = ["draft", "issued", "void"] as const;
export type CreditNoteStatus = (typeof CREDIT_NOTE_STATUSES)[number];

export const creditNotes = mysqlTable(
  "credit_notes",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    customerId: idRef("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    /** The invoice this credit note corrects, if any (needed for returns). */
    invoiceId: idRef("invoice_id").references(() => invoices.id, { onDelete: "restrict" }),
    /** Assigned, gapless, when issued. NULL while draft. */
    creditNoteNumber: int("credit_note_number", { unsigned: true }),
    status: mysqlEnum("status", CREDIT_NOTE_STATUSES).notNull().default("draft"),
    issueDate: date("issue_date", { mode: "string" }).notNull(),
    reference: varchar("reference", { length: 100 }),
    /** Reason, shown on the credit note. */
    notes: varchar("notes", { length: 2000 }),
    /**
     * An opening balance brought over from another system: one line on the
     * opening balance account, no tax and no tax transactions.
     */
    isOpening: boolean("is_opening").notNull().default(false),
    /** Where returned goods go back into stock. */
    locationId: idRef("location_id").references((): AnyMySqlColumn => locations.id, { onDelete: "restrict" }),
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    /** Foreign documents: the currency (NULL = base), the rate it was booked at (NULL for base currency, and on a draft that takes the rate table's when posted) and, once posted, the total in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate"),
    baseTotal: money("base_total"),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    issuedAt: datetime("issued_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    issuedBy: idRef("issued_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("credit_notes_company_number_uq").on(t.companyId, t.creditNoteNumber),
    index("credit_notes_company_status_idx").on(t.companyId, t.status),
    index("credit_notes_customer_idx").on(t.customerId),
    index("credit_notes_invoice_idx").on(t.invoiceId),
    check(
      "credit_notes_status_chk",
      sql`(${t.status} = 'draft' AND ${t.creditNoteNumber} IS NULL AND ${t.journalEntryId} IS NULL)
        OR (${t.status} = 'issued' AND ${t.creditNoteNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NULL)
        OR (${t.status} = 'void' AND ${t.creditNoteNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NOT NULL)`,
    ),
    check(
      "credit_notes_totals_chk",
      sql`${t.total} = ${t.subtotal} + ${t.taxTotal} AND ${t.subtotal} >= 0 AND ${t.taxTotal} >= 0`,
    ),
  ],
);

export const creditNoteLines = mysqlTable(
  "credit_note_lines",
  {
    id: pk(),
    creditNoteId: idRef("credit_note_id")
      .notNull()
      .references(() => creditNotes.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 19, scale: 4, mode: "string" }).notNull(),
    unitPrice: decimal("unit_price", { precision: 19, scale: 4, mode: "string" }).notNull(),
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    amount: money("amount"),
    taxAmount: money("tax_amount"),
    revenueAccountId: idRef("revenue_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    itemId: idRef("item_id").references((): AnyMySqlColumn => items.id, { onDelete: "restrict" }),
    /** The goods come back into stock (stocked items on a linked invoice only). */
    returnToStock: boolean("return_to_stock").notNull().default(false),
  },
  (t) => [
    uniqueIndex("credit_note_lines_note_line_uq").on(t.creditNoteId, t.lineNo),
    check(
      "credit_note_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitPrice} >= 0 AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100 AND ${t.amount} >= 0 AND ${t.taxAmount} >= 0`,
    ),
  ],
);

/** Credit note amounts settling invoices. Insert-only; voiding the credit note frees them. */
export const creditNoteAllocations = mysqlTable(
  "credit_note_allocations",
  {
    id: pk(),
    creditNoteId: idRef("credit_note_id")
      .notNull()
      .references(() => creditNotes.id, { onDelete: "restrict" }),
    invoiceId: idRef("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "restrict" }),
    amount: money("amount"),
    /** Base currency: what this settled of the invoice's booked value, and what it used of the source's. Their difference is the realised exchange gain or loss. */
    baseAmount: money("base_amount"),
    sourceBaseAmount: money("source_base_amount"),
    /** The entry posting that difference, for credit applied after the source was posted. */
    fxEntryId: idRef("fx_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    appliedDate: date("applied_date", { mode: "string" }).notNull(),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    index("credit_note_allocations_note_idx").on(t.creditNoteId),
    index("credit_note_allocations_invoice_idx").on(t.invoiceId),
    check("credit_note_allocations_amount_chk", sql`${t.amount} > 0`),
  ],
);

/**
 * Customer refunds: unused credit (from a payment or a credit note) paid back.
 * Posted at once (Dr receivable / Cr bank); corrected by voiding.
 */
export const customerRefunds = mysqlTable(
  "customer_refunds",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    refundNumber: int("refund_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", PAYMENT_STATUSES).notNull().default("posted"),
    customerId: idRef("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    refundDate: date("refund_date", { mode: "string" }).notNull(),
    paidFromAccountId: idRef("paid_from_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    method: mysqlEnum("method", PAYMENT_METHODS).notNull().default("bank_transfer"),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    amount: money("amount"),
    /** The currency of the amount (NULL = base), the rate, and what moved through the bank in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate").notNull().default("1.00000000"),
    baseAmount: money("base_amount"),
    /** What the refunded credit was carried at in base currency; the difference to baseAmount is the exchange gain or loss. */
    sourceBaseAmount: money("source_base_amount"),
    /** The credit being refunded: exactly one of these. */
    paymentId: idRef("payment_id").references(() => customerPayments.id, { onDelete: "restrict" }),
    creditNoteId: idRef("credit_note_id").references(() => creditNotes.id, { onDelete: "restrict" }),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("customer_refunds_company_number_uq").on(t.companyId, t.refundNumber),
    index("customer_refunds_customer_idx").on(t.customerId),
    index("customer_refunds_payment_idx").on(t.paymentId),
    index("customer_refunds_credit_note_idx").on(t.creditNoteId),
    check("customer_refunds_amount_chk", sql`${t.amount} > 0`),
    check(
      "customer_refunds_source_chk",
      sql`(${t.paymentId} IS NULL) <> (${t.creditNoteId} IS NULL)`,
    ),
    check(
      "customer_refunds_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL AND ${t.voidedAt} IS NULL)
        OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Supplier credit notes: the opposite of a bill. A draft touches no ledger.
// Posting assigns a gapless number and posts Dr payable / Cr line accounts /
// Cr sales tax (the reclaimed tax is given back). Posted credit notes are
// corrected by voiding. Their amount settles bills (allocations) or is
// refunded by the supplier; what is left is supplier credit, as is the part
// of a supplier payment not applied to bills. Credit stays in Accounts Payable.
// ---------------------------------------------------------------------------
export const supplierCredits = mysqlTable(
  "supplier_credits",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    supplierId: idRef("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    /** The bill this credit note corrects, if any. */
    billId: idRef("bill_id").references(() => bills.id, { onDelete: "restrict" }),
    /** Where returned goods leave stock from. Needed once a line is `return_from_stock`. */
    locationId: idRef("location_id").references((): AnyMySqlColumn => locations.id, { onDelete: "restrict" }),
    /** Assigned, gapless, when posted. NULL while draft. */
    creditNumber: int("credit_number", { unsigned: true }),
    status: mysqlEnum("status", BILL_STATUSES).notNull().default("draft"),
    creditDate: date("credit_date", { mode: "string" }).notNull(),
    /** The supplier's own credit note number. */
    supplierReference: varchar("supplier_reference", { length: 100 }),
    /**
     * An opening balance brought over from another system: one line on the
     * opening balance account, no tax and no tax transactions.
     */
    isOpening: boolean("is_opening").notNull().default(false),
    notes: varchar("notes", { length: 2000 }),
    subtotal: money("subtotal"),
    taxTotal: money("tax_total"),
    total: money("total"),
    /** Foreign documents: the currency (NULL = base), the rate it was booked at (NULL for base currency, and on a draft that takes the rate table's when posted) and, once posted, the total in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate"),
    baseTotal: money("base_total"),
    journalEntryId: idRef("journal_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    postedAt: datetime("posted_at", { mode: "date", fsp: 3 }),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    postedBy: idRef("posted_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    uniqueIndex("supplier_credits_company_number_uq").on(t.companyId, t.creditNumber),
    index("supplier_credits_company_status_idx").on(t.companyId, t.status),
    index("supplier_credits_supplier_idx").on(t.supplierId),
    index("supplier_credits_bill_idx").on(t.billId),
    check(
      "supplier_credits_status_chk",
      sql`(${t.status} = 'draft' AND ${t.creditNumber} IS NULL AND ${t.journalEntryId} IS NULL)
        OR (${t.status} = 'posted' AND ${t.creditNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NULL)
        OR (${t.status} = 'void' AND ${t.creditNumber} IS NOT NULL AND ${t.journalEntryId} IS NOT NULL AND ${t.voidEntryId} IS NOT NULL)`,
    ),
    check(
      "supplier_credits_totals_chk",
      sql`${t.total} = ${t.subtotal} + ${t.taxTotal} AND ${t.subtotal} >= 0 AND ${t.taxTotal} >= 0`,
    ),
  ],
);

export const supplierCreditLines = mysqlTable(
  "supplier_credit_lines",
  {
    id: pk(),
    creditId: idRef("credit_id")
      .notNull()
      .references(() => supplierCredits.id, { onDelete: "restrict" }),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    /** The expense (or asset) account the line is credited to: where the bill was debited. */
    accountId: idRef("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    quantity: decimal("quantity", { precision: 19, scale: 4, mode: "string" }).notNull(),
    unitPrice: decimal("unit_price", { precision: 19, scale: 4, mode: "string" }).notNull(),
    /** Percent, e.g. 12.0000 for 12%. */
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    amount: money("amount"),
    taxAmount: money("tax_amount"),
    /** The stocked item sent back. Set exactly on `return_from_stock` lines. */
    itemId: idRef("item_id").references((): AnyMySqlColumn => items.id, { onDelete: "restrict" }),
    /**
     * The goods leave stock when the credit note is posted (at average cost).
     * Such a line has no tax and sits on the inventory account.
     */
    returnFromStock: boolean("return_from_stock").notNull().default(false),
  },
  (t) => [
    uniqueIndex("supplier_credit_lines_credit_line_uq").on(t.creditId, t.lineNo),
    check(
      "supplier_credit_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitPrice} >= 0 AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100 AND ${t.amount} >= 0 AND ${t.taxAmount} >= 0`,
    ),
  ],
);

/** Supplier credit note amounts settling bills. Insert-only; voiding the credit note frees them. */
export const supplierCreditAllocations = mysqlTable(
  "supplier_credit_allocations",
  {
    id: pk(),
    creditId: idRef("credit_id")
      .notNull()
      .references(() => supplierCredits.id, { onDelete: "restrict" }),
    billId: idRef("bill_id")
      .notNull()
      .references(() => bills.id, { onDelete: "restrict" }),
    amount: money("amount"),
    /** Base currency: what this settled of the bill's booked value, and what it used of the credit note's. Their difference is the realised exchange gain or loss. */
    baseAmount: money("base_amount"),
    sourceBaseAmount: money("source_base_amount"),
    /** The entry posting that difference. */
    fxEntryId: idRef("fx_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    appliedDate: date("applied_date", { mode: "string" }).notNull(),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
  },
  (t) => [
    index("supplier_credit_allocations_credit_idx").on(t.creditId),
    index("supplier_credit_allocations_bill_idx").on(t.billId),
    check("supplier_credit_allocations_amount_chk", sql`${t.amount} > 0`),
  ],
);

/**
 * Supplier refunds: unused supplier credit (from a payment or a credit note)
 * paid back by the supplier. Posted at once (Dr bank / Cr payable); corrected
 * by voiding.
 */
export const supplierRefunds = mysqlTable(
  "supplier_refunds",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    refundNumber: int("refund_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", PAYMENT_STATUSES).notNull().default("posted"),
    supplierId: idRef("supplier_id")
      .notNull()
      .references(() => suppliers.id, { onDelete: "restrict" }),
    refundDate: date("refund_date", { mode: "string" }).notNull(),
    /** The cash or bank account the money came into. */
    depositAccountId: idRef("deposit_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    method: mysqlEnum("method", PAYMENT_METHODS).notNull().default("bank_transfer"),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    amount: money("amount"),
    /** The currency of the amount (NULL = base), the rate, and what moved through the bank in base currency. */
    currency: currencyCode(),
    exchangeRate: fxRate("exchange_rate").notNull().default("1.00000000"),
    baseAmount: money("base_amount"),
    /** What the refunded credit was carried at in base currency; the difference to baseAmount is the exchange gain or loss. */
    sourceBaseAmount: money("source_base_amount"),
    /** The credit being refunded: exactly one of these. */
    paymentId: idRef("payment_id").references(() => supplierPayments.id, { onDelete: "restrict" }),
    creditId: idRef("credit_id").references(() => supplierCredits.id, { onDelete: "restrict" }),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("supplier_refunds_company_number_uq").on(t.companyId, t.refundNumber),
    index("supplier_refunds_supplier_idx").on(t.supplierId),
    index("supplier_refunds_payment_idx").on(t.paymentId),
    index("supplier_refunds_credit_idx").on(t.creditId),
    check("supplier_refunds_amount_chk", sql`${t.amount} > 0`),
    check("supplier_refunds_source_chk", sql`(${t.paymentId} IS NULL) <> (${t.creditId} IS NULL)`),
    check(
      "supplier_refunds_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL AND ${t.voidedAt} IS NULL)
        OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

export type SupplierCredit = typeof supplierCredits.$inferSelect;
export type SupplierCreditLine = typeof supplierCreditLines.$inferSelect;
export type SupplierRefund = typeof supplierRefunds.$inferSelect;

// ---------------------------------------------------------------------------
// Recurring invoices: schedules that create draft invoices. Run n of a
// schedule falls on start date + n periods (clamped to month end), so dates
// never drift. Drafts post nothing until someone issues them.
// ---------------------------------------------------------------------------
export const RECURRING_FREQUENCIES = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type RecurringFrequency = (typeof RECURRING_FREQUENCIES)[number];
export const RECURRING_STATUSES = ["active", "paused", "finished"] as const;
export type RecurringStatus = (typeof RECURRING_STATUSES)[number];

export const recurringInvoices = mysqlTable(
  "recurring_invoices",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    customerId: idRef("customer_id")
      .notNull()
      .references(() => customers.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 200 }).notNull(),
    frequency: mysqlEnum("frequency", RECURRING_FREQUENCIES).notNull().default("monthly"),
    /** Every N periods (1 = every month for monthly). */
    intervalCount: smallint("interval_count", { unsigned: true }).notNull().default(1),
    startDate: date("start_date", { mode: "string" }).notNull(),
    endDate: date("end_date", { mode: "string" }),
    /** Index of the next run (runs created, or skipped while paused, so far). Run n falls on start + n periods. */
    runsCreated: int("runs_created", { unsigned: true }).notNull().default(0),
    /** The next run's date. NULL once the schedule has finished. */
    nextDate: date("next_date", { mode: "string" }),
    status: mysqlEnum("status", RECURRING_STATUSES).notNull().default("active"),
    dueDays: smallint("due_days", { unsigned: true }).notNull().default(30),
    reference: varchar("reference", { length: 100 }),
    notes: varchar("notes", { length: 2000 }),
    locationId: idRef("location_id").references((): AnyMySqlColumn => locations.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`)
      .$onUpdate(() => new Date()),
  },
  (t) => [
    index("recurring_invoices_company_next_idx").on(t.companyId, t.status, t.nextDate),
    index("recurring_invoices_customer_idx").on(t.customerId),
    check("recurring_invoices_interval_chk", sql`${t.intervalCount} BETWEEN 1 AND 52`),
    check("recurring_invoices_dates_chk", sql`${t.endDate} IS NULL OR ${t.endDate} >= ${t.startDate}`),
    check("recurring_invoices_due_chk", sql`${t.dueDays} <= 365`),
  ],
);

export const recurringInvoiceLines = mysqlTable(
  "recurring_invoice_lines",
  {
    id: pk(),
    recurringInvoiceId: idRef("recurring_invoice_id").notNull(),
    lineNo: smallint("line_no", { unsigned: true }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    quantity: decimal("quantity", { precision: 19, scale: 4, mode: "string" }).notNull(),
    unitPrice: decimal("unit_price", { precision: 19, scale: 4, mode: "string" }).notNull(),
    taxRate: decimal("tax_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** The tax code the rate came from. NULL: no tax, or a rate typed without a code. */
    taxCodeId: idRef("tax_code_id").references((): AnyMySqlColumn => taxCodes.id, { onDelete: "restrict" }),
    revenueAccountId: idRef("revenue_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    itemId: idRef("item_id").references((): AnyMySqlColumn => items.id, { onDelete: "restrict" }),
  },
  (t) => [
    // Named explicitly: the generated name is longer than MariaDB's 64 characters.
    foreignKey({
      name: "recurring_invoice_lines_schedule_fk",
      columns: [t.recurringInvoiceId],
      foreignColumns: [recurringInvoices.id],
    }).onDelete("cascade"),
    uniqueIndex("recurring_invoice_lines_line_uq").on(t.recurringInvoiceId, t.lineNo),
    check(
      "recurring_invoice_lines_values_chk",
      sql`${t.quantity} > 0 AND ${t.unitPrice} >= 0 AND ${t.taxRate} >= 0 AND ${t.taxRate} <= 100`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Emails sent for invoices and credit notes: every attempt, sent or failed.
// ---------------------------------------------------------------------------
export const EMAIL_STATUSES = ["sent", "failed"] as const;
export type EmailStatus = (typeof EMAIL_STATUSES)[number];

export const documentEmails = mysqlTable(
  "document_emails",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    invoiceId: idRef("invoice_id").references(() => invoices.id, { onDelete: "restrict" }),
    creditNoteId: idRef("credit_note_id").references(() => creditNotes.id, { onDelete: "restrict" }),
    /** Comma-separated recipients. */
    toAddresses: varchar("to_addresses", { length: 1300 }).notNull(),
    subject: varchar("subject", { length: 200 }).notNull(),
    message: varchar("message", { length: 5000 }).notNull(),
    status: mysqlEnum("status", EMAIL_STATUSES).notNull(),
    error: varchar("error", { length: 1000 }),
    messageId: varchar("message_id", { length: 255 }),
    sentBy: idRef("sent_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("document_emails_invoice_idx").on(t.invoiceId),
    index("document_emails_credit_note_idx").on(t.creditNoteId),
    check("document_emails_document_chk", sql`(${t.invoiceId} IS NULL) <> (${t.creditNoteId} IS NULL)`),
  ],
);

export type CreditNote = typeof creditNotes.$inferSelect;
export type CreditNoteLine = typeof creditNoteLines.$inferSelect;
export type CustomerRefund = typeof customerRefunds.$inferSelect;
export type RecurringInvoice = typeof recurringInvoices.$inferSelect;
export type RecurringInvoiceLine = typeof recurringInvoiceLines.$inferSelect;

// ---------------------------------------------------------------------------
// Banking: bank accounts, statement imports and reconciliation
// ---------------------------------------------------------------------------
// None of this is ledger data. "Cleared" and "matched" point at posted journal
// lines, which stay immutable.

export const BANK_ACCOUNT_KINDS = ["bank", "cash"] as const;
export type BankAccountKind = (typeof BANK_ACCOUNT_KINDS)[number];

/** A cash or bank ledger account that is reconciled and counts as cash in the cash flow statement. */
export const bankAccounts = mysqlTable(
  "bank_accounts",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    /** The ledger account: a postable, non-control asset that is not the receivable account. */
    accountId: idRef("account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    kind: mysqlEnum("kind", BANK_ACCOUNT_KINDS).notNull().default("bank"),
    bankName: varchar("bank_name", { length: 200 }),
    /** Last digits of the account number, to tell accounts apart. Never the full number. */
    numberTail: varchar("number_tail", { length: 4 }),
    /** The CSV column mapping last used for this account (see src/lib/banking/mapping.ts). */
    csvMapping: json("csv_mapping"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bank_accounts_account_uq").on(t.accountId),
    index("bank_accounts_company_idx").on(t.companyId),
  ],
);

export const RECONCILIATION_STATUSES = ["open", "completed"] as const;
export type ReconciliationStatus = (typeof RECONCILIATION_STATUSES)[number];

/** One bank statement being (or having been) agreed to the ledger. */
export const bankReconciliations = mysqlTable(
  "bank_reconciliations",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    bankAccountId: idRef("bank_account_id").notNull(),
    statementDate: date("statement_date", { mode: "string" }).notNull(),
    /** The closing balance of the previous completed reconciliation (0 for the first). */
    openingBalance: money("opening_balance"),
    /** The statement's closing balance; negative when overdrawn. */
    closingBalance: money("closing_balance"),
    status: mysqlEnum("status", RECONCILIATION_STATUSES).notNull().default("open"),
    notes: varchar("notes", { length: 1000 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    completedBy: idRef("completed_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    completedAt: datetime("completed_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("bank_recs_account_date_uq").on(t.bankAccountId, t.statementDate),
    foreignKey({ columns: [t.bankAccountId], foreignColumns: [bankAccounts.id], name: "bank_recs_account_fk" }).onDelete(
      "restrict",
    ),
    check(
      "bank_recs_status_chk",
      sql`(${t.status} = 'open' AND ${t.completedAt} IS NULL) OR (${t.status} = 'completed' AND ${t.completedAt} IS NOT NULL)`,
    ),
  ],
);

/** A ledger line cleared by a reconciliation. A line clears at most once. */
export const bankReconciliationLines = mysqlTable(
  "bank_reconciliation_lines",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    reconciliationId: idRef("reconciliation_id").notNull(),
    journalLineId: idRef("journal_line_id").notNull(),
  },
  (t) => [
    uniqueIndex("bank_rec_lines_line_uq").on(t.journalLineId),
    index("bank_rec_lines_rec_idx").on(t.reconciliationId),
    foreignKey({
      columns: [t.reconciliationId],
      foreignColumns: [bankReconciliations.id],
      name: "bank_rec_lines_rec_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.journalLineId],
      foreignColumns: [journalLines.id],
      name: "bank_rec_lines_line_fk",
    }).onDelete("restrict"),
  ],
);

export const bankStatementImports = mysqlTable(
  "bank_statement_imports",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    bankAccountId: idRef("bank_account_id").notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    rowsImported: int("rows_imported", { unsigned: true }).notNull().default(0),
    rowsSkipped: int("rows_skipped", { unsigned: true }).notNull().default(0),
    importedBy: idRef("imported_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("bank_imports_account_idx").on(t.bankAccountId),
    foreignKey({
      columns: [t.bankAccountId],
      foreignColumns: [bankAccounts.id],
      name: "bank_imports_account_fk",
    }).onDelete("restrict"),
  ],
);

/** A row of an imported bank statement: the bank's side, never ledger data. */
export const bankStatementLines = mysqlTable(
  "bank_statement_lines",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    bankAccountId: idRef("bank_account_id").notNull(),
    importId: idRef("import_id").notNull(),
    lineDate: date("line_date", { mode: "string" }).notNull(),
    description: varchar("description", { length: 500 }).notNull(),
    reference: varchar("reference", { length: 100 }),
    /** Signed: positive is money in, negative is money out. */
    amount: decimal("amount", { precision: 19, scale: 4, mode: "string" }).notNull(),
    /** SHA-256 of date, amount, description and reference; with occurrence it spots re-imported rows. */
    lineHash: char("line_hash", { length: 64 }).notNull(),
    /** 1 for the first identical row of the account, 2 for the second... */
    occurrence: int("occurrence", { unsigned: true }).notNull().default(1),
    /** The ledger line this row is matched to. A ledger line matches at most one row. */
    journalLineId: idRef("journal_line_id"),
    ignored: boolean("ignored").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("bank_lines_dedupe_uq").on(t.bankAccountId, t.lineHash, t.occurrence),
    uniqueIndex("bank_lines_journal_line_uq").on(t.journalLineId),
    index("bank_lines_account_date_idx").on(t.bankAccountId, t.lineDate),
    index("bank_lines_import_idx").on(t.importId),
    foreignKey({
      columns: [t.bankAccountId],
      foreignColumns: [bankAccounts.id],
      name: "bank_lines_account_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.importId],
      foreignColumns: [bankStatementImports.id],
      name: "bank_lines_import_fk",
    }).onDelete("restrict"),
    foreignKey({
      columns: [t.journalLineId],
      foreignColumns: [journalLines.id],
      name: "bank_lines_journal_line_fk",
    }).onDelete("restrict"),
    check("bank_lines_amount_chk", sql`${t.amount} <> 0`),
    check("bank_lines_ignored_chk", sql`NOT (${t.ignored} AND ${t.journalLineId} IS NOT NULL)`),
  ],
);

export type BankAccount = typeof bankAccounts.$inferSelect;
export type BankReconciliation = typeof bankReconciliations.$inferSelect;
export type BankStatementImport = typeof bankStatementImports.$inferSelect;
export type BankStatementLine = typeof bankStatementLines.$inferSelect;

// ---------------------------------------------------------------------------
// Currencies.
// The ledger is kept in the company's base currency. A company may also use
// foreign currencies: each customer, supplier and bank account has one.
// Documents keep their own amounts, the rate they were booked at and their
// base value; the rate table only proposes rates.
// ---------------------------------------------------------------------------

/** The foreign currencies a company uses (never its base currency). */
export const companyCurrencies = mysqlTable(
  "company_currencies",
  {
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    currency: currencyCode().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.companyId, t.currency] })],
);

/** Rate table: base currency units per 1 unit of the currency, from this date on. */
export const exchangeRates = mysqlTable(
  "exchange_rates",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    currency: currencyCode().notNull(),
    rateDate: date("rate_date", { mode: "string" }).notNull(),
    rate: fxRate("rate").notNull(),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("exchange_rates_uq").on(t.companyId, t.currency, t.rateDate),
    check("exchange_rates_rate_chk", sql`${t.rate} > 0`),
    foreignKey({
      columns: [t.companyId, t.currency],
      foreignColumns: [companyCurrencies.companyId, companyCurrencies.currency],
      name: "exchange_rates_currency_fk",
    }).onDelete("restrict"),
  ],
);

export const REVALUATION_STATUSES = ["posted", "void"] as const;
export type RevaluationStatus = (typeof REVALUATION_STATUSES)[number];
export const REVALUATION_KINDS = ["receivable", "payable", "bank"] as const;
export type RevaluationKind = (typeof REVALUATION_KINDS)[number];

/**
 * A revaluation of open foreign balances at a date's rates. The receivable
 * and payable adjustment is undone the next day; the bank adjustment stays.
 */
export const fxRevaluations = mysqlTable(
  "fx_revaluations",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    revaluationNumber: int("revaluation_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", REVALUATION_STATUSES).notNull().default("posted"),
    revaluationDate: date("revaluation_date", { mode: "string" }).notNull(),
    notes: varchar("notes", { length: 1000 }),
    /** Receivables and payables adjusted on the date, and the entry undoing it the next day. */
    openItemsEntryId: idRef("open_items_entry_id"),
    unwindEntryId: idRef("unwind_entry_id"),
    /** Foreign bank accounts adjusted on the date (not undone). */
    bankEntryId: idRef("bank_entry_id"),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("fx_revaluations_number_uq").on(t.companyId, t.revaluationNumber),
    index("fx_revaluations_date_idx").on(t.companyId, t.revaluationDate),
    foreignKey({ columns: [t.openItemsEntryId], foreignColumns: [journalEntries.id], name: "fx_reval_open_entry_fk" }).onDelete("restrict"),
    foreignKey({ columns: [t.unwindEntryId], foreignColumns: [journalEntries.id], name: "fx_reval_unwind_entry_fk" }).onDelete("restrict"),
    foreignKey({ columns: [t.bankEntryId], foreignColumns: [journalEntries.id], name: "fx_reval_bank_entry_fk" }).onDelete("restrict"),
    check(
      "fx_revaluations_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidedAt} IS NULL) OR (${t.status} = 'void' AND ${t.voidedAt} IS NOT NULL)`,
    ),
  ],
);

/** What a revaluation found and adjusted, per currency (and per bank account). */
export const fxRevaluationLines = mysqlTable(
  "fx_revaluation_lines",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    revaluationId: idRef("revaluation_id").notNull(),
    kind: mysqlEnum("kind", REVALUATION_KINDS).notNull(),
    currency: currencyCode().notNull(),
    bankAccountId: idRef("bank_account_id"),
    /** The open balance in the currency (payables as a positive amount owed). */
    foreignBalance: decimal("foreign_balance", { precision: 19, scale: 4, mode: "string" }).notNull(),
    rate: fxRate("rate").notNull(),
    /** Base value in the books before, and at the rate; adjustment = after - before. */
    baseBefore: decimal("base_before", { precision: 19, scale: 4, mode: "string" }).notNull(),
    baseAfter: decimal("base_after", { precision: 19, scale: 4, mode: "string" }).notNull(),
    adjustment: decimal("adjustment", { precision: 19, scale: 4, mode: "string" }).notNull(),
  },
  (t) => [
    index("fx_reval_lines_reval_idx").on(t.revaluationId),
    foreignKey({ columns: [t.revaluationId], foreignColumns: [fxRevaluations.id], name: "fx_reval_lines_reval_fk" }).onDelete("restrict"),
    foreignKey({ columns: [t.bankAccountId], foreignColumns: [bankAccounts.id], name: "fx_reval_lines_bank_fk" }).onDelete("restrict"),
    check("fx_reval_lines_rate_chk", sql`${t.rate} > 0`),
  ],
);

export type ExchangeRate = typeof exchangeRates.$inferSelect;
export type FxRevaluation = typeof fxRevaluations.$inferSelect;
export type FxRevaluationLine = typeof fxRevaluationLines.$inferSelect;

// ---------------------------------------------------------------------------
// Tax codes and the tax report.
// A tax code names a rate ("VAT 12%"). A document line keeps the code and its
// own copy of the rate, so a posted document never changes. Posting an
// invoice, credit note or bill writes immutable tax_transactions rows (one per
// tax code and rate, in base currency) in the same transaction as the journal
// entry; voiding writes the mirror rows on the void date. The tax report sums
// them and ties to the tax account. Triggers in the tax triggers migration
// enforce the same rules.
// ---------------------------------------------------------------------------
export const taxCodes = mysqlTable(
  "tax_codes",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    /** Short label picked on document lines, e.g. "VAT12". */
    code: varchar("code", { length: 20 }).notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    /** Percent, e.g. 12.0000 for 12%. Fixed once the code is on a posted document. */
    rate: decimal("rate", { precision: 7, scale: 4, mode: "string" }).notNull(),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("tax_codes_company_code_uq").on(t.companyId, t.code),
    check("tax_codes_rate_chk", sql`${t.rate} >= 0 AND ${t.rate} <= 100`),
  ],
);

/** Sales are tax charged to customers (output tax); purchases are tax on bills, reclaimed (input tax). */
export const TAX_SIDES = ["sale", "purchase"] as const;
export type TaxSide = (typeof TAX_SIDES)[number];

export const taxTransactions = mysqlTable(
  "tax_transactions",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    /** The date of the journal entry: the document's date, or the void date for the mirror rows. */
    taxDate: date("tax_date", { mode: "string" }).notNull(),
    side: mysqlEnum("side", TAX_SIDES).notNull(),
    taxCodeId: idRef("tax_code_id").references(() => taxCodes.id, { onDelete: "restrict" }),
    /** The rate on the document's lines (percent). */
    rate: decimal("rate", { precision: 7, scale: 4, mode: "string" }).notNull(),
    /** Base currency, signed: invoices and bills positive, credit notes (customer and supplier) and voids negative. */
    net: money("net"),
    tax: money("tax"),
    /** The account the tax was posted to (NULL when there is no tax). */
    accountId: idRef("account_id").references(() => accounts.id, { onDelete: "restrict" }),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    invoiceId: idRef("invoice_id").references(() => invoices.id, { onDelete: "restrict" }),
    creditNoteId: idRef("credit_note_id").references(() => creditNotes.id, { onDelete: "restrict" }),
    billId: idRef("bill_id").references(() => bills.id, { onDelete: "restrict" }),
    supplierCreditId: idRef("supplier_credit_id").references(() => supplierCredits.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("tax_transactions_company_date_idx").on(t.companyId, t.taxDate),
    index("tax_transactions_entry_idx").on(t.journalEntryId),
    index("tax_transactions_invoice_idx").on(t.invoiceId),
    index("tax_transactions_credit_note_idx").on(t.creditNoteId),
    index("tax_transactions_bill_idx").on(t.billId),
    index("tax_transactions_supplier_credit_idx").on(t.supplierCreditId),
    index("tax_transactions_code_idx").on(t.taxCodeId),
    check("tax_transactions_rate_chk", sql`${t.rate} >= 0 AND ${t.rate} <= 100`),
    check(
      "tax_transactions_document_chk",
      sql`(${t.invoiceId} IS NOT NULL) + (${t.creditNoteId} IS NOT NULL) + (${t.billId} IS NOT NULL) + (${t.supplierCreditId} IS NOT NULL) = 1
        AND (${t.side} = 'purchase') = (${t.billId} IS NOT NULL OR ${t.supplierCreditId} IS NOT NULL)`,
    ),
    check("tax_transactions_account_chk", sql`${t.tax} = 0 OR ${t.accountId} IS NOT NULL`),
  ],
);

export type TaxCode = typeof taxCodes.$inferSelect;
export type TaxTransaction = typeof taxTransactions.$inferSelect;

// ---------------------------------------------------------------------------
// Opening balances: the account balances brought over from another system.
// Posted at once as one journal entry, balanced against the company's opening
// balance account; corrected by voiding. Receivables and payables come over
// as opening invoices, bills and credit notes (`is_opening`), and stock as
// opening stock, so they are never part of this entry.
// ---------------------------------------------------------------------------
export const OPENING_BALANCE_STATUSES = ["posted", "void"] as const;
export type OpeningBalanceStatus = (typeof OPENING_BALANCE_STATUSES)[number];

export const openingBalances = mysqlTable(
  "opening_balances",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    status: mysqlEnum("status", OPENING_BALANCE_STATUSES).notNull().default("posted"),
    openingDate: date("opening_date", { mode: "string" }).notNull(),
    notes: varchar("notes", { length: 1000 }),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("opening_balances_entry_uq").on(t.journalEntryId),
    index("opening_balances_company_idx").on(t.companyId, t.openingDate),
    check(
      "opening_balances_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL) OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL)`,
    ),
  ],
);

export type OpeningBalance = typeof openingBalances.$inferSelect;

// ---------------------------------------------------------------------------
// Fixed assets and depreciation (src/lib/assets).
// The register is a subledger of the asset and accumulated depreciation
// accounts: adding an asset posts nothing (its purchase is already in the
// books), a depreciation run posts Dr depreciation expense / Cr accumulated
// depreciation per class. Runs are born posted, immutable and corrected by
// voiding the latest. Triggers in the fixed asset triggers migration enforce
// the same rules.
// ---------------------------------------------------------------------------

/** A kind of asset ("Office equipment"): its yearly rate and the three accounts it uses. */
export const assetClasses = mysqlTable(
  "asset_classes",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 120 }).notNull(),
    /** Straight line, in percent of cost per year (20 = five years). 0 for assets that are not depreciated, such as land. */
    rate: decimal("rate", { precision: 7, scale: 4, mode: "string" }).notNull(),
    /** Where the cost of these assets sits. */
    assetAccountId: idRef("asset_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    /** The contra account a run credits. */
    accumulatedAccountId: idRef("accumulated_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    /** The expense account a run debits. */
    expenseAccountId: idRef("expense_account_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "restrict" }),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("asset_classes_name_uq").on(t.companyId, t.name),
    check("asset_classes_rate_chk", sql`${t.rate} >= 0 AND ${t.rate} <= 100`),
    check("asset_classes_accounts_chk", sql`${t.assetAccountId} <> ${t.accumulatedAccountId}`),
  ],
);

/** One asset in the register. */
export const fixedAssets = mysqlTable(
  "fixed_assets",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    classId: idRef("class_id")
      .notNull()
      .references(() => assetClasses.id, { onDelete: "restrict" }),
    name: varchar("name", { length: 200 }).notNull(),
    /** A tag or serial number. */
    reference: varchar("reference", { length: 100 }),
    acquiredDate: date("acquired_date", { mode: "string" }).notNull(),
    cost: money("cost"),
    /** The first month this register charges; later than the purchase for an asset brought over part-depreciated. */
    depreciationStartDate: date("depreciation_start_date", { mode: "string" }).notNull(),
    /** Depreciation already charged in another system before the start date. */
    openingAccumulated: money("opening_accumulated"),
    /** Sold or scrapped: it leaves the register on this date and is not depreciated from that month on. */
    disposedDate: date("disposed_date", { mode: "string" }),
    notes: varchar("notes", { length: 1000 }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("fixed_assets_company_idx").on(t.companyId, t.classId),
    check("fixed_assets_cost_chk", sql`${t.cost} > 0`),
    check("fixed_assets_opening_chk", sql`${t.openingAccumulated} >= 0 AND ${t.openingAccumulated} <= ${t.cost}`),
    check("fixed_assets_start_chk", sql`${t.depreciationStartDate} >= ${t.acquiredDate}`),
    check("fixed_assets_disposed_chk", sql`${t.disposedDate} IS NULL OR ${t.disposedDate} >= ${t.acquiredDate}`),
  ],
);

export const DEPRECIATION_RUN_STATUSES = ["posted", "void"] as const;
export type DepreciationRunStatus = (typeof DEPRECIATION_RUN_STATUSES)[number];

/** A depreciation run up to a month end: one journal entry, one line per asset charged. */
export const depreciationRuns = mysqlTable(
  "depreciation_runs",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    runNumber: int("run_number", { unsigned: true }).notNull(),
    status: mysqlEnum("status", DEPRECIATION_RUN_STATUSES).notNull().default("posted"),
    /** Always the last day of a month. */
    runDate: date("run_date", { mode: "string" }).notNull(),
    notes: varchar("notes", { length: 1000 }),
    journalEntryId: idRef("journal_entry_id")
      .notNull()
      .references(() => journalEntries.id, { onDelete: "restrict" }),
    voidEntryId: idRef("void_entry_id").references(() => journalEntries.id, { onDelete: "restrict" }),
    createdBy: idRef("created_by").references(() => users.id, { onDelete: "restrict" }),
    voidedBy: idRef("voided_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    voidedAt: datetime("voided_at", { mode: "date", fsp: 3 }),
  },
  (t) => [
    uniqueIndex("depreciation_runs_number_uq").on(t.companyId, t.runNumber),
    uniqueIndex("depreciation_runs_entry_uq").on(t.journalEntryId),
    index("depreciation_runs_date_idx").on(t.companyId, t.runDate),
    check(
      "depreciation_runs_status_chk",
      sql`(${t.status} = 'posted' AND ${t.voidEntryId} IS NULL) OR (${t.status} = 'void' AND ${t.voidEntryId} IS NOT NULL)`,
    ),
  ],
);

/** What a run charged on one asset. */
export const depreciationRunLines = mysqlTable(
  "depreciation_run_lines",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    runId: idRef("run_id")
      .notNull()
      .references(() => depreciationRuns.id, { onDelete: "restrict" }),
    assetId: idRef("asset_id")
      .notNull()
      .references(() => fixedAssets.id, { onDelete: "restrict" }),
    amount: money("amount"),
  },
  (t) => [
    uniqueIndex("depreciation_run_lines_asset_uq").on(t.runId, t.assetId),
    index("depreciation_run_lines_asset_idx").on(t.assetId),
    check("depreciation_run_lines_amount_chk", sql`${t.amount} > 0`),
  ],
);

export type AssetClass = typeof assetClasses.$inferSelect;
export type FixedAsset = typeof fixedAssets.$inferSelect;
export type DepreciationRun = typeof depreciationRuns.$inferSelect;
export type DepreciationRunLine = typeof depreciationRunLines.$inferSelect;

// ---------------------------------------------------------------------------
// Tax & zakat estimate
// ---------------------------------------------------------------------------

/**
 * What a company typed into the tax & zakat estimate of one year, kept so it
 * is not retyped. It is a calculator's input only: nothing is posted from it
 * and no report reads it. The profit is read from the ledger every time.
 */
export const taxEstimates = mysqlTable(
  "tax_estimates",
  {
    id: pk(),
    companyId: idRef("company_id")
      .notNull()
      .references(() => companies.id, { onDelete: "restrict" }),
    year: int("year", { unsigned: true }).notNull(),
    /** Zakat as a percent of the year's profit. */
    zakatRate: decimal("zakat_rate", { precision: 7, scale: 4, mode: "string" }).notNull().default("0.0000"),
    /** Relief key -> what was typed (an amount or a count), see src/lib/tax-estimate/reliefs.ts. */
    reliefs: json("reliefs").$type<Record<string, string>>().notNull(),
    /** The tax worked out from the year's rate table, typed by the user. */
    taxCharged: money("tax_charged"),
    zakatPaid: money("zakat_paid"),
    updatedBy: idRef("updated_by").references(() => users.id, { onDelete: "restrict" }),
    updatedAt: datetime("updated_at", { mode: "date", fsp: 3 })
      .notNull()
      .default(sql`CURRENT_TIMESTAMP(3)`),
  },
  (t) => [
    uniqueIndex("tax_estimates_year_uq").on(t.companyId, t.year),
    check("tax_estimates_year_chk", sql`${t.year} BETWEEN 1900 AND 9999`),
    check("tax_estimates_rate_chk", sql`${t.zakatRate} >= 0 AND ${t.zakatRate} <= 100`),
    check("tax_estimates_amounts_chk", sql`${t.taxCharged} >= 0 AND ${t.zakatPaid} >= 0`),
  ],
);

export type TaxEstimate = typeof taxEstimates.$inferSelect;
