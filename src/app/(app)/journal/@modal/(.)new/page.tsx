import { RouteModal } from "@/components/route-modal";
import Page from "../../new/form-page";

export const metadata = { title: "New journal entry" };

/** Opened from the list: the same page in a pop-up over it (its PageHeader hides itself there). */
export default async function NewJournalEntryModal() {
  return (
    <RouteModal title="New journal entry" size="lg">
      <Page />
    </RouteModal>
  );
}
