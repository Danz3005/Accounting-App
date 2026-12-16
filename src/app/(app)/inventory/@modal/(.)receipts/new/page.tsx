import { RouteModal } from "@/components/route-modal";
import Page from "../../../receipts/new/page";

export const metadata = { title: "New stock receipt" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewStockReceiptModal(props: PageProps<"/inventory/receipts/new">) {
  return (
    <RouteModal title="New stock receipt" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
