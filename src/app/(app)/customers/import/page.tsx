import { ledgerContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import customers" };

export default async function ImportCustomersPage() {
  const { multiCurrency, inventory } = await ledgerContext();
  return (
    <>
      <PageHeader back={{ href: "/customers", label: "Customers" }} title="Import customers" subtitle="A CSV file with one customer per row, for example a list exported from your old system." />
      <RecordImportForm kind="customers" has={{ multiCurrency, inventory }} />
    </>
  );
}
