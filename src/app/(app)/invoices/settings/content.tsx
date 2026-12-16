import { ledgerContext } from "@/lib/context";
import { listAccounts } from "@/lib/ledger";
import { formatInvoiceNumber, getInvoiceSettings } from "@/lib/invoicing";
import { ViewOnly } from "@/components/ui";
import { SettingsForm } from "./settings-form";

/** Invoice settings: the subtitle line and the form, shared by the full page and the pop-up. */
export async function invoiceSettingsView() {
  const { db, companyId, canWrite } = await ledgerContext();
  const [settings, accounts] = await Promise.all([
    getInvoiceSettings(db, companyId),
    listAccounts(db, companyId, { activeOnly: true, postableOnly: true }),
  ]);
  const option = ({ id, code, name }: { id: number; code: string; name: string }) => ({ id, code, name });
  return {
    subtitle: `Where issued invoices post. The next invoice will be ${formatInvoiceNumber(settings.nextInvoiceNumber)}.`,
    form: (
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
    ),
  };
}
