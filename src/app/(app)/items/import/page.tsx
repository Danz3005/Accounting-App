import { catalogWriteContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import products & services" };

export default async function ImportItemsPage() {
  const { multiCurrency, inventory } = await catalogWriteContext();
  return (
    <>
      <PageHeader back={{ href: "/items", label: "Products & Services" }} title="Import products & services" subtitle="A CSV file with one product or service per row. Stock quantities are not imported: enter them as opening stock." />
      <RecordImportForm kind="items" has={{ multiCurrency, inventory }} />
    </>
  );
}
