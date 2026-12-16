const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date in YYYY-MM-DD form. */
export function isIsoDate(value: string): boolean {
  const m = ISO_DATE_RE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
}

/** Today's date in the server's local time zone, as YYYY-MM-DD. */
export function todayIso(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function lastDayOfMonth(year: number, month1: number): string {
  const d = new Date(Date.UTC(year, month1, 0));
  return d.toISOString().slice(0, 10);
}

export function formatDate(iso: string): string {
  if (!isIsoDate(iso)) return iso;
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    timeZone: "UTC",
  });
}

/**
 * A moment (posted, voided, sent...) in the same style as formatDate, to the
 * minute: "Dec 16, 2026, 10:03 AM". In the server's local time zone.
 */
export function formatDateTime(at: Date): string {
  return at.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "numeric",
    minute: "2-digit",
  });
}

/** iso plus a number of days (negative goes back). */
export function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * iso plus a number of months, keeping the day of month of `anchorDay`
 * (default: iso's own day) but clamped to the month's last day, so
 * 31 Jan + 1 month = 28/29 Feb and 31 Jan + 2 months = 31 Mar.
 */
export function addMonths(iso: string, months: number, anchorDay?: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  const total = y * 12 + (m - 1) + months;
  const year = Math.floor(total / 12);
  const month1 = (total % 12) + 1;
  const last = Number(lastDayOfMonth(year, month1).slice(8, 10));
  const day = Math.min(anchorDay ?? d, last);
  return `${year}-${String(month1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Preset periods for list filters, counted from today (calendar months, quarters and years). */
export const DATE_RANGES = [
  { key: "all", label: "All time" },
  { key: "this-month", label: "This month" },
  { key: "last-month", label: "Last month" },
  { key: "this-quarter", label: "This quarter" },
  { key: "this-year", label: "This year" },
] as const;

export type DateRangeKey = (typeof DATE_RANGES)[number]["key"];

/** A preset key from a query string, or "all" when missing or unknown. */
export function parseDateRange(value: unknown): DateRangeKey {
  return DATE_RANGES.find((r) => r.key === value)?.key ?? "all";
}

/** The first and last day of a preset period ("all" has neither). */
export function dateRangeBounds(key: DateRangeKey, today: string): { from?: string; to?: string } {
  const [y, m] = today.split("-").map(Number);
  const first = (year: number, month1: number) => `${year}-${String(month1).padStart(2, "0")}-01`;
  switch (key) {
    case "this-month":
      return { from: first(y, m), to: lastDayOfMonth(y, m) };
    case "last-month": {
      const prev = addMonths(first(y, m), -1);
      const [py, pm] = prev.split("-").map(Number);
      return { from: prev, to: lastDayOfMonth(py, pm) };
    }
    case "this-quarter": {
      const q1 = Math.floor((m - 1) / 3) * 3 + 1;
      return { from: first(y, q1), to: lastDayOfMonth(y, q1 + 2) };
    }
    case "this-year":
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    default:
      return {};
  }
}
