"use client";

import Link from "next/link";
import { CriticalIcon } from "@/components/icons";
import { btn } from "@/components/ui";

/**
 * A page failed to load. The message stays generic (server errors can carry
 * internals); the digest is a reference that matches the server log.
 */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="max-w-2xl rounded-[10px] border-[1.5px] border-slate-900 bg-white p-6">
      <h1 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
        <CriticalIcon size={18} />
        This page couldn&apos;t be loaded
      </h1>
      <p className="mt-2 text-slate-700">
        Nothing was saved or changed. Try again, and if it keeps happening, pass the reference below to whoever runs
        Ledger for you.
      </p>
      {error.digest && (
        <p className="mt-2 text-[13px] text-slate-600">
          Reference: <code className="tabular-nums text-slate-900">{error.digest}</code>
        </p>
      )}
      {process.env.NODE_ENV === "development" && error.message && (
        <p className="mt-2 text-[13px] text-slate-600">Development detail: {error.message}</p>
      )}
      <div className="mt-5 flex flex-wrap gap-2.5">
        <button type="button" onClick={reset} className={btn.primary}>
          Try again
        </button>
        <Link href="/" className={btn.secondary}>
          Back to dashboard
        </Link>
      </div>
    </div>
  );
}
