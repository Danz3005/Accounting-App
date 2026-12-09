import type { Executor } from "@/db";
import { assetSchedule, listAssets } from "@/lib/assets";
import { listCustomers } from "@/lib/invoicing/customers";
import { listItems } from "@/lib/catalog/items";
import { getBankAccount } from "@/lib/banking/accounts";
import { reconciliationReport } from "@/lib/banking/reconcile";
import { listStatementLines } from "@/lib/banking/statement";
import { csvMoney, csvQty, toCsv, type CsvValue } from "@/lib/csv";
import { currencyContext } from "@/lib/currency/currencies";
import { isIsoDate, todayIso } from "@/lib/dates";
import { money } from "@/lib/money";
import { inventoryValuation } from "@/lib/inventory/reports";
import { listLocations } from "@/lib/inventory/locations";
import { AGING_BUCKET_LABELS, agedReceivables } from "@/lib/invoicing/aging";
import { listCreditNotes, type CreditNoteFilter } from "@/lib/invoicing/credit-notes";
import { customerStatement, statementPeriod } from "@/lib/invoicing/customer-statement";
import { listRefunds } from "@/lib/invoicing/credits";
import { listInvoices, type InvoiceFilter } from "@/lib/invoicing/invoices";
import { listRecurring } from "@/lib/invoicing/recurring";
import { listPayments, PAYMENT_METHOD_LABELS } from "@/lib/invoicing/payments";
import {
  ACCOUNT_TYPE_LABELS,
  balanceSheet,
  cashFlow,
  generalLedger,
  listAccounts,
  listJournalLines,
  profitAndLoss,
  profitAndLossByMonth,
  trialBalance,
  type MonthlySection,
  type StatementSection,
} from "@/lib/ledger";
import { CASH_FLOW_LABELS } from "@/lib/ledger/cash-flow-category";
import { AUDIT_ENTITY_LABELS, formatAuditDetails, listAuditLog, type AuditEntityType } from "@/lib/ledger/audit";
import { agedPayables } from "@/lib/purchasing/aging";
import { listBills, type BillFilter } from "@/lib/purchasing/bills";
import { listSupplierRefunds } from "@/lib/purchasing/credits";
import { listSupplierCredits, type SupplierCreditFilter } from "@/lib/purchasing/supplier-credits";
import { listSupplierPayments } from "@/lib/purchasing/supplier-payments";
import { listSuppliers } from "@/lib/purchasing/suppliers";
import { listTaxCodes } from "@/lib/tax/codes";
import { formatTaxRate } from "@/lib/tax/format";
import { listTaxTransactions, taxReport } from "@/lib/tax/report";

// CSV versions of the reports and lists. Each takes the same query
// parameters as its page and returns a file name and the CSV text.

export interface ExportContext {
  db: Executor;
  companyId: number;
  companyName: string;
  /** The audit log export is only for roles that may read the log. */
  canViewAudit: boolean;
  inventory: boolean;
  params: URLSearchParams;
  /** Filled in by buildExport: the base currency, and whether the company uses foreign ones. */
  baseCurrency?: string;
  multiCurrency?: boolean;
}

// A company with foreign currencies gets extra columns: the document's
// currency, the rate it was booked at and its value in base currency. A
// single-currency company's files stay as they were.
const fxHeaders = (ctx: ExportContext, baseLabel: string) => (ctx.multiCurrency ? ["Currency", "Rate", baseLabel] : []);
const fxCells = (ctx: ExportContext, d: { currency: string | null; exchangeRate: string | null; baseAmount: string }): CsvValue[] =>
  ctx.multiCurrency
    ? [d.currency ?? ctx.baseCurrency ?? "", d.currency ? (d.exchangeRate ?? "") : "1", d.exchangeRate || !d.currency ? csvMoney(d.baseAmount) : ""]
    : [];
const currencyHeader = (ctx: ExportContext) => (ctx.multiCurrency ? ["Currency"] : []);
const currencyCell = (ctx: ExportContext, currency: string | null): CsvValue[] =>
  ctx.multiCurrency ? [currency ?? ctx.baseCurrency ?? ""] : [];

export interface ExportFile {
  filename: string;
  csv: string;
}

/** Thrown for exports this user may not have; the route answers 404. */
export class ExportNotFound extends Error {}

const date = (p: URLSearchParams, key: string) => {
  const v = p.get(key);
  return v && isIsoDate(v) ? v : undefined;
};
/** Debit or credit column: blank when zero. */
const side = (v: string) => (money(v).isZero() ? "" : csvMoney(v));
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "company";

