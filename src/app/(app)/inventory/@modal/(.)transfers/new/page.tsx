import { RouteModal } from "@/components/route-modal";
import Page from "../../../transfers/new/page";

export const metadata = { title: "New stock transfer" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewStockTransferModal() {
  return (
    <RouteModal title="New stock transfer" size="lg">
      <Page />
    </RouteModal>
  );
}
