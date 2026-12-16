import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New asset" };

/** Opened from the register: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewAssetModal() {
  return (
    <RouteModal title="New asset">
      <Page />
    </RouteModal>
  );
}
