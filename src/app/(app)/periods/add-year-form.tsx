"use client";

import { useActionState } from "react";
import { createFiscalYearAction } from "@/app/actions/ledger";
import { btn, input } from "@/components/ui";

export function AddYearForm({ nextYear }: { nextYear: number }) {
  const [state, action, pending] = useActionState(createFiscalYearAction, null);
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <input name="year" type="number" defaultValue={nextYear} key={nextYear} aria-label="Year" className={`${input} w-24`} />
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add fiscal year"}
        </button>
      </div>
      {state?.error && <p role="alert" className="text-xs text-red-700">{state.error}</p>}
    </form>
  );
}
