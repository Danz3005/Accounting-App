import Link from "next/link";

const LINKS = [
  { href: "/inventory", label: "Stock on hand" },
  { href: "/inventory/receipts", label: "Receipts" },
  { href: "/inventory/transfers", label: "Transfers" },
  { href: "/inventory/adjustments", label: "Adjustments" },
  { href: "/inventory/count", label: "Stock count" },
  { href: "/inventory/locations", label: "Locations" },
  { href: "/inventory/settings", label: "Settings" },
];

/** Tabs across the inventory pages. `current` is the active tab's href. */
export function InventoryTabs({ current }: { current: string }) {
  return (
    <nav className="-mt-2 mb-6 flex flex-wrap gap-1 border-b border-neutral-200 text-sm">
      {LINKS.map((l) => (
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
