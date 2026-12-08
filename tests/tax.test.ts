/**
 * Tax codes and the tax report: a line takes its tax code's rate, every
 * posted document writes immutable tax rows in base currency, and the report
 * ties to the tax account.
 */
import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import { createItem, getItem, updateItem } from "@/lib/catalog/items";
import { addCurrency, setRate } from "@/lib/currency";
import { buildExport } from "@/lib/exports";
import {
  createCreditNote,
  createCustomer,
  createDueInvoices,
  createInvoice,
  createRecurring,
  getInvoice,
  getRecurring,
  issueInvoice,
  updateInvoiceDraft,
  updateInvoiceSettings,
  voidCreditNote,
  voidInvoice,
  type InvoiceInput,
} from "@/lib/invoicing";
import { accountBalances, createEntry, LedgerError } from "@/lib/ledger";
import { money } from "@/lib/money";
import { createBill, createSupplier, getBill, postBill, voidBill } from "@/lib/purchasing";
import { createTaxCode, lineTaxLabel, listTaxCodes, listTaxTransactions, taxCodeLabel, taxReport, updateTaxCode } from "@/lib/tax";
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

const YEAR = { from: "2026-01-01", to: "2026-12-31" };

/** A company with a customer, a supplier and three tax codes: 12%, 5% and a zero rate. */
async function setup() {
  const ctx = await freshCompany();
  const { companyId, acct } = ctx;
  const customer = await createCustomer(db, companyId, { name: "Acme Ltd" });
  const supplier = await createSupplier(db, companyId, { name: "Springfield Power" });
  const vat = await createTaxCode(db, companyId, { code: "vat12", name: "VAT standard rate", rate: "12" });
  const reduced = await createTaxCode(db, companyId, { code: "VAT5", name: "VAT reduced rate", rate: "5" });
  const zero = await createTaxCode(db, companyId, { code: "ZERO", name: "Zero-rated", rate: "0" });
  const sales = acct("4010");
  const tax = acct("2100");
  const invoice = (lines: InvoiceInput["lines"], over: Partial<InvoiceInput> = {}): InvoiceInput => ({
    customerId: customer.id,
    issueDate: "2026-03-10",
    dueDate: "2026-04-09",
    lines,
    ...over,
  });
  const line = (unitPrice: string, taxCodeId: number | null, extra: Record<string, unknown> = {}) => ({
    description: "Consulting",
    quantity: "1",
    unitPrice,
    taxCodeId,
    revenueAccountId: sales,
    ...extra,
  });
  /** What the books say is owed on the tax account (credits less debits). */
  const owed = async (asOf?: string) => {
    const rows = await accountBalances(db, companyId, asOf ? { asOf } : {});
    return money(rows.find((r) => r.accountId === tax)!.net).neg().toFixed(2);
  };
  const report = (range = YEAR) => taxReport(db, companyId, range);
  const rows = (section: { rows: Array<{ code: string | null; name: string; net: string; tax: string }> }) =>
    section.rows.map((r) => [r.code ?? r.name, money(r.net).toFixed(2), money(r.tax).toFixed(2)]);
  return { ...ctx, customer, supplier, vat, reduced, zero, sales, tax, invoice, line, owed, report, rows };
}

