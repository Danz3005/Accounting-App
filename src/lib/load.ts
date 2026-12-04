import "server-only";
import { notFound } from "next/navigation";
import { LedgerError } from "@/lib/ledger";

/** Runs a ledger query and turns NOT_FOUND into the 404 page. */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (err) {
    if (err instanceof LedgerError && err.code === "NOT_FOUND") notFound();
    throw err;
  }
}

export function parseId(raw: string): number {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  return id;
}
