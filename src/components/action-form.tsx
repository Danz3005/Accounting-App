"use client";

import { startTransition, useActionState, type FormEvent, type ReactNode } from "react";
import type { ActionState } from "@/app/actions/state";
import { btn } from "./ui";

/**
 * A one-button form for a bound server action (post, delete, close...).
 * Shows the business-rule error, if any, next to the button.
 */
export function ActionButton({
  action,
  children,
  variant = "secondary",
  confirm,
  pendingLabel = "Working…",
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  children: ReactNode;
  variant?: keyof typeof btn;
  confirm?: string;
  pendingLabel?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
      className="inline-flex flex-col items-end gap-1"
    >
      <button type="submit" disabled={pending} className={btn[variant]}>
        {pending ? pendingLabel : children}
      </button>
      {state?.error && <p role="alert" className="max-w-xs text-right text-xs text-red-700">{state.error}</p>}
    </form>
  );
}

export function FormError({ state }: { state: ActionState }) {
  if (!state?.error) return null;
  return (
    <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
      {state.error}
    </div>
  );
}

/**
 * onSubmit for forms with controlled fields. Passing an action as <form
 * action> makes React reset the form when the action finishes, which leaves
 * controlled selects showing their first option while state keeps the real
 * value. Dispatching the action ourselves skips that reset. The submitter's
 * name/value (e.g. intent=post) is kept.
 */
export function submitWithoutReset(action: (form: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const submitter = (e.nativeEvent as SubmitEvent).submitter;
    const form = new FormData(e.currentTarget, submitter);
    startTransition(() => action(form));
  };
}
