import { notFound } from "next/navigation";
import { bankingWriteContext } from "@/lib/context";
import { getBankAccount, MAX_BANK_MONEY_LINES, quickEntryAccounts } from "@/lib/banking";
import { todayIso } from "@/lib/dates";
import { orNotFound, parseId } from "@/lib/load";
import { PageHeader } from "@/components/ui";
import { MoneyForm } from "../money-form";

export const metadata = { title: "Receive money" };

export default async function ReceiveMoneyPage({ params }: PageProps<"/banking/[id]/receive">) {
  const { db, companyId, company } = await bankingWriteContext();
  const id = parseId((await params).id);
  const bank = await orNotFound(getBankAccount(db, companyId, id));
  if (!bank.isActive) notFound();
  const accounts = await quickEntryAccounts(db, companyId, bank);
  return (
    <>
      <PageHeader
        back={{ href: `/banking/${id}`, label: bank.name }}
        title="Receive money"
        subtitle={`Money paid into ${bank.code} ${bank.name} that is not a customer's payment: interest, a refund, money the owner puts in.`}
      />
      <MoneyForm
        bankAccountId={id}
        direction="in"
        accounts={accounts}
        currency={bank.currency}
        baseCurrency={company.baseCurrency}
        defaultDate={todayIso()}
        maxLines={MAX_BANK_MONEY_LINES}
      />
    </>
  );
}
