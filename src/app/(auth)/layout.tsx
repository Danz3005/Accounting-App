import type { ReactNode } from "react";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <svg width="32" height="32" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect x="1" y="1" width="26" height="26" stroke="#71717A" />
            <path d="M1 1L27 27M27 1L1 27" stroke="#71717A" />
          </svg>
          <div className="text-2xl font-semibold text-slate-900">Ledger</div>
          <div className="text-slate-600">Double-entry accounting</div>
        </div>
        <div className="rounded-[10px] border border-slate-300 bg-white p-6">{children}</div>
      </div>
    </main>
  );
}
