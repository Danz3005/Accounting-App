import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog, companies, journalEntries } from "@/db/schema";
import { createBankAccount, importStatement, listBankAccounts, listStatementLines, previewImport } from "@/lib/banking";
import {
  decodeStatementFile,
  detectStatementFormat,
  guessQifOptions,
  parseOfx,
  parseQif,
  parseQifDate,
} from "@/lib/banking/formats";
import { createItem, listItems } from "@/lib/catalog/items";
import { addCurrency, setRate } from "@/lib/currency";
import { buildExport } from "@/lib/exports";
import {
  groupImportRows,
  guessImportMapping,
  importedHref,
  importedMessage,
  importFields,
  importRecords,
  mapImportRows,
  readAccountType,
  type ImportKind,
  type ImportMapping,
} from "@/lib/imports";
import { agedReceivables, createCustomer, getInvoice, issueInvoice, listCustomers, listInvoices, receivablesCheck } from "@/lib/invoicing";
import { createAccount, createEntry, getEntry, LedgerError, listAccounts, listEntries, postEntry } from "@/lib/ledger";
import { listOpeningDocuments } from "@/lib/opening";
import { createSupplier, getBill, listBills, listSuppliers, payablesCheck, postBill } from "@/lib/purchasing";
import { createTaxCode } from "@/lib/tax/codes";
import { parseCsv } from "@/lib/csv";
import { readTrialBalance } from "@/lib/opening/trial-balance";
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

// An OFX 1.x file as banks write it: SGML, values without closing tags.
const OFX_SGML = `OFXHEADER:100
DATA:OFXSGML
VERSION:102
ENCODING:USASCII
CHARSET:1252

<OFX>
<SIGNONMSGSRSV1><SONRS><STATUS><CODE>0<SEVERITY>INFO</STATUS><DTSERVER>20260201120000<LANGUAGE>ENG</SONRS></SIGNONMSGSRSV1>
<BANKMSGSRSV1><STMTTRNRS><TRNUID>1<STATUS><CODE>0<SEVERITY>INFO</STATUS>
<STMTRS>
<CURDEF>USD
<BANKACCTFROM><BANKID>123456789<ACCTID>000111222333<ACCTTYPE>CHECKING</BANKACCTFROM>
<BANKTRANLIST>
<DTSTART>20260101<DTEND>20260131
<STMTTRN>
<TRNTYPE>CREDIT
<DTPOSTED>20260105120000[-5:EST]
<TRNAMT>1000.00
<FITID>2026010501
<NAME>OWNER INVESTMENT
<MEMO>Transfer &amp; deposit
</STMTTRN>
<STMTTRN>
<TRNTYPE>CHECK
<DTPOSTED>20260110
<TRNAMT>-200.00
<FITID>2026011001
<CHECKNUM>1042
<NAME>ACME PROPERTIES
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260112
<TRNAMT>-4.50
<FITID>2026011201
<NAME>COFFEE
<MEMO>COFFEE
</STMTTRN>
<STMTTRN>
<TRNTYPE>DEBIT
<DTPOSTED>20260112
<TRNAMT>-4.50
<FITID>2026011202
<NAME>COFFEE
<MEMO>COFFEE
</STMTTRN>
<STMTTRN>
<TRNTYPE>OTHER
<DTPOSTED>20260131
<TRNAMT>0.00
<FITID>2026013101
<NAME>STATEMENT NOTE
</STMTTRN>
</BANKTRANLIST>
<LEDGERBAL><BALAMT>791.00<DTASOF>20260131</LEDGERBAL>
</STMTRS>
</STMTTRNRS></BANKMSGSRSV1>
</OFX>
`;

// OFX 2.x: XML, a credit card statement, a decimal comma, CDATA.
const OFX_XML = `<?xml version="1.0" encoding="UTF-8"?>
<?OFX OFXHEADER="200" VERSION="220" SECURITY="NONE" OLDFILEUID="NONE" NEWFILEUID="NONE"?>
<OFX>
  <CREDITCARDMSGSRSV1><CCSTMTTRNRS><CCSTMTRS>
    <CURDEF>EUR</CURDEF>
    <CCACCTFROM><ACCTID>4111 1111 1111 9876</ACCTID></CCACCTFROM>
    <BANKTRANLIST>
      <DTSTART>20260201</DTSTART><DTEND>20260228</DTEND>
      <STMTTRN><TRNTYPE>DEBIT</TRNTYPE><DTPOSTED>20260203</DTPOSTED><TRNAMT>-12,30</TRNAMT><FITID>a1</FITID><NAME><![CDATA[Café <Zürich>]]></NAME></STMTTRN>
      <STMTTRN><TRNTYPE>CREDIT</TRNTYPE><DTPOSTED>20260215</DTPOSTED><TRNAMT>+50</TRNAMT><FITID>a2</FITID><MEMO>Refund</MEMO><REFNUM>R-77</REFNUM></STMTTRN>
    </BANKTRANLIST>
  </CCSTMTRS></CCSTMTTRNRS></CREDITCARDMSGSRSV1>
</OFX>`;

const QIF = `!Type:Bank
D01/05/2026
T1,000.00
POwner investment
^
D1/10'26
T-200.00
N1042
PAcme Properties
MJanuary rent
SRent
$-200.00
^
D01/12/2026
T0.00
POpening note
^
`;

