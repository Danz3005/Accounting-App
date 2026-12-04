"use client";

import { useActionState } from "react";
import { voidPaymentAction } from "@/app/actions/invoicing";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function VoidPaymentForm({ paymentId, defaultDate }: { paymentId: number; defaultDate: string }) {
  const [state, action, pending] = useActionState(voidPaymentAction.bind(null, paymentId), null);
  return (
    <form
      action={action}
      onSubmit={(e) => {
        if (!window.confirm("Void this payment? A reversing entry is posted and the invoices become unpaid again.")) {
          e.preventDefault();
        }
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
          {pending ? "Voiding…" : "Void payment"}
        </button>
      </div>
    </form>
  );
}
