"use client";

import { useActionState } from "react";
import { createCustomerAction, updateCustomerAction } from "@/app/actions/invoicing";
import { FormError } from "./action-form";
import { CurrencyField, type CurrencyChoice } from "./currency-field";
import { btn, input, label } from "./ui";

export interface CustomerFormValues {
  name: string;
  email: string;
  phone: string;
  address: string;
  taxId: string;
  /** Null or blank = the base currency. */
  currency?: string | null;
  isActive: boolean;
}

/** New customer (customerId null) or edit. returnTo="invoice" goes back to a new invoice for them. */
export function CustomerForm({
  customerId = null,
  initial,
  returnTo,
  currencies,
}: {
  customerId?: number | null;
  initial?: CustomerFormValues;
  returnTo?: "invoice";
  /** Given for companies that use a foreign currency. */
  currencies?: CurrencyChoice;
}) {
  const [state, action, pending] = useActionState(
    customerId ? updateCustomerAction.bind(null, customerId) : createCustomerAction,
    null,
  );
  // After a failed submit React resets the form; put the typed values back.
  const v = { ...initial, ...state?.values };
  const key = JSON.stringify(state?.values ?? null);

  return (
    <form
      key={key}
      action={action}
      className="max-w-xl space-y-4 rounded-lg border border-slate-200 bg-white p-5 shadow-sm"
    >
      <FormError state={state} />
      {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
      <div>
        <label className={label} htmlFor="name">Name</label>
        <input id="name" name="name" required maxLength={200} defaultValue={v.name ?? ""} className={input} autoFocus />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="email">Email</label>
          <input id="email" name="email" type="email" maxLength={254} defaultValue={v.email ?? ""} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="phone">Phone</label>
          <input id="phone" name="phone" maxLength={50} defaultValue={v.phone ?? ""} className={input} />
        </div>
      </div>
      <div>
        <label className={label} htmlFor="address">Billing address</label>
        <textarea id="address" name="address" rows={3} maxLength={1000} defaultValue={v.address ?? ""} className={input} />
      </div>
      <div>
        <label className={label} htmlFor="taxId">Tax ID</label>
        <input id="taxId" name="taxId" maxLength={50} defaultValue={v.taxId ?? ""} className={input} />
      </div>
      <CurrencyField
        choice={currencies}
        defaultValue={v.currency}
        help="Their invoices, credit notes and payments are all in this currency. It can't change once they have any."
      />
      {customerId && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="isActive" defaultChecked={initial?.isActive ?? true} className="mt-0.5" />
          <span>
            Active
            <span className="block text-xs text-slate-500">Inactive customers keep their invoices but cannot be invoiced.</span>
          </span>
        </label>
      )}
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Saving…" : customerId ? "Save customer" : "Create customer"}
      </button>
    </form>
  );
}
