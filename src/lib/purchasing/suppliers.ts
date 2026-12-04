import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { suppliers, type Supplier } from "@/db/schema";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";

// Suppliers: who the company buys from. Used by bills and supplier payments
// (every company) and by stock receipts (inventory module).

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null);

const supplierInput = z.object({
  name: z.string().trim().min(1, "Supplier name is required").max(200),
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
  /** Blank keeps the default (30 days) or the current terms. */
  paymentTermsDays: z.preprocess(
    (v) => (v === "" || v === null ? undefined : v),
    z.coerce
      .number({ message: "Payment terms must be a number of days" })
      .int("Payment terms must be a whole number of days")
      .min(0, "Payment terms can't be negative")
      .max(365, "Payment terms can be at most 365 days")
      .optional(),
  ),
});
export type SupplierInput = z.input<typeof supplierInput>;

function parse(input: SupplierInput) {
  const r = supplierInput.safeParse(input);
  if (!r.success) throw new LedgerError("VALIDATION", r.error.issues[0].message);
  return r.data;
}

export async function listSuppliers(
  db: Executor,
  companyId: number,
  opts: { activeOnly?: boolean } = {},
): Promise<Supplier[]> {
  const conds = [eq(suppliers.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(suppliers.isActive, true));
  return db
    .select()
    .from(suppliers)
    .where(and(...conds))
    .orderBy(asc(suppliers.name));
}

export async function getSupplier(db: Executor, companyId: number, id: number): Promise<Supplier> {
  const [row] = await db
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", `Supplier ${id} not found.`);
  return row;
}

export async function createSupplier(db: Executor, companyId: number, input: SupplierInput): Promise<Supplier> {
  const data = parse(input);
  const [{ id }] = await db
    .insert(suppliers)
    .values({ ...data, companyId })
    .$returningId();
  await writeAudit(db, { companyId, entityType: "supplier", entityId: id, action: "create", details: { name: data.name } });
  return getSupplier(db, companyId, id);
}

export async function updateSupplier(
  db: Executor,
  companyId: number,
  id: number,
  input: SupplierInput & { isActive?: boolean },
): Promise<Supplier> {
  await getSupplier(db, companyId, id);
  const data = parse(input);
  await db
    .update(suppliers)
    .set({ ...data, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, id)));
  await writeAudit(db, { companyId, entityType: "supplier", entityId: id, action: "update", details: { name: data.name } });
  return getSupplier(db, companyId, id);
}
