import { ledgerContext } from "@/lib/context";
import { invoicePdfData } from "@/lib/invoicing";
import { pdfResponse } from "@/lib/invoicing/pdf-response";

/** The invoice as a PDF. Access is checked like any page. */
export async function GET(_: Request, ctx: RouteContext<"/invoices/[id]/pdf">) {
  const { db, companyId } = await ledgerContext();
  return pdfResponse(db, companyId, (await ctx.params).id, invoicePdfData);
}
