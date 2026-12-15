import { apiError, asApiMember, parseId } from "@/lib/api";
import { getDownloadUrl } from "@/lib/files";

/** GET /api/files/:id/download: sends the browser to a 5-minute download link. */
export async function GET(_request: Request, ctx: RouteContext<"/api/files/[id]/download">) {
  try {
    const fileId = parseId((await ctx.params).id);
    const url = await asApiMember(({ db, companyId }) => getDownloadUrl(db, companyId, fileId), null);
    return Response.redirect(url, 302);
  } catch (err) {
    return apiError(err);
  }
}
