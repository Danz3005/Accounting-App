import { RouteModal } from "@/components/route-modal";
import { importCustomersView } from "../../import/content";

export const metadata = { title: "Import customers" };

/** Import opened from the customer list: the same form, in a pop-up over the list. */
export default async function ImportCustomersModal() {
  const { subtitle, form } = await importCustomersView();
  return (
    <RouteModal title="Import customers" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
