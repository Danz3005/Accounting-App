import Link from "next/link";
import type { ReactNode } from "react";
import { ledgerContext } from "@/lib/context";
import { cashOnHand, cashOutlook, comparePeriods, listEntries, listPeriods, openEarlierPeriods, profitAndLoss, trialBalance } from "@/lib/ledger";
import { inventorySummary } from "@/lib/inventory";
import {
  agedReceivables,
  dueBy,
  dueSchedulesCount,
  invoiceStats,
  owedOnInvoices,
  receivablesCheck,
  topDebtors,
  unsentInvoices,
} from "@/lib/invoicing";
import { agedPayables, billStats, billsDueSoon, owedOnBills, payablesCheck } from "@/lib/purchasing";
import { depreciationBehind, registerCheck } from "@/lib/assets";
import { openingStatus } from "@/lib/opening";
import { mailAvailable } from "@/lib/mail";
import { formatMoney, money, sum, toDbAmount } from "@/lib/money";
import { addDays, addMonths, formatDate, todayIso } from "@/lib/dates";
import { trend, trendDate, type Trend } from "@/lib/trend";
import { TrendNote, TrendPill } from "@/components/stats";
import { Amount, btn, PageHeader, StatusBadge, rowClickable, rowLink, TableScroll, td, tdRight, th, thRight } from "@/components/ui";
import { CalendarIcon, ChartIcon, ChevronRightIcon, CriticalIcon, ListIcon, PeopleIcon, WarningIcon } from "@/components/icons";
import { DashboardTabs } from "./dashboard-tabs";
import { PeriodSelect } from "./period-select";

export const metadata = { title: "Dashboard" };

/** How far ahead the cash outlook looks, in days. */
const OUTLOOK_DAYS = 30;

/**
 * The dashboard's period (the dropdown over the tabbed box, `?period=`). It sets how far ahead Bills due soon
 * looks and which stretch the period tab compares with the one before it. To do and Who owes you most are
 * about today, so it leaves them alone.
 */
const PERIODS = [
  { key: "1m", label: "1 month", months: 1 },
  { key: "3m", label: "3 months", months: 3 },
  { key: "6m", label: "6 months", months: 6 },
  { key: "12m", label: "12 months", months: 12 },
  { key: "ytd", label: "This year", months: null },
] as const;
const DEFAULT_PERIOD = "3m";

/** Whole days from one ISO date to a later one. */
const daysBetween = (from: string, to: string) => Math.round((utc(to).getTime() - utc(from).getTime()) / 86_400_000);

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const utc = (iso: string) => new Date(`${iso}T00:00:00Z`);
const monthName = (iso: string, month: "short" | "long") => utc(iso).toLocaleString("en-US", { month, timeZone: "UTC" });

