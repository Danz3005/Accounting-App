"use client";

import Link from "next/link";
import { Suspense } from "react";
import { usePathname } from "next/navigation";
import type { Feature } from "@/db/schema";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";

type NavLink = { href: string; label: string; feature?: Feature; multiCurrency?: boolean };

const GROUPS: Array<{ title?: string; links: NavLink[] }> = [
  {
    links: [{ href: "/", label: "Dashboard" }],
  },
  {
    title: "Sales",
    links: [
      { href: "/invoices", label: "Invoices" },
      { href: "/credit-notes", label: "Credit Notes" },
      { href: "/payments", label: "Payments" },
      { href: "/refunds", label: "Refunds" },
      { href: "/invoices/recurring", label: "Recurring Invoices" },
      { href: "/customers", label: "Customers" },
    ],
  },
  {
    title: "Purchases",
    links: [
      { href: "/bills", label: "Bills" },
      { href: "/supplier-credits", label: "Supplier Credit Notes" },
      { href: "/supplier-payments", label: "Supplier Payments" },
      { href: "/supplier-refunds", label: "Supplier Refunds" },
      { href: "/suppliers", label: "Suppliers" },
    ],
  },
  // The product & service catalog is switched off for now (src/lib/catalog/enabled.ts); Inventory needs it.
  ...(CATALOG_ENABLED
    ? [
        {
          title: "Products",
          links: [
            { href: "/items", label: "Products & Services" },
            { href: "/inventory", label: "Inventory", feature: "inventory" as const },
          ],
        },
      ]
    : []),
  {
    title: "Accounting",
    links: [
      { href: "/journal", label: "Journal" },
      { href: "/accounts", label: "Chart of Accounts" },
      { href: "/assets", label: "Fixed Assets" },
      { href: "/documents", label: "Documents" },
      { href: "/periods", label: "Fiscal Periods" },
      { href: "/revaluation", label: "Revaluation", multiCurrency: true },
    ],
  },
  {
    title: "Reports",
    links: [
      { href: "/reports/profit-and-loss", label: "Profit & Loss" },
      { href: "/reports/profit-and-loss-monthly", label: "Profit & Loss by Month" },
      { href: "/reports/balance-sheet", label: "Balance Sheet" },
      { href: "/reports/cash-flow", label: "Cash Flow" },
      { href: "/reports/aged-receivables", label: "Aged Receivables" },
      { href: "/reports/aged-payables", label: "Aged Payables" },
      { href: "/reports/fixed-assets", label: "Fixed Asset Schedule" },
      { href: "/reports/tax", label: "Tax Report" },
      { href: "/reports/tax-zakat", label: "Tax & Zakat Estimate" },
      { href: "/reports/trial-balance", label: "Trial Balance" },
      { href: "/reports/inventory-valuation", label: "Inventory Valuation", feature: "inventory" },
    ],
  },
  {
    title: "Company",
    links: [
      { href: "/members", label: "Members" },
      { href: "/settings/features", label: "Settings" },
    ],
  },
];

/** Brings the current page's link into view when the sidebar's list is longer than the window. */
const showInSidebar = (el: HTMLAnchorElement | null) => el?.scrollIntoView({ block: "nearest" });

/**
 * Links for the company's enabled features (Revaluation only once it uses a
 * foreign currency). The active link depends on the
 * URL, so it streams in; the shell shows plain links.
 */
export function Nav({ features = [], multiCurrency = false }: { features?: Feature[]; multiCurrency?: boolean }) {
  return (
    <Suspense fallback={<NavLinks pathname={null} features={features} multiCurrency={multiCurrency} />}>
      <ActiveNav features={features} multiCurrency={multiCurrency} />
    </Suspense>
  );
}

function ActiveNav({ features, multiCurrency }: { features: Feature[]; multiCurrency: boolean }) {
  return <NavLinks pathname={usePathname()} features={features} multiCurrency={multiCurrency} />;
}

function NavLinks({
  pathname,
  features,
  multiCurrency,
}: {
  pathname: string | null;
  features: Feature[];
  multiCurrency: boolean;
}) {
  const matches = (href: string) =>
    pathname !== null &&
    (href === "/"
      ? pathname === "/"
      : href === "/settings/features"
        ? pathname.startsWith("/settings")
        : pathname === href || pathname.startsWith(`${href}/`));
  // The longest matching link wins, so /invoices/recurring isn't also Invoices.
  const active = GROUPS.flatMap((g) => g.links)
    .filter((l) => matches(l.href))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const isActive = (href: string) => href === active;
  return (
    <nav className="flex flex-col gap-5">
      {GROUPS.map((g, i) => (
        <div key={g.title ?? i} className="flex flex-col gap-0.5">
          {g.title && (
            <p className="px-3 pb-1 text-[11px] font-medium uppercase tracking-wider text-neutral-400">{g.title}</p>
          )}
          {g.links
            .filter((l) => (!l.feature || features.includes(l.feature)) && (!l.multiCurrency || multiCurrency))
            .map((l) => (
              <Link
                key={l.href}
                href={l.href}
                aria-current={isActive(l.href) ? "page" : undefined}
                ref={isActive(l.href) ? showInSidebar : undefined}
                className={`rounded-md px-3 py-1.5 text-sm ${
                  isActive(l.href)
                    ? "bg-navy-50 font-medium text-navy-800"
                    : "text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950"
                }`}
              >
                {l.label}
              </Link>
            ))}
        </div>
      ))}
    </nav>
  );
}
