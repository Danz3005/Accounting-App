import "server-only";
import { getDb, type DB } from "@/db";
import { AuthError } from "@/lib/auth/errors";
import { getMembership } from "@/lib/auth/members";
import { requirePermission, type Permission } from "@/lib/auth/permissions";
import { getCurrentUser } from "@/lib/auth/session";
import { runAs } from "@/lib/ledger/audit";
import { LedgerError, type LedgerErrorCode } from "@/lib/ledger/errors";

// Helpers for the JSON API in src/app/api. Like server actions, every route
// re-checks the session and membership, then runs as that user so audit
// rows record who did it. Reads are open to every role; writes need
// "books.write", like server actions.

export interface ApiContext {
  db: DB;
  companyId: number;
  userId: number;
}

class ApiAuthError extends Error {
  constructor(
    public status: 401 | 403,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Runs fn for the signed-in member of a company, as that user. `need` is the
 * permission the request takes: changing the books by default, so a viewer
 * is refused. Pass null for requests that only read.
 */
export async function asApiMember<T>(
  fn: (ctx: ApiContext) => Promise<T>,
  need: Permission | null = "books.write",
): Promise<T> {
  const user = await getCurrentUser({ renew: true });
  if (!user) throw new ApiAuthError(401, "Sign in first.");
  const db = getDb();
  const membership = await getMembership(db, user.id);
  if (!membership) throw new ApiAuthError(403, "You do not have access to these books.");
  if (need) requirePermission(membership.role, need);
  return runAs({ userId: user.id, email: user.email }, () =>
    fn({ db, companyId: membership.company.id, userId: user.id }),
  );
}

/** A positive whole-number id from the address, or a 404. */
export function parseId(value: string | null): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new LedgerError("NOT_FOUND", "Not found.");
  return id;
}

const STATUS_BY_CODE: Partial<Record<LedgerErrorCode, number>> = {
  NOT_FOUND: 404,
  IMMUTABLE: 409,
  CONFLICT: 409,
  DB_RULE: 409,
};

/** Turns an error into a JSON answer: { error: "message" }. Unexpected errors are logged, not shown. */
export function apiError(err: unknown): Response {
  if (err instanceof ApiAuthError) {
    return Response.json({ error: err.message }, { status: err.status });
  }
  if (err instanceof AuthError) {
    const status = err.code === "FORBIDDEN" ? 403 : err.code === "NOT_FOUND" ? 404 : 400;
    return Response.json({ error: err.message }, { status });
  }
  if (err instanceof LedgerError) {
    return Response.json({ error: err.message }, { status: STATUS_BY_CODE[err.code] ?? 400 });
  }
  if (err instanceof SyntaxError) {
    return Response.json({ error: "The request body is not valid JSON." }, { status: 400 });
  }
  console.error(err);
  return Response.json({ error: "Something went wrong." }, { status: 500 });
}
