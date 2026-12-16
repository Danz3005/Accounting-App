import Link from "next/link";
import type { MemberRole } from "@/db/schema";
import { can } from "@/lib/auth/permissions";
import { MULTI_CURRENCY_ENABLED } from "@/lib/currency/enabled";

/** Tabs across the settings pages. The audit log shows only for roles that may read it; Currencies only while multiple currencies are on. */
export function SettingsTabs({ current, role }: { current: string; role: MemberRole }) {
  const links = [
    { href: "/settings/features", label: "Features" },
    ...(MULTI_CURRENCY_ENABLED ? [{ href: "/settings/currencies", label: "Currencies" }] : []),
    { href: "/settings/tax-codes", label: "Tax codes" },
    { href: "/settings/opening-balances", label: "Opening balances" },
    ...(can(role, "audit.view") ? [{ href: "/settings/audit-log", label: "Audit log" }] : []),
  ];
  return (
    <nav className="-mt-2 mb-6 flex flex-wrap gap-1 border-b border-neutral-200 text-sm">
      {links.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={`-mb-px border-b-2 px-3 py-2 ${
            l.href === current
              ? "border-navy-800 font-medium text-navy-800"
              : "border-transparent text-neutral-500 hover:text-neutral-950"
          }`}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
