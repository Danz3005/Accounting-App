import { CATALOG_ENABLED } from "@/lib/catalog/enabled";
import { writeContext } from "@/lib/context";
import { RecordImportForm } from "@/components/record-import-form";

/** Import invoices: the subtitle line and the form, shared by the full page and the pop-up. */
export async function importInvoicesView() {
  const { multiCurrency, inventory } = await writeContext();
  return {
    subtitle:
      `A CSV file with one invoice line per row. Every invoice is saved as a draft for you to check and issue; ${CATALOG_ENABLED ? "customers and items" : "customers"} must be here already.`,
    form: <RecordImportForm kind="invoices" has={{ multiCurrency, inventory }} />,
  };
}
