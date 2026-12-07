/**
 * Multiple currencies: the ledger stays in the base currency (USD here),
 * foreign documents keep their own amounts, the rate they were booked at and
 * their base value, and exchange differences are posted exactly.
 */
import { describe, expect, it } from "vitest";
import {
  acceptSuggestions,
  completeReconciliation,
  createBankAccount,
  getReconciliation,
  importStatement,
  listBankAccounts,
  listStatementLines,
  postBankItem,
  reconciliationReport,
  setCleared,
  startReconciliation,
  type CsvMapping,
} from "@/lib/banking";
import { createItem, getItem } from "@/lib/catalog/items";
import {
  addCurrency,
  getRevaluation,
  listRevaluations,
  postRevaluation,
  previewRevaluation,
  rateOn,
  removeCurrency,
  requireRate,
  setRate,
  voidRevaluation,
} from "@/lib/currency";
import { createReceipt, enableInventory, getInventorySettings, listLocations, inventoryValuation } from "@/lib/inventory";
import {
  agedReceivables,
  applyCredit,
  createCreditNote,
  createCustomer,
  createInvoice,
  getInvoice,
  getPayment,
  receivablesCheck,
  recordPayment,
  recordRefund,
  updateCustomer,
  voidPayment,
} from "@/lib/invoicing";
import {
  accountBalances,
  createAccount,
  createEntry,
  getEntry,
  LedgerError,
  reverseEntry,
  trialBalance,
} from "@/lib/ledger";
import { money } from "@/lib/money";
import {
  agedPayables,
  createBill,
  createSupplier,
  getBill,
  payablesCheck,
  recordSupplierPayment,
  updateSupplier,
} from "@/lib/purchasing";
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

/**
 * A USD company with EUR switched on (1.10 from January, 1.15 from February,
 * 1.05 from March), a EUR bank account (1030), a EUR customer and supplier.
 */
async function setup() {
  const ctx = await freshCompany();
  const { companyId, acct } = ctx;
  await addCurrency(db, companyId, "EUR");
  for (const [date, rate] of [
    ["2026-01-01", "1.10"],
    ["2026-02-01", "1.15"],
    ["2026-03-01", "1.05"],
  ]) {
    await setRate(db, companyId, { currency: "EUR", date, rate });
  }
  const eurLedger = await createAccount(db, companyId, { code: "1030", name: "Euro Bank", type: "asset" });
  const eurBank = await createBankAccount(db, companyId, { accountId: eurLedger.id, currency: "EUR" });
  const customer = await createCustomer(db, companyId, { name: "Euro GmbH", currency: "EUR" });
  const supplier = await createSupplier(db, companyId, { name: "Lieferant AG", currency: "EUR" });
  const all = await accountBalances(db, companyId);
  const fxGain = all.find((a) => a.code === "4910")!.accountId;
  const fxUnrealised = all.find((a) => a.code === "4920")!.accountId;
  const payable = acct("2010");

  /** Debits minus credits of an account, optionally up to a date. */
  const net = async (accountId: number, asOf?: string) => {
    const rows = await accountBalances(db, companyId, asOf ? { asOf } : {});
    const a = rows.find((r) => r.accountId === accountId)!;
    return money(a.totalDebit).minus(a.totalCredit).toFixed(2);
  };
  /** The lines of an entry as [account id, debit, credit]. */
  const lines = async (entryId: number) =>
    (await getEntry(db, companyId, entryId)).lines.map((l) => [l.accountId, money(l.debit).toFixed(2), money(l.credit).toFixed(2)]);
  const balanced = async () => {
    const tb = await trialBalance(db, companyId);
    expect(tb.balanced).toBe(true);
  };
  const invoice = (amount: string, issueDate: string, opts: { customerId?: number; exchangeRate?: string } = {}) =>
    createInvoice(
      db,
      companyId,
      {
        customerId: opts.customerId ?? customer.id,
        issueDate,
        dueDate: issueDate,
        exchangeRate: opts.exchangeRate,
        lines: [{ description: "Work", quantity: "1", unitPrice: amount, revenueAccountId: ctx.revenue }],
      },
      { issue: true },
    );
  const pay = (
    amount: string,
    paymentDate: string,
    allocations: Array<{ invoiceId: number; amount: string }>,
    opts: { depositAccountId?: number; exchangeRate?: string; baseAmount?: string; customerId?: number } = {},
  ) =>
    recordPayment(db, companyId, {
      customerId: opts.customerId ?? customer.id,
      paymentDate,
      depositAccountId: opts.depositAccountId ?? eurLedger.id,
      amount,
      exchangeRate: opts.exchangeRate,
      baseAmount: opts.baseAmount,
      allocations,
    });
  const bill = (amount: string, billDate: string, reference: string, opts: { supplierId?: number; exchangeRate?: string } = {}) =>
    createBill(
      db,
      companyId,
      {
        supplierId: opts.supplierId ?? supplier.id,
        billDate,
        dueDate: billDate,
        supplierReference: reference,
        exchangeRate: opts.exchangeRate,
        lines: [{ description: "Service", accountId: acct("5300"), quantity: "1", unitPrice: amount }],
      },
      { post: true },
    );
  const payBill = (
    amount: string,
    paymentDate: string,
    allocations: Array<{ billId: number; amount: string }>,
    opts: { paidFromAccountId?: number; exchangeRate?: string; baseAmount?: string } = {},
  ) =>
    recordSupplierPayment(db, companyId, {
      supplierId: supplier.id,
      paymentDate,
      paidFromAccountId: opts.paidFromAccountId ?? eurLedger.id,
      amount,
      exchangeRate: opts.exchangeRate,
      baseAmount: opts.baseAmount,
      allocations,
    });
  /** Puts EUR into the EUR bank account from capital, at a rate. */
  const fund = async (date: string, eur: string, rate: string) => {
    const base = money(eur).times(rate).toFixed(2);
    const entry = await createEntry(
      db,
      companyId,
      {
        date,
        description: "Euro funding",
        lines: [
          { accountId: eurLedger.id, debit: base, foreignAmount: eur },
          { accountId: ctx.capital, credit: base },
        ],
      },
      { post: true },
    );
    return entry;
  };
  return {
    ...ctx,
    eur: eurLedger.id,
    eurBank,
    customer,
    supplier,
    fxGain,
    fxUnrealised,
    payable,
    net,
    lines,
    balanced,
    invoice,
    pay,
    bill,
    payBill,
    fund,
  };
}

