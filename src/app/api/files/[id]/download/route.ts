import { apiError, asApiMember, parseId } from "@/lib/api";
import { getDownloadUrl } from "@/lib/files";

/**
 * GET /api/files/:id/download: sends the browser to a 5-minute download link.
 * ?view=1 makes it a link that shows the file in the page (the Documents viewer) instead of saving it.
 */
export async function GET(request: Request, ctx: RouteContext<"/api/files/[id]/download">) {
  try {
    const fileId = parseId((await ctx.params).id);
    const view = new URL(request.url).searchParams.get("view") === "1";
    const url = await asApiMember(({ db, companyId }) => getDownloadUrl(db, companyId, fileId, { view }), null);
    return Response.redirect(url, 302);
  } catch (err) {
    return apiError(err);
  }
}
