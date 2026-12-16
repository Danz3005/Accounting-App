import { writeContext } from "@/lib/context";
import { RecordImportForm } from "@/components/record-import-form";

/** Import journal entries: the subtitle line and the form, shared by the full page and the pop-up. */
export async function importJournalView() {
  const { multiCurrency, inventory } = await writeContext();
  return {
    subtitle:
      "A CSV file with one debit or credit per row. Every entry is saved as a draft for you to check and post, and must balance.",
    form: <RecordImportForm kind="journal" has={{ multiCurrency, inventory }} />,
  };
}
