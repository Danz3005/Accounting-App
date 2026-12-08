import { describe, expect, it } from "vitest";
import { getPool } from "@/db";
import {
  acceptSuggestions,
  cashAccountIds,
  completeReconciliation,
  createBankAccount,
  deleteBankAccount,
  discardReconciliation,
  getBankAccount,
  getReconciliation,
  importStatement,
  listBankAccounts,
  listImports,
  listStatementLines,
  mapStatementRows,
  matchEntryToStatementLine,
  matchLine,
  parseStatementAmount,
  parseStatementDate,
  postBankItem,
  previewImport,
  reconciliationReport,
  recordBankMoney,
  removeImport,
  reopenReconciliation,
  setCleared,
  setIgnored,
  startReconciliation,
  suggestMatches,
  tickBulk,
  unmatchLine,
  updateBankAccount,
  updateReconciliation,
  type BankMoneyInput,
  type CsvMapping,
} from "@/lib/banking";
import { parseCsv } from "@/lib/csv";
import { addCurrency, setRate } from "@/lib/currency";
import { buildExport } from "@/lib/exports";
import { createCustomer, createInvoice, receivablesCheck, recordPayment, voidPayment } from "@/lib/invoicing";
import {
  closePeriod,
  createAccount,
  createEntry,
  findPeriodForDate,
  getEntry,
  LedgerError,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import { money } from "@/lib/money";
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

const SIGNED: CsvMapping = {
  hasHeader: true,
  dateColumn: 0,
  dateFormat: "ymd",
  descriptionColumn: 1,
  referenceColumn: null,
  amountMode: "single",
  amountColumn: 2,
  flipSign: false,
  inColumn: null,
  outColumn: null,
  decimal: ".",
};

const csv = (rows: Array<[string, string, string]>) =>
  ["Date,Description,Amount", ...rows.map((r) => r.join(","))].join("\n");

/** A company whose bank account (1020) is ready to reconcile, with helpers to post to it. */
async function setup() {
  const ctx = await freshCompany();
  const banks = await listBankAccounts(db, ctx.companyId);
  const bank = banks.find((b) => b.accountId === ctx.cash)!;
  const petty = banks.find((b) => b.accountId === ctx.acct("1010"))!;
  /** Posts money in (positive) or out (negative) of the bank account; returns the bank line id. */
  const move = async (date: string, amount: string, other: number, opts: { description?: string; reference?: string } = {}) => {
    const value = money(amount).abs().toFixed(2);
    const bankSide = money(amount).gt(0) ? { accountId: ctx.cash, debit: value } : { accountId: ctx.cash, credit: value };
    const otherSide = money(amount).gt(0) ? { accountId: other, credit: value } : { accountId: other, debit: value };
    const entry = await createEntry(
      db,
      ctx.companyId,
      { date, description: opts.description ?? "Bank movement", reference: opts.reference, lines: [bankSide, otherSide] },
      { post: true },
    );
    return { entry, lineId: entry.lines.find((l) => l.accountId === ctx.cash)!.id };
  };
  const load = (text: string, mapping: CsvMapping = SIGNED, fileName = "statement.csv") =>
    importStatement(db, ctx.companyId, bank.id, { fileName, text, mapping });
  const rows = (filter: "review" | "matched" | "ignored" | "all" = "all") =>
    listStatementLines(db, ctx.companyId, bank.id, { filter });
  return { ...ctx, bank, petty, move, load, rows };
}

/** Capital 1,000 in (5 Jan), rent 200 out (10 Jan), sales 300 in (20 Jan), rent 50 out (3 Feb). */
async function withMovements() {
  const ctx = await setup();
  const capital = await ctx.move("2026-01-05", "1000", ctx.capital, { description: "Owner investment" });
  const rent = await ctx.move("2026-01-10", "-200", ctx.rent, { description: "January rent" });
  const sale = await ctx.move("2026-01-20", "300", ctx.revenue, { description: "Consulting" });
  const febRent = await ctx.move("2026-02-03", "-50", ctx.rent, { description: "Storage" });
  return { ...ctx, capital, rent, sale, febRent };
}

describe("bank accounts", () => {
  it("registers the starter chart's cash and bank accounts", async () => {
    const { companyId, bank, petty, cash, acct } = await setup();
    expect(bank.kind).toBe("bank");
    expect(petty.kind).toBe("cash");
    expect((await cashAccountIds(db, companyId)).sort()).toEqual([acct("1010"), cash].sort());
  });

  it("only accepts a postable, non-control asset account that is not receivables", async () => {
    const { companyId, acct, receivable, cash } = await setup();
    await expectLedgerError(createBankAccount(db, companyId, { accountId: receivable }), "ACCOUNT_INVALID");
    await expectLedgerError(createBankAccount(db, companyId, { accountId: acct("2500") }), "ACCOUNT_INVALID");
    await expectLedgerError(createBankAccount(db, companyId, { accountId: acct("1000") }), "ACCOUNT_INVALID");
    await expectLedgerError(createBankAccount(db, companyId, { accountId: cash }), "CONFLICT");
    await getPool().query("UPDATE accounts SET is_control = 1 WHERE id = ?", [acct("1200")]);
    await expectLedgerError(createBankAccount(db, companyId, { accountId: acct("1200") }), "ACCOUNT_INVALID");

    const savings = await createAccount(db, companyId, { code: "1030", name: "Savings Account", type: "asset" });
    const created = await createBankAccount(db, companyId, {
      accountId: savings.id,
      bankName: "First Bank",
      numberTail: "4321",
    });
    expect(created).toMatchObject({ code: "1030", kind: "bank", bankName: "First Bank", numberTail: "4321" });
    // Only the last digits are kept, never a full account number.
    await expect(createBankAccount(db, companyId, { accountId: acct("1500"), numberTail: "12345678" })).rejects.toThrow();
  });

  it("can be removed only without history, and deactivated otherwise", async () => {
    const { companyId, petty, bank } = await setup();
    await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "0" });
    await expectLedgerError(deleteBankAccount(db, companyId, bank.id), "IMMUTABLE");
    const off = await updateBankAccount(db, companyId, bank.id, { kind: "bank", isActive: false });
    expect(off.isActive).toBe(false);
    await deleteBankAccount(db, companyId, petty.id);
    await expectLedgerError(getBankAccount(db, companyId, petty.id), "NOT_FOUND");
  });
});

