import { notFound } from "next/navigation";
import { bankingWriteContext } from "@/lib/context";
import { getBankAccount, MAX_BANK_MONEY_LINES, quickEntryAccounts } from "@/lib/banking";
import { todayIso } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { PageHeader } from "@/components/ui";
import { MoneyForm } from "../money-form";

export const metadata = { title: "Spend money" };

export default async function SpendMoneyPage({ params }: PageProps<"/banking/[id]/spend">) {
  const { db, companyId, company } = await bankingWriteContext();
  const id = parseId((await params).id);
  const bank = await orNotFound(getBankAccount(db, companyId, id));
  if (!bank.isActive) notFound();
  const accounts = await quickEntryAccounts(db, companyId, bank);
  return (
    <>
      <PageHeader
        back={{ href: `/banking/${id}`, label: bank.name }}
        title="Spend money"
        subtitle={`Money paid out of ${bank.code} ${bank.name} with no bill behind it: a cash purchase, a bank fee, drawings.`}
      />
      <MoneyForm
        bankAccountId={id}
        direction="out"
        accounts={accounts}
        currency={bank.currency}
        baseCurrency={company.baseCurrency}
        defaultDate={todayIso()}
        maxLines={MAX_BANK_MONEY_LINES}
      />
    </>
  );
}
