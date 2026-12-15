import { writeContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import bills" };

export default async function ImportBillsPage() {
  const { multiCurrency, inventory } = await writeContext();
  return (
    <>
      <PageHeader
        back={{ href: "/bills", label: "Bills" }}
        title="Import bills"
        subtitle="A CSV file with one bill line per row. Every bill is saved as a draft for you to check and post; suppliers must be here already. Export lines on the Bills page writes this format."
      />
      <RecordImportForm kind="bills" has={{ multiCurrency, inventory }} />
    </>
  );
}
