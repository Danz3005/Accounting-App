import { RouteModal } from "@/components/route-modal";
import { invoiceSettingsView } from "../../settings/content";

export const metadata = { title: "Invoice settings" };

/** Invoice settings opened from the gear on the invoice list: the same form, in a pop-up. */
export default async function InvoiceSettingsModal() {
  const { subtitle, form } = await invoiceSettingsView();
  return (
    <RouteModal title="Invoice settings" description={subtitle}>
      {form}
    </RouteModal>
  );
}
