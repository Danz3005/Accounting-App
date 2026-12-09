/**
 * The demo data: about six months of realistic activity (June to early
 * December 2026) for a coffee equipment and supplies shop, so the app can be
 * tried with real-looking books. `scripts/seed-demo.ts` is the command
 * (`npm run db:seed-demo -- you@example.com`); `tests/demo-seed.test.ts` runs
 * the same function on a fresh company and checks that the books reconcile.
 *
 * Everything goes through the service layer as the user, so every ledger,
 * stock and payment rule applies and the audit log names them.
 *
 * It is built in parts (`DEMO_PARTS`). Each part looks for its own marker and
 * is added only when it is missing, so a company seeded by an older version
 * gets the newer parts and nothing is ever added twice:
 *
 * - books: customers, suppliers, items, daily sales and purchases. Stock
 *   bought on account becomes supplier bills (paid on the 20th); utilities
 *   arrive as monthly bills.
 * - credits: credit notes, a deposit applied later, a refunded overpayment
 *   and recurring invoices.
 * - banking: a reconciled October, an imported November statement and a
 *   reconciliation in progress.
 * - currencies: a euro customer, supplier and bank account, with a month-end
 *   revaluation.
 * - supplier-credits: a supplier credit note taken off a bill, goods sent
 *   back to a supplier from stock, an overpayment applied to a later bill and
 *   the rest refunded, and a deposit that is still unused supplier credit.
 * - opening: unpaid invoices, a customer credit and a bill brought over from
 *   the old books, with the opening entry that balances them.
 *
 * The parts after "books" look everything up by name and date what touches
 * the main bank account after 30 November, so the bank reconciliations are
 * not disturbed. The company needs the inventory module on, with its
 * accounts set.
 */
import Decimal from "decimal.js";
import { and, eq } from "drizzle-orm";
import type { Executor } from "../src/db";
import {
  accounts,
  bankReconciliations,
  bills,
  companies,
  customers,
  items,
  itemStock,
  recurringInvoices,
  suppliers,
} from "../src/db/schema";
import {
  acceptSuggestions,
  completeReconciliation,
  createBankAccount,
  getReconciliation,
  importStatement,
  listBankAccounts,
  setCleared,
  startReconciliation,
  tickBulk,
  updateBankAccount,
  updateReconciliation,
  type CsvMapping,
} from "../src/lib/banking";
import { addCurrency, postRevaluation, setRate } from "../src/lib/currency";
import { toCsv } from "../src/lib/csv";
import { money, sum } from "../src/lib/money";
import { createItem } from "../src/lib/catalog/items";
import { hasFeature } from "../src/lib/features";
import { countSheet, createLocation, createReceipt, getInventorySettings, listLocations } from "../src/lib/inventory";
import { postAdjustment, postStockCount } from "../src/lib/inventory/adjustments";
import { accountNet } from "../src/lib/inventory/module";
import { voidReceipt } from "../src/lib/inventory/receipts";
import { postTransfer } from "../src/lib/inventory/transfers";
import { createCreditNote } from "../src/lib/invoicing/credit-notes";
import { applyCredit, recordRefund } from "../src/lib/invoicing/credits";
import { createCustomer } from "../src/lib/invoicing/customers";
import { createInvoice, issueInvoice, voidInvoice, type InvoiceLineInput } from "../src/lib/invoicing/invoices";
import { openInvoices, recordPayment, voidPayment, type PaymentInput } from "../src/lib/invoicing/payments";
import { createDueInvoices, createRecurring, setRecurringPaused } from "../src/lib/invoicing/recurring";
import { runAs, type Actor } from "../src/lib/ledger/audit";
import { createAccount } from "../src/lib/ledger/accounts";
import { createEntry } from "../src/lib/ledger/entries";
import {
  createOpeningBalanceAccount,
  createOpeningDocument,
  getOpeningAccount,
  listOpeningBalances,
  listOpeningDocuments,
  postOpeningBalances,
  type OpeningKind,
} from "../src/lib/opening";
import { createBill } from "../src/lib/purchasing/bills";
import { applySupplierCredit, recordSupplierRefund } from "../src/lib/purchasing/credits";
import { createSupplierCredit } from "../src/lib/purchasing/supplier-credits";
import { openBills, recordSupplierPayment } from "../src/lib/purchasing/supplier-payments";
import { createSupplier } from "../src/lib/purchasing/suppliers";
import { createTaxCode, listTaxCodes } from "../src/lib/tax";

