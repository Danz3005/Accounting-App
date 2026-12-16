import { RouteModal } from "@/components/route-modal";
import { importBillsView } from "../../import/content";

export const metadata = { title: "Import bills" };

/** "Import CSV" opened from the bill list: the same form, in a pop-up over the list. */
export default async function ImportBillsModal() {
  const { subtitle, form } = await importBillsView();
  return (
    <RouteModal title="Import bills" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
