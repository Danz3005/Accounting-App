"use client";

import { useActionState, useState } from "react";
import { createItemAction, updateItemAction } from "@/app/actions/inventory";
import { FormError } from "./action-form";
import { formatTaxRate, taxCodeLabel } from "@/lib/tax/format";
import type { TaxCodeOption } from "./tax-select";
import { btn, input, label, BoxTitle, Notice } from "./ui";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

export interface ItemFormValues {
  sku: string;
  name: string;
  description: string;
  unit: string;
  salePrice: string;
  /** A rate saved without a tax code (before tax codes); blank otherwise. */
  taxRate: string;
  /** A tax code id, "" for no tax, or "rate" to keep the rate saved without a code. */
  taxCodeId: string;
  revenueAccountId: string;
  trackStock: boolean;
  reorderLevel: string;
  isActive: boolean;
}

/** New item (itemId null) or edit. Stock tracking appears only with inventory on. */
export function ItemForm({
  itemId = null,
  initial,
  revenueAccounts,
  taxCodes = [],
  inventory,
  hasStock = false,
}: {
  itemId?: number | null;
  initial?: ItemFormValues;
  revenueAccounts: Array<{ id: number; code: string; name: string }>;
  /** The company's tax codes: new invoice lines for the item start with the one chosen here. */
  taxCodes?: TaxCodeOption[];
  inventory: boolean;
  hasStock?: boolean;
}) {
  const [state, action, pending] = useActionState(itemId ? updateItemAction.bind(null, itemId) : createItemAction, null);
  const v = { ...initial, ...state?.values } as Partial<Record<keyof ItemFormValues, string | boolean>>;
  const [track, setTrack] = useState(Boolean(state?.values ? state.values.trackStock === "on" : initial?.trackStock));
  const key = JSON.stringify(state?.values ?? null);
  const str = (k: keyof ItemFormValues) => String(v[k] ?? "");
  // Items saved with a rate before tax codes keep it until a code (or no tax) is chosen.
  const bareRate = initial?.taxRate ?? "";

  return (
    <section>
      <BoxTitle>Details</BoxTitle>
      <form key={key} action={action} className="max-w-2xl space-y-4 rounded-[10px] border border-slate-300 bg-white p-5">
        <ModalFromField />
        <FormError state={state} />
        {state?.ok && <Notice>Saved.</Notice>}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <label className={label} htmlFor="name">Name</label>
            <input id="name" name="name" required maxLength={200} defaultValue={str("name")} className={input} />
          </div>
          <div>
            <label className={label} htmlFor="sku">SKU / code</label>
            <input id="sku" name="sku" maxLength={50} defaultValue={str("sku")} placeholder="Optional" className={input} />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="description">Description</label>
          <input id="description" name="description" maxLength={500} defaultValue={str("description")} className={input} />
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div>
            <label className={label} htmlFor="salePrice">Sale price</label>
            <input id="salePrice" name="salePrice" inputMode="decimal" defaultValue={str("salePrice")} placeholder="0.00" className={`${input} text-right`} />
          </div>
          <div>
            <label className={label} htmlFor="taxCodeId">Tax</label>
            <select id="taxCodeId" name="taxCodeId" defaultValue={str("taxCodeId")} className={input}>
              <option value="">No tax</option>
              {bareRate && <option value="rate">{formatTaxRate(bareRate)} (no tax code)</option>}
              {taxCodes
                .filter((c) => c.isActive || String(c.id) === initial?.taxCodeId)
                .map((c) => (
                  <option key={c.id} value={c.id} title={c.name}>
                    {taxCodeLabel(c)}
                    {c.isActive ? "" : " · inactive"}
                  </option>
                ))}
            </select>
            <input type="hidden" name="taxRate" value={bareRate} />
          </div>
          <div>
            <label className={label} htmlFor="unit">Unit</label>
            <input id="unit" name="unit" maxLength={20} defaultValue={str("unit") || "each"} placeholder="each, hour, kg" className={input} />
          </div>
        </div>
        <div>
          <label className={label} htmlFor="revenueAccountId">Revenue account</label>
          <select id="revenueAccountId" name="revenueAccountId" defaultValue={str("revenueAccountId")} className={input}>
            <option value="">Choose on each invoice</option>
            {revenueAccounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.code} · {a.name}
              </option>
            ))}
          </select>
        </div>

        {inventory && (
          <div className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <label className="flex items-start gap-2 text-sm text-slate-700">
              <input
                type="checkbox"
                name="trackStock"
                checked={track}
                disabled={hasStock}
                onChange={(e) => setTrack(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Track stock for this item
                <span className="block text-xs text-slate-500">
                  {hasStock
                    ? "It holds stock, so tracking can't be turned off until it is adjusted to zero."
                    : "Stock levels per location, average cost, and cost of goods sold when invoiced. Leave off for services."}
                </span>
              </span>
            </label>
            {hasStock && <input type="hidden" name="trackStock" value="on" />}
            {track && (
              <div className="mt-3 w-48">
                <label className={label} htmlFor="reorderLevel">Reorder level</label>
                <input id="reorderLevel" name="reorderLevel" inputMode="decimal" defaultValue={str("reorderLevel")} placeholder="Optional" className={`${input} text-right`} />
              </div>
            )}
          </div>
        )}

        {itemId && (
          <label className="flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" name="isActive" defaultChecked={initial?.isActive ?? true} className="mt-0.5" />
            <span>
              Active
              <span className="block text-xs text-slate-500">Inactive items stay on past documents but can&apos;t be used on new ones.</span>
            </span>
          </label>
        )}
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button type="submit" disabled={pending} className={btn.primary}>
            {pending ? "Saving…" : itemId ? "Save item" : "Create item"}
          </button>
        </FormButtons>
      </form>
    </section>
  );
}
