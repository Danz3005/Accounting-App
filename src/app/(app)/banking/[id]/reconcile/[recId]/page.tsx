import Link from "next/link";
import { notFound } from "next/navigation";
import { can } from "@/lib/auth/permissions";
import { bankingContext } from "@/lib/context";
import { getBankAccount, getReconciliation, listStatementLines, reconciliationReport, type OutstandingLine } from "@/lib/banking";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate } from "@/lib/dates";
import { reopenReconciliationAction } from "@/app/actions/banking";
import { ActionButton } from "@/components/action-form";
import { Amount, Badge, Card, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { Workspace } from "./workspace";

export const metadata = { title: "Bank reconciliation" };

export default async function ReconciliationPage({ params }: PageProps<"/banking/[id]/reconcile/[recId]">) {
  const { db, companyId, role, canWrite } = await bankingContext();
  const p = await params;
  const bankAccountId = parseId(p.id);
  const rec = await orNotFound(getReconciliation(db, companyId, parseId(p.recId)));
  if (rec.bankAccountId !== bankAccountId) notFound();
  // A foreign bank account is reconciled in its own currency, like its statement.
  const bank = await orNotFound(getBankAccount(db, companyId, bankAccountId));
  const inCurrencyNote = bank.currency ? ` · all amounts in ${bank.currency}` : "";
  const back = { href: `/banking/${bankAccountId}`, label: rec.accountName };
  const title = `Reconciliation to ${formatDate(rec.statementDate)}`;

  if (rec.status === "open") {
    const unmatched = await listStatementLines(db, companyId, bankAccountId, { filter: "review", upTo: rec.statementDate, limit: 5000 });
    return (
      <>
        <PageHeader
          back={back}
          title={
            <span className="flex items-center gap-3">
              {title} <Badge tone="amber">In progress</Badge>
            </span>
          }
          subtitle={`${rec.accountCode} ${rec.accountName} · ${canWrite ? "tick every entry the statement shows" : "entries ticked so far"}${inCurrencyNote}`}
        />
        <Workspace
          bankAccountId={bankAccountId}
          reconciliationId={rec.id}
          statementDate={rec.statementDate}
          openingBalance={rec.openingBalance}
          closingBalance={rec.closingBalance}
          notes={rec.notes ?? ""}
          unmatchedRows={unmatched.length}
          readOnly={!canWrite}
          lines={rec.lines.map((l) => ({
            lineId: l.lineId,
            entryId: l.entryId,
            entryNumber: l.entryNumber,
            entryDate: l.entryDate,
            description: l.description,
            reference: l.reference,
            moneyIn: l.moneyIn,
            moneyOut: l.moneyOut,
            cleared: l.cleared,
            matched: l.statementLine !== null && l.statementLine.date <= rec.statementDate,
            voided: l.voided,
            isReversal: l.isReversal,
            cancels: l.cancelsWithLineId !== null,
          }))}
        />
      </>
    );
  }

  const report = await reconciliationReport(db, companyId, rec.id);
  return (
    <>
      <PageHeader
        back={back}
        title={
          <span className="flex items-center gap-3">
            {title} <Badge tone="green">Completed</Badge>
          </span>
        }
        subtitle={`${rec.accountCode} ${rec.accountName}${inCurrencyNote}${rec.completedBy ? ` · finished by ${rec.completedBy}` : ""}${
          rec.completedAt ? ` on ${formatDate(rec.completedAt.toISOString().slice(0, 10))}` : ""
        }${rec.notes ? ` · ${rec.notes}` : ""}`}
        actions={
          <>
            <ExportLink href={`/export/bank-reconciliation?reconciliation=${rec.id}`} />
            {rec.isLatest && can(role, "reconciliation.reopen") && (
              <ActionButton
                action={reopenReconciliationAction.bind(null, rec.id)}
                confirm="Reopen this reconciliation? Its ticks are kept, and it must be finished again."
                pendingLabel="Reopening…"
              >
                Reopen
              </ActionButton>
            )}
          </>
        }
      />

      <Card className="mb-8 max-w-2xl">
        <table className="w-full">
          <tbody className="divide-y divide-slate-100">
            <Row label={`Balance on the statement, ${formatDate(rec.statementDate)}`} value={report.statementBalance} strong />
            <Row label={`Add: deposits not yet on the statement (${report.outstandingDeposits.length})`} value={report.depositsTotal} />
            <Row
              label={`Less: payments not yet on the statement (${report.outstandingPayments.length})`}
              value={`-${report.paymentsTotal}`.replace(/^-0\.0000$/, "0.0000")}
            />
            <Row label="Balance the books should show" value={report.adjustedBalance} strong />
            <Row
              label={
                <Link href={`/accounts/${rec.ledgerAccountId}?to=${rec.statementDate}`} className="hover:underline">
                  Balance in the books on {formatDate(rec.statementDate)}
                </Link>
              }
              value={report.ledgerBalance}
              strong
            />
          </tbody>
        </table>
        <p className={`border-t border-slate-200 px-4 py-2.5 text-sm ${report.reconciles ? "text-emerald-700" : "text-red-700"}`}>
          {report.reconciles ? "The statement and the books agree." : "The statement and the books do not agree."}
        </p>
      </Card>

      <Outstanding title="Deposits not yet on the statement" lines={report.outstandingDeposits} side="in" />
      <Outstanding title="Payments not yet on the statement" lines={report.outstandingPayments} side="out" />

      <h2 className="mb-2 text-sm font-semibold text-slate-900">Cleared by this statement ({rec.lines.length})</h2>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Date</th>
              <th className={th}>Entry</th>
              <th className={th}>Description</th>
              <th className={thRight}>Money in</th>
              <th className={thRight}>Money out</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            <tr className="bg-slate-50 text-sm text-slate-600">
              <td className={td} colSpan={3}>
                Opening balance
              </td>
              <td className={tdRight} colSpan={2}>
                <Amount value={rec.openingBalance} />
              </td>
            </tr>
            {rec.lines.map((l) => (
              <tr key={l.lineId} className="hover:bg-slate-50">
                <td className={`${td} whitespace-nowrap`}>{formatDate(l.entryDate)}</td>
                <td className={td}>
                  <Link href={`/journal/${l.entryId}`} className="tabular-nums text-slate-900 hover:underline">
                    #{l.entryNumber}
                  </Link>
                </td>
                <td className={td}>{l.description}</td>
                <td className={tdRight}>
                  <Amount value={l.moneyIn} blankZero />
                </td>
                <td className={tdRight}>
                  <Amount value={l.moneyOut} blankZero />
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td className={td} colSpan={3}>
                Closing balance
              </td>
              <td className={`${tdRight} border-t border-slate-300`}>
                <Amount value={rec.clearedIn} />
              </td>
              <td className={`${tdRight} border-t border-slate-300`}>
                <Amount value={rec.clearedOut} />
              </td>
            </tr>
            <tr className="bg-slate-50 font-semibold text-slate-900">
              <td className={td} colSpan={3} />
              <td className={tdRight} colSpan={2}>
                <Amount value={rec.clearedBalance} />
              </td>
            </tr>
          </tbody>
        </table>
      </Card>
    </>
  );
}

function Row({ label, value, strong = false }: { label: React.ReactNode; value: string; strong?: boolean }) {
  return (
    <tr className={strong ? "font-semibold text-slate-900" : ""}>
      <td className={td}>{label}</td>
      <td className={tdRight}>
        <Amount value={value} />
      </td>
    </tr>
  );
}

function Outstanding({ title, lines, side }: { title: string; lines: OutstandingLine[]; side: "in" | "out" }) {
  if (lines.length === 0) return null;
  return (
    <section className="mb-8">
      <h2 className="mb-2 text-sm font-semibold text-slate-900">
        {title} ({lines.length})
      </h2>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="bg-slate-50">
            <tr>
              <th className={th}>Date</th>
              <th className={th}>Entry</th>
              <th className={th}>Description</th>
              <th className={thRight}>Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {lines.map((l) => (
              <tr key={l.lineId} className="hover:bg-slate-50">
                <td className={`${td} whitespace-nowrap`}>{formatDate(l.entryDate)}</td>
                <td className={td}>
                  <Link href={`/journal/${l.entryId}`} className="tabular-nums text-slate-900 hover:underline">
                    #{l.entryNumber}
                  </Link>
                </td>
                <td className={td}>
                  {l.description}
                  {l.reference && <span className="ml-2 text-xs text-slate-500">Ref {l.reference}</span>}
                </td>
                <td className={tdRight}>
                  <Amount value={side === "in" ? l.moneyIn : l.moneyOut} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </section>
  );
}
