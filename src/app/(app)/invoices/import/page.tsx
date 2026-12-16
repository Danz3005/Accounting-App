import { PageHeader } from "@/components/ui";
import { importInvoicesView } from "./content";

export const metadata = { title: "Import invoices" };

/** Import invoices: a pop-up over the invoice list when opened from it, otherwise this page. */
export default async function ImportInvoicesPage() {
  const { subtitle, form } = await importInvoicesView();
  return (
    <>
      <PageHeader back={{ href: "/invoices", label: "Invoices" }} title="Import invoices" subtitle={subtitle} />
      {form}
    </>
  );
}
