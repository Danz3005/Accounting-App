import Form from "next/form";
import Link from "next/link";
import type { ReactNode } from "react";
import { RangeSelect } from "@/components/list-controls";
import { Card, chip, SearchBox, TableScroll } from "@/components/ui";
import { dateRangeBounds, parseDateRange, type DateRangeKey } from "@/lib/dates";

/**
 * The list page layout shared by invoices, bills, payments, contacts and the rest: one card holding the
 * status chips, the period dropdown and search, the table, and Previous / Next with "Showing 1–25 of N".
 * Filters live in the URL (status, range, q, page), so a filtered page can be linked and exported.
 */

export const PAGE_SIZE = 25;

type SearchParams = Record<string, string | string[] | undefined>;

/** The search, period and requested page from a list's query string. */
export function readListParams(sp: SearchParams, today: string) {
  const q = typeof sp.q === "string" ? sp.q.trim().slice(0, 100) : "";
  const range = parseDateRange(sp.range);
  const requested = Math.max(1, Math.floor(Number(sp.page)) || 1);
  return { q, range, requested, ...dateRangeBounds(range, today) };
}

/** The page to show (clamped to the last one) and its offset, once the total is known. */
export function pageOf(total: number, requested: number) {
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(requested, pages);
  return { page, pages, offset: (page - 1) * PAGE_SIZE, limit: PAGE_SIZE };
}

/** One page of rows that were loaded in full (contacts, catalog), with the same shape as pageOf. */
export function slicePage<T>(rows: T[], requested: number) {
  const window = pageOf(rows.length, requested);
  return { ...window, total: rows.length, rows: rows.slice(window.offset, window.offset + PAGE_SIZE) };
}

/**
 * A list URL with the defaults left out (status "all", range "all", page 1, empty search), so the plain
 * list stays a plain path.
 */
export function listUrl(path: string, params: Record<string, string | number | null | undefined>) {
  const out = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined || value === "" || value === "all") continue;
    if (key === "page" && Number(value) <= 1) continue;
    out.set(key, String(value));
  }
  const s = out.toString();
  return s ? `${path}?${s}` : path;
}

export type ListChip = { href: string; label: string; active: boolean };

/** The bordered card around a list: toolbar on top, then the table (or empty state) and footer. */
export function ListCard({ toolbar, children }: { toolbar: ReactNode; children: ReactNode }) {
  return (
    <Card className="p-4">
      {toolbar}
      {children}
    </Card>
  );
}

/**
 * Chips on the left; the period dropdown and search on the right, in one GET form. `keep` carries the
 * other filters (the active chip) through a search; the page always resets to 1.
 */
export function ListToolbar({
  action,
  chips,
  chipsLabel = "Status",
  keep = {},
  range,
  search,
}: {
  action: string;
  chips?: ListChip[];
  chipsLabel?: string;
  keep?: Record<string, string | undefined>;
  /** The current period; leave out for lists without dates. */
  range?: DateRangeKey;
  search: { placeholder: string; label: string; value: string };
}) {
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
      {chips && chips.length > 0 && (
        <nav aria-label={chipsLabel} className="flex flex-wrap gap-2">
          {chips.map((c) => (
            <Link key={c.label} href={c.href} aria-current={c.active ? "page" : undefined} className={chip(c.active)}>
              {c.label}
            </Link>
          ))}
        </nav>
      )}
      <Form action={action} className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
        {Object.entries(keep).map(([name, value]) =>
          value && value !== "all" ? <input key={name} type="hidden" name={name} value={value} /> : null,
        )}
        {range !== undefined && <RangeSelect value={range} />}
        <SearchBox placeholder={search.placeholder} label={search.label} defaultValue={search.value} className="w-full flex-1 sm:w-80" />
      </Form>
    </div>
  );
}

/** The table inside a ListCard: it runs to the card's edges and scrolls sideways on narrow screens. */
export function ListTable({ children }: { children: ReactNode }) {
  return (
    <TableScroll className="-mx-4">
      <table className="w-full">{children}</table>
    </TableScroll>
  );
}

/** Header row style for a ListTable. */
export const listHead = "border-b border-slate-200";

/** The last column of a ListTable row: holds the row's "..." menu. */
export const menuCell = "px-2 py-1 text-right";
export const menuHead = "w-12 px-2";

