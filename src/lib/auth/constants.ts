/** Shared by the proxy (no DB access) and the server session code. */
export const SESSION_COOKIE = "ledger_session";

/** Pages reachable without signing in. */
export const PUBLIC_PATHS = ["/login", "/register"];

/** Only same-site paths are allowed as a post-login destination. */
export function safeNext(next: unknown): string {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) {
    return "/";
  }
  return next;
}

export function registrationOpen(): boolean {
  return (process.env.REGISTRATION_OPEN ?? "true").toLowerCase() !== "false";
}
