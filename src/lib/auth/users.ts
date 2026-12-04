import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { sessions, users } from "@/db/schema";
import { findMysqlError } from "@/lib/ledger/errors";
import { runTx } from "@/lib/ledger/tx";
import { AuthError } from "./errors";
import { getDummyHash, hashPassword, needsRehash, PASSWORD_MAX, PASSWORD_MIN, verifyPassword } from "./password";

/** After this many wrong passwords in a row, the account locks for LOCK_MINUTES. */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;

/** The user fields that may leave the auth module. Never includes the password hash. */
export interface PublicUser {
  id: number;
  email: string;
  name: string;
}

const toPublic = (u: { id: number; email: string; name: string }): PublicUser => ({
  id: u.id,
  email: u.email,
  name: u.name,
});

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

const registerInput = z.object({
  name: z.string().trim().min(1, "Name is required").max(200),
  email: z
    .string()
    .trim()
    .toLowerCase()
    .max(254)
    .pipe(z.email("Enter a valid email address")),
  password: z
    .string()
    .min(PASSWORD_MIN, `Password must be at least ${PASSWORD_MIN} characters`)
    .max(PASSWORD_MAX, `Password must be at most ${PASSWORD_MAX} characters`),
});
export type RegisterInput = z.input<typeof registerInput>;

export async function registerUser(db: Executor, input: RegisterInput): Promise<PublicUser> {
  const parsed = registerInput.safeParse(input);
  if (!parsed.success) throw new AuthError("VALIDATION", parsed.error.issues[0].message);
  const { name, email, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  try {
    const [{ id }] = await db.insert(users).values({ name, email, passwordHash }).$returningId();
    return { id, email, name };
  } catch (err) {
    if (findMysqlError(err)?.errno === 1062) {
      throw new AuthError("EMAIL_TAKEN", "An account with this email already exists.");
    }
    throw err;
  }
}

/**
 * Checks an email and password. Unknown emails and wrong passwords get the
 * same message and take the same time. Repeated failures lock the account.
 */
export async function authenticate(
  db: Executor,
  emailInput: string,
  password: string,
  now: Date = new Date(),
): Promise<PublicUser> {
  const invalid = new AuthError("INVALID_CREDENTIALS", "Invalid email or password.");
  const email = normalizeEmail(emailInput);
  const [user] = email ? await db.select().from(users).where(eq(users.email, email)) : [];

  if (!user) {
    await verifyPassword(password, await getDummyHash());
    throw invalid;
  }
  if (user.lockedUntil && user.lockedUntil > now) {
    throw new AuthError("LOCKED", "Too many failed attempts. Try again in a few minutes.");
  }

  if (!(await verifyPassword(password, user.passwordHash))) {
    await recordFailedLogin(db, user.id, now);
    throw invalid;
  }

  await db
    .update(users)
    .set({
      failedLoginCount: 0,
      lockedUntil: null,
      lastLoginAt: now,
      // Upgrade old hashes transparently on a successful login.
      ...(needsRehash(user.passwordHash) ? { passwordHash: await hashPassword(password) } : {}),
    })
    .where(eq(users.id, user.id));
  return toPublic(user);
}

/** Counts a failed login under a row lock; locks the account once the limit is reached. */
async function recordFailedLogin(db: Executor, userId: number, now: Date) {
  await runTx(db, async (tx) => {
    const [cur] = await tx
      .select({ count: users.failedLoginCount, lockedUntil: users.lockedUntil })
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    // A lock that has run out starts a fresh count.
    const previous = cur.lockedUntil && cur.lockedUntil <= now ? 0 : cur.count;
    const count = previous + 1;
    await tx
      .update(users)
      .set({
        failedLoginCount: count,
        lockedUntil: count >= MAX_FAILED_LOGINS ? new Date(now.getTime() + LOCK_MINUTES * 60_000) : null,
      })
      .where(eq(users.id, userId));
  });
}

const passwordSchema = registerInput.shape.password;

/**
 * Sets a new password: clears any lockout and signs the user out
 * everywhere, so old sessions cannot outlive the change.
 */
export async function setPassword(db: Executor, userId: number, newPassword: string): Promise<void> {
  const parsed = passwordSchema.safeParse(newPassword);
  if (!parsed.success) throw new AuthError("VALIDATION", parsed.error.issues[0].message);
  const passwordHash = await hashPassword(parsed.data);
  await runTx(db, async (tx) => {
    const res = await tx
      .update(users)
      .set({ passwordHash, failedLoginCount: 0, lockedUntil: null })
      .where(eq(users.id, userId));
    if (res[0].affectedRows === 0) throw new AuthError("NOT_FOUND", "User not found.");
    await tx.delete(sessions).where(eq(sessions.userId, userId));
  });
}

export async function getUserById(db: Executor, id: number): Promise<PublicUser | undefined> {
  const [u] = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.id, id));
  return u;
}

export async function getUserByEmail(db: Executor, email: string): Promise<PublicUser | undefined> {
  const [u] = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.email, normalizeEmail(email)));
  return u;
}

export async function countUsers(db: Executor): Promise<number> {
  const [r] = await db.select({ n: sql<number>`COUNT(*)`.mapWith(Number) }).from(users);
  return r.n;
}
