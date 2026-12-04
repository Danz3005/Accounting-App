import "server-only";
import { io } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getDb } from "@/db";
import { SESSION_COOKIE } from "./constants";
import { createSession, revokeSession, validateSession } from "./sessions";
import type { PublicUser } from "./users";

async function setCookie(token: string, expiresAt: Date) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

/** Starts a session for the user and sets the cookie. Server actions only. */
export async function signIn(userId: number): Promise<void> {
  const { token, expiresAt } = await createSession(getDb(), userId);
  await setCookie(token, expiresAt);
}

/** Ends the current session in the database and clears the cookie. Server actions only. */
export async function signOut(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await revokeSession(getDb(), token);
  jar.delete(SESSION_COOKIE);
}

/**
 * The signed-in user, or null. Checked against the database on every
 * call, so a revoked session stops working immediately.
 * With renew (server actions only), a session close to expiry is extended
 * and its cookie refreshed.
 */
export async function getCurrentUser(opts: { renew?: boolean } = {}): Promise<PublicUser | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  await io(); // session expiry is checked against the current time
  const result = await validateSession(getDb(), token, new Date(), { renew: Boolean(opts.renew) });
  if (!result) return null;
  if (result.renewed) await setCookie(token, result.expiresAt);
  return result.user;
}

/** The signed-in user; anyone else is sent to the login page. */
export async function requireUser(opts: { renew?: boolean } = {}): Promise<PublicUser> {
  const user = await getCurrentUser(opts);
  if (!user) redirect("/login");
  return user;
}
