import { ledgerContext } from "@/lib/context";
import { Attachments } from "@/components/attachments";
import { PageHeader } from "@/components/ui";

export const metadata = { title: "Documents" };

/** The company's own documents: past invoices, receipts and other papers kept with the books. */
export default async function DocumentsPage() {
  const { db, companyId, company, canWrite } = await ledgerContext();
  return (
    <>
      <PageHeader
        title="Documents"
        subtitle={`${company.name} · past invoices, receipts, statements and other papers kept with the books. Uploading posts nothing.`}
      />
      <Attachments
        db={db}
        companyId={companyId}
        entityType="company"
        entityId={companyId}
        canWrite={canWrite}
        title="Files"
        emptyText="No documents uploaded yet."
        searchable
      />
    </>
  );
}
