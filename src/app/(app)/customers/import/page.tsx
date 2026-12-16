import { PageHeader } from "@/components/ui";
import { importCustomersView } from "./content";

export const metadata = { title: "Import customers" };

/** Import customers: a pop-up over the customer list when opened from it, otherwise this page. */
export default async function ImportCustomersPage() {
  const { subtitle, form } = await importCustomersView();
  return (
    <>
      <PageHeader back={{ href: "/customers", label: "Customers" }} title="Import customers" subtitle={subtitle} />
      {form}
    </>
  );
}
