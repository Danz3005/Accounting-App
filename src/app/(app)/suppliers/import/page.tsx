import { PageHeader } from "@/components/ui";
import { importSuppliersView } from "./content";

export const metadata = { title: "Import suppliers" };

/** Import suppliers: a pop-up over the supplier list when opened from it, otherwise this page. */
export default async function ImportSuppliersPage() {
  const { subtitle, form } = await importSuppliersView();
  return (
    <>
      <PageHeader back={{ href: "/suppliers", label: "Suppliers" }} title="Import suppliers" subtitle={subtitle} />
      {form}
    </>
  );
}
