import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New credit note" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewCreditNoteModal(props: PageProps<"/credit-notes/new">) {
  return (
    <RouteModal title="New credit note" size="lg">
      <Page {...props} />
    </RouteModal>
  );
}
