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
 * Viewers see the books without the buttons and forms that change them
 * (pages hide those with `canWrite`); this says why.
 */
async function ViewOnlyNotice() {
  const role = await currentRole();
  if (!role || can(role, "books.write")) return null;
  return (
    <div role="status" className="border-b border-navy-100 bg-navy-50 px-4 py-2 text-center text-sm text-navy-900 print:hidden">
      You have view-only access to these books: you can read and export everything.
    </div>
  );
}

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen">
      <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-neutral-200 bg-white lg:flex print:hidden">
        <div className="flex items-center gap-2.5 px-5 pb-6 pt-5">
          <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-md bg-navy-800 text-xs font-semibold text-white">L</span>
          <span className="text-[15px] font-semibold tracking-tight text-neutral-950">Ledger</span>
        </div>
        {/* The links scroll inside the sidebar; the signed-in user stays in view below them. */}
        <div className="nav-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4">
          <Suspense fallback={<Nav />}>
            <CompanyNav />
          </Suspense>
        </div>
        <div className="border-t border-neutral-200 px-3 py-3">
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
          <div className="mt-4 border-t border-neutral-200 pt-4">
            <Suspense fallback={null}>
              <UserMenu />
            </Suspense>
          </div>
        </MobileMenu>
        <Suspense fallback={null}>
          <ViewOnlyNotice />
        </Suspense>
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-10 lg:px-10 print:max-w-none print:p-0">{children}</main>
      </div>
    </div>
  );
}
