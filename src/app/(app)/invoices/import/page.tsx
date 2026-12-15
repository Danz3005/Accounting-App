import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { writeContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import invoices" };

export default async function ImportInvoicesPage() {
  const { multiCurrency, inventory } = await writeContext();
  return (
    <>
      <PageHeader
        back={{ href: "/invoices", label: "Invoices" }}
        title="Import invoices"
        subtitle={`A CSV file with one invoice line per row. Every invoice is saved as a draft for you to check and issue; ${CATALOG_ENABLED ? "customers and items" : "customers"} must be here already. Export lines on the Invoices page writes this format.`}
      />
      <RecordImportForm kind="invoices" has={{ multiCurrency, inventory }} />
    </>
  );
}
