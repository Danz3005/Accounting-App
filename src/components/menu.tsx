"use client";

import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";

/**
 * Disclosure button that shows a small list of links. Closes on outside click,
 * Escape, or choosing an item. It is a disclosure, not an ARIA menu, so links
 * stay reachable with Tab and no menu role is announced.
 *
 * fixed: places the list against the viewport instead of the button's box, so
 * a scrolling container (a table's TableScroll) can't clip it. It closes when
 * the page scrolls or resizes, as it would drift from its button.
 */
export function Menu({
  label,
  button,
  className,
  align = "right",
  fixed = false,
  children,
}: {
  label: string;
  button: ReactNode;
  className: string;
  align?: "left" | "right";
  fixed?: boolean;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState<CSSProperties>();
  const ref = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    // Escape hands focus back to the button, so it isn't lost with the closed list.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onMove = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    if (fixed) {
      window.addEventListener("scroll", onMove, true);
      window.addEventListener("resize", onMove);
    }
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
    };
  }, [open, fixed]);
  function toggle() {
    if (!open && fixed && buttonRef.current) {
      const r = buttonRef.current.getBoundingClientRect();
      const below = window.innerHeight - r.bottom;
      setPlace({
        position: "fixed",
        // Opens upward when there is less room below than above (rows near the bottom).
        ...(below < 200 && r.top > below ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }),
        ...(align === "right" ? { right: window.innerWidth - r.right } : { left: r.left }),
      });
    }
    setOpen((o) => !o);
  }
  return (
    <div className="relative inline-flex" ref={ref}>
      <button
        ref={buttonRef}
        type="button"
        className={className}
        aria-label={label}
        aria-expanded={open}
        aria-controls={id}
        onClick={toggle}
      >
        {button}
      </button>
      {open && (
        <div
          id={id}
          style={fixed ? place : undefined}
          className={
            `${fixed ? "" : `absolute top-[calc(100%+6px)] ${align === "right" ? "right-0" : "left-0"}`}
            z-20 flex max-h-[calc(100dvh-5rem)]
            min-w-56 flex-col overflow-y-auto rounded-lg border border-slate-300 bg-white p-1.5 shadow-[0_6px_20px_rgb(0_0_0/0.08)]`}
        >
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

export const menuItem =
  "flex min-h-10 w-full items-center justify-between gap-3 rounded-md px-2.5 text-left text-slate-900 hover:bg-slate-100";
export const menuLabel = "px-2.5 pt-2 pb-1 text-xs text-slate-600";
