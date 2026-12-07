import { redirect } from "next/navigation";
import { ledgerContext } from "@/lib/context";
import { fxFormData } from "@/lib/currency/form-data";
import { getEntry, listAccounts } from "@/lib/ledger";
import { orNotFound, parseId } from "@/lib/load";
import { todayIso } from "@/lib/dates";
import { JournalEntryForm } from "@/components/journal-entry-form";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Edit draft" };

export default async function EditEntryPage({ params }: PageProps<"/journal/[id]/edit">) {
  const ctx = await ledgerContext();
  const { db, companyId } = ctx;
  const id = parseId((await params).id);
  const entry = await orNotFound(getEntry(db, companyId, id));
  // Posted entries are immutable: there is nothing to edit.
  if (entry.status !== "draft") redirect(`/journal/${id}`);
  const accounts = await listAccounts(db, companyId, { activeOnly: true, postableOnly: true });

  return (
    <>
      <PageHeader back={{ href: `/journal/${id}`, label: "Back to draft" }} title="Edit draft entry" />
      <JournalEntryForm
        entryId={id}
        accounts={accounts.map(({ id, code, name, type, currency }) => ({ id, code, name, type, currency }))}
        fx={await fxFormData(db, ctx)}
        defaultDate={todayIso()}
        initial={{
          date: entry.entryDate,
          description: entry.description,
          reference: entry.reference ?? "",
          lines: entry.lines.map((l) => ({
            accountId: l.accountId,
            debit: l.debit,
            credit: l.credit,
            memo: l.memo ?? "",
            foreignAmount: l.foreignAmount,
          })),
        }}
      />
    </>
  );
}
