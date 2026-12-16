import { writeContext } from "@/lib/context";
import { RecordImportForm } from "@/components/record-import-form";

/** Import chart of accounts: the subtitle line and the form, shared by the full page and the pop-up. */
export async function importAccountsView() {
  const { multiCurrency, inventory } = await writeContext();
  return {
    subtitle:
      "A CSV file with one account per row, for example the chart exported from your old system. Accounts are added to the ones already here; balances come in afterwards, under Opening balances.",
    form: <RecordImportForm kind="accounts" has={{ multiCurrency, inventory }} />,
  };
}
