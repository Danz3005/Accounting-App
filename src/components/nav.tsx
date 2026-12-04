"use client";

import Link from "next/link";
import { Suspense } from "react";
import { usePathname } from "next/navigation";
import type { Feature } from "@/db/schema";

const LINKS: Array<{ href: string; label: string; feature?: Feature }> = [
  { href: "/", label: "Dashboard" },
  { href: "/invoices", label: "Invoices" },
  { href: "/payments", label: "Payments" },
  { href: "/customers", label: "Customers" },
  { href: "/items", label: "Products & Services" },
  { href: "/inventory", label: "Inventory", feature: "inventory" },
  { href: "/suppliers", label: "Suppliers", feature: "inventory" },
  { href: "/journal", label: "Journal" },
  { href: "/accounts", label: "Chart of Accounts" },
  { href: "/reports/trial-balance", label: "Trial Balance" },
  { href: "/reports/inventory-valuation", label: "Inventory Valuation", feature: "inventory" },
  { href: "/periods", label: "Fiscal Periods" },
  { href: "/members", label: "Members" },
  { href: "/settings/features", label: "Settings" },
];

/**
 * Links for the company's enabled features. The active link depends on the
 * URL, so it streams in; the shell shows plain links.
 */
export function Nav({ features = [] }: { features?: Feature[] }) {
  return (
    <Suspense fallback={<NavLinks pathname={null} features={features} />}>
      <ActiveNav features={features} />
    </Suspense>
  );
}

function ActiveNav({ features }: { features: Feature[] }) {
  return <NavLinks pathname={usePathname()} features={features} />;
}

function NavLinks({ pathname, features }: { pathname: string | null; features: Feature[] }) {
  return (
    <nav className="flex flex-col gap-0.5">
      {LINKS.filter((l) => !l.feature || features.includes(l.feature)).map((l) => {
        const active = pathname !== null && (l.href === "/" ? pathname === "/" : pathname.startsWith(l.href));
        return (
          <Link
            key={l.href}
            href={l.href}
            className={`rounded-md px-3 py-2 text-sm font-medium ${
              active ? "bg-slate-800 text-white" : "text-slate-300 hover:bg-slate-800/60 hover:text-white"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
