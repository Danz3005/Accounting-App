import { AsyncLocalStorage } from "node:async_hooks";
import type { Executor } from "@/db";
import { auditLog } from "@/db/schema";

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

export async function writeAudit(
  db: Executor,
  entry: {
    companyId: number;
    entityType:
      | "account"
      | "journal_entry"
      | "fiscal_period"
      | "company"
      | "customer"
      | "invoice"
      | "item"
      | "location"
      | "supplier"
      | "stock_receipt"
      | "stock_adjustment"
      | "stock_transfer"
      | "customer_payment";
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
