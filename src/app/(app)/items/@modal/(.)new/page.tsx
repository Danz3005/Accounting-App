import { RouteModal } from "@/components/route-modal";
import Page from "../../new/page";

export const metadata = { title: "New item" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewItemModal() {
  return (
    <RouteModal title="New item">
      <Page />
    </RouteModal>
  );
}
