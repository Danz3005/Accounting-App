import { ledgerContext } from "@/lib/context";
import { todayIso } from "@/lib/dates";
import { customerStatement, statementPeriod } from "@/lib/invoicing";
import { pdfFile } from "@/lib/invoicing/pdf-response";
import { renderStatementPdf, statementPdfName } from "@/lib/invoicing/statement-pdf";
import { LedgerError } from "@/lib/ledger/errors";

/** A customer's statement as a PDF, for the period in the query. Access is checked like any page. */
export async function GET(request: Request, ctx: RouteContext<"/customers/[id]/statement/pdf">) {
  const { db, companyId, company } = await ledgerContext();
  const id = Number((await ctx.params).id);
  if (!Number.isSafeInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  const params = new URL(request.url).searchParams;
  const period = statementPeriod({ from: params.get("from"), to: params.get("to") }, todayIso());
  try {
    const statement = await customerStatement(db, companyId, id, period);
    const pdf = await renderStatementPdf({
      company: { name: company.name },
      currency: statement.currency ?? company.baseCurrency,
      statement,
    });
    return pdfFile(pdf, statementPdfName(statement));
  } catch (err) {
    if (err instanceof LedgerError && err.code === "NOT_FOUND") return new Response("Not found", { status: 404 });
    if (err instanceof LedgerError && err.code === "VALIDATION") return new Response(err.message, { status: 400 });
    throw err;
  }
}
