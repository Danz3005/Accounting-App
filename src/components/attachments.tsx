import type { Executor } from "@/db";
import type { FileEntityType } from "@/db/schema";
import { attachmentsFor, fileStorageReady } from "@/lib/attachments";
import { AttachmentList } from "./attachment-list";

/**
 * The Attachments card on a record's page: the files on it (download by
 * name), and for people who can change the books an Attach file button, drag
 * and drop, and Remove while the record is still a draft (or is a contact).
 * Viewers see the files only, and nothing at all when there are none
 * (unless showEmpty).
 *
 * lockedAs names the record once it is posted, issued or void ("posted
 * bill"): the API refuses to remove its files, so the card offers no Remove
 * and says why. Attaching more is still allowed.
 *
 * The Documents page has its own layout (upload box, list, viewer:
 * documents-workspace.tsx) on the same upload machinery (file-uploads.tsx).
 */
export async function Attachments({
  db,
  companyId,
  on,
  canWrite,
  lockedAs = null,
  title,
  className = "",
}: {
  db: Executor;
  companyId: number;
  on: { type: FileEntityType; id: number };
  canWrite: boolean;
  lockedAs?: string | null;
  title?: string;
  className?: string;
}) {
  const files = await attachmentsFor(db, companyId, on.type, on.id);
  if (!canWrite && files.length === 0) return null;
  return (
    <AttachmentList
      entityType={on.type}
      entityId={on.id}
      files={files}
      canWrite={canWrite}
      storageReady={fileStorageReady()}
      lockedAs={lockedAs}
      title={title}
      className={className}
    />
  );
}
