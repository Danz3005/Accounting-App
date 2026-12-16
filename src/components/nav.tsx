"use client";

import Link from "next/link";
import { Suspense } from "react";
import { usePathname } from "next/navigation";
import type { Feature } from "@/db/schema";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";

/**
 * `match` is the path prefix that lights the link up, when it is wider than `href`; `also` are more
 * prefixes that light it (the other tab of a paired page, e.g. /supplier-payments for Payments).
 * `multiCurrency` links show only once the company uses a foreign currency.
 */
type NavLink = {
  href: string;
  label: string;
  feature?: Feature;
  match?: string;
  also?: string[];
  multiCurrency?: boolean;
};

/** A titled section of the sidebar; a group whose links are all hidden is left out. */
type NavGroup = { title?: string; links: NavLink[] };

/**
 * The sidebar's links, in sections; company settings are pinned to the foot.
 * Creating things lives in "+ New", so the nav holds places only.
 */
const GROUPS: NavGroup[] = [
  { links: [{ href: "/", label: "Dashboard" }] },
  {
    title: "Sales",
    links: [
      { href: "/customers", label: "Customers" },
      { href: "/invoices", label: "Invoices" },
      { href: "/invoices/recurring", label: "Recurring invoices" },
    ],
  },
  {
    title: "Purchases",
    links: [
      { href: "/suppliers", label: "Suppliers" },
      { href: "/bills", label: "Bills" },
    ],
  },
  // Each of these pages has a customer tab and a supplier tab (src/components/paired-tabs.ts), so one
  // link lights up for both and the sidebar stays put when the tab changes.
  {
    title: "Payments & credit",
    links: [
      { href: "/payments", label: "Payments", also: ["/supplier-payments"] },
      { href: "/refunds", label: "Refunds", also: ["/supplier-refunds"] },
      { href: "/credit-notes", label: "Credit notes", also: ["/supplier-credits"] },
    ],
  },
  // The product & service catalog is switched off for now (src/lib/catalog/enabled.ts); Inventory needs it.
  {
    title: "Products",
    links: CATALOG_ENABLED
      ? [
          { href: "/items", label: "Products & services" },
          { href: "/inventory", label: "Inventory", feature: "inventory" },
        ]
      : [],
  },
  {
    title: "Accounting",
    links: [
      { href: "/journal", label: "Journal" },
      { href: "/accounts", label: "Chart of accounts" },
      { href: "/assets", label: "Fixed assets" },
      { href: "/documents", label: "Documents" },
      { href: "/periods", label: "Fiscal periods" },
      { href: "/revaluation", label: "Revaluation", multiCurrency: true },
    ],
  },
  {
    title: "Reports",
    links: [
      { href: "/reports/profit-and-loss", label: "Profit & loss" },
      { href: "/reports/profit-and-loss-monthly", label: "Profit & loss by month" },
      { href: "/reports/balance-sheet", label: "Balance sheet" },
      { href: "/reports/cash-flow", label: "Cash flow" },
      { href: "/reports/trial-balance", label: "Trial balance" },
      { href: "/reports/aged-receivables", label: "Aged receivables" },
      { href: "/reports/aged-payables", label: "Aged payables" },
      { href: "/reports/tax", label: "Tax report" },
      { href: "/reports/fixed-assets", label: "Fixed asset schedule" },
      { href: "/reports/inventory-valuation", label: "Inventory valuation", feature: "inventory" },
    ],
  },
  {
    title: "Tools",
    links: [{ href: "/reports/tax-zakat", label: "Tax & zakat estimate" }],
  },
];

const FOOT: NavLink[] = [
  { href: "/members", label: "Members" },
  { href: "/settings/features", label: "Settings", match: "/settings" },
];

const ALL = [...GROUPS.flatMap((g) => g.links), ...FOOT];

/** The link for the current page: the longest prefix that matches, so /invoices/recurring doesn't also light up Invoices. */
function activeHref(pathname: string | null): string | null {
  if (pathname === null) return null;
  let best: { href: string; length: number } | null = null;
  for (const { href, match = href, also = [] } of ALL) {
    for (const prefix of [match, ...also]) {
      const hit = prefix === "/" ? pathname === "/" : pathname === prefix || pathname.startsWith(`${prefix}/`);
      if (hit && (best === null || prefix.length > best.length)) best = { href, length: prefix.length };
    }
  }
  return best?.href ?? null;
}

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
  const active = activeHref(pathname);
  const visible = (l: NavLink) => (!l.feature || features.includes(l.feature)) && (!l.multiCurrency || multiCurrency);
  /** A top-level link (Dashboard, Members, Settings) or, `nested`, one inside a section. */
  const item = (l: NavLink, nested = false) => (
    <Link
      key={l.href}
      href={l.href}
      aria-current={l.href === active ? "page" : undefined}
      ref={l.href === active ? showInSidebar : undefined}
      className={nested ? nestedClass : topClass}
    >
      {l.label}
    </Link>
  );
  return (
    <>
      <nav aria-label="Main" className="flex flex-col gap-5">
        {GROUPS.map((g) => ({ ...g, links: g.links.filter(visible) }))
          .filter((g) => g.links.length > 0)
          .map((g, i) =>
            g.title ? (
              <section key={g.title} aria-labelledby={`nav-group-${i}`}>
                <h2 id={`nav-group-${i}`} className="px-2.5 pb-1.5 text-sm font-semibold text-slate-900">
                  {g.title}
                </h2>
                <div className="ml-2.5 flex flex-col gap-0.5 border-l border-slate-200">{g.links.map((l) => item(l, true))}</div>
              </section>
            ) : (
              <div key={i} className="flex flex-col gap-0.5">
                {g.links.map((l) => item(l))}
              </div>
            ),
          )}
      </nav>
      <nav aria-label="Settings" className="mt-auto flex flex-col gap-0.5 border-t border-slate-200 pt-3">
        {FOOT.map((l) => item(l))}
      </nav>
    </>
  );
}

/** Top-level links: full size, dark, like the section headings. */
const topClass =
  "flex min-h-9 items-center rounded-md px-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-100 aria-[current=page]:bg-slate-200";
/**
 * Links inside a section: smaller and lighter, indented on the section's guide line; the current one
 * darkens the line next to it.
 */
const nestedClass =
  "-ml-px flex min-h-8 items-center rounded-r-md border-l-2 border-transparent pr-2.5 pl-3.5 text-[13px] text-slate-600 hover:bg-slate-100 hover:text-slate-900 aria-[current=page]:border-slate-900 aria-[current=page]:bg-slate-100 aria-[current=page]:font-semibold aria-[current=page]:text-slate-900";

