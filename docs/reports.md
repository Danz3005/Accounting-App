# Reports

What each report shows, how it is calculated and what it is checked against.

**Code:** `src/lib/ledger/statements.ts`, `src/lib/ledger/cash-flow.ts`, `src/lib/invoicing/aging.ts`, `src/lib/purchasing/aging.ts`, `src/lib/tax/report.ts`, `src/lib/assets/schedule.ts`, `src/lib/tax-estimate`, `src/lib/exports.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

- **Profit & loss** (**Profit & loss** in the sidebar) covers any date range; the default is this year to date.
  - Income, cost of sales (the COGS and inventory adjustment accounts), gross profit, expenses and net profit, grouped under the chart's header accounts.
  - **Compare** adds the previous period: the months just before for whole months, the same dates last year for year to date, otherwise the same number of days just before.
- **Profit & loss by month** (**Profit & loss by month** in the sidebar, or **By month** on the profit & loss) shows one calendar year with a column per month and the year's total.
  - The same sections and accounts as the profit & loss. An account appears when it moved in any month of the year.
  - The total column is the profit & loss of 1 January to 31 December, and each row's months add up to it.
- **Balance sheet** for any date: assets, liabilities and equity. It checks that assets equal liabilities plus equity.
- **Year-end close is computed, not posted.** Fiscal years are calendar years. Nothing is run at year end: the balance sheet shows earlier years' profit as *retained earnings* and this year's as *current year earnings*. Income and expense accounts are never zeroed, so a P&L works for any range.
- **Aged receivables** for any date shows what each customer owed then, by days past due.
  - It is rebuilt from history: an invoice voided later still counts, and payments or credit made, applied or voided later don't.
  - Unused customer credit on that date is a negative **Credit** column, so each customer's total is what they owed net.
  - The total is checked against Accounts Receivable on that date; a manual journal entry to that account shows as a difference.
  - Each customer's page shows their own aging, and each row links to that customer's statement of account ending on the report's date (see [Invoicing](invoicing.md#customer-statements)).
- **Aged payables** works the same way for suppliers: rebuilt as of the date, net of supplier credit not yet used on that date, checked against Accounts Payable, and shown per supplier on their page.
- **Cash flow** (**Cash flow** in the sidebar) explains the change in cash over any date range, by the indirect method.
  - **Cash** is every account ticked *Counts as cash* on its page in the chart of accounts. New companies start with 1010 Cash and 1020 Bank Account ticked; tick a second bank account or a savings account when you add one. Only a postable asset account that is not a control account or Accounts Receivable can be cash (`accounts.is_cash`, CHECK `accounts_cash_chk` and the triggers in `drizzle/0032_cash_account_triggers.sql`).
  - **Operating:** net profit (the same figure as the P&L), then one line per operating account whose balance changed ("Increase in Accounts Receivable"). **Investing** and **Financing:** one line per account. Amounts in brackets reduce cash.
  - Each asset, liability and equity account has a **cash flow category** (operating, investing or financing), set on the account's page (a cash account has none in use). Defaults: equipment and other fixed assets are investing, loans and equity are financing, the rest operating. Accumulated Depreciation is operating, so depreciation is added back to profit.
  - **It always ties:** the net change equals the change in the cash and bank accounts, and the page shows the check.
  - Lines are classified by account, not by transaction: a gain on selling equipment stays in profit. The total is still exact.
  - **Compare** adds the previous period, as on the P&L.
- **Stat cards** (Dashboard, Invoices, Bills, Inventory, Profit & Loss, Cash flow, and the first card on Payments, Refunds and Credit notes) show each figure with its trend. A balance (owed to you, you owe, overdue, stock value, cash) is compared with the same balance 30 days earlier, rebuilt from posted entries the way the aged reports and the valuation rebuild a date (`trendDate`, `owedOnInvoices`, `owedOnBills`, `cashOnHand`). Profit & Loss and Cash flow compare with the previous period (`previousPeriod`), whether or not the table shows it. Money moved (payments, refunds, credit notes) is the last 30 days up to today against the 30 days before (`flowWindows`, `FlowStat`). The percentage is of the earlier figure, one decimal rounded half up (`trend` in `src/lib/trend.ts`); when the earlier figure was 0 the pill says "from 0". Counts with no history (drafts, items below reorder level) have no trend.
- **Tax report** (**Tax report** in the sidebar): sales and purchases by tax code for any date range, the net tax to pay or reclaim, and a check against the tax account. See [Sales tax](tax.md).
- **Fixed asset schedule** (**Fixed asset schedule** in the sidebar): a year per asset class, from opening to closing net book value, checked against the asset and accumulated depreciation accounts. See [Fixed assets](fixed-assets.md).
- **Tax & zakat estimate** (**Tax & zakat estimate** in the sidebar): a calculator on the year's profit for a sole proprietor in Malaysia. It is not a report of the books: it posts nothing and its reliefs may not be the current ones. See [Tax & zakat estimate](tax-estimate.md).
- **Audit log** (Settings → Audit log, owners and accountants): every change, newest first, filtered by record type, user and date, with links to the record.
- **CSV export:**
  - Every report and list has an **Export CSV** button that downloads what the page shows, with the same filters.
  - The journal export lists every line of every entry.
  - Files open cleanly in Excel. Text that a spreadsheet would run as a formula is prefixed with `'`.
- Reports read posted entries only.
