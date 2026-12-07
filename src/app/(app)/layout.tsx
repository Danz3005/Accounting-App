import { Suspense, type ReactNode } from "react";
import { Nav } from "@/components/nav";
import { UserMenu } from "@/components/user-menu";
import { navState } from "@/lib/context";

/** The links depend on the company's enabled modules and currencies, so they stream in. */
async function CompanyNav() {
  const { features, multiCurrency } = await navState();
  return <Nav features={features} multiCurrency={multiCurrency} />;
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden print:hidden h-screen w-60 shrink-0 flex-col bg-slate-900 px-3 py-5 md:flex">
        <div className="mb-6 px-3">
          <div className="text-lg font-semibold tracking-tight text-white">Ledger</div>
          <div className="text-xs text-slate-400">Double-entry accounting</div>
        </div>
        <Suspense fallback={<Nav />}>
          <CompanyNav />
        </Suspense>
        <div className="mt-auto border-t border-slate-800 pt-4">
          {/* The signed-in user is request data, so it streams in. */}
          <Suspense fallback={<div className="h-14" />}>
            <UserMenu />
          </Suspense>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="border-b border-slate-200 bg-slate-900 px-4 py-3 md:hidden print:hidden">
          <span className="font-semibold text-white">Ledger</span>
          <div className="mt-2 [&_nav]:flex-row [&_nav]:flex-wrap">
            <Suspense fallback={<Nav />}>
              <CompanyNav />
            </Suspense>
          </div>
          <div className="mt-2">
            <Suspense fallback={null}>
              <UserMenu />
            </Suspense>
          </div>
        </div>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-8 md:px-8 print:max-w-none print:p-0">{children}</main>
      </div>
    </div>
  );
}