function sectionRows(section: StatementSection, withCompare: boolean): CsvValue[][] {
  const rows: CsvValue[][] = [];
  for (const g of section.groups) {
    for (const l of g.lines) {
      rows.push([
        section.title,
        g.name ?? "",
        l.code,
        l.name,
        csvMoney(l.amount),
        ...(withCompare ? [csvMoney(l.compare)] : []),
      ]);
    }
  }
  rows.push([
    section.title,
    "",
    "",
    `Total ${section.title.toLowerCase()}`,
    csvMoney(section.total),
    ...(withCompare ? [csvMoney(section.compareTotal)] : []),
  ]);
  return rows;
}

function monthlySectionRows(section: MonthlySection): CsvValue[][] {
  const figures = (r: { months: string[]; total: string }) => [...r.months.map((m) => csvMoney(m)), csvMoney(r.total)];
  return [
    ...section.groups.flatMap((g) => g.lines.map((l) => [section.title, g.name ?? "", l.code, l.name, ...figures(l)])),
    [section.title, "", "", `Total ${section.title.toLowerCase()}`, ...figures(section)],
  ];
}

type Exporter = (ctx: ExportContext) => Promise<{ name: string; headers: string[]; rows: CsvValue[][] }>;

const EXPORTS: Record<string, Exporter> = {
  "trial-balance": async ({ db, companyId, params }) => {
    const asOf = date(params, "asOf") ?? todayIso();
    const tb = await trialBalance(db, companyId, { asOf, includeZero: params.get("zero") === "1" });
    return {
      name: `trial-balance-${asOf}`,
      headers: ["Code", "Account", "Type", "Debit", "Credit"],
      rows: [
        ...tb.rows.map((r) => [r.code, r.name, ACCOUNT_TYPE_LABELS[r.type], csvMoney(r.debitBalance), csvMoney(r.creditBalance)]),
        ["", "Total", "", csvMoney(tb.totalDebit), csvMoney(tb.totalCredit)],
      ],
    };
  },

  "profit-and-loss": async ({ db, companyId, params }) => {
    const today = todayIso();
    let from = date(params, "from") ?? `${today.slice(0, 4)}-01-01`;
    let to = date(params, "to") ?? today;
    if (from > to) [from, to] = [to, from];
    const compare = params.get("compare") === "1";
    const pl = await profitAndLoss(db, companyId, { from, to, compare });
    const result = (label: string, r: { amount: string; compare: string | null }): CsvValue[] => [
      "",
      "",
      "",
      label,
      csvMoney(r.amount),
      ...(compare ? [csvMoney(r.compare)] : []),
    ];
    return {
      name: `profit-and-loss-${from}-to-${to}`,
      headers: [
        "Section",
        "Group",
        "Code",
        "Account",
        `${from} to ${to}`,
        ...(pl.compare ? [`${pl.compare.from} to ${pl.compare.to}`] : []),
      ],
      rows: [
        ...sectionRows(pl.income, compare),
        ...(pl.grossProfit ? [...sectionRows(pl.costOfSales, compare), result("Gross profit", pl.grossProfit)] : []),
        ...sectionRows(pl.expenses, compare),
        result("Net profit", pl.netProfit),
      ],
    };
  },

  "profit-and-loss-monthly": async ({ db, companyId, params }) => {
    const typed = Number(params.get("year"));
    const year = Number.isInteger(typed) && typed >= 1900 && typed <= 9999 ? typed : Number(todayIso().slice(0, 4));
    const pl = await profitAndLossByMonth(db, companyId, { year });
    const result = (label: string, r: { months: string[]; total: string }): CsvValue[] => [
      "",
      "",
      "",
      label,
      ...r.months.map((m) => csvMoney(m)),
      csvMoney(r.total),
    ];
    return {
      name: `profit-and-loss-by-month-${year}`,
      headers: ["Section", "Group", "Code", "Account", ...pl.months.map((m) => m.from.slice(0, 7)), "Total"],
      rows: [
        ...monthlySectionRows(pl.income),
        ...(pl.grossProfit ? [...monthlySectionRows(pl.costOfSales), result("Gross profit", pl.grossProfit)] : []),
        ...monthlySectionRows(pl.expenses),
        result("Net profit", pl.netProfit),
      ],
    };
  },

  "balance-sheet": async ({ db, companyId, params }) => {
    const asOf = date(params, "asOf") ?? todayIso();
    const bs = await balanceSheet(db, companyId, { asOf });
    const year = asOf.slice(0, 4);
    return {
      name: `balance-sheet-${asOf}`,
      headers: ["Section", "Group", "Code", "Account", asOf],
      rows: [
        ...sectionRows(bs.assets, false),
        ...sectionRows(bs.liabilities, false),
        ...sectionRows(bs.equity, false),
        ["Equity", "", "", `Retained earnings from years before ${year}`, csvMoney(bs.priorYearsEarnings)],
        ["Equity", "", "", `Current year earnings (${year} to date)`, csvMoney(bs.currentYearEarnings)],
        ["Equity", "", "", "Total equity", csvMoney(bs.totalEquity)],
        ["", "", "", "Total liabilities and equity", csvMoney(bs.totalLiabilitiesAndEquity)],
      ],
    };
  },

  "cash-flow": async ({ db, companyId, params }) => {
    const today = todayIso();
    let from = date(params, "from") ?? `${today.slice(0, 4)}-01-01`;
    let to = date(params, "to") ?? today;
    if (from > to) [from, to] = [to, from];
    const compare = params.get("compare") === "1";
    const cf = await cashFlow(db, companyId, { from, to, compare });
    const row = (section: string, code: string, text: string, r: { amount: string; compare: string | null }): CsvValue[] => [
      section,
      code,
      text,
      csvMoney(r.amount),
      ...(compare ? [csvMoney(r.compare)] : []),
    ];
    const sectionOf = (s: typeof cf.operating): CsvValue[][] => [
      ...s.lines.map((l) => row(s.title, l.code, l.label, l)),
      row(s.title, "", `Net cash from ${s.title.toLowerCase()}`, { amount: s.total, compare: s.compareTotal }),
    ];
    return {
      name: `cash-flow-${from}-to-${to}`,
      headers: [
        "Section",
        "Code",
        "Line",
        `${from} to ${to}`,
        ...(cf.compare ? [`${cf.compare.from} to ${cf.compare.to}`] : []),
      ],
      rows: [
        row(cf.operating.title, "", "Net profit", cf.netProfit),
        ...sectionOf(cf.operating),
        ...sectionOf(cf.investing),
        ...sectionOf(cf.financing),
        row("", "", "Net change in cash", cf.netChange),
        row("", "", "Cash at the start", cf.openingCash),
        row("", "", "Cash at the end", cf.closingCash),
      ],
    };
  },

  // The reconciliation report of one statement: ?reconciliation=<id>.
  "fixed-assets": async ({ db, companyId, params }) => {
    const typed = Number(params.get("year"));
    const year = Number.isInteger(typed) && typed >= 1900 && typed <= 9999 ? typed : Number(todayIso().slice(0, 4));
    const schedule = await assetSchedule(db, companyId, { year });
    const figures = (r: { opening: string; additions: string; depreciation: string; disposals: string; closing: string }) => [
      csvMoney(r.opening),
      csvMoney(r.additions),
      csvMoney(r.depreciation),
      csvMoney(r.disposals),
      csvMoney(r.closing),
    ];
    return {
      name: `fixed-asset-schedule-${year}`,
      headers: ["Class", "Rate %", "Opening net book value", "Additions", "Depreciation", "Disposals", "Closing net book value"],
      rows: [
        ...schedule.rows.map((r) => [r.className, formatTaxRate(r.rate).slice(0, -1), ...figures(r)]),
        ["Total", "", ...figures(schedule.totals)],
      ],
    };
  },

  assets: async ({ db, companyId }) => {
    const assets = await listAssets(db, companyId);
    return {
      name: "fixed-assets",
      headers: [
        "Asset",
        "Reference",
        "Class",
        "Rate %",
        "Bought",
        "Cost",
        "Accumulated depreciation",
        "Net book value",
        "Disposed",
      ],
      rows: assets.map((a) => [
        a.name,
        a.reference ?? "",
        a.className,
        formatTaxRate(a.rate).slice(0, -1),
        a.acquiredDate,
        csvMoney(a.cost),
        csvMoney(a.accumulated),
        csvMoney(a.netBookValue),
        a.disposedDate ?? "",
      ]),
    };
  },

  "bank-reconciliation": async ({ db, companyId, params }) => {
    const id = Number(params.get("reconciliation"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new ExportNotFound();
    const r = await reconciliationReport(db, companyId, id);
    const rec = r.reconciliation;
    const line = (section: string, l: (typeof r.outstandingDeposits)[number]): CsvValue[] => [
      section,
      l.entryDate,
      l.entryNumber,
      l.description,
      l.reference ?? "",
      side(l.moneyIn),
      side(l.moneyOut),
    ];
    const total = (text: string, value: string): CsvValue[] => ["", "", "", text, "", csvMoney(value), ""];
    return {
      name: `bank-reconciliation-${rec.accountCode}-${rec.statementDate}`,
      headers: ["Section", "Date", "Entry", "Description", "Reference", "Money in", "Money out"],
      rows: [
        total(`Balance on the statement of ${rec.accountCode} ${rec.accountName}, ${rec.statementDate}`, r.statementBalance),
        ...r.outstandingDeposits.map((l) => line("Deposits not yet on the statement", l)),
        total("Add: deposits not yet on the statement", r.depositsTotal),
        ...r.outstandingPayments.map((l) => line("Payments not yet on the statement", l)),
        total("Less: payments not yet on the statement", r.paymentsTotal),
        total("Balance the books should show", r.adjustedBalance),
        total(`Balance in the books on ${rec.statementDate}`, r.ledgerBalance),
      ],
    };
  },

  // Imported statement rows of one bank account and what each is matched to: ?account=<bank account id>.
  "bank-statement": async ({ db, companyId, params }) => {
    const id = Number(params.get("account"));
    if (!Number.isSafeInteger(id) || id <= 0) throw new ExportNotFound();
    const bank = await getBankAccount(db, companyId, id);
    const lines = await listStatementLines(db, companyId, id, { filter: "all", limit: 100_000 });
    return {
      name: `bank-statement-${bank.code}`,
      headers: ["Date", "Description", "Reference", "Money in", "Money out", "Status", "Entry", "Entry date", "Entry description"],
      rows: lines.map((l) => {
        const amount = money(l.amount);
        return [
          l.date,
          l.description,
          l.reference ?? "",
          amount.gt(0) ? csvMoney(l.amount) : "",
          amount.lt(0) ? csvMoney(amount.neg()) : "",
          l.match ? (l.match.locked ? "Reconciled" : l.match.voided ? "Matched entry voided" : "Matched") : l.ignored ? "Ignored" : "To review",
          l.match?.entryNumber ?? "",
          l.match?.entryDate ?? "",
          l.match?.description ?? "",
        ];
      }),
    };
  },

  // Tax by tax code for a period, with the tie to the tax account.
  "tax-report": async ({ db, companyId, params }) => {
    const today = todayIso();
    let from = date(params, "from") ?? `${today.slice(0, 4)}-01-01`;
    let to = date(params, "to") ?? today;
    if (from > to) [from, to] = [to, from];
    const r = await taxReport(db, companyId, { from, to });
    const section = (title: string, s: typeof r.sales): CsvValue[][] => [
      ...s.rows.map((row): CsvValue[] => [title, row.code ?? "", row.name, csvQty(row.rate), csvMoney(row.net), csvMoney(row.tax)]),
      [title, "", `Total ${title.toLowerCase()}`, "", csvMoney(s.net), csvMoney(s.tax)],
    ];
    const line = (text: string, value: string): CsvValue[] => ["", "", text, "", "", csvMoney(value)];
    return {
      name: `tax-report-${from}-to-${to}`,
      headers: ["Section", "Tax code", "Name", "Rate %", "Net", "Tax"],
      rows: [
        ...section("Sales", r.sales),
        ...section("Purchases", r.purchases),
        line("Net tax for the period (sales less purchases)", r.netTax),
        line(`Tax account balance before ${from}`, r.opening),
        line("Other entries on the tax account (payments, manual entries)", r.other),
        line(`Tax account balance on ${to}`, r.closing),
        ...(r.reconciles ? [] : [line("Difference to the ledger", r.difference)]),
      ],
    };
  },

  // Every tax row behind the report: one per document, tax code and rate.
  "tax-transactions": async ({ db, companyId, params }) => {
    const today = todayIso();
    let from = date(params, "from") ?? `${today.slice(0, 4)}-01-01`;
    let to = date(params, "to") ?? today;
    if (from > to) [from, to] = [to, from];
    const rows = await listTaxTransactions(db, companyId, { from, to, limit: 100_000 });
    return {
      name: `tax-transactions-${from}-to-${to}`,
      headers: ["Date", "Side", "Document", "Void", "Customer / supplier", "Tax code", "Name", "Rate %", "Net", "Tax"],
      rows: rows.map((t) => [
        t.date,
        t.side === "sale" ? "Sales" : "Purchases",
        t.document,
        t.isVoid ? "yes" : "",
        t.party,
        t.code ?? "",
        t.name,
        csvQty(t.rate),
        csvMoney(t.net),
        csvMoney(t.tax),
      ]),
    };
  },

  "tax-codes": async ({ db, companyId }) => {
    const list = await listTaxCodes(db, companyId);
    return {
      name: "tax-codes",
      headers: ["Code", "Name", "Rate", "Active"],
      rows: list.map((c) => [c.code, c.name, formatTaxRate(c.rate), c.isActive ? "yes" : "no"]),
    };
  },

  "aged-receivables": async (ctx) => {
    const { db, companyId, params } = ctx;
    const asOf = date(params, "asOf") ?? todayIso();
    const ar = await agedReceivables(db, companyId, { asOf });
    // In base currency; a foreign invoice also shows its currency and what is owed in it.
    const fx = ctx.multiCurrency;
    return {
      name: `aged-receivables-${asOf}`,
      headers: [
        "Customer",
        "Invoice",
        "Issue date",
        "Due date",
        "Days past due",
        "Age",
        "Total",
        "Paid",
        "Balance",
        ...(fx ? ["Currency", "Balance in currency"] : []),
      ],
      // Unused credit is one negative row per customer, so the Balance column
      // adds up to Accounts Receivable.
      rows: ar.customers.flatMap((c) => [
        ...c.invoices.map((i) => [
          c.name,
          i.label,
          i.issueDate,
          i.dueDate,
          i.daysPastDue,
          AGING_BUCKET_LABELS[i.bucket],
          csvMoney(i.total),
          csvMoney(i.paid),
          csvMoney(i.balance),
          ...(fx ? [i.currency ?? ctx.baseCurrency ?? "", i.foreignBalance ? csvMoney(i.foreignBalance) : ""] : []),
        ]),
        ...(money(c.credit).isZero()
          ? []
          : [[c.name, "Unused credit", "", "", "", "Credit", "", "", csvMoney(money(c.credit).neg().toFixed(4))]]),
      ]).concat(
        money(ar.revaluation).isZero()
          ? []
          : [["", "Revaluation (undone the next day)", "", "", "", "", "", "", csvMoney(ar.revaluation)]],
      ),
    };
  },

  // One customer's statement of account, in that customer's currency.
  "customer-statement": async (ctx) => {
    const { db, companyId, params } = ctx;
    const customerId = Number(params.get("customer"));
    if (!Number.isSafeInteger(customerId) || customerId <= 0) throw new ExportNotFound();
    const { from, to } = statementPeriod({ from: params.get("from"), to: params.get("to") }, todayIso());
    const st = await customerStatement(db, companyId, customerId, { from, to });
    const currency = currencyCell(ctx, st.currency);
    return {
      name: `statement-${slug(st.customer.name)}-${from}-to-${to}`,
      headers: ["Date", "Type", "Number", "Details", "Charges", "Credits", "Balance", ...currencyHeader(ctx)],
      rows: [
        [from, "Balance brought forward", "", "", "", "", csvMoney(st.openingBalance), ...currency],
        ...st.lines.map((l) => [l.date, l.type, l.label, l.details, side(l.charge), side(l.credit), csvMoney(l.balance), ...currency]),
        [to, "Closing balance", "", "", csvMoney(st.charges), csvMoney(st.credits), csvMoney(st.closingBalance), ...currency],
      ],
    };
  },

  "aged-payables": async (ctx) => {
    const { db, companyId, params } = ctx;
    const asOf = date(params, "asOf") ?? todayIso();
    const ap = await agedPayables(db, companyId, { asOf });
    const fx = ctx.multiCurrency;
    // Unused credit is one negative row per supplier, so the Balance column
    // adds up to Accounts Payable.
    const billRows: CsvValue[][] = ap.suppliers.flatMap((s) => [
      ...s.bills.map((b) => [
        s.name,
        b.label,
        b.supplierReference,
        b.billDate,
        b.dueDate,
        b.daysPastDue,
        AGING_BUCKET_LABELS[b.bucket],
        csvMoney(b.total),
        csvMoney(b.paid),
        csvMoney(b.balance),
        ...(fx ? [b.currency ?? ctx.baseCurrency ?? "", b.foreignBalance ? csvMoney(b.foreignBalance) : ""] : []),
      ]),
      ...(money(s.credit).isZero()
        ? []
        : [[s.name, "Unused credit", "", "", "", "", "Credit", "", "", csvMoney(money(s.credit).neg().toFixed(4))]]),
    ]);
    return {
      name: `aged-payables-${asOf}`,
      headers: [
        "Supplier",
        "Bill",
        "Supplier invoice",
        "Bill date",
        "Due date",
        "Days past due",
        "Age",
        "Total",
        "Paid",
        "Balance",
        ...(fx ? ["Currency", "Balance in currency"] : []),
      ],
      rows: billRows.concat(
        money(ap.revaluation).isZero()
          ? []
          : [["", "Revaluation (undone the next day)", "", "", "", "", "", "", "", csvMoney(ap.revaluation)]],
      ),
    };
  },

  "general-ledger": async ({ db, companyId, params }) => {
    const accountId = Number(params.get("account"));
    if (!Number.isSafeInteger(accountId) || accountId <= 0) throw new ExportNotFound();
    const gl = await generalLedger(db, companyId, accountId, { from: date(params, "from"), to: date(params, "to") });
    return {
      name: `ledger-${gl.account.code}${gl.from ? `-from-${gl.from}` : ""}${gl.to ? `-to-${gl.to}` : ""}`,
      headers: ["Date", "Entry", "Description", "Memo", "Debit", "Credit", "Balance"],
      rows: [
        ...(gl.from ? [[gl.from, "", "Opening balance", "", "", "", csvMoney(gl.openingBalance)]] : []),
        ...gl.lines.map((l) => [
          l.entryDate,
          l.entryNumber || "",
          l.description,
          l.memo,
          side(l.debit),
          side(l.credit),
          csvMoney(l.balance),
        ]),
      ],
    };
  },

  journal: async (ctx) => {
    const { db, companyId, params } = ctx;
    const rows = await listJournalLines(db, companyId, { from: date(params, "from"), to: date(params, "to") });
    const fx = ctx.multiCurrency;
    return {
      name: "journal",
      headers: [
        "Entry",
        "Date",
        "Status",
        "Description",
        "Reference",
        "Line",
        "Account code",
        "Account",
        "Debit",
        "Credit",
        "Memo",
        ...(fx ? ["Currency", "Amount in currency"] : []),
      ],
      rows: rows.map((r) => [
        r.entryNumber ?? "",
        r.entryDate,
        r.status,
        r.description,
        r.reference,
        r.lineNo,
        r.accountCode,
        r.accountName,
        side(r.debit),
        side(r.credit),
        r.memo,
        ...(fx ? [r.currency ?? "", r.currency ? csvMoney(r.foreignAmount) : ""] : []),
      ]),
    };
  },

  invoices: async (ctx) => {
    const { db, companyId, params } = ctx;
    const status = (params.get("status") ?? "all") as InvoiceFilter;
    const allowed = ["all", "draft", "issued", "void", "overdue", "unpaid", "paid"];
    const list = await listInvoices(db, companyId, {
      filter: allowed.includes(status) ? status : "all",
      search: params.get("q") ?? undefined,
      today: todayIso(),
      limit: 100_000,
    });
    return {
      name: "invoices",
      headers: [
        "Invoice",
        "Status",
        "Customer",
        "Issue date",
        "Due date",
        "Reference",
        "Total",
        "Paid",
        "Balance",
        "Overdue",
        ...fxHeaders(ctx, "Base total"),
      ],
      rows: list.map((i) => [
        i.label,
        i.status,
        i.customerName,
        i.issueDate,
        i.dueDate,
        i.reference,
        csvMoney(i.total),
        csvMoney(i.paid),
        csvMoney(i.balance),
        i.overdue ? "yes" : "",
        ...fxCells(ctx, { ...i, baseAmount: i.baseTotal }),
      ]),
    };
  },

  payments: async (ctx) => {
    const { db, companyId, params } = ctx;
    const list = await listPayments(db, companyId, { search: params.get("q") ?? undefined, limit: 100_000 });
    return {
      name: "payments",
      headers: ["Payment", "Status", "Date", "Customer", "Method", "Reference", "Amount", "Unused credit", ...fxHeaders(ctx, "Base amount")],
      rows: list.map((p) => [
        p.label,
        p.status,
        p.paymentDate,
        p.customerName,
        PAYMENT_METHOD_LABELS[p.method],
        p.reference,
        csvMoney(p.amount),
        csvMoney(p.status === "posted" ? p.unused : "0"),
        ...fxCells(ctx, p),
      ]),
    };
  },

  "credit-notes": async (ctx) => {
    const { db, companyId, params } = ctx;
    const status = (params.get("status") ?? "all") as CreditNoteFilter;
    const allowed = ["all", "draft", "issued", "void", "unused"];
    const list = await listCreditNotes(db, companyId, {
      filter: allowed.includes(status) ? status : "all",
      search: params.get("q") ?? undefined,
      limit: 100_000,
    });
    return {
      name: "credit-notes",
      headers: ["Credit note", "Status", "Customer", "Date", "Invoice", "Reference", "Total", "Unused", ...fxHeaders(ctx, "Base total")],
      rows: list.map((c) => [
        c.label,
        c.status,
        c.customerName,
        c.issueDate,
        c.invoiceLabel,
        c.reference,
        csvMoney(c.total),
        csvMoney(c.unused),
        ...fxCells(ctx, { ...c, baseAmount: c.baseTotal }),
      ]),
    };
  },

  refunds: async (ctx) => {
    const { db, companyId, params } = ctx;
    const list = await listRefunds(db, companyId, { search: params.get("q") ?? undefined, limit: 100_000 });
    return {
      name: "refunds",
      headers: ["Refund", "Status", "Date", "Customer", "Credit from", "Method", "Reference", "Amount", ...fxHeaders(ctx, "Base amount")],
      rows: list.map((r) => [
        r.label,
        r.status,
        r.refundDate,
        r.customerName,
        r.sourceLabel,
        PAYMENT_METHOD_LABELS[r.method],
        r.reference,
        csvMoney(r.amount),
        ...fxCells(ctx, r),
      ]),
    };
  },

  "recurring-invoices": async (ctx) => {
    const { db, companyId } = ctx;
    const list = await listRecurring(db, companyId);
    return {
      name: "recurring-invoices",
      headers: [
        "Schedule",
        "Customer",
        "Repeats",
        "Start date",
        "End date",
        "Next invoice",
        "Status",
        "Invoices created",
        "Each invoice",
        ...currencyHeader(ctx),
      ],
      rows: list.map((s) => [
        s.name,
        s.customerName,
        s.describe,
        s.startDate,
        s.endDate,
        s.nextDate,
        s.status,
        s.invoicesCreated,
        csvMoney(s.total),
        ...currencyCell(ctx, s.currency),
      ]),
    };
  },

  bills: async (ctx) => {
    const { db, companyId, params } = ctx;
    const status = (params.get("status") ?? "all") as BillFilter;
    const allowed = ["all", "draft", "posted", "void", "overdue", "unpaid", "paid"];
    const list = await listBills(db, companyId, {
      filter: allowed.includes(status) ? status : "all",
      search: params.get("q") ?? undefined,
      today: todayIso(),
      limit: 100_000,
    });
    return {
      name: "bills",
      headers: [
        "Bill",
        "Status",
        "Supplier",
        "Supplier invoice",
        "Bill date",
        "Due date",
        "Total",
        "Paid",
        "Balance",
        "Overdue",
        ...fxHeaders(ctx, "Base total"),
      ],
      rows: list.map((b) => [
        b.label,
        b.status,
        b.supplierName,
        b.supplierReference,
        b.billDate,
        b.dueDate,
        csvMoney(b.total),
        csvMoney(b.paid),
        csvMoney(b.balance),
        b.overdue ? "yes" : "",
        ...fxCells(ctx, { ...b, baseAmount: b.baseTotal }),
      ]),
    };
  },

  "supplier-payments": async (ctx) => {
    const { db, companyId, params } = ctx;
    const list = await listSupplierPayments(db, companyId, { search: params.get("q") ?? undefined, limit: 100_000 });
    return {
      name: "supplier-payments",
      headers: ["Payment", "Status", "Date", "Supplier", "Method", "Reference", "Amount", "Unused", ...fxHeaders(ctx, "Base amount")],
      rows: list.map((p) => [
        p.label,
        p.status,
        p.paymentDate,
        p.supplierName,
        PAYMENT_METHOD_LABELS[p.method],
        p.reference,
        csvMoney(p.amount),
        csvMoney(p.status === "posted" ? p.unused : "0"),
        ...fxCells(ctx, p),
      ]),
    };
  },

  "supplier-credits": async (ctx) => {
    const { db, companyId, params } = ctx;
    const status = (params.get("status") ?? "all") as SupplierCreditFilter;
    const allowed = ["all", "draft", "posted", "void", "unused"];
    const list = await listSupplierCredits(db, companyId, {
      filter: allowed.includes(status) ? status : "all",
      search: params.get("q") ?? undefined,
      limit: 100_000,
    });
    return {
      name: "supplier-credit-notes",
      headers: [
        "Credit note",
        "Status",
        "Supplier",
        "Date",
        "Bill",
        "Supplier credit note",
        "Total",
        "Unused",
        ...fxHeaders(ctx, "Base total"),
      ],
      rows: list.map((c) => [
        c.label,
        c.status,
        c.supplierName,
        c.creditDate,
        c.billLabel,
        c.supplierReference,
        csvMoney(c.total),
        csvMoney(c.unused),
        ...fxCells(ctx, { ...c, baseAmount: c.baseTotal }),
      ]),
    };
  },

  "supplier-refunds": async (ctx) => {
    const { db, companyId, params } = ctx;
    const list = await listSupplierRefunds(db, companyId, { search: params.get("q") ?? undefined, limit: 100_000 });
    return {
      name: "supplier-refunds",
      headers: ["Refund", "Status", "Date", "Supplier", "Credit from", "Method", "Reference", "Amount", ...fxHeaders(ctx, "Base amount")],
      rows: list.map((r) => [
        r.label,
        r.status,
        r.refundDate,
        r.supplierName,
        r.sourceLabel,
        PAYMENT_METHOD_LABELS[r.method],
        r.reference,
        csvMoney(r.amount),
        ...fxCells(ctx, r),
      ]),
    };
  },

  suppliers: async (ctx) => {
    const { db, companyId } = ctx;
    const list = await listSuppliers(db, companyId);
    return {
      name: "suppliers",
      headers: ["Name", "Email", "Phone", "Address", "Tax ID", "Payment terms (days)", "Active", ...currencyHeader(ctx)],
      rows: list.map((s) => [
        s.name,
        s.email,
        s.phone,
        s.address,
        s.taxId,
        s.paymentTermsDays,
        s.isActive ? "yes" : "no",
        ...currencyCell(ctx, s.currency),
      ]),
    };
  },

  customers: async (ctx) => {
    const { db, companyId } = ctx;
    const list = await listCustomers(db, companyId);
    return {
      name: "customers",
      headers: ["Name", "Email", "Phone", "Billing address", "Tax ID", "Active", ...currencyHeader(ctx)],
      rows: list.map((c) => [c.name, c.email, c.phone, c.address, c.taxId, c.isActive ? "yes" : "no", ...currencyCell(ctx, c.currency)]),
    };
  },

  // The chart of accounts, with the columns its import reads (src/lib/imports): a file can go straight into another company.
  accounts: async ({ db, companyId }) => {
    const list = await listAccounts(db, companyId);
    const codeOf = new Map(list.map((a) => [a.id, a.code]));
    return {
      name: "chart-of-accounts",
      headers: ["Code", "Name", "Type", "Parent code", "Header", "Cash flow", "Description", "Active"],
      rows: list.map((a) => [
        a.code,
        a.name,
        ACCOUNT_TYPE_LABELS[a.type],
        a.parentId ? (codeOf.get(a.parentId) ?? "") : "",
        a.isPostable ? "no" : "yes",
        a.cashFlowCategory ? CASH_FLOW_LABELS[a.cashFlowCategory] : "",
        a.description,
        a.isActive ? "yes" : "no",
      ]),
    };
  },

  items: async ({ db, companyId, params, inventory }) => {
    const [list, codes] = await Promise.all([
      listItems(db, companyId, { search: params.get("q") ?? undefined }),
      listTaxCodes(db, companyId),
    ]);
    const codeOf = new Map(codes.map((c) => [c.id, c.code]));
    return {
      name: "products-and-services",
      headers: [
        "SKU",
        "Name",
        "Unit",
        "Sale price",
        "Tax code",
        "Tax %",
        ...(inventory ? ["Track stock", "On hand", "Stock value", "Reorder level"] : []),
        "Active",
      ],
      rows: list.map((i) => [
        i.sku,
        i.name,
        i.unit,
        csvMoney(i.salePrice),
        i.taxCodeId ? (codeOf.get(i.taxCodeId) ?? "") : "",
        csvQty(i.taxRate),
        ...(inventory
          ? [i.trackStock ? "yes" : "no", i.trackStock ? csvQty(i.quantityOnHand) : "", i.trackStock ? csvMoney(i.inventoryValue) : "", csvQty(i.reorderLevel)]
          : []),
        i.isActive ? "yes" : "no",
      ]),
    };
  },

  "inventory-valuation": async ({ db, companyId, params, inventory }) => {
    if (!inventory) throw new ExportNotFound();
    const asOf = date(params, "asOf");
    const [v, locations] = await Promise.all([inventoryValuation(db, companyId, { asOf }), listLocations(db, companyId)]);
    return {
      name: `inventory-valuation-${asOf ?? todayIso()}`,
      headers: ["SKU", "Item", "Unit", ...locations.map((l) => `Qty ${l.code}`), "On hand", "Average cost", "Value"],
      rows: [
        ...v.rows.map((r) => [
          r.sku,
          r.name,
          r.unit,
          ...locations.map((l) => csvQty(r.byLocation[l.id] ?? "0")),
          csvQty(r.quantity),
          r.averageCost ? money(r.averageCost).toDecimalPlaces(4).toFixed() : "",
          csvMoney(r.value),
        ]),
        ["", "Total", "", ...locations.map(() => ""), "", "", csvMoney(v.totalValue)],
      ],
    };
  },

  "audit-log": async ({ db, companyId, params, canViewAudit }) => {
    if (!canViewAudit) throw new ExportNotFound();
    const filter = {
      entityType: params.get("type") || undefined,
      actorUserId: Number(params.get("user")) || undefined,
      from: date(params, "from"),
      to: date(params, "to"),
    };
    const rows: CsvValue[][] = [];
    let cursor: number | undefined;
    // Page through everything (capped, so a huge log can't exhaust memory).
    while (rows.length < 100_000) {
      const page = await listAuditLog(db, companyId, { ...filter, cursor, limit: 500 });
      for (const r of page.rows) {
        rows.push([
          r.createdAt.toISOString(),
          r.actor ?? "System",
          r.action,
          AUDIT_ENTITY_LABELS[r.entityType as AuditEntityType] ?? r.entityType,
          r.entityId,
          formatAuditDetails(r.details),
        ]);
      }
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    return { name: "audit-log", headers: ["When (UTC)", "User", "Action", "Record", "Record ID", "Details"], rows };
  },
};

export const EXPORT_NAMES = Object.keys(EXPORTS);

export async function buildExport(report: string, ctx: ExportContext): Promise<ExportFile> {
  const exporter = EXPORTS[report];
  if (!exporter) throw new ExportNotFound();
  const currencies = await currencyContext(ctx.db, ctx.companyId);
  const { name, headers, rows } = await exporter({
    ...ctx,
    baseCurrency: currencies.base,
    multiCurrency: currencies.foreign.length > 0,
  });
  return { filename: `${slug(ctx.companyName)}-${name}.csv`, csv: toCsv(headers, rows) };
}
