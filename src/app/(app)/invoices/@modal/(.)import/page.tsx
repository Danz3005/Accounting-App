import { RouteModal } from "@/components/route-modal";
import { importInvoicesView } from "../../import/content";

export const metadata = { title: "Import invoices" };

/** Import opened from the invoice list: the same form, in a pop-up over the list. */
export default async function ImportInvoicesModal() {
  const { subtitle, form } = await importInvoicesView();
  return (
    <RouteModal title="Import invoices" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