describe("statement file formats", () => {
  it("tells OFX, QIF and CSV apart from the file itself", () => {
    expect(detectStatementFormat(OFX_SGML)).toBe("ofx");
    expect(detectStatementFormat(OFX_XML)).toBe("ofx");
    expect(detectStatementFormat(QIF)).toBe("qif");
    expect(detectStatementFormat("﻿!Account\nNChecking\n^\n!Type:Bank\n")).toBe("qif");
    expect(detectStatementFormat("Date,Description,Amount\n2026-01-05,Rent,-200\n")).toBe("csv");
    // A CSV cell that mentions a format is still CSV.
    expect(detectStatementFormat("Date,Description,Amount\n2026-01-05,!Type:Bank,-200\n")).toBe("csv");
  });

  it("reads an OFX 1.x (SGML) bank statement", () => {
    const s = parseOfx(OFX_SGML);
    expect(s.fileError).toBeNull();
    expect(s.errors).toEqual([]);
    expect(s.blank).toBe(1);
    expect(s.rows).toEqual([
      { row: 1, date: "2026-01-05", description: "OWNER INVESTMENT · Transfer & deposit", reference: null, amount: "1000.0000" },
      { row: 2, date: "2026-01-10", description: "ACME PROPERTIES", reference: "1042", amount: "-200.0000" },
      // Name and memo that say the same are written once.
      { row: 3, date: "2026-01-12", description: "COFFEE", reference: null, amount: "-4.5000" },
      { row: 4, date: "2026-01-12", description: "COFFEE", reference: null, amount: "-4.5000" },
    ]);
    expect(s.info).toMatchObject({
      account: "000111222333",
      currency: "USD",
      from: "2026-01-01",
      to: "2026-01-31",
      closingBalance: "791.0000",
      closingDate: "2026-01-31",
    });
  });

  it("reads an OFX 2.x (XML) credit card statement", () => {
    const s = parseOfx(OFX_XML);
    expect(s.rows).toEqual([
      { row: 1, date: "2026-02-03", description: "Café <Zürich>", reference: null, amount: "-12.3000" },
      { row: 2, date: "2026-02-15", description: "Refund", reference: "R-77", amount: "50.0000" },
    ]);
    expect(s.info.currency).toBe("EUR");
    expect(s.info.account).toBe("4111 1111 1111 9876");
  });

  it("reports OFX rows it can't read, and refuses a file with two accounts", () => {
    const broken = OFX_SGML.replace("<TRNAMT>1000.00", "<TRNAMT>1,000.00.5").replace("<DTPOSTED>20260110", "<DTPOSTED>20261340");
    expect(parseOfx(broken).errors).toEqual([
      { row: 1, message: "The amount is not a number." },
      { row: 2, message: 'The date "20261340" is not a date.' },
    ]);
    const second = OFX_SGML.slice(OFX_SGML.indexOf("<STMTRS>"), OFX_SGML.indexOf("</STMTRS>") + 9).replace("000111222333", "999");
    const two = OFX_SGML.replace("</STMTTRNRS>", `<STMTTRNRS>${second}</STMTTRNRS></STMTTRNRS>`);
    expect(parseOfx(two).fileError).toMatch(/more than one account/);
    expect(parseOfx("Date,Amount\n").fileError).toBe("This is not an OFX file.");
  });

  it("reads QIF dates in every style Quicken writes", () => {
    expect(parseQifDate("01/31/2026", "mdy")).toBe("2026-01-31");
    expect(parseQifDate("31/01/2026", "dmy")).toBe("2026-01-31");
    expect(parseQifDate("31.01.26", "dmy")).toBe("2026-01-31");
    expect(parseQifDate("1/31'26", "mdy")).toBe("2026-01-31");
    expect(parseQifDate("1/31' 6", "mdy")).toBe("2006-01-31");
    // Two-digit years without the apostrophe are 19xx from 70 on.
    expect(parseQifDate("1/31/98", "mdy")).toBe("1998-01-31");
    expect(parseQifDate("2026-01-31", "ymd")).toBe("2026-01-31");
    expect(parseQifDate("31/01/2026", "mdy")).toBeNull();
    expect(parseQifDate("2026-01-31", "dmy")).toBeNull();
    expect(parseQifDate("02/30/2026", "mdy")).toBeNull();
  });

  it("reads a QIF bank statement", () => {
    const guess = guessQifOptions(QIF);
    // Every date has a day of 12 or less: both orders fit, the user decides.
    expect(guess).toEqual({ options: { dateFormat: "mdy", decimal: "." }, ambiguous: true });
    const s = parseQif(QIF, guess.options);
    expect(s.errors).toEqual([]);
    expect(s.blank).toBe(1);
    expect(s.rows).toEqual([
      { row: 2, date: "2026-01-05", description: "Owner investment", reference: null, amount: "1000.0000" },
      { row: 6, date: "2026-01-10", description: "Acme Properties · January rent", reference: "1042", amount: "-200.0000" },
    ]);
    expect(parseQif(QIF, { dateFormat: "dmy", decimal: "." }).rows.map((r) => r.date)).toEqual(["2026-05-01", "2026-10-01"]);
  });

  it("guesses the QIF style, leaves out what is not a statement and refuses two accounts", () => {
    const european = "!Type:CCard\nD31.01.2026\nT-1.234,56\nPHotel\n^\n!Type:Invst\nD31.01.2026\nT500,00\nNBuy\n^\n!Type:Cat\nNRent\nE\n^\n";
    const guess = guessQifOptions(european);
    expect(guess).toEqual({ options: { dateFormat: "dmy", decimal: "," }, ambiguous: false });
    const s = parseQif(european, guess.options);
    expect(s.rows).toEqual([{ row: 2, date: "2026-01-31", description: "Hotel", reference: null, amount: "-1234.5600" }]);
    expect(s.info.notes).toEqual(["Investment transactions in the file are left out."]);

    expect(parseQif("!Type:Bank\nD13/13/2026\nT5\n^\nDxx\nTabc\n^\n", { dateFormat: "mdy", decimal: "." }).errors).toEqual([
      { row: 2, message: 'The date "13/13/2026" doesn\'t fit the date format.' },
      { row: 5, message: "The amount is not a number." },
    ]);

    const account = (name: string) => `!Account\nN${name}\nTBank\n^\n!Type:Bank\nD01/05/2026\nT10.00\n^\n`;
    expect(parseQif(account("Checking"), { dateFormat: "mdy", decimal: "." }).rows).toHaveLength(1);
    expect(parseQif(account("Checking") + account("Savings"), { dateFormat: "mdy", decimal: "." }).fileError).toMatch(
      /more than one account/,
    );
  });

  it("decodes Windows-1252 files that are not UTF-8", () => {
    expect(decodeStatementFile(new TextEncoder().encode("Café"))).toBe("Café");
    expect(decodeStatementFile(new Uint8Array([0x43, 0x61, 0x66, 0xe9]))).toBe("Café");
  });
});

describe("importing OFX and QIF statements", () => {
  async function setup() {
    const ctx = await freshCompany();
    const bank = (await listBankAccounts(db, ctx.companyId)).find((b) => b.accountId === ctx.cash)!;
    const rows = () => listStatementLines(db, ctx.companyId, bank.id, { filter: "all" });
    return { ...ctx, bank, rows };
  }

  it("imports an OFX file without a mapping and skips it the second time", async () => {
    const { companyId, bank, rows } = await setup();
    const preview = await previewImport(db, companyId, bank.id, { text: OFX_SGML, mapping: null });
    expect(preview).toMatchObject({ format: "ofx", newCount: 4, duplicateCount: 0, blankCount: 1 });

    const first = await importStatement(db, companyId, bank.id, { fileName: "january.ofx", text: OFX_SGML, mapping: null });
    expect(first).toMatchObject({ imported: 4, skipped: 0 });
    const lines = await rows();
    expect(lines.map((l) => l.amount).sort()).toEqual(["-200.0000", "-4.5000", "-4.5000", "1000.0000"]);
    expect(lines.find((l) => l.reference === "1042")?.description).toBe("ACME PROPERTIES");
    // The CSV mapping of the account is left alone.
    expect((await listBankAccounts(db, companyId)).find((b) => b.id === bank.id)?.csvMapping ?? null).toBeNull();

    // The same file again adds nothing, the two identical coffees included.
    expect(await importStatement(db, companyId, bank.id, { fileName: "january.ofx", text: OFX_SGML, mapping: null })).toMatchObject({
      importId: null,
      imported: 0,
      skipped: 4,
    });
    expect(await rows()).toHaveLength(4);
  });

  it("refuses an OFX file in another currency, or one with a row it can't read", async () => {
    const { companyId, bank, rows } = await setup();
    const err = await expectLedgerError(
      importStatement(db, companyId, bank.id, { fileName: "card.ofx", text: OFX_XML, mapping: null }),
      "VALIDATION",
    );
    expect(err.message).toBe("The file is in EUR, but this bank account is in USD. Choose the EUR account.");
    await expectLedgerError(previewImport(db, companyId, bank.id, { text: OFX_XML, mapping: null }), "VALIDATION");

    const broken = OFX_SGML.replace("<TRNAMT>-200.00", "<TRNAMT>two hundred");
    const bad = await expectLedgerError(
      importStatement(db, companyId, bank.id, { fileName: "january.ofx", text: broken, mapping: null }),
      "VALIDATION",
    );
    expect(bad.message).toBe("Nothing was imported. Row 2: The amount is not a number.");
    expect(await rows()).toHaveLength(0);
  });

  it("imports a QIF file once told how its dates are written", async () => {
    const { companyId, bank, rows } = await setup();
    // QIF doesn't describe itself: the date and number style is required.
    await expectLedgerError(importStatement(db, companyId, bank.id, { fileName: "january.qif", text: QIF, mapping: null }), "VALIDATION");
    const done = await importStatement(db, companyId, bank.id, {
      fileName: "january.qif",
      text: QIF,
      mapping: { dateFormat: "mdy", decimal: "." },
    });
    expect(done).toMatchObject({ imported: 2, skipped: 0 });
    expect((await rows()).map((l) => [l.date, l.amount]).sort()).toEqual([
      ["2026-01-05", "1000.0000"],
      ["2026-01-10", "-200.0000"],
    ]);
  });
});

