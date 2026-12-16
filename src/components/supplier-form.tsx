"use client";

import Link from "next/link";
import { useActionState, useId } from "react";
import { createSupplierAction, createSupplierInPlaceAction, updateSupplierAction } from "@/app/actions/purchasing";
import type { CreatedSupplier, SupplierFormState } from "@/app/actions/state";
import { FormError } from "./action-form";
import { CurrencyField, type CurrencyChoice } from "./currency-field";
import { btn, input, label } from "./ui";
import { ModalCancel, ModalFromField, useRouteModal } from "@/components/route-modal";

// Shorter fields and buttons (36px) with a mouse; touch screens keep the 44px tap height.
const compact = "pointer-fine:min-h-9 pointer-fine:py-1.5";
const field = `${input} ${compact}`;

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

/**
 * New supplier (supplierId null) or edit, drawn as a card with its title in the card header, laid
 * out like the customer form. returnTo goes back to a new stock receipt or bill; cancelHref adds a
 * Cancel link. Set autoFocus false where the form isn't the point of the page (a supplier's own
 * page). The field grid follows the form's own width.
 * onCreated (a form's side panel, e.g. "+ New supplier" on a bill) saves without leaving the page
 * and hands the new supplier back; onCancel then gives the Cancel button.
 */
export function SupplierForm({
  supplierId = null,
  initial,
  returnTo,
  title,
  cancelHref,
  autoFocus = true,
  currencies,
  onCreated,
  onCancel,
}: {
  supplierId?: number | null;
  initial?: SupplierFormValues;
  returnTo?: "receipt" | "bill";
  title?: string;
  cancelHref?: string;
  autoFocus?: boolean;
  /** Given for companies that use a foreign currency. */
  currencies?: CurrencyChoice;
  /** Save in place and hand the new supplier back (a form's side panel) instead of going to a page. */
  onCreated?: (supplier: CreatedSupplier) => void;
  /** With onCreated: what Cancel does. */
  onCancel?: () => void;
}) {
  const modal = useRouteModal();
  const ids = useId();
  // The server actions go to the form as they are (the form works before the page hydrates); only the
  // side panel's save is wrapped, to hand the supplier back.
  const [state, action, pending] = useActionState<SupplierFormState, FormData>(
    onCreated
      ? async (prev, form) => {
          const next = await createSupplierInPlaceAction(prev, form);
          if (next?.supplier) onCreated(next.supplier);
          return next;
        }
      : supplierId
        ? updateSupplierAction.bind(null, supplierId)
        : createSupplierAction,
    null,
  );
  // In a side panel the pop-up around it belongs to the main form: its Cancel would close that.
  const inPanel = Boolean(onCreated);
  // After a failed submit React resets the form; put the typed values back.
  const v = { ...initial, ...state?.values };
  const key = JSON.stringify(state?.values ?? null);

  return (
    <form
      key={key}
      action={action}
      aria-label={title}
      className="@container min-w-0 rounded-[10px] border border-slate-300 bg-white"
    >
      {!inPanel && <ModalFromField />}
      {title && <h2 className="border-b border-slate-200 px-4 py-2.5 text-sm font-semibold">{title}</h2>}
      <div className="space-y-3 px-4 py-3">
        <FormError state={state} />
        {returnTo && <input type="hidden" name="returnTo" value={returnTo} />}
        {/* One column in a narrow panel, two from a medium width. On a page-wide form it packs into two
            rows: Name | Email | Phone | Tax ID, then the address (one line that grows as you type),
            payment terms and the button, on the right. Editing adds the Active box, which shares the
            last row with Save. */}
        <div className="grid gap-3 @md:grid-cols-2 @4xl:grid-cols-4">
          <div>
            <label className={label} htmlFor={`${ids}-name`}>Name</label>
            <input id={`${ids}-name`} name="name" required maxLength={200} defaultValue={v.name ?? ""} className={field} autoFocus={autoFocus} />
          </div>
          <div>
            <label className={label} htmlFor={`${ids}-email`}>Email</label>
            <input id={`${ids}-email`} name="email" type="email" maxLength={254} defaultValue={v.email ?? ""} className={field} />
          </div>
          <div>
            <label className={label} htmlFor={`${ids}-phone`}>Phone</label>
            <input id={`${ids}-phone`} name="phone" maxLength={50} defaultValue={v.phone ?? ""} className={field} />
          </div>
          <div>
            <label className={label} htmlFor={`${ids}-taxId`}>Tax ID</label>
            <input id={`${ids}-taxId`} name="taxId" maxLength={50} defaultValue={v.taxId ?? ""} className={field} />
          </div>
          <CurrencyField
            choice={currencies}
            defaultValue={v.currency}
            help="Their bills, stock receipts and payments are all in this currency. It can't change once they have any."
          />
          <div className={supplierId ? "@md:col-span-2 @4xl:col-span-3" : "@md:col-span-2"}>
            <label className={label} htmlFor={`${ids}-address`}>Address</label>
            <textarea
              id={`${ids}-address`}
              name="address"
              rows={1}
              maxLength={1000}
              defaultValue={v.address ?? ""}
              className={`${field} max-h-36 field-sizing-content`}
            />
          </div>
          <div>
            <label className={label} htmlFor={`${ids}-paymentTermsDays`}>Payment terms (days)</label>
            <input
              id={`${ids}-paymentTermsDays`}
              name="paymentTermsDays"
              type="number"
              min={0}
              max={365}
              step={1}
              defaultValue={v.paymentTermsDays ?? "30"}
              aria-describedby={`${ids}-paymentTermsDays-hint`}
              className={field}
            />
            <p id={`${ids}-paymentTermsDays-hint`} className="mt-1 text-xs text-slate-500">Sets the due date of new bills.</p>
          </div>
          <div
            className={`flex flex-wrap gap-x-4 gap-y-3 ${
              supplierId ? "col-span-full items-end justify-between" : "items-start justify-end"
            }`}
          >
            {/* Beside the payment terms, the button lines up with the fields, not their hint. */}
            {!supplierId && <span aria-hidden="true" className="invisible mb-1.5 hidden w-full text-[13px] @md:block">&nbsp;</span>}
            {supplierId && (
              <label className="flex items-start gap-2 text-sm text-slate-700">
                <input type="checkbox" name="isActive" defaultChecked={initial?.isActive ?? true} className="mt-0.5" />
                <span>
                  Active
                  <span className="block text-xs text-slate-500">Inactive suppliers keep their bills and receipts but cannot be used on new ones.</span>
                </span>
              </label>
            )}
            <div className="ml-auto flex flex-wrap justify-end gap-2">
              {inPanel ? (
                onCancel && (
                  <button type="button" onClick={onCancel} className={`${btn.secondary} ${compact}`}>
                    Cancel
                  </button>
                )
              ) : (
                <ModalCancel className={`${btn.secondary} ${compact}`} />
              )}
              {cancelHref && !modal && !inPanel && (
                <Link href={cancelHref} className={`${btn.secondary} ${compact}`}>
                  Cancel
                </Link>
              )}
              <button type="submit" disabled={pending} className={`${btn.primary} ${compact}`}>
                {pending ? "Saving…" : supplierId ? "Save supplier" : "Create supplier"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </form>
  );
}
