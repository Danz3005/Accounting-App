import Link from "next/link";
import type { ReactNode } from "react";
import { formatMoney, money } from "@/lib/money";

const btnBase =
  "inline-flex h-9 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3.5 text-sm font-medium disabled:cursor-not-allowed";

export const btn = {
  primary: `${btnBase} bg-navy-800 text-white hover:bg-navy-900 disabled:bg-neutral-200 disabled:text-neutral-500`,
  secondary: `${btnBase} border border-neutral-200 bg-white text-neutral-900 hover:border-neutral-300 hover:bg-neutral-50 disabled:opacity-50`,
  danger: `${btnBase} border border-neutral-200 bg-white text-red-700 hover:border-red-200 hover:bg-red-50 disabled:opacity-50`,
  ghost: "inline-flex items-center gap-1 rounded-md px-2 py-1 text-sm text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950",
};

export const input =
  "block w-full rounded-md border border-neutral-200 bg-white px-2.5 py-1.5 text-sm text-neutral-950 placeholder:text-neutral-400 hover:border-neutral-300 focus:border-navy-600 focus:outline-none focus:ring-1 focus:ring-navy-600 disabled:bg-neutral-50 disabled:text-neutral-500";

export const label = "mb-1.5 block text-xs font-medium text-neutral-600";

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
    <div className="mb-8">
      {back && (
        <Link href={back.href} className="mb-3 inline-block text-sm text-neutral-500 hover:text-navy-700">
          ← {back.label}
        </Link>
      )}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-950">{title}</h1>
          {subtitle && <p className="mt-1 text-sm text-neutral-500">{subtitle}</p>}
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
    <fieldset disabled className="min-w-0 [&_button]:hidden [&_input]:bg-neutral-50 [&_select]:bg-neutral-50 [&_textarea]:bg-neutral-50">
      {children}
    </fieldset>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  // A table wider than the card scrolls inside it, so the page itself never scrolls sideways.
  return <div className={`overflow-x-auto rounded-lg border border-neutral-200 bg-white ${className}`}>{children}</div>;
}

export function Badge({
  tone = "slate",
  children,
}: {
  tone?: "slate" | "green" | "amber" | "red" | "blue";
  children: ReactNode;
}) {
  // Quiet by design: a white pill with a coloured dot, so a list of
  // statuses reads as black and white with a hint of state.
  const dots = {
    slate: "bg-neutral-400",
    green: "bg-emerald-500",
    amber: "bg-amber-500",
    red: "bg-red-600",
    blue: "bg-navy-600",
  };
  const text = tone === "red" ? "text-red-700" : tone === "blue" ? "text-navy-800" : "text-neutral-700";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border border-neutral-200 bg-white px-2 py-0.5 text-xs font-medium ${text}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${dots[tone]}`} />
      <span>{children}</span>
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
      {currency && text !== "" && <span className="mr-1 text-xs font-normal text-neutral-500">{currency}</span>}
      {negative ? `(${text.slice(1)})` : text}
    </span>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="px-6 py-12 text-center">
      <p className="text-sm font-medium text-neutral-900">{title}</p>
      {children && <div className="mt-2 text-sm text-neutral-500">{children}</div>}
    </div>
  );
}

export const th = "px-4 py-2.5 text-left text-xs font-medium text-neutral-500";
export const thRight = "px-4 py-2.5 text-right text-xs font-medium text-neutral-500";
export const td = "px-4 py-2.5 text-sm text-neutral-700";
export const tdRight = "px-4 py-2.5 text-right text-sm text-neutral-950";

/** Downloads the current view as CSV. href is an /export/... URL carrying the page's filters. */
export function ExportLink({ href, label = "Export CSV", title }: { href: string; label?: string; title?: string }) {
  return (
    <a href={href} className={btn.secondary} title={title} download>
      {label}
    </a>
  );
}
