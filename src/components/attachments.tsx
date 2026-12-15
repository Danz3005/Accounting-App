import type { Executor } from "@/db";
import type { FileEntityType } from "@/db/schema";
import { attachmentsFor } from "@/lib/files";
import { fileStorageAvailable } from "@/lib/files/config";
import { AttachmentsPanel } from "./attachments-panel";

/**
 * The Attachments card on a record's page: its files, and for roles that can
 * change the books an upload button and (until the record is posted or
 * issued) a remove button. Uploads go through /api/files, which re-checks
 * everything; this only decides what to show.
 */
export async function Attachments({
  db,
  companyId,
  entityType,
  entityId,
  canWrite,
  className = "",
}: {
  db: Executor;
  companyId: number;
  entityType: FileEntityType;
  entityId: number;
  canWrite: boolean;
  className?: string;
}) {
  const data = await attachmentsFor(db, companyId, entityType, entityId);
  if (!data) return null;
  return (
    <AttachmentsPanel
      entityType={entityType}
      entityId={entityId}
      files={data.files.map((f) => ({
        id: f.id,
        fileName: f.fileName,
        fileSize: f.fileSize,
        mimeType: f.mimeType,
        uploadedAt: f.createdAt.toISOString(),
        uploadedByName: f.uploadedByName,
      }))}
      locked={data.locked}
      readOnly={!canWrite}
      available={fileStorageAvailable()}
      className={className}
    />
  );
}
