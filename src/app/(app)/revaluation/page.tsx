import Link from "next/link";
import { multiCurrencyContext } from "@/lib/context";
import { listRevaluations } from "@/lib/currency";
import { formatDate } from "@/lib/dates";
import {
  Amount,
  Badge,
  btn,
  Card,
  EmptyState,
  PageHeader,
  rowClickable,
  rowLink,
  TableScroll,
  td,
  tdRight,
  th,
  thRight,
} from "@/components/ui";

export const metadata = { title: "Revaluation" };

export default async function RevaluationsPage() {
  const { db, companyId, company, multiCurrency, canWrite } = await multiCurrencyContext();
  const revaluations = await listRevaluations(db, companyId);
  return (
    <>
      <PageHeader
        title="Revaluation"
        subtitle={`Restates open foreign receivables, payables and bank balances at a period-end rate. The difference is an unrealised gain or loss in ${company.baseCurrency}.`}
        actions={
          multiCurrency &&
          canWrite && (
            <Link href="/revaluation/new" className={btn.primary}>
              New revaluation
            </Link>
          )
        }
      />
      <Card>
        {revaluations.length === 0 ? (
          <EmptyState title="No revaluations yet">
            {multiCurrency ? (
              <>Run one at a month or year end, after entering the closing rates.</>
            ) : (
              <>
                This company uses one currency. Add another under{" "}
                <Link href="/settings/currencies" className="underline">
                  Settings → Currencies
                </Link>{" "}
                first.
              </>
            )}
          </EmptyState>
        ) : (
          <TableScroll>
            <table className="w-full">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Number</th>
                  <th className={th}>Date</th>
                  <th className={th}>Status</th>
                  <th className={th}>Notes</th>
                  <th className={thRight}>Net gain / (loss)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {revaluations.map((r) => (
                  <tr key={r.id} className={rowClickable}>
                    <td className={`${td} font-medium`}>
                      <Link href={`/revaluation/${r.id}`} className={`text-slate-900 hover:underline ${rowLink}`}>
                        {r.label}
                      </Link>
                    </td>
                    <td className={td}>{formatDate(r.revaluationDate)}</td>
                    <td className={td}>
                      {r.status === "posted" ? <Badge tone="ok">Posted</Badge> : <Badge tone="neutral">Void</Badge>}
                    </td>
                    <td className={`${td} text-slate-500`}>{r.notes}</td>
                    <td className={tdRight}>
                      <Amount value={r.netGain} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableScroll>
        )}
      </Card>
    </>
  );
}
