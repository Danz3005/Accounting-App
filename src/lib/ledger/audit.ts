import { MULTI_CURRENCY_ENABLED } from "@/lib/currency/enabled";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Executor } from "@/db";
import { and, desc, eq, gte, lt, lte, sql, type SQL } from "drizzle-orm";
import { auditLog } from "@/db/schema";
import { isIsoDate } from "@/lib/dates";
import { LedgerError } from "./errors";

/** The signed-in user a piece of work is done for. */
export interface Actor {
  userId: number;
  email: string;
}

const actorStorage = new AsyncLocalStorage<Actor>();

/**
 * Runs fn on behalf of a user. Every audit row and journal entry written
 * inside records that user, without threading it through each call.
 */
export function runAs<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
  return actorStorage.run(actor, fn);
}

/** The user the current work is done for, if any (scripts and seeds have none). */
export function currentActor(): Actor | undefined {
  return actorStorage.getStore();
}

/** Every kind of record the audit log talks about. */
export const AUDIT_ENTITY_TYPES = [
  "account",
  "journal_entry",
  "fiscal_period",
  "company",
  "customer",
  "invoice",
  "credit_note",
  "customer_payment",
  "customer_refund",
  "recurring_invoice",
  "bill",
  "supplier_payment",
  "supplier_credit",
  "supplier_refund",
  "item",
  "location",
  "supplier",
  "stock_receipt",
  "stock_adjustment",
  "stock_transfer",
  // Banking was removed; its audit rows stay readable.
  "bank_account",
  "bank_reconciliation",
  "bank_statement_import",
  "exchange_rate",
  "fx_revaluation",
  "tax_code",
  "opening_balance",
  "asset_class",
  "fixed_asset",
  "depreciation_run",
  "tax_estimate",
  "file",
] as const;
export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

export const AUDIT_ENTITY_LABELS: Record<AuditEntityType, string> = {
  account: "Account",
  journal_entry: "Journal entry",
  fiscal_period: "Fiscal period",
  company: "Company",
  customer: "Customer",
  invoice: "Invoice",
  credit_note: "Credit note",
  customer_payment: "Payment",
  customer_refund: "Refund",
  recurring_invoice: "Recurring invoice",
  bill: "Bill",
  supplier_payment: "Supplier payment",
  supplier_credit: "Supplier credit note",
  supplier_refund: "Supplier refund",
  item: "Product or service",
  location: "Location",
  supplier: "Supplier",
  stock_receipt: "Stock receipt",
  stock_adjustment: "Stock adjustment",
  stock_transfer: "Stock transfer",
  bank_account: "Bank account",
  bank_reconciliation: "Bank reconciliation",
  bank_statement_import: "Statement import",
  exchange_rate: "Exchange rate",
  fx_revaluation: "Revaluation",
  tax_code: "Tax code",
  opening_balance: "Opening balances",
  asset_class: "Asset class",
  fixed_asset: "Fixed asset",
  depreciation_run: "Depreciation run",
  tax_estimate: "Tax & zakat estimate",
  file: "File",
};

export async function writeAudit(
  db: Executor,
  entry: {
    companyId: number;
    entityType: AuditEntityType;
    entityId: number;
    action: string;
    details?: Record<string, unknown>;
  },
): Promise<void> {
  const actor = currentActor();
  await db.insert(auditLog).values({
    companyId: entry.companyId,
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    actorUserId: actor?.userId ?? null,
    actor: actor?.email ?? null,
    details: entry.details ?? null,
  });
}

