import { z } from "zod";
import { AuthError } from "@/lib/auth/errors";
import { LedgerError } from "@/lib/ledger";

/** What a form action returns to the page: an error to show, or ok. */
export type ActionState = {
  error?: string;
  lineErrors?: Record<number, string>;
  ok?: boolean;
  /** Non-secret field values to put back after React resets the form. */
  values?: Record<string, string>;
} | null;

/**
 * Turns expected failures (business rules, auth, validation) into form
 * state. Anything else, including Next.js redirects, is rethrown.
 */
export function toState(err: unknown): ActionState {
  if (err instanceof LedgerError) {
    return {
      error: err.message,
      lineErrors: (err.details?.lineErrors as Record<number, string> | undefined) ?? undefined,
    };
  }
  if (err instanceof AuthError) return { error: err.message };
  if (err instanceof z.ZodError) return { error: err.issues[0]?.message ?? "Invalid input." };
  throw err;
}
