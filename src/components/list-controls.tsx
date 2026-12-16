"use client";

import Link from "next/link";
import { ChevronRightIcon, MoreIcon } from "@/components/icons";
import { Menu, menuItem } from "@/components/menu";
import { aboveRowLink } from "@/components/ui";
import { DATE_RANGES, type DateRangeKey } from "@/lib/dates";

/**
 * Period dropdown in a list's filter form: choosing one reloads the list at once. The browser's own
 * arrow sits almost against the border, so it is hidden and our chevron is drawn 12px in from the edge.
 */
export function RangeSelect({ value }: { value: DateRangeKey }) {
  return (
    <div className="relative flex">
      <select
        name="range"
        defaultValue={value}
        aria-label="Issue date period"
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="min-h-11 cursor-pointer appearance-none rounded-[10px] border border-slate-300 bg-white pr-9 pl-3 text-sm text-slate-900 pointer-fine:min-h-8 hover:bg-slate-50 focus:border-slate-600"
      >
        {DATE_RANGES.map((r) => (
          <option key={r.key} value={r.key}>
            {r.label}
          </option>
        ))}
      </select>
      <ChevronRightIcon
        size={14}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rotate-90 text-slate-500"
      />
    </div>
  );
}

/** A dropdown filter in a list's GET form (e.g. "Show: Active"): choosing one reloads the list at once. */
export function FilterSelect({
  name,
  label,
  prefix,
  value,
  options,
}: {
  name: string;
  label: string;
  /** Shown before each option's text, e.g. "Show: ". */
  prefix?: string;
  value: string;
  options: ReadonlyArray<{ key: string; label: string }>;
}) {
  return (
    <div className="relative flex">
      <select
        name={name}
        defaultValue={value}
        aria-label={label}
        onChange={(e) => e.currentTarget.form?.requestSubmit()}
        className="min-h-11 cursor-pointer appearance-none rounded-[10px] border border-slate-300 bg-white pr-9 pl-3 text-sm text-slate-900 pointer-fine:min-h-8 hover:bg-slate-50 focus:border-slate-600"
      >
        {options.map((o) => (
          <option key={o.key} value={o.key}>
            {prefix}
            {o.label}
          </option>
        ))}
      </select>
      <ChevronRightIcon
        size={14}
        className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 rotate-90 text-slate-500"
      />
    </div>
  );
}

/** One entry in a row's "..." menu. newTab opens it in a new tab (a PDF). */
export type RowMenuItem = { href: string; label: string; newTab?: boolean };

/**
 * A row's "..." menu: links only. Anything that posts to the ledger (issue, void,
 * payments) stays on the document's page, behind its confirmation.
 */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  return (
    <div className={aboveRowLink}>
      <Menu
        label={`Actions for ${label}`}
        button={<MoreIcon size={16} />}
        fixed
        className="grid size-11 cursor-pointer place-items-center rounded-md text-slate-600 pointer-fine:size-8 hover:bg-slate-100 hover:text-slate-900"
      >
        {(close) =>
          items.map((item) =>
            item.newTab ? (
              <a key={item.href} href={item.href} target="_blank" rel="noopener" className={menuItem} onClick={close}>
                {item.label}
              </a>
            ) : (
              <Link key={item.href} href={item.href} className={menuItem} onClick={close}>
                {item.label}
              </Link>
            ),
          )
        }
      </Menu>
    </div>
  );
}
