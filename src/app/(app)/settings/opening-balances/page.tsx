import Link from "next/link";
import { voidOpeningBalancesAction } from "@/app/actions/opening";
import { ledgerContext } from "@/lib/context";
import { formatDate } from "@/lib/dates";
import { importedMessage } from "@/lib/imports/fields";
import { inCurrency, money, sum } from "@/lib/money";
import {
  getOpeningAccount,
  listOpeningBalances,
  listOpeningDocuments,
  OPENING_KIND_LABELS,
  openingAccountBalance,
  openingAccountChoices,
  type OpeningDocumentRow,
} from "@/lib/opening";
import { Amount, Badge, btn, Card, EmptyState, PageHeader, td, tdRight, th, thRight } from "@/components/ui";
import { VoidForm } from "@/components/void-form";
import { SettingsTabs } from "../subnav";
import { OpeningAccountForm } from "./account-form";

export const metadata = { title: "Opening balances" };

function DocumentsTable({ rows, base }: { rows: OpeningDocumentRow[]; base: string }) {
  return (
    <table className="w-full">
      <thead className="border-b border-neutral-200">
        <tr>
          <th className={th}>Document</th>
          <th className={th}>For</th>
          <th className={th}>Their number</th>
          <th className={th}>Opening date</th>
          <th className={th}>Due</th>
          <th className={thRight}>Amount</th>
          <th className={thRight}>Still open</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-neutral-100">
        {rows.map((r) => (
          <tr key={`${r.kind}-${r.id}`} className={r.status === "void" ? "text-neutral-400" : ""}>
            <td className={td}>
              <Link href={r.href} className="font-medium text-navy-800 hover:underline">
                {r.label}
              </Link>
              <span className="ml-2 text-xs text-neutral-500">{OPENING_KIND_LABELS[r.kind]}</span>
              {r.status === "void" && (
                <span className="ml-2">
                  <Badge>Void</Badge>
                </span>
              )}
            </td>
            <td className={td}>{r.party}</td>
            <td className={td}>{r.reference}</td>
            <td className={td}>{formatDate(r.date)}</td>
            <td className={td}>{r.dueDate ? formatDate(r.dueDate) : ""}</td>
            <td className={`${tdRight} tabular-nums`}>{inCurrency(r.total, r.currency ?? base)}</td>
            <td className={`${tdRight} tabular-nums`}>{r.status === "void" ? "" : inCurrency(r.open, r.currency ?? base)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default async function OpeningBalancesPage({ searchParams }: PageProps<"/settings/opening-balances">) {
  const { db, company, companyId, role, inventory, canWrite } = await ledgerContext();
  const imported = importedMessage("opening-customers", await searchParams);
  const [account, choices, entries, documents] = await Promise.all([
    getOpeningAccount(db, companyId),
    openingAccountChoices(db, companyId),
    listOpeningBalances(db, companyId),
    listOpeningDocuments(db, companyId),
  ]);
  const balance = account ? await openingAccountBalance(db, companyId, account.id) : "0.0000";
  const customerDocs = documents.filter((d) => d.kind === "invoice" || d.kind === "credit-note");
  const supplierDocs = documents.filter((d) => d.kind === "bill" || d.kind === "supplier-credit");
  const live = (rows: OpeningDocumentRow[], kind: OpeningDocumentRow["kind"]) =>
    sum(rows.filter((d) => d.kind === kind && d.status !== "void").map((d) => d.baseTotal));
  const receivable = live(customerDocs, "invoice").minus(live(customerDocs, "credit-note"));
  const payable = live(supplierDocs, "bill").minus(live(supplierDocs, "supplier-credit"));
  const started = entries.length > 0 || documents.length > 0;

  return (
    <>
      <PageHeader
        title="Opening balances"
        subtitle="What you bring over when you move from another system: account balances, unpaid invoices and bills, and stock."
      />
      <SettingsTabs current="/settings/opening-balances" role={role} />
      {imported && (
        <p role="status" className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {imported}
        </p>
      )}

      <div className="space-y-6">
        <Card className="p-4">
          <h2 className="text-sm font-semibold text-neutral-900">Opening balance account</h2>
          <p className="mt-1 max-w-3xl text-sm text-neutral-500">
            Everything entered here is posted against one equity account. Your old books balanced, so when everything is in,
            this account is back to zero.
          </p>
          {account ? (
            <p className="mt-3 flex flex-wrap items-center gap-2 text-sm text-neutral-700">
              <Link href={`/accounts/${account.id}`} className="font-medium text-navy-800 hover:underline">
                {account.code} · {account.name}
              </Link>
              {money(balance).isZero() ? (
                started ? <Badge tone="green">Balance 0.00: everything brought over balances</Badge> : <Badge>Nothing entered yet</Badge>
              ) : (
                <Badge tone="amber">
                  Balance <Amount value={balance} className="mx-1" /> {company.baseCurrency} still to be explained
                </Badge>
              )}
            </p>
          ) : (
            <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
              Choose this account first. Nothing can be brought over without it.
            </p>
          )}
          {canWrite && (
            <details className="mt-3" open={!account}>
              <summary className="cursor-pointer text-sm text-neutral-600 hover:text-neutral-900">
                {account ? "Use another account" : "Choose the account"}
              </summary>
              <div className="mt-3">
                <OpeningAccountForm choices={choices.map(({ id, code, name }) => ({ id, code, name }))} current={account?.id ?? null} />
              </div>
            </details>
          )}
          {account && !money(balance).isZero() && (
            <p className="mt-3 max-w-3xl text-xs text-neutral-500">
              A balance left here usually means something is not entered yet: an account balance, an unpaid invoice or bill,
              stock, or the retained earnings of earlier years.
            </p>
          )}
        </Card>

        {account && (
          <>
            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
                <div className="max-w-3xl">
                  <h2 className="text-sm font-semibold text-neutral-900">1. Account balances</h2>
                  <p className="mt-1 text-sm text-neutral-500">
                    The closing trial balance of your old system: bank, equipment, loans, tax owed, capital and so on. Leave
                    out Accounts Receivable, Accounts Payable{inventory ? " and Inventory" : ""}: they come from the steps
                    below.
                  </p>
                </div>
                {canWrite && (
                  <Link href="/settings/opening-balances/accounts" className={btn.primary}>
                    Enter account balances
                  </Link>
                )}
              </div>
              {entries.length > 0 && (
                <table className="w-full border-t border-neutral-200">
                  <thead className="border-b border-neutral-200">
                    <tr>
                      <th className={th}>Opening date</th>
                      <th className={th}>Journal entry</th>
                      <th className={th}>Note</th>
                      <th className={thRight}>Total</th>
                      <th className={th}></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {entries.map((e) => (
                      <tr key={e.id} className={e.status === "void" ? "text-neutral-400" : ""}>
                        <td className={td}>{formatDate(e.openingDate)}</td>
                        <td className={td}>
                          <Link href={`/journal/${e.journalEntryId}`} className="font-medium text-navy-800 hover:underline">
                            #{e.entryNumber}
                          </Link>
                          <span className="ml-2 text-xs text-neutral-500">{e.accounts} lines</span>
                        </td>
                        <td className={td}>{e.notes}</td>
                        <td className={tdRight}>
                          <Amount value={e.total} />
                        </td>
                        <td className={`${td} text-right`}>
                          {e.status === "void" ? (
                            <Badge>Void</Badge>
                          ) : canWrite ? (
                            <details className="inline-block text-left">
                              <summary className="cursor-pointer text-sm text-neutral-500 hover:text-neutral-900">Void…</summary>
                              <VoidForm
                                action={voidOpeningBalancesAction.bind(null, e.id)}
                                defaultDate={e.openingDate}
                                buttonLabel="Void these balances"
                                confirm="Void these opening balances? A reversing entry is posted; enter the right balances again afterwards."
                              />
                            </details>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Card>

            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
                <div className="max-w-3xl">
                  <h2 className="text-sm font-semibold text-neutral-900">2. What customers owe</h2>
                  <p className="mt-1 text-sm text-neutral-500">
                    One entry for each invoice that was still unpaid, for the amount still open, so payments can be applied to
                    it and it ages by its real due date. Money a customer had paid in advance comes over as customer credit.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canWrite && (
                    <>
                      <Link href="/settings/opening-balances/new?kind=invoice" className={btn.primary}>
                        Add unpaid invoice
                      </Link>
                      <Link href="/settings/opening-balances/new?kind=credit-note" className={btn.secondary}>
                        Add customer credit
                      </Link>
                      <Link href="/settings/opening-balances/import?side=customers" className={btn.secondary}>
                        Import CSV
                      </Link>
                    </>
                  )}
                </div>
              </div>
              {customerDocs.length > 0 && (
                <div className="border-t border-neutral-200">
                  <DocumentsTable rows={customerDocs} base={company.baseCurrency} />
                  <p className="border-t border-neutral-100 px-4 py-2 text-right text-sm text-neutral-600">
                    Brought over into Accounts Receivable: <Amount value={receivable.toFixed(4)} className="font-medium text-neutral-900" />{" "}
                    {company.baseCurrency}
                  </p>
                </div>
              )}
            </Card>

            <Card>
              <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
                <div className="max-w-3xl">
                  <h2 className="text-sm font-semibold text-neutral-900">3. What you owe suppliers</h2>
                  <p className="mt-1 text-sm text-neutral-500">
                    One entry for each bill that was still unpaid, for the amount still open. Money you had paid a supplier in
                    advance, or a credit note not yet used, comes over as supplier credit.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canWrite && (
                    <>
                      <Link href="/settings/opening-balances/new?kind=bill" className={btn.primary}>
                        Add unpaid bill
                      </Link>
                      <Link href="/settings/opening-balances/new?kind=supplier-credit" className={btn.secondary}>
                        Add supplier credit
                      </Link>
                      <Link href="/settings/opening-balances/import?side=suppliers" className={btn.secondary}>
                        Import CSV
                      </Link>
                    </>
                  )}
                </div>
              </div>
              {supplierDocs.length > 0 && (
                <div className="border-t border-neutral-200">
                  <DocumentsTable rows={supplierDocs} base={company.baseCurrency} />
                  <p className="border-t border-neutral-100 px-4 py-2 text-right text-sm text-neutral-600">
                    Brought over into Accounts Payable: <Amount value={payable.toFixed(4)} className="font-medium text-neutral-900" />{" "}
                    {company.baseCurrency}
                  </p>
                </div>
              )}
            </Card>

            {inventory && (
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-4">
                  <div className="max-w-3xl">
                    <h2 className="text-sm font-semibold text-neutral-900">4. Stock on hand</h2>
                    <p className="mt-1 text-sm text-neutral-500">
                      Quantities and their cost per item and location, as opening stock balanced against {account.code} ·{" "}
                      {account.name}.
                    </p>
                  </div>
                  {canWrite && (
                    <Link href="/inventory/adjustments/new?kind=opening" className={btn.primary}>
                      Enter opening stock
                    </Link>
                  )}
                </div>
              </Card>
            )}

            {!started && (
              <Card>
                <EmptyState title="Nothing brought over yet">
                  Date everything on the day your books start here (or the day before), in a period that is open.
                </EmptyState>
              </Card>
            )}
            <p className="max-w-3xl text-sm text-neutral-500">
              Opening invoices, bills and credit carry no tax and don&apos;t appear on the tax report: their tax was reported
              in the old system. A mistake is fixed by voiding the document or the opening entry and entering it again.
            </p>
          </>
        )}
      </div>
    </>
  );
}
