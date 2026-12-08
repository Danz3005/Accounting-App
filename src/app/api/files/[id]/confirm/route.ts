import { apiError, asApiMember, parseId } from "@/lib/api";
import { confirmUpload } from "@/lib/files";

/** POST /api/files/:id/confirm: after the upload, check it arrived and mark the file ready. */
export async function POST(_request: Request, ctx: RouteContext<"/api/files/[id]/confirm">) {
  try {
    const fileId = parseId((await ctx.params).id);
    const file = await asApiMember(({ db, companyId }) => confirmUpload(db, companyId, fileId));
    return Response.json(file);
  } catch (err) {
    return apiError(err);
  }
}
