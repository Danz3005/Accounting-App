import "server-only";
import type { MemberRole } from "@/db/schema";
import { getDb, type DB } from "@/db";
import { runAs } from "@/lib/ledger/audit";
import { AuthError } from "@/lib/auth/errors";
import { getMembership } from "@/lib/auth/members";
import { requireUser } from "@/lib/auth/session";
import type { PublicUser } from "@/lib/auth/users";

// Server actions are public endpoints: every one re-checks the session and
// the user's membership of the company, then runs as that user so the
// audit log, journal entries and invoices record who did it.

export interface MemberContext {
  db: DB;
  companyId: number;
  role: MemberRole;
  user: PublicUser;
}

export async function asMember<T>(fn: (ctx: MemberContext) => Promise<T>): Promise<T> {
  const user = await requireUser({ renew: true });
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) throw new AuthError("FORBIDDEN", "You do not have access to these books.");
  return runAs({ userId: user.id, email: user.email }, () =>
    fn({ db, companyId: membership.company.id, role: membership.role, user }),
  );
}
