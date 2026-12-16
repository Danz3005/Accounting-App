"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { useRouteModal } from "@/components/route-modal";
import { CardHeader, PanelSwitch, type PanelView } from "@/components/side-panel-parts";

export interface SidePanel {
  title: string;
  /** The panel's X, Escape and its own Cancel. */
  onClose: () => void;
  content: ReactNode;
}

/**
 * A form with a panel open beside it, both usable at once: "+ New customer" on an invoice opens the
 * customer form next to the invoice, and whatever is typed on either stays while you move between them.
 *
 * In a pop-up (RouteModal) the panel is a second card in the same dialog; on a page it is a column
 * beside the form. Where the two don't fit side by side (below xl in a pop-up, 2xl on a page, where the
 * nav takes room) a switch shows one at a time. The panel is drawn outside the form (a portal in a
 * pop-up, a sibling on a page), so its own form never submits the main one.
 */
export function WithSidePanel({
  mainTitle,
  panel,
  returnFocus,
  children,
}: {
  /** The form's name on the switch, on a page ("New invoice"); a pop-up uses its own title. */
  mainTitle: string;
  /** The open panel, or null. */
  panel: SidePanel | null;
  /** Where focus goes when the panel closes and took it along (usually the button that opened it). */
  returnFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const modal = useRouteModal();
  const open = panel !== null;
  const title = panel?.title ?? "";

  // The pop-up keeps one close function for the side card; it calls the latest onClose.
  const onCloseRef = useRef(panel?.onClose);
  useLayoutEffect(() => {
    onCloseRef.current = panel?.onClose;
  });
  const setAside = modal?.setAside;
  useLayoutEffect(() => {
    if (!setAside || !open) return;
    setAside({ title, close: () => onCloseRef.current?.() });
    return () => setAside(null);
  }, [setAside, open, title]);

  // Closing removes whatever had focus in the panel: put it back in the form, once the form shows again.
  const wasOpen = useRef(false);
  useEffect(() => {
    const closed = wasOpen.current && !open;
    wasOpen.current = open;
    if (!closed) return;
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement;
      if (!active || active === document.body || active.tagName === "DIALOG") returnFocus?.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, returnFocus]);

  // On a page, the switch shows the panel when it opens.
  const [view, setView] = useState<PanelView>("aside");
  const [shownOpen, setShownOpen] = useState(open);
  if (shownOpen !== open) {
    setShownOpen(open);
    if (open) setView("aside");
  }

  if (modal) {
    return (
      <>
        {children}
        {panel && modal.asideSlot && createPortal(panel.content, modal.asideSlot)}
      </>
    );
  }

  return (
    <>
      {panel && (
        <PanelSwitch
          className="mb-4 2xl:hidden"
          mainLabel={mainTitle}
          asideLabel={panel.title}
          view={view}
          onChange={setView}
        />
      )}
      {/* The form keeps this place in the tree whether or not the panel is open, so it never remounts. */}
      <div className="2xl:flex 2xl:items-start 2xl:gap-6">
        <div className={`min-w-0 2xl:flex-1 ${panel && view === "aside" ? "max-2xl:hidden" : ""}`}>{children}</div>
        {panel && (
          <section
            aria-label={panel.title}
            onKeyDown={(e) => {
              if (e.key === "Escape") panel.onClose();
            }}
            className={`overflow-hidden rounded-xl border border-slate-300 bg-slate-100 2xl:sticky 2xl:top-6 2xl:w-[22rem] 2xl:flex-none ${
              view === "main" ? "max-2xl:hidden" : ""
            }`}
          >
            <CardHeader title={panel.title} onClose={panel.onClose} closeLabel={`Close ${panel.title}`} />
            <div className="p-5">{panel.content}</div>
          </section>
        )}
      </div>
    </>
  );
}