describe("reconciling", () => {
  it("lists uncleared lines up to the statement date and completes only at zero difference", async () => {
    const { companyId, bank, capital, rent, sale, febRent } = await withMovements();
    const { id } = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1,100.00" });
    let rec = await getReconciliation(db, companyId, id);
    expect(rec.openingBalance).toBe("0.0000");
    expect(rec.lines.map((l) => l.lineId)).toEqual([capital.lineId, rent.lineId, sale.lineId]);
    expect(rec.difference).toBe("1100.0000");

    await expectLedgerError(completeReconciliation(db, companyId, id), "VALIDATION");
    // A line dated after the statement cannot be cleared by it.
    await expectLedgerError(setCleared(db, companyId, id, { lineIds: [febRent.lineId], cleared: true }), "VALIDATION");

    await setCleared(db, companyId, id, { lineIds: [capital.lineId, rent.lineId], cleared: true });
    rec = await getReconciliation(db, companyId, id);
    expect(rec).toMatchObject({ clearedIn: "1000.0000", clearedOut: "200.0000", clearedBalance: "800.0000", difference: "300.0000" });
    await setCleared(db, companyId, id, { lineIds: [rent.lineId], cleared: false });
    expect((await getReconciliation(db, companyId, id)).difference).toBe("100.0000");

    expect(await tickBulk(db, companyId, id, "all")).toBe(2);
    await completeReconciliation(db, companyId, id);
    rec = await getReconciliation(db, companyId, id);
    expect(rec).toMatchObject({ status: "completed", difference: "0.0000", isLatest: true });
    expect(rec.lines).toHaveLength(3);
  });

  it("locks a completed reconciliation and chains the opening balance", async () => {
    const { companyId, bank, capital, febRent } = await withMovements();
    const first = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1100" });
    // Only one reconciliation of a bank account can be in progress.
    await expectLedgerError(
      startReconciliation(db, companyId, bank.id, { statementDate: "2026-02-28", closingBalance: "1050" }),
      "CONFLICT",
    );
    await tickBulk(db, companyId, first.id, "all");
    await completeReconciliation(db, companyId, first.id);

    await expectLedgerError(setCleared(db, companyId, first.id, { lineIds: [capital.lineId], cleared: false }), "IMMUTABLE");
    await expectLedgerError(tickBulk(db, companyId, first.id, "none"), "IMMUTABLE");
    await expectLedgerError(updateReconciliation(db, companyId, first.id, { closingBalance: "5" }), "IMMUTABLE");
    await expectLedgerError(discardReconciliation(db, companyId, first.id), "IMMUTABLE");
    await expectLedgerError(
      startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1" }),
      "VALIDATION",
    );

    const second = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-02-28", closingBalance: "1000" });
    let rec = await getReconciliation(db, companyId, second.id);
    expect(rec.openingBalance).toBe("1100.0000");
    // Lines cleared by the first statement are not offered again.
    expect(rec.lines.map((l) => l.lineId)).toEqual([febRent.lineId]);
    await expectLedgerError(setCleared(db, companyId, second.id, { lineIds: [capital.lineId], cleared: true }), "VALIDATION");

    await tickBulk(db, companyId, second.id, "all");
    await expectLedgerError(completeReconciliation(db, companyId, second.id), "VALIDATION"); // 1,050 is not 1,000
    await updateReconciliation(db, companyId, second.id, { closingBalance: "1050", notes: "Typo fixed" });
    await completeReconciliation(db, companyId, second.id);
    rec = await getReconciliation(db, companyId, second.id);
    expect(rec).toMatchObject({ status: "completed", notes: "Typo fixed", closingBalance: "1050.0000" });

    const [summary] = (await listBankAccounts(db, companyId)).filter((b) => b.id === bank.id);
    expect(summary).toMatchObject({
      balance: "1050.0000",
      lastReconciledDate: "2026-02-28",
      lastReconciledBalance: "1050.0000",
      uncleared: 0,
      openReconciliationId: null,
    });
  });

  it("reopens only the latest reconciliation", async () => {
    const { companyId, bank } = await withMovements();
    const first = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1100" });
    await tickBulk(db, companyId, first.id, "all");
    await completeReconciliation(db, companyId, first.id);
    const second = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-02-28", closingBalance: "1050" });

    // A later one exists (even in progress), so the first stays locked.
    await expectLedgerError(reopenReconciliation(db, companyId, first.id), "IMMUTABLE");
    await discardReconciliation(db, companyId, second.id);
    await expectLedgerError(getReconciliation(db, companyId, second.id), "NOT_FOUND");

    await reopenReconciliation(db, companyId, first.id);
    const rec = await getReconciliation(db, companyId, first.id);
    expect(rec.status).toBe("open");
    expect(rec.lines.filter((l) => l.cleared)).toHaveLength(3); // the ticks are kept
    await tickBulk(db, companyId, first.id, "none");
    expect((await getReconciliation(db, companyId, first.id)).clearedBalance).toBe("0.0000");
  });

  it("stays consistent when ticking and finishing at the same time", async () => {
    const { companyId, bank, capital, rent, sale } = await withMovements();
    const { id } = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1100" });
    await Promise.all(
      [capital, rent, sale].map((m) => setCleared(db, companyId, id, { lineIds: [m.lineId], cleared: true })),
    );
    expect((await getReconciliation(db, companyId, id)).difference).toBe("0.0000");

    // Finishing races an untick: whichever wins, a completed reconciliation is never out of balance.
    const results = await Promise.allSettled([
      completeReconciliation(db, companyId, id),
      setCleared(db, companyId, id, { lineIds: [sale.lineId], cleared: false }),
    ]);
    const rec = await getReconciliation(db, companyId, id);
    if (rec.status === "completed") {
      expect(rec.difference).toBe("0.0000");
      expect(results[1].status).toBe("rejected");
    } else {
      expect(rec.difference).toBe("300.0000");
      expect(results[0].status).toBe("rejected");
    }
  });
});

