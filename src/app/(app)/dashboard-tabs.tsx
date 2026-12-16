"use client";

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

// The dashboard's tabbed box: a row of tabs (icon, name, a short count) over
// one panel at a time. The panels are rendered on the server; this only
// switches which one shows. Arrow keys move between tabs (the ARIA tabs pattern).

export interface DashboardTab {
  id: string;
  icon: ReactNode;
  label: string;
  /** Under the name, e.g. "5 tasks". */
  count: ReactNode;
  panel: ReactNode;
}

export function DashboardTabs({ tabs, label }: { tabs: DashboardTab[]; label: string }) {
  const base = useId();
  const [active, setActive] = useState(tabs[0]?.id);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: KeyboardEvent, i: number) {
    const last = tabs.length - 1;
    const next = { ArrowRight: i === last ? 0 : i + 1, ArrowLeft: i === 0 ? last : i - 1, Home: 0, End: last }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setActive(tabs[next].id);
    buttons.current[next]?.focus();
  }

  return (
    <div className="mb-7 overflow-hidden rounded-[10px] border border-slate-300 bg-white">
      <div role="tablist" aria-label={label} className="flex overflow-x-auto overflow-y-hidden bg-slate-50">
        {tabs.map((t, i) => {
          const selected = t.id === active;
          return (
            <button
              key={t.id}
              ref={(el) => {
                buttons.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={selected}
              aria-controls={`${base}-panel-${t.id}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActive(t.id)}
              onKeyDown={(e) => onKeyDown(e, i)}
              // The open tab has no bottom line, so it runs into its panel (the others keep theirs).
              className={`relative flex min-w-48 flex-1 items-center gap-3 border-r border-slate-200 px-4 py-3 text-left last:border-r-0 focus-visible:z-10 ${
                selected ? "bg-white" : "border-b text-slate-600 hover:bg-slate-100 hover:text-slate-900"
              }`}
            >
              <span className={`grid size-8 flex-none place-items-center rounded-full ${selected ? "bg-slate-900 text-white" : "bg-slate-200 text-slate-600"}`}>
                {t.icon}
              </span>
              <span className="min-w-0">
                <span className={`block truncate text-sm ${selected ? "font-semibold text-slate-900" : "font-medium"}`}>{t.label}</span>
                <span className="block truncate text-xs text-slate-500 tabular-nums">{t.count}</span>
              </span>
            </button>
          );
        })}
      </div>
      {tabs.map((t) => (
        <div
          key={t.id}
          role="tabpanel"
          id={`${base}-panel-${t.id}`}
          aria-labelledby={`${base}-tab-${t.id}`}
          hidden={t.id !== active}
        >
          {t.panel}
        </div>
      ))}
    </div>
  );
}
