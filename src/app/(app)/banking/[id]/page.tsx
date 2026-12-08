import Link from "next/link";
import { ledgerContext } from "@/lib/context";
import {
  BANK_ACCOUNT_KIND_LABELS,
  getBankAccount,
  listBankAccounts,
  listImports,
  listReconciliations,
  listStatementLines,
  suggestMatches,
  type StatementFilter,
} from "@/lib/banking";
import { getInvoiceSettings } from "@/lib/invoicing";
import { ACCOUNT_TYPE_LABELS, listAccounts } from "@/lib/ledger";
import { getPurchaseSettings } from "@/lib/purchasing";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate } from "@/lib/dates";
import {
  acceptSuggestionsAction,
  deleteBankAccountAction,
  removeImportAction,
  setBankAccountActiveAction,
} from "@/app/actions/banking";
import { ActionButton } from "@/components/action-form";
import { Amount, Badge, btn, Card, EmptyState, ExportLink, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { MessageButton } from "../message-button";
import { StatementTable, type StatementRowView } from "./statement-table";

const FILTERS: Array<{ key: StatementFilter; label: string }> = [
  { key: "review", label: "To review" },
  { key: "matched", label: "Matched" },
  { key: "ignored", label: "Ignored" },
  { key: "all", label: "All" },
];

export default async function BankAccountPage({ params, searchParams }: PageProps<"/banking/[id]">) {
  const { db, companyId, company } = await ledgerContext();
  const id = parseId((await params).id);
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === sp.show)?.key ?? "review";
  const bank = await orNotFound(getBankAccount(db, companyId, id));

  const [summaries, lines, suggestions, reconciliations, imports, accounts, invoiceSettings, purchaseSettings] = await Promise.all([
    listBankAccounts(db, companyId),
    listStatementLines(db, companyId, id, { filter, limit: 500 }),
    suggestMatches(db, companyId, id),
    listReconciliations(db, companyId, id),
    listImports(db, companyId, id),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
    getInvoiceSettings(db, companyId),
    getPurchaseSettings(db, companyId),
  ]);
  const summary = summaries.find((s) => s.id === id)!;
  const rows: StatementRowView[] = lines.map((l) => {
    const s = l.match || l.ignored ? undefined : suggestions.get(l.id);
    return { ...l, suggested: s?.suggested ?? null, candidates: s?.candidates ?? [] };
  });
  const clearSuggestions = [...suggestions.values()].filter((s) => s.suggested).length;
  // Quick entry: any account an ordinary journal entry could use, except this bank account and the
  // receivable and payable accounts, which only move through payments.
  const blocked = new Set([bank.accountId, invoiceSettings.receivableAccountId, purchaseSettings.payableAccountId]);
  const quickAccounts = accounts
    .filter((a) => !a.isControl && !blocked.has(a.id))
    .map((a) => ({ id: a.id, code: a.code, name: a.name, group: ACCOUNT_TYPE_LABELS[a.type] }));
  const imported = typeof sp.imported === "string" ? Number(sp.imported) : null;
  const skipped = typeof sp.skipped === "string" ? Number(sp.skipped) : 0;
  const hasHistory = reconciliations.length > 0 || imports.length > 0;

  return (
    <>
      <PageHeader
        back={{ href: "/banking", label: "Bank accounts" }}
        title={
          <span className="flex items-center gap-3">
            <span className="tabular-nums text-slate-400">{bank.code}</span> {bank.name}
            {!bank.isActive && <Badge>Inactive</Badge>}
          </span>
        }
        subtitle={[
          BANK_ACCOUNT_KIND_LABELS[bank.kind],
          bank.currency ? `kept in ${bank.currency}` : null,
          bank.bankName,
          bank.numberTail ? `···· ${bank.numberTail}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        actions={
          <>
            <Link href={`/banking/${id}/edit`} className={btn.secondary}>
              Edit
            </Link>
            {bank.isActive && (
              <Link href={`/banking/${id}/import`} className={btn.secondary}>
                Import statement
              </Link>
            )}
            {summary.openReconciliationId ? (
              <Link href={`/banking/${id}/reconcile/${summary.openReconciliationId}`} className={btn.primary}>
                Continue reconciling
              </Link>
            ) : (
              bank.isActive && (
                <Link href={`/banking/${id}/reconcile/new`} className={btn.primary}>
                  Reconcile
                </Link>
              )
            )}
          </>
        }
      />

      {imported !== null && Number.isFinite(imported) && (
        <div role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported === 0
            ? "Nothing new: every row of that file was imported before."
            : `Imported ${imported} row${imported === 1 ? "" : "s"}.`}
          {imported > 0 && skipped > 0 && ` ${skipped} already imported row${skipped === 1 ? " was" : "s were"} skipped.`}
        </div>
      )}

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-4">
        <Stat label="Balance in the books">
          <Link href={`/accounts/${bank.accountId}`} className="hover:underline">
            <Amount currency={bank.currency} value={summary.balance} />
          </Link>
          {bank.currency && (
            <span className="block text-xs font-normal text-slate-500">
              {company.baseCurrency} <Amount value={summary.baseBalance} /> in the ledger
            </span>
          )}
        </Stat>
        <Stat label="Last reconciled">
          {summary.lastReconciledDate ? (
            <>
              <Amount currency={bank.currency} value={summary.lastReconciledBalance ?? "0"} />
              <span className="ml-2 text-sm font-normal text-slate-500">{formatDate(summary.lastReconciledDate)}</span>
            </>
          ) : (
            <span className="text-slate-400">Never</span>
          )}
        </Stat>
        <Stat label="Statement rows to review">{summary.toReview}</Stat>
        <Stat label="Entries not yet cleared">{summary.uncleared}</Stat>
      </div>

      <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
        <div className="flex flex-wrap gap-1">
          {FILTERS.map((f) => (
            <Link
              key={f.key}
              href={`/banking/${id}${f.key === "review" ? "" : `?show=${f.key}`}`}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${
                f.key === filter ? "bg-slate-900 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {f.label}
              {f.key === "review" && summary.toReview > 0 ? ` (${summary.toReview})` : ""}
            </Link>
          ))}
        </div>
        <div className="flex items-start gap-2">
          {clearSuggestions > 0 && (
            <MessageButton action={acceptSuggestionsAction.bind(null, id)} pendingLabel="Matching…">
              Match all {clearSuggestions} suggested
            </MessageButton>
          )}
          <ExportLink href={`/export/bank-statement?account=${id}`} />
        </div>
      </div>
      <Card className="mb-8 overflow-x-auto">
        {rows.length === 0 ? (
          <EmptyState
            title={
              imports.length === 0
                ? "No statement imported yet"
                : filter === "review"
                  ? "Every imported row is dealt with"
                  : "No rows here"
            }
          >
            {imports.length === 0 &&
              "Import the bank's statement file (CSV, OFX, QFX or QIF) to match its rows to the books, or reconcile by ticking entries by hand."}
          </EmptyState>
        ) : (
          <StatementTable rows={rows} accounts={quickAccounts} currency={bank.currency} baseCurrency={company.baseCurrency} />
        )}
      </Card>

      <div className="grid grid-cols-1 gap-8 lg:grid-cols-2">
        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Reconciliations</h2>
          <Card className="overflow-x-auto">
            {reconciliations.length === 0 ? (
              <EmptyState title="Not reconciled yet">Start with the closing balance of a bank statement.</EmptyState>
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>Statement date</th>
                    <th className={thRight}>Closing balance</th>
                    <th className={thRight}>Lines</th>
                    <th className={th}>Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reconciliations.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className={td}>
                        <Link href={`/banking/${id}/reconcile/${r.id}`} className="font-medium text-slate-900 hover:underline">
                          {formatDate(r.statementDate)}
                        </Link>
                      </td>
                      <td className={tdRight}>
                        <Amount currency={bank.currency} value={r.closingBalance} />
                      </td>
                      <td className={`${tdRight} tabular-nums`}>{Number(r.lines)}</td>
                      <td className={td}>
                        {r.status === "completed" ? <Badge tone="green">Completed</Badge> : <Badge tone="amber">In progress</Badge>}
                        {r.completedBy && <span className="ml-2 text-xs text-slate-500">{r.completedBy}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </section>

        <section>
          <h2 className="mb-2 text-sm font-semibold text-slate-900">Imported statements</h2>
          <Card className="overflow-x-auto">
            {imports.length === 0 ? (
              <EmptyState title="Nothing imported" />
            ) : (
              <table className="w-full">
                <thead className="bg-slate-50">
                  <tr>
                    <th className={th}>File</th>
                    <th className={th}>Covers</th>
                    <th className={thRight}>Rows</th>
                    <th className={th} />
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {imports.map((i) => (
                    <tr key={i.id}>
                      <td className={td}>
                        {i.fileName}
                        <div className="text-xs text-slate-500">
                          {i.createdAt.toISOString().slice(0, 10)}
                          {i.importedBy ? ` · ${i.importedBy}` : ""}
                        </div>
                      </td>
                      <td className={`${td} whitespace-nowrap`}>
                        {i.firstDate && i.lastDate ? `${formatDate(i.firstDate)} – ${formatDate(i.lastDate)}` : ""}
                      </td>
                      <td className={`${tdRight} tabular-nums`}>
                        {i.rowsImported}
                        {i.rowsSkipped > 0 && <div className="text-xs text-slate-500">{i.rowsSkipped} skipped</div>}
                      </td>
                      <td className={`${td} text-right`}>
                        {Number(i.matched) === 0 && (
                          <ActionButton
                            action={removeImportAction.bind(null, i.id)}
                            variant="ghost"
                            confirm={`Remove ${i.fileName} and its ${i.rowsImported} rows? Nothing in the books changes.`}
                            pendingLabel="Removing…"
                          >
                            Remove
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Card>
        </section>
      </div>

      <div className="mt-8 flex flex-wrap items-start gap-3 border-t border-slate-200 pt-4">
        {bank.isActive ? (
          <ActionButton
            action={setBankAccountActiveAction.bind(null, id, false)}
            confirm="Deactivate this bank account? It can no longer be reconciled or imported into. Its history stays."
          >
            Deactivate
          </ActionButton>
        ) : (
          <ActionButton action={setBankAccountActiveAction.bind(null, id, true)}>Reactivate</ActionButton>
        )}
        {!hasHistory && (
          <ActionButton
            action={deleteBankAccountAction.bind(null, id)}
            variant="danger"
            confirm="Remove this bank account? The ledger account and its entries stay; it just stops counting as a bank account."
          >
            Remove
          </ActionButton>
        )}
      </div>
    </>
  );
}

function Stat({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Card className="p-4">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{children}</p>
    </Card>
  );
}
