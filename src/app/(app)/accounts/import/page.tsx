import { PageHeader } from "@/components/ui";
import { importAccountsView } from "./content";

export const metadata = { title: "Import chart of accounts" };

/** Import chart of accounts: a pop-up over the chart of accounts when opened from it, otherwise this page. */
export default async function ImportAccountsPage() {
  const { subtitle, form } = await importAccountsView();
  return (
    <>
      <PageHeader back={{ href: "/accounts", label: "Chart of accounts" }} title="Import chart of accounts" subtitle={subtitle} />
      {form}
    </>
  );
}
