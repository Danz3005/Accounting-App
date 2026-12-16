import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import { getRecurring } from "@/lib/invoicing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate, todayIso } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { deleteRecurringAction, setRecurringPausedAction } from "@/app/actions/credits";
import { ActionButton } from "@/components/action-form";
import { Amount, Badge, btn, Card, EmptyState, InvoiceStatusBadge, PageHeader, RecurringStatusBadge, td, tdRight, th, thRight, TableScroll, rowClickable, rowLink } from "@/components/ui";
import { RunDueButton } from "../run-due-button";

function plain(stored: string, minDecimals = 0) {
  const d = money(stored);
  return d.toFixed(Math.max(minDecimals, d.decimalPlaces()));
}

export const metadata = { title: "Recurring invoice" };

export default async function RecurringPage({ params }: PageProps<"/invoices/recurring/[id]">) {
  const { db, companyId, company, canWrite } = await ledgerContext();
  const id = parseId((await params).id);
  const s = await orNotFound(getRecurring(db, companyId, id));
  const today = todayIso();
  const isDue = s.status === "active" && s.nextDate !== null && s.nextDate <= today;

  return (
    <>
      <PageHeader
        back={{ href: "/invoices/recurring", label: "Recurring invoices" }}
        title={
          <span className="flex items-center gap-3">
            {s.name}
            <RecurringStatusBadge status={s.status} />
          </span>
        }
        subtitle={`${s.customer.name} · ${s.describe} · ${s.customer.currency ?? company.baseCurrency} ${formatMoney(s.total)} each`}
        actions={
          <>
            {s.invoices.length === 0 && canWrite && (
              <ActionButton
                action={deleteRecurringAction.bind(null, s.id)}
                variant="danger"
                confirm="Delete this schedule? It has created no invoices."
              >
                Delete
              </ActionButton>
            )}
            {s.status === "active" && canWrite && (
              <ActionButton action={setRecurringPausedAction.bind(null, s.id, true)} pendingLabel="Pausing…">
                Pause
              </ActionButton>
            )}
            {s.status === "paused" && canWrite && (
              <ActionButton
                action={setRecurringPausedAction.bind(null, s.id, false)}
                pendingLabel="Resuming…"
                confirm="Resume this schedule? Invoices missed while it was paused are skipped, not created."
              >
                Resume
              </ActionButton>
            )}
            {canWrite && (
              <>
                <Link href={`/invoices/recurring/${s.id}/edit`} className={btn.secondary}>
                  Edit
                </Link>
                <RunDueButton scheduleId={s.id} due={isDue}>
                  Create due invoices
                </RunDueButton>
              </>
            )}
          </>
        }
      />

      {isDue && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          The invoice for {formatDate(s.nextDate!)} is due. Create it to get a draft to review and issue.
        </div>
      )}
      {s.status === "paused" && (
        <div className="mb-4 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Paused: no invoices are created. Invoices missed while paused are skipped when you resume.
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          {/* Titled inside, like the "Coming up" box beside it, so the two tops line up. */}
          <h2 className="border-b border-slate-200 px-4 py-3 text-sm font-semibold">Schedule</h2>
          <dl className="grid grid-cols-1 gap-4 border-b border-slate-200 p-4 text-sm sm:grid-cols-4">
            <div>
              <dt className="text-[13px] text-slate-600">Customer</dt>
              <dd className="mt-0.5">
                <Link href={`/customers/${s.customer.id}`} className="hover:underline">
                  {s.customer.name}
                </Link>
              </dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">First invoice</dt>
              <dd className="mt-0.5">{formatDate(s.startDate)}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">Ends</dt>
              <dd className="mt-0.5">{s.endDate ? formatDate(s.endDate) : "Until stopped"}</dd>
            </div>
            <div>
              <dt className="text-[13px] text-slate-600">Terms</dt>
              <dd className="mt-0.5">{s.dueDays === 0 ? "Due on receipt" : `Due in ${s.dueDays} days`}</dd>
            </div>
            {s.reference && (
              <div>
                <dt className="text-[13px] text-slate-600">Reference</dt>
                <dd className="mt-0.5">{s.reference}</dd>
              </div>
            )}
            {s.location && (
              <div>
                <dt className="text-[13px] text-slate-600">Ships from</dt>
                <dd className="mt-0.5">{s.location.name}</dd>
              </div>
            )}
          </dl>
          <TableScroll>
            <table className="w-full text-sm">
              <thead className="border-b border-slate-200">
                <tr>
                  <th className={th}>Description</th>
                  <th className={thRight}>Qty</th>
                  <th className={thRight}>Unit price</th>
                  <th className={thRight}>Tax</th>
                  <th className={thRight}>Amount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {s.lines.map((l) => (
                  <tr key={l.id} className="align-top">
                    <td className={td}>
                      {l.description}
                      <div className="text-xs text-slate-400">
                        {l.accountCode} · {l.accountName}
                      </div>
                    </td>
                    <td className={`${tdRight} tabular-nums`}>{plain(l.quantity)}</td>
                    <td className={`${tdRight} tabular-nums`}>{formatMoney(plain(l.unitPrice, 2))}</td>
                    <td className={`${tdRight} tabular-nums text-slate-500`}>
                      {l.taxCode ? `${l.taxCode} · ${plain(l.taxRate)}%` : money(l.taxRate).isZero() ? "—" : `${plain(l.taxRate)}%`}
                    </td>
                    <td className={tdRight}>
                      <Amount currency={s.customer.currency} value={l.amount} />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="border-t border-slate-200">
                <tr>
                  <td colSpan={4} className={`${tdRight} text-slate-500`}>
                    Tax
                  </td>
                  <td className={tdRight}>
                    <Amount currency={s.customer.currency} value={s.taxTotal} />
                  </td>
                </tr>
                <tr>
                  <td colSpan={4} className={`${tdRight} font-semibold`}>
                    Each invoice
                  </td>
                  <td className={`${tdRight} font-semibold`}>
                    <Amount currency={s.customer.currency} value={s.total} />
                  </td>
                </tr>
              </tfoot>
            </table>
          </TableScroll>
          {s.notes && <p className="whitespace-pre-line border-t border-slate-200 px-4 py-3 text-sm text-slate-600">{s.notes}</p>}
        </Card>

        <Card className="self-start">
          <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Coming up</h2>
          {s.upcoming.length === 0 ? (
            <p className="px-4 py-3 text-sm text-neutral-500">
              {s.status === "finished" ? "Finished: the end date has passed." : "Nothing while paused."}
            </p>
          ) : (
            <ul className="divide-y divide-neutral-100 text-sm">
              {s.upcoming.map((d) => (
                <li key={d} className="flex items-center gap-2 px-4 py-2 text-neutral-700">
                  {formatDate(d)}
                  {d <= today && <Badge tone="pending">Due</Badge>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card className="mt-6 overflow-x-auto">
        <h2 className="border-b border-neutral-200 px-4 py-3 text-sm font-semibold">Invoices created</h2>
        {s.invoices.length === 0 ? (
          <EmptyState title="No invoices created yet" />
        ) : (
          <table className="w-full">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Invoice</th>
                <th className={th}>For</th>
                <th className={th}>Status</th>
                <th className={thRight}>Total</th>
                <th className={thRight}>Balance</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-100">
              {s.invoices.map((i) => (
                <tr key={i.id} className={rowClickable}>
                  <td className={td}>
                    <Link href={`/invoices/${i.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                      {i.status === "draft" ? "Draft" : i.label}
                    </Link>
                  </td>
                  <td className={`${td} whitespace-nowrap`}>{i.recurringDate ? formatDate(i.recurringDate) : ""}</td>
                  <td className={td}>
                    <InvoiceStatusBadge status={i.status} total={i.total} balance={i.status === "issued" ? i.balance : undefined} />
                  </td>
                  <td className={tdRight}>
                    <Amount currency={s.customer.currency} value={i.total} className={i.status === "void" ? "text-neutral-400 line-through" : ""} />
                  </td>
                  <td className={tdRight}>{i.status === "issued" && <Amount currency={s.customer.currency} value={i.balance} blankZero />}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </>
  );
}