describe("reconciliation report", () => {
  it("ties the statement to the ledger through the outstanding lines, as of each statement", async () => {
    const { companyId, bank, capital, rent, sale } = await withMovements();
    const first = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "800" });
    await setCleared(db, companyId, first.id, { lineIds: [capital.lineId, rent.lineId], cleared: true });
    await completeReconciliation(db, companyId, first.id);

    let report = await reconciliationReport(db, companyId, first.id);
    expect(report).toMatchObject({
      statementBalance: "800.0000",
      depositsTotal: "300.0000",
      paymentsTotal: "0.0000",
      adjustedBalance: "1100.0000",
      ledgerBalance: "1100.0000",
      reconciles: true,
    });
    expect(report.outstandingDeposits.map((l) => l.lineId)).toEqual([sale.lineId]);

    // The next statement clears the deposit; the January report still shows it outstanding.
    const second = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-02-28", closingBalance: "1050" });
    await tickBulk(db, companyId, second.id, "all");
    await completeReconciliation(db, companyId, second.id);
    report = await reconciliationReport(db, companyId, first.id);
    expect(report.outstandingDeposits.map((l) => l.lineId)).toEqual([sale.lineId]);
    expect(report.reconciles).toBe(true);
    const file = await buildExport("bank-reconciliation", {
      db,
      companyId,
      companyName: "Test Co",
      canViewAudit: false,
      inventory: false,
      params: new URLSearchParams({ reconciliation: String(first.id) }),
    });
    expect(file.filename).toBe("test-co-bank-reconciliation-1020-2026-01-31.csv");
    expect(file.csv).toContain("Deposits not yet on the statement,2026-01-20,");
    expect(file.csv).toContain("Balance in the books on 2026-01-31,,1100.00,");
    const feb = await reconciliationReport(db, companyId, second.id);
    expect(feb).toMatchObject({ depositsTotal: "0.0000", paymentsTotal: "0.0000", ledgerBalance: "1050.0000", reconciles: true });
  });

  it("shows the reversal of a cleared entry as outstanding, and pairs a void that never cleared", async () => {
    const { companyId, bank, rent, move } = await withMovements();
    const first = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-02-28", closingBalance: "1050" });
    await tickBulk(db, companyId, first.id, "all");
    await completeReconciliation(db, companyId, first.id);

    // The cleared January rent is reversed in March; a March payment is entered and voided.
    const rentBack = await reverseEntry(db, companyId, rent.entry.id, { date: "2026-03-05" });
    const mistake = await move("2026-03-10", "-70", (await freshCompanyRent(companyId)));
    const undone = await reverseEntry(db, companyId, mistake.entry.id, { date: "2026-03-12" });

    const second = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-03-31", closingBalance: "1050" });
    const rec = await getReconciliation(db, companyId, second.id);
    const line = (entryId: number) => rec.lines.find((l) => l.entryId === entryId)!;
    expect(line(rentBack.id)).toMatchObject({ isReversal: true, cancelsWithLineId: null, moneyIn: "200.0000" });
    expect(line(mistake.entry.id)).toMatchObject({ voided: true, cancelsWithLineId: line(undone.id).lineId });
    expect(line(undone.id)).toMatchObject({ isReversal: true, cancelsWithLineId: mistake.lineId });

    // The pair nets to zero, so ticking it leaves the difference where it was.
    expect(await tickBulk(db, companyId, second.id, "cancelled")).toBe(2);
    await completeReconciliation(db, companyId, second.id);
    const report = await reconciliationReport(db, companyId, second.id);
    expect(report).toMatchObject({
      statementBalance: "1050.0000",
      depositsTotal: "200.0000",
      ledgerBalance: "1250.0000",
      reconciles: true,
    });
    expect(report.outstandingDeposits.map((l) => l.entryId)).toEqual([rentBack.id]);
  });
});

/** The rent expense account of a company (helper for a test that only has the company id at hand). */
async function freshCompanyRent(companyId: number) {
  const [rows] = await getPool().query("SELECT id FROM accounts WHERE company_id = ? AND code = '5100'", [companyId]);
  return (rows as Array<{ id: number }>)[0].id;
}

