"use client";

import { useActionState, useId } from "react";
import type { ActionState } from "@/app/actions/state";
import { FormError } from "./action-form";
import { btn, input, label } from "./ui";

/** A void date and a button for a bound void action (bills, supplier payments...). */
export function VoidForm({
  action,
  defaultDate,
  buttonLabel,
  confirm,
}: {
  action: (state: ActionState, form: FormData) => Promise<ActionState>;
  defaultDate: string;
  buttonLabel: string;
  confirm: string;
}) {
  const id = useId();
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form
      action={formAction}
      onSubmit={(e) => {
        if (!window.confirm(confirm)) e.preventDefault();
      }}
      className="mt-3 space-y-3"
    >
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor={`${id}-date`}>Void date</label>
          <input id={`${id}-date`} name="date" type="date" defaultValue={defaultDate} required className={input} />
        </div>
        <button type="submit" disabled={pending} className={btn.danger}>
          {pending ? "Voiding…" : buttonLabel}
        </button>
      </div>
    </form>
  );
}