describe("importing lists from CSV", () => {
  const has = { multiCurrency: false, inventory: false };
  const mappingFor = (kind: "customers" | "suppliers" | "items" | "accounts", text: string): ImportMapping =>
    guessImportMapping(importFields(kind, has), parseCsv(text));

  it("guesses the columns from their names and maps the rows", () => {
    const text = 'Name,Email,Phone,Billing address,Tax ID,Active\n"Acme, Inc.",AP@Acme.test,555-0100,"1 Main St\nSpringfield",TX-1,yes\n,,,,,\n,orphan@x.test,,,,\n';
    const fields = importFields("customers", has);
    const mapping = guessImportMapping(fields, parseCsv(text));
    expect(mapping).toEqual({
      hasHeader: true,
      decimal: ".",
      dateFormat: "ymd",
      columns: { name: 0, email: 1, phone: 2, address: 3, taxId: 4 },
    });
    const mapped = mapImportRows(fields, parseCsv(text), mapping);
    expect(mapped.rows).toEqual([
      {
        row: 2,
        values: { name: "Acme, Inc.", email: "AP@Acme.test", phone: "555-0100", address: "1 Main St\nSpringfield", taxId: "TX-1" },
      },
    ]);
    // A blank row is left out; a row without a name is an error.
    expect(mapped.errors).toEqual([{ row: 4, message: "The name is missing." }]);

    // The export's own headers map themselves, and "Unit" is not mistaken for the price.
    const items = guessImportMapping(importFields("items", { multiCurrency: false, inventory: true }), [
      ["SKU", "Name", "Unit", "Sale price", "Tax code", "Tax %", "Track stock", "On hand", "Stock value", "Reorder level", "Active"],
    ]);
    expect(items.columns).toEqual({
      sku: 0,
      name: 1,
      description: null,
      salePrice: 3,
      unit: 2,
      taxCode: 4,
      taxRate: 5,
      revenueAccount: null,
      trackStock: 6,
      reorderLevel: 9,
    });
    // Currency and stock columns are only offered to companies that use them.
    expect(importFields("customers", has).map((f) => f.key)).not.toContain("currency");
    expect(importFields("items", has).map((f) => f.key)).not.toContain("trackStock");

    // Without column names the first column is the name.
    expect(guessImportMapping(fields, [["Acme", "ap@acme.test"]])).toMatchObject({ hasHeader: false, columns: { name: 0 } });
  });

  it("imports customers, skips the ones already there and writes them like typed ones", async () => {
    const { companyId } = await freshCompany();
    await createCustomer(db, companyId, { name: "Existing Ltd" });
    const text = "Name,Email,Phone\nAcme Inc,AP@Acme.test,555-0100\nexisting ltd,,\nBeta LLC,,\nACME INC,,\n";
    const mapping = mappingFor("customers", text);

    const check = await importRecords(db, companyId, "customers", { text, mapping }, { dryRun: true });
    expect(check).toEqual({ imported: 2, skipped: 2, errors: [], notes: [] });
    // The check changed nothing.
    expect(await listCustomers(db, companyId)).toHaveLength(1);

    const done = await importRecords(db, companyId, "customers", { fileName: "customers.csv", text, mapping });
    expect(done).toEqual({ imported: 2, skipped: 2, errors: [], notes: [] });
    const list = await listCustomers(db, companyId);
    expect(list.map((c) => c.name)).toEqual(["Acme Inc", "Beta LLC", "Existing Ltd"]);
    expect(list[0]).toMatchObject({ email: "ap@acme.test", phone: "555-0100", currency: null, isActive: true });

    const audit = await db.select().from(auditLog).where(eq(auditLog.companyId, companyId));
    expect(audit.filter((a) => a.entityType === "customer" && a.action === "create")).toHaveLength(3);
    expect(audit.find((a) => a.action === "import_customers")?.details).toMatchObject({
      fileName: "customers.csv",
      imported: 2,
      skipped: 2,
    });

    // The same file again adds nothing.
    expect(await importRecords(db, companyId, "customers", { text, mapping })).toEqual({ imported: 0, skipped: 4, errors: [], notes: [] });
    expect(await listCustomers(db, companyId)).toHaveLength(3);
  });

  it("imports nothing when a row breaks a rule, and names every such row", async () => {
    const { companyId } = await freshCompany();
    const text = "Name,Email,Payment terms (days),Currency\nGood Supplies,,14,\nBad Email,not-an-email,,\nLong Terms,,900,\nNo Name Currency,,,EUR\n";
    const fields = importFields("suppliers", { multiCurrency: true, inventory: false });
    const mapping = guessImportMapping(fields, parseCsv(text));
    expect(mapping.columns).toMatchObject({ name: 0, email: 1, paymentTermsDays: 2 });

    // The company has no foreign currency, so the currency column is not read at all.
    const check = await importRecords(db, companyId, "suppliers", { text, mapping }, { dryRun: true });
    expect(check.imported).toBe(2);
    expect(check.errors).toEqual([
      { row: 3, message: "Enter a valid email address" },
      { row: 4, message: "Payment terms can be at most 365 days" },
    ]);

    const err = await expectLedgerError(importRecords(db, companyId, "suppliers", { text, mapping }), "VALIDATION");
    expect(err.message).toBe(
      "Nothing was imported. Row 3: Enter a valid email address Row 4: Payment terms can be at most 365 days",
    );
    expect(await listSuppliers(db, companyId)).toHaveLength(0);

    const fixed = "Name,Payment terms (days)\nGood Supplies,14\nDefault Terms,\n";
    await importRecords(db, companyId, "suppliers", { text: fixed, mapping: mappingFor("suppliers", fixed) });
    expect((await listSuppliers(db, companyId)).map((s) => [s.name, s.paymentTermsDays])).toEqual([
      ["Default Terms", 30],
      ["Good Supplies", 14],
    ]);
  });

  it("imports items with their tax code and revenue account looked up by code", async () => {
    const { companyId, revenue } = await freshCompany();
    const vat = await createTaxCode(db, companyId, { code: "VAT20", name: "VAT 20%", rate: "20" });
    const text = [
      "SKU,Name,Unit,Sale price,Tax code,Tax %,Account",
      'W-1,Widget,each,"1,250.50",vat20,,4020',
      ",Consulting hour,hour,$90,,10%,",
      "W-1,Widget again,,,,,",
      ",widget,,,,,",
    ].join("\n");
    const mapping = mappingFor("items", text);
    expect(mapping.columns).toMatchObject({ sku: 0, name: 1, unit: 2, salePrice: 3, taxCode: 4, taxRate: 5, revenueAccount: 6 });

    const done = await importRecords(db, companyId, "items", { text, mapping });
    // The second W-1 (same SKU) and the second widget (same name) are the same items.
    expect(done).toEqual({ imported: 2, skipped: 2, errors: [], notes: [] });
    const list = await listItems(db, companyId);
    expect(list.map((i) => i.name)).toEqual(["Consulting hour", "Widget"]);
    expect(list[1]).toMatchObject({
      sku: "W-1",
      unit: "each",
      salePrice: "1250.5000",
      taxCodeId: vat.id,
      taxRate: "20.0000",
      revenueAccountId: revenue,
      trackStock: false,
    });
    expect(list[0]).toMatchObject({ sku: null, unit: "hour", salePrice: "90.0000", taxCodeId: null, taxRate: "10.0000" });

    const bad = "Name,Sale price,Tax code,Account\nGadget,abc,,\nGizmo,5,NOPE,\nThing,5,,9999\nAsset item,5,,1020\n";
    const check = await importRecords(db, companyId, "items", { text: bad, mapping: mappingFor("items", bad) }, { dryRun: true });
    expect(check.imported).toBe(0);
    expect(check.errors.map((e) => [e.row, e.message])).toEqual([
      [2, 'The sale price "abc" is not a number.'],
      [3, 'There is no tax code "NOPE". Add it under Settings → Tax codes first.'],
      [4, 'There is no account with the code "9999".'],
      [5, expect.stringMatching(/must be an active, postable income account/)],
    ]);
    expect(await listItems(db, companyId)).toHaveLength(2);
  });

  it("refuses files it can't use", async () => {
    const { companyId } = await freshCompany();
    const mapping: ImportMapping = { hasHeader: true, decimal: ".", dateFormat: "ymd", columns: { name: 0 } };
    await expectLedgerError(importRecords(db, companyId, "customers", { text: "  ", mapping }), "VALIDATION");
    await expectLedgerError(importRecords(db, companyId, "customers", { text: "Name\n", mapping }), "VALIDATION");
    await expectLedgerError(importRecords(db, companyId, "customers", { text: "Name\nAcme\n", mapping: null }), "VALIDATION");
    await expectLedgerError(
      importRecords(db, companyId, "customers", { text: "Name\nAcme\n", mapping: { ...mapping, columns: { name: null } } }),
      "VALIDATION",
    );
    const long = `Name\n${Array.from({ length: 2001 }, (_, i) => `Customer ${i}`).join("\n")}\n`;
    const err = await expectLedgerError(importRecords(db, companyId, "customers", { text: long, mapping }), "VALIDATION");
    expect(err.message).toMatch(/more than 2000 rows/);
  });

  it("says what an import did", () => {
    expect(importedMessage("customers", { imported: "3", skipped: "1" })).toBe("Imported 3 customers. 1 already there was skipped.");
    expect(importedMessage("items", { imported: "1" })).toBe("Imported 1 item.");
    expect(importedMessage("suppliers", { imported: "0", skipped: "4" })).toBe("Nothing new: every supplier in that file is already here.");
    expect(importedMessage("suppliers", {})).toBeNull();
    expect(importedMessage("suppliers", { imported: "<script>" })).toBeNull();
    expect(importedMessage("accounts", { imported: "6", skipped: "3" })).toBe("Imported 6 accounts. 3 already there were skipped.");
  });
});

