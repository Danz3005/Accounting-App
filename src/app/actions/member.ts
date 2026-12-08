import "server-only";
import type { MemberRole } from "@/db/schema";
import { getDb, type DB } from "@/db";
import { runAs } from "@/lib/ledger/audit";
import { AuthError } from "@/lib/auth/errors";
import { getMembership } from "@/lib/auth/members";
import { requirePermission, type Permission } from "@/lib/auth/permissions";
import { requireUser } from "@/lib/auth/session";
import type { PublicUser } from "@/lib/auth/users";

// Server actions are public endpoints: every one re-checks the session, the
// user's membership of the company and that their role may do this, then
// runs as that user so the audit log, journal entries and invoices record
// who did it.

export interface MemberContext {
  db: DB;
  companyId: number;
  role: MemberRole;
  user: PublicUser;
}

/**
 * `need` is the permission the action takes. The default is changing the
 * books, so a viewer is refused everywhere unless an action says otherwise.
 */
export async function asMember<T>(fn: (ctx: MemberContext) => Promise<T>, need: Permission = "books.write"): Promise<T> {
  const user = await requireUser({ renew: true });
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) throw new AuthError("FORBIDDEN", "You do not have access to these books.");
  requirePermission(membership.role, need);
  return runAs({ userId: user.id, email: user.email }, () =>
    fn({ db, companyId: membership.company.id, role: membership.role, user }),
  );
}
