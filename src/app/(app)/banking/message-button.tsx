"use client";

import { useActionState, type ReactNode } from "react";
import type { ActionState } from "@/app/actions/state";
import { btn } from "@/components/ui";

/** A one-button form for a bound action that reports what it did (state.values.message). */
export function MessageButton({
  action,
  children,
  variant = "secondary",
  pendingLabel = "Working…",
  confirm,
  align = "end",
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  variant?: keyof typeof btn;
  pendingLabel?: string;
  confirm?: string;
  align?: "start" | "end";
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const side = align === "end" ? "items-end text-right" : "items-start text-left";
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
      className={`inline-flex flex-col gap-1 ${side}`}
    >
      <button type="submit" disabled={pending} className={btn[variant]}>
        {pending ? pendingLabel : children}
      </button>
      {state?.error && <p role="alert" className="max-w-sm text-xs text-red-700">{state.error}</p>}
      {state?.ok && state.values?.message && (
        <p role="status" className="max-w-sm text-xs text-green-700">{state.values.message}</p>
      )}
    </form>
  );
}
