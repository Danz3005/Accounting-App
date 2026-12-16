"use client";

import { type KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { CloseIcon } from "@/components/icons";
import { formatMoney } from "@/lib/money";
import type { CatalogItemOption } from "./invoice-form";
import { input } from "./ui";

const MAX_SHOWN = 8;
const LIST_MAX_HEIGHT = 288;

type Choice = { kind: "item"; item: CatalogItemOption } | { kind: "other" };

/**
 * The one box for a document line's description (invoices, recurring invoices, credit notes).
 * Typing suggests catalog items by name, SKU or description; picking one links the line to it
 * and fills it in (the text stays editable). "Other" keeps what you typed as a line of your own,
 * with no catalog item. A linked line shows its item under the box, with a button to unlink it.
 *
 * The list is position: fixed so the line table's horizontal scroll box doesn't clip it.
 */
export function LineItemBox({
  label,
  value,
  itemId,
  items,
  describedBy,
  onType,
  onPick,
  onUnlink,
}: {
  label: string;
  value: string;
  itemId: string;
  items: CatalogItemOption[];
  describedBy?: string;
  onType: (text: string) => void;
  onPick: (itemId: string) => void;
  onUnlink: () => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [place, setPlace] = useState<{ left: number; width: number; top?: number; bottom?: number; maxHeight: number }>();

  const linked = items.find((it) => String(it.id) === itemId);
  const typed = value.trim();
  const query = typed.toLowerCase();
  // Just picked (the box shows the item's own text): list everything, so another can be picked.
  const showAll = !query || (linked && query === (linked.description || linked.name).toLowerCase());
  const matches = (
    showAll
      ? items
      : items.filter((it) => [it.name, it.sku ?? "", it.description ?? ""].some((s) => s.toLowerCase().includes(query)))
  ).slice(0, MAX_SHOWN);
  const choices: Choice[] = [...matches.map((item) => ({ kind: "item" as const, item })), { kind: "other" }];
  const optionId = (i: number) => `${listId}-${i}`;

  const measure = useCallback(() => {
    const box = inputRef.current?.getBoundingClientRect();
    if (!box) return;
    const width = Math.max(box.width, 288);
    const left = Math.min(box.left, window.innerWidth - width - 8);
    const below = window.innerHeight - box.bottom - 8;
    const above = box.top - 8;
    if (below >= Math.min(LIST_MAX_HEIGHT, 200) || below >= above) {
      setPlace({ left, width, top: box.bottom + 4, maxHeight: Math.min(LIST_MAX_HEIGHT, below) });
    } else {
      setPlace({ left, width, bottom: window.innerHeight - box.top + 4, maxHeight: Math.min(LIST_MAX_HEIGHT, above) });
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    measure();
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [open, measure]);

  useEffect(() => {
    if (open && active >= 0) document.getElementById(optionId(active))?.scrollIntoView({ block: "nearest" });
  });

  function choose(choice: Choice) {
    if (choice.kind === "item") onPick(String(choice.item.id));
    else onUnlink();
    setOpen(false);
    setActive(-1);
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(0);
      } else setActive((a) => Math.min(a + 1, choices.length - 1));
    } else if (e.key === "ArrowUp") {
      if (!open) return;
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      if (!open) return; // a closed list leaves Enter to the form
      e.preventDefault();
      if (active >= 0 && choices[active]) choose(choices[active]);
      else setOpen(false);
    } else if (e.key === "Escape") {
      if (!open) return;
      e.preventDefault();
      setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  return (
    <div>
      <input
        ref={inputRef}
        role="combobox"
        aria-label={label}
        aria-describedby={describedBy}
        aria-autocomplete="list"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && active >= 0 ? optionId(active) : undefined}
        autoComplete="off"
        value={value}
        maxLength={500}
        placeholder="Search products or type your own"
        onChange={(e) => {
          onType(e.target.value);
          setOpen(true);
          setActive(-1);
        }}
        onClick={() => setOpen(true)}
        onKeyDown={onKeyDown}
        onBlur={() => setOpen(false)}
        className={input}
      />
      {open && place && (
        <ul
          id={listId}
          role="listbox"
          aria-label={`${label} suggestions`}
          style={{ position: "fixed", left: place.left, width: place.width, top: place.top, bottom: place.bottom, maxHeight: place.maxHeight }}
          className="z-30 overflow-y-auto rounded-lg border border-slate-300 bg-white py-1 text-sm shadow-[0_8px_24px_-6px_rgb(0_0_0/0.18)]"
        >
          {choices.map((c, i) => (
            <li
              key={c.kind === "item" ? c.item.id : "other"}
              id={optionId(i)}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(c)}
              className={`flex min-h-9 cursor-pointer items-center gap-3 px-3 ${i === active ? "bg-slate-100" : ""} ${
                c.kind === "other" && matches.length > 0 ? "mt-1 border-t border-slate-200" : ""
              }`}
            >
              {c.kind === "item" ? (
                <>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-slate-900">{c.item.name}</span>
                    {c.item.sku && <span className="ml-2 text-xs text-slate-500">{c.item.sku}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-slate-500 tabular-nums">{formatMoney(c.item.salePrice)}</span>
                </>
              ) : (
                <span className="min-w-0 truncate text-slate-700">
                  {typed ? (
                    <>
                      Other: use <span className="font-medium text-slate-900">“{typed}”</span>
                    </>
                  ) : (
                    "Other: type your own description"
                  )}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {linked && (
        <p className="mt-1 flex items-center gap-1 text-xs text-slate-500">
          <span className="min-w-0 truncate">
            Catalog item: {linked.sku ? `${linked.sku} · ` : ""}
            {linked.name}
          </span>
          <button
            type="button"
            onClick={onUnlink}
            aria-label={`Unlink ${linked.name} from this line`}
            className="grid size-6 shrink-0 place-items-center rounded text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          >
            <CloseIcon size={12} />
          </button>
        </p>
      )}
    </div>
  );
}