const START = "2026-06-01";
const END = "2026-12-03"; // last day with activity (today is 2026-12-04)

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/** Deterministic random numbers, so every run produces the same books. */
function mulberry32(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = mulberry32(20260601);
const chance = (p: number) => rand() < p;
const between = (lo: number, hi: number) => lo + Math.floor(rand() * (hi - lo + 1));
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay(); // 0 = Sunday
const isBusinessDay = (iso: string) => weekday(iso) !== 0 && weekday(iso) !== 6;
const cents = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
/** base x (1 ± spread), rounded to cents. */
const vary = (base: string, spread: number) => cents(new Decimal(base).times(1 - spread + rand() * spread * 2));

// ---------------------------------------------------------------------------
// The demo business: a coffee equipment and supplies shop that also installs,
// services and trains.
// ---------------------------------------------------------------------------

type PayHabit = "prompt" | "slow" | "partial" | "late";

const CUSTOMERS: Array<{ name: string; email: string; phone: string; address: string; habit: PayHabit; terms: number; beans: boolean }> = [
  { name: "Brightside Café", email: "accounts@brightside.example", phone: "555-0101", address: "12 Market St\nSpringfield", habit: "prompt", terms: 30, beans: true },
  { name: "Northgate Office Park", email: "ap@northgate.example", phone: "555-0102", address: "400 Northgate Blvd\nSpringfield", habit: "slow", terms: 45, beans: false },
  { name: "Lumen Bakery", email: "hello@lumenbakery.example", phone: "555-0103", address: "8 Baker Lane\nShelbyville", habit: "prompt", terms: 30, beans: true },
  { name: "Harbor & Pine Restaurant", email: "office@harborpine.example", phone: "555-0104", address: "1 Pier Rd\nSpringfield", habit: "partial", terms: 30, beans: true },
  { name: "Kettle Street Co-op", email: "finance@kettlecoop.example", phone: "555-0105", address: "77 Kettle St\nCapital City", habit: "slow", terms: 30, beans: true },
  { name: "Blue Fern Hotel", email: "purchasing@bluefern.example", phone: "555-0106", address: "250 Lakeshore Dr\nCapital City", habit: "prompt", terms: 30, beans: false },
  { name: "Copperleaf Studio", email: "studio@copperleaf.example", phone: "555-0107", address: "3 Arts Row\nShelbyville", habit: "late", terms: 30, beans: false },
  { name: "Daily Grind Kiosk", email: "dailygrind@example.com", phone: "555-0108", address: "Central Station, Unit 4\nSpringfield", habit: "partial", terms: 15, beans: true },
];

const SUPPLIERS = [
  { name: "Atlas Espresso Equipment", email: "orders@atlas-espresso.example", phone: "555-0201", address: "900 Industrial Way\nPortsmouth", taxId: "AT-449120" },
  { name: "Highland Roasters", email: "wholesale@highlandroast.example", phone: "555-0202", address: "15 Mill Rd\nHighland", taxId: "HR-118833" },
  { name: "PackRight Supplies", email: "sales@packright.example", phone: "555-0203", address: "61 Depot St\nOgdenville", taxId: "PR-552019" },
  { name: "Springfield Power & Water", email: "billing@spw.example", phone: "555-0299", address: "1 Utility Plaza\nSpringfield", taxId: "SPW-000417", paymentTermsDays: 14 },
];
const UTILITY_SUPPLIER = 3; // index into SUPPLIERS: billed monthly, not a stock supplier

type Stocked = {
  key: string;
  sku: string;
  name: string;
  unit: string;
  salePrice: string;
  cost: string;
  supplier: number; // index into SUPPLIERS
  reorder: number; // shop reorder level
  target: number; // shop restocks up to this
  batch: number; // warehouse buys this many at a time
  sell: [number, number]; // quantity per invoice line
};

const STOCKED: Stocked[] = [
  { key: "machine", sku: "ESP-200", name: "Espresso machine, 2 group", unit: "each", salePrice: "1450.00", cost: "910.00", supplier: 0, reorder: 2, target: 4, batch: 6, sell: [1, 1] },
  { key: "grinder", sku: "GRD-64", name: "Commercial burr grinder", unit: "each", salePrice: "420.00", cost: "236.00", supplier: 0, reorder: 2, target: 5, batch: 8, sell: [1, 2] },
  { key: "frother", sku: "FRO-10", name: "Milk frothing jug set", unit: "set", salePrice: "85.00", cost: "41.50", supplier: 0, reorder: 4, target: 10, batch: 20, sell: [1, 4] },
  { key: "beans", sku: "BEAN-H1", name: "House blend beans", unit: "kg", salePrice: "24.00", cost: "11.20", supplier: 1, reorder: 20, target: 60, batch: 120, sell: [5, 20] },
  { key: "cups", sku: "CUP-12", name: "Paper cups 12oz (case of 500)", unit: "case", salePrice: "58.00", cost: "31.00", supplier: 2, reorder: 6, target: 20, batch: 40, sell: [1, 6] },
  { key: "descaler", sku: "DSC-1", name: "Descaling solution 1L", unit: "bottle", salePrice: "14.00", cost: "5.10", supplier: 2, reorder: 8, target: 24, batch: 48, sell: [2, 8] },
];

const SERVICES = [
  { key: "install", sku: "SVC-INST", name: "Machine installation", unit: "job", salePrice: "180.00" },
  { key: "maint", sku: "SVC-MAINT", name: "Maintenance visit", unit: "visit", salePrice: "95.00" },
  { key: "training", sku: "SVC-TRAIN", name: "Barista training", unit: "hour", salePrice: "65.00" },
];

const GOODS_TAX = "8";
const GOODS_TAX_CODE = "GST8";
/** The demo tax code, set by ensureTaxCode before any document is built. */
let goodsTaxCodeId: number | null = null;

/** The 8% tax code the demo documents use, created on the first run. */
async function ensureTaxCode(db: Executor, companyId: number) {
  const existing = (await listTaxCodes(db, companyId)).find((c) => c.code === GOODS_TAX_CODE);
  const code = existing ?? (await createTaxCode(db, companyId, { code: GOODS_TAX_CODE, name: "Goods and services tax", rate: GOODS_TAX }));
  // A code someone changed is left alone: the lines then keep the typed rate.
  goodsTaxCodeId = code.isActive && money(code.rate).eq(GOODS_TAX) ? code.id : null;
}

// ---------------------------------------------------------------------------

export const DEMO_PARTS = ["books", "credits", "banking", "currencies", "supplier-credits", "opening"] as const;
export type DemoPart = (typeof DEMO_PARTS)[number];

/** Where the progress lines go: the console for the command, nowhere for the test. */
let log: (line: string) => void = console.log;

/** Which parts of the demo data the company already has. */
async function demoPartsPresent(db: Executor, companyId: number): Promise<Set<DemoPart>> {
  const here = new Set<DemoPart>();
  const [books] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.name, CUSTOMERS[0].name)));
  if (books) here.add("books");
  const [credits] = await db
    .select({ id: recurringInvoices.id })
    .from(recurringInvoices)
    .where(and(eq(recurringInvoices.companyId, companyId), eq(recurringInvoices.name, MAINTENANCE_CONTRACT)));
  if (credits) here.add("credits");
  const [banking] = await db
    .select({ id: bankReconciliations.id })
    .from(bankReconciliations)
    .where(eq(bankReconciliations.companyId, companyId))
    .limit(1);
  if (banking) here.add("banking");
  const [currencies] = await db
    .select({ id: customers.id })
    .from(customers)
    .where(and(eq(customers.companyId, companyId), eq(customers.name, FOREIGN_CUSTOMER)));
  if (currencies) here.add("currencies");
  const [supplierCredits] = await db
    .select({ id: bills.id })
    .from(bills)
    .where(and(eq(bills.companyId, companyId), eq(bills.supplierReference, MISPRINT_BILL)));
  if (supplierCredits) here.add("supplier-credits");
  // Opening balances someone typed count too: the demo never adds a second set.
  const opening = (await listOpeningBalances(db, companyId)).length + (await listOpeningDocuments(db, companyId)).length;
  if (opening > 0) here.add("opening");
  return here;
}

/**
 * Adds the demo data to a company, as `actor`. Returns the parts it added:
 * all of them for a company without demo data, only the missing ones for a
 * company that has the older parts, none when everything is there.
 */
export async function seedDemo(
  db: Executor,
  companyId: number,
  actor: Actor,
  opts: { log?: (line: string) => void } = {},
): Promise<{ added: DemoPart[] }> {
  if (!(await hasFeature(db, companyId, "inventory"))) {
    throw new Error("Turn on Inventory (Settings → Features) for this company first.");
  }
  const here = await demoPartsPresent(db, companyId);
  const added = DEMO_PARTS.filter((part) => !here.has(part));
  if (added.length === 0) return { added };

  log = opts.log ?? console.log;
  rand = mulberry32(20260601); // the same books on every run
  const parts: Record<DemoPart, (db: Executor, companyId: number) => Promise<void>> = {
    books: seed,
    credits: seedCreditsAndRecurring,
    banking: seedBanking,
    currencies: seedCurrencies,
    "supplier-credits": seedSupplierCredits,
    opening: seedOpening,
  };
  await runAs(actor, async () => {
    await ensureTaxCode(db, companyId);
    for (const part of added) await parts[part](db, companyId);
  });
  return { added };
}

const MAINTENANCE_CONTRACT = "Monthly maintenance contract";
const FOREIGN_CUSTOMER = "Café Lumière";
/** The supplier's number of the bill the supplier credit part starts with. */
const MISPRINT_BILL = "PR-88431";

/**
 * Supplier credit, all in early December. PackRight: a bill for printed cups,
 * a credit note for a misprinted case taken off it, the bill then paid in
 * full by mistake (the credit note forgotten), the credit that leaves applied
 * to the next bill and the rest refunded. Atlas: two units sent back from the
 * warehouse on a credit note, which takes them out of stock at average cost,
 * and a deposit for an order not billed yet, which stays as supplier credit.
 * Looks everything up by name, so it also runs on top of older demo data.
 */