describe("currencies and rates", () => {
  it("looks up the latest rate on or before a date", async () => {
    const { companyId } = await setup();
    expect(await rateOn(db, companyId, "EUR", "2026-01-01")).toBe("1.10000000");
    expect(await rateOn(db, companyId, "EUR", "2026-01-31")).toBe("1.10000000");
    expect(await rateOn(db, companyId, "EUR", "2026-02-01")).toBe("1.15000000");
    expect(await rateOn(db, companyId, "EUR", "2026-06-30")).toBe("1.05000000");
    expect(await rateOn(db, companyId, "EUR", "2025-12-31")).toBeNull();
    const err = await expectLedgerError(requireRate(db, companyId, "EUR", "2025-12-31"), "VALIDATION");
    expect(err.message).toMatch(/no EUR exchange rate/);
    // Correcting a date's rate replaces it.
    await setRate(db, companyId, { currency: "EUR", date: "2026-02-01", rate: "1.16" });
    expect(await rateOn(db, companyId, "EUR", "2026-02-15")).toBe("1.16000000");
  });

  it("refuses rates for the base currency, unknown currencies and bad numbers", async () => {
    const { companyId } = await setup();
    await expectLedgerError(addCurrency(db, companyId, "USD"), "VALIDATION");
    await expectLedgerError(addCurrency(db, companyId, "XXX"), "VALIDATION");
    await expectLedgerError(setRate(db, companyId, { currency: "USD", date: "2026-01-01", rate: "1" }), "VALIDATION");
    await expectLedgerError(setRate(db, companyId, { currency: "GBP", date: "2026-01-01", rate: "1.3" }), "VALIDATION");
    await expectLedgerError(setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "0" }), "VALIDATION");
    await expectLedgerError(setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "-1" }), "VALIDATION");
  });

  it("refuses to post a foreign document when there is no rate at all", async () => {
    const { companyId, revenue } = await setup();
    await addCurrency(db, companyId, "GBP");
    const brit = await createCustomer(db, companyId, { name: "British Ltd", currency: "GBP" });
    const input = {
      customerId: brit.id,
      issueDate: "2026-01-15",
      dueDate: "2026-01-15",
      lines: [{ description: "Work", quantity: "1", unitPrice: "100", revenueAccountId: revenue }],
    };
    const err = await expectLedgerError(createInvoice(db, companyId, input, { issue: true }), "VALIDATION");
    expect(err.message).toMatch(/no GBP exchange rate/);
    // A typed rate is enough.
    const inv = await createInvoice(db, companyId, { ...input, exchangeRate: "1.30" }, { issue: true });
    expect(inv).toMatchObject({ currency: "GBP", exchangeRate: "1.30000000", baseTotal: "130.0000" });
  });

  it("fixes a customer's or supplier's currency once they have documents", async () => {
    const { companyId, customer, supplier, invoice, bill } = await setup();
    // Free to change while there is nothing.
    const back = await updateCustomer(db, companyId, customer.id, { name: customer.name, currency: "" });
    expect(back.currency).toBeNull();
    await updateCustomer(db, companyId, customer.id, { name: customer.name, currency: "EUR" });
    await invoice("100", "2026-01-15");
    await expectLedgerError(updateCustomer(db, companyId, customer.id, { name: customer.name, currency: "" }), "VALIDATION");
    // Leaving the currency out keeps it.
    expect((await updateCustomer(db, companyId, customer.id, { name: "Euro GmbH & Co" })).currency).toBe("EUR");

    await bill("100", "2026-01-15", "B-1");
    await expectLedgerError(updateSupplier(db, companyId, supplier.id, { name: supplier.name, currency: "" }), "VALIDATION");
    await expectLedgerError(removeCurrency(db, companyId, "EUR"), "VALIDATION");
    // A currency that is not switched on can't be given to anyone.
    await expectLedgerError(createCustomer(db, companyId, { name: "Yen KK", currency: "JPY" }), "VALIDATION");
  });
});

