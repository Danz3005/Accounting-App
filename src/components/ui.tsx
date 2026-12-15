import Link from "next/link";
import type { ReactNode } from "react";
import { formatMoney, money } from "@/lib/money";

export const btn = {
  primary:
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md bg-slate-900 px-3.5 py-2 text-sm font-medium text-white shadow-sm hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-300",
  secondary:
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50",
  danger:
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-red-200 bg-white px-3.5 py-2 text-sm font-medium text-red-700 shadow-sm hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50",
  ghost: "inline-flex items-center gap-1 rounded px-2 py-1 text-sm text-slate-600 hover:bg-slate-100 hover:text-slate-900",
};

export const input =
  "block w-full rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900 shadow-sm placeholder:text-slate-400 focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500";

export const label = "mb-1 block text-xs font-medium uppercase tracking-wide text-slate-500";

export function PageHeader({
  title,
  subtitle,
  actions,
  back,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  return (
    <div className="mb-6">
      {back && (
        <Link href={back.href} className="mb-2 inline-block text-sm text-slate-500 hover:text-slate-900">
          ← {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </div>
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
    <fieldset disabled className="min-w-0 [&_button]:hidden [&_input]:bg-slate-50 [&_select]:bg-slate-50 [&_textarea]:bg-slate-50">
      {children}
    </fieldset>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  // A table wider than the card scrolls inside it, so the page itself never scrolls sideways.
  return <div className={`overflow-x-auto rounded-lg border border-slate-200 bg-white shadow-sm ${className}`}>{children}</div>;
}

export function Badge({
  tone = "slate",
  children,
}: {
  tone?: "slate" | "green" | "amber" | "red" | "blue";
  children: ReactNode;
}) {
  const tones = {
    slate: "bg-slate-100 text-slate-700 ring-slate-200",
    green: "bg-emerald-50 text-emerald-700 ring-emerald-200",
    amber: "bg-amber-50 text-amber-800 ring-amber-200",
    red: "bg-red-50 text-red-700 ring-red-200",
    blue: "bg-sky-50 text-sky-700 ring-sky-200",
  };
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${tones[tone]}`}>
      {children}
    </span>
  );
}

export function StatusBadge({ status, reversed }: { status: "draft" | "posted"; reversed?: boolean }) {
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (reversed) return <Badge tone="slate">Reversed</Badge>;
  return <Badge tone="green">Posted</Badge>;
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
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "void") return <Badge tone="slate">Void</Badge>;
  const owed = balance === undefined ? null : Number(balance);
  if (owed !== null && owed <= 0) return <Badge tone="green">Paid</Badge>;
  if (overdue) return <Badge tone="red">Overdue</Badge>;
  if (owed !== null && total !== undefined && owed < Number(total)) return <Badge tone="blue">Partially paid</Badge>;
  return <Badge tone="blue">Issued</Badge>;
}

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
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "void") return <Badge tone="slate">Void</Badge>;
  if (balance !== undefined && money(balance).lte(0)) return <Badge tone="green">Paid</Badge>;
  if (overdue) return <Badge tone="red">Overdue</Badge>;
  if (balance !== undefined && total !== undefined && money(balance).lt(total)) return <Badge tone="blue">Partially paid</Badge>;
  return <Badge tone="blue">Unpaid</Badge>;
}

/** Issued credit notes with credit left to apply or refund show "Unused credit". */
export function CreditNoteStatusBadge({ status, unused }: { status: "draft" | "issued" | "void"; unused?: string }) {
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "void") return <Badge>Void</Badge>;
  if (unused !== undefined && money(unused).gt(0)) return <Badge tone="blue">Unused credit</Badge>;
  return <Badge tone="green">Issued</Badge>;
}

/** Posted supplier credit notes with credit left to apply or get refunded show "Unused credit". */
export function SupplierCreditStatusBadge({ status, unused }: { status: "draft" | "posted" | "void"; unused?: string }) {
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "void") return <Badge>Void</Badge>;
  if (unused !== undefined && money(unused).gt(0)) return <Badge tone="blue">Unused credit</Badge>;
  return <Badge tone="green">Posted</Badge>;
}

export function RecurringStatusBadge({ status }: { status: "active" | "paused" | "finished" }) {
  if (status === "active") return <Badge tone="green">Active</Badge>;
  if (status === "paused") return <Badge tone="amber">Paused</Badge>;
  return <Badge>Finished</Badge>;
}

export function ReceiptStatusBadge({ status }: { status: "draft" | "posted" | "void" }) {
  if (status === "draft") return <Badge tone="amber">Draft</Badge>;
  if (status === "void") return <Badge>Void</Badge>;
  return <Badge tone="green">Posted</Badge>;
}


/**
 * Right-aligned, tabular amount. Negative amounts are shown in parentheses.
 * `currency` puts the code in front for foreign amounts ("EUR 1,000.00");
 * leave it out (or null) for the base currency.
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
    <span className={`whitespace-nowrap tabular-nums ${negative ? "text-red-700" : ""} ${className}`}>
      {currency && text !== "" && <span className="mr-1 text-xs font-normal text-slate-500">{currency}</span>}
      {negative ? `(${text.slice(1)})` : text}
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="text-sm font-medium text-slate-900">{title}</p>
      {children && <div className="mt-2 text-sm text-slate-500">{children}</div>}
    </div>
  );
}

export const th = "px-4 py-2.5 text-left text-xs font-medium uppercase tracking-wide text-slate-500";
export const thRight = "px-4 py-2.5 text-right text-xs font-medium uppercase tracking-wide text-slate-500";
export const td = "px-4 py-2.5 text-sm text-slate-700";
export const tdRight = "px-4 py-2.5 text-right text-sm text-slate-900";

/** Downloads the current view as CSV. href is an /export/... URL carrying the page's filters. */
export function ExportLink({ href, label = "Export CSV", title }: { href: string; label?: string; title?: string }) {
  return (
    <a href={href} className={btn.secondary} title={title} download>
      {label}
    </a>
  );
}
