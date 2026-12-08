import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { suppliers, type Supplier } from "@/db/schema";
import { resolveCurrency } from "@/lib/currency/currencies";
import { writeAudit } from "@/lib/ledger/audit";
import { lockCompany } from "@/lib/ledger/entries";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";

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
  /**
   * The currency everything of this supplier is in. Blank or the base
   * currency = base; left out on an edit = unchanged.
   */
  currency: z.string().trim().max(3).nullish(),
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

/** True once a supplier has any document: bills, stock receipts, payments or credit notes. */
export async function supplierHasDocuments(db: Executor, companyId: number, id: number): Promise<boolean> {
  const [row] = await db
    .select({
      used: sql<number>`(EXISTS (SELECT 1 FROM bills d WHERE d.supplier_id = ${id})
        OR EXISTS (SELECT 1 FROM stock_receipts d WHERE d.supplier_id = ${id})
        OR EXISTS (SELECT 1 FROM supplier_payments d WHERE d.supplier_id = ${id})
        OR EXISTS (SELECT 1 FROM supplier_credits d WHERE d.supplier_id = ${id}))`,
    })
    .from(suppliers)
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, id)));
  return Number(row?.used ?? 0) === 1;
}

export async function createSupplier(db: Executor, companyId: number, input: SupplierInput): Promise<Supplier> {
  const data = parse(input);
  const id = await runTx(db, async (tx) => {
    const currency = await resolveCurrency(tx, companyId, data.currency);
    const [{ id }] = await tx
      .insert(suppliers)
      .values({ ...data, currency, companyId })
      .$returningId();
    await writeAudit(tx, {
      companyId,
      entityType: "supplier",
      entityId: id,
      action: "create",
      details: { name: data.name, ...(currency ? { currency } : {}) },
    });
    return id;
  });
  return getSupplier(db, companyId, id);
}

export async function updateSupplier(
  db: Executor,
  companyId: number,
  id: number,
  input: SupplierInput & { isActive?: boolean },
): Promise<Supplier> {
  const data = parse(input);
  await runTx(db, async (tx) => {
    // Documents are created under the company lock, so the currency can't change under one.
    await lockCompany(tx, companyId);
    const current = await getSupplier(tx, companyId, id);
    const currency = data.currency === undefined ? current.currency : await resolveCurrency(tx, companyId, data.currency);
    if (currency !== current.currency && (await supplierHasDocuments(tx, companyId, id))) {
      throw new LedgerError(
        "VALIDATION",
        "This supplier already has bills, receipts, payments or credit notes, so their currency can't change. Create a new supplier for the other currency.",
      );
    }
    await tx
      .update(suppliers)
      .set({ ...data, currency, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
      .where(and(eq(suppliers.companyId, companyId), eq(suppliers.id, id)));
    await writeAudit(tx, {
      companyId,
      entityType: "supplier",
      entityId: id,
      action: "update",
      details: { name: data.name, ...(currency !== current.currency ? { currency: currency ?? "base" } : {}) },
    });
  });
  return getSupplier(db, companyId, id);
}
