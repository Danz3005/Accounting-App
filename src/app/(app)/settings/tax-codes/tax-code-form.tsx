"use client";

import Link from "next/link";
import { useActionState } from "react";
import { saveTaxCodeAction } from "@/app/actions/tax";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export interface TaxCodeFormValues {
  id: number;
  code: string;
  name: string;
  /** Without needless zeros, e.g. "12". */
  rate: string;
  isActive: boolean;
  /** On posted documents: the rate can't change. */
  used: boolean;
}

/** Adds a tax code, or edits the one given. */
export function TaxCodeForm({ editing }: { editing?: TaxCodeFormValues }) {
  const [state, action, pending] = useActionState(saveTaxCodeAction.bind(null, editing?.id ?? null), null);
  const v = state?.values ?? {};
  const id = editing ? `tax-code-${editing.id}` : "tax-code-new";
  return (
    // The key puts back what was typed when the action fails (React resets the form after an action).
    <form key={JSON.stringify(state?.values ?? null)} action={action} className="space-y-3">
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className={label} htmlFor={`${id}-code`}>Code</label>
          <input
            id={`${id}-code`}
            name="code"
            required
            maxLength={20}
            placeholder="VAT12"
            defaultValue={v.code ?? editing?.code ?? ""}
            className={`${input} w-32 uppercase`}
          />
        </div>
        <div className="min-w-56 flex-1">
          <label className={label} htmlFor={`${id}-name`}>Name</label>
          <input
            id={`${id}-name`}
            name="name"
            required
            maxLength={100}
            placeholder="VAT, standard rate"
            defaultValue={v.name ?? editing?.name ?? ""}
            className={input}
          />
        </div>
        <div>
          <label className={label} htmlFor={`${id}-rate`}>Rate %</label>
          <input
            id={`${id}-rate`}
            name="rate"
            inputMode="decimal"
            required
            placeholder="12"
            // A read-only field is still submitted, so the rate stays as it is.
            readOnly={editing?.used}
            defaultValue={v.rate ?? editing?.rate ?? ""}
            className={`${input} w-24 text-right tabular-nums ${editing?.used ? "bg-neutral-50 text-neutral-500" : ""}`}
          />
        </div>
        {editing && (
          <label className="flex items-center gap-2 pb-2 text-sm text-neutral-700">
            <input
              type="checkbox"
              name="isActive"
              defaultChecked={v.isActive === undefined ? editing.isActive : v.isActive === "on"}
            />{" "}
            Active
          </label>
        )}
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Saving…" : editing ? "Save" : "Add tax code"}
        </button>
        {editing && (
          <Link href="/settings/tax-codes" className={btn.ghost}>
            Cancel
          </Link>
        )}
      </div>
      {editing?.used ? (
        <p className="text-xs text-neutral-500">
          This code is on posted documents, so its rate is fixed. For a new rate, add a new tax code and deactivate this one.
        </p>
      ) : (
        !editing && (
          <p className="text-xs text-neutral-500">
            Add a code for every rate you charge or are charged, including 0% ones such as zero-rated or exempt sales, so the
            tax report shows them separately.
          </p>
        )
      )}
    </form>
  );
}
