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
        subtitle="A CSV file with one invoice line per row. Every invoice is saved as a draft for you to check and issue; customers and items must be here already."
      />
      <RecordImportForm kind="invoices" has={{ multiCurrency, inventory }} />
    </>
  );
}