describe("foreign invoices and bills", () => {
  it("books an invoice at its rate, with the rounding on one line", async () => {
    const { companyId, customer, acct, revenue, receivable, lines, balanced } = await setup();
    const inv = await createInvoice(
      db,
      companyId,
      {
        customerId: customer.id,
        issueDate: "2026-01-15",
        dueDate: "2026-02-14",
        lines: [
          { description: "Goods", quantity: "1", unitPrice: "100.05", taxRate: "10", revenueAccountId: acct("4010") },
          { description: "Work", quantity: "1", unitPrice: "50.05", taxRate: "10", revenueAccountId: revenue },
        ],
      },
      { issue: true },
    );
    // 150.10 + tax 15.02 = 165.12 EUR; at 1.10 = 181.632 -> 181.63.
    expect(inv).toMatchObject({ currency: "EUR", exchangeRate: "1.10000000", total: "165.1200", baseTotal: "181.6300" });
    const entry = await getEntry(db, companyId, inv.journalEntry!.id);
    const ar = entry.lines.find((l) => l.accountId === receivable)!;
    expect(ar).toMatchObject({ debit: "181.6300", currency: "EUR", foreignAmount: "165.1200" });
    // Each part converted and rounded gives 110.06 + 55.06 + 16.52 = 181.64: the cent comes off the largest line.
    const byAccount = Object.fromEntries((await lines(entry.id)).map(([id, d, c]) => [id, money(d as string).minus(c as string).toFixed(2)]));
    expect(byAccount[acct("4010")]).toBe("-110.05");
    expect(byAccount[revenue]).toBe("-55.06");
    expect(byAccount[acct("2100")]).toBe("-16.52");
    expect(entry.totalDebit).toBe(entry.totalCredit);
    await balanced();
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "181.6300" });
  });

  it("keeps a posted document's rate when the rate table changes, and takes a typed rate", async () => {
    const { companyId, invoice } = await setup();
    const inv = await invoice("1000", "2026-01-15");
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-01", rate: "1.50" });
    expect(await getInvoice(db, companyId, inv.id)).toMatchObject({ exchangeRate: "1.10000000", baseTotal: "1100.0000" });
    const typed = await invoice("1000", "2026-01-16", { exchangeRate: "1.2345" });
    expect(typed).toMatchObject({ exchangeRate: "1.23450000", baseTotal: "1234.5000" });
  });

  it("leaves base-currency documents as they were", async () => {
    const { companyId, cash, receivable, invoice, pay, lines } = await setup();
    const local = await createCustomer(db, companyId, { name: "Local Inc" });
    expect(local.currency).toBeNull();
    const inv = await invoice("250", "2026-01-15", { customerId: local.id });
    expect(inv).toMatchObject({ currency: null, exchangeRate: null, baseTotal: "250.0000" });
    const entry = await getEntry(db, companyId, inv.journalEntry!.id);
    expect(entry.lines.every((l) => l.currency === null && l.foreignAmount === null)).toBe(true);
    const p = await pay("250", "2026-01-20", [{ invoiceId: inv.id, amount: "250" }], { customerId: local.id, depositAccountId: cash });
    expect(p).toMatchObject({ currency: null, exchangeRate: "1.00000000", baseAmount: "250.0000" });
    expect(await lines(p.journalEntry!.id)).toEqual([
      [cash, "250.00", "0.00"],
      [receivable, "0.00", "250.00"],
    ]);
    // A base-currency customer can't pay straight into a foreign account.
    const inv2 = await invoice("10", "2026-01-21", { customerId: local.id });
    const err = await expectLedgerError(
      pay("10", "2026-01-22", [{ invoiceId: inv2.id, amount: "10" }], { customerId: local.id }),
      "ACCOUNT_INVALID",
    );
    expect(err.message).toMatch(/EUR account/);
  });

  it("books a bill at its rate and pays it with a loss and a gain", async () => {
    const { companyId, eur, cash, payable, fxGain, acct, bill, payBill, lines, net, balanced } = await setup();
    const b = await bill("500", "2026-01-15", "L-100");
    expect(b).toMatchObject({ currency: "EUR", exchangeRate: "1.10000000", total: "500.0000", baseTotal: "550.0000" });
    const entry = await getEntry(db, companyId, b.journalEntry!.id);
    expect(entry.lines.find((l) => l.accountId === payable)).toMatchObject({
      credit: "550.0000",
      currency: "EUR",
      foreignAmount: "500.0000",
    });
    expect(entry.lines.find((l) => l.accountId === acct("5300"))).toMatchObject({ debit: "550.0000", currency: null });

    // 200 EUR from the euro account in February (1.15): 220 of the bill for 230 of money, a loss of 10.
    const p1 = await payBill("200", "2026-02-10", [{ billId: b.id, amount: "200" }]);
    expect(p1).toMatchObject({ currency: "EUR", exchangeRate: "1.15000000", baseAmount: "230.0000" });
    expect(await lines(p1.journalEntry!.id)).toEqual([
      [payable, "220.00", "0.00"],
      [eur, "0.00", "230.00"],
      [fxGain, "10.00", "0.00"],
    ]);
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "330.0000" });

    // The rest from the dollar account, 320 USD leaving it: the last 330 of the bill, a gain of 10.
    const p2 = await payBill("300", "2026-02-20", [{ billId: b.id, amount: "300" }], { paidFromAccountId: cash, baseAmount: "320" });
    expect(p2).toMatchObject({ exchangeRate: "1.06666667", baseAmount: "320.0000" });
    expect(await lines(p2.journalEntry!.id)).toEqual([
      [payable, "330.00", "0.00"],
      [cash, "0.00", "320.00"],
      [fxGain, "0.00", "10.00"],
    ]);
    expect(await net(payable)).toBe("0.00");
    expect(await net(fxGain)).toBe("0.00");
    expect((await getBill(db, companyId, b.id)).balanceDue).toBe("0.0000");
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "0.0000" });
    await balanced();
  });

  it("values a foreign stock receipt in base currency, and only on Accounts Payable", async () => {
    const { companyId, supplier, cash, payable, acct, net, balanced } = await setup();
    await enableInventory(db, companyId, await getInventorySettings(db, companyId));
    const [main] = await listLocations(db, companyId);
    const widget = await createItem(db, companyId, {
      sku: "W-1",
      name: "Widget",
      salePrice: "20",
      revenueAccountId: acct("4010"),
      trackStock: true,
    });
    const gadget = await createItem(db, companyId, {
      sku: "G-1",
      name: "Gadget",
      salePrice: "9",
      revenueAccountId: acct("4010"),
      trackStock: true,
    });
    const input = {
      supplierId: supplier.id,
      locationId: main.id,
      receiptDate: "2026-01-15",
      creditAccountId: payable,
      lines: [
        { itemId: widget.id, quantity: "10", unitCost: "3.33" },
        { itemId: gadget.id, quantity: "3", unitCost: "1.15" },
      ],
    };
    const err = await expectLedgerError(createReceipt(db, companyId, { ...input, creditAccountId: cash }, { post: true }), "ACCOUNT_INVALID");
    expect(err.message).toMatch(/Accounts Payable|payable/i);

    // 33.30 + 3.45 = 36.75 EUR at 1.10 = 40.425 -> 40.43; lines 36.63 + 3.80 = 40.43.
    const r = await createReceipt(db, companyId, input, { post: true });
    expect(r).toMatchObject({ status: "posted", currency: "EUR", exchangeRate: "1.10000000", total: "36.7500", baseTotal: "40.4300" });
    expect((await getItem(db, companyId, widget.id)).inventoryValue).toBe("36.6300");
    expect((await getItem(db, companyId, gadget.id)).inventoryValue).toBe("3.8000");
    const v = await inventoryValuation(db, companyId);
    expect(v.difference).toBe("0.0000");
    expect(await net(payable)).toBe("-40.43");
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "40.4300" });
    const aged = await agedPayables(db, companyId, { asOf: "2026-01-31" });
    expect(aged).toMatchObject({ matches: true, total: "40.4300" });
    await balanced();
  });
});

