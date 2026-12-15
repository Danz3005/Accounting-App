import { writeContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import journal entries" };

export default async function ImportJournalPage() {
  const { multiCurrency, inventory } = await writeContext();
  return (
    <>
      <PageHeader
        back={{ href: "/journal", label: "Journal" }}
        title="Import journal entries"
        subtitle="A CSV file with one debit or credit per row. Every entry is saved as a draft for you to check and post, and must balance."
      />
      <RecordImportForm kind="journal" has={{ multiCurrency, inventory }} />
    </>
  );
}
