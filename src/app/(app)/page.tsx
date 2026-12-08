import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { accountBalances, listEntries, ACCOUNT_TYPE_LABELS, trialBalance } from "@/lib/ledger";
import { ACCOUNT_TYPES } from "@/db/schema";
import { inventorySummary } from "@/lib/inventory";
import { dueSchedulesCount, receivablesCheck } from "@/lib/invoicing";
import { payablesCheck } from "@/lib/purchasing";
import { bankRowsToReview } from "@/lib/banking";
import { BANKING_ENABLED } from "@/lib/banking/enabled";
import { money, sum } from "@/lib/money";
import { formatDate, todayIso } from "@/lib/dates";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, StatusBadge, td, tdRight, th, thRight } from "@/components/ui";

export default async function DashboardPage() {
  const { db, company, companyId, inventory, canWrite } = await ledgerContext();
  const today = todayIso();
  const year = today.slice(0, 4);
  const [balances, yearBalances, recent, drafts, tb, stock, ar, ap, recurringDue, bankRows] = await Promise.all([
    accountBalances(db, companyId),
    accountBalances(db, companyId, { from: `${year}-01-01` }),
    listEntries(db, companyId, { limit: 8 }),
    listEntries(db, companyId, { status: "draft", limit: 1000 }),
    trialBalance(db, companyId),
    inventory ? inventorySummary(db, companyId) : Promise.resolve(null),
    receivablesCheck(db, companyId),
    payablesCheck(db, companyId),
    dueSchedulesCount(db, companyId, today),
    BANKING_ENABLED ? bankRowsToReview(db, companyId) : Promise.resolve(0),
  ]);

  // Balance sheet types as of today; income and expenses for this year only
  // (the year-end close is computed, so earlier years' profit is not in them).
  const byType = Object.fromEntries(
    ACCOUNT_TYPES.map((t) => {
      const source = t === "income" || t === "expense" ? yearBalances : balances;
      return [t, sum(source.filter((b) => b.type === t).map((b) => b.balance))];
    }),
  ) as Record<(typeof ACCOUNT_TYPES)[number], ReturnType<typeof money>>;
  const profitLink = (t: string) => t === "income" || t === "expense";
  const netIncome = byType.income.minus(byType.expense);
  const hasCredit = money(ar.unusedCredit).gt(0);
  const hasSupplierCredit = money(ap.unusedCredit).gt(0);

  return (
    <>
      <PageHeader
        title={company.name}
        subtitle={`All amounts in ${company.baseCurrency}. Balances include posted entries only.`}
        actions={
          canWrite && (
            <Link href="/journal/new" className={btn.primary}>
              New journal entry
            </Link>
          )
        }
      />

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-6">
        {ACCOUNT_TYPES.map((t) => (
          <Link key={t} href={profitLink(t) ? "/reports/profit-and-loss" : "/reports/balance-sheet"}>
            <Card className="h-full p-4 hover:border-slate-300">
              <div className="text-xs font-medium uppercase tracking-wide text-slate-500">
                {ACCOUNT_TYPE_LABELS[t]}
                {profitLink(t) && ` ${year}`}
              </div>
              <div className="mt-1 text-lg font-semibold">
                <Amount value={byType[t].toFixed(4)} />
              </div>
            </Card>
          </Link>
        ))}
        <Link href="/reports/profit-and-loss">
          <Card className="h-full p-4 hover:border-slate-300">
            <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Net income {year}</div>
            <div className="mt-1 text-lg font-semibold">
              <Amount value={netIncome.toFixed(4)} />
            </div>
          </Card>
        </Link>
      </div>

      <div className="mb-6 flex flex-wrap items-center gap-3 text-sm">
        {tb.balanced ? (
          <Badge tone="green">Trial balance in balance</Badge>
        ) : (
          <Badge tone="red">Trial balance out of balance</Badge>
        )}
        <Link href="/invoices?status=unpaid">
          {ar.matches ? (
            <Badge tone="green">
              Receivables match unpaid invoices (<Amount value={ar.unpaidInvoices} />)
              {hasCredit && (
                <>
                  {" "}less customer credit (<Amount value={ar.unusedCredit} />)
                </>
              )}
            </Badge>
          ) : (
            <Badge tone="amber">
              Receivables <Amount value={ar.ledgerBalance} className="mx-1" /> vs unpaid invoices{" "}
              <Amount value={ar.unpaidInvoices} className="ml-1" />
              {hasCredit && (
                <>
                  {" "}less credit <Amount value={ar.unusedCredit} className="ml-1" />
                </>
              )}
            </Badge>
          )}
        </Link>
        {recurringDue > 0 && (
          <Link href="/invoices/recurring">
            <Badge tone="amber">
              {recurringDue} recurring invoice schedule{recurringDue === 1 ? "" : "s"} due
            </Badge>
          </Link>
        )}
        {bankRows > 0 && (
          <Link href="/banking">
            <Badge tone="amber">
              {bankRows} bank statement row{bankRows === 1 ? "" : "s"} to review
            </Badge>
          </Link>
        )}
        <Link href="/reports/aged-payables">
          {ap.matches ? (
            <Badge tone="green">
              Payables match unpaid bills (<Amount value={ap.unpaidBills} />)
              {hasSupplierCredit && (
                <>
                  {" "}less supplier credit (<Amount value={ap.unusedCredit} />)
                </>
              )}
            </Badge>
          ) : (
            <Badge tone="amber">
              Payables <Amount value={ap.ledgerBalance} className="mx-1" /> vs unpaid bills{" "}
              <Amount value={ap.unpaidBills} className="ml-1" />
              {hasSupplierCredit && (
                <>
                  {" "}less credit <Amount value={ap.unusedCredit} className="ml-1" />
                </>
              )}
            </Badge>
          )}
        </Link>
        {stock && (
          <>
            <Link href="/inventory">
              <Badge tone="slate">
                Stock value <Amount value={stock.value} className="ml-1" />
              </Badge>
            </Link>
            {stock.lowStock > 0 && (
              <Link href="/inventory?low=1">
                <Badge tone="amber">
                  {stock.lowStock} item{stock.lowStock === 1 ? "" : "s"} below reorder level
                </Badge>
              </Link>
            )}
            <Link href="/reports/inventory-valuation">
              {stock.reconciled ? (
                <Badge tone="green">Stock matches the ledger</Badge>
              ) : (
                <Badge tone="red">Stock does not match the ledger</Badge>
              )}
            </Link>
          </>
        )}
        {drafts.length > 0 && (
          <Link href="/journal?status=draft">
            <Badge tone="amber">
              {drafts.length} draft{drafts.length === 1 ? "" : "s"} awaiting posting
            </Badge>
          </Link>
        )}
      </div>

      <Card>
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <h2 className="text-sm font-semibold">Recent journal entries</h2>
          <Link href="/journal" className={btn.ghost}>
            View all →
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState title="No journal entries yet">
            {canWrite && (
              <Link href="/journal/new" className="font-medium text-slate-900 underline">
                Record your first entry
              </Link>
            )}
          </EmptyState>
        ) : (
          <table className="w-full">
            <thead className="bg-slate-50">
              <tr>
                <th className={th}>#</th>
                <th className={th}>Date</th>
                <th className={th}>Description</th>
                <th className={th}>Status</th>
                <th className={thRight}>Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {recent.map((e) => (
                <tr key={e.id} className="hover:bg-slate-50">
                  <td className={`${td} tabular-nums text-slate-500`}>{e.entryNumber ?? "—"}</td>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(e.entryDate)}</td>
                  <td className={td}>
                    <Link href={`/journal/${e.id}`} className="font-medium text-slate-900 hover:underline">
                      {e.description}
                    </Link>
                  </td>
                  <td className={td}>
                    <StatusBadge status={e.status} reversed={e.isReversed} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={e.totalDebit} />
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
