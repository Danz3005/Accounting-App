"use client";

import { useActionState } from "react";
import { createSupplierAction, updateSupplierAction } from "@/app/actions/purchasing";
import { FormError } from "./action-form";
import { CurrencyField, type CurrencyChoice } from "./currency-field";
import { btn, input, label } from "./ui";

export interface SupplierFormValues {
  name: string;
  email: string;
  phone: string;
  address: string;
  taxId: string;
  paymentTermsDays: string;
  /** Null or blank = the base currency. */
  currency?: string | null;
  isActive: boolean;
}

/** New supplier (supplierId null) or edit. returnTo goes back to a new stock receipt or bill. */
export function SupplierForm({
  supplierId = null,
  initial,
  returnTo,
  currencies,
}: {
  supplierId?: number | null;
  initial?: SupplierFormValues;
  returnTo?: "receipt" | "bill";
  /** Given for companies that use a foreign currency. */
  currencies?: CurrencyChoice;
}) {
  const [state, action, pending] = useActionState(
    supplierId ? updateSupplierAction.bind(null, supplierId) : createSupplierAction,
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
        <label className={label} htmlFor="address">Address</label>
        <textarea id="address" name="address" rows={3} maxLength={1000} defaultValue={v.address ?? ""} className={input} />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div>
          <label className={label} htmlFor="taxId">Tax ID</label>
          <input id="taxId" name="taxId" maxLength={50} defaultValue={v.taxId ?? ""} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="paymentTermsDays">Payment terms (days)</label>
          <input
            id="paymentTermsDays"
            name="paymentTermsDays"
            type="number"
            min={0}
            max={365}
            step={1}
            defaultValue={v.paymentTermsDays ?? "30"}
            className={input}
          />
          <p className="mt-1 text-xs text-slate-500">Sets the due date of new bills.</p>
        </div>
      </div>
      <CurrencyField
        choice={currencies}
        defaultValue={v.currency}
        help="Their bills, stock receipts and payments are all in this currency. It can't change once they have any."
      />
      {supplierId && (
        <label className="flex items-start gap-2 text-sm text-slate-700">
          <input type="checkbox" name="isActive" defaultChecked={initial?.isActive ?? true} className="mt-0.5" />
          <span>
            Active
            <span className="block text-xs text-slate-500">Inactive suppliers keep their bills and receipts but cannot be used on new ones.</span>
          </span>
        </label>
      )}
      <button type="submit" disabled={pending} className={btn.primary}>
        {pending ? "Saving…" : supplierId ? "Save supplier" : "Create supplier"}
      </button>
    </form>
  );
}