describe("tax codes", () => {
  it("are per company, unique by code, with a rate between 0 and 100", async () => {
    const { companyId, vat } = await setup();
    expect(vat).toMatchObject({ code: "VAT12", name: "VAT standard rate", rate: "12.0000", isActive: true });
    expect(taxCodeLabel(vat)).toBe("VAT12 (12%)");
    expect(lineTaxLabel({ taxRate: "7.5000" })).toBe("7.5%");
    expect(lineTaxLabel({ taxRate: "0.0000" })).toBe("No tax");
    expect(lineTaxLabel({ taxRate: "12.0000", taxCode: "VAT12" })).toBe("VAT12 (12%)");

    await expectLedgerError(createTaxCode(db, companyId, { code: "Vat12", name: "Again", rate: "12" }), "CONFLICT");
    await expectLedgerError(createTaxCode(db, companyId, { code: "BIG", name: "Too much", rate: "101" }), "VALIDATION");
    await expectLedgerError(createTaxCode(db, companyId, { code: "NEG", name: "Negative", rate: "-1" }), "VALIDATION");
    await expectLedgerError(createTaxCode(db, companyId, { code: "", name: "No code", rate: "1" }), "VALIDATION");

    const other = await freshCompany();
    await expectLedgerError(updateTaxCode(db, other.companyId, vat.id, { code: "X", name: "X", rate: "1" }), "NOT_FOUND");
    expect(await listTaxCodes(db, other.companyId)).toEqual([]);
    expect((await listTaxCodes(db, companyId)).map((c) => c.code)).toEqual(["VAT12", "VAT5", "ZERO"]);
  });

  it("give a line their rate, whatever rate was typed", async () => {
    const { companyId, invoice, line, vat, zero } = await setup();
    const inv = await createInvoice(
      db,
      companyId,
      invoice([line("100", vat.id, { taxRate: "50" }), line("40", zero.id), line("10", null), line("20", null, { taxRate: "10" })]),
    );
    expect(inv).toMatchObject({ subtotal: "170.0000", taxTotal: "14.0000", total: "184.0000" });
    expect(inv.lines.map((l) => [l.taxCode, l.taxRate, l.taxAmount])).toEqual([
      ["VAT12", "12.0000", "12.0000"],
      ["ZERO", "0.0000", "0.0000"],
      [null, "0.0000", "0.0000"],
      [null, "10.0000", "2.0000"],
    ]);
  });

  it("can't be another company's, and an inactive one can't be saved, issued or posted on an invoice or bill", async () => {
    const { companyId, customer, sales, invoice, line, vat, supplier, acct } = await setup();
    const other = await setup();
    await expectLedgerError(createInvoice(db, companyId, invoice([line("100", other.vat.id)])), "VALIDATION");

    // Drafts saved while the code was still active.
    const power = {
      supplierId: supplier.id,
      billDate: "2026-03-05",
      lines: [{ description: "Power", accountId: acct("5300"), quantity: "1", unitPrice: "100", taxCodeId: vat.id }],
    };
    const draftInvoice = await createInvoice(db, companyId, invoice([line("100", vat.id)]));
    const draftBill = await createBill(db, companyId, power);
    const issued = await createInvoice(db, companyId, invoice([line("200", vat.id)]), { issue: true });

    await updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT standard rate", rate: "12", isActive: false });
    const err = await expectLedgerError(createInvoice(db, companyId, invoice([line("100", vat.id)])), "VALIDATION");
    expect(err.message).toMatch(/VAT12 is inactive/);
    await expectLedgerError(createBill(db, companyId, power), "VALIDATION");

    // The earlier drafts can't be issued or posted with it either: another code must be picked first.
    expect((await expectLedgerError(issueInvoice(db, companyId, draftInvoice.id), "VALIDATION")).message).toMatch(/VAT12 is inactive/);
    expect((await expectLedgerError(postBill(db, companyId, draftBill.id), "VALIDATION")).message).toMatch(/VAT12 is inactive/);
    expect(await getInvoice(db, companyId, draftInvoice.id)).toMatchObject({ status: "draft" });

    // A credit note still takes it, to credit an invoice at the rate it was charged at.
    const cn = await createCreditNote(
      db,
      companyId,
      {
        customerId: customer.id,
        invoiceId: issued.id,
        issueDate: "2026-03-20",
        lines: [{ description: "Discount", quantity: "1", unitPrice: "50", taxCodeId: vat.id, revenueAccountId: sales }],
      },
      { issue: true },
    );
    expect(cn).toMatchObject({ status: "issued", taxTotal: "6.0000" });
  });

  it("keep their rate once on a posted document; before that a changed rate asks for the draft to be saved again", async () => {
    const { companyId, invoice, line, vat } = await setup();
    const draft = await createInvoice(db, companyId, invoice([line("100", vat.id)]));
    // Not posted anywhere yet: the rate may still be corrected.
    await updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT standard rate", rate: "15" });
    const stale = await expectLedgerError(issueInvoice(db, companyId, draft.id), "VALIDATION");
    expect(stale.message).toMatch(/now 15%.*saved at 12%/);
    const saved = await updateInvoiceDraft(db, companyId, draft.id, invoice([line("100", vat.id)]), { issue: true });
    expect(saved).toMatchObject({ status: "issued", taxTotal: "15.0000", total: "115.0000" });

    const locked = await expectLedgerError(
      updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT standard rate", rate: "12" }),
      "IMMUTABLE",
    );
    expect(locked.message).toMatch(/stays 15%/);
    // Everything but the rate can still change.
    const renamed = await updateTaxCode(db, companyId, vat.id, { code: "VAT15", name: "VAT", rate: "15", isActive: false });
    expect(renamed).toMatchObject({ code: "VAT15", name: "VAT", isActive: false });
    expect((await listTaxCodes(db, companyId)).find((c) => c.id === vat.id)).toMatchObject({ used: true });
  });

  it("carry over to catalog items and recurring invoices", async () => {
    const { companyId, customer, sales, vat } = await setup();
    const item = await createItem(db, companyId, { name: "Support hour", salePrice: "80", taxCodeId: vat.id, taxRate: "3" });
    expect(item).toMatchObject({ taxCodeId: vat.id, taxRate: "12.0000" });
    expect(await updateItem(db, companyId, item.id, { name: "Support hour", salePrice: "80" })).toMatchObject({
      taxCodeId: null,
      taxRate: "0.0000",
    });

    const schedule = await createRecurring(db, companyId, {
      customerId: customer.id,
      name: "Retainer",
      frequency: "monthly",
      intervalCount: 1,
      startDate: "2026-01-15",
      dueDays: 14,
      lines: [{ description: "Retainer", quantity: "1", unitPrice: "500", taxCodeId: vat.id, revenueAccountId: sales }],
    });
    expect(schedule).toMatchObject({ total: "560.0000" });
    expect((await getRecurring(db, companyId, schedule.id)).lines[0]).toMatchObject({ taxCode: "VAT12", taxRate: "12.0000" });
    // A draft takes the code's rate of the day it is made, even from a code deactivated since.
    await updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT", rate: "13", isActive: false });
    const run = await createDueInvoices(db, companyId, "2026-01-20");
    expect(run.failed).toEqual([]);
    const draft = await getInvoice(db, companyId, run.created[0].invoiceId);
    expect(draft).toMatchObject({ status: "draft", taxTotal: "65.0000", total: "565.0000" });
    expect(draft.lines[0]).toMatchObject({ taxCode: "VAT12", taxRate: "13.0000" });
    // It is a draft to review: it can't be issued until its line has an active code.
    await expectLedgerError(issueInvoice(db, companyId, draft.id), "VALIDATION");
  });

  it("give a corrected rate to the catalog items and schedules that carry the code, and to no one else's", async () => {
    const { companyId, customer, sales, vat, reduced } = await setup();
    const other = await setup();
    const item = await createItem(db, companyId, { name: "Support hour", salePrice: "80", taxCodeId: vat.id });
    const untouched = await createItem(db, companyId, { name: "Book", salePrice: "20", taxCodeId: reduced.id });
    const theirs = await createItem(db, other.companyId, { name: "Support hour", salePrice: "80", taxCodeId: other.vat.id });
    const schedule = await createRecurring(db, companyId, {
      customerId: customer.id,
      name: "Retainer",
      frequency: "monthly",
      intervalCount: 1,
      startDate: "2026-01-15",
      dueDays: 14,
      lines: [
        { description: "Retainer", quantity: "1", unitPrice: "500", taxCodeId: vat.id, revenueAccountId: sales },
        { description: "Manual", quantity: "1", unitPrice: "100", taxCodeId: reduced.id, revenueAccountId: sales },
      ],
    });
    expect(schedule).toMatchObject({ total: "665.0000" });

    await updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT standard rate", rate: "15" });
    expect(await getItem(db, companyId, item.id)).toMatchObject({ taxCodeId: vat.id, taxRate: "15.0000" });
    expect(await getItem(db, companyId, untouched.id)).toMatchObject({ taxRate: "5.0000" });
    expect(await getItem(db, other.companyId, theirs.id)).toMatchObject({ taxRate: "12.0000" });
    const after = await getRecurring(db, companyId, schedule.id);
    expect(after.lines.map((l) => l.taxRate)).toEqual(["15.0000", "5.0000"]);
    expect(after).toMatchObject({ taxTotal: "80.0000", total: "680.0000" });

    // A change that leaves the rate alone leaves them alone too.
    await updateTaxCode(db, companyId, vat.id, { code: "VAT15", name: "VAT", rate: "15", isActive: false });
    expect(await getItem(db, companyId, item.id)).toMatchObject({ taxRate: "15.0000" });
  });

  it("an issued invoice is refused as issued, whatever tax code the edit carries", async () => {
    const { companyId, invoice, line, vat } = await setup();
    const issued = await createInvoice(db, companyId, invoice([line("100", vat.id)]), { issue: true });
    await updateTaxCode(db, companyId, vat.id, { code: "VAT12", name: "VAT standard rate", rate: "12", isActive: false });
    const err = await expectLedgerError(updateInvoiceDraft(db, companyId, issued.id, invoice([line("100", vat.id)])), "IMMUTABLE");
    expect(err.message).toMatch(/Issued invoices cannot be edited/);
  });
});