async function seedSupplierCredits(db: Executor, companyId: number) {
  const acctRows = await db.select().from(accounts).where(eq(accounts.companyId, companyId));
  const acct = (code: string) => {
    const a = acctRows.find((r) => r.code === code);
    if (!a) throw new Error(`Account ${code} is missing from the chart.`);
    return a.id;
  };
  const BANK = acct("1020");
  const SUPPLIES = acct("5400");
  const supplierRows = await db.select().from(suppliers).where(eq(suppliers.companyId, companyId));
  const supplier = (name: string) => {
    const row = supplierRows.find((r) => r.name === name);
    if (!row) throw new Error(`Supplier ${name} is missing.`);
    return row.id;
  };
  const packright = supplier("PackRight Supplies");
  const atlas = supplier("Atlas Espresso Equipment");
  const taxed = { taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId };

  // 1. Cups with the shop's own print: an expense, not stock.
  const cups = await createBill(
    db,
    companyId,
    {
      supplierId: packright,
      billDate: "2026-11-28",
      supplierReference: MISPRINT_BILL,
      notes: "Seasonal cups with the shop's own print, for the Christmas counter.",
      lines: [{ description: "Printed cups 12oz, seasonal design (case of 500)", accountId: SUPPLIES, quantity: "4", unitPrice: "95.00", ...taxed }],
    },
    { post: true },
  );
  // One case was misprinted: the credit note comes off the bill.
  await createSupplierCredit(
    db,
    companyId,
    {
      supplierId: packright,
      billId: cups.id,
      creditDate: "2026-12-01",
      supplierReference: "PR-CN-0417",
      notes: "One case arrived with the print off-centre: 10% off the order.",
      lines: [{ description: "Allowance for the misprinted case", accountId: SUPPLIES, quantity: "1", unitPrice: "38.00", ...taxed }],
    },
    { post: true },
  );
  // The bill is paid in full all the same: what is above its balance is supplier credit.
  const owed = (await openBills(db, companyId, packright)).find((b) => b.id === cups.id);
  if (!owed) throw new Error(`Bill ${MISPRINT_BILL} should still be owed.`);
  const payment = await recordSupplierPayment(db, companyId, {
    supplierId: packright,
    paymentDate: "2026-12-02",
    paidFromAccountId: BANK,
    method: "bank_transfer",
    reference: `BACS-${MISPRINT_BILL}`,
    notes: "Paid in full by mistake: the credit note was not taken off.",
    amount: cents(new Decimal(cups.total)),
    allocations: [{ billId: cups.id, amount: cents(new Decimal(owed.balance)) }],
  });
  // Part of that credit pays the next bill, and PackRight sends the rest back.
  const next = await createBill(
    db,
    companyId,
    {
      supplierId: packright,
      billDate: END,
      supplierReference: "PR-88502",
      lines: [{ description: "Wooden stirrers and napkins", accountId: SUPPLIES, quantity: "1", unitPrice: "22.00", ...taxed }],
    },
    { post: true },
  );
  await applySupplierCredit(db, companyId, { type: "payment", id: payment.id }, {
    date: END,
    allocations: [{ billId: next.id, amount: cents(new Decimal(next.total)) }],
  });
  const left = new Decimal(cups.total).minus(owed.balance).minus(next.total);
  await recordSupplierRefund(db, companyId, { type: "payment", id: payment.id }, {
    refundDate: END,
    depositAccountId: BANK,
    method: "bank_transfer",
    reference: "PR-RF-1203",
    notes: "The rest of the overpayment, sent back by PackRight.",
    amount: cents(left),
  });

  // 2. Goods sent back to Atlas from the warehouse, against a bill that is still owed.
  const locs = await listLocations(db, companyId);
  const WAREHOUSE = locs.find((l) => l.code === "WH")?.id ?? locs[0].id;
  const itemRows = await db.select().from(items).where(eq(items.companyId, companyId));
  const inWarehouse = await db.select().from(itemStock).where(eq(itemStock.locationId, WAREHOUSE));
  const back = STOCKED.filter((s) => s.sku === "GRD-64" || s.sku === "FRO-10")
    .map((s) => ({ ...s, id: itemRows.find((r) => r.sku === s.sku)?.id }))
    .find((s) => s.id && Number(inWarehouse.find((r) => r.itemId === s.id)?.quantity ?? 0) >= 2); // a quantity, not money
  if (back) {
    const credited = new Decimal(back.cost).times(2);
    const bill = (await openBills(db, companyId, atlas)).find((b) => b.billDate <= "2026-12-02" && new Decimal(b.balance).gte(credited));
    await createSupplierCredit(
      db,
      companyId,
      {
        supplierId: atlas,
        billId: bill?.id ?? null,
        locationId: WAREHOUSE,
        creditDate: "2026-12-02",
        supplierReference: "ATL-RMA-3318",
        notes: "Two sent back under warranty, credited at the list price.",
        lines: [{ itemId: back.id, description: `${back.name} (returned)`, quantity: "2", unitPrice: back.cost, returnFromStock: true }],
      },
      { post: true },
    );
  }

  // 3. A deposit for machines not delivered yet: supplier credit until their bill comes.
  await recordSupplierPayment(db, companyId, {
    supplierId: atlas,
    paymentDate: END,
    paidFromAccountId: BANK,
    method: "bank_transfer",
    reference: "DEP-ATL-JAN",
    notes: "Deposit for the two machines on order for January.",
    amount: "500.00",
    allocations: [],
  });
  log(`Supplier credit: a credit note, an overpayment applied and refunded, a deposit${back ? `, 2 x ${back.name} sent back` : ""}.`);
}

/**
 * Opening balances on the first day of the demo books: what customers owed
 * and what was owed to a supplier in the old books, as opening documents,
 * and the one account balance that brings the opening balance account back
 * to zero. In December one opening invoice and the opening bill are paid and
 * the customer credit is applied; one opening invoice stays unpaid.
 * Looks everything up by name, so it also runs on top of older demo data.
 */
async function seedOpening(db: Executor, companyId: number) {
  if (!(await getOpeningAccount(db, companyId))) await createOpeningBalanceAccount(db, companyId);
  const acctRows = await db.select().from(accounts).where(eq(accounts.companyId, companyId));
  const acct = (code: string) => {
    const a = acctRows.find((r) => r.code === code);
    if (!a) throw new Error(`Account ${code} is missing from the chart.`);
    return a.id;
  };
  const BANK = acct("1020");
  // Earlier years' profit; the owner's capital when the chart has no such account.
  const EARLIER = acctRows.find((r) => r.code === "3900" && r.isPostable && r.isActive)?.id ?? acct("3010");
  const custRows = await db.select().from(customers).where(eq(customers.companyId, companyId));
  const cust = (name: string) => {
    const c = custRows.find((r) => r.name === name);
    if (!c) throw new Error(`Customer ${name} is missing.`);
    return c.id;
  };
  const [roaster] = await db
    .select({ id: suppliers.id })
    .from(suppliers)
    .where(and(eq(suppliers.companyId, companyId), eq(suppliers.name, "Highland Roasters")));
  if (!roaster) throw new Error("Supplier Highland Roasters is missing.");
  const northgate = cust("Northgate Office Park");
  const hotel = cust("Blue Fern Hotel");

  const documents: Array<{ kind: OpeningKind; partyId: number; reference: string; amount: string; dueDate?: string; notes: string }> = [
    { kind: "invoice", partyId: northgate, reference: "OLD-0871", amount: "1240.00", dueDate: "2026-05-20", notes: "Machine service contract, spring quarter." },
    { kind: "invoice", partyId: cust("Copperleaf Studio"), reference: "OLD-0879", amount: "860.00", dueDate: "2026-06-15", notes: "Grinder repair and loan machine." },
    { kind: "credit-note", partyId: hotel, reference: "OLD-CR-031", amount: "150.00", notes: "Credit for a cancelled training day." },
    { kind: "bill", partyId: roaster.id, reference: "HR-5521", amount: "700.00", dueDate: "2026-06-10", notes: "Beans for the service round, May." },
  ];
  const made: Array<{ kind: OpeningKind; id: number }> = [];
  for (const d of documents) made.push(await createOpeningDocument(db, companyId, { ...d, date: START }));
  const idOf = (n: number) => made[n].id;

  // Receivables less the credit and the bill: the equity the old books closed with.
  const equity = documents.reduce((t, d) => (d.kind === "invoice" ? t.plus(d.amount) : t.minus(d.amount)), new Decimal(0));
  await postOpeningBalances(db, companyId, {
    date: START,
    notes: "Brought over from the old books: the service round run before the shop opened.",
    lines: [{ accountId: EARLIER, credit: cents(equity) }],
  });

  // December: Northgate pays its old invoice at last, and the roaster is paid.
  await recordPayment(db, companyId, {
    customerId: northgate,
    paymentDate: "2026-12-01",
    depositAccountId: BANK,
    method: "bank_transfer",
    reference: "TRX-OLD0871",
    amount: documents[0].amount,
    allocations: [{ invoiceId: idOf(0), amount: documents[0].amount }],
  });
  await recordSupplierPayment(db, companyId, {
    supplierId: roaster.id,
    paymentDate: "2026-12-01",
    paidFromAccountId: BANK,
    method: "bank_transfer",
    reference: "BACS-HR-5521",
    amount: documents[3].amount,
    allocations: [{ billId: idOf(3), amount: documents[3].amount }],
  });
  // The hotel's old credit goes against an invoice it still owes, if there is one.
  const [owed] = await openInvoices(db, companyId, hotel);
  if (owed) {
    await applyCredit(db, companyId, { type: "credit_note", id: idOf(2) }, {
      date: owed.issueDate > "2026-12-02" ? owed.issueDate : "2026-12-02",
      allocations: [{ invoiceId: owed.id, amount: cents(Decimal.min(documents[2].amount, owed.balance)) }],
    });
  }
  log(`Opening balances: ${documents.length} opening documents and the opening entry on ${START}.`);
}

