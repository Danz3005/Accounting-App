"use client";

import { useActionState } from "react";
import { createDueInvoicesAction } from "@/app/actions/credits";
import { btn } from "@/components/ui";

/**
 * Creates the draft invoices due up to today, for one schedule or all of
 * them. Stays mounted when nothing is due, so the result stays on screen
 * after the page refreshes.
 */
export function RunDueButton({
  scheduleId = null,
  due,
  variant = "primary",
  children,
}: {
  scheduleId?: number | null;
  /** False hides the button (nothing to create). */
  due: boolean;
  variant?: keyof typeof btn;
  children: React.ReactNode;
}) {
  const [state, action, pending] = useActionState(createDueInvoicesAction.bind(null, scheduleId), null);
  const message = state?.error ? (
    <p role="alert" className="max-w-sm text-right text-xs text-red-700">{state.error}</p>
  ) : state?.ok && state.values?.message ? (
    <p role="status" className="max-w-sm text-right text-xs text-green-700">{state.values.message}</p>
  ) : null;
  // Nothing due: no empty form, so the page header doesn't keep a blank slot beside its other buttons.
  if (!due && !pending) return message;
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <button type="submit" disabled={pending} className={btn[variant]}>
        {pending ? "Creating…" : children}
      </button>
      {message}
    </form>
  );
}
