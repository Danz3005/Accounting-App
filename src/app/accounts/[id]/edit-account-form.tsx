"use client";

import { useActionState } from "react";
import { updateAccountAction } from "@/app/actions/ledger";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function EditAccountForm({ accountId, name, description }: { accountId: number; name: string; description: string }) {
  const [state, action, pending] = useActionState(updateAccountAction.bind(null, accountId), null);
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="acct-name">Name</label>
          <input id="acct-name" name="name" defaultValue={name} required maxLength={200} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="acct-desc">Description</label>
          <input id="acct-desc" name="description" defaultValue={description} maxLength={500} className={input} />
        </div>
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Saving…" : "Save"}
        </button>
        {state?.ok && <span className="text-sm text-emerald-700">Saved.</span>}
        <span className="text-xs text-slate-500">Code and type are fixed so that history keeps its meaning.</span>
      </div>
    </form>
  );
}