describe("importing the chart of accounts", () => {
  const has = { multiCurrency: false, inventory: false };
  const fields = importFields("accounts", has);
  const mappingFor = (text: string): ImportMapping => guessImportMapping(fields, parseCsv(text));
  /** The chart as code → what the import can set. */
  const chart = async (companyId: number) => {
    const all = await listAccounts(db, companyId);
    const codeOf = new Map(all.map((a) => [a.id, a.code]));
    return new Map(
      all.map((a) => [
        a.code,
        { name: a.name, type: a.type, parent: a.parentId ? codeOf.get(a.parentId) : null, header: !a.isPostable, cashFlow: a.cashFlowCategory, description: a.description },
      ]),
    );
  };

  it("reads account types as this app and other systems write them", () => {
    const read = (names: string[]) => [...new Set(names.map(readAccountType))];
    expect(read(["Asset", "assets", "Bank", "Fixed Asset", "Other Current Asset", "Accounts Receivable", "Inventory", "Prepayment"])).toEqual(["asset"]);
    expect(read(["Liability", "Accounts Payable", "Credit Card", "Long Term Liability", "Deferred Revenue", "Sales Tax Payable"])).toEqual(["liability"]);
    expect(read(["Equity", "Owner's Capital", "Retained Earnings", "Stockholders' Equity"])).toEqual(["equity"]);
    expect(read(["Income", "Revenue", "Sales", "Other Income"])).toEqual(["income"]);
    expect(read(["Expense", "Cost of Goods Sold", "Cost of Sales", "Direct Costs", "Overhead", "Depreciation", "Other Expense"])).toEqual(["expense"]);
    expect(read(["", "Sundry", "Misc"])).toEqual([null]);
  });

  it("guesses the columns of its own export, of other systems' files and of a file without column names", () => {
    expect(guessImportMapping(fields, [["Code", "Name", "Type", "Parent code", "Header", "Cash flow", "Description", "Active"]])).toEqual({
      hasHeader: true,
      decimal: ".",
      dateFormat: "ymd",
      columns: { code: 0, name: 1, type: 2, parentCode: 3, header: 4, cashFlow: 5, description: 6 },
    });
    // Starred column names, and "Account" for the name next to a number column.
    expect(guessImportMapping(fields, [["*Code", "*Name", "*Type", "Description"]]).columns).toMatchObject({ code: 0, name: 1, type: 2, description: 3 });
    expect(guessImportMapping(fields, [["Account", "Type", "Accnt. #", "Description"]]).columns).toMatchObject({ name: 0, type: 1, code: 2 });
    expect(guessImportMapping(fields, [["1000", "Assets", "Asset"]])).toMatchObject({ hasHeader: false, columns: { code: 0, name: 1, type: 2 } });
    // Without a type the row can't be read.
    const mapped = mapImportRows(fields, [["Code", "Name", "Type"], ["6000", "Marketing", ""], ["", "No code", "Expense"]], mappingFor("Code,Name,Type\n"));
    expect(mapped.errors).toEqual([
      { row: 2, message: "The type is missing." },
      { row: 3, message: "The code is missing." },
    ]);
  });

  const text = [
    "Code,Name,Type,Parent code,Header,Cash flow,Description",
    "1310,Prepaid Insurance,Current Asset,1300,,,Paid a year ahead", // its parent comes later
    "1300,Prepayments,Asset,1000,yes,,",
    "2600,Vehicle Loan,Long Term Liability,2000,no,,",
    "1600,Vehicles,Fixed Asset,1000,,,",
    "1610,Goodwill,Asset,1000,,Investing,",
    "6000,Marketing,Expense,,,Operating,", // no parent; a cash flow category means nothing on an expense
    "1010,Petty Cash,Asset,1000,,,", // here already, as Cash on Hand
    "5100,rent expense,Expense,5000,,,", // here already, same name
    "1310,Prepaid again,Asset,1300,,,", // twice in the file
  ].join("\n");

  it("adds accounts under their parents in any order, and skips the codes already there", async () => {
    const { companyId } = await freshCompany();
    const before = await chart(companyId);
    const mapping = mappingFor(text);
    const note = { row: 8, message: '1010 is "Cash on Hand" here and "Petty Cash" in the file. It is left as it is.' };

    const check = await importRecords(db, companyId, "accounts", { text, mapping }, { dryRun: true });
    expect(check).toEqual({ imported: 6, skipped: 3, errors: [], notes: [note] });
    // The check changed nothing.
    expect(await chart(companyId)).toEqual(before);

    const done = await importRecords(db, companyId, "accounts", { fileName: "chart.csv", text, mapping });
    expect(done).toEqual({ imported: 6, skipped: 3, errors: [], notes: [note] });
    const after = await chart(companyId);
    expect(after.size).toBe(before.size + 6);
    // The same defaults as an account typed into the form.
    expect(after.get("1300")).toEqual({ name: "Prepayments", type: "asset", parent: "1000", header: true, cashFlow: "operating", description: null });
    expect(after.get("1310")).toEqual({ name: "Prepaid Insurance", type: "asset", parent: "1300", header: false, cashFlow: "operating", description: "Paid a year ahead" });
    expect(after.get("2600")).toMatchObject({ type: "liability", parent: "2000", header: false, cashFlow: "financing" });
    expect(after.get("1600")).toMatchObject({ type: "asset", cashFlow: "investing" });
    expect(after.get("1610")).toMatchObject({ cashFlow: "investing" });
    expect(after.get("6000")).toEqual({ name: "Marketing", type: "expense", parent: null, header: false, cashFlow: null, description: null });
    // Nothing that was there has changed.
    expect(after.get("1010")).toEqual(before.get("1010"));
    expect(after.get("5100")).toEqual(before.get("5100"));

    const audit = await db.select().from(auditLog).where(eq(auditLog.companyId, companyId));
    expect(audit.filter((a) => a.entityType === "account" && a.action === "create")).toHaveLength(before.size + 6);
    expect(audit.find((a) => a.action === "import_accounts")?.details).toMatchObject({ fileName: "chart.csv", imported: 6, skipped: 3 });

    // The same file again adds nothing.
    const again = await importRecords(db, companyId, "accounts", { text, mapping });
    expect(again).toMatchObject({ imported: 0, skipped: 9, errors: [] });
    expect((await chart(companyId)).size).toBe(before.size + 6);
  });

  it("imports nothing when a row can't be saved, and says why for each", async () => {
    const { companyId } = await freshCompany();
    const before = await chart(companyId);
    const bad = [
      "Code,Name,Type,Parent code,Header,Cash flow",
      "7000,Mystery,Sundry,,,",
      "1200,Prepaid Rent,Expense,,,", // 1200 is Inventory, an asset
      "1000,Assets,Asset,,no,", // 1000 is a header
      "7100,Orphan,Expense,7999,,",
      "7200,Under cash,Asset,1010,,", // 1010 is not a header
      "7300,Wrong family,Expense,1000,,",
      "7400,Loop A,Expense,7500,yes,",
      "7500,Loop B,Expense,7400,yes,",
      "7600,Itself,Expense,7600,yes,",
      "bad code!,Bad,Expense,,,",
      "7700,Child of mystery,Expense,7000,,",
      "7800,Flow,Asset,1000,,Sideways",
      "7900,Maybe,Asset,1000,perhaps,",
      "8000,Fine,Expense,5000,,",
      ",No code,Expense,,,",
    ].join("\n");
    const mapping = mappingFor(bad);
    const check = await importRecords(db, companyId, "accounts", { text: bad, mapping }, { dryRun: true });
    expect(check.imported).toBe(1);
    expect(check.errors.map((e) => [e.row, e.message])).toEqual([
      [2, 'The type "Sundry" is not one of Asset, Liability, Equity, Income or Expense.'],
      [3, "1200 Inventory is already here as Asset; the file has 1200 as Expense. Give it another code in the file."],
      [4, "1000 Assets is already here as a header; the file has it as an account you post to. Give it another code in the file."],
      [5, 'There is no account with the code "7999" to put it under.'],
      [6, "The parent must be a header (non-postable) account."],
      [7, "An account must have the same type as its parent."],
      [8, "Its parent 7500 can't be imported (see row 9)."],
      [9, "Account 7500 is under 7400, which is under it in turn. Check the parent codes."],
      [10, "Account 7600 is under 7600, which is under it in turn. Check the parent codes."],
      [11, "Code may contain letters, digits, dots and dashes"],
      [12, "Its parent 7000 can't be imported (see row 2)."],
      [13, 'Cash flow "Sideways" must be Operating, Investing or Financing.'],
      [14, 'Header "perhaps" must be yes or no.'],
      [16, "The code is missing."],
    ]);
    const err = await expectLedgerError(importRecords(db, companyId, "accounts", { text: bad, mapping }), "VALIDATION");
    expect(err.message).toMatch(/^Nothing was imported\. Row 2: .+\(and 9 more\)$/);
    expect(await chart(companyId)).toEqual(before);

    // All three columns are needed.
    const missing = await expectLedgerError(
      importRecords(db, companyId, "accounts", { text: "Code,Name\n8000,Fine\n", mapping: mappingFor("Code,Name\n8000,Fine\n") }),
      "VALIDATION",
    );
    expect(missing.message).toBe("Choose which column holds the type.");
  });

  it("exports the chart so that another company can import it", async () => {
    const from = await freshCompany();
    await importRecords(db, from.companyId, "accounts", { text, mapping: mappingFor(text) });
    const file = await buildExport("accounts", {
      db,
      companyId: from.companyId,
      companyName: "Test Co",
      canViewAudit: false,
      inventory: false,
      params: new URLSearchParams(),
    });
    expect(file.filename).toMatch(/chart-of-accounts.*\.csv$/);
    const lines = file.csv.split("\r\n");
    expect(lines[0]).toBe("﻿Code,Name,Type,Parent code,Header,Cash flow,Description,Active");
    expect(lines).toContain("1000,Assets,Asset,,yes,Operating,,yes");
    expect(lines).toContain("1310,Prepaid Insurance,Asset,1300,no,Operating,Paid a year ahead,yes");
    expect(lines).toContain("6000,Marketing,Expense,,no,,,yes");

    // As the browser hands it over: decoded, without the byte order mark.
    const exported = decodeStatementFile(new TextEncoder().encode(file.csv).buffer as ArrayBuffer);
    const to = await freshCompany();
    const mapping = mappingFor(exported);
    const starter = (await chart(to.companyId)).size;
    expect(await importRecords(db, to.companyId, "accounts", { text: exported, mapping })).toEqual({ imported: 6, skipped: starter, errors: [], notes: [] });
    expect(await chart(to.companyId)).toEqual(await chart(from.companyId));
    expect(await importRecords(db, to.companyId, "accounts", { text: exported, mapping })).toMatchObject({ imported: 0, skipped: starter + 6 });
  });
});

