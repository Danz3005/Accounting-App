import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { MobileNav } from "@/components/mobile-nav";
import { Nav } from "@/components/nav";
import { CompanyName, CompanyNav, TopBarActions, ViewOnlyNotice } from "@/components/user-menu";

/**
 * App shell: a white sidebar (wordmark, company, the nav groups, company
 * settings at the foot) and a top bar with "+ New" and the user menu.
 * Company, links and user stream in.
 * Below lg (phones, tablets, or a desktop zoomed in past ~130%) the sidebar
 * folds into a drawer (MobileNav) and "+ New" and the user menu move up into
 * the brand row, so the page keeps its full width. Pages fill the screen up to
 * 1920px; on wider screens the page and the top bar's contents share one
 * centred column, so "+ New" stays above the page's right edge.
 */
export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col lg:flex-row">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg border border-slate-900 bg-white px-4 py-2.5 font-medium text-slate-900 focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
      >
        Skip to content
      </a>
      <aside className="flex w-full flex-none flex-col gap-3.5 border-b border-slate-300 bg-white px-3.5 py-2.5 print:hidden lg:sticky lg:top-0 lg:h-screen lg:w-60 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:py-5">
        <MobileNav
          header={
            <Link href="/" className="flex min-h-11 items-center px-1.5 text-xl font-semibold tracking-tight text-slate-900">
              Ledger
            </Link>
          }
          actions={
            <Suspense fallback={<div className="size-11" />}>
              <TopBarActions />
            </Suspense>
          }
        >
          <Suspense fallback={<div className="h-6" />}>
            <CompanyName />
          </Suspense>
          <Suspense fallback={<Nav />}>
            <CompanyNav />
          </Suspense>
        </MobileNav>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="hidden border-b border-slate-300 bg-white print:hidden lg:block">
          <div className="mx-auto flex min-h-16 w-full max-w-[120rem] items-center justify-end gap-2.5 px-5 py-2.5 md:px-6">
            <Suspense fallback={<div className="size-11" />}>
              <TopBarActions />
            </Suspense>
          </div>
        </header>
        <Suspense fallback={null}>
          <ViewOnlyNotice />
        </Suspense>
        <main id="main" tabIndex={-1} className="mx-auto w-full max-w-[120rem] flex-1 p-5 pt-7 outline-none md:p-6 md:pt-7 print:max-w-none print:p-0">
          {children}
        </main>
      </div>
    </div>
  );
}
