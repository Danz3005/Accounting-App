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
  smallint,
  uniqueIndex,
  varchar,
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

// ---------------------------------------------------------------------------
// Companies. Every ledger row belongs to exactly one company.
// ---------------------------------------------------------------------------
export const companies = mysqlTable("companies", {
  id: pk(),
  name: varchar("name", { length: 200 }).notNull(),
  baseCurrency: char("base_currency", { length: 3 }).notNull().default("USD"),
  /** Next gapless journal number. Locked FOR UPDATE while posting. */
  nextEntryNumber: int("next_entry_number", { unsigned: true }).notNull().default(1),
  createdAt: createdAt(),
});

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
    /** Who did it. NULL until authentication exists. */
    actor: varchar("actor", { length: 200 }),
    details: json("details"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_entity_idx").on(t.companyId, t.entityType, t.entityId)],
);

export type Company = typeof companies.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type FiscalPeriod = typeof fiscalPeriods.$inferSelect;
export type JournalEntry = typeof journalEntries.$inferSelect;
export type JournalLine = typeof journalLines.$inferSelect;
