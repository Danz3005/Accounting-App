import { PageHeader } from "@/components/ui";
import { invoiceSettingsView } from "./content";

export const metadata = { title: "Invoice settings" };

export default async function InvoiceSettingsPage() {
  const { subtitle, form } = await invoiceSettingsView();
  return (
    <>
      <PageHeader back={{ href: "/invoices", label: "Invoices" }} title="Invoice settings" subtitle={subtitle} />
      {form}
    </>
  );
}