describe("foreign customer payments", () => {
  it("posts the exchange gain into a euro account and the loss into a dollar account", async () => {
    const { companyId, eur, eurBank, cash, receivable, fxGain, invoice, pay, lines, net, balanced } = await setup();
    const inv1 = await invoice("1000", "2026-01-15");
    const inv2 = await invoice("1000", "2026-01-16");

    // Into the euro account in February: 1,000 EUR is worth 1,150, the invoice was booked at 1,100.
    const p1 = await pay("1000", "2026-02-10", [{ invoiceId: inv1.id, amount: "1000" }]);
    expect(p1).toMatchObject({ currency: "EUR", exchangeRate: "1.15000000", baseAmount: "1150.0000", unusedCredit: "0.0000" });
    expect(p1.allocations[0]).toMatchObject({ amount: "1000.0000", baseAmount: "1100.0000", sourceBaseAmount: "1150.0000" });
    expect(await lines(p1.journalEntry!.id)).toEqual([
      [eur, "1150.00", "0.00"],
      [receivable, "0.00", "1100.00"],
      [fxGain, "0.00", "50.00"],
    ]);
    const entry = await getEntry(db, companyId, p1.journalEntry!.id);
    expect(entry.lines[0]).toMatchObject({ currency: "EUR", foreignAmount: "1000.0000" });
    expect(entry.lines[1]).toMatchObject({ currency: "EUR", foreignAmount: "1000.0000" });
    const bank = (await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)!;
    expect(bank).toMatchObject({ currency: "EUR", balance: "1000.0000", baseBalance: "1150.0000" });

    // Into the dollar account, 1,040 USD arriving: a loss of 60.
    const p2 = await pay("1000", "2026-02-12", [{ invoiceId: inv2.id, amount: "1000" }], { depositAccountId: cash, baseAmount: "1040" });
    expect(p2).toMatchObject({ exchangeRate: "1.04000000", baseAmount: "1040.0000" });
    expect(await lines(p2.journalEntry!.id)).toEqual([
      [cash, "1040.00", "0.00"],
      [receivable, "0.00", "1100.00"],
      [fxGain, "60.00", "0.00"],
    ]);
    expect(await net(receivable)).toBe("0.00");
    expect(await net(fxGain)).toBe("10.00");
    expect((await getInvoice(db, companyId, inv1.id)).balanceDue).toBe("0.0000");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "0.0000" });
    await balanced();

    // Voiding is a mirror: no new exchange difference.
    await voidPayment(db, companyId, p2.id, { date: "2026-02-13" });
    expect(await net(fxGain)).toBe("-50.00");
    expect(await net(receivable)).toBe("1100.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "1100.0000" });
  });

  it("refuses an account in a third currency", async () => {
    const { companyId, invoice, pay } = await setup();
    await addCurrency(db, companyId, "GBP");
    const gbpLedger = await createAccount(db, companyId, { code: "1040", name: "Sterling Bank", type: "asset" });
    await createBankAccount(db, companyId, { accountId: gbpLedger.id, currency: "GBP" });
    const inv = await invoice("100", "2026-01-15");
    const err = await expectLedgerError(
      pay("100", "2026-01-20", [{ invoiceId: inv.id, amount: "100" }], { depositAccountId: gbpLedger.id }),
      "ACCOUNT_INVALID",
    );
    expect(err.message).toMatch(/GBP account/);
  });

  it("settles part payments exactly: the last one takes the base value left", async () => {
    const { companyId, receivable, fxGain, invoice, pay, net, balanced } = await setup();
    // 100 EUR at 1.3333 = 133.33.
    const inv = await invoice("100", "2026-01-15", { exchangeRate: "1.3333" });
    expect(inv.baseTotal).toBe("133.3300");

    const p1 = await pay("33.33", "2026-01-20", [{ invoiceId: inv.id, amount: "33.33" }], { exchangeRate: "1.25" });
    expect(p1.allocations[0]).toMatchObject({ baseAmount: "44.4400", sourceBaseAmount: "41.6600" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "88.8900" });

    const p2 = await pay("33.33", "2026-01-25", [{ invoiceId: inv.id, amount: "33.33" }], { exchangeRate: "1.40" });
    expect(p2.allocations[0]).toMatchObject({ baseAmount: "44.4400", sourceBaseAmount: "46.6600" });

    const p3 = await pay("33.34", "2026-01-30", [{ invoiceId: inv.id, amount: "33.34" }], { exchangeRate: "1.3333" });
    // 133.33 - 44.44 - 44.44 = 44.45 is what is left of the invoice.
    expect(p3.allocations[0]).toMatchObject({ baseAmount: "44.4500", sourceBaseAmount: "44.4500" });
    expect(await net(receivable)).toBe("0.00");
    // Loss 2.78, gain 2.22.
    expect(await net(fxGain)).toBe("0.56");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "0.0000", unusedCredit: "0.0000" });
    await balanced();
  });

  it("keeps an overpayment as credit at the payment's rate", async () => {
    const { companyId, receivable, fxGain, invoice, pay, net } = await setup();
    const inv = await invoice("100", "2026-01-15");
    // 150 EUR at 1.20 = 180: 100 settles the invoice (110), worth 120 of the payment; 50 EUR = 60 stays as credit.
    const p = await pay("150", "2026-01-20", [{ invoiceId: inv.id, amount: "100" }], { exchangeRate: "1.20" });
    expect(p).toMatchObject({ baseAmount: "180.0000", unusedCredit: "50.0000" });
    expect(p.allocations[0]).toMatchObject({ baseAmount: "110.0000", sourceBaseAmount: "120.0000" });
    expect(await net(receivable)).toBe("-60.00");
    expect(await net(fxGain)).toBe("-10.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "0.0000", unusedCredit: "60.0000" });
  });

  it("keeps parallel payments on one invoice consistent", async () => {
    const { companyId, receivable, invoice, pay, net, balanced } = await setup();
    const inv = await invoice("100", "2026-01-15", { exchangeRate: "1.3333" });
    const results = await Promise.allSettled([
      pay("40", "2026-01-20", [{ invoiceId: inv.id, amount: "40" }], { exchangeRate: "1.21" }),
      pay("40", "2026-01-20", [{ invoiceId: inv.id, amount: "40" }], { exchangeRate: "1.37" }),
      pay("40", "2026-01-20", [{ invoiceId: inv.id, amount: "40" }], { exchangeRate: "1.29" }),
    ]);
    // 120 > 100: exactly two fit.
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    const last = await pay("20", "2026-01-21", [{ invoiceId: inv.id, amount: "20" }], { exchangeRate: "1.5" });
    const paid = results
      .filter((r) => r.status === "fulfilled")
      .map((r) => r.value.allocations[0].baseAmount)
      .concat(last.allocations[0].baseAmount);
    expect(paid.reduce((s, b) => s.plus(b), money(0)).toFixed(2)).toBe("133.33");
    expect(await net(receivable)).toBe("0.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });
    await balanced();
  });
});

