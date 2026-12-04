import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { companies, type Company } from "@/db/schema";
import { writeAudit } from "./audit";
import { LedgerError } from "./errors";

const companyInput = z.object({
  name: z.string().trim().min(1, "Company name is required").max(200),
  baseCurrency: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{3}$/, "Currency must be a 3-letter ISO code")
    .default("USD"),
});

export async function createCompany(db: Executor, input: z.input<typeof companyInput>): Promise<Company> {
  const data = companyInput.parse(input);
  const [{ id }] = await db.insert(companies).values(data).$returningId();
  await writeAudit(db, { companyId: id, entityType: "company", entityId: id, action: "create", details: data });
  return getCompany(db, id);
}

export async function getCompany(db: Executor, id: number): Promise<Company> {
  const [row] = await db.select().from(companies).where(eq(companies.id, id));
  if (!row) throw new LedgerError("NOT_FOUND", `Company ${id} not found.`);
  return row;
}

/** The UI works with a single company for now: the first one created. */
export async function getDefaultCompany(db: Executor): Promise<Company | undefined> {
  const [row] = await db.select().from(companies).orderBy(asc(companies.id)).limit(1);
  return row;
}
