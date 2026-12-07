"use client";

import { useActionState } from "react";
import type { ActionState } from "@/app/actions/state";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

type AccountOption = { id: number; code: string; name: string };

/** New or edited bank account. The ledger account is chosen once and then fixed. */
export function BankAccountForm({
  action,
  accounts,
  fixedAccount,
  values,
  submitLabel,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  /** Ledger accounts to choose from (new only). */
  accounts?: AccountOption[];
  /** The ledger account of an existing bank account. */
  fixedAccount?: string;
  values?: { kind: string; bankName: string; numberTail: string };
  submitLabel: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} className="max-w-2xl space-y-4">
      <FormError state={state} />
      <div className="grid gap-4 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label className={label} htmlFor="bank-account">Ledger account</label>
          {fixedAccount ? (
            <>
              <input id="bank-account" value={fixedAccount} disabled className={`${input} bg-slate-50 text-slate-500`} />
              <p className="mt-1 text-xs text-slate-500">Fixed, so reconciliations keep their meaning.</p>
            </>
          ) : (
            <>
              <select id="bank-account" name="accountId" required defaultValue="" className={input}>
                <option value="">Select an account…</option>
                {accounts?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.code} · {a.name}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-slate-500">
                An asset account from the chart of accounts. Add one there first if the bank account is new.
              </p>
            </>
          )}
        </div>
        <div>
          <label className={label} htmlFor="bank-kind">Type</label>
          <select id="bank-kind" name="kind" defaultValue={values?.kind ?? "bank"} className={input}>
            <option value="bank">Bank account</option>
            <option value="cash">Cash</option>
          </select>
        </div>
        <div>
          <label className={label} htmlFor="bank-tail">Last 4 digits</label>
          <input
            id="bank-tail"
            name="numberTail"
            inputMode="numeric"
            pattern="\d{0,4}"
            maxLength={4}
            autoComplete="off"
            defaultValue={values?.numberTail ?? ""}
            placeholder="Optional"
            className={input}
          />
          <p className="mt-1 text-xs text-slate-500">Only to tell accounts apart. The full number is never stored.</p>
        </div>
        <div className="sm:col-span-2">
          <label className={label} htmlFor="bank-name">Bank</label>
          <input
            id="bank-name"
            name="bankName"
            maxLength={200}
            defaultValue={values?.bankName ?? ""}
            placeholder="Optional"
            className={input}
          />
        </div>
      </div>
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Saving…" : submitLabel}
      </button>
    </form>
  );
}
