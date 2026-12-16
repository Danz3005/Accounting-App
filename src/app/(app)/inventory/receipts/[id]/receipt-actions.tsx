"use client";

import { useActionState } from "react";
import { voidReceiptAction } from "@/app/actions/inventory";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function VoidReceiptForm({ receiptId, defaultDate }: { receiptId: number; defaultDate: string }) {
  const [state, action, pending] = useActionState(voidReceiptAction.bind(null, receiptId), null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Void this receipt? The stock is taken back out and a reversing entry is posted.")) e.preventDefault();
      }}
      className="space-y-3"
    >
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor="void-date">Void date</label>
          <input id="void-date" name="date" type="date" defaultValue={defaultDate} required className={input} />
        </div>
        <button type="submit" disabled={pending} className={btn.danger}>
          {pending ? "Voiding…" : "Void receipt"}
        </button>
      </div>
      <p className="text-xs text-neutral-500">
        Only possible while none of this stock has been sold, moved or adjusted. Otherwise, post an adjustment.
      </p>
    </form>
  );
}
