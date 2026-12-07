import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { customers, type Customer } from "@/db/schema";
import { resolveCurrency } from "@/lib/currency/currencies";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const customerInput = z.object({
  name: z.string().trim().min(1, "Customer name is required").max(200),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .nullish()
    .transform((v) => v || null)
    .refine((v) => v === null || z.email().safeParse(v).success, "Enter a valid email address"),
  phone: optionalText(50),
  address: optionalText(1000),
  taxId: optionalText(50),
  /**
   * The currency everything of this customer is in. Blank or the base
   * currency = base; left out on an edit = unchanged.
   */
  currency: z.string().trim().max(3).nullish(),
});
export type CustomerInput = z.input<typeof customerInput>;

function parse(input: CustomerInput) {
  const r = customerInput.safeParse(input);
  if (!r.success) throw new LedgerError("VALIDATION", r.error.issues[0].message);
  return r.data;
}

export async function listCustomers(
  db: Executor,
  companyId: number,
  opts: { activeOnly?: boolean } = {},
): Promise<Customer[]> {
  const conds = [eq(customers.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(customers.isActive, true));
  return db
    .select()
    .from(customers)
    .where(and(...conds))
    .orderBy(asc(customers.name));
}

export async function getCustomer(db: Executor, companyId: number, id: number): Promise<Customer> {
  const [row] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", `Customer ${id} not found.`);
  return row;
}

/** True once a customer has any document: invoices, credit notes, payments, refunds or recurring schedules. */
export async function customerHasDocuments(db: Executor, companyId: number, id: number): Promise<boolean> {
  const [row] = await db
    .select({
      used: sql<number>`(EXISTS (SELECT 1 FROM invoices d WHERE d.customer_id = ${id})
        OR EXISTS (SELECT 1 FROM credit_notes d WHERE d.customer_id = ${id})
        OR EXISTS (SELECT 1 FROM customer_payments d WHERE d.customer_id = ${id})
        OR EXISTS (SELECT 1 FROM customer_refunds d WHERE d.customer_id = ${id})
        OR EXISTS (SELECT 1 FROM recurring_invoices d WHERE d.customer_id = ${id}))`,
    })
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.id, id)));
  return Number(row?.used ?? 0) === 1;
}

export async function createCustomer(db: Executor, companyId: number, input: CustomerInput): Promise<Customer> {
  const data = parse(input);
  const id = await runTx(db, async (tx) => {
    const currency = await resolveCurrency(tx, companyId, data.currency);
    const [{ id }] = await tx
      .insert(customers)
      .values({ ...data, currency, companyId })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "customer",
      entityId: id,
      action: "create",
      details: { name: data.name, ...(currency ? { currency } : {}) },
    });
    return id;
  });
  return getCustomer(db, companyId, id);
}

/** Edits a customer. Issued invoices keep their history; only future invoices see changes. */
export async function updateCustomer(
  db: Executor,
  companyId: number,
  id: number,
  input: CustomerInput & { isActive?: boolean },
): Promise<Customer> {
  const data = parse(input);
  await runTx(db, async (tx) => {
    // Documents are created under the company lock, so the currency can't change under one.
    await lockCompany(tx, companyId);
    const current = await getCustomer(tx, companyId, id);
    const currency = data.currency === undefined ? current.currency : await resolveCurrency(tx, companyId, data.currency);
    if (currency !== current.currency && (await customerHasDocuments(tx, companyId, id))) {
      throw new LedgerError(
        "VALIDATION",
        "This customer already has invoices, payments or other documents, so their currency can't change. Create a new customer for the other currency.",
      );
    }
    await tx
      .update(customers)
      .set({ ...data, currency, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
      .where(and(eq(customers.companyId, companyId), eq(customers.id, id)));
    await writeAudit(tx, {
      companyId,
      entityType: "customer",
      entityId: id,
      action: "update",
      details: { name: data.name, ...(currency !== current.currency ? { currency: currency ?? "base" } : {}) },
    });
  });
  return getCustomer(db, companyId, id);
}
