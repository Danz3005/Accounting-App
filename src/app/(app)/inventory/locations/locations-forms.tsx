"use client";

import { useActionState } from "react";
import { createLocationAction, updateLocationAction } from "@/app/actions/inventory";
import { FormError } from "@/components/action-form";
import { btn, input, label } from "@/components/ui";

export function NewLocationForm() {
  const [state, action, pending] = useActionState(createLocationAction, null);
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-32">
          <label className={label} htmlFor="loc-code">Code</label>
          <input
            id="loc-code"
            name="code"
            required
            maxLength={20}
            defaultValue={state?.ok ? "" : state?.values?.code}
            key={state?.ok ? "reset" : "code"}
            placeholder="WH2"
            className={`${input} uppercase`}
          />
        </div>
        <div className="min-w-56 flex-1">
          <label className={label} htmlFor="loc-name">Name</label>
          <input
            id="loc-name"
            name="name"
            required
            maxLength={100}
            defaultValue={state?.ok ? "" : state?.values?.name}
            key={state?.ok ? "reset-name" : "name"}
            placeholder="Second warehouse"
            className={input}
          />
        </div>
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add location"}
        </button>
      </div>
    </form>
  );
}

export function LocationRow({
  location,
}: {
  location: { id: number; code: string; name: string; isActive: boolean };
}) {
  const [state, action, pending] = useActionState(updateLocationAction.bind(null, location.id), null);
  return (
    <form action={action} className="flex flex-wrap items-center gap-3 px-4 py-3">
      <span className="w-20 font-mono text-sm text-neutral-500">{location.code}</span>
      <input
        name="name"
        aria-label={`${location.code} name`}
        required
        maxLength={100}
        defaultValue={location.name}
        className={`${input} max-w-xs`}
      />
      <label className="flex items-center gap-2 text-sm text-neutral-600">
        <input type="checkbox" name="isActive" defaultChecked={location.isActive} className="rounded border-neutral-300" />
        Active
      </label>
      <button type="submit" disabled={pending} className={btn.secondary}>
        {pending ? "Saving…" : "Save"}
      </button>
      {state?.ok && <span role="status" className="text-xs text-emerald-700">Saved</span>}
      {state?.error && <span role="alert" className="basis-full text-xs text-red-700">{state.error}</span>}
    </form>
  );
}
