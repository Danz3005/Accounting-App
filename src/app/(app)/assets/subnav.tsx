import Link from "next/link";

const LINKS = [
  { href: "/assets", label: "Register" },
  { href: "/assets/depreciation", label: "Depreciation runs" },
  { href: "/assets/classes", label: "Asset classes" },
];

/** Tabs across the fixed asset pages. `current` is the active tab's href. */
export function AssetTabs({ current }: { current: string }) {
  return (
    <nav className="-mt-2 mb-6 flex flex-wrap gap-1 border-b border-slate-200 text-sm">
      {LINKS.map((l) => (
        <Link
          key={l.href}
          href={l.href}
          aria-current={l.href === current ? "page" : undefined}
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
