import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import {
  ACCOUNT_TYPE_LABELS,
  CASH_FLOW_LABELS,
  generalLedger,
  getAccount,
  hasCashFlowCategory,
  listAccounts,
} from "@/lib/ledger";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, isIsoDate } from "@/lib/dates";
import { setAccountActiveAction } from "@/app/actions/ledger";
import { ActionButton } from "@/components/action-form";
import { FilterForm } from "@/components/filter-form";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, input, label, PageHeader, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink, BoxTitle, ViewOnly } from "@/components/ui";
import { EditAccountForm } from "./edit-account-form";

export default async function AccountPage({ params, searchParams }: PageProps<"/accounts/[id]">) {
  const { db, company, companyId, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const sp = await searchParams;
  const from = typeof sp.from === "string" && isIsoDate(sp.from) ? sp.from : undefined;
  const to = typeof sp.to === "string" && isIsoDate(sp.to) ? sp.to : undefined;

  const account = await orNotFound(getAccount(db, companyId, id));
  const gl = account.isPostable ? await generalLedger(db, companyId, id, { from, to }) : null;
  // Cash accounts are the cash itself; header accounts carry no balances.
  const cashFlowCategory =
    account.isPostable && !account.isCash && hasCashFlowCategory(account.type) ? account.cashFlowCategory : null;
  const cashFlowNote = account.isCash ? "Cash" : cashFlowCategory ? `${CASH_FLOW_LABELS[cashFlowCategory]} cash flow` : null;
  const canBeCash =
    account.type === "asset" && account.isPostable && !account.isControl && account.id !== company.receivableAccountId;
  const childAccounts = account.isPostable
    ? []
    : (await listAccounts(db, companyId)).filter((a) => a.parentId === account.id);

  return (
    <>
      <PageHeader
        back={{ href: "/accounts", label: "Chart of accounts" }}
        title={
          <span className="flex items-center gap-3">
            <span className="tabular-nums text-neutral-400">{account.code}</span> {account.name}
            {!account.isPostable && <Badge>Header</Badge>}
            {!account.isActive && <Badge tone="neutral">Inactive</Badge>}
          </span>
        }
        subtitle={`${ACCOUNT_TYPE_LABELS[account.type]} account${cashFlowNote ? ` · ${cashFlowNote}` : ""}${
          account.description ? ` · ${account.description}` : ""
        }`}
        actions={
          <>
            {account.isPostable && (
              <ExportLink
                href={`/export/general-ledger?${new URLSearchParams({
                  account: String(account.id),
                  ...(from ? { from } : {}),
                  ...(to ? { to } : {}),
                })}`}
              />
            )}
            {!canWrite ? null : account.isActive ? (
              <ActionButton
                action={setAccountActiveAction.bind(null, account.id, false)}
                confirm="Deactivate this account? It will no longer be available for new entries. Its history stays."
              >
                Deactivate
              </ActionButton>
            ) : (
              <ActionButton action={setAccountActiveAction.bind(null, account.id, true)}>Reactivate</ActionButton>
            )}
          </>
        }
      />

      {gl ? (
        <>
          <FilterForm
            action={`/accounts/${id}`}
            submitLabel="Filter"
            after={
              (from || to) && (
                <Link href={`/accounts/${id}`} className={btn.ghost}>
                  Clear
                </Link>
              )
            }
          >
            <div>
              <label className={label} htmlFor="from">From</label>
              <input id="from" name="from" type="date" defaultValue={from} className={input} />
            </div>
            <div>
              <label className={label} htmlFor="to">To</label>
              <input id="to" name="to" type="date" defaultValue={to} className={input} />
            </div>
          </FilterForm>

          <Card>
            <div className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
              General ledger
              <span className="ml-2 text-xs font-normal text-neutral-500">
                normal balance: {gl.account.normal}; posted entries only
                {account.currency && `; kept in ${account.currency}, shown here at its value in the base currency`}
              </span>
            </div>
            <TableScroll>
              <table className="w-full">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>#</th>
                    <th className={th}>Description</th>
                    <th className={thRight}>Debit</th>
                    <th className={thRight}>Credit</th>
                    <th className={thRight}>Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {from && (
                    <tr className="bg-slate-50/50">
                      <td className={`${td} text-slate-500`} colSpan={5}>
                        Opening balance at {formatDate(from)}
                      </td>
                      <td className={`${tdRight} font-medium`}>
                        <Amount value={gl.openingBalance} />
                      </td>
                    </tr>
                  )}
                  {gl.lines.length === 0 ? (
                    <tr>
                      <td colSpan={6}>
                        <EmptyState title="No posted activity in this range" />
                      </td>
                    </tr>
                  ) : (
                    gl.lines.map((l) => (
                      <tr key={l.lineId} className={rowClickable}>
                        <td className={`${td} whitespace-nowrap`}>{formatDate(l.entryDate)}</td>
                        <td className={`${td} tabular-nums`}>
                          <Link href={`/journal/${l.entryId}`} className={`text-slate-500 hover:underline ${rowLink}`}>
                            {l.entryNumber}
                          </Link>
                        </td>
                        <td className={td}>
                          {l.description}
                          {l.memo && <span className="block text-xs text-slate-500">{l.memo}</span>}
                        </td>
                        {(["debit", "credit"] as const).map((side) => (
                          <td key={side} className={tdRight}>
                            <Amount value={l[side]} blankZero />
                            {/* A foreign line also shows the amount in its own currency. */}
                            {l.currency && l.foreignAmount && Number(l.foreignAmount) > 0 && Number(l[side]) > 0 && (
                              <div className="text-xs text-slate-500">
                                <Amount value={l.foreignAmount} currency={l.currency} />
                              </div>
                            )}
                          </td>
                        ))}
                        <td className={tdRight}>
                          <Amount value={l.balance} />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
                <tfoot className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                  <tr>
                    <td className={td} colSpan={3}>
                      {to ? `Closing balance at ${formatDate(to)}` : "Closing balance"}
                    </td>
                    <td className={tdRight}>
                      <Amount value={gl.totalDebit} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={gl.totalCredit} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={gl.closingBalance} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </TableScroll>
          </Card>
        </>
      ) : (
        <>
          <BoxTitle>Header account</BoxTitle>
          <Card className="p-4 text-sm text-slate-600">
            <p>This is a header account. It groups other accounts and cannot be posted to.</p>
            {childAccounts.length > 0 && (
              <ul className="mt-3 space-y-1">
                {childAccounts.map((c) => (
                  <li key={c.id}>
                    <Link href={`/accounts/${c.id}`} className="hover:underline">
                      <span className="tabular-nums text-slate-400">{c.code}</span> {c.name}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}

      <Card className="mt-6 p-4">
        <h2 className="mb-3 text-sm font-semibold">Edit details</h2>
        <ViewOnly when={!canWrite}>
          <EditAccountForm
            accountId={account.id}
            name={account.name}
            description={account.description ?? ""}
            cashFlowCategory={cashFlowCategory}
            isCash={canBeCash ? account.isCash : null}
          />
        </ViewOnly>
      </Card>
    </>
  );
}
