"use client";

import Link from "next/link";
import { Fragment, useActionState, useState } from "react";
import {
  matchLineAction,
  quickEntryAction,
  setIgnoredAction,
  unmatchLineAction,
} from "@/app/actions/banking";
import { formatDate } from "@/lib/dates";
import { inCurrency, money } from "@/lib/money";
import { ActionButton, FormError } from "@/components/action-form";
import { Amount, Badge, btn, input, label, td, tdRight, th, thRight } from "@/components/ui";

type Candidate = { lineId: number; entryId: number; entryNumber: number; entryDate: string; description: string };

export interface StatementRowView {
  id: number;
  date: string;
  description: string;
  reference: string | null;
  amount: string;
  ignored: boolean;
  match: {
    entryId: number;
    entryNumber: number;
    entryDate: string;
    description: string;
    locked: boolean;
    voided: boolean;
  } | null;
  suggested: Candidate | null;
  candidates: Candidate[];
}

export type QuickAccount = { id: number; code: string; name: string; group: string };

const entryLabel = (c: Candidate) => `#${c.entryNumber} · ${formatDate(c.entryDate)} · ${c.description}`;

/** Imported statement rows with what each needs: a match, an entry, a payment, or nothing. */
export function StatementTable({
  rows,
  accounts,
  currency = null,
  baseCurrency,
  readOnly = false,
}: {
  rows: StatementRowView[];
  accounts: QuickAccount[];
  /** The currency the bank account is kept in (null = base): every row is in it. */
  currency?: string | null;
  baseCurrency: string;
  /** For a role that can't change the books: the rows and their matches, without the controls. */
  readOnly?: boolean;
}) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <table className="w-full">
      <thead className="bg-slate-50">
        <tr>
          <th className={th}>Date</th>
          <th className={th}>Bank description</th>
          <th className={thRight}>Money in{currency ? ` (${currency})` : ""}</th>
          <th className={thRight}>Money out{currency ? ` (${currency})` : ""}</th>
          <th className={th}>In the books</th>
          <th className={th} />
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => {
          const amount = money(r.amount);
          const waiting = !r.match && !r.ignored;
          return (
            <Fragment key={r.id}>
              <tr className="align-top hover:bg-slate-50">
                <td className={`${td} whitespace-nowrap`}>{formatDate(r.date)}</td>
                <td className={td}>
                  {r.description}
                  {r.reference && <div className="text-xs text-slate-500">Ref {r.reference}</div>}
                </td>
                <td className={tdRight}>{amount.gt(0) && <Amount value={r.amount} />}</td>
                <td className={tdRight}>{amount.lt(0) && <Amount value={amount.neg().toFixed(4)} />}</td>
                <td className={td}>
                  {r.match ? (
                    <>
                      <Link href={`/journal/${r.match.entryId}`} className="text-slate-900 hover:underline">
                        #{r.match.entryNumber} · {formatDate(r.match.entryDate)}
                      </Link>
                      <span className="ml-2">
                        {r.match.locked ? (
                          <Badge tone="green">Reconciled</Badge>
                        ) : r.match.voided ? (
                          <Badge tone="red">Entry voided</Badge>
                        ) : (
                          <Badge tone="blue">Matched</Badge>
                        )}
                      </span>
                      <div className="text-xs text-slate-500">{r.match.description}</div>
                      {r.match.voided && (
                        <p className="mt-1 text-xs text-red-700">Unmatch this row and match it to the entry that replaced it.</p>
                      )}
                    </>
                  ) : r.ignored ? (
                    <Badge>Ignored</Badge>
                  ) : r.suggested ? (
                    <>
                      <span className="text-xs font-medium uppercase tracking-wide text-slate-500">Suggested</span>
                      <div>
                        <Link href={`/journal/${r.suggested.entryId}`} className="text-slate-900 hover:underline">
                          {entryLabel(r.suggested)}
                        </Link>
                      </div>
                    </>
                  ) : (
                    <span className="text-slate-400">
                      {r.candidates.length > 0 ? `${r.candidates.length} possible entries` : "Nothing of this amount"}
                    </span>
                  )}
                </td>
                <td className={`${td} whitespace-nowrap text-right`}>
                  {!readOnly && (
                    <div className="flex items-start justify-end gap-2">
                      {waiting && r.suggested && (
                        <ActionButton action={matchLineAction.bind(null, r.id, r.suggested.lineId)} variant="primary" pendingLabel="Matching…">
                          Match
                        </ActionButton>
                      )}
                      {waiting && (
                        <button
                          type="button"
                          className={btn.secondary}
                          aria-expanded={open === r.id}
                          onClick={() => setOpen(open === r.id ? null : r.id)}
                        >
                          {open === r.id ? "Close" : r.suggested ? "Other options" : "Resolve"}
                        </button>
                      )}
                      {r.match && !r.match.locked && (
                        <ActionButton action={unmatchLineAction.bind(null, r.id)} pendingLabel="Unmatching…">
                          Unmatch
                        </ActionButton>
                      )}
                      {r.ignored && (
                        <ActionButton action={setIgnoredAction.bind(null, r.id, false)} pendingLabel="Restoring…">
                          Restore
                        </ActionButton>
                      )}
                    </div>
                  )}
                </td>
              </tr>
              {waiting && open === r.id && (
                <tr className="bg-slate-50">
                  <td colSpan={6} className="px-4 pb-4 pt-1">
                    <ResolvePanel row={r} accounts={accounts} currency={currency} baseCurrency={baseCurrency} />
                  </td>
                </tr>
              )}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}

function ResolvePanel({
  row,
  accounts,
  currency,
  baseCurrency,
}: {
  row: StatementRowView;
  accounts: QuickAccount[];
  currency: string | null;
  baseCurrency: string;
}) {
  const formatMoney = (v: Parameters<typeof inCurrency>[0]) => inCurrency(v, currency);
  const amount = money(row.amount);
  const moneyIn = amount.gt(0);
  const [matchState, matchAction, matching] = useActionState(matchLineAction.bind(null, row.id, null), null);
  const [entryState, entryAction, posting] = useActionState(quickEntryAction.bind(null, row.id), null);
  const groups = [...new Set(accounts.map((a) => a.group))];
  // The payment form reads the date, amount and bank account from the row itself.
  const prefill = `statementLine=${row.id}`;

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <form action={matchAction} className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
        <p className="text-sm font-medium text-slate-900">It is already in the books</p>
        {row.candidates.length === 0 ? (
          <p className="text-sm text-slate-500">
            No unmatched entry of {formatMoney(amount.abs())} {moneyIn ? "into" : "out of"} this account.
          </p>
        ) : (
          <>
            <FormError state={matchState} />
            <label className={label} htmlFor={`match-${row.id}`}>Entry</label>
            <select id={`match-${row.id}`} name="lineId" required defaultValue="" className={input}>
              <option value="">Select the entry…</option>
              {row.candidates.map((c) => (
                <option key={c.lineId} value={c.lineId}>
                  {entryLabel(c)}
                </option>
              ))}
            </select>
            <button type="submit" disabled={matching} className={btn.secondary}>
              {matching ? "Matching…" : "Match"}
            </button>
          </>
        )}
      </form>

      <form action={entryAction} className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
        <p className="text-sm font-medium text-slate-900">Add it to the books</p>
        <FormError state={entryState} />
        <div>
          <label className={label} htmlFor={`acct-${row.id}`}>{moneyIn ? "Received for" : "Paid for"}</label>
          <select id={`acct-${row.id}`} name="accountId" required defaultValue="" className={input}>
            <option value="">Select an account…</option>
            {groups.map((g) => (
              <optgroup key={g} label={g}>
                {accounts
                  .filter((a) => a.group === g)
                  .map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.code} · {a.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor={`desc-${row.id}`}>Description</label>
          <input id={`desc-${row.id}`} name="description" maxLength={500} defaultValue={row.description} className={input} />
        </div>
        <button type="submit" disabled={posting} className={btn.secondary}>
          {posting ? "Posting…" : `Post ${formatMoney(amount.abs())} on ${formatDate(row.date)}`}
        </button>
        <p className="text-xs text-slate-500">
          For bank fees, interest, drawings or a transfer to another bank account. Posts{" "}
          {moneyIn ? "Dr this bank account / Cr the account chosen" : "Dr the account chosen / Cr this bank account"}.
          {currency &&
            ` Posted in ${baseCurrency} at the rate table's ${currency} rate on the row's date. A transfer to an account in another currency is a journal entry with both amounts.`}
        </p>
      </form>

      <div className="space-y-2 rounded-md border border-slate-200 bg-white p-3">
        <p className="text-sm font-medium text-slate-900">{moneyIn ? "A customer paid" : "A supplier was paid"}</p>
        <p className="text-sm text-slate-500">
          {moneyIn
            ? "Record it as a payment, so it is applied to the customer's invoices."
            : "Record it as a supplier payment, so it is applied to their bills."}
        </p>
        <Link href={`${moneyIn ? "/payments/new" : "/supplier-payments/new"}?${prefill}`} className={btn.secondary}>
          {moneyIn ? "Receive payment" : "Pay supplier"}
        </Link>
        <div className="border-t border-slate-100 pt-2">
          <p className="mb-2 text-sm text-slate-500">Nothing to record, such as a row the bank lists twice?</p>
          <ActionButton action={setIgnoredAction.bind(null, row.id, true)} pendingLabel="Ignoring…">
            Ignore this row
          </ActionButton>
        </div>
      </div>
    </div>
  );
}