/** The page that shows an audited record, if it has one. */
export function auditEntityHref(entityType: string, entityId: number): string | null {
  switch (entityType as AuditEntityType) {
    case "account":
      return `/accounts/${entityId}`;
    case "journal_entry":
      return `/journal/${entityId}`;
    case "fiscal_period":
      return "/periods";
    case "company":
      return "/settings/features";
    case "customer":
      return `/customers/${entityId}`;
    case "invoice":
      return `/invoices/${entityId}`;
    case "credit_note":
      return `/credit-notes/${entityId}`;
    case "customer_payment":
      return `/payments/${entityId}`;
    case "customer_refund":
      return `/refunds/${entityId}`;
    case "recurring_invoice":
      return `/invoices/recurring/${entityId}`;
    case "bill":
      return `/bills/${entityId}`;
    case "supplier_payment":
      return `/supplier-payments/${entityId}`;
    case "supplier_credit":
      return `/supplier-credits/${entityId}`;
    case "supplier_refund":
      return `/supplier-refunds/${entityId}`;
    case "item":
      return CATALOG_ENABLED ? `/items/${entityId}` : null;
    case "location":
      return INVENTORY_ENABLED ? "/inventory/locations" : null;
    case "supplier":
      return `/suppliers/${entityId}`;
    case "stock_receipt":
      return INVENTORY_ENABLED ? `/inventory/receipts/${entityId}` : null;
    case "stock_adjustment":
      return INVENTORY_ENABLED ? `/inventory/adjustments/${entityId}` : null;
    case "stock_transfer":
      return INVENTORY_ENABLED ? `/inventory/transfers/${entityId}` : null;
    case "exchange_rate":
      return MULTI_CURRENCY_ENABLED ? "/settings/currencies" : null;
    case "fx_revaluation":
      return MULTI_CURRENCY_ENABLED ? `/revaluation/${entityId}` : null;
    case "tax_code":
      return "/settings/tax-codes";
    case "opening_balance":
      return "/settings/opening-balances";
    case "asset_class":
      return "/assets/classes";
    case "fixed_asset":
      return `/assets/${entityId}`;
    case "depreciation_run":
      return `/assets/depreciation/${entityId}`;
    case "tax_estimate":
      return "/reports/tax-zakat";
    default:
      return null;
  }
}

export interface AuditRow {
  id: number;
  createdAt: Date;
  actorUserId: number | null;
  actor: string | null;
  entityType: string;
  entityId: number;
  action: string;
  details: unknown;
}

/**
 * The company's audit log, newest first, a page at a time. Pass the last
 * page's nextCursor as cursor for the next (older) page. Dates filter on the
 * day the change was made (UTC).
 */
export async function listAuditLog(
  db: Executor,
  companyId: number,
  opts: {
    entityType?: string;
    actorUserId?: number;
    from?: string;
    to?: string;
    cursor?: number;
    limit?: number;
  } = {},
): Promise<{ rows: AuditRow[]; nextCursor: number | null }> {
  if ((opts.from && !isIsoDate(opts.from)) || (opts.to && !isIsoDate(opts.to))) {
    throw new LedgerError("VALIDATION", "Enter a valid date range.");
  }
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 500);
  const conds: SQL[] = [eq(auditLog.companyId, companyId)];
  if (opts.entityType) conds.push(eq(auditLog.entityType, opts.entityType));
  if (opts.actorUserId) conds.push(eq(auditLog.actorUserId, opts.actorUserId));
  if (opts.from) conds.push(gte(auditLog.createdAt, new Date(`${opts.from}T00:00:00Z`)));
  if (opts.to) conds.push(lte(auditLog.createdAt, new Date(`${opts.to}T23:59:59.999Z`)));
  if (opts.cursor) conds.push(lt(auditLog.id, opts.cursor));
  const rows = await db
    .select()
    .from(auditLog)
    .where(and(...conds))
    .orderBy(desc(auditLog.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    rows: page.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      actorUserId: r.actorUserId,
      actor: r.actor,
      entityType: r.entityType,
      entityId: r.entityId,
      action: r.action,
      details: r.details,
    })),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

/** The people who appear in the company's audit log, for a filter. */
export async function auditActors(db: Executor, companyId: number) {
  return db
    .select({ actorUserId: auditLog.actorUserId, actor: sql<string | null>`MAX(${auditLog.actor})` })
    .from(auditLog)
    .where(eq(auditLog.companyId, companyId))
    .groupBy(auditLog.actorUserId);
}

/** Short "key: value" text for an audit row's details. */
export function formatAuditDetails(details: unknown): string {
  if (details === null || details === undefined) return "";
  if (typeof details !== "object") return String(details);
  return Object.entries(details as Record<string, unknown>)
    .map(([k, v]) => `${k}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : String(v)}`)
    .join(" · ");
}