describe("foreign customer credit", () => {
  it("posts only the exchange difference when credit is applied later, and reverses it with the payment", async () => {
    const { companyId, receivable, fxGain, invoice, pay, net, lines, balanced } = await setup();
    // 100 EUR on account at 1.20 = 120 of credit.
    const p = await pay("100", "2026-01-20", [], { exchangeRate: "1.20" });
    expect(p).toMatchObject({ unusedCredit: "100.0000", baseAmount: "120.0000" });
    expect(await net(receivable)).toBe("-120.00");

    // An invoice in March at 1.05 = 52.50, settled with 50 EUR of the credit (worth 60).
    const inv = await invoice("50", "2026-03-05");
    expect(inv.baseTotal).toBe("52.5000");
    await applyCredit(db, companyId, { type: "payment", id: p.id }, { date: "2026-03-10", allocations: [{ invoiceId: inv.id, amount: "50" }] });
    const after = await getPayment(db, companyId, p.id);
    expect(after.allocations[0]).toMatchObject({ baseAmount: "52.5000", sourceBaseAmount: "60.0000" });
    const fxEntryId = after.allocations[0].fxEntryId!;
    const fxEntry = await getEntry(db, companyId, fxEntryId);
    expect(fxEntry).toMatchObject({ entryDate: "2026-03-10", status: "posted" });
    expect(await lines(fxEntryId)).toEqual([
      [receivable, "7.50", "0.00"],
      [fxGain, "0.00", "7.50"],
    ]);
    // 52.50 invoice - 60 of credit used + 7.50 difference = 0; 60 of credit left.
    expect(await net(receivable)).toBe("-60.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "60.0000" });
    for (const asOf of ["2026-01-31", "2026-03-05", "2026-03-09", "2026-03-10"]) {
      expect(await agedReceivables(db, companyId, { asOf }), asOf).toMatchObject({ matches: true });
    }

    // The difference entry belongs to the payment.
    await expectLedgerError(reverseEntry(db, companyId, fxEntryId, { date: "2026-03-11" }), "IMMUTABLE");

    await voidPayment(db, companyId, p.id, { date: "2026-03-20" });
    expect(await net(fxGain)).toBe("0.00");
    expect(await net(receivable)).toBe("52.50");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "52.5000", unusedCredit: "0.0000" });
    expect(await agedReceivables(db, companyId, { asOf: "2026-03-31" })).toMatchObject({ matches: true, total: "52.5000" });
    await balanced();
  });

  it("refunds credit at the refund's rate", async () => {
    const { companyId, eur, cash, receivable, fxGain, pay, net, lines, balanced } = await setup();
    const p = await pay("100", "2026-01-20", [], { exchangeRate: "1.20" });
    const source = { type: "payment" as const, id: p.id };
    // 40 EUR back from the euro account at 1.30: credit worth 48 costs 52, a loss of 4.
    const r1 = await recordRefund(db, companyId, source, {
      refundDate: "2026-02-01",
      paidFromAccountId: eur,
      amount: "40",
      exchangeRate: "1.30",
    });
    expect(r1).toMatchObject({ currency: "EUR", exchangeRate: "1.30000000", baseAmount: "52.0000", sourceBaseAmount: "48.0000" });
    expect(await lines(r1.journalEntry!.id)).toEqual([
      [receivable, "48.00", "0.00"],
      [eur, "0.00", "52.00"],
      [fxGain, "4.00", "0.00"],
    ]);
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "72.0000" });
    // The other 60 EUR from the dollar account for 70 USD: credit worth 72, a gain of 2.
    const r2 = await recordRefund(db, companyId, source, {
      refundDate: "2026-02-05",
      paidFromAccountId: cash,
      amount: "60",
      baseAmount: "70",
    });
    expect(r2).toMatchObject({ baseAmount: "70.0000", sourceBaseAmount: "72.0000" });
    expect(await net(receivable)).toBe("0.00");
    expect(await net(fxGain)).toBe("2.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unusedCredit: "0.0000" });
    await balanced();
  });

  it("books a credit note on an invoice at the invoice's rate", async () => {
    const { companyId, customer, receivable, revenue, fxGain, invoice, net, balanced } = await setup();
    const inv = await invoice("200", "2026-01-15");
    const line = { description: "Discount", quantity: "1", unitPrice: "50", revenueAccountId: revenue };
    // February's table rate is 1.15, but the note follows the invoice (1.10): no exchange difference.
    const linked = await createCreditNote(
      db,
      companyId,
      { customerId: customer.id, invoiceId: inv.id, issueDate: "2026-02-20", lines: [line] },
      { issue: true },
    );
    expect(linked).toMatchObject({ currency: "EUR", exchangeRate: "1.10000000", baseTotal: "55.0000" });
    expect(await net(receivable)).toBe("165.00");
    expect(await net(fxGain)).toBe("0.00");
    expect((await getInvoice(db, companyId, inv.id)).balanceDue).toBe("150.0000");

    // A credit note of its own takes its date's rate and is customer credit.
    const alone = await createCreditNote(
      db,
      companyId,
      { customerId: customer.id, issueDate: "2026-02-20", lines: [{ ...line, unitPrice: "20" }] },
      { issue: true },
    );
    expect(alone).toMatchObject({ exchangeRate: "1.15000000", baseTotal: "23.0000" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "165.0000", unusedCredit: "23.0000" });
    expect(await agedReceivables(db, companyId, { asOf: "2026-02-28" })).toMatchObject({ matches: true, total: "142.0000" });
    await balanced();
  });
});

