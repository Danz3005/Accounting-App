import { ledgerContext } from "@/lib/context";
import { getInvoiceSettings } from "@/lib/invoicing";
import { listAccounts } from "@/lib/ledger";
import { formatBillNumber, getPurchaseSettings } from "@/lib/purchasing";
import { PageHeader, ViewOnly } from "@/components/ui";
import { BillSettingsForm } from "./settings-form";

export const metadata = { title: "Bill settings" };

export default async function BillSettingsPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const [settings, invoice, accounts] = await Promise.all([
    getPurchaseSettings(db, companyId),
    getInvoiceSettings(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  const option = ({ id, code, name }: { id: number; code: string; name: string }) => ({ id, code, name });
  const taxAccount = accounts.find((a) => a.id === settings.salesTaxAccountId);
  return (
    <>
      <PageHeader
        back={{ href: "/bills", label: "Bills" }}
        title="Bill settings"
        subtitle={`Where bills and supplier payments post. The next bill will be ${formatBillNumber(settings.nextBillNumber)}.`}
      />
      <ViewOnly when={!canWrite}>
        <BillSettingsForm
          payable={settings.payableAccountId}
          paymentAccount={settings.defaultPaymentAccountId}
          liabilities={accounts
            .filter((a) => a.type === "liability" && !a.isControl && a.id !== settings.salesTaxAccountId)
            .map(option)}
          paymentAccounts={accounts
            .filter((a) => a.type === "asset" && !a.isControl && a.id !== invoice.receivableAccountId)
            .map(option)}
          taxAccount={taxAccount ? `${taxAccount.code} · ${taxAccount.name}` : null}
        />
      </ViewOnly>
    </>
  );
}
