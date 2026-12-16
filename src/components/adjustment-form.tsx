"use client";

import { useActionState, useId, useState } from "react";
import { postAdjustmentAction } from "@/app/actions/inventory";
import type { AccountOption } from "./account-select";
import { FormError, submitWithoutReset } from "./action-form";
import type { LocationOption } from "./receipt-form";
import {
  blankStockLine,
  isBlankStockLine,
  parseLineQty,
  rowErrors,
  StockLinesTable,
  type StockItemOption,
  type StockLine,
} from "./stock-lines";
import { btn, input, label, BoxTitle } from "./ui";
import { FormButtons, ModalCancel, ModalFromField } from "@/components/route-modal";

const ALREADY_IN_LEDGER = "ledger";

/** Manual stock adjustments (damage, loss, found stock) and opening stock. */
export function AdjustmentForm({
  kind,
  locations,
  items,
  accounts,
  defaultOffsetAccountId,
  defaultDate,
}: {
  kind: "adjustment" | "opening";
  locations: LocationOption[];
  items: StockItemOption[];
  accounts: AccountOption[];
  defaultOffsetAccountId: number | null;
  defaultDate: string;
}) {
  const formId = useId();
  const opening = kind === "opening";
  const [state, action, pending] = useActionState(postAdjustmentAction, null);
  const [locationId, setLocationId] = useState(locations.length === 1 ? String(locations[0].id) : "");
  const [date, setDate] = useState(defaultDate);
  const [reason, setReason] = useState(opening ? "Opening stock" : "");
  const [offset, setOffset] = useState(defaultOffsetAccountId ? String(defaultOffsetAccountId) : "");
  const [lines, setLines] = useState<StockLine[]>(() => [blankStockLine()]);

  const sent = lines.filter((l) => !isBlankStockLine(l));
  const linesOk =
    sent.length > 0 &&
    sent.every((l) => {
      const q = parseLineQty(l.quantity, !opening);
      return l.itemId && q && (!opening || q.gt(0));
    });
  const canPost = locationId !== "" && date !== "" && reason.trim() !== "" && offset !== "" && linesOk;

  const payload = JSON.stringify({
    kind,
    locationId: Number(locationId) || null,
    adjustmentDate: date,
    reason,
    offsetAccountId: offset === ALREADY_IN_LEDGER ? null : Number(offset) || null,
    lines: sent.map((l) => ({ itemId: Number(l.itemId) || null, quantity: l.quantity, unitCost: l.unitCost })),
  });

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <ModalFromField />
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <section>
        <BoxTitle>Adjustment details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-loc`}>Location</label>
            <select
              id={`${formId}-loc`}
              required
              value={locationId}
              onChange={(e) => setLocationId(e.target.value)}
              className={input}
            >
              <option value="">Select location…</option>
              {locations.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-date`}>Date</label>
            <input
              id={`${formId}-date`}
              type="date"
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className={input}
            />
          </div>
          <div className="sm:col-span-2">
            <label className={label} htmlFor={`${formId}-offset`}>{opening ? "Balancing account" : "Expense / income account"}</label>
            <select
              id={`${formId}-offset`}
              required
              value={offset}
              onChange={(e) => setOffset(e.target.value)}
              className={input}
            >
              <option value="">Select account…</option>
              {opening && <option value={ALREADY_IN_LEDGER}>Already in the ledger (no journal entry)</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.code} · {a.name}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs text-slate-500">
              {opening
                ? "Usually owner's equity. Choose “already in the ledger” if the Inventory account already holds this value."
                : "Where the gain or loss goes. Usually Inventory Adjustments."}
            </p>
          </div>
          <div className="sm:col-span-6">
            <label className={label} htmlFor={`${formId}-reason`}>Reason</label>
            <input
              id={`${formId}-reason`}
              required
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Damaged in storage, found during cleanup…"
              className={input}
            />
          </div>
        </div>
      </section>

      <StockLinesTable
        items={items}
        lines={lines}
        setLines={setLines}
        locationId={Number(locationId) || null}
        mode={opening ? "receipt" : "adjustment"}
        lineErrors={rowErrors(lines, state?.lineErrors)}
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="max-w-2xl text-sm text-neutral-500">
          {opening
            ? "Enter the quantity and cost of each item you already hold."
            : "Use a negative quantity to remove stock (it leaves at average cost) and a positive one to add it. Leave the unit cost blank to use the current average."}{" "}
          Adjustments are posted at once and cannot be edited; correct a mistake with another adjustment.
        </p>
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button
            type="submit"
            disabled={!canPost || pending}
            className={btn.primary}
            onClick={(e) => {
              if (!window.confirm("Post this adjustment? It cannot be edited afterwards.")) e.preventDefault();
            }}
          >
            {pending ? "Posting…" : "Post adjustment"}
          </button>
        </FormButtons>
      </div>
    </form>
  );
}