/** "Showing 26–50 of 112" and Previous / Next. */
export function ListFooter({
  total,
  page,
  pages,
  shown,
  href,
}: {
  total: number;
  page: number;
  pages: number;
  /** Rows on this page. */
  shown: number;
  href: (page: number) => string;
}) {
  const first = (page - 1) * PAGE_SIZE + 1;
  const link =
    "inline-flex min-h-11 items-center rounded-lg border border-slate-300 bg-white px-4 text-sm text-slate-900 pointer-fine:min-h-9 hover:bg-slate-50";
  const off = "inline-flex min-h-11 items-center rounded-lg border border-slate-200 px-4 text-sm text-slate-400 pointer-fine:min-h-9";
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
      <p className="text-[13px] text-slate-600 tabular-nums">
        Showing {first}–{first + shown - 1} of {total}
      </p>
      <nav aria-label="Pages" className="flex gap-2">
        {page > 1 ? (
          <Link href={href(page - 1)} className={link}>
            Previous
          </Link>
        ) : (
          <span aria-disabled="true" className={off}>
            Previous
          </span>
        )}
        {page < pages ? (
          <Link href={href(page + 1)} className={link}>
            Next
          </Link>
        ) : (
          <span aria-disabled="true" className={off}>
            Next
          </span>
        )}
      </nav>
    </div>
  );
}

export type ListTab = { href: string; label: string; active: boolean };

/**
 * Underlined tabs across the top of a ListCard (Received / Made, Customer / Supplier, account types).
 * They run to the card's edges; each tab is its own URL.
 */
export function ListTabs({ label, tabs }: { label: string; tabs: ListTab[] }) {
  return (
    <nav aria-label={label} className="-mx-4 -mt-1 mb-3 flex flex-wrap gap-1 border-b border-slate-200 px-4 text-sm">
      {tabs.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={t.active ? "page" : undefined}
          className={`-mb-px flex min-h-11 items-center border-b-2 px-3.5 ${
            t.active ? "border-slate-900 font-semibold text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"
          }`}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Up to two initials of a name, for the contact avatar. */
function initials(name: string) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words.length > 1 ? (words[words.length - 1][0] ?? "") : "")).toUpperCase();
}

/** A customer or supplier in a list row: a round avatar with their initials, then the name (or `children`, e.g. a link). */
export function ContactCell({ name, children }: { name: string; children?: ReactNode }) {
  return (
    <span className="flex items-center gap-2.5">
      <span
        aria-hidden="true"
        className="grid size-7 flex-none place-items-center rounded-full bg-slate-200 text-[11px] font-semibold text-slate-600"
      >
        {initials(name)}
      </span>
      <span className="min-w-0">{children ?? name}</span>
    </span>
  );
}

/** A link to a related document inside a list row (Applied to, Source): underlined, above the row's own link. */
export const docLink =
  "relative z-10 text-slate-900 underline decoration-slate-400 underline-offset-2 hover:decoration-slate-900";

/** The documents a row points to (INV-0001, INV-0002 +1), or `empty` when there are none. */
export function DocLinks({ docs, empty }: { docs: Array<{ href: string; label: string }>; empty: string }) {
  if (docs.length === 0) return <span className="text-slate-500">{empty}</span>;
  return (
    <span className="whitespace-nowrap">
      <Link href={docs[0].href} className={docLink}>
        {docs[0].label}
      </Link>
      {docs.length > 1 && (
        <span className="ml-1.5 text-slate-500" title={docs.slice(1).map((d) => d.label).join(", ")}>
          +{docs.length - 1}
        </span>
      )}
    </span>
  );
}

/** How an amount's currency is written in a list: a document's own currency, else the company's base one. */
const CURRENCY_SYMBOLS: Record<string, string> = { MYR: "RM" };
export function listCurrency(currency: string | null | undefined, base: string) {
  const code = currency ?? base;
  return CURRENCY_SYMBOLS[code] ?? code;
}

/** Filter chips for a payment method (All methods, Bank transfer, Cash, Card...), kept in the URL as `method`. */
export function methodChips(
  labels: Record<string, string>,
  current: string,
  href: (method: string) => string,
): ListChip[] {
  return [
    { href: href("all"), label: "All methods", active: current === "all" },
    ...Object.entries(labels).map(([key, label]) => ({ href: href(key), label, active: current === key })),
  ];
}
