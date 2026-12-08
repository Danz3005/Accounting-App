import { ledgerContext } from "@/lib/context";
import { getDownloadUrl } from "@/lib/files";
import { LedgerError } from "@/lib/ledger/errors";

export async function GET(_request: Request, ctx: RouteContext<"/api/files/[id]/download">) {
  const { db, companyId } = await ledgerContext();
  const { id } = await ctx.params;

  const fileId = Number(id);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    return Response.json({ error: "File not found." }, { status: 404 });
  }

  try {
    const url = await getDownloadUrl(db, companyId, fileId);
    return Response.redirect(url, 302);
  } catch (err) {
    if (err instanceof LedgerError) {
      return Response.json({ error: err.message }, { status: 404 });
    }
    throw err;
  }
}