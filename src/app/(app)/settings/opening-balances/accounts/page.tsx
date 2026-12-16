import Link from "next/link";
import { writeContext } from "@/lib/context";
import { getOpeningAccount, openingAccounts, suggestedOpeningDate } from "@/lib/opening";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { BalancesForm } from "./balances-form";

export const metadata = { title: "Opening account balances" };

export default async function OpeningAccountBalancesPage() {
  const { db, company, companyId } = await writeContext();
  const [account, accounts, date] = await Promise.all([
    getOpeningAccount(db, companyId),
    openingAccounts(db, companyId),
    suggestedOpeningDate(db, companyId),
  ]);

  return (
    <>
      <PageHeader
        back={{ href: "/settings/opening-balances", label: "Opening balances" }}
        title="Account balances"
        subtitle="Type each account's balance from your old system's closing trial balance, as a debit or a credit. They are posted as one journal entry."
      />
      {!account ? (
        <Card>
          <EmptyState title="Choose the opening balance account first">
            <Link href="/settings/opening-balances" className="font-medium text-navy-800 underline decoration-navy-200 hover:decoration-navy-800">
              Back to Opening balances
            </Link>
          </EmptyState>
        </Card>
      ) : (
        <BalancesForm
          accounts={accounts.rows}
          excluded={accounts.excluded}
          openingAccount={{ code: account.code, name: account.name }}
          defaultDate={date}
          base={company.baseCurrency}
        />
      )}
    </>
  );
}
