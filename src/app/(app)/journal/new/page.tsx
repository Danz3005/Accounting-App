import { ledgerContext } from "@/lib/context";
import { fxFormData } from "@/lib/currency/form-data";
import { listAccounts } from "@/lib/ledger";
import { todayIso } from "@/lib/dates";
import { JournalEntryForm } from "@/components/journal-entry-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "New journal entry" };

export default async function NewEntryPage() {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const accounts = await listAccounts(db, companyId, { activeOnly: true, postableOnly: true });
  return (
    <>
      <PageHeader
        back={{ href: "/journal", label: "Journal" }}
        title="New journal entry"
        subtitle="Save as a draft to finish later, or post it to the ledger once debits equal credits."
      />
      <JournalEntryForm
        accounts={accounts.map(({ id, code, name, type, currency }) => ({ id, code, name, type, currency }))}
        fx={await fxFormData(db, ctx)}
        defaultDate={todayIso()}
      />
    </>
  );
}
