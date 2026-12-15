import { FILE_ENTITY_TYPES, type FileEntityType } from "@/db/schema";
import { apiError, asApiMember, parseId } from "@/lib/api";
import { listFiles, saveFileRecord } from "@/lib/files";
import { LedgerError } from "@/lib/ledger/errors";

/** POST /api/files: start an upload. Answers the new file's id and a 5-minute upload link. */
export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw new LedgerError("VALIDATION", "Send the file's details as a JSON object.");
    }
    const saved = await asApiMember(({ db, companyId }) =>
      saveFileRecord(db, companyId, {
        entityType: body.entityType,
        entityId: body.entityId,
        fileName: body.fileName,
        fileSize: body.fileSize,
        mimeType: body.mimeType,
      }),
    );
    return Response.json(saved, { status: 201 });
  } catch (err) {
    return apiError(err);
  }
}

/** GET /api/files?entityType=invoice&entityId=12: the uploaded files on one record. */
export async function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const entityType = params.get("entityType") as FileEntityType;
    if (!FILE_ENTITY_TYPES.includes(entityType)) {
      throw new LedgerError("VALIDATION", "Choose what the files are attached to.");
    }
    const entityId = parseId(params.get("entityId"));
    const rows = await asApiMember(({ db, companyId }) => listFiles(db, companyId, entityType, entityId), null);
    return Response.json(rows);
  } catch (err) {
    return apiError(err);
  }
}
