import PDFDocument from "pdfkit";
import { and, eq } from "drizzle-orm";
import type { Executor } from "@/db";
import { companies } from "@/db/schema";
import { formatDate } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { getCreditNote } from "./credit-notes";
import { getInvoice } from "./invoices";

// PDFs of invoices and credit notes (A4, the built-in Helvetica font).
// Built on the server for downloads and email attachments. The built-in
// fonts cover Western European text; other scripts would need an embedded
// font.

export interface PdfDocumentData {
  kind: "Invoice" | "Credit note";
  number: string;
  currency: string;
  company: { name: string };
  customer: { name: string; address: string | null; email: string | null; taxId: string | null };
  /** Label / value pairs shown top right (dates, reference, invoice credited). */
  facts: Array<[string, string]>;
  lines: Array<{ description: string; quantity: string; unitPrice: string; taxRate: string; amount: string }>;
  subtotal: string;
  taxTotal: string;
  total: string;
  /** Extra rows under the total, e.g. Paid / Balance due. */
  after: Array<[string, string]>;
  notes: string | null;
  status: string | null;
}

const qty = (q: string) => {
  const d = money(q);
  return d.toFixed(Math.max(0, Math.min(4, d.decimalPlaces())));
};
const rate = (r: string) => `${money(r).toFixed(Math.max(0, Math.min(4, money(r).decimalPlaces())))}%`;

/** Renders the document to PDF bytes. */
export function renderDocumentPdf(d: PdfDocumentData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
      info: { Title: `${d.kind} ${d.number}`, Author: d.company.name, Creator: "Ledger" },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;

    // Header: company and document title.
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#111827").text(d.company.name, left, 50, { width: width / 2 });
    doc
      .font("Helvetica-Bold")
      .fontSize(22)
      .text(d.kind.toUpperCase(), left + width / 2, 50, { width: width / 2, align: "right" });
    doc.font("Helvetica").fontSize(11).fillColor("#4b5563").text(d.number, left + width / 2, 78, { width: width / 2, align: "right" });
    if (d.status) {
      doc.font("Helvetica-Bold").fontSize(10).fillColor("#b91c1c").text(d.status.toUpperCase(), left + width / 2, 94, { width: width / 2, align: "right" });
    }

    // Bill to, and the facts block.
    let y = 130;
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#6b7280").text(d.kind === "Invoice" ? "BILL TO" : "CREDIT TO", left, y);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111827").text(d.customer.name, left, y + 14, { width: width / 2 - 10 });
    doc.font("Helvetica").fontSize(10).fillColor("#374151");
    const contact = [d.customer.address, d.customer.email, d.customer.taxId ? `Tax ID ${d.customer.taxId}` : null].filter(Boolean).join("\n");
    if (contact) doc.text(contact, left, doc.y + 2, { width: width / 2 - 10 });
    const leftBottom = doc.y;

    let fy = y;
    for (const [label, value] of d.facts) {
      doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(label, left + width / 2, fy, { width: width / 4 });
      doc.font("Helvetica").fontSize(10).fillColor("#111827").text(value, left + (3 * width) / 4, fy, { width: width / 4, align: "right" });
      fy += 16;
    }
    y = Math.max(leftBottom, fy) + 24;

    // Lines table.
    const cols = [
      { key: "description", label: "Description", x: left, w: width * 0.46, align: "left" as const },
      { key: "quantity", label: "Qty", x: left + width * 0.46, w: width * 0.1, align: "right" as const },
      { key: "unitPrice", label: "Unit price", x: left + width * 0.56, w: width * 0.16, align: "right" as const },
      { key: "taxRate", label: "Tax", x: left + width * 0.72, w: width * 0.1, align: "right" as const },
      { key: "amount", label: "Amount", x: left + width * 0.82, w: width * 0.18, align: "right" as const },
    ];
    const header = () => {
      doc.rect(left, y, width, 20).fill("#f3f4f6");
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#374151");
      for (const c of cols) doc.text(c.label, c.x + 4, y + 6, { width: c.w - 8, align: c.align });
      y += 26;
    };
    header();
    doc.font("Helvetica").fontSize(10).fillColor("#111827");
    for (const l of d.lines) {
      const cells: Record<string, string> = {
        description: l.description,
        quantity: qty(l.quantity),
        unitPrice: formatMoney(l.unitPrice),
        taxRate: rate(l.taxRate),
        amount: formatMoney(l.amount),
      };
      const h = Math.max(14, doc.heightOfString(l.description, { width: cols[0].w - 8 }));
      if (y + h > doc.page.height - 140) {
        doc.addPage();
        y = 50;
        header();
        doc.font("Helvetica").fontSize(10).fillColor("#111827");
      }
      for (const c of cols) doc.text(cells[c.key], c.x + 4, y, { width: c.w - 8, align: c.align });
      y += h + 6;
      doc.moveTo(left, y - 3).lineTo(right, y - 3).lineWidth(0.5).strokeColor("#e5e7eb").stroke();
    }

    // Totals.
    y += 6;
    const totalsX = left + width * 0.56;
    const totalsW = width * 0.44;
    const row = (label: string, value: string, bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(bold ? 11 : 10).fillColor("#111827");
      doc.text(label, totalsX, y, { width: totalsW / 2 });
      doc.text(value, totalsX + totalsW / 2, y, { width: totalsW / 2, align: "right" });
      y += bold ? 18 : 15;
    };
    row("Subtotal", formatMoney(d.subtotal));
    row("Tax", formatMoney(d.taxTotal));
    doc.moveTo(totalsX, y).lineTo(right, y).lineWidth(0.8).strokeColor("#9ca3af").stroke();
    y += 5;
    row(`Total ${d.currency}`, formatMoney(d.total), true);
    for (const [label, value] of d.after) row(label, value, label.startsWith("Balance"));

    if (d.notes) {
      y += 16;
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#6b7280").text("NOTES", left, y);
      doc.font("Helvetica").fontSize(10).fillColor("#374151").text(d.notes, left, y + 13, { width });
    }
    doc.end();
  });
}