describe("statement files", () => {
  it("reads amounts as the bank writes them, without floating point", () => {
    expect(parseStatementAmount("1,234.56", ".")).toBe("1234.5600");
    expect(parseStatementAmount("-1234.5", ".")).toBe("-1234.5000");
    expect(parseStatementAmount("(200.00)", ".")).toBe("-200.0000");
    expect(parseStatementAmount("$ 50.00", ".")).toBe("50.0000");
    expect(parseStatementAmount("-$50.00", ".")).toBe("-50.0000");
    expect(parseStatementAmount("€ 1.300,50", ",")).toBe("1300.5000");
    expect(parseStatementAmount("12,50-", ",")).toBe("-12.5000");
    expect(parseStatementAmount("75.00 DR", ".")).toBe("-75.0000");
    expect(parseStatementAmount("75.00CR", ".")).toBe("75.0000");
    expect(parseStatementAmount("0.10", ".")).toBe("0.1000");
    expect(parseStatementAmount("  ", ".")).toBeNull();
    expect(() => parseStatementAmount("abc", ".")).toThrow();
    expect(() => parseStatementAmount("1.2.3", ".")).toThrow();
  });

  it("reads dates in the chosen format only", () => {
    expect(parseStatementDate("31/01/2026", "dmy")).toBe("2026-01-31");
    expect(parseStatementDate("01/31/2026", "mdy")).toBe("2026-01-31");
    expect(parseStatementDate("2026-01-31", "ymd")).toBe("2026-01-31");
    expect(parseStatementDate("2026-01-31 14:05:00", "ymd")).toBe("2026-01-31");
    expect(parseStatementDate("5.1.26", "dmy")).toBe("2026-01-05");
    expect(parseStatementDate("31 Jan 2026", "dmony")).toBe("2026-01-31");
    expect(parseStatementDate("5-January-26", "dmony")).toBe("2026-01-05");
    expect(parseStatementDate("31/01/2026", "mdy")).toBeNull(); // month 31
    expect(parseStatementDate("30/02/2026", "dmy")).toBeNull();
    expect(parseStatementDate("31/01/2026", "ymd")).toBeNull();
    expect(parseStatementDate("soon", "dmy")).toBeNull();
  });

  it("maps a signed amount column, or separate in and out columns", () => {
    const signed = mapStatementRows(parseCsv(csv([["2026-01-05", "Deposit", "1000.00"], ["2026-01-10", "Rent", "-200.00"]])), SIGNED);
    expect(signed.rows.map((r) => [r.row, r.date, r.amount])).toEqual([
      [2, "2026-01-05", "1000.0000"],
      [3, "2026-01-10", "-200.0000"],
    ]);

    const split: CsvMapping = {
      ...SIGNED,
      dateFormat: "dmy",
      referenceColumn: 1,
      descriptionColumn: 2,
      amountMode: "split",
      amountColumn: null,
      outColumn: 3,
      inColumn: 4,
      decimal: ",",
    };
    const file = "Datum;Ref;Text;Soll;Haben\r\n10.01.2026;R-1;Miete;200,00;\r\n20.01.2026;;Kunde  GmbH;;1.300,50\r\n31.01.2026;;Saldo;;\r\n";
    const mapped = mapStatementRows(parseCsv(file), split);
    expect(mapped.errors).toEqual([]);
    expect(mapped.blank).toBe(1); // the balance line moves no money
    expect(mapped.rows).toEqual([
      { row: 2, date: "2026-01-10", description: "Miete", reference: "R-1", amount: "-200.0000" },
      { row: 3, date: "2026-01-20", description: "Kunde GmbH", reference: null, amount: "1300.5000" },
    ]);

    const flipped = mapStatementRows(parseCsv(csv([["2026-01-05", "Card purchase", "12.00"]])), { ...SIGNED, flipSign: true });
    expect(flipped.rows[0].amount).toBe("-12.0000");
  });

  it("imports nothing when a row can't be read", async () => {
    const { load, rows, companyId, bank } = await setup();
    const text = csv([["2026-01-05", "Deposit", "1000.00"], ["05/01/2026", "Wrong date", "5.00"], ["2026-01-07", "Bad amount", "12x"]]);
    const preview = await previewImport(db, companyId, bank.id, { text, mapping: SIGNED });
    expect(preview.errors.map((e) => e.row)).toEqual([3, 4]);
    const err = await expectLedgerError(load(text), "VALIDATION");
    expect(err.message).toMatch(/Row 3/);
    expect(await rows()).toHaveLength(0);
    expect(await listImports(db, companyId, bank.id)).toHaveLength(0);
  });

  it("skips rows already imported, also in overlapping files, and remembers the mapping", async () => {
    const { load, rows, companyId, bank } = await setup();
    const january = csv([["2026-01-05", "Deposit", "1000.00"], ["2026-01-10", "Rent", "-200.00"]]);
    expect(await load(january)).toMatchObject({ imported: 2, skipped: 0 });
    expect((await getBankAccount(db, companyId, bank.id)).csvMapping).toEqual(SIGNED);

    // The same file again adds nothing and creates no import.
    expect(await load(january)).toEqual({ importId: null, imported: 0, skipped: 2 });
    expect(await listImports(db, companyId, bank.id)).toHaveLength(1);

    const overlapping = csv([["2026-01-10", "RENT", "-200.00"], ["2026-01-20", "Customer", "300.00"]]);
    const preview = await previewImport(db, companyId, bank.id, { text: overlapping, mapping: SIGNED });
    expect(preview).toMatchObject({ newCount: 1, duplicateCount: 1 });
    expect(await load(overlapping)).toMatchObject({ imported: 1, skipped: 1 });
    expect((await rows()).map((r) => r.amount).sort()).toEqual(["-200.0000", "1000.0000", "300.0000"]);
  });

  it("keeps two identical rows of one file, and still spots them on re-import", async () => {
    const { load, rows } = await setup();
    const coffee: [string, string, string] = ["2026-01-08", "Coffee shop", "-4.50"];
    expect(await load(csv([coffee, coffee]))).toMatchObject({ imported: 2, skipped: 0 });
    expect(await load(csv([coffee, coffee]))).toMatchObject({ imported: 0, skipped: 2 });
    // A third identical purchase is new.
    expect(await load(csv([coffee, coffee, coffee]))).toMatchObject({ imported: 1, skipped: 2 });
    expect(await rows()).toHaveLength(3);
  });

  it("removes an import only while none of its rows is matched", async () => {
    const { load, rows, companyId, move, capital } = await setup();
    const deposit = await move("2026-01-05", "1000", capital);
    const { importId } = await load(csv([["2026-01-05", "Deposit", "1000.00"], ["2026-01-09", "Fee", "-3.00"]]));
    const row = (await rows()).find((r) => r.amount === "1000.0000")!;
    await matchLine(db, companyId, row.id, deposit.lineId);
    await expectLedgerError(removeImport(db, companyId, importId!), "IMMUTABLE");
    await unmatchLine(db, companyId, row.id);
    await removeImport(db, companyId, importId!);
    expect(await rows()).toHaveLength(0);
  });
});

