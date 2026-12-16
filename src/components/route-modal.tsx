"use client";

import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { CardHeader, PanelSwitch, type PanelView } from "@/components/side-panel-parts";

/** A side card open beside the pop-up (see WithSidePanel): its title, and what its X and Escape do. */
export interface ModalAside {
  title: string;
  close: () => void;
}

const ModalContext = createContext<{
  close: () => void;
  /** Opens the side card beside the pop-up, or with null closes it. */
  setAside: (aside: ModalAside | null) => void;
  /** Where the open side card's body goes (a portal target); null while none is open. */
  asideSlot: HTMLElement | null;
} | null>(null);

/**
 * The open RouteModal, for forms that render a Cancel button and adjust their
 * redirect when shown in one. Null on a full page.
 */
export function useRouteModal() {
  return useContext(ModalContext);
}

// Each card of the pop-up: the main one, and the side card when a form opens one.
const card =
  "flex max-h-[90dvh] flex-col overflow-hidden rounded-xl border border-slate-300 bg-slate-100 shadow-[0_24px_60px_rgb(0_0_0/0.25)]";

/**
 * A page shown as a dialog over the page it was opened from (an intercepted
 * route in a @modal slot). Uses a native modal <dialog>: the page behind is
 * dimmed and inert, focus stays inside, and Escape, the X button or a form's
 * Cancel close it. Clicking the dimmed background does nothing, so a stray
 * click can't throw away a half-filled form.
 *
 * Closing (Escape, X, Cancel) goes back in history, which returns to the list
 * underneath. A form that saves navigates away instead; the route is then
 * hidden or unmounted and the dialog closes quietly.
 *
 * A form can open a side card beside it in the same dialog (WithSidePanel, e.g.
 * "+ New customer" on an invoice), so both stay usable. From xl up they sit side
 * by side; below, a switch above them shows one at a time. Escape or the side
 * card's X closes only the side card.
 */
