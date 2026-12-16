import { PageHeader } from "@/components/ui";
import { attachmentsFor, fileStorageReady } from "@/lib/attachments";
import { ledgerContext } from "@/lib/context";
import { DocumentsWorkspace } from "./documents-workspace";

export const metadata = { title: "Documents" };

/**
 * The company's own documents: past invoices, receipts, statements and other papers kept with the books.
 * An upload box on top, then the list and a viewer (PDF, CSV, PNG, JPEG) side by side.
 */
export default async function DocumentsPage() {
  const { db, companyId, canWrite } = await ledgerContext();
  const files = await attachmentsFor(db, companyId, "company", companyId);
  return (
    <>
      <PageHeader
        title="Documents"
        subtitle="Past invoices, receipts, statements and other papers kept with the books. Uploading posts nothing."
      />
      <DocumentsWorkspace companyId={companyId} files={files} canWrite={canWrite} storageReady={fileStorageReady()} />
    </>
  );
}
