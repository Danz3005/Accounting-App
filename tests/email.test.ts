import { afterEach, describe, expect, it } from "vitest";
import {
  createCreditNote,
  createCustomer,
  createInvoice,
  emailDefaults,
  emailDocument,
  emailsForDocument,
  invoicePdfData,
  renderDocumentPdf,
} from "@/lib/invoicing";
import { LedgerError } from "@/lib/ledger";
import { parseRecipients, setMailerForTests, type OutgoingMail } from "@/lib/mail";
import { db, freshCompany } from "./helpers";

async function expectLedgerError(p: Promise<unknown>, code: LedgerError["code"]) {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err, `expected LedgerError ${code}`).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
  return err as LedgerError;
}

afterEach(() => setMailerForTests(null));

async function setup() {
  const ctx = await freshCompany();
  const customer = await createCustomer(db, ctx.companyId, { name: "Beta Retail", email: "accounts@beta.example" });
  const sales = ctx.acct("4010");
  const make = (issue: boolean) =>
    createInvoice(
      db,
      ctx.companyId,
      {
        customerId: customer.id,
        issueDate: "2026-03-10",
        dueDate: "2026-04-09",
        notes: "Thank you for your business.",
        lines: [
          { description: "Consulting, March", quantity: "12.5", unitPrice: "80", taxRate: "10", revenueAccountId: sales },
          { description: "Travel", quantity: "1", unitPrice: "45.50", revenueAccountId: sales },
        ],
      },
      { issue },
    );
  return { ...ctx, customer, sales, make };
}

describe("PDFs", () => {
  it("render invoices to a PDF", async () => {
    const { companyId, make } = await setup();
    const inv = await make(true);
    const data = await invoicePdfData(db, companyId, inv.id);
    expect(data).toMatchObject({ kind: "Invoice", number: "INV-0001", total: "1145.5000", status: null });
    const pdf = await renderDocumentPdf(data);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(1000);
  });
});

describe("emailing documents", () => {
  it("sends the PDF, logs the email and audits it", async () => {
    const { companyId, make, customer, sales } = await setup();
    const inv = await make(true);
    const sent: OutgoingMail[] = [];
    setMailerForTests({
      async send(m) {
        sent.push(m);
        return { messageId: "<test-1@ledger>" };
      },
    });
    const defaults = await emailDefaults(db, companyId, { type: "invoice", id: inv.id });
    expect(defaults.to).toBe("accounts@beta.example");
    expect(defaults.subject).toMatch(/^Invoice INV-0001 from /);
    const result = await emailDocument(db, companyId, { type: "invoice", id: inv.id }, { ...defaults, to: "Accounts@Beta.example, boss@beta.example" });
    expect(result.to).toEqual(["accounts@beta.example", "boss@beta.example"]);
    expect(sent).toHaveLength(1);
    expect(sent[0].attachments[0]).toMatchObject({ filename: "INV-0001.pdf", contentType: "application/pdf" });
    expect(sent[0].attachments[0].content.subarray(0, 4).toString()).toBe("%PDF");
    const log = await emailsForDocument(db, companyId, { type: "invoice", id: inv.id });
    expect(log).toMatchObject([{ status: "sent", toAddresses: "accounts@beta.example, boss@beta.example", messageId: "<test-1@ledger>" }]);

    // Credit notes too.
    const cn = await createCreditNote(
      db,
      companyId,
      {
        customerId: customer.id,
        invoiceId: inv.id,
        issueDate: "2026-03-12",
        lines: [{ description: "Discount", quantity: "1", unitPrice: "45.50", revenueAccountId: sales }],
      },
      { issue: true },
    );
    const cnDefaults = await emailDefaults(db, companyId, { type: "credit_note", id: cn.id });
    await emailDocument(db, companyId, { type: "credit_note", id: cn.id }, cnDefaults);
    expect(sent[1].attachments[0].filename).toBe("CN-0001.pdf");
  });

  it("logs failures, and refuses drafts and bad addresses", async () => {
    const { companyId, make } = await setup();
    const inv = await make(true);
    setMailerForTests({
      async send() {
        throw new Error("connect ECONNREFUSED 127.0.0.1:1025");
      },
    });
    const input = { to: "accounts@beta.example", subject: "Invoice", message: "Hello" };
    const err = await expectLedgerError(emailDocument(db, companyId, { type: "invoice", id: inv.id }, input), "EMAIL_FAILED");
    expect(err.message).toMatch(/ECONNREFUSED/);
    expect(await emailsForDocument(db, companyId, { type: "invoice", id: inv.id })).toMatchObject([
      { status: "failed", error: "connect ECONNREFUSED 127.0.0.1:1025" },
    ]);

    const draft = await make(false);
    await expectLedgerError(emailDocument(db, companyId, { type: "invoice", id: draft.id }, input), "VALIDATION");
    await expectLedgerError(emailDocument(db, companyId, { type: "invoice", id: inv.id }, { ...input, to: "not-an-email" }), "VALIDATION");
    await expectLedgerError(
      emailDocument(db, companyId, { type: "invoice", id: inv.id }, { ...input, to: "a@x.io b@x.io c@x.io d@x.io e@x.io f@x.io" }),
      "VALIDATION",
    );
  });

  it("refuses to send when SMTP isn't set up", async () => {
    const { companyId, make } = await setup();
    const inv = await make(true);
    const saved = process.env.SMTP_HOST;
    delete process.env.SMTP_HOST;
    try {
      await expectLedgerError(
        emailDocument(db, companyId, { type: "invoice", id: inv.id }, { to: "a@b.io", subject: "s", message: "m" }),
        "VALIDATION",
      );
    } finally {
      if (saved !== undefined) process.env.SMTP_HOST = saved;
    }
  });

  it("parses recipient lists", () => {
    expect(parseRecipients("a@x.io; B@x.io,a@x.io  c@y.org")).toEqual({ valid: ["a@x.io", "b@x.io", "c@y.org"], invalid: [] });
    expect(parseRecipients("a@x.io, nope").invalid).toEqual(["nope"]);
  });
});
