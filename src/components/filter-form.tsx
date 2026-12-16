"use client";

import Form from "next/form";
import type { ReactNode } from "react";
import { btn } from "@/components/ui";

/**
 * GET form for report and list filters that reloads as soon as a field
 * changes. The submit button is there for keyboard users and when scripts
 * are slow; `after` sits next to it (e.g. a Clear link).
 *
 * `stretch` (the report pages): the fields (each a <div> holding a label and
 * an input) share the bar's width, so checkboxes and the button sit at its
 * right end instead of leaving the bar half empty.
 */
export function FilterForm({
  action,
  children,
  submitLabel = "Update",
  after,
  stretch = false,
}: {
  action: string;
  children: ReactNode;
  submitLabel?: string;
  after?: ReactNode;
  stretch?: boolean;
}) {
  return (
    <Form
      action={action}
      className={`mb-5 flex flex-wrap items-end gap-4 rounded-[10px] border border-slate-300 bg-white p-4 print:hidden ${
        stretch ? "[&>div]:min-w-40 [&>div]:flex-1 [&>div_input]:w-full" : ""
      }`}
      // Selects and checkboxes reload at once. Date inputs fire change while the year is still
      // being typed, so they reload when focus leaves them instead.
      onChange={(e) => {
        const t = e.target;
        if (t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type === "checkbox")) {
          e.currentTarget.requestSubmit();
        }
      }}
      onBlur={(e) => {
        const t = e.target;
        if (t instanceof HTMLInputElement && t.type === "date" && t.value !== t.defaultValue) e.currentTarget.requestSubmit();
      }}
    >
      {children}
      <button type="submit" className={btn.secondary}>
        {submitLabel}
      </button>
      {after}
    </Form>
  );
}