async function companyInfo(db: Executor, companyId: number) {
  const [c] = await db
    .select({ name: companies.name, currency: companies.baseCurrency })
    .from(companies)
    .where(and(eq(companies.id, companyId)));
  return c;
}

/** The invoice as PDF data (issued or void; drafts get a DRAFT stamp). */
export async function invoicePdfData(db: Executor, companyId: number, invoiceId: number): Promise<PdfDocumentData> {
  const [inv, company] = await Promise.all([getInvoice(db, companyId, invoiceId), companyInfo(db, companyId)]);
  return {
    kind: "Invoice",
    number: inv.label,
    currency: inv.currency ?? company.currency,
    company: { name: company.name },
    customer: inv.customer,
    facts: [
      ["Issue date", formatDate(inv.issueDate)],
      ["Due date", formatDate(inv.dueDate)],
      ...(inv.reference ? [["Reference", inv.reference] as [string, string]] : []),
    ],
    lines: inv.lines,
    subtotal: inv.subtotal,
    taxTotal: inv.taxTotal,
    total: inv.total,
    after:
      inv.status === "issued" && money(inv.amountPaid).gt(0)
        ? [
            ["Paid and credited", `-${formatMoney(inv.amountPaid)}`],
            [`Balance due ${inv.currency ?? company.currency}`, formatMoney(inv.balanceDue)],
          ]
        : [],
    notes: inv.notes,
    status: inv.status === "void" ? "Void" : inv.status === "draft" ? "Draft" : money(inv.balanceDue).isZero() ? "Paid" : null,
  };
}

export async function creditNotePdfData(db: Executor, companyId: number, creditNoteId: number): Promise<PdfDocumentData> {
  const [cn, company] = await Promise.all([getCreditNote(db, companyId, creditNoteId), companyInfo(db, companyId)]);
  return {
    kind: "Credit note",
    number: cn.label,
    currency: cn.currency ?? company.currency,
    company: { name: company.name },
    customer: { name: cn.customer.name, address: cn.customer.address, email: cn.customer.email, taxId: cn.customer.taxId },
    facts: [
      ["Date", formatDate(cn.issueDate)],
      ...(cn.invoice ? [["Credits invoice", cn.invoice.label] as [string, string]] : []),
      ...(cn.reference ? [["Reference", cn.reference] as [string, string]] : []),
    ],
    lines: cn.lines,
    subtotal: cn.subtotal,
    taxTotal: cn.taxTotal,
    total: cn.total,
    after: [],
    notes: cn.notes,
    status: cn.status === "void" ? "Void" : cn.status === "draft" ? "Draft" : null,
  };
}
