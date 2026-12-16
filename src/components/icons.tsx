import type { ReactNode, SVGProps } from "react";

/**
 * Status and navigation icons: one 16px grid, 1.5 stroke, currentColor, so
 * they take the text colour of whatever they sit in. Always decorative:
 * the text next to them carries the meaning.
 */
type IconProps = Omit<SVGProps<SVGSVGElement>, "children"> & { size?: number };

function Svg({ size = 16, className = "", ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`flex-none ${className}`}
      {...rest}
    />
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3.5 8.5l3 3 6-7" />
    </Svg>
  );
}

/** Something went wrong in the books: a filled disc with a cross. */
export function CriticalIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.75" fill="currentColor" stroke="none" />
      <path d="M5.75 5.75l4.5 4.5M10.25 5.75l-4.5 4.5" className="stroke-white" />
    </Svg>
  );
}

/** Needs a look, not broken: a triangle with an exclamation mark. */
export function WarningIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M8 1.75L14.75 13.5H1.25L8 1.75z" />
      <path d="M8 6.25v3.25" />
      <path d="M8 11.6v.05" strokeWidth={2} />
    </Svg>
  );
}

/** Part way there, e.g. partially paid: a half-filled circle. */
export function ProgressIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6" />
      <path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor" stroke="none" />
    </Svg>
  );
}

/** Waiting on someone, e.g. drafts to post: a clock. */
export function PendingIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75V8l2.25 1.5" />
    </Svg>
  );
}

export function ChevronRightIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6 3.5L10.5 8 6 12.5" />
    </Svg>
  );
}

export function SearchIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="7" cy="7" r="4.75" />
      <path d="M10.5 10.5L14 14" />
    </Svg>
  );
}

export function MenuIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
    </Svg>
  );
}

/** Eight-tooth gear: a link to a section's settings. */
export function GearIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M12.73 6.73L14.44 7.1L14.44 8.9L12.73 9.27L12.24 10.45L13.19 11.91L11.91 13.19L10.45 12.24L9.27 12.73L8.9 14.44L7.1 14.44L6.73 12.73L5.55 12.24L4.09 13.19L2.81 11.91L3.76 10.45L3.27 9.27L1.56 8.9L1.56 7.1L3.27 6.73L3.76 5.55L2.81 4.09L4.09 2.81L5.55 3.76L6.73 3.27L7.1 1.56L8.9 1.56L9.27 3.27L10.45 3.76L11.91 2.81L13.19 4.09L12.24 5.55Z" />
      <circle cx="8" cy="8" r="2" />
    </Svg>
  );
}

/** Three dots in a row: a row's "more actions" button. */
export function MoreIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="3.5" cy="8" r="0.75" fill="currentColor" />
      <circle cx="8" cy="8" r="0.75" fill="currentColor" />
      <circle cx="12.5" cy="8" r="0.75" fill="currentColor" />
    </Svg>
  );
}

export function CloseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Svg>
  );
}

/** A figure went up since the comparison date. */
export function TrendUpIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 11.5l4-4 2.5 2.5 4.5-4.5M10 5.5h3.5V9" />
    </Svg>
  );
}

/** A figure went down since the comparison date. */
export function TrendDownIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 4.5l4 4 2.5-2.5 4.5 4.5M10 10.5h3.5V7" />
    </Svg>
  );
}

/** A figure didn't move. */
export function TrendFlatIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 8h11M10.5 5l3 3-3 3" />
    </Svg>
  );
}

export function ExpandIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" />
    </Svg>
  );
}

export function CollapseIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M13.5 6.5h-4v-4M9.5 6.5 14 2M2.5 9.5h4v4M6.5 9.5 2 14" />
    </Svg>
  );
}

/** A checklist: work waiting (the dashboard's To do tab). */
export function ListIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M6.5 4h7M6.5 8h7M6.5 12h7M2.5 4l.75.75L4.5 3.25M2.5 8l.75.75L4.5 7.25M2.5 12l.75.75 1.25-1.5" />
    </Svg>
  );
}

/** People: customers (the dashboard's Who owes you most tab). */
export function PeopleIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="6" cy="5.5" r="2.25" />
      <path d="M1.75 13.25a4.25 4.25 0 0 1 8.5 0M10.5 3.5a2.25 2.25 0 0 1 0 4.25M12 9.5a4.25 4.25 0 0 1 2.25 3.75" />
    </Svg>
  );
}

/** A calendar: things due (the dashboard's Bills due soon tab). */
export function CalendarIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.5" />
      <path d="M2.25 6.5h11.5M5.5 1.75v3M10.5 1.75v3" />
    </Svg>
  );
}

/** Bars: figures compared (the dashboard's month tab). */
export function ChartIcon(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M2.5 13.5h11M4.5 11V8M8 11V4.5M11.5 11V6.5" />
    </Svg>
  );
}
