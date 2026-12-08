import Link from "next/link";
import { redirect } from "next/navigation";
import { bankingWriteContext } from "@/lib/context";
import { getBankAccount, lastReconciliation, listBankAccounts } from "@/lib/banking";
import { orNotFound, parseId } from "@/lib/load";
import { addDays, formatDate, lastDayOfMonth, todayIso } from "@/lib/dates";
import { inCurrency } from "@/lib/money";
import { btn, Card, EmptyState, PageHeader } from "@/components/ui";
import { StartForm } from "./start-form";

export const metadata = { title: "Reconcile" };

export default async function StartReconciliationPage({ params }: PageProps<"/banking/[id]/reconcile/new">) {
  const { db, companyId } = await bankingWriteContext();
  const id = parseId((await params).id);
  const bank = await orNotFound(getBankAccount(db, companyId, id));
  const [summaries, last] = await Promise.all([listBankAccounts(db, companyId), lastReconciliation(db, id)]);
  const open = summaries.find((s) => s.id === id)?.openReconciliationId;
  if (open) redirect(`/banking/${id}/reconcile/${open}`);

  // Statements usually run to a month end: the one after the last reconciliation, or the last one gone by.
  const today = todayIso();
  const [y, m] = (last ? addDays(last.statementDate, 1) : today).split("-").map(Number);
  const monthEnd = last ? lastDayOfMonth(y, m) : lastDayOfMonth(m === 1 ? y - 1 : y, m === 1 ? 12 : m - 1);
  const minDate = last ? addDays(last.statementDate, 1) : null;

  return (
    <>
      <PageHeader
        back={{ href: `/banking/${id}`, label: bank.name }}
        title="Reconcile"
        subtitle={
          last
            ? `${bank.code} ${bank.name} · last reconciled to ${formatDate(last.statementDate)} at ${inCurrency(last.closingBalance, bank.currency)}`
            : `${bank.code} ${bank.name} · first reconciliation, starting from zero`
        }
      />
      {!bank.isActive ? (
        <Card>
          <EmptyState title="This bank account is inactive">
            <Link href={`/banking/${id}`} className={btn.secondary}>
              Back to the account
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <>
          <StartForm bankAccountId={id} defaultDate={monthEnd} minDate={minDate} />
          <p className="mt-4 max-w-2xl text-sm text-slate-500">
            {last
              ? `The opening balance is ${inCurrency(last.closingBalance, bank.currency)}, the closing balance of the last reconciliation.`
              : "The first reconciliation opens at zero, so every entry on the account up to the statement date is listed. If the account already had money in it, that opening entry is ticked like any other."}{" "}
            You then tick the entries the statement shows until the difference is zero. Nothing is posted.
            {bank.currency && ` Enter the statement's balance in ${bank.currency}: this account is reconciled in its own currency.`}
          </p>
        </>
      )}
    </>
  );
}