/**
 * A foreign currency (the euro, or the pound for a euro company): monthly
 * rates, a customer invoiced in it (one invoice paid at a better rate, one
 * still open), a supplier billed in it (part paid at a worse rate), a bank
 * account kept in it, and the November month-end revaluation. All of it is
 * dated from October on and stays off the main bank account, so the
 * reconciliations already in the demo are not disturbed.
 */
async function seedCurrencies(db: Executor, companyId: number) {
  const [company] = await db.select({ base: companies.baseCurrency }).from(companies).where(eq(companies.id, companyId));
  const FX = company.base === "EUR" ? "GBP" : "EUR";
  const acctRows = await db.select().from(accounts).where(eq(accounts.companyId, companyId));
  const acct = (code: string) => {
    const a = acctRows.find((r) => r.code === code);
    if (!a) throw new Error(`Account ${code} is missing from the chart.`);
    return a.id;
  };
  const SERVICE = acct("4020");
  const SUPPLIES = acct("5400");

  await addCurrency(db, companyId, FX);
  for (const [date, rate] of [
    ["2026-09-01", "1.0800"],
    ["2026-10-01", "1.0950"],
    ["2026-11-01", "1.1100"],
    ["2026-11-30", "1.1250"],
  ]) {
    await setRate(db, companyId, { currency: FX, date, rate });
  }

  // A bank account kept in the currency, on its own ledger account.
  let code = 1030;
  while (acctRows.some((r) => r.code === String(code))) code += 1;
  const fxLedger = await createAccount(db, companyId, {
    code: String(code),
    name: `${FX} Bank Account`,
    type: "asset",
    parentId: acctRows.find((r) => r.code === "1000" && !r.isPostable)?.id ?? null,
  });
  await createBankAccount(db, companyId, {
    accountId: fxLedger.id,
    kind: "bank",
    bankName: "Banque Rive Gauche",
    numberTail: "7730",
    currency: FX,
  });

  const customer = await createCustomer(db, companyId, {
    name: FOREIGN_CUSTOMER,
    email: "compta@cafelumiere.example",
    phone: "+33 1 55 50 01 09",
    address: "14 rue des Halles\n75001 Paris\nFrance",
    currency: FX,
  });
  const supplier = await createSupplier(db, companyId, {
    name: "Torino Macchine S.r.l.",
    email: "ordini@torinomacchine.example",
    phone: "+39 011 555 0204",
    address: "Via Nizza 210\n10126 Torino\nItaly",
    taxId: "IT-08841200017",
    currency: FX,
  });

  // October: consulting invoiced at 1.0950, paid in November at 1.1100 into the foreign account (a gain).
  const first = await createInvoice(
    db,
    companyId,
    {
      customerId: customer.id,
      issueDate: "2026-10-12",
      dueDate: "2026-11-11",
      reference: "PO LUM-0412",
      lines: [
        { description: "Bar layout and workflow consulting", quantity: "16", unitPrice: "110.00", revenueAccountId: SERVICE },
        { description: "Barista training, on site", quantity: "8", unitPrice: "80.00", revenueAccountId: SERVICE },
      ],
    },
    { issue: true },
  );
  await recordPayment(db, companyId, {
    customerId: customer.id,
    paymentDate: "2026-11-10",
    depositAccountId: fxLedger.id,
    method: "bank_transfer",
    reference: "VIR LUMIERE 1110",
    amount: "2400.00",
    allocations: [{ invoiceId: first.id, amount: "2400.00" }],
  });

  // November: spare parts billed at 1.1100, part paid at a typed 1.1200 (a loss); the rest is still owed.
  const bill = await createBill(
    db,
    companyId,
    {
      supplierId: supplier.id,
      billDate: "2026-11-05",
      dueDate: "2026-12-05",
      supplierReference: "FT-2026-1187",
      lines: [{ description: "Group head gaskets and service kits", accountId: SUPPLIES, quantity: "1", unitPrice: "1500.00" }],
    },
    { post: true },
  );
  await recordSupplierPayment(db, companyId, {
    supplierId: supplier.id,
    paymentDate: "2026-11-24",
    paidFromAccountId: fxLedger.id,
    method: "bank_transfer",
    reference: "SEPA TORINO 1124",
    amount: "900.00",
    exchangeRate: "1.12",
    allocations: [{ billId: bill.id, amount: "900.00" }],
  });

  // A second invoice, unpaid at the month end.
  await createInvoice(
    db,
    companyId,
    {
      customerId: customer.id,
      issueDate: "2026-11-18",
      dueDate: "2026-12-18",
      reference: "PO LUM-0447",
      lines: [{ description: "Menu development workshop", quantity: "2", unitPrice: "900.00", revenueAccountId: SERVICE }],
    },
    { issue: true },
  );

  // Month end at 1.1250: the open invoice, the rest of the bill and the bank balance are revalued.
  await postRevaluation(db, companyId, { date: "2026-11-30" });
}

/**
 * Credit notes (a discount and a return to stock), a deposit applied to a
 * later invoice, an overpayment refunded, and recurring invoice schedules.
 * Looks everything up by name, so it also runs on top of older demo data.
 */
