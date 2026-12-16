"use client";

import { useRef, useState } from "react";
import { CloseIcon, SearchIcon } from "@/components/icons";

/**
 * Search field and its submit button merged into one box: type on the left,
 * press Enter or the magnifier on the right. Goes inside the page's <form>,
 * which sits at the right of the filter row. With a mouse it is 32px tall,
 * the height of the filter chips; touch screens keep the 44px tap height.
 *
 * The browser's own clear button is hidden (it sits flush against the text
 * and differs per browser); ours is a 32px target (24px with a mouse), centred, shown only while
 * there is text, and the field reserves room for it then, so long values
 * scroll before reaching it. Unfocused overflow ends in an ellipsis.
 * The field skips the global focus outline (`!` beats the unlayered
 * :focus-visible rule); the box border darkening marks focus instead.
 *
 * With onValueChange it filters as you type instead (no form to submit):
 * the magnifier is then only a picture, not a button.
 */
export function SearchBox({
  placeholder,
  label,
  defaultValue,
  name = "q",
  className = "w-full sm:w-80",
  onValueChange,
}: {
  placeholder: string;
  label: string;
  defaultValue?: string;
  name?: string;
  className?: string;
  /** Called on every change (and on clear), for a list filtered in the browser. */
  onValueChange?: (value: string) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [hasValue, setHasValue] = useState(Boolean(defaultValue));
  function clear() {
    const field = ref.current;
    if (!field) return;
    field.value = "";
    setHasValue(false);
    onValueChange?.("");
    field.focus();
  }
  return (
    <div
      className={`flex min-h-11 overflow-hidden rounded-[10px] border pointer-fine:min-h-8 border-slate-300 bg-slate-50 focus-within:border-slate-600 ${className}`}
    >
      <div className="relative flex min-w-0 flex-1">
        <input
          ref={ref}
          type="search"
          name={name}
          defaultValue={defaultValue}
          placeholder={placeholder}
          aria-label={label}
          onChange={(e) => {
            setHasValue(e.currentTarget.value !== "");
            onValueChange?.(e.currentTarget.value);
          }}
          className={`min-w-0 flex-1 bg-transparent pl-3.5 text-sm text-ellipsis text-slate-900 placeholder:text-slate-500 focus:outline-none! [&::-webkit-search-cancel-button]:hidden ${
            hasValue ? "pr-11" : "pr-3.5"
          }`}
        />
        {hasValue && (
          <button
            type="button"
            aria-label="Clear search"
            onClick={clear}
            className="absolute inset-y-0 right-1 my-auto grid size-8 pointer-fine:size-6 cursor-pointer place-items-center rounded-md text-slate-500 hover:bg-slate-200 hover:text-slate-900 focus-visible:-outline-offset-2"
          >
            <CloseIcon size={14} />
          </button>
        )}
      </div>
      {onValueChange ? (
        <span aria-hidden="true" className="grid w-12 pointer-fine:w-10 flex-none place-items-center bg-slate-300 text-slate-600">
          <SearchIcon size={16} />
        </span>
      ) : (
        <button
          type="submit"
          aria-label="Search"
          className="grid w-12 pointer-fine:w-10 flex-none cursor-pointer place-items-center bg-slate-300 text-slate-600 hover:text-slate-900 focus-visible:-outline-offset-2"
        >
          <SearchIcon size={16} />
        </button>
      )}
    </div>
  );
}
