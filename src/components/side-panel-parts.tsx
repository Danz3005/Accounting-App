"use client";

import type { ReactNode } from "react";
import { CloseIcon } from "@/components/icons";

/** Which of a form and its side panel shows where the two don't fit side by side. */
export type PanelView = "main" | "aside";

/** A pop-up card's title bar: the title (and a line under it) with an X. Shared by RouteModal and its side card. */
export function CardHeader({
  id,
  title,
  description,
  onClose,
  closeLabel = "Close",
}: {
  id?: string;
  title: ReactNode;
  description?: ReactNode;
  onClose: () => void;
  closeLabel?: string;
}) {
  return (
    <div className="flex flex-none items-center justify-between gap-4 border-b border-slate-300 bg-white px-5 py-4">
      <div>
        <h2 id={id} className="text-lg font-semibold text-slate-900">
          {title}
        </h2>
        {description && <p className="mt-0.5 text-sm text-slate-600">{description}</p>}
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        className="-mr-2 grid size-11 flex-none cursor-pointer place-items-center rounded-md text-slate-500 pointer-fine:size-10 hover:bg-slate-100 hover:text-slate-900"
      >
        <CloseIcon size={20} />
      </button>
    </div>
  );
}

/**
 * Two buttons to switch between a form and its side panel (e.g. New invoice / New customer) where
 * the screen is too narrow to show both. Hidden by the caller where they sit side by side.
 */
export function PanelSwitch({
  mainLabel,
  asideLabel,
  view,
  onChange,
  className = "",
}: {
  mainLabel: ReactNode;
  asideLabel: ReactNode;
  view: PanelView;
  onChange: (view: PanelView) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="Show"
      className={`flex w-fit gap-1 rounded-lg border border-slate-300 bg-white p-1 shadow-sm ${className}`}
    >
      {(["main", "aside"] as const).map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={view === v}
          onClick={() => onChange(v)}
          className={`min-h-10 cursor-pointer rounded-md px-3 text-sm font-medium pointer-fine:min-h-9 ${
            view === v ? "bg-slate-800 text-white" : "text-slate-700 hover:bg-slate-100 hover:text-slate-900"
          }`}
        >
          {v === "main" ? mainLabel : asideLabel}
        </button>
      ))}
    </div>
  );
}
