import { ledgerContext } from "@/lib/context";
import { listAccounts } from "@/lib/ledger";
import { formatInvoiceNumber, getInvoiceSettings } from "@/lib/invoicing";
import { PageHeader, ViewOnly } from "@/components/ui";
import { SettingsForm } from "./settings-form";

export const metadata = { title: "Invoice settings" };

export default async function InvoiceSettingsPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const [settings, accounts] = await Promise.all([
    getInvoiceSettings(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  const option = ({ id, code, name }: { id: number; code: string; name: string }) => ({ id, code, name });
  return (
    <>
      <PageHeader
        back={{ href: "/invoices", label: "Invoices" }}
        title="Invoice settings"
        subtitle={`Where issued invoices post. The next invoice will be ${formatInvoiceNumber(settings.nextInvoiceNumber)}.`}
      />
      <ViewOnly when={!canWrite}>
        <SettingsForm
          receivable={settings.receivableAccountId}
          salesTax={settings.salesTaxAccountId}
          deposit={settings.defaultDepositAccountId}
          assets={accounts.filter((a) => a.type === "asset").map(option)}
          depositAccounts={accounts
            .filter((a) => a.type === "asset" && !a.isControl && a.id !== settings.receivableAccountId)
            .map(option)}
          liabilities={accounts.filter((a) => a.type === "liability").map(option)}
        />
      </ViewOnly>
    </>
  );
}
