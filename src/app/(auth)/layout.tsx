import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-neutral-50 px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3 text-center">
          <span aria-hidden="true" className="grid h-9 w-9 place-items-center rounded-lg bg-navy-800 text-sm font-semibold text-white">L</span>
          <div>
            <div className="text-xl font-semibold tracking-tight text-neutral-950">Ledger</div>
            <div className="text-sm text-neutral-500">Double-entry accounting</div>
          </div>
        </div>
        <div className="rounded-xl border border-neutral-200 bg-white p-6 sm:p-8">{children}</div>
      </div>
    </div>
  );
}