describe("matching statement rows", () => {
  it("suggests the only line of the same amount near the date", async () => {
    const { companyId, bank, move, load, rows, capital, rent } = await setup();
    const deposit = await move("2026-01-05", "1000", capital);
    await move("2026-01-10", "-200", rent);
    await move("2026-03-01", "-45", rent); // far from the row's date
    await load(csv([["2026-01-06", "TRANSFER IN", "1000.00"], ["2026-01-12", "RENT", "200.00"], ["2026-01-15", "CARD", "-45.00"]]));
    const suggestions = await suggestMatches(db, companyId, bank.id);
    const of = async (description: string) => suggestions.get((await rows()).find((r) => r.description === description)!.id)!;
    expect((await of("TRANSFER IN")).suggested?.lineId).toBe(deposit.lineId);
    // Money in of 200 is not the 200 paid out.
    expect(await of("RENT")).toEqual({ suggested: null, candidates: [] });
    // The 45 paid in March is too far away to suggest, but can still be picked by hand.
    expect(await of("CARD")).toMatchObject({ suggested: null, candidates: [{ entryDate: "2026-03-01" }] });

    expect(await acceptSuggestions(db, companyId, bank.id)).toBe(1);
    expect((await rows("matched")).map((r) => r.match?.lineId)).toEqual([deposit.lineId]);
    const file = await buildExport("bank-statement", {
      db,
      companyId,
      companyName: "Test Co",
      canViewAudit: false,
      inventory: false,
      params: new URLSearchParams({ account: String(bank.id) }),
    });
    expect(file.csv).toContain("2026-01-06,TRANSFER IN,,1000.00,,Matched,");
    expect(file.csv).toContain("2026-01-15,CARD,,,45.00,To review,");
    expect(await rows("review")).toHaveLength(2);
  });

  it("picks among several by the reference the bank quotes, otherwise leaves the choice", async () => {
    const { companyId, bank, move, load, rows, revenue } = await setup();
    const a = await move("2026-01-05", "50", revenue, { reference: "REF123" });
    const b = await move("2026-01-06", "50", revenue, { description: "Payment PAY-0042 from Beta" });
    const c = await move("2026-01-06", "50", revenue);
    await load(
      csv([
        ["2026-01-07", "FASTER PAYMENT pay-0042", "50.00"],
        ["2026-01-07", "Transfer ref123", "50.00"],
        ["2026-01-08", "Cash deposit", "50.00"],
        ["2026-01-08", "Another deposit", "50.00"],
      ]),
    );
    const all = await rows();
    const suggestions = await suggestMatches(db, companyId, bank.id);
    const of = (description: string) => suggestions.get(all.find((r) => r.description === description)!.id)!;
    expect(of("FASTER PAYMENT pay-0042").suggested?.lineId).toBe(b.lineId);
    expect(of("Transfer ref123").suggested?.lineId).toBe(a.lineId);
    // One line is left for two rows: the first takes it, the second has nothing clear.
    expect(of("Cash deposit").suggested?.lineId).toBe(c.lineId);
    expect(of("Another deposit").suggested).toBeNull();
    expect(of("Another deposit").candidates).toHaveLength(3);
  });

  it("refuses a line of another amount, direction or account, and a line matched twice", async () => {
    const { companyId, move, load, rows, capital, rent } = await setup();
    const deposit = await move("2026-01-05", "1000", capital);
    const other = await move("2026-01-06", "999", capital);
    const paid = await move("2026-01-07", "-1000", rent);
    await load(csv([["2026-01-05", "Deposit", "1000.00"], ["2026-01-05", "Second", "1000.00"]]));
    const [second, first] = await rows();
    const capitalLine = deposit.entry.lines.find((l) => l.accountId === capital)!.id;

    await expectLedgerError(matchLine(db, companyId, first.id, other.lineId), "VALIDATION");
    await expectLedgerError(matchLine(db, companyId, first.id, paid.lineId), "VALIDATION");
    await expectLedgerError(matchLine(db, companyId, first.id, capitalLine), "VALIDATION");
    await matchLine(db, companyId, first.id, deposit.lineId);
    await expectLedgerError(matchLine(db, companyId, second.id, deposit.lineId), "CONFLICT");
    await expectLedgerError(matchLine(db, companyId, first.id, deposit.lineId), "CONFLICT");

    // Ignored rows leave the review list and can't be matched until restored.
    await expectLedgerError(setIgnored(db, companyId, first.id, true), "VALIDATION");
    await setIgnored(db, companyId, second.id, true);
    expect(await rows("review")).toHaveLength(0);
    expect((await rows("ignored")).map((r) => r.id)).toEqual([second.id]);
    await setIgnored(db, companyId, second.id, false);
    expect((await rows("review")).map((r) => r.id)).toEqual([second.id]);
  });

  it("locks a match once a completed reconciliation has cleared the line", async () => {
    const { companyId, bank, move, load, rows, capital, rent } = await setup();
    const deposit = await move("2026-01-05", "1000", capital);
    await move("2026-01-10", "-200", rent); // not on the statement yet
    await load(csv([["2026-01-06", "Deposit", "1000.00"]]));
    await acceptSuggestions(db, companyId, bank.id);
    const { id } = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "1000" });
    expect(await tickBulk(db, companyId, id, "matched")).toBe(1);
    const [row] = await rows();
    await unmatchLine(db, companyId, row.id); // still allowed while in progress
    await matchLine(db, companyId, row.id, deposit.lineId);
    await completeReconciliation(db, companyId, id);

    expect((await rows())[0].match).toMatchObject({ locked: true, voided: false });
    await expectLedgerError(unmatchLine(db, companyId, row.id), "IMMUTABLE");
    await expect(getPool().query("UPDATE bank_statement_lines SET journal_line_id = NULL WHERE id = ?", [row.id])).rejects.toThrow(
      /completed reconciliation/,
    );
  });

  it("flags a match whose entry was voided, and doesn't tick it", async () => {
    const { companyId, bank, move, load, rows, capital } = await setup();
    const deposit = await move("2026-01-05", "1000", capital);
    await load(csv([["2026-01-06", "Deposit", "1000.00"]]));
    await acceptSuggestions(db, companyId, bank.id);
    await reverseEntry(db, companyId, deposit.entry.id, { date: "2026-01-07" });
    expect((await rows())[0].match).toMatchObject({ voided: true, locked: false });

    const { id } = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "0" });
    expect(await tickBulk(db, companyId, id, "matched")).toBe(0);
    expect(await tickBulk(db, companyId, id, "cancelled")).toBe(2);
  });
});

