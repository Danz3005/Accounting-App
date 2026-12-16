import Link from "next/link";
import { Children, type ReactNode } from "react";
import type { Flow } from "@/lib/flow-stats";
import { formatMoney, money } from "@/lib/money";
import { TREND_DAYS, trend as trendOf, type Trend } from "@/lib/trend";
import { ChevronRightIcon, TrendDownIcon, TrendFlatIcon, TrendUpIcon } from "./icons";
import { Amount } from "./ui";

/*
 * Stat cards: one box split by thin dividers. Each stat has a title, what it covers, the figure with a
 * pill (its trend or its state) and a line saying what it was compared with. Grey for now: the arrow and
 * the sign tell the direction, not colour.
 */

/** Column layouts by number of stats: one column on phones, two in a mid-width box, all in a row when wide. */
const LAYOUT: Record<number, string> = {
  1: "",
  2: "@lg:grid-cols-2",
  3: "@xl:grid-cols-2 @xl:[&>:last-child]:col-span-2 @3xl:grid-cols-3 @3xl:[&>:last-child]:col-span-1",
  4: "@xl:grid-cols-2 @4xl:grid-cols-4",
  5: "@xl:grid-cols-2 @xl:[&>:last-child]:col-span-2 @4xl:grid-cols-5 @4xl:[&>:last-child]:col-span-1",
};

/** Even rows (the report pages): never a lone box spanning a row; three stats go one per row, then all in a row. */
const EVEN_LAYOUT: Record<number, string> = {
  3: "@2xl:grid-cols-3",
  5: "@4xl:grid-cols-5",
};

export function StatStrip({
  children,
  className = "mb-6",
  even = false,
}: {
  children: ReactNode;
  className?: string;
  even?: boolean;
}) {
  const n = Children.toArray(children).length;
  return (
    <div className={`@container ${className}`}>
      {/* The 1px gaps over a grey background draw the dividers, whichever way the cells wrap. */}
      <div className={`grid gap-px overflow-hidden rounded-[10px] border border-slate-300 bg-slate-200 ${(even && EVEN_LAYOUT[n]) || LAYOUT[n] || LAYOUT[4]}`}>
        {children}
      </div>
    </div>
  );
}

/** One stat. With href the whole cell is a link. */
export function Stat({
  title,
  subtitle,
  value,
  pill,
  note,
  href,
}: {
  title: string;
  subtitle?: ReactNode;
  value: ReactNode;
  pill?: ReactNode;
  note?: ReactNode;
  href?: string;
}) {
  const body = (
    <>
      <p className="flex items-center justify-between gap-2 text-[15px] font-semibold text-slate-900">
        {title}
        {href && <ChevronRightIcon size={12} className="text-slate-400 group-hover:text-slate-900" />}
      </p>
      {subtitle && <p className="mt-0.5 text-[13px] text-slate-500">{subtitle}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
        {/* Steps down in a narrow cell so a long amount never overflows it. */}
        <span className="text-[22px] font-bold leading-8 tracking-tight whitespace-nowrap tabular-nums text-slate-900 @[15rem]:text-[26px]">
          {value}
        </span>
        {pill}
      </div>
      {note && <p className="mt-1.5 text-[13px] text-slate-500">{note}</p>}
    </>
  );
  const cell = "@container min-w-0 bg-white px-5 py-4";
  return href ? (
    <Link href={href} className={`group block ${cell} hover:bg-slate-50`}>
      {body}
    </Link>
  ) : (
    <div className={cell}>{body}</div>
  );
}

/** The small rounded pill beside a figure. */
export function StatPill({ icon, children, label }: { icon?: ReactNode; children: ReactNode; label?: string }) {
  return (
    <span
      aria-label={label}
      className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium tabular-nums text-slate-700"
    >
      {icon}
      {children}
    </span>
  );
}

const ICONS = { up: TrendUpIcon, down: TrendDownIcon, flat: TrendFlatIcon };

/**
 * The trend as a percentage. When the earlier figure was zero there is no percentage of it, so the pill
 * says "from 0"; when both are zero there is no pill.
 */
export function TrendPill({ trend }: { trend: Trend }) {
  if (trend.percent === null && trend.direction === "flat") return null;
  const Icon = ICONS[trend.direction];
  const way = trend.direction === "up" ? "Up" : trend.direction === "down" ? "Down" : "No change";
  if (trend.percent === null) {
    return (
      <StatPill icon={<Icon size={12} />} label={`${way} from 0`}>
        from 0
      </StatPill>
    );
  }
  return (
    <StatPill icon={<Icon size={12} />} label={trend.direction === "flat" ? way : `${way} ${trend.percent.replace("-", "")}%`}>
      {trend.direction === "up" ? "+" : ""}
      {trend.percent}%
    </StatPill>
  );
}

/** "+150.19 vs 30 days ago". kind says how to write the change: an amount or a count. */
export function TrendNote({
  trend,
  kind = "money",
  against = `${TREND_DAYS} days ago`,
}: {
  trend: Trend;
  kind?: "money" | "count";
  against?: string;
}) {
  if (trend.direction === "flat") return <>No change vs {against}</>;
  const abs = money(trend.change).abs();
  const text = kind === "money" ? formatMoney(abs) : abs.toString();
  return (
    <>
      <span className="font-medium text-slate-700">
        {trend.direction === "up" ? "+" : "-"}
        {text}
      </span>{" "}
      vs {against}
    </>
  );
}

/** An amount for a period (income, cash from operating…), compared with the same figure for the previous period. */
export function PeriodStat({
  title,
  period,
  now,
  before,
  against = "previous period",
}: {
  title: string;
  period: string;
  now: string;
  before: string;
  against?: string;
}) {
  const t = trendOf(now, before);
  return (
    <Stat
      title={title}
      subtitle={period}
      value={<Amount value={now} />}
      pill={<TrendPill trend={t} />}
      note={<TrendNote trend={t} against={against} />}
    />
  );
}

/** "3 payments", "1 refund". */
export function counted(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * Money moved in the last TREND_DAYS days (payments, refunds, credit notes), compared with the
 * TREND_DAYS before them. `noun` names one document ("payment"); its plural adds an s.
 */
export function FlowStat({ title, flow, noun }: { title: string; flow: Flow; noun: string }) {
  const t = trendOf(flow.total, flow.before);
  return (
    <Stat
      title={title}
      subtitle={`${counted(flow.count, noun)} in the last ${TREND_DAYS} days`}
      value={<Amount value={flow.total} />}
      pill={<TrendPill trend={t} />}
      note={<TrendNote trend={t} against={`the ${TREND_DAYS} days before`} />}
    />
  );
}
