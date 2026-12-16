import Link from "next/link";
import type { ReactNode } from "react";
import { formatMoney, money } from "@/lib/money";
import { CheckIcon, CloseIcon, GearIcon, ProgressIcon, WarningIcon } from "@/components/icons";
import { OutsideModal } from "@/components/route-modal";

const btnBase =
  "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-4 text-sm disabled:cursor-not-allowed disabled:opacity-45";

/** Buttons from the UI prototype: 44px tall, 8px corners, grayscale. */
export const btn = {
  primary: `${btnBase} border-slate-800 bg-slate-800 font-medium text-white hover:bg-slate-700`,
  secondary: `${btnBase} border-slate-300 bg-white text-slate-900 hover:bg-slate-50`,
  danger: `${btnBase} border-red-300 bg-white text-red-700 hover:bg-red-50`,
  ghost: "inline-flex min-h-10 items-center gap-1 rounded-md px-2.5 text-sm text-slate-700 hover:bg-slate-100 hover:text-slate-900",
};

export const input =
  "block min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 placeholder:text-slate-500 focus:border-slate-600 focus:outline-none aria-invalid:border-red-400 aria-invalid:focus:border-red-500";

export const label = "mb-1.5 block text-[13px] font-medium text-slate-900";

export { SearchBox } from "@/components/search-box";

/** A checkbox label that lines up with the inputs in a filter bar. */
export const checkboxLabel = "flex min-h-11 items-center gap-2 text-sm text-slate-700";

