"use client";

import Form from "next/form";

// The dashboard's period dropdown ("3 months ▾"): a GET form that reloads as
// soon as the choice changes. The Show button is for when scripts are slow or off.

export function PeriodSelect({ value, options }: { value: string; options: { key: string; label: string }[] }) {
  return (
    <Form action="/" className="flex items-baseline gap-2">
      <label htmlFor="dashboard-period" className="text-[13px] text-slate-600">
        Period
      </label>
      <select
        id="dashboard-period"
        name="period"
        defaultValue={value}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="min-h-9 rounded-lg border border-slate-300 bg-white py-1 pr-8 pl-3 text-[13px] font-medium text-slate-900 hover:bg-slate-50 focus:border-slate-600 focus:outline-none"
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="text-[13px] underline">
          Show
        </button>
      </noscript>
    </Form>
  );
}
