import { writeContext } from "@/lib/context";
import { RecordImportForm } from "@/components/record-import-form";

/** Import customers: the subtitle line and the form, shared by the full page and the pop-up. */
export async function importCustomersView() {
  const { multiCurrency, inventory } = await writeContext();
  return {
    subtitle:
      "A CSV file with one customer per row, for example a list exported from your old system.",
    form: <RecordImportForm kind="customers" has={{ multiCurrency, inventory }} />,
  };
}
