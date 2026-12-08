import { can } from "@/lib/auth/permissions";
import { ledgerContext } from "@/lib/context";
import { buildExport, ExportNotFound } from "@/lib/exports";
import { LedgerError } from "@/lib/ledger/errors";

/**
 * CSV downloads: /export/<report>?<the page's filters>. The session and
 * company membership are checked like any page; owner-only exports and
 * those of switched-off modules answer 404.
 */
export async function GET(request: Request, ctx: RouteContext<"/export/[report]">) {
  const { db, companyId, company, role, inventory } = await ledgerContext();
  const { report } = await ctx.params;
  try {
    const file = await buildExport(report, {
      db,
      companyId,
      companyName: company.name,
      canViewAudit: can(role, "audit.view"),
      inventory,
      params: new URL(request.url).searchParams,
    });
    return new Response(file.csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${file.filename}"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    if (err instanceof ExportNotFound) return new Response("Not found", { status: 404 });
    if (err instanceof LedgerError && (err.code === "VALIDATION" || err.code === "NOT_FOUND")) {
      return new Response(err.message, { status: err.code === "NOT_FOUND" ? 404 : 400 });
    }
    throw err;
  }
}
