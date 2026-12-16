"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CloseIcon, MenuIcon } from "@/components/icons";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Below the lg breakpoint the sidebar folds into a drawer that slides over the
 * page: the brand row (wordmark, Menu, plus whatever `actions` holds) stays at
 * the top, so content starts right under it. From lg up the panel is a plain
 * sidebar and the drawer behaviour is off. lg, not md, so a desktop zoomed
 * in to tablet width gets the full page instead of a squeezed one.
 *
 * Open: focus moves into the drawer and stays there (Tab wraps), and the page
 * behind stops scrolling.
 * Escape, the backdrop, Close or following a link closes it, and focus goes
 * back to the Menu button.
 */
export function MobileNav({ header, actions, children }: { header: ReactNode; actions?: ReactNode; children: ReactNode }) {
  // Reading the URL here would make the whole shell dynamic, so the drawer
  // closes when a link inside it is followed instead.
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const wasOpen = useRef(false);

  useEffect(() => {
    if (!open) {
      if (wasOpen.current) button.current?.focus();
      wasOpen.current = false;
      return;
    }
    wasOpen.current = true;
    panel.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        return;
      }
      // aria-modal promises focus stays in the drawer: Tab wraps at either end.
      if (e.key !== "Tab" || !panel.current) return;
      const focusable = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.getClientRects().length > 0,
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (e.shiftKey && (active === first || !panel.current.contains(active))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (active === last || !panel.current.contains(active))) {
        e.preventDefault();
        first.focus();
      }
    };
    const scroll = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = scroll;
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <>
      <div className="flex items-center gap-2">
        {header}
        <div className="ml-auto flex items-center gap-2 lg:hidden">
          {actions}
          <button
            ref={button}
            type="button"
            aria-expanded={open}
            aria-controls="app-sidebar-panel"
            onClick={() => setOpen(true)}
            className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 hover:bg-slate-50"
          >
            <MenuIcon />
            Menu
          </button>
        </div>
      </div>
      {open && (
        <div aria-hidden="true" onClick={() => setOpen(false)} className="fixed inset-0 z-40 bg-slate-950/40 lg:hidden" />
      )}
      <div
        ref={panel}
        id="app-sidebar-panel"
        role={open ? "dialog" : undefined}
        aria-modal={open ? true : undefined}
        aria-label={open ? "Menu" : undefined}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) setOpen(false);
        }}
        className={`${
          open
            ? "fixed inset-y-0 left-0 z-50 flex w-[min(20rem,85vw)] overflow-y-auto bg-white px-3.5 pb-5 shadow-[4px_0_24px_rgb(0_0_0/0.12)] [&>*]:shrink-0"
            : "hidden"
        } flex-1 flex-col gap-3.5 lg:static lg:z-auto lg:flex lg:w-auto lg:overflow-visible lg:p-0 lg:shadow-none`}
      >
        {open && (
          <div className="sticky top-0 z-10 -mx-3.5 flex items-center justify-between border-b border-slate-200 bg-white px-3.5 py-3 lg:hidden">
            <span className="text-sm font-semibold text-slate-900">Menu</span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 hover:bg-slate-50"
            >
              <CloseIcon />
              Close
            </button>
          </div>
        )}
        {children}
      </div>
    </>
  );
}
