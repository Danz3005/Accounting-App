import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Executor } from "@/db";
import { companies, documentEmails, users } from "@/db/schema";
import { formatDate } from "@/lib/dates";
import { currentActor, writeAudit } from "@/lib/ledger/audit";
import { LedgerError } from "@/lib/ledger/errors";
import { getMailer, mailAvailable, mailFrom, parseRecipients } from "@/lib/mail";
import { formatMoney, money } from "@/lib/money";
import { getCreditNote } from "./credit-notes";
import { getInvoice } from "./invoices";
import { creditNotePdfData, invoicePdfData, renderDocumentPdf } from "./pdf";

// Emailing invoices and credit notes with the PDF attached. Sending happens
// outside any database transaction (SMTP can be slow or fail); every attempt
// is logged in document_emails, sent or failed, with an audit row on the
// document. Only issued documents can be sent.

export type EmailDocument = { type: "invoice"; id: number } | { type: "credit_note"; id: number };

export const MAX_RECIPIENTS = 5;

const emailInput = z.object({
  to: z.string().trim().min(1, "Enter at least one email address").max(1300),
  subject: z.string().trim().min(1, "Enter a subject").max(200),
  message: z.string().trim().min(1, "Enter a message").max(5000),
});
export type EmailInput = z.input<typeof emailInput>;

/** What the email form starts with: the customer's address and a standard message. */
export async function emailDefaults(db: Executor, companyId: number, document: EmailDocument) {
  const [company] = await db.select({ name: companies.name, currency: companies.baseCurrency }).from(companies).where(eq(companies.id, companyId));
  if (document.type === "invoice") {
    const inv = await getInvoice(db, companyId, document.id);
    const owing = money(inv.balanceDue).gt(0);
    return {
      to: inv.customer.email ?? "",
      subject: `Invoice ${inv.label} from ${company.name}`,
      message: [
        `Hello ${inv.customer.name},`,
        "",
        `Please find attached invoice ${inv.label} for ${inv.currency ?? company.currency} ${formatMoney(inv.total)}.`,
        owing
          ? `The balance of ${inv.currency ?? company.currency} ${formatMoney(inv.balanceDue)} is due by ${formatDate(inv.dueDate)}.`
          : "This invoice has been paid in full. Thank you.",
        "",
        "Kind regards,",
        company.name,
      ].join("\n"),
    };
  }
  const cn = await getCreditNote(db, companyId, document.id);
  return {
    to: cn.customer.email ?? "",
    subject: `Credit note ${cn.label} from ${company.name}`,
    message: [
      `Hello ${cn.customer.name},`,
      "",
      `Please find attached credit note ${cn.label} for ${cn.currency ?? company.currency} ${formatMoney(cn.total)}${cn.invoice ? `, crediting invoice ${cn.invoice.label}` : ""}.`,
      "",
      "Kind regards,",
      company.name,
    ].join("\n"),
  };
}

/**
 * Emails an issued invoice or credit note with its PDF. Returns the log row.
 * A delivery failure is logged and reported as an EMAIL_FAILED error.
 */
export async function emailDocument(db: Executor, companyId: number, document: EmailDocument, input: EmailInput) {
  if (!mailAvailable()) {
    throw new LedgerError("VALIDATION", "Email isn't set up. Add the SMTP settings to .env (see the README).");
  }
  const parsed = emailInput.safeParse(input);
  if (!parsed.success) throw new LedgerError("VALIDATION", parsed.error.issues[0].message);
  const d = parsed.data;
  const { valid, invalid } = parseRecipients(d.to);
  if (invalid.length) throw new LedgerError("VALIDATION", `Not a valid email address: ${invalid.slice(0, 3).join(", ")}`);
  if (valid.length === 0) throw new LedgerError("VALIDATION", "Enter at least one email address.");
  if (valid.length > MAX_RECIPIENTS) throw new LedgerError("VALIDATION", `Send to at most ${MAX_RECIPIENTS} addresses at a time.`);

  const pdf =
    document.type === "invoice"
      ? await invoicePdfData(db, companyId, document.id)
      : await creditNotePdfData(db, companyId, document.id);
  if (pdf.status === "Draft") throw new LedgerError("VALIDATION", "Issue the document before emailing it.");
  if (pdf.status === "Void") throw new LedgerError("VALIDATION", "Void documents can't be emailed.");
  const content = await renderDocumentPdf(pdf);

  const actor = currentActor();
  let status: "sent" | "failed" = "sent";
  let error: string | null = null;
  let messageId: string | null = null;
  try {
    const result = await getMailer().send({
      from: mailFrom() || "ledger@localhost",
      to: valid,
      replyTo: actor?.email,
      subject: d.subject,
      text: d.message,
      attachments: [{ filename: `${pdf.number}.pdf`, content, contentType: "application/pdf" }],
    });
    messageId = result.messageId;
  } catch (err) {
    status = "failed";
    error = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
  }

  const [{ id }] = await db
    .insert(documentEmails)
    .values({
      companyId,
      invoiceId: document.type === "invoice" ? document.id : null,
      creditNoteId: document.type === "credit_note" ? document.id : null,
      toAddresses: valid.join(", "),
      subject: d.subject,
      message: d.message,
      status,
      error,
      messageId: messageId?.slice(0, 255) ?? null,
      sentBy: actor?.userId ?? null,
    })
    .$returningId();
  await writeAudit(db, {
    companyId,
    entityType: document.type === "invoice" ? "invoice" : "credit_note",
    entityId: document.id,
    action: status === "sent" ? "email" : "email_failed",
    details: { to: valid, subject: d.subject, ...(error ? { error } : {}) },
  });
  if (status === "failed") {
    throw new LedgerError("EMAIL_FAILED", `The email could not be sent: ${error}`);
  }
  return { id, to: valid };
}

/** Every email attempt for a document, newest first. */
export async function emailsForDocument(db: Executor, companyId: number, document: EmailDocument) {
  const rows = await db
    .select()
    .from(documentEmails)
    .where(
      and(
        eq(documentEmails.companyId, companyId),
        document.type === "invoice" ? eq(documentEmails.invoiceId, document.id) : eq(documentEmails.creditNoteId, document.id),
      ),
    )
    .orderBy(desc(documentEmails.createdAt), desc(documentEmails.id));
  const ids = [...new Set(rows.map((r) => r.sentBy).filter((v): v is number => v !== null))];
  const people = ids.length ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids)) : [];
  return rows.map((r) => ({ ...r, sentByName: people.find((p) => p.id === r.sentBy)?.name ?? null }));
}
