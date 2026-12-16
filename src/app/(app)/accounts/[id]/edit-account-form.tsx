"use client";

import { useActionState } from "react";
import { updateAccountAction } from "@/app/actions/ledger";
import { FormError, submitWithoutReset } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";
import { CASH_FLOW_CATEGORIES, type CashFlowCategory } from "@/db/schema";
import { CASH_FLOW_LABELS } from "@/lib/ledger/cash-flow-category";

export function EditAccountForm({
  accountId,
  name,
  description,
  cashFlowCategory,
  isCash,
}: {
  accountId: number;
  name: string;
  description: string;
  /** Set for balance sheet accounts that are not cash accounts; null hides the field. */
  cashFlowCategory: CashFlowCategory | null;
  /** Whether the account counts as cash; null for accounts that can't (hides the tick). */
  isCash: boolean | null;
}) {
  const [state, action, pending] = useActionState(updateAccountAction.bind(null, accountId), null);
  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-3">
      <FormError state={state} />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="acct-name">Name</label>
          <input id="acct-name" name="name" defaultValue={name} required maxLength={200} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="acct-desc">Description</label>
          <input id="acct-desc" name="description" defaultValue={description} maxLength={500} className={input} />
        </div>
        {cashFlowCategory && (
          <div>
            <label className={label} htmlFor="acct-cash-flow">Cash flow category</label>
            <select id="acct-cash-flow" name="cashFlowCategory" defaultValue={cashFlowCategory} className={input}>
              {CASH_FLOW_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CASH_FLOW_LABELS[c]}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-neutral-500">Where this account&apos;s changes show on the cash flow statement.</p>
          </div>
        )}
        {isCash !== null && (
          <div className="sm:col-span-2">
            <input type="hidden" name="cashOffered" value="1" />
            <label className="flex items-center gap-2 text-sm text-neutral-700">
              <input type="checkbox" name="isCash" defaultChecked={isCash} className="h-4 w-4 rounded border-neutral-300" />
              Counts as cash
            </label>
            <p className="mt-1 text-xs text-neutral-500">
              Cash and bank accounts. The cash flow statement explains the change in these accounts.
            </p>
          </div>
        )}
      </div>
      <div className="flex items-center gap-3">
        <button type="submit" disabled={pending} className={btn.secondary}>
          {pending ? "Saving…" : "Save"}
        </button>
        {state?.ok && <span className="text-sm text-emerald-700">Saved.</span>}
        <span className="text-xs text-neutral-500">Code and type are fixed so that history keeps its meaning.</span>
      </div>
    </form>
  );
}
