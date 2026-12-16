import Link from "next/link";

const LINKS = [
  { href: "/inventory", label: "Stock on hand" },
  { href: "/inventory/receipts", label: "Receipts" },
  { href: "/inventory/transfers", label: "Transfers" },
  { href: "/inventory/adjustments", label: "Adjustments" },
  { href: "/inventory/count", label: "Stock count" },
  { href: "/inventory/locations", label: "Locations" },
];

/** Tabs across the inventory pages. `current` is the active tab's href. Settings is the gear by the Inventory title. */
export function InventoryTabs({ current }: { current: string }) {
  return (
    <nav className="-mt-2 mb-6 flex flex-wrap gap-1 border-b border-neutral-200 text-sm">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          className={`-mb-px flex min-h-11 items-center border-b-2 px-3.5 ${
            l.href === current
              ? "border-slate-900 font-semibold text-slate-900"
              : "border-transparent text-slate-600 hover:text-slate-900"
          }`}
        >
          {l.label}
        </Link>
      ))}
    </nav>
  );
}