describe("quick entry from a statement row", () => {
  it("posts money out and money in against the bank account and matches the row", async () => {
    const { companyId, bank, load, rows, cash, acct } = await setup();
    await load(csv([["2026-01-15", "Monthly account fee", "-15.00"], ["2026-01-31", "Interest", "3.20"]]));
    const [interest, fee] = await rows();

    const feeEntry = await postBankItem(db, companyId, fee.id, { accountId: acct("5900") });
    expect(feeEntry).toMatchObject({ status: "posted", entryDate: "2026-01-15", description: "Monthly account fee" });
    expect(feeEntry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [acct("5900"), "15.0000", "0.0000"],
      [cash, "0.0000", "15.0000"],
    ]);

    const interestEntry = await postBankItem(db, companyId, interest.id, { accountId: acct("4900"), description: "Bank interest" });
    expect(interestEntry.description).toBe("Bank interest");
    expect(interestEntry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [cash, "3.2000", "0.0000"],
      [acct("4900"), "0.0000", "3.2000"],
    ]);

    const matched = await rows("matched");
    expect(matched.map((r) => r.match?.entryId).sort()).toEqual([feeEntry.id, interestEntry.id].sort());
    expect(await rows("review")).toHaveLength(0);
    await expectLedgerError(postBankItem(db, companyId, fee.id, { accountId: acct("5900") }), "CONFLICT");
    expect((await trialBalance(db, companyId)).balanced).toBe(true);

    // Everything the statement shows is in the books, so it reconciles straight away.
    const { id } = await startReconciliation(db, companyId, bank.id, { statementDate: "2026-01-31", closingBalance: "-11.80" });
    await tickBulk(db, companyId, id, "matched");
    await completeReconciliation(db, companyId, id);
  });

  it("refuses receivables, payables, control accounts, the bank account itself and closed periods", async () => {
    const { companyId, load, rows, cash, acct, receivable } = await setup();
    await load(csv([["2026-02-10", "Something", "-40.00"]]));
    const [row] = await rows();
    await getPool().query("UPDATE accounts SET is_control = 1 WHERE id = ?", [acct("1200")]);
    for (const accountId of [receivable, acct("2010"), acct("1200"), cash, acct("5000")]) {
      await expectLedgerError(postBankItem(db, companyId, row.id, { accountId }), "ACCOUNT_INVALID");
    }
    const february = await findPeriodForDate(db, companyId, "2026-02-10");
    await closePeriod(db, companyId, february!.id);
    await expectLedgerError(postBankItem(db, companyId, row.id, { accountId: acct("5900") }), "PERIOD_CLOSED");
    // Nothing was posted and the row is still waiting.
    expect((await rows("review")).map((r) => r.id)).toEqual([row.id]);
    expect((await trialBalance(db, companyId)).rows).toHaveLength(0);
  });

  it("records a transfer to another bank account, which then waits in that account's reconciliation", async () => {
    const { companyId, petty, load, rows, cash, acct } = await setup();
    await load(csv([["2026-01-12", "ATM withdrawal", "-100.00"]]));
    const [row] = await rows();
    const entry = await postBankItem(db, companyId, row.id, { accountId: acct("1010") });
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [acct("1010"), "100.0000", "0.0000"],
      [cash, "0.0000", "100.0000"],
    ]);
    const { id } = await startReconciliation(db, companyId, petty.id, { statementDate: "2026-01-31", closingBalance: "100" });
    const rec = await getReconciliation(db, companyId, id);
    expect(rec.lines.map((l) => [l.entryId, l.moneyIn])).toEqual([[entry.id, "100.0000"]]);
  });

  it("matches a customer payment recorded from a row, keeping receivables in step", async () => {
    const { companyId, bank, load, rows, cash, acct } = await setup();
    const customer = await createCustomer(db, companyId, { name: "Beta Retail" });
    const invoice = await createInvoice(
      db,
      companyId,
      {
        customerId: customer.id,
        issueDate: "2026-01-10",
        dueDate: "2026-02-09",
        lines: [{ description: "Goods", quantity: "1", unitPrice: "100", revenueAccountId: acct("4010") }],
      },
      { issue: true },
    );
    await load(csv([["2026-01-20", "BETA RETAIL", "100.00"]]));
    const [row] = await rows();
    const payment = await recordPayment(db, companyId, {
      customerId: customer.id,
      paymentDate: row.date,
      depositAccountId: cash,
      amount: "100",
      allocations: [{ invoiceId: invoice.id, amount: "100" }],
    });
    expect(await matchEntryToStatementLine(db, companyId, row.id, payment.journalEntry!.id)).toBe(true);
    expect((await rows())[0].match?.entryId).toBe(payment.journalEntry!.id);
    // A second call changes nothing.
    expect(await matchEntryToStatementLine(db, companyId, row.id, payment.journalEntry!.id)).toBe(false);

    // Voiding the payment needs no banking rule: the row is flagged for a new match.
    await voidPayment(db, companyId, payment.id, { date: "2026-01-21" });
    expect((await rows())[0].match?.voided).toBe(true);
    expect((await receivablesCheck(db, companyId)).matches).toBe(true);
    const entry = await getEntry(db, companyId, payment.journalEntry!.id);
    expect(entry.reversedBy).not.toBeNull();
    expect((await listBankAccounts(db, companyId)).find((b) => b.id === bank.id)!.balance).toBe("0.0000");
  });
});