export default async function DashboardPage({ searchParams }: PageProps<"/">) {
  const { db, company, companyId, inventory, canWrite } = await ledgerContext();
  const today = todayIso();
  const sp = await searchParams;
  const period = PERIODS.find((p) => p.key === sp.period) ?? PERIODS.find((p) => p.key === DEFAULT_PERIOD)!;
  // This stretch (ending today) and the one just before it, of the same length; "This year" against the same
  // days of last year.
  const span =
    period.months === null
      ? { from: `${today.slice(0, 4)}-01-01`, to: today, priorFrom: addMonths(`${today.slice(0, 4)}-01-01`, -12), priorTo: addMonths(today, -12) }
      : (() => {
          const from = addDays(addMonths(today, -period.months), 1);
          return { from, to: today, priorFrom: addMonths(from, -period.months), priorTo: addDays(from, -1) };
        })();
  // Bills due soon looks as far ahead as the period (to year end for "This year"), at least 30 days.
  const aheadDays = Math.max(30, daysBetween(today, period.months === null ? `${today.slice(0, 4)}-12-31` : addMonths(today, period.months)));
  const horizon = addDays(today, OUTLOOK_DAYS);
  const then = trendDate(today);
  const mail = mailAvailable();

  const [
    anyEntry,
    drafts,
    tb,
    thisMonth,
    lastMonth,
    stock,
    ar,
    ap,
    owed,
    owing,
    cash,
    cashBefore,
    recurringDue,
    aged,
    agedAp,
    unsent,
    periods,
    register,
    depreciation,
    opening,
  ] = await Promise.all([
    listEntries(db, companyId, { limit: RECENT_ENTRIES }),
    listEntries(db, companyId, { status: "draft", limit: 1000 }),
    trialBalance(db, companyId),
    profitAndLoss(db, companyId, { from: span.from, to: span.to }),
    profitAndLoss(db, companyId, { from: span.priorFrom, to: span.priorTo }),
    inventory ? inventorySummary(db, companyId) : Promise.resolve(null),
    receivablesCheck(db, companyId),
    payablesCheck(db, companyId),
    invoiceStats(db, companyId, today),
    billStats(db, companyId, today),
    cashOnHand(db, companyId, today),
    cashOnHand(db, companyId, then),
    dueSchedulesCount(db, companyId, today),
    agedReceivables(db, companyId, { asOf: today }),
    agedPayables(db, companyId, { asOf: today }),
    mail ? unsentInvoices(db, companyId, today) : Promise.resolve(null),
    listPeriods(db, companyId),
    registerCheck(db, companyId, today),
    depreciationBehind(db, companyId, today),
    openingStatus(db, companyId),
  ]);

  const openInvoices = aged.customers.flatMap((c) => c.invoices);
  const openBills = agedAp.suppliers.flatMap((s) => s.bills);
  const comingIn = dueBy(openInvoices, horizon);
  const goingOut = dueBy(openBills, horizon);
  const outlook = cashOutlook(cash.total, comingIn.total, goingOut.total);
  const overdueIn = owedOnInvoices(aged).overdueCount;
  const overdueOut = owedOnBills(agedAp).overdueCount;
  const cashTrend = trend(cash.total, cashBefore.total);
  const debtors = topDebtors(aged);
  const billsSoon = billsDueSoon(agedAp, today, aheadDays);
  const months = comparePeriods(thisMonth, lastMonth);
  const openPeriods = openEarlierPeriods(periods, today);
  const openingOff = opening.started && !money(opening.balance).isZero();
  const hasCredit = money(ar.unusedCredit).gt(0);
  const hasSupplierCredit = money(ap.unusedCredit).gt(0);

  // Breaks in the books. Posting rules make these rare, so when one shows it leads the warnings box.
  const problems: Problem[] = [];
  if (!tb.balanced) {
    problems.push({
      title: "Debits and credits don't agree",
      figures: (
        <>
          Total debits <Amount value={tb.totalDebit} /> against total credits <Amount value={tb.totalCredit} />, a
          difference of <Amount value={toDbAmount(money(tb.totalDebit).minus(tb.totalCredit).abs())} />.
        </>
      ),
      cause: "Posted entries always balance, so this points to data changed outside the app.",
      action: { href: "/reports/trial-balance", label: "Open trial balance" },
    });
  }
  if (!ar.matches) {
    problems.push({
      title: "Receivables don't match unpaid invoices",
      figures: (
        <>
          Accounts receivable in the ledger shows <Amount value={ar.ledgerBalance} />, but unpaid invoices total{" "}
          <Amount value={ar.unpaidInvoices} />
          {hasCredit && (
            <>
              {" "}less <Amount value={ar.unusedCredit} /> of customer credit
            </>
          )}
          , a difference of <Amount value={toDbAmount(money(ar.difference).abs())} />.
        </>
      ),
      cause: "Usually a journal entry posted straight to accounts receivable. Reverse it, then record the invoice or payment instead.",
      action: { href: "/reports/aged-receivables", label: "Open aged receivables" },
    });
  }
  if (!ap.matches) {
    problems.push({
      title: "Payables don't match unpaid bills",
      figures: (
        <>
          Accounts payable in the ledger shows <Amount value={ap.ledgerBalance} />, but unpaid bills total{" "}
          <Amount value={ap.unpaidBills} />
          {hasSupplierCredit && (
            <>
              {" "}less <Amount value={ap.unusedCredit} /> of supplier credit
            </>
          )}
          , a difference of <Amount value={toDbAmount(money(ap.difference).abs())} />.
        </>
      ),
      cause: "Usually a journal entry posted straight to accounts payable. Reverse it, then record the bill or supplier payment instead.",
      action: { href: "/reports/aged-payables", label: "Open aged payables" },
    });
  }
  if (stock && !stock.reconciled) {
    problems.push({
      title: "Stock value doesn't match the ledger",
      figures: (
        <>
          The Inventory account shows <Amount value={stock.glBalance} />, which doesn&apos;t agree with the value of
          the stock on hand.
        </>
      ),
      cause: "Usually a journal entry posted to the Inventory account outside a stock document.",
      action: { href: "/reports/inventory-valuation", label: "Open valuation report" },
    });
  }
  if (!register.reconciles) {
    const off = register.check.filter((c) => !money(c.difference).isZero());
    problems.push({
      title: "The asset register doesn't match the ledger",
      figures: (
        <>
          {off.map((c, i) => (
            <span key={`${c.accountId}-${c.kind}`}>
              {i > 0 && "; "}
              {c.code} {c.name} ({c.kind === "cost" ? "cost" : "accumulated depreciation"}): the register holds{" "}
              <Amount value={c.register} />, the ledger <Amount value={c.ledger} />
            </span>
          ))}
          , a difference of <Amount value={toDbAmount(sum(off.map((c) => money(c.difference).abs())))} />.
        </>
      ),
      cause:
        "Usually an asset bought without a bill or journal entry on its asset account, or sold or scrapped without the journal entry that takes it out.",
      action: { href: "/assets", label: "Open asset register" },
    });
  }

  // Things to deal with that aren't breaks: listed under the problems in the same box, shorter.
  const warnings = (
    [
      owed.overdueCount > 0 && {
        title: <>{plural(owed.overdueCount, "overdue invoice", "overdue invoices")} · <Amount value={owed.overdue} /></>,
        note: "Customers are past the due date. Chase them or record their payments.",
        action: { href: "/invoices?status=overdue", label: "See overdue invoices" },
      },
      owing.overdueCount > 0 && {
        title: <>{plural(owing.overdueCount, "overdue bill", "overdue bills")} · <Amount value={owing.overdue} /></>,
        note: "Suppliers are past the due date. Pay them or record what you've paid.",
        action: { href: "/bills?status=overdue", label: "See overdue bills" },
      },
      openPeriods.length > 0 && {
        title: <>{plural(openPeriods.length, "earlier period", "earlier periods")} still open</>,
        note: "Close months once their figures are final, so nothing more can be posted into them.",
        action: { href: "/periods", label: "Review periods" },
      },
      depreciation && {
        title: <>Depreciation not posted to {formatDate(depreciation.upTo)} · <Amount value={depreciation.amount} /></>,
        note: "Run depreciation up to the end of last month so the asset accounts are current.",
        action: { href: "/assets", label: "Open asset register" },
      },
      openingOff && {
        title: <>Opening balance account isn&apos;t at zero · <Amount value={toDbAmount(money(opening.balance).abs())} /></>,
        note: "Something brought over from the old system is still missing or doesn't balance.",
        action: { href: "/settings/opening-balances", label: "Open opening balances" },
      },
      stock && stock.lowStock > 0 && {
        title: <>{plural(stock.lowStock, "item", "items")} below reorder level</>,
        note: "Order more before they run out.",
        action: { href: "/inventory?low=1", label: "See low stock" },
      },
    ] as (Warning | false | null)[]
  ).filter((w): w is Warning => Boolean(w));

  const isNew = anyEntry.length === 0 && owed.outstandingCount === 0 && owed.drafts === 0;

  // Work waiting for someone, each row linking to the list that shows it. Rows with nothing in them are left out.
  const customersWithCredit = aged.customers.filter((c) => money(c.credit).gt(0)).length;
  const suppliersWithCredit = agedAp.suppliers.filter((s) => money(s.credit).gt(0)).length;
  const todoItems: TodoItem[] = [
    { area: "Sales" as const, count: owed.drafts, label: owed.drafts === 1 ? "draft invoice to issue" : "draft invoices to issue", total: owed.draftsTotal, href: "/invoices?status=draft" },
    { area: "Purchases" as const, count: owing.drafts, label: owing.drafts === 1 ? "draft bill to post" : "draft bills to post", total: owing.draftsTotal, href: "/bills?status=draft" },
    ...(unsent
      ? [{ area: "Sales" as const, count: unsent.count, label: unsent.count === 1 ? "invoice not emailed yet" : "invoices not emailed yet", total: unsent.total, href: "/invoices?status=unsent" }]
      : []),
    { area: "Sales" as const, count: recurringDue, label: recurringDue === 1 ? "recurring invoice due to create" : "recurring invoices due to create", total: null, href: "/invoices/recurring" },
    {
      area: "Accounting" as const,
      count: drafts.length,
      label: drafts.length === 1 ? "draft journal entry to post" : "draft journal entries to post",
      total: toDbAmount(sum(drafts.map((e) => e.totalDebit))),
      href: "/journal?status=draft",
    },
    // Credit to apply or refund. The total is the receivables and payables checks' figure; the count is who holds it.
    {
      area: "Sales" as const,
      count: hasCredit ? customersWithCredit || null : 0,
      label: customersWithCredit === 1 ? "customer with unused credit" : customersWithCredit > 1 ? "customers with unused credit" : "Unused customer credit",
      total: ar.unusedCredit,
      href: "/reports/aged-receivables",
    },
    {
      area: "Purchases" as const,
      count: hasSupplierCredit ? suppliersWithCredit || null : 0,
      label: suppliersWithCredit === 1 ? "supplier with unused credit" : suppliersWithCredit > 1 ? "suppliers with unused credit" : "Unused supplier credit",
      total: ap.unusedCredit,
      href: "/reports/aged-payables",
    },
  ];
  const todo = todoItems.filter((t) => t.count !== 0);

  // "Sep 17 – Dec 16", with the years when the stretch crosses one ("Dec 17, 2025 – Dec 16, 2026").
  const stretch = (from: string, to: string) => {
    const day = (iso: string, year: boolean) => `${monthName(iso, "short")} ${Number(iso.slice(8))}${year ? `, ${iso.slice(0, 4)}` : ""}`;
    const years = from.slice(0, 4) !== to.slice(0, 4);
    return `${day(from, years)} – ${day(to, years)}`;
  };
  const thisMonthLabel = stretch(span.from, span.to);
  const lastMonthLabel = stretch(span.priorFrom, span.priorTo);
  // Short, so the tab doesn't cut it; the panel says what it's compared with.
  const periodTitle = period.months === null ? "This year" : period.months === 1 ? "Last month" : `Last ${period.months} months`;
  return (
    <>
      <PageHeader
        title={company.name}
        subtitle={`All amounts in ${company.baseCurrency}. Drafts aren't counted until they're posted.`}
        actions={
          canWrite && (
            <>
              <Link href="/payments/new" className={btn.secondary}>
                Record payment
              </Link>
              <Link href="/invoices/new" className={btn.primary}>
                New invoice
              </Link>
            </>
          )
        }
      />

      {problems.length + warnings.length > 0 && <NeedsAttention problems={problems} warnings={warnings} />}
      {isNew && canWrite && <GettingStarted />}

      <section aria-labelledby="outlook-h" className="mb-7">
        <SectionHeading id="outlook-h" note={`Next ${OUTLOOK_DAYS} days, to ${formatDate(horizon)}`}>
          Cash outlook
        </SectionHeading>
        <div className="rounded-[10px] border border-slate-300 bg-white">
          <dl className="grid sm:grid-cols-[1fr_auto_1fr_auto_1fr_auto_1fr]">
            <SummaryItem
              label="Cash today"
              value={outlook.cash}
              note={cash.accounts.length === 0 ? "No account counts as cash" : <TrendNote trend={cashTrend} />}
            />
            <Operator>+</Operator>
            <SummaryItem
              label="Invoices due"
              value={outlook.comingIn}
              note={comingIn.count === 0 ? "None due" : `${plural(comingIn.count, "invoice", "invoices")}${overdueIn > 0 ? `, ${overdueIn} overdue` : ""}`}
            />
            <Operator>−</Operator>
            <SummaryItem
              label="Bills due"
              value={outlook.goingOut}
              note={goingOut.count === 0 ? "None due" : `${plural(goingOut.count, "bill", "bills")}${overdueOut > 0 ? `, ${overdueOut} overdue` : ""}`}
            />
            <Operator>=</Operator>
            <SummaryItem
              label="Expected cash"
              value={outlook.expected}
              strong
              note={
                money(outlook.expected).isNegative() ? (
                  <span className="inline-flex items-center gap-1 font-medium text-slate-900">
                    <WarningIcon size={12} />
                    Short by {formatMoney(money(outlook.expected).abs())}
                  </span>
                ) : (
                  `By ${formatDate(horizon)}`
                )
              }
            />
          </dl>
        </div>
        <p className="mt-2 max-w-3xl text-[13px] text-slate-600">
          An estimate from due dates: it assumes every invoice and bill due by {formatDate(horizon)}, overdue ones
          included, is paid in full.
          {hasCredit && (
            <>
              {" "}Customers also hold <Amount value={ar.unusedCredit} /> of unused credit, which may settle some of these
              invoices instead of new money.
            </>
          )}
          {hasSupplierCredit && (
            <>
              {" "}You hold <Amount value={ap.unusedCredit} /> of supplier credit, which may settle some of these bills.
            </>
          )}
        </p>
      </section>

      {anyEntry.length > 0 && <RecentEntries entries={anyEntry} />}

      {/* The title sits at the bottom of the row, just above the tabs; the dropdown keeps the right. */}
      <div className="mb-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <h2 id="overview-h" className="text-base leading-tight font-semibold text-slate-900">
          Overview
        </h2>
        <PeriodSelect value={period.key} options={PERIODS.map((p) => ({ key: p.key, label: p.label }))} />
      </div>
      <DashboardTabs
        label="Overview"
        tabs={[
          {
            id: "todo",
            icon: <ListIcon />,
            label: "To do",
            count: todo.length === 0 ? "Nothing waiting" : plural(todo.length, "task", "tasks"),
            panel:
              todo.length === 0 ? (
                <p className="px-4 py-6 text-[13px] text-slate-600">
                  Nothing waiting. Drafts to issue or post, unsent invoices and unused credit show up here.
                </p>
              ) : (
                <TableScroll>
                  <table className="w-full">
                    <thead className="border-b border-slate-200">
                      <tr>
                        <th className={th}>Task</th>
                        <th className={`${thRight} w-40`}>Amount</th>
                        <th className="w-10 px-2">
                          <span className="sr-only">Open</span>
                        </th>
                      </tr>
                    </thead>
                    {(["Sales", "Purchases", "Accounting"] as const).map((area) => {
                      const rows = todo.filter((t) => t.area === area);
                      if (rows.length === 0) return null;
                      return (
                        <tbody key={area} className="divide-y divide-slate-100">
                          <GroupRow span={3}>{area}</GroupRow>
                          {rows.map((t) => (
                            <LinkedRow key={t.href} href={t.href}>
                              <td className={td}>
                                {t.count !== null && <span className="font-semibold tabular-nums">{t.count} </span>}
                                {t.label}
                              </td>
                              <td className={tdRight}>{t.total !== null ? <Amount value={t.total} /> : <span className="text-slate-400">—</span>}</td>
                            </LinkedRow>
                          ))}
                        </tbody>
                      );
                    })}
                  </table>
                </TableScroll>
              ),
          },
          {
            id: "owed",
            icon: <PeopleIcon />,
            label: "Who owes you most",
            count:
              owed.outstandingCount === 0 ? (
                "No unpaid invoices"
              ) : (
                <>
                  <Amount value={owed.outstanding} /> on {plural(owed.outstandingCount, "invoice", "invoices")}
                </>
              ),
            panel: (
              <>
                <PanelNote link={{ href: "/reports/aged-receivables", label: "Aged receivables" }}>
                  {owed.outstandingCount === 0 ? (
                    "No unpaid invoices."
                  ) : (
                    <>
                      <Amount value={owed.outstanding} className="font-medium text-slate-900" /> owed on{" "}
                      {plural(owed.outstandingCount, "unpaid invoice", "unpaid invoices")}
                      {owed.overdueCount > 0 && `, ${owed.overdueCount} overdue`}. The five customers who owe most:
                    </>
                  )}
                </PanelNote>
                {debtors.length === 0 ? (
                  <p className="px-4 py-6 text-[13px] text-slate-600">No customer owes you anything right now.</p>
                ) : (
                  <TableScroll>
                    <table className="w-full">
                      <thead className="border-b border-slate-200">
                        <tr>
                          <th className={th}>Customer</th>
                          <th className={th}>Status</th>
                          <th className={`${thRight} w-40`}>Owed</th>
                          <th className="w-10 px-2">
                            <span className="sr-only">Open</span>
                          </th>
                        </tr>
                      </thead>
                      {[
                        { title: "Overdue", rows: debtors.filter((d) => d.daysLate > 0) },
                        { title: "Not due yet", rows: debtors.filter((d) => d.daysLate === 0) },
                      ].map(
                        (g) =>
                          g.rows.length > 0 && (
                            <tbody key={g.title} className="divide-y divide-slate-100">
                              <GroupRow span={4}>{g.title}</GroupRow>
                              {g.rows.map((d) => (
                                <LinkedRow key={d.customerId} href={`/customers/${d.customerId}`}>
                                  <td className={`${td} font-medium`}>{d.name}</td>
                                  <td className={td}>
                                    {d.daysLate > 0 ? (
                                      <span className="inline-flex items-center gap-1.5 font-medium">
                                        <WarningIcon size={12} />
                                        {plural(d.daysLate, "day", "days")} late
                                      </span>
                                    ) : (
                                      <StatusDot>Not due</StatusDot>
                                    )}
                                  </td>
                                  <td className={tdRight}>
                                    <Amount value={d.owed} className="font-medium" />
                                  </td>
                                </LinkedRow>
                              ))}
                            </tbody>
                          ),
                      )}
                    </table>
                  </TableScroll>
                )}
              </>
            ),
          },
          {
            id: "bills",
            icon: <CalendarIcon />,
            label: "Bills due soon",
            count:
              owing.outstandingCount === 0 ? (
                "No unpaid bills"
              ) : (
                <>
                  <Amount value={owing.outstanding} /> on {plural(owing.outstandingCount, "bill", "bills")}
                </>
              ),
            panel: (
              <>
                <PanelNote link={{ href: "/reports/aged-payables", label: "Aged payables" }}>
                  {owing.outstandingCount === 0 ? (
                    "No unpaid bills."
                  ) : (
                    <>
                      <Amount value={owing.outstanding} className="font-medium text-slate-900" /> owed on{" "}
                      {plural(owing.outstandingCount, "unpaid bill", "unpaid bills")}.
                    </>
                  )}
                </PanelNote>
                <TableScroll>
                  <table className="w-full">
                    <thead className="border-b border-slate-200">
                      <tr>
                        <th className={th}>When</th>
                        <th className={th}>Bills</th>
                        <th className={`${thRight} w-40`}>Amount</th>
                        <th className="w-10 px-2">
                          <span className="sr-only">Open</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <BillWindow label="Overdue" warn window={billsSoon.overdue} href="/bills?status=overdue" />
                      <BillWindow label="Due in the next 7 days" window={billsSoon.nextWeek} href={`/bills?due=${billsSoon.nextWeek.due}`} />
                      <BillWindow
                        label={`Due in 8 to ${aheadDays} days`}
                        window={billsSoon.later}
                        href={`/bills?due=${billsSoon.later.due}`}
                      />
                    </tbody>
                  </table>
                </TableScroll>
              </>
            ),
          },
          {
            id: "month",
            icon: <ChartIcon />,
            label: periodTitle,
            count: (
              <>
                {money(months.netProfit.now).isNegative() ? "Net loss" : "Net profit"}{" "}
                <Amount value={toDbAmount(money(months.netProfit.now).abs())} />
              </>
            ),
            panel: (
              <>
                <PanelNote link={{ href: `/reports/profit-and-loss?from=${span.from}&to=${span.to}`, label: "Profit and loss" }}>
                  {thisMonthLabel} against {lastMonthLabel}
                  {period.months === null ? ", the same days of last year." : ", the same length just before."}
                  {months.grossMargin !== null && (
                    <>
                      {" "}Gross margin in this period: <span className="font-medium text-slate-900 tabular-nums">{months.grossMargin}%</span>.
                    </>
                  )}
                </PanelNote>
                {/* A narrow box puts the change under this month's figure instead of in its own column. */}
                <TableScroll className="@container">
                  <table className="w-full">
                    <thead className="border-b border-slate-200">
                      <tr>
                        <th className={th}>
                          <span className="sr-only">Figure</span>
                        </th>
                        <th className={thRight}>{thisMonthLabel}</th>
                        <th className={thRight}>{lastMonthLabel}</th>
                        <th className={`${thRight} hidden @sm:table-cell`}>Change</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      <MonthRow label="Income" figure={months.income} />
                      <MonthRow label="Expenses" figure={months.expenses} />
                      <MonthRow label="Net profit" figure={months.netProfit} strong />
                    </tbody>
                  </table>
                </TableScroll>
              </>
            ),
          },
        ]}
      />
    </>
  );
}

