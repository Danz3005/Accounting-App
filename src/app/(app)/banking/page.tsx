import Link from "next/link";
import { bankingContext } from "@/lib/context";
import { BANK_ACCOUNT_KIND_LABELS, listBankAccounts } from "@/lib/banking";
import { formatDate } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Bank accounts" };

export default async function BankingPage() {
  const { db, companyId, company, canWrite } = await bankingContext();
  const accounts = await listBankAccounts(db, companyId);

  return (
    <>
      <PageHeader
        title="Bank accounts"
        subtitle="Cash and bank accounts, checked against their statements. These accounts are the cash in the cash flow statement."
        actions={
          canWrite && (
            <Link href="/banking/new" className={btn.primary}>
              Add bank account
            </Link>
          )
        }
      />
      <Card className="overflow-x-auto">
        {accounts.length === 0 ? (
          <EmptyState title="No bank accounts yet">
            Add the ledger accounts that hold your money, then import a statement or reconcile by hand.
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>Account</th>
                <th className={th}>Type</th>
                <th className={thRight}>Balance in the books</th>
                <th className={th}>Last reconciled</th>
                <th className={thRight}>Statement balance</th>
                <th className={thRight}>Rows to review</th>
                <th className={thRight}>Not yet cleared</th>
                <th className={th} />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts.map((a) => (
                <tr key={a.id} className="hover:bg-slate-50">
                  <td className={td}>
                    <Link href={`/banking/${a.id}`} className="font-medium text-slate-900 hover:underline">
                      <span className="mr-2 tabular-nums text-slate-400">{a.code}</span>
                      {a.name}
                    </Link>
                    {!a.isActive && (
                      <span className="ml-2">
                        <Badge>Inactive</Badge>
                      </span>
                    )}
                    {(a.bankName || a.numberTail) && (
                      <div className="text-xs text-slate-500">
                        {[a.bankName, a.numberTail ? `···· ${a.numberTail}` : null].filter(Boolean).join(" · ")}
                      </div>
                    )}
                  </td>
                  <td className={`${td} text-slate-500`}>{BANK_ACCOUNT_KIND_LABELS[a.kind]}</td>
                  <td className={tdRight}>
                    <Amount value={a.balance} currency={a.currency} />
                    {a.currency && (
                      <div className="text-xs text-slate-500">
                        {company.baseCurrency} <Amount value={a.baseBalance} />
                      </div>
                    )}
                  </td>
                  <td className={`${td} whitespace-nowrap`}>
                    {a.lastReconciledDate ? formatDate(a.lastReconciledDate) : <span className="text-slate-400">Never</span>}
                  </td>
                  <td className={tdRight}>
                    {a.lastReconciledBalance !== null && <Amount value={a.lastReconciledBalance} currency={a.currency} />}
                  </td>
                  <td className={tdRight}>
                    {a.toReview > 0 ? <Badge tone="amber">{a.toReview}</Badge> : <span className="text-slate-400">0</span>}
                  </td>
                  <td className={`${tdRight} tabular-nums`}>{a.uncleared}</td>
                  <td className={`${td} whitespace-nowrap text-right`}>
                    {a.isActive && canWrite && (
                      <>
                        <Link href={`/banking/${a.id}/spend`} className={btn.ghost}>
                          Spend
                        </Link>
                        <Link href={`/banking/${a.id}/receive`} className={btn.ghost}>
                          Receive
                        </Link>
                      </>
                    )}
                    {a.openReconciliationId ? (
                      <Link href={`/banking/${a.id}/reconcile/${a.openReconciliationId}`} className={btn.ghost}>
                        {canWrite ? "Continue reconciling" : "View reconciliation"}
                      </Link>
                    ) : (
                      a.isActive && canWrite && (
                        <Link href={`/banking/${a.id}/reconcile/new`} className={btn.ghost}>
                          Reconcile
                        </Link>
                      )
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