describe("checks and aging across currencies", () => {
  it("reconcile receivables and payables to the ledger on any date", async () => {
    const { companyId, customer, supplier, cash, acct, invoice, pay, bill, payBill } = await setup();
    const local = await createCustomer(db, companyId, { name: "Local Inc" });
    const localSupplier = await createSupplier(db, companyId, { name: "Local Supplies" });
    await invoice("300", "2026-01-20", { customerId: local.id });
    const inv = await invoice("1000", "2026-01-15");
    await pay("400", "2026-02-10", [{ invoiceId: inv.id, amount: "400" }]);

    const jan = await agedReceivables(db, companyId, { asOf: "2026-01-31" });
    expect(jan).toMatchObject({ matches: true, total: "1400.0000", currency: null, revaluation: "0.0000" });
    const feb = await agedReceivables(db, companyId, { asOf: "2026-02-28" });
    // 400 EUR settles 440 of the invoice's 1,100.
    expect(feb).toMatchObject({ matches: true, total: "960.0000", ledgerBalance: "960.0000" });
    const euro = feb.customers.find((c) => c.customerId === customer.id)!;
    expect(euro.total).toBe("660.0000");
    expect(euro.invoices[0]).toMatchObject({ currency: "EUR", foreignBalance: "600.0000", balance: "660.0000" });
    // One customer: in their own currency.
    const own = await agedReceivables(db, companyId, { asOf: "2026-02-28", customerId: customer.id });
    expect(own).toMatchObject({ currency: "EUR", total: "600.0000" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidInvoices: "960.0000" });

    await createBill(
      db,
      companyId,
      {
        supplierId: localSupplier.id,
        billDate: "2026-01-20",
        dueDate: "2026-01-20",
        supplierReference: "LOC-1",
        lines: [{ description: "Paper", accountId: acct("5400"), quantity: "1", unitPrice: "80" }],
      },
      { post: true },
    );
    const b = await bill("500", "2026-01-15", "L-1");
    await payBill("100", "2026-02-10", [{ billId: b.id, amount: "100" }], { paidFromAccountId: cash, baseAmount: "118" });
    expect(await agedPayables(db, companyId, { asOf: "2026-01-31" })).toMatchObject({ matches: true, total: "630.0000" });
    const febAp = await agedPayables(db, companyId, { asOf: "2026-02-28" });
    expect(febAp).toMatchObject({ matches: true, total: "520.0000" });
    expect(febAp.suppliers.find((s) => s.supplierId === supplier.id)!.bills[0]).toMatchObject({
      currency: "EUR",
      foreignBalance: "400.0000",
      balance: "440.0000",
    });
    expect(await agedPayables(db, companyId, { asOf: "2026-02-28", supplierId: supplier.id })).toMatchObject({
      currency: "EUR",
      total: "400.0000",
    });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true, unpaidBills: "520.0000" });
  });
});

describe("foreign bank accounts", () => {
  it("carries the foreign amount on every line and refuses lines without it", async () => {
    const { companyId, eur, eurBank, cash, capital, fund } = await setup();
    const entry = await fund("2026-01-10", "1000", "1.10");
    expect(entry.lines[0]).toMatchObject({ debit: "1100.0000", currency: "EUR", foreignAmount: "1000.0000" });
    await expectLedgerError(
      createEntry(
        db,
        companyId,
        {
          date: "2026-01-11",
          description: "No euro amount",
          lines: [
            { accountId: eur, debit: "100" },
            { accountId: capital, credit: "100" },
          ],
        },
        { post: true },
      ),
      "VALIDATION",
    );
    // A foreign amount means nothing on a base-currency account: it is dropped.
    const plain = await createEntry(
      db,
      companyId,
      {
        date: "2026-01-11",
        description: "Plain",
        lines: [
          { accountId: cash, debit: "100", foreignAmount: "90" },
          { accountId: capital, credit: "100" },
        ],
      },
      { post: true },
    );
    expect(plain.lines[0]).toMatchObject({ currency: null, foreignAmount: null });

    // A transfer between currencies is one entry with both amounts: 500 EUR bought for 580 USD.
    await createEntry(
      db,
      companyId,
      {
        date: "2026-01-12",
        description: "Buy euros",
        lines: [
          { accountId: eur, debit: "580", foreignAmount: "500" },
          { accountId: cash, credit: "580" },
        ],
      },
      { post: true },
    );
    const bank = (await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)!;
    expect(bank).toMatchObject({ balance: "1500.0000", baseBalance: "1680.0000" });

    // Reversing keeps the foreign amount, so the euro balance goes back too.
    await reverseEntry(db, companyId, entry.id, { date: "2026-01-13" });
    const after = (await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)!;
    expect(after).toMatchObject({ balance: "500.0000", baseBalance: "580.0000" });
  });

  it("only becomes a foreign account while its ledger account is empty", async () => {
    const { companyId, capital } = await setup();
    const used = await createAccount(db, companyId, { code: "1050", name: "Old Account", type: "asset" });
    await createEntry(
      db,
      companyId,
      {
        date: "2026-01-10",
        description: "Opening",
        lines: [
          { accountId: used.id, debit: "10" },
          { accountId: capital, credit: "10" },
        ],
      },
      { post: true },
    );
    const err = await expectLedgerError(createBankAccount(db, companyId, { accountId: used.id, currency: "EUR" }), "VALIDATION");
    expect(err.message).toMatch(/already has entries/);
  });

  it("imports, matches, quick-enters and reconciles in its own currency", async () => {
    const { companyId, eur, eurBank, cash, acct, fund, lines } = await setup();
    await fund("2026-01-10", "1000", "1.10");
    await importStatement(db, companyId, eurBank.id, {
      fileName: "eur.csv",
      text: csv([
        ["2026-01-10", "Deposit", "1000.00"],
        ["2026-01-20", "Bank fee", "-25.00"],
      ]),
      mapping: SIGNED,
    });
    // The deposit is found by its euro amount, not its dollar value.
    expect(await acceptSuggestions(db, companyId, eurBank.id)).toBe(1);
    const rows = await listStatementLines(db, companyId, eurBank.id, { filter: "review" });
    expect(rows).toHaveLength(1);
    // Quick entry converts at the row date's rate: 25 EUR = 27.50.
    const fee = await postBankItem(db, companyId, rows[0].id, { accountId: acct("5900"), description: "Bank fee" });
    expect(await lines(fee.id)).toEqual(
      expect.arrayContaining([
        [acct("5900"), "27.50", "0.00"],
        [eur, "0.00", "27.50"],
      ]),
    );
    expect(fee.lines.find((l) => l.accountId === eur)).toMatchObject({ currency: "EUR", foreignAmount: "25.0000" });
    // Not straight to an account in another currency.
    await importStatement(db, companyId, eurBank.id, {
      fileName: "eur2.csv",
      text: csv([["2026-01-22", "To dollar account", "-100.00"]]),
      mapping: SIGNED,
    });
    const [transfer] = await listStatementLines(db, companyId, eurBank.id, { filter: "review" });
    // The dollar account is a base account, so this is allowed at the row's rate.
    const moved = await postBankItem(db, companyId, transfer.id, { accountId: cash, description: "Transfer" });
    expect(moved.lines.find((l) => l.accountId === cash)).toMatchObject({ debit: "110.0000", currency: null });

    const rec = await startReconciliation(db, companyId, eurBank.id, { statementDate: "2026-01-31", closingBalance: "875.00" });
    const detail = await getReconciliation(db, companyId, rec.id);
    expect(detail.lines.map((l) => [l.moneyIn, l.moneyOut]).sort()).toEqual(
      [
        ["1000.0000", "0.0000"],
        ["0.0000", "25.0000"],
        ["0.0000", "100.0000"],
      ].sort(),
    );
    await setCleared(db, companyId, rec.id, { lineIds: detail.lines.map((l) => l.lineId), cleared: true });
    await completeReconciliation(db, companyId, rec.id);
    const report = await reconciliationReport(db, companyId, rec.id);
    expect(report).toMatchObject({ reconciles: true, ledgerBalance: "875.0000" });
  });
});