async function seedCreditsAndRecurring(db: Executor, companyId: number) {
  const acctRows = await db.select().from(accounts).where(eq(accounts.companyId, companyId));
  const acct = (code: string) => {
    const a = acctRows.find((r) => r.code === code);
    if (!a) throw new Error(`Account ${code} is missing from the chart.`);
    return a.id;
  };
  const BANK = acct("1020");
  const SALES = acct("4010");
  const SERVICE = acct("4020");
  const custRows = await db.select().from(customers).where(eq(customers.companyId, companyId));
  const cust = (name: string) => {
    const c = custRows.find((r) => r.name === name);
    if (!c) throw new Error(`Customer ${name} is missing.`);
    return c.id;
  };
  const itemRows = await db.select().from(items).where(eq(items.companyId, companyId));
  const item = (sku: string) => {
    const i = itemRows.find((r) => r.sku === sku);
    if (!i) throw new Error(`Item ${sku} is missing.`);
    return i;
  };
  const locs = await listLocations(db, companyId);
  const SHOP = locs.find((l) => l.code === "MAIN")?.id ?? locs[0].id;
  const WAREHOUSE = locs.find((l) => l.code === "WH")?.id ?? SHOP;
  const laterOf = (a: string, b: string) => (a > b ? a : b);
  const maint = item("SVC-MAINT");
  const training = item("SVC-TRAIN");

  // 1. Goods sold and partly returned: the credit note puts them back in stock.
  const shopStock = await db.select().from(itemStock).where(eq(itemStock.locationId, SHOP));
  const returned = ["FRO-10", "CUP-12", "DSC-1"]
    .map(item)
    .find((i) => Number(shopStock.find((r) => r.itemId === i.id)?.quantity ?? 0) >= 4); // a quantity, not money
  if (returned) {
    const lumen = cust("Lumen Bakery");
    const sale = await createInvoice(
      db,
      companyId,
      {
        customerId: lumen,
        issueDate: "2026-12-01",
        dueDate: "2026-12-31",
        reference: "PO-LB-2291",
        locationId: SHOP,
        lines: [
          { itemId: returned.id, description: returned.name, quantity: "4", unitPrice: returned.salePrice, taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId, revenueAccountId: SALES },
          { itemId: training.id, description: training.name, quantity: "2", unitPrice: training.salePrice, taxRate: "0", revenueAccountId: SERVICE },
        ],
      },
      { issue: true },
    );
    await createCreditNote(
      db,
      companyId,
      {
        customerId: lumen,
        invoiceId: sale.id,
        issueDate: END,
        reference: "RMA-1042",
        notes: "Two returned unopened.",
        locationId: WAREHOUSE,
        lines: [
          {
            itemId: returned.id,
            description: `${returned.name} (returned)`,
            quantity: "2",
            unitPrice: returned.salePrice,
            taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId,
            revenueAccountId: SALES,
            returnToStock: true,
          },
        ],
      },
      { issue: true },
    );
  }

  // 2. A price adjustment on an invoice that is still owed.
  const harbor = cust("Harbor & Pine Restaurant");
  const owed = (await openInvoices(db, companyId, harbor)).find((i) => new Decimal(i.balance).gte(100));
  await createCreditNote(
    db,
    companyId,
    {
      customerId: harbor,
      invoiceId: owed?.id ?? null,
      issueDate: laterOf(owed?.issueDate ?? "", "2026-11-28"),
      reference: "Late delivery",
      notes: "Agreed discount for the late delivery.",
      lines: [{ description: "Discount for late delivery", quantity: "1", unitPrice: "60.00", taxRate: "0", revenueAccountId: SALES }],
    },
    { issue: true },
  );

  // 3. A deposit paid ahead, applied when the invoice is issued; the rest stays as credit.
  const hotel = cust("Blue Fern Hotel");
  const deposit = await recordPayment(db, companyId, {
    customerId: hotel,
    paymentDate: "2026-11-20",
    depositAccountId: BANK,
    method: "bank_transfer",
    reference: "DEP-REFIT",
    notes: "Deposit for the spring refit and staff training.",
    amount: "1000.00",
    allocations: [],
  });
  const visits = await createInvoice(
    db,
    companyId,
    {
      customerId: hotel,
      issueDate: "2026-11-27",
      dueDate: "2026-12-27",
      reference: "Pre-refit service",
      lines: [
        { itemId: maint.id, description: maint.name, quantity: "4", unitPrice: maint.salePrice, taxRate: "0", revenueAccountId: SERVICE },
        { itemId: training.id, description: training.name, quantity: "6", unitPrice: training.salePrice, taxRate: "0", revenueAccountId: SERVICE },
      ],
    },
    { issue: true },
  );
  await applyCredit(db, companyId, { type: "payment", id: deposit.id }, {
    date: "2026-11-27",
    allocations: [{ invoiceId: visits.id, amount: cents(new Decimal(visits.total)) }],
  });

  // 4. An overpayment: the invoice is settled and the extra is refunded.
  const coop = cust("Kettle Street Co-op");
  const [oldest] = await openInvoices(db, companyId, coop);
  const paidOn = laterOf(oldest?.issueDate ?? "", "2026-11-25");
  const over = await recordPayment(db, companyId, {
    customerId: coop,
    paymentDate: paidOn,
    depositAccountId: BANK,
    method: "bank_transfer",
    reference: `TRX-${between(10000, 99999)}`,
    notes: oldest ? "Paid 85.00 too much." : "Paid by mistake: nothing was owed.",
    amount: cents(new Decimal(oldest?.balance ?? 0).plus(85)),
    allocations: oldest ? [{ invoiceId: oldest.id, amount: cents(new Decimal(oldest.balance)) }] : [],
  });
  await recordRefund(db, companyId, { type: "payment", id: over.id }, {
    refundDate: laterOf(paidOn, "2026-12-01"),
    paidFromAccountId: BANK,
    method: "bank_transfer",
    reference: "RF-20261201",
    notes: "Overpayment returned.",
    amount: "85.00",
  });

  // 5. Recurring invoices: a contract that has run (two issued, one draft to
  // review), one on hold, and a weekly delivery that is due.
  const contract = await createRecurring(db, companyId, {
    customerId: cust("Northgate Office Park"),
    name: MAINTENANCE_CONTRACT,
    frequency: "monthly",
    intervalCount: 1,
    startDate: "2026-10-01",
    dueDays: 30,
    reference: "Contract NG-2026",
    notes: "Two maintenance visits a month, as agreed.",
    lines: [{ itemId: maint.id, description: `${maint.name} (monthly contract)`, quantity: "2", unitPrice: maint.salePrice, taxRate: "0", revenueAccountId: SERVICE }],
  });
  const run = await createDueInvoices(db, companyId, END, { scheduleId: contract.id });
  for (const made of run.created.slice(0, -1)) await issueInvoice(db, companyId, made.invoiceId);
  const onHold = await createRecurring(db, companyId, {
    customerId: cust("Brightside Café"),
    name: "Quarterly barista training",
    frequency: "quarterly",
    intervalCount: 1,
    startDate: "2027-01-15",
    dueDays: 30,
    notes: "On hold until the 2027 training plan is signed.",
    lines: [{ itemId: training.id, description: training.name, quantity: "4", unitPrice: training.salePrice, taxRate: "0", revenueAccountId: SERVICE }],
  });
  await setRecurringPaused(db, companyId, onHold.id, true, END);
  const beans = item("BEAN-H1");
  await createRecurring(db, companyId, {
    customerId: cust("Daily Grind Kiosk"),
    name: "Weekly bean delivery",
    frequency: "weekly",
    intervalCount: 1,
    startDate: "2026-11-30",
    dueDays: 15,
    locationId: SHOP,
    lines: [{ itemId: beans.id, description: beans.name, quantity: "10", unitPrice: beans.salePrice, taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId, revenueAccountId: SALES }],
  });
  log(
    `${returned ? 2 : 1} credit notes, a deposit applied, an overpayment refunded and 3 recurring schedules (${run.created.length} invoices created).`,
  );
}

const STATEMENT_MAPPING: CsvMapping = {
  hasHeader: true,
  dateColumn: 0,
  dateFormat: "dmy",
  descriptionColumn: 1,
  referenceColumn: 2,
  amountMode: "single",
  amountColumn: 3,
  flipSign: false,
  inColumn: null,
  outColumn: null,
  decimal: ".",
};

/**
 * Banking for the main bank account (1020): October reconciled with its last
 * days still outstanding, the November statement imported in two files (the
 * first matched, the second left to review, with a bank fee and interest
 * that are not in the books yet), and the November reconciliation started.
 * Built from the bank lines already in the ledger, so it also runs on top of
 * older demo data.
 */
