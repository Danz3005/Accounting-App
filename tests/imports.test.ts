import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { auditLog } from "@/db/schema";
import { importStatement, listBankAccounts, listStatementLines, previewImport } from "@/lib/banking";
import {
  decodeStatementFile,
  detectStatementFormat,
  guessQifOptions,
  parseOfx,
  parseQif,
  parseQifDate,
} from "@/lib/banking/formats";
import { listItems } from "@/lib/catalog/items";
import { guessImportMapping, importedMessage, importFields, importRecords, mapImportRows, type ImportMapping } from "@/lib/imports";
import { createCustomer, listCustomers } from "@/lib/invoicing";
import { LedgerError } from "@/lib/ledger";
import { listSuppliers } from "@/lib/purchasing";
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
  const mappingFor = (kind: "customers" | "suppliers" | "items", text: string): ImportMapping =>
    guessImportMapping(importFields(kind, has), parseCsv(text));

  it("guesses the columns from their names and maps the rows", () => {
    const text = 'Name,Email,Phone,Billing address,Tax ID,Active\n"Acme, Inc.",AP@Acme.test,555-0100,"1 Main St\nSpringfield",TX-1,yes\n,,,,,\n,orphan@x.test,,,,\n';
    const fields = importFields("customers", has);
    const mapping = guessImportMapping(fields, parseCsv(text));
    expect(mapping).toEqual({
      hasHeader: true,
      decimal: ".",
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
    expect(check).toEqual({ imported: 2, skipped: 2, errors: [] });
    // The check changed nothing.
    expect(await listCustomers(db, companyId)).toHaveLength(1);

    const done = await importRecords(db, companyId, "customers", { fileName: "customers.csv", text, mapping });
    expect(done).toEqual({ imported: 2, skipped: 2, errors: [] });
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
    expect(await importRecords(db, companyId, "customers", { text, mapping })).toEqual({ imported: 0, skipped: 4, errors: [] });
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
    expect(done).toEqual({ imported: 2, skipped: 2, errors: [] });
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
    const mapping: ImportMapping = { hasHeader: true, decimal: ".", columns: { name: 0 } };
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
