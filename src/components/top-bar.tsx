"use client";

import Link from "next/link";
import { Fragment } from "react";
import { logoutAction } from "@/app/actions/auth";
import type { Feature } from "@/db/schema";
import { Menu, menuItem, menuLabel } from "@/components/menu";
import { btn } from "@/components/ui";
import { CATALOG_ENABLED } from "@/lib/catalog/enabled";

type NewLink = [href: string, label: string];

/** "+ New" quick-create menu, grouped like the sidebar. */
export function NewMenu({ features }: { features: Feature[] }) {
  const inventory = features.includes("inventory");
  const groups: Array<[group: string, links: NewLink[]]> = [
    [
      "Sales",
      [
        ["/invoices/new", "Invoice"],
        ["/credit-notes/new", "Credit note"],
        ["/payments/new", "Customer payment"],
        ["/invoices/recurring/new", "Recurring invoice"],
        ["/customers/new", "Customer"],
      ],
    ],
    [
      "Purchases",
      [
        ["/bills/new", "Bill"],
        ["/supplier-credits/new", "Supplier credit note"],
        ["/supplier-payments/new", "Supplier payment"],
        ["/suppliers/new", "Supplier"],
        ...(inventory ? ([["/inventory/receipts/new", "Stock receipt"]] as NewLink[]) : []),
      ],
    ],
    [
      "Accounting",
      [
        // The product & service catalog is switched off for now (src/lib/catalog/enabled.ts).
        ...(CATALOG_ENABLED ? ([["/items/new", "Product or service"]] as NewLink[]) : []),
        ["/journal/new", "Journal entry"],
        ["/accounts/new", "Account"],
        ["/assets/new", "Fixed asset"],
        ["/assets/depreciation/new", "Depreciation run"],
      ],
    ],
  ];
  const items = (close: () => void) =>
    groups.map(([group, links], i) => (
      <Fragment key={group}>
        {i > 0 && <hr className="my-1 border-slate-200" />}
        <div className={menuLabel}>{group}</div>
        {links.map(([href, label]) => (
          <Link key={href} href={href} className={menuItem} onClick={close}>
            {label}
          </Link>
        ))}
      </Fragment>
    ));
  return (
    <Menu label="New" className={btn.primary} button="+ New">
      {items}
    </Menu>
  );
}

/** Avatar button with the user's name and role, and Log out. Company settings live in the sidebar. */
export function UserMenuButton({ name, email, role }: { name: string; email: string; role: string | null }) {
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
  return (
    <Menu
      label="User menu"
      className="group grid size-11 place-items-center rounded-full"
      button={
        <span
          aria-hidden="true"
          className="grid size-9 place-items-center rounded-full bg-slate-300 text-xs font-semibold text-slate-700 transition-shadow group-hover:shadow-[0_0_0_3px_var(--color-slate-200)] group-aria-expanded:shadow-[0_0_0_3px_var(--color-slate-200)]"
        >
          {initials}
        </span>
      }
    >
      {() => (
        <>
          <div className={menuLabel}>
            <div className="font-medium text-slate-900">{name}</div>
            <div className="truncate">{email}</div>
            {role && <div className="capitalize">{role}</div>}
          </div>
          <hr className="my-1 border-slate-200" />
          <form action={logoutAction}>
            <button type="submit" className={menuItem}>
              Log out
            </button>
          </form>
        </>
      )}
    </Menu>
  );
}
