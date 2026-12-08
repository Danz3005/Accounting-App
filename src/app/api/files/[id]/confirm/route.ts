//The Waiter

import { ledgerContext } from "@/lib/context";
import { confirmUpload } from "@/lib/files";
import { LedgerError } from "@/lib/ledger/errors";

export async function POST(_request: Request, ctx: RouteContext<"/api/files/[id]/confirm">) {
  const { db, companyId } = await ledgerContext();
  const { id } = await ctx.params;

  const fileId = Number(id);
  if (!Number.isInteger(fileId) || fileId <= 0) {
    return Response.json({ error: "File not found." }, { status: 404 });
  }

  try {
    const file = await confirmUpload(db, companyId, fileId);
    return Response.json(file);
  } catch (err) {
    if (err instanceof LedgerError) {
      const status = err.code === "NOT_FOUND" ? 404 : 400;
      return Response.json({ error: err.message }, { status });
    }
    throw err;
  }
}