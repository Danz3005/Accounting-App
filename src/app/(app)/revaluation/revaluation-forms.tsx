"use client";

import { useActionState } from "react";
import { postRevaluationAction, voidRevaluationAction } from "@/app/actions/currency";
import { ActionButton, FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

/** Posts the revaluation previewed for `date`. */
export function PostRevaluationForm({ date, disabled }: { date: string; disabled: boolean }) {
  const [state, action, pending] = useActionState(postRevaluationAction, null);
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <input type="hidden" name="date" value={date} />
      <div className="max-w-xl">
        <label className={label} htmlFor="notes">Notes</label>
        <input id="notes" name="notes" maxLength={1000} placeholder="Optional" className={input} />
      </div>
      <button type="submit" disabled={pending || disabled} className={btn.primary}>
        {pending ? "Posting…" : "Post revaluation"}
      </button>
    </form>
  );
}

export function VoidRevaluationButton({ revaluationId, label: name }: { revaluationId: number; label: string }) {
  return (
    <ActionButton
      action={voidRevaluationAction.bind(null, revaluationId)}
      variant="danger"
      confirm={`Void ${name}? Each of its entries is reversed on its own date.`}
      pendingLabel="Voiding…"
    >
      Void revaluation
    </ActionButton>
  );
}