describe("importing documents from CSV", () => {
  const has = { multiCurrency: false, inventory: false };
  const mappingFor = (kind: ImportKind, text: string): ImportMapping => guessImportMapping(importFields(kind, has), parseCsv(text));
  const run = (companyId: number, kind: ImportKind, text: string, opts: { dryRun?: boolean; openingDate?: string } = {}) =>
    importRecords(db, companyId, kind, { fileName: `${kind}.csv`, text, mapping: mappingFor(kind, text), openingDate: opts.openingDate }, { dryRun: opts.dryRun });
  const issues = (r: { errors: Array<{ row: number; message: string }> }) => r.errors.map((e) => [e.row, e.message]);
  const audits = async (companyId: number, action: string) =>
    (await db.select().from(auditLog).where(eq(auditLog.companyId, companyId))).filter((a) => a.action === action);
  const entryCount = async (companyId: number) =>
    (await db.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.companyId, companyId))).length;

  it("puts rows with one number into one document and guesses how dates are written", () => {
    const fields = importFields("invoices", has);
    const text = [
      "Invoice No,Customer,Invoice date,Due date,Description,Qty,Unit price,Tax %,Account,Notes",
      "INV-1,Acme,31/01/2026,15/02/2026,Design,2,100,10,4020,Thanks",
      "INV-1,,,,Hosting,1,50,,4020,",
      "INV-2,Globex,05/02/2026,,Advice,1,80,,4020,",
      "inv-1,ACME,31/01/2026,,Extras,1,5,,4020,",
    ].join("\n");
    const mapping = guessImportMapping(fields, parseCsv(text));
    expect(mapping).toEqual({
      hasHeader: true,
      decimal: ".",
      dateFormat: "dmy",
      columns: {
        number: 0, customer: 1, issueDate: 2, dueDate: 3, item: null, description: 4, quantity: 5,
        unitPrice: 6, taxCode: null, taxRate: 7, revenueAccount: 8, notes: 9,
      },
    });
    // Month first is only chosen when the dates say so; a file that can't tell is read day first.
    expect(guessImportMapping(fields, [["Invoice", "Customer", "Date"], ["1", "A", "01/31/2026"]]).dateFormat).toBe("mdy");
    expect(guessImportMapping(fields, [["Invoice", "Customer", "Date"], ["1", "A", "03/04/2026"]]).dateFormat).toBe("dmy");
    expect(guessImportMapping(fields, [["Invoice", "Customer", "Date"], ["1", "A", "31 Jan 2026"]]).dateFormat).toBe("dmony");

    const mapped = mapImportRows(fields, parseCsv(text), mapping);
    expect(mapped.errors).toEqual([]);
    const grouped = groupImportRows("invoices", fields, mapped.rows);
    expect(grouped.errors).toEqual([]);
    expect(grouped.documents.map((d) => [d.row, d.number, d.header.customer, d.header.issueDate, d.header.dueDate, d.header.notes, d.lines.map((l) => l.row)])).toEqual([
      [2, "INV-1", "Acme", "31/01/2026", "15/02/2026", "Thanks", [2, 3, 5]],
      [4, "INV-2", "Globex", "05/02/2026", "", "", [4]],
    ]);

    // A row that disagrees with its document, a document without a customer, and a row without a number.
    const bad = mapImportRows(
      fields,
      parseCsv("Invoice No,Customer,Invoice date,Description\nA,Acme,2026-01-05,One\nA,Globex,,Two\nB,,2026-01-06,Three\n,Acme,2026-01-07,Four\n"),
      mappingFor("invoices", "Invoice No,Customer,Invoice date,Description\n"),
    );
    expect(bad.errors).toEqual([{ row: 5, message: "The invoice number is missing." }]);
    const badGroups = groupImportRows("invoices", fields, bad.rows);
    expect(badGroups.documents).toEqual([]);
    expect(badGroups.errors).toEqual([
      { row: 3, message: 'Customer "Globex" is not the "Acme" that row 2 gives for invoice A. Rows with the same number are one invoice.' },
      { row: 4, message: "The customer is missing." },
    ]);

    // Two suppliers may use the same invoice number: those are two bills.
    const billFields = importFields("bills", has);
    const bills = mapImportRows(
      billFields,
      parseCsv("Supplier invoice,Supplier,Bill date,Description,Unit price,Account\n77,Power Co,2026-01-05,Power,10,5100\n77,,,More power,5,5100\n77,Water Co,2026-01-06,Water,7,5100\n"),
      mappingFor("bills", "Supplier invoice,Supplier,Bill date,Description,Unit price,Account\n"),
    );
    expect(groupImportRows("bills", billFields, bills.rows).documents.map((d) => [d.header.supplier, d.lines.length])).toEqual([
      ["Power Co", 2],
      ["Water Co", 1],
    ]);
  });

  it("imports invoices as drafts, fills blanks from the item and skips them the second time", async () => {
    const { companyId, revenue } = await freshCompany();
    const acme = await createCustomer(db, companyId, { name: "Acme" });
    await createCustomer(db, companyId, { name: "Globex" });
    const vat = await createTaxCode(db, companyId, { code: "VAT20", name: "VAT 20%", rate: "20" });
    const item = await createItem(db, companyId, { sku: "CONS", name: "Consulting", description: "Consulting hour", salePrice: "90", taxCodeId: vat.id, revenueAccountId: revenue });
    const entriesBefore = await entryCount(companyId);

    const text = [
      "Invoice number,Customer,Issue date,Due date,Item,Description,Quantity,Unit price,Tax code,Tax %,Revenue account,Notes",
      "OLD-1,acme,2026-01-05,2026-02-04,,Design work,2,100.00,,10%,4020,Thank you",
      "OLD-1,,,,CONS,,3,,,,,",
      "OLD-2,Globex,2026-01-06,,consulting,Workshop,,120,,0,,",
    ].join("\n");
    const check = await run(companyId, "invoices", text, { dryRun: true });
    expect(check).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    expect(await listInvoices(db, companyId, { filter: "all", today: "2026-01-10" })).toEqual([]);

    expect(await run(companyId, "invoices", text)).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    const list = await listInvoices(db, companyId, { filter: "all", today: "2026-01-10" });
    expect(list.map((i) => [i.reference, i.status, i.invoiceNumber, i.customerName, i.total]).sort()).toEqual([
      ["OLD-1", "draft", null, "Acme", "544.0000"],
      ["OLD-2", "draft", null, "Globex", "120.0000"],
    ]);
    const first = await getInvoice(db, companyId, list.find((i) => i.reference === "OLD-1")!.id);
    expect(first).toMatchObject({ issueDate: "2026-01-05", dueDate: "2026-02-04", notes: "Thank you", subtotal: "470.0000", taxTotal: "74.0000" });
    expect(first.customer.id).toBe(acme.id);
    expect(first.lines.map((l) => [l.description, l.quantity, l.unitPrice, l.taxRate, l.taxCodeId, l.revenueAccountId, l.itemId])).toEqual([
      ["Design work", "2.0000", "100.0000", "10.0000", null, revenue, null],
      // Everything the row left blank comes from the item.
      ["Consulting hour", "3.0000", "90.0000", "20.0000", vat.id, revenue, item.id],
    ]);
    const second = await getInvoice(db, companyId, list.find((i) => i.reference === "OLD-2")!.id);
    // Due on the issue date, one unit, and the row's own tax (0) instead of the item's code.
    expect(second).toMatchObject({ issueDate: "2026-01-06", dueDate: "2026-01-06" });
    expect(second.lines.map((l) => [l.description, l.quantity, l.unitPrice, l.taxRate, l.taxCodeId, l.itemId])).toEqual([
      ["Workshop", "1.0000", "120.0000", "0.0000", null, item.id],
    ]);

    // Drafts only: no journal entry, and no invoice number was taken.
    expect(await entryCount(companyId)).toBe(entriesBefore);
    const [company] = await db.select({ next: companies.nextInvoiceNumber }).from(companies).where(eq(companies.id, companyId));
    expect(company.next).toBe(1);
    expect((await audits(companyId, "import_invoices")).map((a) => a.details)).toEqual([{ fileName: "invoices.csv", imported: 2, skipped: 0 }]);

    // The drafts are ordinary: one issues as usual.
    expect((await issueInvoice(db, companyId, first.id)).status).toBe("issued");

    // Importing again adds nothing, issued or not; a new invoice in the same file is added.
    expect(await run(companyId, "invoices", text)).toMatchObject({ imported: 0, skipped: 2 });
    expect(await run(companyId, "invoices", `${text}\nOLD-3,Acme,2026-01-07,,,Extra,1,5,,,4020,`)).toMatchObject({ imported: 1, skipped: 2 });
    expect(await listInvoices(db, companyId, { filter: "all", today: "2026-01-10" })).toHaveLength(3);
  });

  it("imports no invoice when a row can't be saved, and names every such row", async () => {
    const { companyId } = await freshCompany();
    await createCustomer(db, companyId, { name: "Acme" });
    await createCustomer(db, companyId, { name: "Twin" });
    await createCustomer(db, companyId, { name: "twin" });
    const text = [
      "Invoice number,Customer,Issue date,Item,Description,Quantity,Unit price,Tax code,Revenue account",
      "A-1,Acme,2026-01-05,,Fine,1,10,,4020",
      "A-2,Nobody,2026-01-05,,Work,1,10,,4020",
      "A-3,Twin,2026-01-05,,Work,1,10,,4020",
      "A-4,Acme,05/01/2026,,Work,1,10,,4020",
      "A-5,Acme,2026-01-05,NOPE,Work,1,10,,4020",
      "A-5,,,,Work,abc,10,,4020",
      "A-5,,,,Work,1,10,VAT99,4020",
      "A-5,,,,Work,1,10,,9999",
      "A-6,Acme,2026-01-05,,,1,10,,4020",
      "A-6,,,,Work,0,10,,4020",
      "A-6,,,,Work,1,10,,",
      "A-7,Acme,2026-01-05,,Work,1,10,,5100",
      "A-8,Acme,2026-01-05,,,,,,",
    ].join("\n");
    const check = await run(companyId, "invoices", text, { dryRun: true });
    expect(check.imported).toBe(1);
    expect(issues(check)).toEqual([
      [3, 'There is no customer called "Nobody". Add or import your customers first.'],
      [4, 'More than one customer is called "Twin". Rename one of them, or enter this by hand.'],
      [5, 'The issue date "05/01/2026" doesn\'t fit the date format chosen: Year - Month - Day (2026-01-31).'],
      [6, 'There is no product or service with the SKU or name "NOPE".'],
      [7, 'The quantity "abc" is not a number.'],
      [8, 'There is no tax code "VAT99". Add it under Settings → Tax codes first.'],
      [9, 'There is no account with the code "9999".'],
      [10, "Enter a description."],
      [11, "Quantity must be a positive number (up to 4 decimals)."],
      [12, "Choose a revenue account."],
      [13, expect.stringMatching(/5100/)],
      [14, "Invoice A-8 has no lines: give it a description and a price, or an item."],
    ]);
    const err = await expectLedgerError(run(companyId, "invoices", text), "VALIDATION");
    expect(err.message).toMatch(/^Nothing was imported\. Row 3: There is no customer called "Nobody"/);
    expect(await listInvoices(db, companyId, { filter: "all", today: "2026-01-10" })).toEqual([]);
    expect(await audits(companyId, "import_invoices")).toEqual([]);
  });

  it("imports bills as drafts, due by the supplier's terms, and skips a supplier invoice already entered", async () => {
    const { companyId, rent } = await freshCompany();
    const power = await createSupplier(db, companyId, { name: "Power Co", paymentTermsDays: 14 });
    await createSupplier(db, companyId, { name: "Water Co" });
    const entriesBefore = await entryCount(companyId);
    const text = [
      "Supplier invoice,Supplier,Bill date,Due date,Description,Quantity,Unit price,Account,Tax %",
      "77,Power Co,2026-01-05,,Electricity,,200.00,5100,10",
      "77,,,,Standing charge,2,15,5100,",
      "77,Water Co,2026-01-06,2026-01-31,Water,1,40,5100,",
    ].join("\n");
    expect(await run(companyId, "bills", text, { dryRun: true })).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    expect(await listBills(db, companyId, { filter: "all", today: "2026-01-10" })).toEqual([]);

    expect(await run(companyId, "bills", text)).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    const list = await listBills(db, companyId, { filter: "all", today: "2026-01-10" });
    expect(list.map((b) => [b.supplierName, b.supplierReference, b.status, b.billNumber, b.dueDate, b.total]).sort()).toEqual([
      ["Power Co", "77", "draft", null, "2026-01-19", "250.0000"],
      ["Water Co", "77", "draft", null, "2026-01-31", "40.0000"],
    ]);
    const bill = await getBill(db, companyId, list.find((b) => b.supplierId === power.id)!.id);
    expect(bill.lines.map((l) => [l.description, l.quantity, l.unitPrice, l.taxRate, l.accountId])).toEqual([
      ["Electricity", "1.0000", "200.0000", "10.0000", rent],
      ["Standing charge", "2.0000", "15.0000", "0.0000", rent],
    ]);
    expect(await entryCount(companyId)).toBe(entriesBefore);
    expect((await audits(companyId, "import_bills")).map((a) => a.details)).toEqual([{ fileName: "bills.csv", imported: 2, skipped: 0 }]);

    // Posted or draft, the supplier's invoice number is already entered: skipped, not refused.
    expect((await postBill(db, companyId, bill.id)).status).toBe("posted");
    expect(await run(companyId, "bills", text)).toMatchObject({ imported: 0, skipped: 2 });

    const bad = [
      "Supplier invoice,Supplier,Bill date,Description,Unit price,Account",
      "90,Nobody,2026-01-05,Thing,5,5100",
      "91,Power Co,2026-01-05,Thing,5,4020",
      "92,Power Co,2026-01-05,Thing,5,9999",
      "93,Power Co,2026-01-05,Fine,5,5100",
    ].join("\n");
    const check = await run(companyId, "bills", bad, { dryRun: true });
    expect(check.imported).toBe(1);
    expect(issues(check)).toEqual([
      [2, 'There is no supplier called "Nobody". Add or import your suppliers first.'],
      [3, expect.stringMatching(/is an income account/)],
      [4, 'There is no account with the code "9999".'],
    ]);
    await expectLedgerError(run(companyId, "bills", bad), "VALIDATION");
    expect(await listBills(db, companyId, { filter: "all", today: "2026-01-10" })).toHaveLength(2);
  });

  it("imports journal entries as drafts when they balance, and its own export into another company", async () => {
    const { companyId, cash, capital, rent } = await freshCompany();
    const text = [
      "Entry,Date,Description,Account code,Debit,Credit,Memo",
      "JE-1,2026-01-05,Owner investment,1020,\"1,000.00\",,Paid in",
      "JE-1,,,3010,,1000.00,",
      "JE-2,2026-01-06,January rent,5100,200,0.00,",
      "JE-2,2026-01-06,January rent,1020,0,200,Cheque 12",
    ].join("\n");
    expect(await run(companyId, "journal", text, { dryRun: true })).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    expect(await listEntries(db, companyId)).toEqual([]);

    expect(await run(companyId, "journal", text)).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    const entries = await listEntries(db, companyId);
    expect(entries.map((e) => [e.reference, e.status, e.entryNumber, e.entryDate, e.description]).sort()).toEqual([
      ["JE-1", "draft", null, "2026-01-05", "Owner investment"],
      ["JE-2", "draft", null, "2026-01-06", "January rent"],
    ]);
    const je1 = await getEntry(db, companyId, entries.find((e) => e.reference === "JE-1")!.id);
    expect(je1.lines.map((l) => [l.accountId, l.debit, l.credit, l.memo])).toEqual([
      [cash, "1000.0000", "0.0000", "Paid in"],
      [capital, "0.0000", "1000.0000", null],
    ]);
    const je2 = await getEntry(db, companyId, entries.find((e) => e.reference === "JE-2")!.id);
    expect(je2.lines.map((l) => [l.accountId, l.debit, l.credit, l.memo])).toEqual([
      [rent, "200.0000", "0.0000", null],
      [cash, "0.0000", "200.0000", "Cheque 12"],
    ]);
    expect((await audits(companyId, "import_journal")).map((a) => a.details)).toEqual([{ fileName: "journal.csv", imported: 2, skipped: 0 }]);

    // A draft posts as usual; the same reference on the same date is not imported again.
    expect((await postEntry(db, companyId, je1.id)).status).toBe("posted");
    expect(await run(companyId, "journal", text)).toMatchObject({ imported: 0, skipped: 2 });

    const bad = [
      "Entry,Date,Description,Account code,Debit,Credit",
      "B-1,2026-01-05,Out of balance,1020,100,",
      "B-1,,,3010,,90",
      "B-2,2026-01-05,Bad lines,1000,10,",
      "B-2,,,9999,,10",
      "B-2,,,1020,-5,",
      "B-2,,,1020,5,5",
      "B-2,,,1020,,",
      "B-3,2026-01-05,,1020,10,",
      "B-3,,,3010,,10",
      "B-4,2026-01-05,Fine,1020,10,",
      "B-4,,,3010,,10",
    ].join("\n");
    const check = await run(companyId, "journal", bad, { dryRun: true });
    expect(check.imported).toBe(1);
    expect(issues(check)).toEqual([
      [2, "Entry B-1 does not balance. Debits (100.00) and credits (90.00) must be equal."],
      [5, 'There is no account with the code "9999".'],
      [6, "The debit can't be negative. Put the amount in the credit column."],
      [9, "The description is missing."],
    ]);
    // Once those are fixed the form's own rules speak: a header account, a line with both sides, an empty line.
    const next = bad.replace("B-1,,,3010,,90", "B-1,,,3010,,100").replace("B-2,,,9999,,10\n", "").replace("B-2,,,1020,-5,\n", "").replace("B-3,2026-01-05,,", "B-3,2026-01-05,Named,");
    expect(issues(await run(companyId, "journal", next, { dryRun: true }))).toEqual([
      [5, "A line can have a debit or a credit, not both."],
      [6, "Enter a debit or a credit amount."],
    ]);
    const header = "Entry,Date,Description,Account code,Debit,Credit\nH-1,2026-01-05,Header,1000,10,\nH-1,,,3010,,10\n";
    expect(issues(await run(companyId, "journal", header, { dryRun: true }))).toEqual([[2, expect.stringMatching(/1000 Assets/)]]);
    await expectLedgerError(run(companyId, "journal", bad), "VALIDATION");
    expect(await listEntries(db, companyId)).toHaveLength(2);

    // The journal's own export maps itself: posted entries of one company become drafts in another.
    const from = await freshCompany();
    await createEntry(
      db,
      from.companyId,
      { date: "2026-02-01", description: "Owner investment", reference: "DEP-1", lines: [{ accountId: from.cash, debit: "500" }, { accountId: from.capital, credit: "500", memo: "Shares" }] },
      { post: true },
    );
    await createEntry(
      db,
      from.companyId,
      { date: "2026-02-02", description: "Rent, \"February\"", lines: [{ accountId: from.rent, debit: "75.50" }, { accountId: from.cash, credit: "75.50" }] },
      { post: true },
    );
    const file = await buildExport("journal", { db, companyId: from.companyId, companyName: "Test Co", canViewAudit: false, inventory: false, params: new URLSearchParams() });
    const exported = decodeStatementFile(new TextEncoder().encode(file.csv).buffer as ArrayBuffer);
    const to = await freshCompany();
    expect(mappingFor("journal", exported).columns).toMatchObject({ number: 0, date: 1, description: 3, accountCode: 6, debit: 8, credit: 9, memo: 10 });
    expect(await run(to.companyId, "journal", exported)).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    const copied = await Promise.all((await listEntries(db, to.companyId)).map((e) => getEntry(db, to.companyId, e.id)));
    expect(copied.map((e) => [e.entryDate, e.description, e.status, e.lines.map((l) => [l.accountCode, l.debit, l.credit, l.memo])]).sort()).toEqual([
      ["2026-02-01", "Owner investment", "draft", [["1020", "500.0000", "0.0000", null], ["3010", "0.0000", "500.0000", "Shares"]]],
      ["2026-02-02", 'Rent, "February"', "draft", [["5100", "75.5000", "0.0000", null], ["1020", "0.0000", "75.5000", null]]],
    ]);
  });

  it("imports what customers owe and what suppliers are owed as posted opening documents", async () => {
    const { companyId, company } = await freshCompany();
    const acme = await createCustomer(db, companyId, { name: "Acme" });
    await createCustomer(db, companyId, { name: "Globex" });
    await createSupplier(db, companyId, { name: "Power Co" });
    const customers = [
      "Customer,Invoice no,Balance,Due date,Notes",
      "Acme,INV-88,\"1,200.00\",15/12/2025,Overdue",
      "Acme,INV-91,300,,",
      "Globex,PREPAY,-150.00,20/12/2025,Paid in advance",
    ].join("\n");
    // Without the opening date nothing can be posted.
    await expectLedgerError(run(companyId, "opening-customers", customers), "VALIDATION");
    const check = await run(companyId, "opening-customers", customers, { dryRun: true, openingDate: "2026-01-01" });
    expect(check).toEqual({ imported: 3, skipped: 0, errors: [], notes: [] });
    expect(await listOpeningDocuments(db, companyId)).toEqual([]);

    expect(await run(companyId, "opening-customers", customers, { openingDate: "2026-01-01" })).toEqual({ imported: 3, skipped: 0, errors: [], notes: [] });
    const docs = await listOpeningDocuments(db, companyId);
    expect(docs.map((d) => [d.kind, d.party, d.reference, d.date, d.dueDate, d.total, d.status])).toEqual([
      ["invoice", "Acme", "INV-88", "2026-01-01", "2025-12-15", "1200.0000", "open"],
      ["invoice", "Acme", "INV-91", "2026-01-01", "2026-01-01", "300.0000", "open"],
      // A negative amount is unused credit, which has no due date.
      ["credit-note", "Globex", "PREPAY", "2026-01-01", null, "150.0000", "open"],
    ]);
    // Posted at once, against the opening balance account, and Accounts Receivable agrees with the documents.
    const opened = await getInvoice(db, companyId, docs[0].id);
    expect(opened).toMatchObject({ status: "issued", isOpening: true, taxTotal: "0.0000", notes: "Overdue" });
    expect(opened.lines.map((l) => l.revenueAccountId)).toEqual([company.openingBalanceAccountId]);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ ledgerBalance: "1350.0000", unpaidInvoices: "1500.0000", unusedCredit: "150.0000", matches: true });
    const aged = await agedReceivables(db, companyId, { asOf: "2026-01-01" });
    expect(aged).toMatchObject({ total: "1350.0000", ledgerBalance: "1350.0000", matches: true });
    expect(aged.customers.find((c) => c.customerId === acme.id)?.total).toBe("1500.0000");
    expect((await audits(companyId, "import_opening-customers")).map((a) => a.details)).toEqual([
      { fileName: "opening-customers.csv", imported: 3, skipped: 0 },
    ]);

    // A second import adds only what is new.
    expect(await run(companyId, "opening-customers", `${customers}\nGlobex,INV-95,40,,`, { openingDate: "2026-01-01" })).toMatchObject({ imported: 1, skipped: 3 });

    const suppliers = "Supplier,Bill no,Amount due\nPower Co,B-7,250.00\nPower Co,CR-1,(30.00)\n";
    expect(await run(companyId, "opening-suppliers", suppliers, { openingDate: "2026-01-01" })).toEqual({ imported: 2, skipped: 0, errors: [], notes: [] });
    expect((await listOpeningDocuments(db, companyId)).filter((d) => d.party === "Power Co").map((d) => [d.kind, d.reference, d.total])).toEqual([
      ["bill", "B-7", "250.0000"],
      ["supplier-credit", "CR-1", "30.0000"],
    ]);
    expect(await payablesCheck(db, companyId)).toMatchObject({ ledgerBalance: "220.0000", matches: true });
    expect(await run(companyId, "opening-suppliers", suppliers, { openingDate: "2026-01-01" })).toMatchObject({ imported: 0, skipped: 2 });

    const bad = "Customer,Invoice no,Balance,Due date\nNobody,X-1,10,\nAcme,X-2,0,\nAcme,X-3,abc,\nAcme,X-4,10,soon\nAcme,X-5,10.555,\nAcme,X-6,10,\n";
    const badCheck = await run(companyId, "opening-customers", bad, { dryRun: true, openingDate: "2026-01-01" });
    expect(badCheck.imported).toBe(1);
    expect(issues(badCheck)).toEqual([
      [2, 'There is no customer called "Nobody". Add or import your customers first.'],
      [3, "Enter the amount still open. A negative amount is unused credit."],
      [4, 'The amount "abc" is not a number.'],
      [5, 'The due date "soon" doesn\'t fit the date format chosen: Year - Month - Day (2026-01-31).'],
      [6, "Enter the amount with at most 2 decimals."],
    ]);
    // A date in a period that is not open is refused by the posting itself.
    const closed = await run(companyId, "opening-customers", "Customer,Number,Amount\nAcme,Y-1,10\n", { dryRun: true, openingDate: "2031-01-01" });
    expect(closed.errors).toHaveLength(1);
    expect(await listOpeningDocuments(db, companyId)).toHaveLength(6);

    // Nothing can come over before the opening balance account is chosen.
    await db.update(companies).set({ openingBalanceAccountId: null }).where(eq(companies.id, companyId));
    const err = await expectLedgerError(run(companyId, "opening-customers", "Customer,Number,Amount\nAcme,Z-1,10\n", { openingDate: "2026-01-01" }), "VALIDATION");
    expect(err.message).toMatch(/opening balance account/);
  });

  it("reads exchange rates and amounts in a foreign currency for a company that has one", async () => {
    const { companyId, capital, revenue } = await freshCompany();
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.10" });
    const eurLedger = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    await createBankAccount(db, companyId, { accountId: eurLedger.id, currency: "EUR" });
    await createCustomer(db, companyId, { name: "Euro GmbH", currency: "EUR" });
    await createItem(db, companyId, { sku: "CONS", name: "Consulting", salePrice: "90", revenueAccountId: revenue });
    const fx = { multiCurrency: true, inventory: false };
    const go = (kind: ImportKind, text: string, opts: { dryRun?: boolean; openingDate?: string } = {}) =>
      importRecords(
        db,
        companyId,
        kind,
        { text, mapping: guessImportMapping(importFields(kind, fx), parseCsv(text)), openingDate: opts.openingDate },
        { dryRun: opts.dryRun },
      );
    // The columns are only offered to such a company.
    expect(importFields("invoices", has).some((f) => f.key === "exchangeRate")).toBe(false);
    expect(importFields("journal", has).some((f) => f.key === "foreignAmount")).toBe(false);

    const invoicesFile = "Invoice number,Customer,Issue date,Item,Description,Unit price,Revenue account,Exchange rate\nE-1,Euro GmbH,2026-01-10,,Beratung,100,4020,1.08765432\n";
    expect(await go("invoices", invoicesFile)).toMatchObject({ imported: 1, errors: [] });
    const [draft] = await listInvoices(db, companyId, { filter: "all", today: "2026-01-10" });
    expect(draft).toMatchObject({ reference: "E-1", status: "draft", currency: "EUR", exchangeRate: "1.08765432", total: "100.0000" });
    // The catalog price is in the company's currency, so a foreign customer's row must give its own.
    const noPrice = await go("invoices", "Invoice number,Customer,Issue date,Item\nE-2,Euro GmbH,2026-01-10,CONS\n", { dryRun: true });
    expect(issues(noPrice)).toEqual([[2, "Enter the unit price: Euro GmbH is invoiced in EUR and the item's price is not."]]);
    const badRate = await go("invoices", invoicesFile.replace("E-1", "E-3").replace("1.08765432", "soon"), { dryRun: true });
    expect(issues(badRate)).toEqual([[2, "Enter the exchange rate as a positive number with up to 8 decimals, or leave it blank."]]);

    // An opening invoice is booked at the rate the old system closed at.
    const opening = "Customer,Number,Amount,Exchange rate\nEuro GmbH,OLD-1,200,1.2\n";
    expect(await go("opening-customers", opening, { openingDate: "2026-01-01" })).toMatchObject({ imported: 1, errors: [] });
    expect((await listOpeningDocuments(db, companyId)).map((d) => [d.reference, d.currency, d.total, d.baseTotal])).toEqual([
      ["OLD-1", "EUR", "200.0000", "240.0000"],
    ]);

    // A line on a bank account kept in euros carries its amount in euros.
    const journal = "Entry,Date,Description,Account code,Debit,Credit,Amount in currency\nJ-1,2026-01-05,Capital in euros,1030,110,,100\nJ-1,,,3010,,110,\n";
    expect(await go("journal", journal)).toMatchObject({ imported: 1, errors: [] });
    const entry = await getEntry(db, companyId, (await listEntries(db, companyId, { status: "draft" }))[0].id);
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit, l.currency, l.foreignAmount])).toEqual([
      [eurLedger.id, "110.0000", "0.0000", "EUR", "100.0000"],
      [capital, "0.0000", "110.0000", null, null],
    ]);
    expect((await postEntry(db, companyId, entry.id)).status).toBe("posted");
  });

  it("says what a document import did and where it ends", () => {
    expect(importedMessage("invoices", { imported: "2", skipped: "1", status: "draft" })).toBe(
      "Imported 2 draft invoices. 1 already there was skipped. Nothing is posted until you check and post them.",
    );
    expect(importedMessage("journal", { imported: "1" })).toBe("Imported 1 draft journal entry. Nothing is posted until you check and post them.");
    expect(importedMessage("opening-customers", { imported: "3" })).toBe("Imported 3 opening documents.");
    expect(importedMessage("bills", { imported: "0", skipped: "4" })).toBe("Nothing new: every bill in that file is already here.");
    expect(importedHref("invoices", { imported: 2, skipped: 1 })).toBe("/invoices?status=draft&imported=2&skipped=1");
    expect(importedHref("opening-suppliers", { imported: 2, skipped: 0 })).toBe("/settings/opening-balances?imported=2&skipped=0");
    expect(importedHref("customers", { imported: 2, skipped: 0 })).toBe("/customers?imported=2&skipped=0");
  });
});

