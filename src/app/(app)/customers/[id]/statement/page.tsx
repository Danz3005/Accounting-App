import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import {
  AGING_BUCKET_LABELS,
  AGING_BUCKETS,
  customerStatement,
  getCustomer,
  statementPeriod,
  type CustomerStatement,
  type StatementKind,
} from "@/lib/invoicing";
import { LedgerError } from "@/lib/ledger/errors";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { FilterForm } from "@/components/filter-form";
import { Amount, BoxTitle, btn, Card, EmptyState, ExportLink, input, label, Notice, PageHeader, rowClickable, rowLink, TableScroll, td, tdRight, th, thRight } from "@/components/ui";

export const metadata = { title: "Customer statement" };

const DOCUMENT_PATH: Record<StatementKind, string> = {
  invoice: "/invoices",
  credit_note: "/credit-notes",
  payment: "/payments",
  refund: "/refunds",
};

export default async function CustomerStatementPage({ params, searchParams }: PageProps<"/customers/[id]/statement">) {
  const { db, companyId, company } = await ledgerContext();
  const id = parseId((await params).id);
  const sp = await searchParams;
  const { from, to } = statementPeriod(
    { from: typeof sp.from === "string" ? sp.from : null, to: typeof sp.to === "string" ? sp.to : null },
    todayIso(),
  );
  const customer = await orNotFound(getCustomer(db, companyId, id));
  const code = customer.currency ?? company.baseCurrency;

  // A period that makes no sense (it starts after it ends) is said on the page, not thrown.
  let st: CustomerStatement | null = null;
  let problem: string | null = null;
  try {
    st = await customerStatement(db, companyId, id, { from, to });
  } catch (err) {
    if (!(err instanceof LedgerError) || err.code !== "VALIDATION") throw err;
    problem = err.message;
  }
  const query = `from=${from}&to=${to}`;

  return (
    <>
      <PageHeader
        back={{ href: `/customers/${id}`, label: customer.name }}
        title="Statement"
        subtitle={`${customer.name} · ${formatDate(from)} to ${formatDate(to)} · ${code}`}
        actions={
          st && (
            <>
              <a href={`/customers/${id}/statement/pdf?${query}`} className={btn.secondary} target="_blank" rel="noopener">
                Download PDF
              </a>
              <ExportLink href={`/export/customer-statement?customer=${id}&${query}`} />
            </>
          )
        }
      />
      <FilterForm action={`/customers/${id}/statement`}>
        <div>
          <label className={label} htmlFor="from">From</label>
          <input id="from" name="from" type="date" defaultValue={from} className={input} />
        </div>
        <div>
          <label className={label} htmlFor="to">To</label>
          <input id="to" name="to" type="date" defaultValue={to} className={input} />
        </div>
      </FilterForm>

      {problem && (
        <div role="alert">
          <Notice tone="warning">{problem}</Notice>
        </div>
      )}
      {st && (
        <>
          {!st.agrees && (
            <div role="status" className="mb-5">
              <Notice tone="warning">
                The closing balance differs from aged receivables for this customer on {formatDate(to)} (
                {formatMoney(st.aging.total)}). Check the void dates of this customer&apos;s documents.
              </Notice>
            </div>
          )}
          <BoxTitle>Activity</BoxTitle>
          <Card className="mb-6">
            <TableScroll>
              <table className="w-full min-w-[720px]">
                <thead className="border-b border-slate-200">
                  <tr>
                    <th className={th}>Date</th>
                    <th className={th}>Document</th>
                    <th className={th}>Details</th>
                    <th className={thRight}>Charges</th>
                    <th className={thRight}>Credits</th>
                    <th className={thRight}>Balance {code}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className="bg-slate-50/60">
                    <td className={`${td} whitespace-nowrap`}>{formatDate(from)}</td>
                    <td className={`${td} font-medium`} colSpan={4}>
                      Balance brought forward
                    </td>
                    <td className={tdRight}>
                      <Amount value={st.openingBalance} />
                    </td>
                  </tr>
                  {st.lines.map((l, i) => (
                    <tr key={i} className={rowClickable}>
                      <td className={`${td} whitespace-nowrap`}>{formatDate(l.date)}</td>
                      <td className={`${td} whitespace-nowrap`}>
                        {l.type}{" "}
                        <Link href={`${DOCUMENT_PATH[l.kind]}/${l.documentId}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                          {l.label}
                        </Link>
                      </td>
                      <td className={`${td} text-slate-500`}>{l.details}</td>
                      <td className={tdRight}>
                        <Amount value={l.charge} blankZero />
                      </td>
                      <td className={tdRight}>
                        <Amount value={l.credit} blankZero />
                      </td>
                      <td className={tdRight}>
                        <Amount value={l.balance} />
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="border-t border-slate-200 bg-slate-50 font-semibold text-slate-900">
                    <td className={`${td} whitespace-nowrap`}>{formatDate(to)}</td>
                    <td className={td} colSpan={2}>
                      {money(st.closingBalance).lt(0) ? "Closing balance (in credit)" : "Closing balance"}
                    </td>
                    <td className={tdRight}>
                      <Amount value={st.charges} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={st.credits} />
                    </td>
                    <td className={tdRight}>
                      <Amount value={st.closingBalance} />
                    </td>
                  </tr>
                </tfoot>
              </table>
            </TableScroll>
            {st.lines.length === 0 && <EmptyState title="Nothing happened in this period" />}
          </Card>

          <Card>
            <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">
              Owed by age on {formatDate(to)} ({code})
            </h2>
            <dl className="grid divide-y divide-slate-100 sm:grid-cols-5 sm:divide-x sm:divide-y-0">
              {AGING_BUCKETS.map((b) => (
                <div key={b} className="flex items-baseline justify-between gap-3 px-4 py-2.5 sm:block sm:py-3">
                  <dt className="whitespace-nowrap text-[13px] text-slate-600">{AGING_BUCKET_LABELS[b]}</dt>
                  <dd className="text-sm font-medium sm:mt-1">
                    <Amount value={st.aging.buckets[b]} />
                  </dd>
                </div>
              ))}
            </dl>
            {!money(st.aging.credit).isZero() && (
              <p className="border-t border-neutral-100 px-4 py-2 text-xs text-neutral-500">
                Less {formatMoney(st.aging.credit)} of unused credit: {formatMoney(st.aging.total)} owed in all.
              </p>
            )}
          </Card>
        </>
      )}
    </>
  );
}
