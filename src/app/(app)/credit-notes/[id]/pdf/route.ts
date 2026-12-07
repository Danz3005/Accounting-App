import { ledgerContext } from "@/lib/context";
import { creditNotePdfData } from "@/lib/invoicing";
import { pdfResponse } from "@/lib/invoicing/pdf-response";

/** The credit note as a PDF. Access is checked like any page. */
export async function GET(_: Request, ctx: RouteContext<"/credit-notes/[id]/pdf">) {
  const { db, companyId } = await ledgerContext();
  return pdfResponse(db, companyId, (await ctx.params).id, creditNotePdfData);
}