describe("reading a trial balance file", () => {
  const accounts = [
    { id: 1, code: "1020" },
    { id: 2, code: "3010" },
    { id: 3, code: "5100" },
  ];

  it("reads debit and credit columns by account code", () => {
    const text = [
      "Code,Account,Type,Debit,Credit",
      '1020,Bank Account,asset,"2,000.00",',
      "3010,Capital,equity,,2200",
      "5100,Rent,expense,150,",
      "5100,Rent (adjustment),expense,,25.5",
      "1100,Accounts Receivable,asset,500,",
      "7777,Old suspense,asset,10,",
      "1010,Cash on Hand,asset,0,0",
      ",Total,,2660,2225.5",
    ].join("\n");
    expect(readTrialBalance(text, accounts, ["1100"])).toEqual({
      balances: {
        1: { debit: "2000.00", credit: "" },
        2: { debit: "", credit: "2200.00" },
        // Two rows of one account are added up.
        3: { debit: "124.50", credit: "" },
      },
      unknown: ["7777"],
      excluded: ["1100"],
      error: null,
    });
  });

  it("reads one balance column, a decimal comma and a code with the name after it", () => {
    const text = "Account;Balance\n1020 Bank Account;1.250,50\n3010 Capital;(1.250,50)\n";
    expect(readTrialBalance(text, accounts).balances).toEqual({
      1: { debit: "1250.50", credit: "" },
      2: { debit: "", credit: "1250.50" },
    });
  });

  it("says what is wrong with a file it can't read", () => {
    expect(readTrialBalance("Name,Total\nBank,5\n", accounts).error).toMatch(/needs a column named Code/);
    expect(readTrialBalance("Code,Debit,Credit\n1020,abc,\n", accounts).error).toBe("Row 2: the amount of account 1020 is not a number.");
    expect(readTrialBalance("Code,Debit,Credit\n1020,0,0\n", accounts).error).toBe("The file has no balances.");
  });
});