async function seedBanking(db: Executor, companyId: number) {
  const [ledger] = await db
    .select({ id: accounts.id })
    .from(accounts)
    .where(and(eq(accounts.companyId, companyId), eq(accounts.code, "1020")));
  if (!ledger) throw new Error("Account 1020 is missing from the chart.");
  const details = { kind: "bank" as const, bankName: "First Harbor Bank", numberTail: "4821" };
  const existing = (await listBankAccounts(db, companyId)).find((b) => b.accountId === ledger.id);
  if (existing) await updateBankAccount(db, companyId, existing.id, details);
  const bankId = existing ? existing.id : (await createBankAccount(db, companyId, { accountId: ledger.id, ...details })).id;

  // October: everything up to the 28th has cleared; the last days are outstanding.
  const october = await startReconciliation(db, companyId, bankId, { statementDate: "2026-10-31", closingBalance: "0" });
  await tickBulk(db, companyId, october.id, "cancelled");
  const octoberLines = (await getReconciliation(db, companyId, october.id)).lines;
  await setCleared(db, companyId, october.id, {
    lineIds: octoberLines
      .filter((l) => !l.cleared && !l.voided && !l.isReversal && l.entryDate <= "2026-10-28")
      .map((l) => l.lineId),
    cleared: true,
  });
  const octoberClosing = (await getReconciliation(db, companyId, october.id)).clearedBalance;
  await updateReconciliation(db, companyId, october.id, {
    closingBalance: octoberClosing,
    notes: "October statement. The items of the last three days cleared in November.",
  });
  await completeReconciliation(db, companyId, october.id);

  // November: the bank's side, built from the ledger. The bank shows an item
  // up to two days after the books do; the last days of the month are not on
  // the statement yet, and voided payments never reached the bank.
  const november = await startReconciliation(db, companyId, bankId, {
    statementDate: "2026-11-30",
    closingBalance: octoberClosing,
  });
  const onStatement = (await getReconciliation(db, companyId, november.id)).lines.filter(
    (l) => !l.voided && !l.isReversal && l.entryDate <= "2026-11-27",
  );
  const rows = onStatement.map((l) => ({
    date: l.entryDate < "2026-11-01" ? "2026-11-02" : addDays(l.entryDate, l.lineId % 3),
    // "Payment PAY-0091: Harbor & Pine Restaurant" reads "HARBOR & PINE RESTAURANT" at the bank.
    description: l.description.replace(/^[^:]*\b[A-Z]{2,}-\d+: /, "").toUpperCase().slice(0, 60),
    reference: (l.reference ?? "").split(" / ").pop() ?? "",
    amount: money(l.moneyIn).minus(l.moneyOut),
  }));
  rows.push(
    { date: "2026-11-30", description: "MONTHLY ACCOUNT FEE", reference: "", amount: money("-15.00") },
    { date: "2026-11-30", description: "CREDIT INTEREST", reference: "", amount: money("4.36") },
  );
  rows.sort((a, b) => a.date.localeCompare(b.date));
  const file = (part: typeof rows) =>
    toCsv(
      ["Date", "Description", "Reference", "Amount"],
      part.map((r) => [`${r.date.slice(8, 10)}/${r.date.slice(5, 7)}/${r.date.slice(0, 4)}`, r.description, r.reference, r.amount.toFixed(2)]),
    );
  const firstHalf = rows.filter((r) => r.date <= "2026-11-15");
  const secondHalf = rows.filter((r) => r.date > "2026-11-15");
  await importStatement(db, companyId, bankId, {
    fileName: "first-harbor-2026-11-01-to-15.csv",
    text: file(firstHalf),
    mapping: STATEMENT_MAPPING,
  });
  const matched = await acceptSuggestions(db, companyId, bankId);
  await importStatement(db, companyId, bankId, {
    fileName: "first-harbor-2026-11-16-to-30.csv",
    text: file(secondHalf),
    mapping: STATEMENT_MAPPING,
  });
  await updateReconciliation(db, companyId, november.id, {
    closingBalance: money(octoberClosing).plus(sum(rows.map((r) => r.amount))).toFixed(2),
    notes: "November statement, imported as two files.",
  });
  await tickBulk(db, companyId, november.id, "matched");
  log(
    `Bank: October reconciled; ${rows.length} November statement rows imported (${matched} matched, the rest to review); November reconciliation started.`,
  );
}