export function RouteModal({
  title,
  description,
  size = "md",
  closeTo,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  size?: "md" | "lg";
  /**
   * Where closing goes when the pop-up is the page itself (a New form's own address, opened from a link,
   * the + New menu or a reload, drawn over its list): that list, replacing the entry. Without it closing
   * goes back, to the list the pop-up was opened over.
   */
  closeTo?: string;
  children: ReactNode;
}) {
  const router = useRouter();
  const leave = () => (closeTo ? router.replace(closeTo) : router.back());
  const ref = useRef<HTMLDialogElement>(null);
  // Next 16 keeps a left route mounted but hidden and reveals it on return, state and all. Bumping this
  // when hidden remounts the content, so the form opens empty every time.
  const [generation, setGeneration] = useState(0);
  const titleId = useId();
  const [aside, setAsideState] = useState<ModalAside | null>(null);
  // Below xl only one card shows: a side card shows itself when it opens, the form again when it closes.
  const [view, setView] = useState<PanelView>("main");
  const [asideSlot, setAsideSlot] = useState<HTMLDivElement | null>(null);
  const setAside = useCallback((next: ModalAside | null) => {
    setAsideState(next);
    setView(next ? "aside" : "main");
  }, []);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    // The dialog makes the page inert but not still: stop it scrolling behind.
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = before;
      // Hidden or unmounted: a still-open modal dialog would come back non-modal (no backdrop) next time.
      if (dialog.open) dialog.close();
      setGeneration((g) => g + 1);
    };
  }, []);

  // X and Cancel. Going back is called directly, not from the dialog's "close" event: Chrome stops firing
  // that event once a dialog is closed and reopened in one task, which React's dev double effects do.
  // Closing quietly in the effect cleanup (route hidden or left) therefore never moves history.
  const close = () => {
    ref.current?.close();
    leave();
  };

  // With a side card the dialog widens by the card (22rem) and the gap (1rem) from xl up. Below xl it
  // sits at the top instead of centred, so the switch stays put when the cards' heights differ.
  const width =
    size === "lg"
      ? `max-w-[1100px] ${aside ? "max-xl:mt-[5dvh] xl:max-w-[1468px]" : ""}`
      : `max-w-2xl ${aside ? "max-xl:mt-[5dvh] xl:max-w-[1040px]" : ""}`;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        // Escape with a side card open closes just that card. The browser may refuse to let the event be
        // cancelled (no user activation since the last Escape); then the dialog closes, so go back with it.
        if (aside && e.cancelable) {
          e.preventDefault();
          aside.close();
          return;
        }
        // Escape: the dialog closes itself; go back (or to the list) with it.
        leave();
      }}
      // The dialog is only the frame: the cards inside draw the pop-up, so a side card can sit apart from it.
      className={`m-auto max-h-[90dvh] w-[calc(100%-2rem)] overflow-visible border-0 bg-transparent p-0 text-slate-900 backdrop:bg-slate-950/50 ${width}`}
    >
      <ModalContext.Provider value={{ close, setAside, asideSlot }}>
        {aside && (
          <PanelSwitch
            className="mb-3 xl:hidden"
            mainLabel={title}
            asideLabel={aside.title}
            view={view}
            onChange={setView}
          />
        )}
        <div className="flex items-start gap-4">
          <div
            className={`${card} min-w-0 flex-1 ${aside ? "max-xl:max-h-[calc(90dvh-4rem)]" : ""} ${
              aside && view === "aside" ? "max-xl:hidden" : ""
            }`}
          >
            <CardHeader id={titleId} title={title} description={description} onClose={close} />
            <div key={generation} className="min-h-0 overflow-y-auto p-5">
              {children}
            </div>
          </div>
          {aside && (
            <section
              aria-label={aside.title}
              className={`${card} w-full flex-none max-xl:max-h-[calc(90dvh-4rem)] xl:w-[22rem] ${
                view === "main" ? "max-xl:hidden" : ""
              }`}
            >
              <CardHeader title={aside.title} onClose={aside.close} closeLabel={`Close ${aside.title}`} />
              <div ref={setAsideSlot} className="min-h-0 overflow-y-auto p-5" />
            </section>
          )}
        </div>
      </ModalContext.Provider>
    </dialog>
  );
}

/**
 * Loading state for a modal route: the dimmed backdrop and an empty box, drawn
 * without a <dialog> so swapping in the real one doesn't close anything.
 */
export function RouteModalSkeleton({ size = "md" }: { size?: "md" | "lg" }) {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-slate-950/50 p-4" aria-busy="true" aria-label="Loading">
      <div
        className={`w-full animate-pulse rounded-xl border border-slate-300 bg-slate-100 ${
          size === "lg" ? "h-[70dvh] max-w-[1100px]" : "h-96 max-w-2xl"
        }`}
      >
        <div className="h-16 rounded-t-xl border-b border-slate-300 bg-white" />
      </div>
    </div>
  );
}

/** Renders its children only outside a RouteModal: a full page's header, which the pop-up's own title replaces. */
export function OutsideModal({ children }: { children: ReactNode }) {
  return useRouteModal() ? null : children;
}

/** Inside a RouteModal, tells the save action the form came from a pop-up (see afterSave). */
export function ModalFromField() {
  return useRouteModal() ? <input type="hidden" name="from" value="modal" /> : null;
}

/** A Cancel button that closes the pop-up; nothing on a full page. */
export function ModalCancel({ className, children = "Cancel" }: { className: string; children?: ReactNode }) {
  const modal = useRouteModal();
  if (!modal) return null;
  return (
    <button type="button" onClick={modal.close} className={className}>
      {children}
    </button>
  );
}

/** A form's Cancel (pop-up only) and submit buttons, kept together; right-aligned in a pop-up. */
export function FormButtons({ children }: { children: ReactNode }) {
  const modal = useRouteModal();
  return <div className={`flex flex-wrap gap-2 ${modal ? "justify-end" : ""}`}>{children}</div>;
}
