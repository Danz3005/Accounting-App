import type { Executor } from "@/db";
import { auditLog } from "@/db/schema";

export async function writeAudit(
  db: Executor,
  entry: {
    companyId: number;
    entityType: "account" | "journal_entry" | "fiscal_period" | "company";
    entityId: number;
    action: string;
    details?: Record<string, unknown>;
    actor?: string | null;
  },
): Promise<void> {
  await db.insert(auditLog).values({
    companyId: entry.companyId,
    entityType: entry.entityType,
    entityId: entry.entityId,
    action: entry.action,
    actor: entry.actor ?? null,
    details: entry.details ?? null,
  });
}
