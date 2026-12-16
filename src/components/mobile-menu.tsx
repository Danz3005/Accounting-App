"use client";

import { useId, useState, type ReactNode } from "react";

/**
 * The top bar on screens too narrow for the sidebar: the links stay folded
 * away behind a Menu button and close again once one is chosen.
 */
export function MobileMenu({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  return (
    <div className="sticky top-0 z-30 border-b border-neutral-200 bg-white lg:hidden print:hidden">
      <div className="flex items-center justify-between px-4 py-3">
        <span className="flex items-center gap-2.5">
          <span aria-hidden="true" className="grid h-6 w-6 place-items-center rounded-md bg-navy-800 text-xs font-semibold text-white">L</span>
          <span className="font-semibold tracking-tight text-neutral-950">Ledger</span>
        </span>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpen((o) => !o)}
          className="inline-flex items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium text-neutral-700 ring-1 ring-inset ring-neutral-200 hover:bg-neutral-50 hover:text-neutral-950"
        >
          <svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
            {open ? <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" /> : <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />}
          </svg>
          {open ? "Close" : "Menu"}
        </button>
      </div>
      <div
        id={panelId}
        // Following a link closes the menu; the page underneath is what was asked for.
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) setOpen(false);
        }}
        className={`${open ? "" : "hidden"} max-h-[calc(100dvh-3.25rem)] overflow-y-auto border-t border-neutral-200 px-3 py-4`}
      >
        {children}
      </div>
    </div>
  );
}
