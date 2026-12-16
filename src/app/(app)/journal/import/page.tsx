import { PageHeader } from "@/components/ui";
import { importJournalView } from "./content";

export const metadata = { title: "Import journal entries" };

/** Import journal entries: a pop-up over the journal when opened from it, otherwise this page. */
export default async function ImportJournalPage() {
  const { subtitle, form } = await importJournalView();
  return (
    <>
      <PageHeader back={{ href: "/journal", label: "Journal" }} title="Import journal entries" subtitle={subtitle} />
      {form}
    </>
  );
}