describe("the tax report", () => {
  it("shows sales and purchases by tax code and ties to the tax account", async () => {
    const { companyId, invoice, line, vat, reduced, zero, supplier, acct, cash, tax, owed, report, rows } = await setup();
    await createInvoice(
      db,
      companyId,
      invoice([line("1000", vat.id), line("200", reduced.id), line("300", zero.id), line("50", null), line("100", null, { taxRate: "10" })]),
      { issue: true },
    );
    await createInvoice(db, companyId, invoice([line("500", vat.id)], { issueDate: "2026-04-02", dueDate: "2026-05-02" }), {
      issue: true,
    });
    await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-03-05",
        lines: [
          { description: "Electricity", accountId: acct("5300"), quantity: "1", unitPrice: "400", taxCodeId: vat.id },
          { description: "Stamps", accountId: acct("5400"), quantity: "1", unitPrice: "30" },
        ],
      },
      { post: true },
    );
    // A draft is in no report.
    await createInvoice(db, companyId, invoice([line("9999", vat.id)]));

    const r = await report();
    expect(rows(r.sales)).toEqual([
      ["VAT12", "1500.00", "180.00"],
      ["VAT5", "200.00", "10.00"],
      ["ZERO", "300.00", "0.00"],
      ["No tax", "50.00", "0.00"],
      ["10% (no tax code)", "100.00", "10.00"],
    ]);
    expect(rows(r.purchases)).toEqual([
      ["VAT12", "400.00", "48.00"],
      ["No tax", "30.00", "0.00"],
    ]);
    expect(r).toMatchObject({
      netTax: "152.0000",
      opening: "0.0000",
      other: "0.0000",
      closing: "152.0000",
      difference: "0.0000",
      reconciles: true,
    });
    expect(r.sales).toMatchObject({ net: "2150.0000", tax: "200.0000" });
    expect(r.accounts.map((a) => a.code)).toEqual(["2100"]);
    expect(await owed()).toBe("152.00");

    // March alone, then April after paying March's tax to the tax office.
    const march = await report({ from: "2026-03-01", to: "2026-03-31" });
    expect(march).toMatchObject({ netTax: "92.0000", closing: "92.0000", reconciles: true });
    await createEntry(
      db,
      companyId,
      {
        date: "2026-04-20",
        description: "Tax paid for March",
        lines: [
          { accountId: tax, debit: "92" },
          { accountId: cash, credit: "92" },
        ],
      },
      { post: true },
    );
    const april = await report({ from: "2026-04-01", to: "2026-04-30" });
    expect(april).toMatchObject({ netTax: "60.0000", opening: "92.0000", other: "-92.0000", closing: "60.0000", reconciles: true });

    const csv = await buildExport("tax-report", {
      db,
      companyId,
      companyName: "Test Co",
      canViewAudit: true,
      inventory: false,
      params: new URLSearchParams(YEAR),
    });
    expect(csv.csv).toContain("Sales,VAT12,VAT standard rate,12,1500.00,180.00");
    expect(csv.csv).toContain("Net tax for the period (sales less purchases),,,152.00");
    const detail = await buildExport("tax-transactions", {
      db,
      companyId,
      companyName: "Test Co",
      canViewAudit: true,
      inventory: false,
      params: new URLSearchParams(YEAR),
    });
    expect(detail.csv).toContain("2026-03-05,Purchases,BILL-0001,,Springfield Power,VAT12,VAT standard rate,12,400.00,48.00");
  });

  it("takes credit notes off sales and counts a void on its void date", async () => {
    const { companyId, customer, invoice, line, vat, supplier, acct, sales, report, rows, owed } = await setup();
    const inv = await createInvoice(db, companyId, invoice([line("1000", vat.id)]), { issue: true });
    const cn = await createCreditNote(
      db,
      companyId,
      {
        customerId: customer.id,
        invoiceId: inv.id,
        issueDate: "2026-03-20",
        lines: [{ description: "Discount", quantity: "1", unitPrice: "100", taxCodeId: vat.id, revenueAccountId: sales }],
      },
      { issue: true },
    );
    const bill = await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-03-05",
        lines: [{ description: "Power", accountId: acct("5300"), quantity: "2", unitPrice: "50", taxCodeId: vat.id }],
      },
      { post: true },
    );
    let r = await report();
    expect(rows(r.sales)).toEqual([["VAT12", "900.00", "108.00"]]);
    expect(rows(r.purchases)).toEqual([["VAT12", "100.00", "12.00"]]);
    expect(r).toMatchObject({ netTax: "96.0000", closing: "96.0000", reconciles: true });

    // Voided in April: March stays as it was reported, April takes it back.
    await voidCreditNote(db, companyId, cn.id, { date: "2026-04-03" });
    await voidBill(db, companyId, bill.id, { date: "2026-04-04" });
    await voidInvoice(db, companyId, inv.id, { date: "2026-04-05" });
    expect(await report({ from: "2026-03-01", to: "2026-03-31" })).toMatchObject({ netTax: "96.0000", closing: "96.0000", reconciles: true });
    const april = await report({ from: "2026-04-01", to: "2026-04-30" });
    expect(rows(april.sales)).toEqual([["VAT12", "-900.00", "-108.00"]]);
    expect(rows(april.purchases)).toEqual([["VAT12", "-100.00", "-12.00"]]);
    expect(april).toMatchObject({ netTax: "-96.0000", opening: "96.0000", closing: "0.0000", reconciles: true });
    // Over the whole year nothing is left, so the code drops out of the report.
    r = await report();
    expect(r.sales.rows).toEqual([]);
    expect(r).toMatchObject({ netTax: "0.0000", reconciles: true });
    expect(await owed()).toBe("0.00");

    const all = await listTaxTransactions(db, companyId, YEAR);
    expect(all.map((t) => [t.date, t.document, t.isVoid, money(t.tax).toFixed(2)])).toEqual([
      ["2026-03-05", "BILL-0001", false, "12.00"],
      ["2026-03-10", "INV-0001", false, "120.00"],
      ["2026-03-20", "CN-0001", false, "-12.00"],
      ["2026-04-03", "CN-0001", true, "12.00"],
      ["2026-04-04", "BILL-0001", true, "-12.00"],
      ["2026-04-05", "INV-0001", true, "-120.00"],
    ]);
    expect((await getBill(db, companyId, bill.id)).lines[0]).toMatchObject({ taxCode: "VAT12", taxRate: "12.0000" });
  });

  it("still ties after the tax account changes and a bill is debited to the old one", async () => {
    const { companyId, invoice, line, vat, supplier, acct, receivable, tax, report } = await setup();
    await createInvoice(db, companyId, invoice([line("1000", vat.id)]), { issue: true });
    const newTax = acct("2500");
    await updateInvoiceSettings(db, companyId, { receivableAccountId: receivable, salesTaxAccountId: newTax });
    // The old tax account is an ordinary liability now: this line settles it and is not tax.
    await createBill(
      db,
      companyId,
      {
        supplierId: supplier.id,
        billDate: "2026-04-10",
        lines: [
          { description: "March tax, paid by our agent", accountId: tax, quantity: "1", unitPrice: "120" },
          { description: "Agent's fee", accountId: acct("5300"), quantity: "1", unitPrice: "50", taxCodeId: vat.id },
        ],
      },
      { post: true },
    );
    const r = await report();
    expect(r.accounts.map((a) => a.code)).toEqual(["2100", "2500"]);
    // 120 charged on the invoice less 6 reclaimed on the fee; the 120 debit to the old account is an other entry.
    expect(r).toMatchObject({ netTax: "114.0000", other: "-120.0000", closing: "-6.0000", difference: "0.0000", reconciles: true });
    expect(await report({ from: "2026-04-01", to: "2026-04-30" })).toMatchObject({
      netTax: "-6.0000",
      opening: "120.0000",
      other: "-120.0000",
      closing: "-6.0000",
      reconciles: true,
    });
  });

  it("is in base currency: a foreign document's tax rows add up to what was booked", async () => {
    const { companyId, invoice, line, vat, reduced, acct, report, rows, owed } = await setup();
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.1055" });
    const euro = await createCustomer(db, companyId, { name: "Euro GmbH", currency: "EUR" });
    const lieferant = await createSupplier(db, companyId, { name: "Lieferant AG", currency: "EUR" });
    // EUR 33.33 + 12% = 4.00 and EUR 11.11 + 5% = 0.56: amounts that round awkwardly in USD.
    const inv = await createInvoice(db, companyId, invoice([line("33.33", vat.id), line("11.11", reduced.id)], { customerId: euro.id }), {
      issue: true,
    });
    expect(inv).toMatchObject({ currency: "EUR", total: "49.0000", taxTotal: "4.5600" });
    await createBill(
      db,
      companyId,
      {
        supplierId: lieferant.id,
        billDate: "2026-03-12",
        lines: [{ description: "Fracht", accountId: acct("5300"), quantity: "3", unitPrice: "7.77", taxCodeId: vat.id }],
      },
      { post: true },
    );
    const r = await report();
    const salesTotal = money(r.sales.net).plus(r.sales.tax);
    expect(salesTotal.toFixed(2)).toBe(money(inv.baseTotal).toFixed(2));
    expect(rows(r.sales).map((x) => x[0])).toEqual(["VAT12", "VAT5"]);
    expect(r.reconciles).toBe(true);
    expect(money(r.closing).toFixed(2)).toBe(await owed());
    expect(money(r.netTax).toFixed(2)).toBe(await owed());
  });
});

