import "server-only";
import type { Executor } from "@/db";
import { listAccounts } from "@/lib/ledger";

export async function revenueAccountOptions(db: Executor, companyId: number) {
  const accounts = await listAccounts(db, companyId, { activeOnly: true, postableOnly: true });
  return accounts.filter((a) => a.type === "income").map(({ id, code, name }) => ({ id, code, name }));
}
