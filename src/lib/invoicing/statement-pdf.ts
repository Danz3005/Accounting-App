import PDFDocument from "pdfkit";
import { formatDate } from "@/lib/dates";
import { formatMoney, money } from "@/lib/money";
import { AGING_BUCKET_LABELS, AGING_BUCKETS } from "./aging";
import type { CustomerStatement } from "./customer-statement";

// The PDF of a customer statement, in the look of the invoice PDF (pdf.ts):
// A4, the built-in Helvetica font.

export interface StatementPdfData {
  company: { name: string };
  /** The currency of every figure. */
  currency: string;
  statement: CustomerStatement;
}

/** The file name without extension, e.g. "Statement-Acme-2026-11-30". */
export function statementPdfName(st: CustomerStatement): string {
  return `Statement-${st.customer.name}-${st.to}`;
}

/** Renders the statement to PDF bytes. */
export function renderStatementPdf(d: StatementPdfData): Promise<Buffer> {
  const st = d.statement;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 50,
      info: { Title: `Statement for ${st.customer.name}`, Author: d.company.name, Creator: "Ledger" },
    });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 50;
    const right = doc.page.width - 50;
    const width = right - left;
    const bottom = doc.page.height - 60;

    // Header: company and title.
    doc.font("Helvetica-Bold").fontSize(18).fillColor("#111827").text(d.company.name, left, 50, { width: width / 2 });
    doc.font("Helvetica-Bold").fontSize(22).text("STATEMENT", left + width / 2, 50, { width: width / 2, align: "right" });
    doc
      .font("Helvetica")
      .fontSize(11)
      .fillColor("#4b5563")
      .text(`${formatDate(st.from)} to ${formatDate(st.to)}`, left + width / 2, 78, { width: width / 2, align: "right" });

    // Who it is for, and the facts block.
    let y = 130;
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#6b7280").text("TO", left, y);
    doc.font("Helvetica-Bold").fontSize(11).fillColor("#111827").text(st.customer.name, left, y + 14, { width: width / 2 - 10 });
    doc.font("Helvetica").fontSize(10).fillColor("#374151");
    const contact = [st.customer.address, st.customer.email, st.customer.taxId ? `Tax ID ${st.customer.taxId}` : null]
      .filter(Boolean)
      .join("\n");
    if (contact) doc.text(contact, left, doc.y + 2, { width: width / 2 - 10 });
    const leftBottom = doc.y;

    const inCredit = money(st.closingBalance).lt(0);
    const facts: Array<[string, string]> = [
      ["Statement date", formatDate(st.to)],
      ["Currency", d.currency],
      [inCredit ? "In credit" : "Balance due", formatMoney(inCredit ? money(st.closingBalance).negated() : st.closingBalance)],
    ];
    let fy = y;
    for (const [label, value] of facts) {
      doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(label, left + width / 2, fy, { width: width / 4 });
      doc.font("Helvetica").fontSize(10).fillColor("#111827").text(value, left + (3 * width) / 4, fy, { width: width / 4, align: "right" });
      fy += 16;
    }
    y = Math.max(leftBottom, fy) + 24;

    // The lines.
    const cols = [
      { label: "Date", x: left, w: width * 0.14, align: "left" as const },
      { label: "Document", x: left + width * 0.14, w: width * 0.24, align: "left" as const },
      { label: "Details", x: left + width * 0.38, w: width * 0.23, align: "left" as const },
      { label: "Charges", x: left + width * 0.61, w: width * 0.13, align: "right" as const },
      { label: "Credits", x: left + width * 0.74, w: width * 0.13, align: "right" as const },
      { label: "Balance", x: left + width * 0.87, w: width * 0.13, align: "right" as const },
    ];
    const header = () => {
      doc.rect(left, y, width, 20).fill("#f3f4f6");
      doc.font("Helvetica-Bold").fontSize(9).fillColor("#374151");
      for (const c of cols) doc.text(c.label, c.x + 4, y + 6, { width: c.w - 8, align: c.align });
      y += 26;
    };
    const row = (cells: string[], bold = false) => {
      doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).fillColor("#111827");
      const h = Math.max(13, ...cells.map((text, i) => doc.heightOfString(text || " ", { width: cols[i].w - 8 })));
      if (y + h > bottom) {
        doc.addPage();
        y = 50;
        header();
        doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(9.5).fillColor("#111827");
      }
      cells.forEach((text, i) => doc.text(text, cols[i].x + 4, y, { width: cols[i].w - 8, align: cols[i].align }));
      y += h + 6;
      doc.moveTo(left, y - 3).lineTo(right, y - 3).lineWidth(0.5).strokeColor("#e5e7eb").stroke();
    };
    header();
    row([formatDate(st.from), "Balance brought forward", "", "", "", formatMoney(st.openingBalance)]);
    for (const l of st.lines) {
      row([
        formatDate(l.date),
        `${l.type} ${l.label}`,
        l.details,
        formatMoney(l.charge, { blankZero: true }),
        formatMoney(l.credit, { blankZero: true }),
        formatMoney(l.balance),
      ]);
    }
    row(
      [
        formatDate(st.to),
        inCredit ? "Closing balance (in credit)" : "Closing balance",
        "",
        formatMoney(st.charges),
        formatMoney(st.credits),
        formatMoney(st.closingBalance),
      ],
      true,
    );

    // What is owed by age on the statement date.
    if (y + 70 > bottom) {
      doc.addPage();
      y = 50;
    }
    y += 18;
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#6b7280").text(`OWED BY AGE ON ${formatDate(st.to).toUpperCase()}`, left, y);
    y += 16;
    const cell = width / AGING_BUCKETS.length;
    AGING_BUCKETS.forEach((b, i) => {
      doc.font("Helvetica").fontSize(9).fillColor("#6b7280").text(AGING_BUCKET_LABELS[b], left + i * cell, y, { width: cell - 8 });
      doc
        .font("Helvetica-Bold")
        .fontSize(10)
        .fillColor("#111827")
        .text(formatMoney(st.aging.buckets[b]), left + i * cell, y + 13, { width: cell - 8 });
    });
    y += 34;
    if (!money(st.aging.credit).isZero()) {
      doc
        .font("Helvetica")
        .fontSize(9)
        .fillColor("#374151")
        .text(`Less ${formatMoney(st.aging.credit)} of unused credit: ${formatMoney(st.aging.total)} owed in all.`, left, y, { width });
    }
    doc.end();
  });
}
