import { sql, type AnyColumn, type SQL } from "drizzle-orm";
import { isIsoDate } from "@/lib/dates";

/** Paging and an optional date period, shared by the document list queries. */
export interface ListWindow {
  /** Document date on/after (YYYY-MM-DD). */
  from?: string;
  /** Document date on/before (YYYY-MM-DD). */
  to?: string;
  limit?: number;
  offset?: number;
}

/** WHERE conditions for a date column within [from, to]; invalid or missing bounds are ignored. */
export function dateWithin(column: AnyColumn, opts: { from?: string; to?: string }): SQL[] {
  const conds: SQL[] = [];
  if (opts.from && isIsoDate(opts.from)) conds.push(sql`${column} >= ${opts.from}`);
  if (opts.to && isIsoDate(opts.to)) conds.push(sql`${column} <= ${opts.to}`);
  return conds;
}

/** A LIKE pattern matching `search` anywhere, with LIKE's wildcards escaped. */
export function likePattern(search: string): string {
  return `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** COUNT(*) as a number column. */
export const countAll = sql<string>`COUNT(*)`;
