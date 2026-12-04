import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { itemStock, locations, type Location } from "@/db/schema";
import { requireFeature } from "@/lib/features";
import { writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";

const locationInput = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .min(1, "Location code is required")
    .max(20)
    .regex(/^[A-Z0-9][A-Z0-9_-]*$/, "Use letters, digits, - or _ for the code"),
  name: z.string().trim().min(1, "Location name is required").max(100),
});
export type LocationInput = z.input<typeof locationInput>;

function parse(input: LocationInput) {
  const r = locationInput.safeParse(input);
  if (!r.success) throw new LedgerError("VALIDATION", r.error.issues[0].message);
  return r.data;
}

export async function listLocations(
  db: Executor,
  companyId: number,
  opts: { activeOnly?: boolean } = {},
): Promise<Location[]> {
  const conds = [eq(locations.companyId, companyId)];
  if (opts.activeOnly) conds.push(eq(locations.isActive, true));
  return db
    .select()
    .from(locations)
    .where(and(...conds))
    .orderBy(asc(locations.code));
}

export async function getLocation(db: Executor, companyId: number, id: number): Promise<Location> {
  const [row] = await db
    .select()
    .from(locations)
    .where(and(eq(locations.companyId, companyId), eq(locations.id, id)));
  if (!row) throw new LedgerError("NOT_FOUND", `Location ${id} not found.`);
  return row;
}

/** An active location of this company, or a VALIDATION error. */
export async function assertActiveLocation(db: Executor, companyId: number, id: number | null | undefined) {
  if (!id) throw new LedgerError("VALIDATION", "Choose a location.");
  const loc = await getLocation(db, companyId, id).catch(() => null);
  if (!loc) throw new LedgerError("VALIDATION", "Choose a location.");
  if (!loc.isActive) throw new LedgerError("VALIDATION", `${loc.name} is inactive.`);
  return loc;
}

export async function createLocation(db: Executor, companyId: number, input: LocationInput): Promise<Location> {
  await requireFeature(db, companyId, "inventory");
  const data = parse(input);
  const id = await runTx(db, async (tx) => {
    const [{ id }] = await tx
      .insert(locations)
      .values({ ...data, companyId })
      .$returningId();
    await writeAudit(tx, { companyId, entityType: "location", entityId: id, action: "create", details: data });
    return id;
  });
  return getLocation(db, companyId, id);
}

export async function updateLocation(
  db: Executor,
  companyId: number,
  id: number,
  input: { name: string; isActive?: boolean },
): Promise<Location> {
  await requireFeature(db, companyId, "inventory");
  const current = await getLocation(db, companyId, id);
  const name = parse({ code: current.code, name: input.name }).name;
  if (input.isActive === false && current.isActive) {
    const [stocked] = await db
      .select({ itemId: itemStock.itemId })
      .from(itemStock)
      .where(and(eq(itemStock.locationId, id), gt(itemStock.quantity, "0")));
    if (stocked) throw new LedgerError("VALIDATION", `${current.name} still holds stock. Transfer or adjust it out first.`);
    const active = await listLocations(db, companyId, { activeOnly: true });
    if (active.length <= 1) throw new LedgerError("VALIDATION", "Keep at least one active location.");
  }
  await db
    .update(locations)
    .set({ name, ...(input.isActive === undefined ? {} : { isActive: input.isActive }) })
    .where(and(eq(locations.companyId, companyId), eq(locations.id, id)));
  await writeAudit(db, { companyId, entityType: "location", entityId: id, action: "update", details: input });
  return getLocation(db, companyId, id);
}
