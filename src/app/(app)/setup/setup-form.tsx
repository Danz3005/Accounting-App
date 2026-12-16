"use client";

import { useActionState } from "react";
import { setUpCompanyAction } from "@/app/actions/ledger";
import { FormError } from "@/components/action-form";
import { INVENTORY_ENABLED } from "@/lib/inventory/enabled";
import { btn, input, label } from "@/components/ui";

export function SetupForm({ defaultYear }: { defaultYear: number }) {
  const [state, action, pending] = useActionState(setUpCompanyAction, null);
  return (
    <form action={action} className="mt-6 space-y-4">
      <FormError state={state} />
      <div>
        <label className={label} htmlFor="name">Company name</label>
        <input id="name" name="name" required maxLength={200} className={input} />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className={label} htmlFor="currency">Currency</label>
          <input id="currency" name="currency" defaultValue="USD" maxLength={3} required className={`${input} uppercase`} />
        </div>
        <div>
          <label className={label} htmlFor="year">First fiscal year</label>
          <input id="year" name="year" type="number" defaultValue={defaultYear} required className={input} />
        </div>
      </div>
      {INVENTORY_ENABLED && (
        <label className="flex items-start gap-2 rounded-md border border-neutral-200 bg-white p-3 text-sm text-neutral-700">
          <input type="checkbox" name="inventory" className="mt-0.5" />
          <span>
            This business buys and sells physical stock
            <span className="block text-xs text-neutral-500">
              Turns on inventory: stock levels per location, stock receipts, counts and cost of goods sold. Leave it off
              for services, consulting or non-profits. You can change this later in Settings.
            </span>
          </span>
        </label>
      )}
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Setting up…" : "Create company"}
      </button>
    </form>
  );
}
