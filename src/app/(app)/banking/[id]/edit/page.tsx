import { bankingWriteContext } from "@/lib/context";
import { getBankAccount } from "@/lib/banking";
import { orNotFound, parseId } from "@/lib/load";
import { updateBankAccountAction } from "@/app/actions/banking";
import { PageHeader } from "@/components/ui";
import { BankAccountForm } from "../../bank-account-form";

export const metadata = { title: "Edit bank account" };

export default async function EditBankAccountPage({ params }: PageProps<"/banking/[id]/edit">) {
  const { db, companyId, company, foreignCurrencies } = await bankingWriteContext();
  const id = parseId((await params).id);
  const bank = await orNotFound(getBankAccount(db, companyId, id));
  return (
    <>
      <PageHeader back={{ href: `/banking/${id}`, label: bank.name }} title="Edit bank account" />
      <BankAccountForm
        action={updateBankAccountAction.bind(null, id)}
        fixedAccount={`${bank.code} · ${bank.name}`}
        values={{ kind: bank.kind, bankName: bank.bankName ?? "", numberTail: bank.numberTail ?? "" }}
        submitLabel="Save"
        currencies={{
          base: company.baseCurrency,
          foreign: foreignCurrencies,
          locked: "Fixed: statements and reconciliations of this account are in this currency.",
        }}
        currency={bank.currency}
      />
    </>
  );
}
