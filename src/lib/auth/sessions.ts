import { createHash, randomBytes } from "node:crypto";
import { and, eq, lt } from "drizzle-orm";
import type { Executor } from "@/db";
import { sessions, users } from "@/db/schema";
import type { PublicUser } from "./users";

export const SESSION_DAYS = 30;
/** Sessions used with less than this many days left are extended. */
const RENEW_WITHIN_DAYS = 15;
const DAY = 86_400_000;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates a session and returns the raw token for the cookie. Only its hash is stored. */
export async function createSession(
  db: Executor,
  userId: number,
  now: Date = new Date(),
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * DAY);
  await db.insert(sessions).values({ id: hashToken(token), userId, expiresAt });
  // Housekeeping: drop this user's expired sessions.
  await db.delete(sessions).where(and(eq(sessions.userId, userId), lt(sessions.expiresAt, now)));
  return { token, expiresAt };
}

/**
 * Looks up the session for a cookie token. Returns null if it is unknown or
 * expired. With renew, a session close to expiry is extended (renewed is
 * true so the caller can refresh the cookie).
 */
export async function validateSession(
  db: Executor,
  token: string,
  now: Date = new Date(),
  opts: { renew?: boolean } = { renew: true },
): Promise<{ user: PublicUser; expiresAt: Date; renewed: boolean } | null> {
  if (!token || token.length > 100) return null;
  const id = hashToken(token);
  const [row] = await db
    .select({
      expiresAt: sessions.expiresAt,
      user: { id: users.id, email: users.email, name: users.name },
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.id, id));
  if (!row) return null;
  if (row.expiresAt <= now) {
    await db.delete(sessions).where(eq(sessions.id, id));
    return null;
  }
  if (opts.renew && row.expiresAt.getTime() - now.getTime() < RENEW_WITHIN_DAYS * DAY) {
    const expiresAt = new Date(now.getTime() + SESSION_DAYS * DAY);
    await db.update(sessions).set({ expiresAt }).where(eq(sessions.id, id));
    return { user: row.user, expiresAt, renewed: true };
  }
  return { user: row.user, expiresAt: row.expiresAt, renewed: false };
}

export async function revokeSession(db: Executor, token: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, hashToken(token)));
}

/** Signs a user out everywhere (e.g. after a password change). */
export async function revokeAllSessions(db: Executor, userId: number): Promise<void> {
  await db.delete(sessions).where(eq(sessions.userId, userId));
}
