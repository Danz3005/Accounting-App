import "server-only";
import { LedgerError } from "@/lib/ledger/errors";
import type { Executor } from "@/db";
import { renderDocumentPdf, type PdfDocumentData } from "./pdf";

/** A PDF answered inline, never cached. The name is reduced to letters, digits and dashes. */
export function pdfFile(pdf: Buffer, name: string): Response {
  const filename = `${name.replace(/[^A-Za-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "document"}.pdf`;
  return new Response(new Uint8Array(pdf), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}

/**
 * Answers a PDF download for an invoice or credit note page. The caller has
 * checked the session and membership (ledgerContext); unknown ids are 404.
 */
export async function pdfResponse(
  db: Executor,
  companyId: number,
  rawId: string,
  load: (db: Executor, companyId: number, id: number) => Promise<PdfDocumentData>,
): Promise<Response> {
  const id = Number(rawId);
  if (!Number.isSafeInteger(id) || id <= 0) return new Response("Not found", { status: 404 });
  let data: PdfDocumentData;
  try {
    data = await load(db, companyId, id);
  } catch (err) {
    if (err instanceof LedgerError && err.code === "NOT_FOUND") return new Response("Not found", { status: 404 });
    throw err;
  }
  return pdfFile(await renderDocumentPdf(data), data.number);
}