describe("tax database guards", () => {
  const rawFails = (sql: string, params: unknown[], pattern: RegExp) =>
    expect(getPool().query(sql, params)).rejects.toThrow(pattern);

  it("tax transactions are immutable and follow their journal entry", async () => {
    const { companyId, invoice, line, vat, tax } = await setup();
    const inv = await createInvoice(db, companyId, invoice([line("100", vat.id)]), { issue: true });
    const entryId = inv.journalEntry!.id;
    await rawFails("UPDATE tax_transactions SET tax = 0 WHERE invoice_id = ?", [inv.id], /tax transactions are immutable/);
    await rawFails("DELETE FROM tax_transactions WHERE invoice_id = ?", [inv.id], /cannot be deleted/);
    const insert = `INSERT INTO tax_transactions
      (company_id, tax_date, side, tax_code_id, rate, net, tax, account_id, journal_entry_id, invoice_id)
      VALUES (?, ?, 'sale', ?, ?, 10, 1.2, ?, ?, ?)`;
    await rawFails(insert, [companyId, "2026-03-11", vat.id, "12", tax, entryId, inv.id], /dated like its journal entry/);
    await rawFails(insert, [companyId, "2026-03-10", vat.id, "10", tax, entryId, inv.id], /differs from the rate of its tax code/);
    const other = await setup();
    await rawFails(insert, [companyId, "2026-03-10", other.vat.id, "12", tax, entryId, inv.id], /tax code belongs to another company/);
    await rawFails(insert, [other.companyId, "2026-03-10", other.vat.id, "12", other.tax, entryId, inv.id], /posted journal entry of the same company/);

    // Voiding without the mirror rows is refused.
    await rawFails(
      "UPDATE invoices SET status = 'void', void_entry_id = ?, voided_at = NOW(3) WHERE id = ?",
      [entryId, inv.id],
      /voiding an invoice reverses its tax transactions/,
    );
    await voidInvoice(db, companyId, inv.id, { date: "2026-03-15" });
    await rawFails(insert, [companyId, "2026-03-10", vat.id, "12", tax, entryId, inv.id], /a void document takes no more tax/);
  });

  it("a used tax code keeps its rate, and lines only take codes of their own company", async () => {
    const { companyId, invoice, line, vat } = await setup();
    const other = await setup();
    const draft = await createInvoice(db, companyId, invoice([line("100", null)]));
    await rawFails("UPDATE invoice_lines SET tax_code_id = ? WHERE invoice_id = ?", [other.vat.id, draft.id], /tax code belongs to another company/);
    await rawFails("UPDATE tax_codes SET company_id = ? WHERE id = ?", [other.companyId, vat.id], /cannot move to another company/);

    await getPool().query("UPDATE tax_codes SET rate = 13 WHERE id = ?", [vat.id]);
    await getPool().query("UPDATE tax_codes SET rate = 12 WHERE id = ?", [vat.id]);
    await createInvoice(db, companyId, invoice([line("100", vat.id)]), { issue: true });
    await rawFails("UPDATE tax_codes SET rate = 13 WHERE id = ?", [vat.id], /rate of a tax code used on posted documents cannot change/);
  });
});