type Problem = {
  title: string;
  figures: ReactNode;
  cause: string;
  action: { href: string; label: string };
};

/** Something to deal with that isn't a break in the books (overdue items, open periods...). */
type Warning = { title: ReactNode; note: string; action: { href: string; label: string } };

/** count null: there is something to do but no count of it (the label then stands alone). */
type TodoItem = { area: "Sales" | "Purchases" | "Accounting"; count: number | null; label: string; total: string | null; href: string };

/**
 * The warnings box at the top of the page, shown only when something needs attention. Breaks in the books
 * come first, with their figures and likely cause; then the things to deal with (overdue, open periods...).
 */
function NeedsAttention({ problems, warnings }: { problems: Problem[]; warnings: Warning[] }) {
  const broken = problems.length > 0;
  return (
    <section
      aria-labelledby="attention-h"
      className={`mb-7 rounded-[10px] bg-white ${broken ? "border-[1.5px] border-slate-900" : "border border-slate-300"}`}
    >
      <h2 id="attention-h" className="flex items-center gap-2 border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-900">
        {broken ? <CriticalIcon /> : <WarningIcon />}
        {broken ? "Your books need attention" : "Needs attention"}
        <span className="font-normal text-slate-500 tabular-nums">· {problems.length + warnings.length}</span>
      </h2>
      <ul className="divide-y divide-slate-100">
        {problems.map((p) => (
          <li key={p.title} className="flex flex-col gap-3 px-4 py-4 lg:flex-row lg:items-start">
            <CriticalIcon className="mt-0.5 hidden lg:block" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-slate-900">{p.title}</p>
              <p className="mt-1 text-[13px] text-slate-700">{p.figures}</p>
              <p className="mt-1 text-[13px] text-slate-600">{p.cause}</p>
            </div>
            <Link href={p.action.href} className={`${btn.secondary} self-start`}>
              {p.action.label}
            </Link>
          </li>
        ))}
        {warnings.map((w) => (
          <li key={w.action.href} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
            <WarningIcon className="mt-0.5 hidden self-start sm:block" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-slate-900">{w.title}</p>
              <p className="mt-0.5 text-[13px] text-slate-600">{w.note}</p>
            </div>
            <Link
              href={w.action.href}
              className="inline-flex min-h-8 flex-none items-center gap-1 self-start text-[13px] font-medium text-slate-700 underline-offset-2 hover:text-slate-900 hover:underline sm:self-center"
            >
              {w.action.label}
              <ChevronRightIcon size={12} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** First-run guide for a company with nothing in it yet: the owner's path, not the journal. */
function GettingStarted() {
  const steps: Array<[href: string, label: string, hint: string]> = [
    ["/customers/new", "Add a customer", "Who you bill."],
    ["/invoices/new", "Issue an invoice", "Posts the sale to your books."],
    ["/payments/new", "Record a payment", "When the customer pays."],
  ];
  return (
    <section aria-labelledby="start-h" className="mb-6 rounded-[10px] border border-slate-300 bg-white p-4">
      <h2 id="start-h" className="font-semibold text-slate-900">
        Get started
      </h2>
      <ol className="mt-3 grid gap-2 sm:grid-cols-3">
        {steps.map(([href, label, hint], i) => (
          <li key={href}>
            <Link href={href} className="group flex h-full gap-3 rounded-lg border border-slate-300 p-3 hover:border-slate-500 hover:bg-slate-50">
              <span className="grid size-6 flex-none place-items-center rounded-full border border-slate-500 text-xs font-semibold tabular-nums">
                {i + 1}
              </span>
              <span>
                <span className="block font-medium text-slate-900 group-hover:underline">{label}</span>
                <span className="block text-[13px] text-slate-600">{hint}</span>
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

/** How many journal entries "Recent entries" shows (the newest by date, drafts included). */
const RECENT_ENTRIES = 5;

/** The newest journal entries, drafts included, as on the Journal list; hidden until there is one. */
function RecentEntries({ entries }: { entries: Awaited<ReturnType<typeof listEntries>> }) {
  return (
    <section aria-labelledby="recent-entries-h" className="mb-7">
      <div className="mb-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <h2 id="recent-entries-h" className="text-base leading-tight font-semibold text-slate-900">
          Recent entries
        </h2>
        <Link href="/journal" className="inline-flex items-center gap-1 text-[13px] font-medium text-slate-700 hover:text-slate-900 hover:underline">
          See all
          <ChevronRightIcon size={12} />
        </Link>
      </div>
      <div className="overflow-hidden rounded-[10px] border border-slate-300 bg-white">
        <TableScroll>
          <table className="w-full text-sm">
            <thead className="border-b border-slate-200">
              <tr>
                <th className={th}>Date</th>
                <th className={th}>#</th>
                <th className={`${th} w-full`}>Description</th>
                <th className={th}>Status</th>
                <th className={thRight}>Amount</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.map((e) => (
                <tr key={e.id} className={rowClickable}>
                  <td className={`${td} whitespace-nowrap`}>{formatDate(e.entryDate)}</td>
                  <td className={`${td} tabular-nums text-slate-500`}>{e.entryNumber ?? "—"}</td>
                  <td className={td}>
                    <Link href={`/journal/${e.id}`} className={`font-medium text-slate-900 hover:underline ${rowLink}`}>
                      {e.description}
                    </Link>
                    {e.reversalOfId && <span className="ml-2 text-xs text-slate-500">(reversal)</span>}
                  </td>
                  <td className={td}>
                    <StatusBadge status={e.status} reversed={e.isReversed} />
                  </td>
                  <td className={tdRight}>
                    <Amount value={e.totalDebit} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      </div>
    </section>
  );
}

function SectionHeading({ id, note, children }: { id: string; note: string; children: ReactNode }) {
  return (
    <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
      <h2 id={id} className="text-base font-semibold text-slate-900">
        {children}
      </h2>
      <p className="text-[13px] text-slate-600">{note}</p>
    </div>
  );
}

/** A due-date window in "Bills due soon". An empty window stays as a row, without a link, so the three always line up. */
function BillWindow({
  label,
  window,
  href,
  warn = false,
}: {
  label: string;
  window: { count: number; total: string };
  href: string;
  warn?: boolean;
}) {
  if (window.count === 0) {
    return (
      <tr className="text-slate-600">
        <td className={`${td} text-slate-600`}>{label}</td>
        <td className={`${td} text-slate-500`}>None</td>
        <td className={`${tdRight} text-slate-400`}>—</td>
        <td />
      </tr>
    );
  }
  return (
    <LinkedRow href={href}>
      <td className={`${td} ${warn ? "font-medium" : ""}`}>
        <span className="inline-flex items-center gap-1.5">
          {warn && <WarningIcon size={14} />}
          {label}
        </span>
      </td>
      <td className={td}>{plural(window.count, "bill", "bills")}</td>
      <td className={tdRight}>
        <Amount value={window.total} className="font-medium" />
      </td>
    </LinkedRow>
  );
}

/** A grey heading row inside a tab's table, like "OVERDUE" or "SALES". */
function GroupRow({ span, children }: { span: number; children: ReactNode }) {
  return (
    <tr className="bg-slate-50">
      <th scope="colgroup" colSpan={span} className="px-4 py-2 text-left text-[11px] font-semibold tracking-[0.06em] text-slate-500 uppercase">
        {children}
      </th>
    </tr>
  );
}

/** A table row that opens a list or record: the whole row is the link (its first cell holds it), with a chevron at the end. */
function LinkedRow({ href, children }: { href: string; children: ReactNode }) {
  return (
    <tr className={`group ${rowClickable}`}>
      {children}
      <td className="w-10 px-2 text-right">
        <Link href={href} className={`inline-flex text-slate-400 group-hover:text-slate-900 ${rowLink}`} aria-label="Open">
          <ChevronRightIcon size={12} />
        </Link>
      </td>
    </tr>
  );
}

/** A short line above a tab's table, with the full report on the right. */
function PanelNote({ link, children }: { link: { href: string; label: string }; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-slate-100 px-4 py-2.5">
      <p className="text-[13px] text-slate-600">{children}</p>
      <Link href={link.href} className={`${btn.ghost} shrink-0 whitespace-nowrap pointer-fine:min-h-8`}>
        {link.label}
        <ChevronRightIcon size={12} />
      </Link>
    </div>
  );
}

/** A grey dot and a word, for a calm status ("Not due"). */
function StatusDot({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-slate-600">
      <span aria-hidden="true" className="size-2 rounded-full bg-slate-300" />
      {children}
    </span>
  );
}

/** A row of "This month vs last month". No percentage when last month was zero: "—". */
function MonthRow({ label, figure, strong = false }: { label: string; figure: { now: string; before: string; trend: Trend }; strong?: boolean }) {
  const weight = strong ? "font-semibold" : "";
  return (
    <tr>
      <th scope="row" className={`px-4 py-2.5 text-left align-top text-[13px] text-slate-900 @sm:align-middle ${strong ? "font-semibold" : "font-medium"}`}>
        {label}
      </th>
      <td className={`px-4 py-2.5 text-right text-[13px] text-slate-900 ${weight}`}>
        <Amount value={figure.now} />
        <span className="mt-1 block @sm:hidden">
          <Change trend={figure.trend} />
        </span>
      </td>
      <td className="px-4 py-2.5 text-right align-top text-[13px] text-slate-600 @sm:align-middle">
        <Amount value={figure.before} />
      </td>
      <td className="hidden px-4 py-2.5 text-right @sm:table-cell">
        <Change trend={figure.trend} />
      </td>
    </tr>
  );
}

/** The change from last month, or "—" when last month was zero (no percentage of nothing). */
function Change({ trend: t }: { trend: Trend }) {
  if (t.percent !== null) return <TrendPill trend={t} />;
  return (
    <span className="text-[13px] text-slate-500">
      <span aria-hidden="true">—</span>
      <span className="sr-only">{t.direction === "flat" ? "No change" : "Last month was zero, so there is no percentage"}</span>
    </span>
  );
}

/** One figure in a summary strip. Label left, figure right on phones. */
function SummaryItem({
  label,
  value,
  note,
  strong = false,
}: {
  label: string;
  value: string;
  note?: ReactNode;
  strong?: boolean;
}) {
  return (
    <div className="@container flex min-w-0 items-baseline justify-between gap-3 border-slate-200 px-4 py-3 not-last:border-b sm:block sm:not-last:border-b-0">
      <dt className="text-[13px] font-medium text-slate-600">{label}</dt>
      <dd className="text-right sm:mt-0.5 sm:text-left">
        <span
          className={`block font-semibold whitespace-nowrap text-slate-900 ${strong ? "text-lg @[12rem]:text-[22px]" : "text-base @[12rem]:text-lg"}`}
        >
          <Amount value={value} />
        </span>
        {note && <span className="mt-0.5 block text-xs text-slate-600">{note}</span>}
      </dd>
    </div>
  );
}

function Operator({ children }: { children: ReactNode }) {
  return (
    <div aria-hidden="true" className="hidden items-center px-1 text-lg text-slate-400 sm:flex">
      {children}
    </div>
  );
}
