import { writeContext } from "@/lib/context";
import { PageHeader } from "@/components/ui";
import { RecordImportForm } from "@/components/record-import-form";

export const metadata = { title: "Import chart of accounts" };

export default async function ImportAccountsPage() {
  const { multiCurrency, inventory } = await writeContext();
  return (
    <>
      <PageHeader
        back={{ href: "/accounts", label: "Chart of accounts" }}
        title="Import chart of accounts"
        subtitle="A CSV file with one account per row, for example the chart exported from your old system. Accounts are added to the ones already here; balances come in afterwards, under Opening balances."
      />
      <RecordImportForm kind="accounts" has={{ multiCurrency, inventory }} />
    </>
  );
}