describe("revaluation", () => {
  /** An open invoice (1,000 EUR), an open bill (400 EUR) and 500 EUR in the bank, all at 1.10; 1.20 at month end. */
  async function world() {
    const ctx = await setup();
    const { companyId } = ctx;
    await setRate(db, companyId, { currency: "EUR", date: "2026-01-31", rate: "1.20" });
    await setRate(db, companyId, { currency: "EUR", date: "2026-02-28", rate: "1.25" });
    const inv = await ctx.invoice("1000", "2026-01-15");
    const b = await ctx.bill("400", "2026-01-15", "L-1");
    const funding = await ctx.fund("2026-01-10", "500", "1.10");
    return { ...ctx, inv, b, funding };
  }

  it("previews and posts the adjustment per currency, and undoes the open items the next day", async () => {
    const { companyId, eur, eurBank, receivable, payable, fxUnrealised, net, balanced } = await world();
    const preview = await previewRevaluation(db, companyId, "2026-01-31");
    expect(preview).toMatchObject({ missingRates: [], netGain: "110.0000", nothingToPost: false, blockedBy: null });
    const row = (kind: string) => preview.rows.find((r) => r.kind === kind)!;
    expect(row("receivable")).toMatchObject({
      currency: "EUR",
      foreignBalance: "1000.0000",
      rate: "1.20000000",
      baseBefore: "1100.0000",
      baseAfter: "1200.0000",
      adjustment: "100.0000",
    });
    expect(row("payable")).toMatchObject({ foreignBalance: "400.0000", baseBefore: "440.0000", baseAfter: "480.0000", adjustment: "40.0000" });
    expect(row("bank")).toMatchObject({
      bankAccountId: eurBank.id,
      foreignBalance: "500.0000",
      baseBefore: "550.0000",
      baseAfter: "600.0000",
      adjustment: "50.0000",
    });

    const rev = await postRevaluation(db, companyId, { date: "2026-01-31" });
    expect(rev).toMatchObject({ label: "REV-0001", status: "posted", netGain: "110.0000", canVoid: true });
    expect(rev.openItemsEntry).toMatchObject({ entryDate: "2026-01-31" });
    expect(rev.unwindEntry).toMatchObject({ entryDate: "2026-02-01" });
    expect(rev.bankEntry).toMatchObject({ entryDate: "2026-01-31" });

    // On the date: receivables 1,200, payables 480, bank 600.
    expect(await net(receivable, "2026-01-31")).toBe("1200.00");
    expect(await net(payable, "2026-01-31")).toBe("-480.00");
    expect(await net(eur, "2026-01-31")).toBe("600.00");
    expect(await net(fxUnrealised, "2026-01-31")).toBe("-110.00");
    // The next day the open items are back at their booked values; the bank keeps its new value.
    expect(await net(receivable, "2026-02-01")).toBe("1100.00");
    expect(await net(payable, "2026-02-01")).toBe("-440.00");
    expect(await net(eur, "2026-02-01")).toBe("600.00");
    expect(await net(fxUnrealised, "2026-02-01")).toBe("-50.00");
    const bank = (await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)!;
    expect(bank).toMatchObject({ balance: "500.0000", baseBalance: "600.0000" });

    // The reports show the adjustment on its date and still tie.
    const onDate = await agedReceivables(db, companyId, { asOf: "2026-01-31" });
    expect(onDate).toMatchObject({ matches: true, revaluation: "100.0000", total: "1200.0000" });
    const dayAfter = await agedReceivables(db, companyId, { asOf: "2026-02-01" });
    expect(dayAfter).toMatchObject({ matches: true, revaluation: "0.0000", total: "1100.0000" });
    expect(await agedPayables(db, companyId, { asOf: "2026-01-31" })).toMatchObject({ matches: true, revaluation: "40.0000", total: "480.0000" });
    expect(await agedPayables(db, companyId, { asOf: "2026-02-01" })).toMatchObject({ matches: true, total: "440.0000" });
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });
    expect(await payablesCheck(db, companyId)).toMatchObject({ matches: true });
    await balanced();
  });

  it("leaves settlement gains exact and its lines out of the bank reconciliation", async () => {
    const { companyId, eurBank, receivable, fxGain, inv, pay, net } = await world();
    const rev = await postRevaluation(db, companyId, { date: "2026-01-31" });
    // Paid in February at 1.15: the gain is against the booked 1,100, not the revalued 1,200.
    await pay("1000", "2026-02-10", [{ invoiceId: inv.id, amount: "1000" }], { exchangeRate: "1.15" });
    expect(await net(fxGain)).toBe("-50.00");
    expect(await net(receivable)).toBe("0.00");
    expect(await receivablesCheck(db, companyId)).toMatchObject({ matches: true });

    // The statement shows 500 EUR at month end; the revaluation line is not something to tick.
    const rec = await startReconciliation(db, companyId, eurBank.id, { statementDate: "2026-01-31", closingBalance: "500.00" });
    const detail = await getReconciliation(db, companyId, rec.id);
    expect(detail.lines.map((l) => [l.moneyIn, l.moneyOut])).toEqual([["500.0000", "0.0000"]]);
    await setCleared(db, companyId, rec.id, { lineIds: detail.lines.map((l) => l.lineId), cleared: true });
    await completeReconciliation(db, companyId, rec.id);
    expect(await reconciliationReport(db, companyId, rec.id)).toMatchObject({ reconciles: true });
    expect((await listBankAccounts(db, companyId)).find((b) => b.id === eurBank.id)!.uncleared).toBe(1); // the payment

    // Its entries can't be reversed by hand.
    const err = await expectLedgerError(reverseEntry(db, companyId, rev.bankEntry!.id, { date: "2026-02-02" }), "IMMUTABLE");
    expect(err.message).toMatch(/REV-0001/);
  });

  it("is dated after the last one, and only the latest can be voided", async () => {
    const { companyId, eur, receivable, payable, fxUnrealised, inv, pay, net, balanced } = await world();
    const first = await postRevaluation(db, companyId, { date: "2026-01-31" });
    await expectLedgerError(postRevaluation(db, companyId, { date: "2026-01-31" }), "VALIDATION");
    await expectLedgerError(postRevaluation(db, companyId, { date: "2026-01-20" }), "VALIDATION");
    expect((await previewRevaluation(db, companyId, "2026-01-25")).blockedBy).toMatchObject({ label: "REV-0001" });

    await pay("1000", "2026-02-10", [{ invoiceId: inv.id, amount: "1000" }], { exchangeRate: "1.15" });
    // End of February at 1.25: no receivables left; payables 400 EUR 440 -> 500; bank 1,500 EUR 1,750 -> 1,875.
    const preview = await previewRevaluation(db, companyId, "2026-02-28");
    expect(preview.rows.find((r) => r.kind === "receivable")?.adjustment ?? "0.0000").toBe("0.0000");
    expect(preview.rows.find((r) => r.kind === "payable")).toMatchObject({ baseBefore: "440.0000", adjustment: "60.0000" });
    expect(preview.rows.find((r) => r.kind === "bank")).toMatchObject({
      foreignBalance: "1500.0000",
      baseBefore: "1750.0000",
      adjustment: "125.0000",
    });
    const second = await postRevaluation(db, companyId, { date: "2026-02-28" });
    expect(second).toMatchObject({ label: "REV-0002", netGain: "65.0000" });
    // The list totals each revaluation's own lines.
    expect((await listRevaluations(db, companyId)).map((r) => [r.label, r.netGain])).toEqual([
      ["REV-0002", "65.0000"],
      ["REV-0001", "110.0000"],
    ]);
    expect((await getRevaluation(db, companyId, first.id)).canVoid).toBe(false);
    await expectLedgerError(voidRevaluation(db, companyId, first.id), "VALIDATION");

    const voided = await voidRevaluation(db, companyId, second.id);
    expect(voided.status).toBe("void");
    expect(await net(eur)).toBe("1750.00");
    expect(await net(payable)).toBe("-440.00");
    await voidRevaluation(db, companyId, first.id);
    expect(await net(fxUnrealised)).toBe("0.00");
    expect(await net(eur)).toBe("1700.00");
    expect(await net(receivable)).toBe("0.00");
    expect(await agedPayables(db, companyId, { asOf: "2026-01-31" })).toMatchObject({ matches: true, revaluation: "0.0000" });
    await balanced();
    // The number is not reused.
    expect(await postRevaluation(db, companyId, { date: "2026-03-31" })).toMatchObject({ label: "REV-0003" });
  });

  it("needs a rate for every currency with a balance, and something to adjust", async () => {
    const { companyId, revenue } = await setup();
    // Nothing in a foreign currency yet.
    const empty = await previewRevaluation(db, companyId, "2026-01-31");
    expect(empty.nothingToPost).toBe(true);
    await expectLedgerError(postRevaluation(db, companyId, { date: "2026-01-31" }), "VALIDATION");

    await addCurrency(db, companyId, "GBP");
    const brit = await createCustomer(db, companyId, { name: "British Ltd", currency: "GBP" });
    await createInvoice(
      db,
      companyId,
      {
        customerId: brit.id,
        issueDate: "2026-01-15",
        dueDate: "2026-01-15",
        exchangeRate: "1.30",
        lines: [{ description: "Work", quantity: "1", unitPrice: "100", revenueAccountId: revenue }],
      },
      { issue: true },
    );
    const preview = await previewRevaluation(db, companyId, "2026-01-31");
    expect(preview.missingRates).toEqual(["GBP"]);
    const err = await expectLedgerError(postRevaluation(db, companyId, { date: "2026-01-31" }), "VALIDATION");
    expect(err.message).toMatch(/GBP/);
  });
});
