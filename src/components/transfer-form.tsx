"use client";

import { useActionState, useId, useState } from "react";
import { postTransferAction } from "@/app/actions/inventory";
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

export function TransferForm({
  locations,
  items,
  defaultDate,
}: {
  locations: LocationOption[];
  items: StockItemOption[];
  defaultDate: string;
}) {
  const formId = useId();
  const [state, action, pending] = useActionState(postTransferAction, null);
  const [fromId, setFromId] = useState(locations[0] ? String(locations[0].id) : "");
  const [toId, setToId] = useState(locations[1] ? String(locations[1].id) : "");
  const [date, setDate] = useState(defaultDate);
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<StockLine[]>(() => [blankStockLine()]);

  const sent = lines.filter((l) => !isBlankStockLine(l));
  const same = fromId !== "" && fromId === toId;
  const canPost =
    fromId !== "" &&
    toId !== "" &&
    !same &&
    date !== "" &&
    sent.length > 0 &&
    sent.every((l) => l.itemId && parseLineQty(l.quantity, false));

  const payload = JSON.stringify({
    fromLocationId: Number(fromId) || null,
    toLocationId: Number(toId) || null,
    transferDate: date,
    notes,
    lines: sent.map((l) => ({ itemId: Number(l.itemId) || null, quantity: l.quantity })),
  });

  const locationSelect = (id: string, value: string, set: (v: string) => void, title: string) => (
    <div className="sm:col-span-2">
      <label className={label} htmlFor={id}>{title}</label>
      <select
        id={id}
        required
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-invalid={same || undefined}
        aria-describedby={same ? `${formId}-same` : undefined}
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
  );

  return (
    <form onSubmit={submitWithoutReset(action)} className="space-y-6">
      <ModalFromField />
      <input type="hidden" name="payload" value={payload} />
      <FormError state={state} />

      <section>
        <BoxTitle>Transfer details</BoxTitle>
        <div className="grid grid-cols-1 gap-4 rounded-[10px] border border-slate-300 bg-white p-4 sm:grid-cols-6">
          {locationSelect(`${formId}-from`, fromId, setFromId, "From")}
          {locationSelect(`${formId}-to`, toId, setToId, "To")}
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
          {same && <p id={`${formId}-same`} className="text-xs text-red-700 sm:col-span-6">Choose two different locations.</p>}
          <div className="sm:col-span-6">
            <label className={label} htmlFor={`${formId}-notes`}>Notes</label>
            <input
              id={`${formId}-notes`}
              maxLength={500}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional"
              className={input}
            />
          </div>
        </div>
      </section>

      <StockLinesTable
        items={items}
        lines={lines}
        setLines={setLines}
        locationId={Number(fromId) || null}
        mode="transfer"
        lineErrors={rowErrors(lines, state?.lineErrors)}
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <p className="text-sm text-neutral-500">
          Transfers move quantity only: the stock keeps its value and average cost, and nothing is posted to the ledger.
        </p>
        <FormButtons>
          <ModalCancel className={btn.secondary} />
          <button type="submit" disabled={!canPost || pending} className={btn.primary}>
            {pending ? "Posting…" : "Post transfer"}
          </button>
        </FormButtons>
      </div>
    </form>
  );
}
