"use client";

import { startTransition, useActionState, type FormEvent } from "react";
import { createFiscalYearAction } from "@/app/actions/ledger";
import { btn, input } from "@/components/ui";

/**
 * Adds a fiscal year. A year before the books' first year (`firstYear`) is
 * allowed (old books, catching up) but asked about first; the server refuses
 * it without the answer.
 */
export function AddYearForm({ nextYear, firstYear }: { nextYear: number; firstYear: number | null }) {
  const [state, action, pending] = useActionState(createFiscalYearAction, null);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const year = Number(form.get("year"));
    if (firstYear !== null && Number.isInteger(year) && year < firstYear) {
      const ok = window.confirm(
        `${year} is before your books start (${firstYear}). Add it only to bring over old books or catch up on earlier entries: its twelve months open for posting. Add ${year}?`,
      );
      if (!ok) return;
      form.set("beforeBooks", "1");
    }
    startTransition(() => action(form));
  }

  return (
    <form onSubmit={submit} className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-2">
        <input name="year" type="number" defaultValue={nextYear} key={nextYear} aria-label="Year" className={`${input} w-24`} />
        <button type="submit" disabled={pending} className={btn.primary}>
          {pending ? "Adding…" : "Add fiscal year"}
        </button>
      </div>
      {state?.error && <p role="alert" className="text-xs text-red-700">{state.error}</p>}
    </form>
  );
}
