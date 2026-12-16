import { PageHeader } from "@/components/ui";
import { importBillsView } from "./content";

export const metadata = { title: "Import bills" };

/** Import bills: a pop-up over the bill list when opened from it, otherwise this page. */
export default async function ImportBillsPage() {
  const { subtitle, form } = await importBillsView();
  return (
    <>
      <PageHeader back={{ href: "/bills", label: "Bills" }} title="Import bills" subtitle={subtitle} />
      {form}
    </>
  );
}
