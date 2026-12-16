# Features

Everything the app does today, and what is not built yet. Each area has a guide that explains how it works.

[← Back to the README](../README.md) · [All guides](../README.md#guides)

## Ledger core
- [x] Chart of accounts: codes, five account types, header vs postable accounts, active/inactive. New companies get a starter chart.
- [x] Journal entries: drafts can be edited or deleted; posting needs debits equal to credits and assigns gapless entry numbers; posted entries are corrected with a reversing entry.
- [x] Fiscal years and periods. Posting into a closed period is blocked.
- [x] Trial balance for any date, plus each account's ledger with a date filter.
- [x] Dashboard for the owner, in numbers and short lists (no charts), reading only posted entries and issued or posted documents:
  - A Needs attention box at the top, shown only when something is wrong or waiting: breaks in the books first (debits don't equal credits, receivables or payables don't match their documents, the asset register or stock doesn't match the ledger), with their figures and likely cause; then overdue invoices and bills, earlier periods of the year still open, depreciation not posted to last month end, opening balances that don't add up, and low stock (inventory on), each with a link to deal with it. Checks that pass aren't listed.
  - Cash outlook for the next 30 days: cash today + invoices due − bills due (overdue included, only what is still open) = expected cash, as an estimate by due dates.
  - One tabbed box (a tab per list: icon, name and a short count over one table at a time): To do · Who owes you most · Bills due soon · the period comparison (`dashboard-tabs.tsx`). A Period dropdown above it (`?period=`: 1, 3 (default), 6 or 12 months, or this year) sets how far ahead Bills due soon looks (overdue, next 7 days, 8 days to the end of the period) and which stretch the last tab compares with the same length just before it (this year: the same days of last year). To do and Who owes you most are about today and ignore it.
  - To do (grouped Sales / Purchases / Accounting): drafts to issue or post, issued invoices never emailed (with email set up), recurring invoices due, draft journal entries, unused customer and supplier credit, each linking to the filtered list.
  - Who owes you most (top five, with days late), bills due soon (overdue, next 7 days, then to the end of the period), the period against the one before (income, expenses, net profit, gross margin).
- [x] Audit log of every change and who made it, with a viewer for owners (Settings → Audit log).
- [x] Database triggers that enforce the same rules again, even for raw SQL.
- [x] Exact money: `DECIMAL(19,4)` in the database, never JS floating-point numbers.

## Users and access
- [x] Register and sign in: argon2id hashing, database sessions, lockout after 5 failed logins, no user enumeration.
- [x] Registration can be closed (`REGISTRATION_OPEN=false`); command-line password reset.
- [x] Company setup for new users; Members page where owners add and remove people.
- [x] Four roles (owner, accountant, bookkeeper, viewer) with a fixed permission table: only owners and accountants close periods, change tax codes and currencies and see the audit log; viewers change nothing.
- [x] Every page and server action re-checks the session and company membership.

## Invoicing
- [x] Customers: create, edit, deactivate.
- [x] Invoices go draft → issued → void, with gapless numbers (INV-0001…) assigned at issue.
- [x] Issuing posts Dr Accounts Receivable / Cr revenue per line / Cr sales tax.
- [x] A tax code per line, totals rounded half up to cents, print/PDF view.
- [x] Invoice list with status filters (incl. unpaid / paid), search, balance column, and outstanding and overdue totals.
- [x] Customer payments (PAY-0001…): apply one payment across several invoices, partial payments; posts Dr bank / Cr Accounts Receivable; void to correct.
- [x] Customer credit: deposits and overpayments stay as credit, to apply to invoices later or refund (RFD-0001…).
- [x] Credit notes (CN-0001…) go draft → issued → void: credit part or all of an invoice, return goods to stock at the cost they left at, or give standalone credit.
- [x] Recurring invoices: weekly, monthly, quarterly or yearly schedules that create draft invoices to review.
- [x] Invoices and credit notes as PDF, emailed over SMTP with the PDF attached and a log of every send.
- [x] Paid / Partially paid status, balance due and payment and credit history on invoices; open balance and credit on customers.
- [x] Customer statements of account for any period: balance brought forward, every invoice, payment, credit note and refund with a running balance, and what is owed by age; as PDF and CSV.
- [x] Dashboard check that Accounts Receivable matches unpaid invoices less customer credit.
- [x] Invoice settings: receivable, sales tax and default deposit accounts.

## Purchases
- [x] Suppliers for every company (no inventory needed), with payment terms, open balance and aging.
- [x] Supplier bills go draft → posted → void, with gapless numbers (BILL-0001…) assigned when posted; posting does Dr expense or asset per line / Dr Taxes Payable (reclaimed tax) / Cr Accounts Payable.
- [x] Stock receipts on Accounts Payable become posted bills automatically, sharing the receipt's journal entry.
- [x] Supplier payments (BP-0001…): pay several bills at once, partial payments; posts Dr Accounts Payable / Cr bank; void to correct.
- [x] Supplier credit: prepayments and overpayments stay as credit, to apply to bills later or get refunded (SRF-0001…).
- [x] Supplier credit notes (SCN-0001…) go draft → posted → void: credit part or all of a bill, or give standalone credit; posting does Dr Accounts Payable / Cr expense or asset per line / Cr Taxes Payable.
- [x] With Inventory on, a supplier credit note line can send goods back from stock (see Inventory).
- [x] Paid / Partially paid / Overdue on bills; dashboard check that Accounts Payable matches unpaid bills less supplier credit.
- [x] Bills settings: payable account and default "pay from" account.

## Sales tax
- [x] Tax codes per company (Settings → Tax codes): code, name and rate; the rate is fixed once a posted document uses it.
- [x] A tax code on every invoice, credit note, bill, supplier credit note and recurring invoice line, with a default per product or service.
- [x] Tax report for any date range: sales and purchases by tax code, net tax to pay or reclaim, tied to the tax account.

## Reports
- [x] Profit & loss for any date range, with cost of sales, gross profit and an optional comparison period.
- [x] Profit & loss by month: a year's twelve months side by side with the year's total.
- [x] Balance sheet for any date, with earlier years' profit as retained earnings (computed year-end close).
- [x] Aged receivables for any date (current, 1–30, 31–60, 61–90, 90+ days), reconciled to Accounts Receivable.
- [x] Aged payables for any date, the same buckets, net of unused supplier credit, reconciled to Accounts Payable.
- [x] Cash flow statement (indirect method) for any date range, tied to the change in the cash and bank accounts.
- [x] Fixed asset schedule for a year, per class: opening value, additions, depreciation, disposals, closing value.
- [x] Tax & zakat estimate for a sole proprietor in Malaysia: zakat on the year's profit, personal reliefs with their limits, tax to pay after the zakat rebate. A calculator; it posts nothing. See [tax-estimate.md](tax-estimate.md).
- [x] CSV export of every report and list (Export CSV button on each page).

## Fixed assets
- [x] Asset classes with a yearly depreciation rate and their cost, accumulated depreciation and expense accounts.
- [x] A register of assets: cost, date bought, depreciation brought over from another system, disposal date.
- [x] Depreciation runs (DEP-0001…): straight line on cost, up to a month end, catching up missed months; posts Dr depreciation expense / Cr accumulated depreciation; only the latest run can be voided.
- [x] The register checked against the asset and accumulated depreciation accounts, with the differences listed.

## Cash accounts
- [x] Any postable asset account can be ticked *Counts as cash* (1010 Cash and 1020 Bank Account are ticked for new companies): the cash flow statement explains the change in these accounts.
- Banking (bank account records, statement import and matching, bank reconciliation, spend and receive money) was removed from the app, with its tables. Money in and out goes through payments, bills or journal entries.

## Multiple currencies
Switched off in the app for now (`MULTI_CURRENCY_ENABLED` in `src/lib/currency/enabled.ts`); the code stays. See [currencies.md](currencies.md).

- [x] Foreign currencies switched on per company, with a rate table you type in (Settings → Currencies).
- [x] One currency per customer and supplier: their invoices, credit notes, bills, supplier credit notes, receipts and payments are in it, booked at the rate on the document.
- [x] Realised exchange gains and losses posted exactly when a document is settled, credit is applied or refunded.
- [x] Cash accounts kept in a foreign currency, with the foreign amount on every line.
- [x] Month-end revaluation of open receivables, payables and foreign cash balances (REV-0001…), with the next-day undo for receivables and payables.
- [x] The ledger and every report stay in the base currency.

## Opening balances
- [x] Moving from another system (Settings → Opening balances): account balances from the old trial balance posted as one entry, balanced against an opening balance equity account.
- [x] Unpaid invoices and bills brought over one by one, without tax, aged by their original due date; unused customer and supplier credit too.
- [x] The opening balance account shows what is still missing: zero when everything is in.

## Optional modules
- [x] Modules switched on per company, at setup or in Settings → Features (owners only). Inventory is the only module, and it is switched off for now, so there is none to offer.
- [x] Products & Services catalog for every company, with an item picker on invoice lines. Switched off in the app for now (`CATALOG_ENABLED` in `src/lib/catalog/enabled.ts`); the code stays. Invoice lines are typed in full.

## Inventory (when switched on)
Switched off in the app for now (`INVENTORY_ENABLED` in `src/lib/inventory/enabled.ts`); the code stays. See [inventory.md](inventory.md).

- [x] Multiple locations and a supplier list.
- [x] Perpetual inventory at weighted-average cost.
- [x] Stock receipts (draft, post, void), transfers between locations, adjustments, opening stock and stock counts.
- [x] Invoices block overselling, post cost of goods sold, and show the gross margin.
- [x] Returns to suppliers on supplier credit notes: goods leave stock at average cost, the difference to what the supplier credits goes to Inventory adjustments, and voiding puts them back.
- [x] The Inventory account is locked to manual journal entries.
- [x] Valuation report for any date, reconciled to the Inventory account; dashboard flag if they differ.

## Importing lists and documents
- [x] Customers, suppliers and products & services from a CSV file: columns guessed from their names, preview, a check that changes nothing, all-or-nothing import. (The products & services import is off while the catalog is.)
- [x] The chart of accounts from a CSV file (code, name, type, parent, header), with type names from other systems understood, and its export in the same columns.
- [x] Records already there (same name, or same SKU for an item) are skipped, never changed, so a file can be imported twice.
- [x] The opening trial balance can be filled in from a CSV file (account code, debit and credit or one balance column).
- [x] Invoices, bills and journal entries from a CSV file with one row per line: saved as drafts to check and post, never posted by the import. Documents already there are skipped.
- [x] Unpaid invoices and bills from an old system (an aged receivables or payables list) from a CSV file, posted as opening documents; a negative amount is unused credit.

## Not built yet
- [ ] Emailing a customer statement from the app (download the PDF and send it yourself for now).
- [ ] Posting the sale of a fixed asset (record it as a journal entry for now); reducing-balance depreciation.
