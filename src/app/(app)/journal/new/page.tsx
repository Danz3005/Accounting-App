import { ledgerContext } from "@/lib/context";
import { listAccounts } from "@/lib/ledger";
import { todayIso } from "@/lib/dates";
import { JournalEntryForm } from "@/components/journal-entry-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New journal entry" };

export default async function NewEntryPage() {
  const { db, companyId } = await ledgerContext();
  const accounts = await listAccounts(db, companyId, { activeOnly: true, postableOnly: true });
  return (
    <>
      <PageHeader
        back={{ href: "/journal", label: "Journal" }}
        title="New journal entry"
        subtitle="Save as a draft to finish later, or post it to the ledger once debits equal credits."
      />
      <JournalEntryForm
        accounts={accounts.map(({ id, code, name, type }) => ({ id, code, name, type }))}
        defaultDate={todayIso()}
      />
    </>
  );
}
