import { Suspense, type ReactNode } from "react";
import { MobileMenu } from "@/components/mobile-menu";
import { Nav } from "@/components/nav";
import { UserMenu } from "@/components/user-menu";
import { can } from "@/lib/auth/permissions";
import { currentRole, navState } from "@/lib/context";

/** The links depend on the company's enabled modules and currencies, so they stream in. */
async function CompanyNav() {
  const { features, multiCurrency } = await navState();
  return <Nav features={features} multiCurrency={multiCurrency} />;
}

/**
 * Viewers see every page as it is; this tells them up front that saving is
 * refused (the server actions enforce it), so the buttons don't surprise them.
 */
async function ViewOnlyNotice() {
  const role = await currentRole();
  if (!role || can(role, "books.write")) return null;
  return (
    <div role="status" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-900 print:hidden">
      You have view-only access to these books: you can read and export everything, but changes are not saved.
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col bg-slate-900 lg:flex print:hidden">
        <div className="px-6 pb-5 pt-5">
          <div className="text-lg font-semibold tracking-tight text-white">Ledger</div>
          <div className="text-xs text-slate-400">Double-entry accounting</div>
        </div>
        {/* The links scroll inside the sidebar; the signed-in user stays in view below them. */}
        <div className="nav-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <Suspense fallback={<Nav />}>
            <CompanyNav />
          </Suspense>
        </div>
        <div className="border-t border-slate-800 px-3 py-4">
          {/* The signed-in user is request data, so it streams in. */}
          <Suspense fallback={<div className="h-9" />}>
            <UserMenu />
          </Suspense>
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <MobileMenu>
          <Suspense fallback={<Nav />}>
            <CompanyNav />
          </Suspense>
          <div className="mt-4 border-t border-slate-800 pt-4">
            <Suspense fallback={null}>
              <UserMenu />
            </Suspense>
          </div>
        </MobileMenu>
        <Suspense fallback={null}>
          <ViewOnlyNotice />
        </Suspense>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8 lg:px-8 print:max-w-none print:p-0">{children}</main>
      </div>
    </div>
  );
}