describe("spend and receive money", () => {
  it("posts money out and money in as one entry, split over several accounts", async () => {
    const { companyId, bank, cash, acct, rent } = await setup();
    const spent = await recordBankMoney(db, companyId, bank.id, {
      direction: "out",
      date: "2026-01-08",
      description: "Office move",
      reference: "CHQ 104",
      lines: [
        { accountId: rent, amount: "1,000.00", memo: "January" },
        { accountId: acct("5900"), amount: "20" },
      ],
    });
    expect(spent).toMatchObject({ status: "posted", entryDate: "2026-01-08", description: "Office move", reference: "CHQ 104" });
    expect(spent.entryNumber).not.toBeNull();
    expect(spent.lines.map((l) => [l.accountId, l.debit, l.credit, l.memo])).toEqual([
      [rent, "1000.0000", "0.0000", "January"],
      [acct("5900"), "20.0000", "0.0000", null],
      [cash, "0.0000", "1020.0000", null],
    ]);

    const received = await recordBankMoney(db, companyId, bank.id, {
      direction: "in",
      date: "2026-01-31",
      description: "Bank interest",
      lines: [{ accountId: acct("4900"), amount: "3.20" }],
    });
    expect(received.lines.map((l) => [l.accountId, l.debit, l.credit])).toEqual([
      [cash, "3.2000", "0.0000"],
      [acct("4900"), "0.0000", "3.2000"],
    ]);
    const balance = async () => (await listBankAccounts(db, companyId)).find((b) => b.id === bank.id)!.balance;
    expect(await balance()).toBe("-1016.8000");
    expect((await trialBalance(db, companyId)).balanced).toBe(true);

    // It is an ordinary entry: a mistake is corrected by reversing it.
    await reverseEntry(db, companyId, spent.id, { date: "2026-01-09" });
    expect(await balance()).toBe("3.2000");
  });

  it("refuses receivables, payables, control accounts, the bank account itself, incomplete lines and closed periods", async () => {
    const { companyId, bank, petty, cash, acct, rent, receivable } = await setup();
    const spend = (lines: Array<{ accountId?: number | null; amount?: string }>, over: Record<string, unknown> = {}) =>
      recordBankMoney(db, companyId, bank.id, { direction: "out", date: "2026-02-10", description: "Something", lines, ...over } as BankMoneyInput);
    await getPool().query("UPDATE accounts SET is_control = 1 WHERE id = ?", [acct("1200")]);
    for (const accountId of [receivable, acct("2010"), acct("1200"), cash, acct("5000")]) {
      await expectLedgerError(spend([{ accountId, amount: "40" }]), "ACCOUNT_INVALID");
    }
    // The form is told which line is wrong.
    const second = await expectLedgerError(spend([{ accountId: rent, amount: "10" }, { accountId: receivable, amount: "30" }]), "ACCOUNT_INVALID");
    expect(second.details?.lineErrors).toEqual({ 1: expect.stringMatching(/recorded as a payment/) });

    await expectLedgerError(spend([]), "VALIDATION");
    const incomplete = await expectLedgerError(
      spend([{ accountId: rent, amount: "0" }, { accountId: rent, amount: "-5" }, { accountId: rent, amount: "abc" }, { accountId: null, amount: "5" }, { accountId: rent, amount: "5" }]),
      "VALIDATION",
    );
    expect(Object.keys(incomplete.details?.lineErrors as object)).toEqual(["0", "1", "2", "3"]);
    await expectLedgerError(spend([{ accountId: rent, amount: "5" }], { description: "  " }), "VALIDATION");
    await expectLedgerError(spend([{ accountId: rent, amount: "5" }], { date: "10/02/2026" }), "VALIDATION");
    await expectLedgerError(spend([{ accountId: rent, amount: "5" }], { direction: "sideways" }), "VALIDATION");

    await updateBankAccount(db, companyId, petty.id, { kind: "cash", isActive: false });
    await expectLedgerError(
      recordBankMoney(db, companyId, petty.id, { direction: "out", date: "2026-02-10", description: "Stamps", lines: [{ accountId: rent, amount: "5" }] }),
      "VALIDATION",
    );
    const february = await findPeriodForDate(db, companyId, "2026-02-10");
    await closePeriod(db, companyId, february!.id);
    await expectLedgerError(spend([{ accountId: rent, amount: "5" }]), "PERIOD_CLOSED");
    // Nothing was posted.
    expect((await trialBalance(db, companyId)).rows).toHaveLength(0);
  });

  it("records a transfer to another bank account, and is offered as the match when the statement row arrives", async () => {
    const { companyId, bank, petty, load, rows, cash, acct } = await setup();
    const entry = await recordBankMoney(db, companyId, bank.id, {
      direction: "out",
      date: "2026-01-12",
      description: "Cash for the till",
      lines: [{ accountId: acct("1010"), amount: "100" }],
    });
    const { id } = await startReconciliation(db, companyId, petty.id, { statementDate: "2026-01-31", closingBalance: "100" });
    const rec = await getReconciliation(db, companyId, id);
    expect(rec.lines.map((l) => [l.entryId, l.moneyIn])).toEqual([[entry.id, "100.0000"]]);

    await load(csv([["2026-01-13", "ATM withdrawal", "-100.00"]]));
    const [row] = await rows();
    const suggestion = (await suggestMatches(db, companyId, bank.id)).get(row.id)!;
    expect(suggestion.suggested?.lineId).toBe(entry.lines.find((l) => l.accountId === cash)!.id);
  });

  it("books a foreign bank account's money in base at the table's rate, and still balances after rounding", async () => {
    const { companyId, acct, rent, cash } = await setup();
    await addCurrency(db, companyId, "EUR");
    await setRate(db, companyId, { currency: "EUR", date: "2026-02-01", rate: "1.10" });
    const eurLedger = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
    const eurBank = await createBankAccount(db, companyId, { accountId: eurLedger.id, currency: "EUR" });
    const spend = (date: string, lines: Array<{ accountId: number; amount: string }>) =>
      recordBankMoney(db, companyId, eurBank.id, { direction: "out", date, description: "Euro costs", lines });

    // No rate on or before the date: the error says which one to add.
    const noRate = await expectLedgerError(spend("2026-01-15", [{ accountId: rent, amount: "100" }]), "VALIDATION");
    expect(noRate.message).toMatch(/no EUR exchange rate/);

    // 0.33 + 0.33 + 0.34 EUR = 1.00 EUR = 1.10; the parts round to 0.36, 0.36 and 0.37, so one cent goes to the largest.
    const entry = await spend("2026-02-10", [
      { accountId: rent, amount: "0.33" },
      { accountId: acct("5900"), amount: "0.33" },
      { accountId: acct("5300"), amount: "0.34" },
    ]);
    expect(entry.lines.map((l) => [l.accountId, l.debit, l.credit, l.currency, l.foreignAmount])).toEqual([
      [rent, "0.3600", "0.0000", null, null],
      [acct("5900"), "0.3600", "0.0000", null, null],
      [acct("5300"), "0.3800", "0.0000", null, null],
      [eurLedger.id, "0.0000", "1.1000", "EUR", "1.0000"],
    ]);
    expect((await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)).toMatchObject({
      balance: "-1.0000",
      baseBalance: "-1.1000",
    });

    // Into a base-currency account the euros arrive at their base value.
    const toBase = await spend("2026-02-10", [{ accountId: cash, amount: "5" }]);
    expect(toBase.lines.map((l) => [l.accountId, l.debit, l.credit, l.foreignAmount])).toEqual([
      [cash, "5.5000", "0.0000", null],
      [eurLedger.id, "0.0000", "5.5000", "5.0000"],
    ]);
    // Paying a euro account from a base one needs both amounts, so it goes through the journal form.
    const base = (await listBankAccounts(db, companyId)).find((b) => b.accountId === cash)!;
    await expectLedgerError(
      recordBankMoney(db, companyId, base.id, { direction: "out", date: "2026-02-10", description: "To euros", lines: [{ accountId: eurLedger.id, amount: "5" }] }),
      "ACCOUNT_INVALID",
    );
  });
});
