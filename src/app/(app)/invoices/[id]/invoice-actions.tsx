"use client";

import { useActionState } from "react";
import { voidInvoiceAction } from "@/app/actions/invoicing";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function PrintButton() {
  return (
    <button type="button" onClick={() => window.print()} className={btn.secondary}>
      Print / PDF
    </button>
  );
}

export function VoidForm({ invoiceId, defaultDate }: { invoiceId: number; defaultDate: string }) {
  const [state, action, pending] = useActionState(voidInvoiceAction.bind(null, invoiceId), null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Void this invoice? A reversing entry is posted and the invoice is kept as void.")) e.preventDefault();
      }}
      className="mt-3 space-y-3"
    >
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor="void-date">Void date</label>
          <input id="void-date" name="date" type="date" defaultValue={defaultDate} required className={input} />
        </div>
        <button type="submit" disabled={pending} className={btn.danger}>
          {pending ? "Voiding…" : "Void invoice"}
        </button>
      </div>
    </form>
  );
}