export function PageHeader({
  title,
  titleAside,
  subtitle,
  actions,
  back,
}: {
  title: ReactNode;
  /** Sits right after the title, outside the <h1> (e.g. a settings gear), so the heading keeps its plain name. */
  titleAside?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  // A page shown in a pop-up (RouteModal) drops its header: the pop-up has its own title and close button.
  return (
    <OutsideModal>
      <div className="mb-5">
        {back && (
          <Link href={back.href} className="mb-2 inline-block text-sm text-slate-600 hover:text-slate-900">
            ← {back.label}
          </Link>
        )}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            {titleAside ? (
              <div className="flex items-center gap-1.5">
                <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
                {titleAside}
              </div>
            ) : (
              <h1 className="text-2xl font-semibold text-slate-900">{title}</h1>
            )}
            {subtitle && <p className="mt-1 text-slate-600">{subtitle}</p>}
          </div>
          {actions && <div className="header-actions">{actions}</div>}
        </div>
      </div>
    </OutsideModal>
  );
}

/** The gear next to a list's title (PageHeader titleAside) that opens its settings. */
export function SettingsGear({ href, label }: { href: string; label: string }) {
  return (
    <Link
      href={href}
      aria-label={label}
      title={label}
      className="grid size-11 place-items-center rounded-md text-slate-500 pointer-fine:size-8 hover:bg-slate-100 hover:text-slate-900"
    >
      <GearIcon size={18} />
    </Link>
  );
}

/**
 * Shows a form to someone who may not change it: every field is disabled, so
 * the details stay readable, and its buttons are gone. Server actions refuse
 * the save anyway; this only keeps the screen honest.
 */
export function ViewOnly({ when, children }: { when: boolean; children: ReactNode }) {
  if (!when) return <>{children}</>;
  return (
    <fieldset disabled className="min-w-0 [&_button]:hidden [&_input]:bg-neutral-50 [&_select]:bg-neutral-50 [&_textarea]:bg-neutral-50">
      {children}
    </fieldset>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`min-w-0 rounded-[10px] border border-slate-300 bg-white ${className}`}>{children}</div>;
}

export type Tone = "neutral" | "info" | "ok" | "progress" | "pending" | "warning" | "critical";

/**
 * Status pill. The palette is grayscale, so each tone is told apart by fill,
 * border and icon, never by colour alone, and the text always says the status.
 *  - neutral: inactive / void / closed, nothing to do
 *  - info: a normal open state (Issued, Owner)
 *  - ok: done or healthy (Posted, Paid, Active, Balanced)
 *  - progress: part way (Partially paid)
 *  - pending: waiting on someone (Draft)
 *  - warning: needs a look (Overdue, Low stock)
 *  - critical: the books disagree (out of balance, mismatch)
 */
const TONES: Record<Tone, { className: string; icon: ReactNode }> = {
  neutral: { className: "border-slate-300 bg-white text-slate-600", icon: null },
  info: { className: "border-slate-500 bg-white text-slate-900", icon: null },
  ok: { className: "border-slate-300 bg-slate-100 text-slate-900", icon: <CheckIcon size={12} /> },
  progress: { className: "border-slate-500 bg-white text-slate-900", icon: <ProgressIcon size={12} /> },
  pending: { className: "border-dashed border-slate-500 bg-white text-slate-900", icon: null },
  warning: { className: "border-[1.5px] border-slate-900 bg-white font-medium text-slate-900", icon: <WarningIcon size={12} /> },
  critical: { className: "border-slate-900 bg-slate-900 font-medium text-white", icon: <CloseIcon size={12} strokeWidth={2} /> },
};

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  const t = TONES[tone];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-[10px] border px-2 py-px text-xs ${t.className}`}>
      {t.icon}
      {children}
    </span>
  );
}

export function StatusBadge({ status, reversed }: { status: "draft" | "posted"; reversed?: boolean }) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (reversed) return <Badge tone="neutral">Reversed</Badge>;
  return <Badge tone="ok">Posted</Badge>;
}

/**
 * Draft / Void / Paid / Partially paid / Overdue / Issued. Pass total and
 * balance (balance due) for issued invoices to show how much is paid.
 */
export function InvoiceStatusBadge({
  status,
  overdue,
  total,
  balance,
}: {
  status: "draft" | "issued" | "void";
  overdue?: boolean;
  total?: string;
  balance?: string;
}) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (status === "void") return <Badge tone="neutral">Void</Badge>;
  const owed = balance === undefined ? null : money(balance);
  if (owed !== null && owed.lte(0)) return <Badge tone="ok">Paid</Badge>;
  if (overdue) return <Badge tone="warning">Overdue</Badge>;
  if (owed !== null && total !== undefined && owed.lt(total)) return <Badge tone="progress">Partially paid</Badge>;
  return <Badge tone="info">Issued</Badge>;
}

/** Draft / Void / Paid / Partially paid / Overdue / Unpaid, as for invoices. */
export function BillStatusBadge({
  status,
  overdue,
  total,
  balance,
}: {
  status: "draft" | "posted" | "void";
  overdue?: boolean;
  total?: string;
  balance?: string;
}) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (status === "void") return <Badge tone="neutral">Void</Badge>;
  if (balance !== undefined && money(balance).lte(0)) return <Badge tone="ok">Paid</Badge>;
  if (overdue) return <Badge tone="warning">Overdue</Badge>;
  if (balance !== undefined && total !== undefined && money(balance).lt(total)) return <Badge tone="progress">Partially paid</Badge>;
  return <Badge tone="info">Unpaid</Badge>;
}

/** Issued credit notes with credit left to apply or refund show "Unused credit". */
export function CreditNoteStatusBadge({ status, unused }: { status: "draft" | "issued" | "void"; unused?: string }) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (status === "void") return <Badge tone="neutral">Void</Badge>;
  if (unused !== undefined && money(unused).gt(0)) return <Badge tone="info">Unused credit</Badge>;
  return <Badge tone="ok">Issued</Badge>;
}

/** Posted supplier credit notes with credit left to apply or get refunded show "Unused credit". */
export function SupplierCreditStatusBadge({ status, unused }: { status: "draft" | "posted" | "void"; unused?: string }) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (status === "void") return <Badge tone="neutral">Void</Badge>;
  if (unused !== undefined && money(unused).gt(0)) return <Badge tone="info">Unused credit</Badge>;
  return <Badge tone="ok">Posted</Badge>;
}

export function RecurringStatusBadge({ status }: { status: "active" | "paused" | "finished" }) {
  if (status === "active") return <Badge tone="ok">Active</Badge>;
  if (status === "paused") return <Badge tone="pending">Paused</Badge>;
  return <Badge tone="neutral">Finished</Badge>;
}

export function ReceiptStatusBadge({ status }: { status: "draft" | "posted" | "void" }) {
  if (status === "draft") return <Badge tone="pending">Draft</Badge>;
  if (status === "void") return <Badge tone="neutral">Void</Badge>;
  return <Badge tone="ok">Posted</Badge>;
}

/**
 * Tabular amount. Negatives use the accounting convention, parentheses, which
 * carries the sign without colour (the palette is grayscale). `currency` puts
 * the code in front for foreign amounts ("EUR 1,000.00"); leave it out (or
 * null) for the base currency.
 */
export function Amount({
  value,
  blankZero = false,
  className = "",
  currency,
}: {
  value: string;
  blankZero?: boolean;
  className?: string;
  currency?: string | null;
}) {
  const text = formatMoney(value, { blankZero });
  const negative = text.startsWith("-");
  return (
    <span className={`whitespace-nowrap tabular-nums ${className}`}>
      {currency && text !== "" && <span className="mr-1 text-xs font-normal text-slate-500">{currency}</span>}
      {negative ? `(${text.slice(1)})` : text}
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="font-medium text-slate-900">{title}</p>
      {children && <div className="mt-2 text-slate-600">{children}</div>}
    </div>
  );
}

/**
 * Wraps a table so that, when its columns don't fit (phones, a zoomed-in
 * desktop), it scrolls sideways inside its card instead of widening the page.
 * Margins that sat on the table go on the wrapper.
 */
export function TableScroll({ children, className = "" }: { children: ReactNode; className?: string }) {
  // relative: absolutely placed bits inside (the sr-only "Actions" header) stay in the scroll box instead of
  // widening the whole page when the table is wider than the screen.
  return <div className={`relative overflow-x-auto ${className}`}>{children}</div>;
}

export const th = "whitespace-nowrap px-4 py-2 text-left text-[13px] font-medium text-slate-600";
export const thRight = "whitespace-nowrap px-4 py-2 text-right text-[13px] font-medium text-slate-600 tabular-nums";
export const td = "px-4 py-3 text-[13px] text-slate-900";
export const tdRight = "px-4 py-3 text-right text-[13px] text-slate-900 tabular-nums";

/**
 * A table row that opens a record: put rowClickable on the <tr> and rowLink on the row's main link, whose
 * click area then stretches over the whole row. Any other link or button in the row adds aboveRowLink so
 * it stays clickable on its own.
 */
export const rowClickable = "relative hover:bg-slate-50";
export const rowLink = "after:absolute after:inset-0";
export const aboveRowLink = "relative z-10";

/**
 * The small heading above a box that has no title of its own. count adds "· n" (a list's rows; 0 adds
 * nothing). cap is the most rows the list loads: a full list says "showing n", as there may be more.
 */
export function BoxTitle({
  children,
  count,
  cap,
  id,
  className = "",
}: {
  children: ReactNode;
  count?: number;
  cap?: number;
  id?: string;
  className?: string;
}) {
  return (
    <h2 id={id} className={`mb-2 text-sm font-semibold text-slate-900 ${className}`}>
      {children}
      {!!count && (
        <span className="font-normal text-slate-500 tabular-nums"> · {cap && count >= cap ? `showing ${count}` : count}</span>
      )}
    </h2>
  );
}

/** A list box's title: the "all" wording, or the active filter chip's label, plus the search. */
export function listTitle(all: string, filterLabel: string | null, q = "") {
  return `${filterLabel ?? all}${q ? ` matching “${q}”` : ""}`;
}

/** Filter chip from the UI prototype; the active one is filled. */
export function chip(active: boolean) {
  return `inline-flex min-h-8 items-center rounded-full border px-3 text-[13px] ${
    active ? "border-slate-900 bg-slate-900 text-white" : "border-slate-300 bg-white text-slate-900 hover:bg-slate-50"
  }`;
}

/** Statement table rows: section heading, subtotal, and grand total. */
export const rowGroup = "bg-slate-50 font-semibold";
export const rowSubtotal = "bg-slate-50 font-semibold";
export const rowTotal = "border-t-[1.5px] border-slate-900 font-semibold [&>td]:text-sm";

/** Balanced / not balanced pill. */
export function BalancedPill({ balanced, yes = "Balanced", no = "Not balanced" }: { balanced: boolean; yes?: string; no?: string }) {
  return <Badge tone={balanced ? "ok" : "critical"}>{balanced ? yes : no}</Badge>;
}

/** Downloads the current view as CSV. href is an /export/... URL carrying the page's filters. */
export function ExportLink({ href, label = "Export CSV", title }: { href: string; label?: string; title?: string }) {
  return (
    <a href={href} className={btn.secondary} title={title} download>
      {label}
    </a>
  );
}

/**
 * A message across the top of a page or form. "ok" confirms what just happened (an import, a save);
 * "warning" asks for a look before going on. Grayscale like the pills: an icon and the border tell them
 * apart, never colour alone. Wrap in role="status" (ok) or role="alert" as the case needs; this sets ok
 * to status by default.
 */
export function Notice({
  tone = "ok",
  className = "",
  children,
}: {
  tone?: "ok" | "info" | "warning";
  className?: string;
  children: ReactNode;
}) {
  const look = {
    ok: { box: "border-slate-300 bg-slate-100", icon: <CheckIcon size={16} /> },
    info: { box: "border-slate-300 bg-white", icon: null },
    warning: { box: "border-[1.5px] border-slate-900 bg-white", icon: <WarningIcon size={16} /> },
  }[tone];
  return (
    <div
      role={tone === "ok" ? "status" : undefined}
      className={`flex items-start gap-2 rounded-[10px] border px-4 py-3 text-sm text-slate-900 ${look.box} ${className}`}
    >
      {look.icon && <span className="mt-0.5 flex-none">{look.icon}</span>}
      <div className="min-w-0">{children}</div>
    </div>
  );
}