async function seed(db: Executor, companyId: number) {
  const acctRows = await db.select().from(accounts).where(eq(accounts.companyId, companyId));
  const acct = (code: string) => {
    const a = acctRows.find((r) => r.code === code);
    if (!a) throw new Error(`Account ${code} is missing from the chart.`);
    return a.id;
  };
  const BANK = acct("1020");
  const CASH = acct("1010");
  const EQUIPMENT = acct("1500");
  const ACC_DEP = acct("1510");
  const AP = acct("2010");
  const TAX = acct("2100");
  const LOAN = acct("2500");
  const CAPITAL = acct("3010");
  const DRAWINGS = acct("3020");
  const SALES = acct("4010");
  const SERVICE = acct("4020");
  const RENT = acct("5100");
  const WAGES = acct("5200");
  const UTILITIES = acct("5300");
  const SUPPLIES = acct("5400");
  const DEPRECIATION = acct("5500");
  const BANK_FEES = acct("5900");
  const invSettings = await getInventorySettings(db, companyId);

  const expense = (date: string, description: string, account: number, paidFrom: number, amount: string, reference?: string) =>
    journal(date, description, [[account, "dr", amount], [paidFrom, "cr", amount]], reference);
  const journal = (date: string, description: string, lines: Array<[number, "dr" | "cr", string]>, reference?: string) =>
    createEntry(
      db,
      companyId,
      {
        date,
        description,
        reference: reference ?? null,
        lines: lines.map(([accountId, side, amount]) => ({ accountId, [side === "dr" ? "debit" : "credit"]: amount })),
      },
      { post: true },
    );

  // --- Master data ---------------------------------------------------------
  const custs: Array<(typeof CUSTOMERS)[number] & { id: number }> = [];
  for (const c of CUSTOMERS) {
    const row = await createCustomer(db, companyId, { name: c.name, email: c.email, phone: c.phone, address: c.address });
    custs.push({ ...c, id: row.id });
  }
  const supplierIds: number[] = [];
  for (const s of SUPPLIERS) supplierIds.push((await createSupplier(db, companyId, s)).id);

  const existing = await listLocations(db, companyId);
  const SHOP = existing.find((l) => l.code === "MAIN")?.id ?? existing[0].id;
  const WAREHOUSE = (await createLocation(db, companyId, { code: "WH", name: "Warehouse" })).id;

  const itemId: Record<string, number> = {};
  for (const s of STOCKED) {
    const row = await createItem(db, companyId, {
      sku: s.sku,
      name: s.name,
      unit: s.unit,
      salePrice: s.salePrice,
      taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId,
      revenueAccountId: SALES,
      trackStock: true,
      reorderLevel: String(s.reorder),
    });
    itemId[s.key] = row.id;
  }
  for (const s of SERVICES) {
    const row = await createItem(db, companyId, {
      sku: s.sku,
      name: s.name,
      unit: s.unit,
      salePrice: s.salePrice,
      taxRate: "0",
      revenueAccountId: SERVICE,
    });
    itemId[s.key] = row.id;
  }

  const qtyAt = async (locationId: number) => {
    const rows = await db.select().from(itemStock).where(eq(itemStock.locationId, locationId));
    const m = new Map<number, number>();
    for (const r of rows) m.set(r.itemId, Number(r.quantity)); // quantities, not money
    return m;
  };

  // --- Scheduled events ----------------------------------------------------
  type Invoice = { id: number; label: string; total: Decimal; paid: Decimal; issueDate: string; customer: (typeof custs)[number]; voided?: boolean };
  const invoices: Invoice[] = [];
  const later = new Map<string, Array<() => Promise<void>>>();
  const schedule = (date: string, fn: () => Promise<void>) => {
    if (date > END) return; // in the future: leave it unpaid
    later.set(date, [...(later.get(date) ?? []), fn]);
  };
  let receiptCount = 0;

  const pay = async (date: string, inv: Invoice, amount: Decimal, method: PaymentInput["method"], reference?: string) => {
    if (inv.voided) return null;
    const balance = inv.total.minus(inv.paid);
    const amt = Decimal.min(amount, balance);
    if (amt.lte(0)) return null;
    const p = await recordPayment(db, companyId, {
      customerId: inv.customer.id,
      paymentDate: date,
      depositAccountId: method === "cash" ? CASH : BANK,
      method,
      reference: reference ?? null,
      amount: cents(amt),
      allocations: [{ invoiceId: inv.id, amount: cents(amt) }],
    });
    inv.paid = inv.paid.plus(amt);
    return p;
  };

  /** Plans how this customer pays the invoice, according to their habit. Payments after END never happen. */
  const planPayment = (inv: Invoice) => {
    const c = inv.customer;
    const method: PaymentInput["method"] =
      c.name === "Daily Grind Kiosk" ? "cash" : pick(["bank_transfer", "bank_transfer", "card", "cheque"] as const);
    const ref = () => `${method === "cheque" ? "CHQ" : "TRX"}-${between(10000, 99999)}`;
    const after = (lo: number, hi: number, amount: () => Decimal, m = method) =>
      schedule(addDays(inv.issueDate, between(lo, hi)), async () => void (await pay(currentDay, inv, amount(), m, ref())));
    switch (c.habit) {
      case "prompt":
        after(5, 25, () => inv.total);
        break;
      case "slow":
        after(38, 62, () => inv.total);
        break;
      case "partial":
        after(10, 20, () => inv.total.div(2).toDecimalPlaces(2, Decimal.ROUND_DOWN));
        after(45, 70, () => inv.total);
        break;
      case "late":
        // Pays only the oldest invoices, months late.
        if (inv.issueDate < "2026-08-01") after(75, 95, () => inv.total, "cheque");
        break;
    }
  };

  const receive = async (date: string, locationId: number, supplier: number, lines: Array<{ item: Stocked; qty: number }>, onAccount: boolean) => {
    receiptCount++;
    return createReceipt(
      db,
      companyId,
      {
        supplierId: supplierIds[supplier],
        locationId,
        receiptDate: date,
        reference: `PO-${String(1000 + receiptCount)}`,
        creditAccountId: onAccount ? AP : BANK,
        lines: lines.map((l) => ({ itemId: itemId[l.item.key], quantity: String(l.qty), unitCost: vary(l.item.cost, 0.06) })),
      },
      { post: true },
    );
  };

  /** Weekly: top up the shop from the warehouse, and reorder for the warehouse. */
  const replenish = async (date: string) => {
    const shop = await qtyAt(SHOP);
    const moves: Array<{ itemId: number; quantity: string }> = [];
    let wh = await qtyAt(WAREHOUSE);
    // Warehouse reorders first, by supplier, so the transfer below can be filled.
    const toBuy = new Map<number, Array<{ item: Stocked; qty: number }>>();
    for (const s of STOCKED) {
      const need = Math.max(0, s.target - (shop.get(itemId[s.key]) ?? 0));
      if ((wh.get(itemId[s.key]) ?? 0) < Math.max(need, s.target / 2)) {
        toBuy.set(s.supplier, [...(toBuy.get(s.supplier) ?? []), { item: s, qty: s.batch }]);
      }
    }
    for (const [supplier, lines] of toBuy) {
      // Equipment is bought on account; consumables are paid by bank transfer.
      await receive(date, WAREHOUSE, supplier, lines, supplier === 0 || chance(0.5));
    }
    if (toBuy.size) wh = await qtyAt(WAREHOUSE);
    for (const s of STOCKED) {
      const have = shop.get(itemId[s.key]) ?? 0;
      if (have > s.reorder) continue;
      const qty = Math.min(s.target - have, wh.get(itemId[s.key]) ?? 0);
      if (qty > 0) moves.push({ itemId: itemId[s.key], quantity: String(qty) });
    }
    if (moves.length) {
      await postTransfer(db, companyId, {
        fromLocationId: WAREHOUSE,
        toLocationId: SHOP,
        transferDate: date,
        notes: "Weekly restock of the shop",
        lines: moves,
      });
    }
  };

  const sellTo = async (date: string, c: (typeof custs)[number], opts: { install?: boolean } = {}) => {
    const shop = await qtyAt(SHOP);
    const lines: InvoiceLineInput[] = [];
    const add = (s: Stocked, qty: number) => {
      const have = shop.get(itemId[s.key]) ?? 0;
      const q = Math.min(qty, have);
      if (q <= 0) return false;
      shop.set(itemId[s.key], have - q);
      lines.push({ itemId: itemId[s.key], description: s.name, quantity: String(q), unitPrice: s.salePrice, taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId, revenueAccountId: SALES });
      return true;
    };
    const service = (key: string, qty: number) => {
      const s = SERVICES.find((x) => x.key === key)!;
      lines.push({ itemId: itemId[key], description: s.name, quantity: String(qty), unitPrice: s.salePrice, taxRate: "0", revenueAccountId: SERVICE });
    };
    const byKey = (k: string) => STOCKED.find((s) => s.key === k)!;

    if (opts.install || chance(0.2)) {
      if (add(byKey("machine"), 1)) {
        add(byKey("grinder"), 1);
        add(byKey("frother"), between(1, 2));
        service("install", 1);
        if (chance(0.6)) service("training", between(2, 4));
      }
    }
    if (c.beans && chance(0.85)) add(byKey("beans"), between(...byKey("beans").sell));
    if (chance(0.45)) add(byKey("cups"), between(...byKey("cups").sell));
    if (chance(0.3)) add(byKey("descaler"), between(...byKey("descaler").sell));
    if (chance(0.15)) add(byKey("grinder"), 1);
    if (chance(0.2)) add(byKey("frother"), between(...byKey("frother").sell));
    if (chance(0.25)) service("maint", between(1, 2));
    if (lines.length === 0) service("maint", 1);

    const terms = c.terms;
    const inv = await createInvoice(
      db,
      companyId,
      {
        customerId: c.id,
        issueDate: date,
        dueDate: addDays(date, terms),
        reference: chance(0.5) ? `PO ${between(2000, 8999)}` : null,
        notes: terms === 45 ? "Payment terms: net 45." : "Thank you for your business.",
        locationId: SHOP,
        lines,
      },
      { issue: true },
    );
    const row: Invoice = { id: inv.id, label: inv.label, total: new Decimal(inv.total), paid: new Decimal(0), issueDate: date, customer: c };
    invoices.push(row);
    return row;
  };

  // --- Opening: funding and the first stock --------------------------------
  await journal(START, "Owner investment to start trading", [[BANK, "dr", "30000.00"], [CAPITAL, "cr", "30000.00"]], "CAP-001");
  await journal(START, "Business loan from Springfield Bank", [[BANK, "dr", "15000.00"], [LOAN, "cr", "15000.00"]], "LN-7781");
  await expense(START, "Cash float for the shop till", CASH, BANK, "300.00");
  await journal("2026-06-02", "Delivery van and shop fit-out", [[EQUIPMENT, "dr", "9600.00"], [BANK, "cr", "9600.00"]], "INV-AX-2201");

  // Initial stock: the warehouse gets full batches, the shop starts at target.
  const by = (i: number) => STOCKED.filter((s) => s.supplier === i);
  for (const sup of [0, 1, 2]) {
    await receive("2026-06-03", WAREHOUSE, sup, by(sup).map((s) => ({ item: s, qty: s.batch })), sup === 0);
  }
  await postTransfer(db, companyId, {
    fromLocationId: WAREHOUSE,
    toLocationId: SHOP,
    transferDate: "2026-06-04",
    notes: "Stock the shop for opening",
    lines: STOCKED.map((s) => ({ itemId: itemId[s.key], quantity: String(s.target) })),
  });

  // --- Day by day ------------------------------------------------------------
  let currentDay = START;
  let voidedInvoice = false;
  let voidedPayment = false;
  for (let day = "2026-06-05"; day <= END; day = addDays(day, 1)) {
    currentDay = day;
    const dom = Number(day.slice(8, 10));
    const month = day.slice(0, 7);

    // Monthly costs.
    if (dom === 1 && day > START && month !== "2026-12") {
      // (December rent is already in the books.)
      await expense(day, `Shop rent ${month}`, RENT, BANK, "2000.00", `RENT-${month}`);
    }
    if (dom === 5 && day > "2026-06-05") {
      await journal(day, "Loan repayment", [[LOAN, "dr", "450.00"], [BANK, "cr", "450.00"]], `LN-7781-${month}`);
    }
    if (dom === 12) {
      // The utility bill arrives (8% tax, reclaimed) and is paid two weeks later.
      const bill = await createBill(
        db,
        companyId,
        {
          supplierId: supplierIds[UTILITY_SUPPLIER],
          billDate: day,
          supplierReference: `SPW-${month.replace("-", "")}`,
          lines: [
            { description: `Electricity ${month}`, accountId: UTILITIES, unitPrice: vary("220.00", 0.15), taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId },
            { description: `Water and sewerage ${month}`, accountId: UTILITIES, unitPrice: vary("65.00", 0.1), taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId },
          ],
        },
        { post: true },
      );
      schedule(addDays(day, 14), async () => {
        await recordSupplierPayment(db, companyId, {
          supplierId: supplierIds[UTILITY_SUPPLIER],
          paymentDate: currentDay,
          paidFromAccountId: BANK,
          method: "bank_transfer",
          reference: `DD-SPW-${month}`,
          amount: cents(new Decimal(bill.total)),
          allocations: [{ billId: bill.id, amount: cents(new Decimal(bill.total)) }],
        });
      });
    }
    if (dom === 18) {
      await expense(day, "Office and cleaning supplies", SUPPLIES, CASH, vary("140.00", 0.3));
    }
    if (dom === 20) {
      // Pay the stock suppliers' bills from before this month. Atlas's
      // November run is short of cash: half now, the rest later.
      for (const sup of [0, 1, 2]) {
        const open = (await openBills(db, companyId, supplierIds[sup])).filter((b) => b.billDate < `${month}-01`);
        const share = sup === 0 && month === "2026-11" ? 0.5 : 1;
        const allocations = open
          .map((b) => ({ billId: b.id, amount: cents(new Decimal(b.balance).times(share).toDecimalPlaces(2, Decimal.ROUND_DOWN)) }))
          .filter((a) => new Decimal(a.amount).gt(0));
        if (allocations.length === 0) continue;
        await recordSupplierPayment(db, companyId, {
          supplierId: supplierIds[sup],
          paymentDate: day,
          paidFromAccountId: BANK,
          method: "bank_transfer",
          reference: `BACS-${month}-${sup + 1}`,
          amount: cents(allocations.reduce((t, a) => t.plus(a.amount), new Decimal(0))),
          allocations,
        });
      }
      // Hand the quarter's sales tax over after each quarter ends.
      if (["2026-07", "2026-10"].includes(month)) {
        const tax = new Decimal(await accountNet(db, companyId, TAX, addDays(`${month}-01`, -1)));
        if (tax.lt(0)) await journal(day, "Sales tax return", [[TAX, "dr", cents(tax.neg())], [BANK, "cr", cents(tax.neg())]], `TAX-${month}`);
      }
    }
    if (dom === 25) {
      await expense(day, `Wages ${month}`, WAGES, BANK, "3900.00", `PAY-RUN-${month}`);
      await expense(day, "Card terminal and bank charges", BANK_FEES, BANK, vary("38.00", 0.3));
    }
    if (dom === 27) {
      // Bank the cash takings, keeping a float in the till.
      const cash = new Decimal(await accountNet(db, companyId, CASH, day));
      if (cash.gt(500)) await expense(day, "Cash takings deposited", BANK, CASH, cents(cash.minus(300)), `DEP-${month}`);
    }
    if (dom === 28) {
      await journal(day, "Depreciation of van and fit-out", [[DEPRECIATION, "dr", "160.00"], [ACC_DEP, "cr", "160.00"]]);
    }
    if (day === "2026-08-30" || day === "2026-11-27") {
      await journal(day, "Owner drawings", [[DRAWINGS, "dr", "1500.00"], [BANK, "cr", "1500.00"]]);
    }

    // Scheduled customer payments.
    for (const fn of later.get(day) ?? []) await fn();

    if (!isBusinessDay(day)) continue;
    if (weekday(day) === 1) await replenish(day);

    // Sales: a few invoices a week, a bigger installation now and then.
    const sales = (chance(0.6) ? 1 : 0) + (chance(0.2) ? 1 : 0);
    for (let i = 0; i < sales; i++) {
      const c = pick(custs);
      const inv = await sellTo(day, c, { install: day === "2026-06-08" || day === "2026-09-14" });
      // One duplicate invoice in August, caught and voided two days later.
      if (!voidedInvoice && day >= "2026-08-10") {
        voidedInvoice = true;
        inv.voided = true;
        schedule(addDays(day, 2), async () => {
          await voidInvoice(db, companyId, inv.id, { date: currentDay });
        });
        continue;
      }
      planPayment(inv);
    }

    // In October a payment is applied to the wrong invoice: voided, then recorded again correctly.
    if (!voidedPayment && day >= "2026-10-06") {
      const open = invoices.filter((x) => !x.voided && x.paid.isZero() && x.customer.habit !== "late");
      const right = open.find((x) => open.some((y) => y !== x && y.customer.id === x.customer.id));
      const wrong = right && open.find((y) => y !== right && y.customer.id === right.customer.id);
      if (right && wrong) {
        voidedPayment = true;
        const p = await pay(day, wrong, wrong.total, "bank_transfer", "TRX-40917");
        if (p) {
          await voidPayment(db, companyId, p.id, { date: day });
          wrong.paid = new Decimal(0);
          await pay(day, right, right.total, "bank_transfer", "TRX-40917");
        }
      }
    }

    // Stock problems.
    if (day === "2026-09-09") {
      await postAdjustment(db, companyId, {
        kind: "adjustment",
        locationId: WAREHOUSE,
        adjustmentDate: day,
        reason: "Dropped during unloading: damaged beyond repair",
        offsetAccountId: invSettings.adjustmentAccountId,
        lines: [{ itemId: itemId.grinder, quantity: "-1" }],
      });
    }
    if (day === "2026-10-07") {
      // Posted to the wrong location by mistake, voided straight away.
      const r = await receive(day, SHOP, 2, [{ item: STOCKED.find((s) => s.key === "descaler")!, qty: 24 }], false);
      await voidReceipt(db, companyId, r.id, { date: day });
    }
  }

  // --- Month-end count, still-open documents ---------------------------------
  const sheet = await countSheet(db, companyId, SHOP);
  await postStockCount(db, companyId, {
    locationId: SHOP,
    date: "2026-11-30",
    reason: "November month-end count",
    counts: sheet.map((r) => {
      const expected = Number(r.expected);
      const diff = r.id === itemId.beans ? -3 : r.id === itemId.cups ? 1 : r.id === itemId.descaler ? -2 : 0;
      return { itemId: r.id, counted: String(Math.max(0, expected + diff)) };
    }),
  });

  // A draft receipt and a draft invoice waiting for next week, and a draft journal entry.
  await createReceipt(db, companyId, {
    supplierId: supplierIds[1],
    locationId: WAREHOUSE,
    receiptDate: END,
    reference: "PO-DRAFT-DEC",
    creditAccountId: AP,
    lines: [{ itemId: itemId.beans, quantity: "120", unitCost: "11.60" }],
  });
  await createInvoice(db, companyId, {
    customerId: custs[5].id,
    issueDate: END,
    dueDate: addDays(END, 30),
    reference: "Quote for spring refit",
    locationId: SHOP,
    lines: [
      { itemId: itemId.machine, description: STOCKED[0].name, quantity: "2", unitPrice: STOCKED[0].salePrice, taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId, revenueAccountId: SALES },
      { itemId: itemId.install, description: SERVICES[0].name, quantity: "2", unitPrice: SERVICES[0].salePrice, taxRate: "0", revenueAccountId: SERVICE },
    ],
  });
  await createBill(db, companyId, {
    supplierId: supplierIds[UTILITY_SUPPLIER],
    billDate: END,
    supplierReference: "SPW-202612-EST",
    notes: "Estimated December bill, to check against the real one.",
    lines: [{ description: "Electricity December (estimate)", accountId: UTILITIES, unitPrice: "235.00", taxRate: GOODS_TAX, taxCodeId: goodsTaxCodeId }],
  });
  await createEntry(db, companyId, {
    date: END,
    description: "Depreciation of van and fit-out (December, to post at month end)",
    lines: [{ accountId: DEPRECIATION, debit: "160.00" }, { accountId: ACC_DEP, credit: "160.00" }],
  });

  const issued = invoices.filter((x) => !x.voided);
  const paid = issued.filter((x) => x.paid.eq(x.total)).length;
  const partly = issued.filter((x) => x.paid.gt(0) && x.paid.lt(x.total)).length;
  log(
    `${issued.length} issued invoices (${paid} paid, ${partly} partly paid, ${issued.length - paid - partly} unpaid), 1 void; ${receiptCount} stock receipts.`,
  );
}
