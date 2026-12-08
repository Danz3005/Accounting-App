import { bankingWriteContext } from "@/lib/context";
import { getBankAccount } from "@/lib/banking";
import { orNotFound, parseId } from "@/lib/load";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { ImportForm } from "./import-form";

export const metadata = { title: "Import statement" };

export default async function ImportStatementPage({ params }: PageProps<"/banking/[id]/import">) {
  const { db, company, companyId } = await bankingWriteContext();
  const id = parseId((await params).id);
  const bank = await orNotFound(getBankAccount(db, companyId, id));
  return (
    <>
      <PageHeader
        back={{ href: `/banking/${id}`, label: bank.name }}
        title="Import statement"
        subtitle={`${bank.code} ${bank.name} · a CSV, OFX, QFX or QIF file from your bank${bank.currency ? `, with amounts in ${bank.currency}` : ""}`}
      />
      {bank.isActive ? (
        <ImportForm
          bankAccountId={id}
          savedMapping={bank.csvMapping}
          accountCurrency={bank.currency ?? company.baseCurrency}
          numberTail={bank.numberTail}
        />
      ) : (
        <Card>
          <EmptyState title="This bank account is inactive">Reactivate it to import statements.</EmptyState>
        </Card>
      )}
    </>
  );
}
