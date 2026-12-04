import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { customers, type Customer } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";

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

export async function createCustomer(db: Executor, companyId: number, input: CustomerInput): Promise<Customer> {
  const data = parse(input);
  const [{ id }] = await db
    .insert(customers)
    .values({ ...data, companyId })
    .$returningId();
  await writeAudit(db, { companyId, entityType: "customer", entityId: id, action: "create", details: { name: data.name } });
  return getCustomer(db, companyId, id);
}

/** Edits a customer. Issued invoices keep their history; only future invoices see changes. */
export async function updateCustomer(
  db: Executor,
  companyId: number,
  id: number,
  input: CustomerInput & { isActive?: boolean },
): Promise<Customer> {
  await getCustomer(db, companyId, id);
  const data = parse(input);
  await db
    .update(customers)
    .set({ ...data, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
    .where(and(eq(customers.companyId, companyId), eq(customers.id, id)));
  await writeAudit(db, { companyId, entityType: "customer", entityId: id, action: "update", details: { name: data.name } });
  return getCustomer(db, companyId, id);
}
