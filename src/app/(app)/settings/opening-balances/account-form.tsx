"use client";

import { useActionState, useState } from "react";
import { setOpeningAccountAction } from "@/app/actions/opening";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

/** Picks the equity account opening figures are balanced against, or adds one. */
export function OpeningAccountForm({
  choices,
  current,
}: {
  choices: Array<{ id: number; code: string; name: string }>;
  current: number | null;
}) {
  const [state, action, pending] = useActionState(setOpeningAccountAction, null);
  const [value, setValue] = useState(current ? String(current) : "new");
  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-3">
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-64">
          <label className={label} htmlFor="opening-account">Opening balance account</label>
          <select id="opening-account" name="accountId" value={value} onChange={(e) => setValue(e.target.value)} className={input}>
            <option value="new">Add “Opening Balance Equity” for me</option>
            {choices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" disabled={pending || value === String(current ?? "")} className={btn.primary}>
          {pending ? "Saving…" : current ? "Change" : "Use this account"}
        </button>
      </div>
    </form>
  );
}
