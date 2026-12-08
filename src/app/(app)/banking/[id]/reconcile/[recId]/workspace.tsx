"use client";

import Link from "next/link";
import { useActionState, useMemo, useState, useTransition } from "react";
import {
  completeReconciliationAction,
  discardReconciliationAction,
  setClearedAction,
  tickBulkAction,
  updateReconciliationAction,
} from "@/app/actions/banking";
import { formatDate } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { ActionButton, FormError } from "@/components/action-form";
import { Amount, Badge, btn, Card, EmptyState, input, label, td, tdRight, th, thRight, ViewOnly } from "@/components/ui";
import { MessageButton } from "../../../message-button";

export interface WorkLine {
  lineId: number;
  entryId: number;
  entryNumber: number;
  entryDate: string;
  description: string;
  reference: string | null;
  moneyIn: string;
  moneyOut: string;
  cleared: boolean;
  matched: boolean;
  voided: boolean;
  isReversal: boolean;
  cancels: boolean;
}

/**
 * The tick list of a reconciliation in progress. Ticks are saved one by one
 * as they are made; the totals follow at once and the server has the last
 * word (a finished reconciliation is checked again in the database).
 */
export function Workspace({
  bankAccountId,
  reconciliationId,
  statementDate,
  openingBalance,
  closingBalance,
  notes,
  lines,
  unmatchedRows,
  readOnly = false,
}: {
  bankAccountId: number;
  reconciliationId: number;
  statementDate: string;
  openingBalance: string;
  closingBalance: string;
  notes: string;
  lines: WorkLine[];
  /** Imported statement rows up to the statement date that still need a match. */
  unmatchedRows: number;
  /** For a role that can't change the books: the ticks are shown, nothing can be ticked or finished. */
  readOnly?: boolean;
}) {
  // Ticks changed here and not yet confirmed by a refreshed page.
  const [local, setLocal] = useState<Record<number, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [, startSave] = useTransition();
  const [show, setShow] = useState<"all" | "unticked">("all");
  const isCleared = (l: WorkLine) => local[l.lineId] ?? l.cleared;

  const totals = useMemo(() => {
    let moneyIn = money(0);
    let moneyOut = money(0);
    let count = 0;
    for (const l of lines) {
      if (!(local[l.lineId] ?? l.cleared)) continue;
      moneyIn = moneyIn.plus(l.moneyIn);
      moneyOut = moneyOut.plus(l.moneyOut);
      count++;
    }
    const cleared = money(openingBalance).plus(moneyIn).minus(moneyOut);
    return { moneyIn, moneyOut, count, cleared, difference: money(closingBalance).minus(cleared) };
  }, [lines, local, openingBalance, closingBalance]);
  const balanced = totals.difference.isZero();

  function toggle(ids: number[], cleared: boolean) {
    setError(null);
    setLocal((s) => ({ ...s, ...Object.fromEntries(ids.map((id) => [id, cleared])) }));
    startSave(async () => {
      const result = await setClearedAction(reconciliationId, ids, cleared);
      if (result.error) setError(result.error);
      // The page has been refreshed with what the server holds: drop the local copies.
      setLocal((s) => {
        const next = { ...s };
        for (const id of ids) delete next[id];
        return next;
      });
    });
  }

  const shown = show === "all" ? lines : lines.filter((l) => !isCleared(l));
  const hasMatched = lines.some((l) => l.matched && !isCleared(l) && !l.voided && !l.isReversal);
  const hasCancelled = lines.some((l) => l.cancels && !isCleared(l));

  return (
    <div className="space-y-6">
      <div className="sticky top-0 z-10 grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm sm:grid-cols-5">
        <Figure label="Opening balance" value={openingBalance} />
        <Figure label={`Ticked in (${lines.filter((l) => isCleared(l) && money(l.moneyIn).gt(0)).length})`} value={totals.moneyIn.toFixed(4)} />
        <Figure label={`Ticked out (${lines.filter((l) => isCleared(l) && money(l.moneyOut).gt(0)).length})`} value={totals.moneyOut.toFixed(4)} />
        <Figure label="Cleared balance" value={totals.cleared.toFixed(4)} />
        <div>
          <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Difference</p>
          <p className={`mt-1 text-xl font-semibold tabular-nums ${balanced ? "text-emerald-700" : "text-red-700"}`}>
            {formatMoney(totals.difference.toFixed(4))}
          </p>
          <p className="text-xs text-slate-500">
            {balanced ? "Agrees with the statement" : `Statement shows ${formatMoney(closingBalance)}`}
          </p>
        </div>
      </div>

      {error && (
        <div role="alert" className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </div>
      )}
      {unmatchedRows > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {unmatchedRows} imported statement row{unmatchedRows === 1 ? "" : "s"} up to {formatDate(statementDate)}{" "}
          {unmatchedRows === 1 ? "is" : "are"} not in the books yet.{" "}
          <Link href={`/banking/${bankAccountId}`} className="font-medium underline">
            Review them
          </Link>{" "}
          first: a missing fee or payment is the usual reason for a difference.
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3">
        {readOnly ? (
          <div />
        ) : (
          <div className="flex flex-wrap items-start gap-2">
            {hasMatched && (
              <MessageButton action={tickBulkAction.bind(null, reconciliationId, "matched")} align="start" pendingLabel="Ticking…">
                Tick matched to the statement
              </MessageButton>
            )}
            {hasCancelled && (
              <MessageButton action={tickBulkAction.bind(null, reconciliationId, "cancelled")} align="start" pendingLabel="Ticking…">
                Tick voided pairs
              </MessageButton>
            )}
            <MessageButton action={tickBulkAction.bind(null, reconciliationId, "all")} align="start" pendingLabel="Ticking…">
              Tick all
            </MessageButton>
            {totals.count > 0 && (
              <MessageButton action={tickBulkAction.bind(null, reconciliationId, "none")} variant="ghost" align="start" pendingLabel="Unticking…">
                Untick all
              </MessageButton>
            )}
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          {(["all", "unticked"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => setShow(k)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${show === k ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"}`}
            >
              {k === "all" ? `All (${lines.length})` : `Not ticked (${lines.length - totals.count})`}
            </button>
          ))}
        </div>
      </div>

      <Card className="overflow-x-auto">
        {lines.length === 0 ? (
          <EmptyState title="No entries to clear">
            Nothing was posted to this account up to {formatDate(statementDate)} that isn&apos;t cleared already.
          </EmptyState>
        ) : shown.length === 0 ? (
          <EmptyState title="Everything is ticked" />
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className={`${th} w-10`}>
                  <span className="sr-only">Cleared</span>
                </th>
                <th className={th}>Date</th>
                <th className={th}>Entry</th>
                <th className={th}>Description</th>
                <th className={thRight}>Money in</th>
                <th className={thRight}>Money out</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {shown.map((l) => {
                const checked = isCleared(l);
                return (
                  <tr key={l.lineId} className={checked ? "bg-emerald-50/50" : "hover:bg-slate-50"}>
                    <td className={td}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={readOnly}
                        onChange={(e) => toggle([l.lineId], e.target.checked)}
                        aria-label={`Cleared: entry ${l.entryNumber}, ${formatMoney(money(l.moneyIn).plus(l.moneyOut).toFixed(4))}`}
                        className="h-4 w-4"
                      />
                    </td>
                    <td className={`${td} whitespace-nowrap`}>{formatDate(l.entryDate)}</td>
                    <td className={`${td} whitespace-nowrap`}>
                      <Link href={`/journal/${l.entryId}`} className="tabular-nums text-slate-900 hover:underline">
                        #{l.entryNumber}
                      </Link>
                    </td>
                    <td className={td}>
                      {l.description}
                      {l.reference && <span className="ml-2 text-xs text-slate-500">Ref {l.reference}</span>}
                      <span className="ml-2 inline-flex gap-1">
                        {l.matched && <Badge tone="blue">On the statement</Badge>}
                        {l.voided && <Badge tone="red">Voided</Badge>}
                        {l.isReversal && <Badge tone="amber">Reversal</Badge>}
                      </span>
                      {l.cancels && !checked && (
                        <div className="text-xs text-slate-500">Cancels out with its {l.isReversal ? "original entry" : "reversal"}; tick both.</div>
                      )}
                    </td>
                    <td className={tdRight}>
                      <Amount value={l.moneyIn} blankZero />
                    </td>
                    <td className={tdRight}>
                      <Amount value={l.moneyOut} blankZero />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <ViewOnly when={readOnly}>
          <StatementDetails reconciliationId={reconciliationId} closingBalance={closingBalance} notes={notes} />
        </ViewOnly>
        {!readOnly && (
          <Card className="space-y-3 p-4">
            <h2 className="text-sm font-semibold text-slate-900">Finish</h2>
            <p className="text-sm text-slate-500">
              {balanced
                ? "The cleared balance agrees with the statement. Finishing locks this reconciliation and the entries it cleared."
                : `Out by ${formatMoney(totals.difference.abs().toFixed(4))}. It can be finished only when the difference is zero.`}
            </p>
            <div className="flex flex-wrap items-start gap-3">
              {balanced ? (
                <ActionButton action={completeReconciliationAction.bind(null, reconciliationId)} variant="primary" pendingLabel="Finishing…">
                  Finish reconciliation
                </ActionButton>
              ) : (
                <button type="button" disabled className={btn.primary}>
                  Finish reconciliation
                </button>
              )}
              <ActionButton
                action={discardReconciliationAction.bind(null, bankAccountId, reconciliationId)}
                variant="danger"
                confirm="Discard this reconciliation and its ticks? Nothing in the books changes."
                pendingLabel="Discarding…"
              >
                Discard
              </ActionButton>
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}

function Figure({ label: title, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{title}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">
        <Amount value={value} />
      </p>
    </div>
  );
}

function StatementDetails({
  reconciliationId,
  closingBalance,
  notes,
}: {
  reconciliationId: number;
  closingBalance: string;
  notes: string;
}) {
  const [state, action, pending] = useActionState(updateReconciliationAction.bind(null, reconciliationId), null);
  return (
    <Card className="p-4">
      <form action={action} className="space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Statement</h2>
        <FormError state={state} />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className={label} htmlFor="rec-closing">Closing balance</label>
            <input
              id="rec-closing"
              name="closingBalance"
              inputMode="decimal"
              autoComplete="off"
              required
              defaultValue={money(closingBalance).toFixed(2)}
              key={closingBalance}
              className={`${input} text-right tabular-nums`}
            />
          </div>
          <div>
            <label className={label} htmlFor="rec-notes">Notes</label>
            <input id="rec-notes" name="notes" maxLength={1000} defaultValue={notes} className={input} />
          </div>
        </div>
        <div className="flex items-center gap-3">
          <button type="submit" disabled={pending} className={btn.secondary}>
            {pending ? "Saving…" : "Save"}
          </button>
          {state?.ok && <span className="text-sm text-emerald-700">Saved.</span>}
          <span className="text-xs text-slate-500">Typed the balance wrong? Correct it here.</span>
        </div>
      </form>
    </Card>
  );
}
