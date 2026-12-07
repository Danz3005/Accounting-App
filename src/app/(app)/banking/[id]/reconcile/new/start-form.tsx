"use client";

import { useActionState } from "react";
import { startReconciliationAction } from "@/app/actions/banking";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function StartForm({
  bankAccountId,
  defaultDate,
  minDate,
}: {
  bankAccountId: number;
  defaultDate: string;
  /** The day after the last reconciliation, if there is one. */
  minDate: string | null;
}) {
  const [state, action, pending] = useActionState(startReconciliationAction.bind(null, bankAccountId), null);
  return (
    <form action={action} className="max-w-2xl space-y-4">
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="rec-date">Statement end date</label>
          <input
            id="rec-date"
            name="statementDate"
            type="date"
            required
            min={minDate ?? undefined}
            defaultValue={state?.values?.statementDate ?? defaultDate}
            className={input}
          />
          <p className="mt-1 text-xs text-slate-500">The last day the statement covers.</p>
        </div>
        <div>
          <label className={label} htmlFor="rec-closing">Closing balance on the statement</label>
          <input
            id="rec-closing"
            name="closingBalance"
            inputMode="decimal"
            autoComplete="off"
            required
            placeholder="0.00"
            className={`${input} text-right tabular-nums`}
          />
          <p className="mt-1 text-xs text-slate-500">Put a minus in front if the account is overdrawn.</p>
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="rec-notes">Notes</label>
          <input id="rec-notes" name="notes" maxLength={1000} placeholder="Optional" className={input} />
        </div>
      </div>
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Starting…" : "Start reconciling"}
      </button>
    </form>
  );
}
