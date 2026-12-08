import Link from "next/link";
import { bankingWriteContext } from "@/lib/context";
import { availableLedgerAccounts } from "@/lib/banking";
import { createBankAccountAction } from "@/app/actions/banking";
import { btn, Card, EmptyState, PageHeader } from "@/components/ui";
import { BankAccountForm } from "../bank-account-form";

export const metadata = { title: "Add bank account" };

export default async function NewBankAccountPage() {
  const { db, companyId, company, foreignCurrencies } = await bankingWriteContext();
  const accounts = await availableLedgerAccounts(db, companyId);
  return (
    <>
      <PageHeader
        back={{ href: "/banking", label: "Bank accounts" }}
        title="Add bank account"
        subtitle="Marks a ledger account as cash or a bank account, so it can be reconciled."
      />
      {accounts.length === 0 ? (
        <Card>
          <EmptyState title="Every suitable account is already a bank account">
            <p>Create an asset account for the new bank account first.</p>
            <Link href="/accounts/new" className={`${btn.secondary} mt-4`}>
              New account
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <BankAccountForm
          action={createBankAccountAction}
          accounts={accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, hasEntries: Boolean(a.hasEntries) }))}
          submitLabel="Add bank account"
          currencies={{ base: company.baseCurrency, foreign: foreignCurrencies }}
        />
      )}
    </>
  );
}
