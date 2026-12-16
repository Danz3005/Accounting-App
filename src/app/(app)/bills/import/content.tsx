import { writeContext } from "@/lib/context";
import { RecordImportForm } from "@/components/record-import-form";

/** Import bills: the subtitle line and the form, shared by the full page and the pop-up. */
export async function importBillsView() {
  const { multiCurrency, inventory } = await writeContext();
  return {
    subtitle:
      "A CSV file with one bill line per row. Every bill is saved as a draft for you to check and post; suppliers must be here already.",
    form: <RecordImportForm kind="bills" has={{ multiCurrency, inventory }} />,
  };
}
