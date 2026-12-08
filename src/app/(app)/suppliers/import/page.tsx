import { ledgerContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import suppliers" };

export default async function ImportSuppliersPage() {
  const { multiCurrency, inventory } = await ledgerContext();
  return (
    <>
      <PageHeader back={{ href: "/suppliers", label: "Suppliers" }} title="Import suppliers" subtitle="A CSV file with one supplier per row, for example a list exported from your old system." />
      <RecordImportForm kind="suppliers" has={{ multiCurrency, inventory }} />
    </>
  );
}
