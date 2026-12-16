import { RouteModal } from "@/components/route-modal";
import { importJournalView } from "../../import/content";

export const metadata = { title: "Import journal entries" };

/** Import opened from the journal: the same form, in a pop-up over the list. */
export default async function ImportJournalModal() {
  const { subtitle, form } = await importJournalView();
  return (
    <RouteModal title="Import journal entries" description={subtitle} size="lg">
      {form}
    </RouteModal>
  );
}
