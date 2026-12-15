import { apiError, asApiMember, parseId } from "@/lib/api";
import { removeFile } from "@/lib/files";

/** DELETE /api/files/:id: remove a file. Refused (409) once its record is posted or issued. */
export async function DELETE(_request: Request, ctx: RouteContext<"/api/files/[id]">) {
  try {
    const fileId = parseId((await ctx.params).id);
    await asApiMember(({ db, companyId }) => removeFile(db, companyId, fileId));
    return Response.json({ removed: fileId });
  } catch (err) {
    return apiError(err);
  }
}
