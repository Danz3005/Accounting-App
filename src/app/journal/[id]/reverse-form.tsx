"use client";

import { useActionState } from "react";
import { reverseEntryAction } from "@/app/actions/ledger";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function ReverseForm({ entryId, defaultDate }: { entryId: number; defaultDate: string }) {
  const [state, action, pending] = useActionState(reverseEntryAction.bind(null, entryId), null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Post a reversing entry? It will be posted immediately.")) e.preventDefault();
      }}
      className="mt-3 space-y-3"
    >
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor="reverse-date">Reversal date</label>
          <input id="reverse-date" name="date" type="date" defaultValue={defaultDate} required className={input} />
        </div>
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Reversing…" : "Post reversing entry"}
        </button>
      </div>
    </form>
  );
}
