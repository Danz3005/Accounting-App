import { RouteModal } from "@/components/route-modal";
import { importSuppliersView } from "../../import/content";

export const metadata = { title: "Import suppliers" };

/** "Import CSV" opened from the supplier list: the same form, in a pop-up over the list. */
export default async function ImportSuppliersModal() {
  const { subtitle, form } = await importSuppliersView();
  return (
    <RouteModal title="Import suppliers" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
