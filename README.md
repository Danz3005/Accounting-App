# Ledger: double-entry accounting

Next.js 16 (App Router, TypeScript), MariaDB 11.8, Drizzle ORM.

## Features

### Ledger core
- [x] Chart of accounts: codes, five account types, header vs postable accounts, active/inactive. New companies get a starter chart.
- [x] Journal entries: drafts can be edited or deleted; posting needs debits equal to credits and assigns gapless entry numbers; posted entries are corrected with a reversing entry.
- [x] Fiscal years and periods. Posting into a closed period is blocked.
- [x] Trial balance for any date, plus each account's ledger with a date filter.
- [x] Dashboard: balances by account type, this year's income and net income, recent entries, drafts waiting, trial balance check.
- [x] Audit log of every change and who made it, with a viewer for owners (Settings → Audit log).
- [x] Database triggers that enforce the same rules again, even for raw SQL.
- [x] Exact money: `DECIMAL(19,4)` in the database, never JS floating-point numbers.

### Users and access
- [x] Register and sign in: argon2id hashing, database sessions, lockout after 5 failed logins, no user enumeration.
- [x] Registration can be closed (`REGISTRATION_OPEN=false`); command-line password reset.
- [x] Company setup for new users; Members page with owner and member roles.
- [x] Every page and server action re-checks the session and company membership.

### Invoicing
- [x] Customers: create, edit, deactivate.
- [x] Invoices go draft → issued → void, with gapless numbers (INV-0001…) assigned at issue.
- [x] Issuing posts Dr Accounts Receivable / Cr revenue per line / Cr sales tax.
- [x] Per-line tax, totals rounded half up to cents, print/PDF view.
- [x] Invoice list with status filters (incl. unpaid / paid), search, balance column, and outstanding and overdue totals.
- [x] Customer payments (PAY-0001…): apply one payment across several invoices, partial payments; posts Dr bank / Cr Accounts Receivable; void to correct.
- [x] Customer credit: deposits and overpayments stay as credit, to apply to invoices later or refund (RFD-0001…).
- [x] Credit notes (CN-0001…) go draft → issued → void: credit part or all of an invoice, return goods to stock at the cost they left at, or give standalone credit.
- [x] Recurring invoices: weekly, monthly, quarterly or yearly schedules that create draft invoices to review.
- [x] Invoices and credit notes as PDF, emailed over SMTP with the PDF attached and a log of every send.
- [x] Paid / Partially paid status, balance due and payment and credit history on invoices; open balance and credit on customers.
- [x] Dashboard check that Accounts Receivable matches unpaid invoices less customer credit.
- [x] Invoice settings: receivable, sales tax and default deposit accounts.

### Purchases
- [x] Suppliers for every company (no inventory needed), with payment terms, open balance and aging.
- [x] Supplier bills go draft → posted → void, with gapless numbers (BILL-0001…) assigned when posted; posting does Dr expense or asset per line / Dr Taxes Payable (reclaimed tax) / Cr Accounts Payable.
- [x] Stock receipts on Accounts Payable become posted bills automatically, sharing the receipt's journal entry.
- [x] Supplier payments (BP-0001…): pay several bills at once, partial payments, no overpayment; posts Dr Accounts Payable / Cr bank; void to correct.
- [x] Paid / Partially paid / Overdue on bills; dashboard check that Accounts Payable matches unpaid bills.
- [x] Bills settings: payable account and default "pay from" account.

### Reports
- [x] Profit & loss for any date range, with cost of sales, gross profit and an optional comparison period.
- [x] Balance sheet for any date, with earlier years' profit as retained earnings (computed year-end close).
- [x] Aged receivables for any date (current, 1–30, 31–60, 61–90, 90+ days), reconciled to Accounts Receivable.
- [x] Aged payables for any date, the same buckets, reconciled to Accounts Payable.
- [x] Cash flow statement (indirect method) for any date range, tied to the change in the cash and bank accounts.
- [x] CSV export of every report and list (Export CSV button on each page).

### Banking
- [x] Bank and cash accounts, each linked to one ledger account.
- [x] Bank statement import from CSV: column mapping remembered per account, preview, duplicates skipped.
- [x] Statement rows matched to entries in the books, with suggestions; missing fees and interest posted on the spot; customer and supplier payments recorded from a row.
- [x] Bank reconciliation by statement: finished only at zero difference, then locked; a report of the items not yet on the statement.

### Multiple currencies
- [x] Foreign currencies switched on per company, with a rate table you type in (Settings → Currencies).
- [x] One currency per customer and supplier: their invoices, credit notes, bills, receipts and payments are in it, booked at the rate on the document.
- [x] Realised exchange gains and losses posted exactly when a document is settled, credit is applied or refunded.
- [x] Bank accounts kept in a foreign currency, imported and reconciled in that currency.
- [x] Month-end revaluation of open receivables, payables and foreign bank balances (REV-0001…), with the next-day undo for receivables and payables.
- [x] The ledger and every report stay in the base currency.

### Optional modules
- [x] Modules switched on per company, at setup or in Settings → Features (owners only).
- [x] Products & Services catalog for every company, with an item picker on invoice lines.

### Inventory (when switched on)
- [x] Multiple locations and a supplier list.
- [x] Perpetual inventory at weighted-average cost.
- [x] Stock receipts (draft, post, void), transfers between locations, adjustments, opening stock and stock counts.
- [x] Invoices block overselling, post cost of goods sold, and show the gross margin.
- [x] The Inventory account is locked to manual journal entries.
- [x] Valuation report for any date, reconciled to the Inventory account; dashboard flag if they differ.

### Not built yet
- [ ] Bank feeds and other import formats (OFX, QIF); CSV import of anything but bank statements.

## Getting started

```bash
cp .env.example .env      # then set passwords
npm install
npm run db:up             # MariaDB and Mailpit in Docker (creates accounting + accounting_test)
npm run db:migrate        # tables + integrity triggers
npm run db:seed           # "My Company", starter chart of accounts, fiscal periods
npm run dev               # http://localhost:3000
```

Open the app and **register**. The first account on a fresh installation becomes owner of the seeded company. If you skipped the seed, you'll be asked to set up a company instead.

Email is optional. `.env.example` points SMTP at Mailpit, which `npm run db:up` starts: it catches every message the app sends and shows it at http://127.0.0.1:8025, so nothing leaves your machine. See [Email and PDF](#email-and-pdf) for a real mail server.

## Scripts

| Script | What it does |
|---|---|
| `npm test` | Vitest against `accounting_test` (rebuilt from migrations on every run) |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run db:generate` | New migration from changes in `src/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations to `DB_NAME` |
| `npm run recurring` | Create the draft invoices that recurring schedules owe, for every company (run it daily from cron; an optional date argument replaces today) |
| `npm run db:seed-demo -- <email>` | About six months of demo activity for that user's company in the dev DB, including a reconciled bank statement and one in progress, and a euro customer, supplier and bank account with a month-end revaluation (inventory must be on) |
| `npm run db:seed-e2e` | Demo user and company in the test DB, for the `web-e2e` dev server on port 3001 (credentials in `scripts/seed-e2e.ts`) |
| `npm run user:reset-password` | Set a user's password from the terminal |
| `npm run db:down` | Stop the database container (data is kept in the `ledger_dbdata` volume) |

## How the ledger stays correct

- **Every entry balances.** Total debits equal total credits, with at least two lines. Each line is a positive debit *or* a positive credit.
- **Posted entries are immutable.** You correct an entry by posting a reversing entry. Drafts can be edited or deleted.
- **Posting needs an open fiscal period**, and only active, postable (non-header) accounts of the same company can be used.
- **Entry numbers are gapless.** They're assigned when an entry is posted, under a per-company row lock.
- **Money is exact.** Amounts are `DECIMAL(19,4)` in the database and strings plus decimal.js in code. JS floats are never used.
- **Two layers of enforcement.** The service layer (`src/lib/ledger`) checks every rule and returns friendly errors. MariaDB triggers and CHECK constraints (`drizzle/0001_ledger_triggers.sql`) enforce the same rules again, even for raw SQL.
- **Concurrency.** Every ledger write locks its company row first. Connections use READ COMMITTED (no gap locks between companies), and `runTx` retries a transaction that InnoDB aborts with a deadlock.
- **Audit log.** Every change is written to `audit_log` in the same transaction.

## Reports

- **Profit & loss** (Reports → Profit & Loss) covers any date range; the default is this year to date.
  - Income, cost of sales (the COGS and inventory adjustment accounts), gross profit, expenses and net profit, grouped under the chart's header accounts.
  - **Compare** adds the previous period: the months just before for whole months, the same dates last year for year to date, otherwise the same number of days just before.
- **Balance sheet** for any date: assets, liabilities and equity. It checks that assets equal liabilities plus equity.
- **Year-end close is computed, not posted.** Fiscal years are calendar years. Nothing is run at year end: the balance sheet shows earlier years' profit as *retained earnings* and this year's as *current year earnings*. Income and expense accounts are never zeroed, so a P&L works for any range.
- **Aged receivables** for any date shows what each customer owed then, by days past due.
  - It is rebuilt from history: an invoice voided later still counts, and payments or credit made, applied or voided later don't.
  - Unused customer credit on that date is a negative **Credit** column, so each customer's total is what they owed net.
  - The total is checked against Accounts Receivable on that date; a manual journal entry to that account shows as a difference.
  - Each customer's page shows their own aging.
- **Aged payables** works the same way for suppliers: rebuilt as of the date, checked against Accounts Payable, and shown per supplier on their page.
- **Cash flow** (Reports → Cash Flow) explains the change in cash over any date range, by the indirect method.
  - **Cash** is every account registered under Banking → Bank Accounts.
  - **Operating:** net profit (the same figure as the P&L), then one line per operating account whose balance changed ("Increase in Accounts Receivable"). **Investing** and **Financing:** one line per account. Amounts in brackets reduce cash.
  - Each asset, liability and equity account has a **cash flow category** (operating, investing or financing), set on the account's page. Defaults: equipment and other fixed assets are investing, loans and equity are financing, the rest operating. Accumulated Depreciation is operating, so depreciation is added back to profit.
  - **It always ties:** the net change equals the change in the cash and bank accounts, and the page shows the check.
  - Lines are classified by account, not by transaction: a gain on selling equipment stays in profit. The total is still exact.
  - **Compare** adds the previous period, as on the P&L.
- **Audit log** (Settings → Audit log, owners only): every change, newest first, filtered by record type, user and date, with links to the record.
- **CSV export:**
  - Every report and list has an **Export CSV** button that downloads what the page shows, with the same filters.
  - The journal export lists every line of every entry.
  - Files open cleanly in Excel. Text that a spreadsheet would run as a formula is prefixed with `'`.
- Reports read posted entries only.

## Invoicing

- **Customers** hold name, email, phone, billing address and tax ID. Inactive customers keep their invoices but can't be invoiced.
- **Drafts** can be saved, edited and deleted freely. They have no number and post nothing.
- **Issuing** assigns the next gapless number (INV-0001, ...) and, in the same transaction, posts **Dr Accounts Receivable / Cr revenue (per line account) / Cr Taxes Payable**, dated on the issue date. The issue date must be in an open fiscal period. If posting fails, nothing is issued and no number is used.
- **Issued invoices are frozen** (service layer and triggers in `drizzle/0004_invoice_triggers.sql`). To cancel one, **void** it: a reversing entry is posted and the invoice stays on file, marked void, with its number. Its journal entry can't be reversed directly.
- **Amounts:** line = qty x unit price, tax = line x rate %, each rounded half up to cents. Totals add up the rounded lines, so the posted entry always balances.
- **Stored invoices:** the Invoices page lists everything with status filters (draft, issued, unpaid, paid, overdue, void), search by number, customer or reference, and outstanding and overdue totals. Each invoice has a printable view and a PDF download.
- **Settings:** choose the receivable (asset) and sales tax (liability) accounts. New companies default to 1100 and 2100.
- **Settings:** also the default deposit account for payments (1020 Bank Account for new companies).

## Customer payments

- **Recording** a payment (Payments → Record payment, or from an invoice or customer page) picks the customer, date, deposit account (cash or bank), method and reference, then applies amounts to their open invoices. It gets the next gapless number (PAY-0001, ...) and posts **Dr deposit account / Cr Accounts Receivable** at once, in an open period.
- **Amount received.** By default it is the sum applied to invoices. Enter more and the rest is kept as **customer credit**; enter an amount with nothing applied to record a deposit. Partial payments are fine; applying more than an invoice's balance is refused.
- **Derived status.** Invoices are never modified: the amount settled is the sum of posted payments and issued credit notes applied to them, so an invoice shows **Paid**, **Partially paid** or **Overdue** (balance owing past the due date). Outstanding and overdue totals are balances actually owed.
- **Corrections.** Payments can't be edited or deleted. **Voiding** posts a reversing entry and the invoices are owed again; a payment with refunds can't be voided until its refunds are. An invoice with payments can't be voided until its payments are.
- **Reconciliation.** Accounts Receivable stays a normal account (manual entries allowed); the dashboard compares its balance with unpaid invoices less unused credit and flags a difference.
- Database triggers (`drizzle/0008_payment_triggers.sql`, `drizzle/0013_credit_triggers.sql`) enforce the same rules, even for raw SQL.

## Customer credit and refunds

- **Where credit comes from:** the part of a payment not applied to invoices (deposits, overpayments), and the part of an issued credit note not used on its invoice.
- **It stays in Accounts Receivable.** A customer with credit simply has a credit balance there; there is no separate deposits account.
- **Applying credit** (Apply credit on the payment, credit note, invoice or customer page) chooses a date and amounts for the customer's open invoices.
  - It posts **nothing**: the credit and the invoice are both in Accounts Receivable. It records which invoices were settled, and from when.
  - The date must be on or after both the credit's date and the invoice's, in an open period.
- **Refunds** (Refund on the payment or credit note) pay unused credit back: gapless number (RFD-0001, ...), **Dr Accounts Receivable / Cr cash or bank**, never more than what is unused. Void to correct.
- A source's unused credit = its amount − what was applied − posted refunds.

## Credit notes

- **A credit note is the opposite of an invoice.** Drafts post nothing. **Issuing** assigns the next gapless number (CN-0001, ...) and posts **Dr revenue (per line account) / Dr Taxes Payable / Cr Accounts Receivable** in an open period. Issued credit notes are frozen; **void** to cancel.
- **From an invoice** (Credit note on an issued invoice): the invoice's lines are copied; keep what you are crediting.
  - The credit notes on one invoice can't add up to more than its total, and can't be dated before it.
  - On issue the credit note settles the invoice's balance. If the invoice was already paid, the rest becomes customer credit.
  - An invoice with issued credit notes can't be voided.
- **Returns** (inventory on): tick **Return** on a stocked line and choose where the goods go.
  - Only what was sold on that invoice, less what was already returned.
  - They come back at the cost they left at (the invoice's cost × quantity returned / quantity sold), posted as **Dr Inventory / Cr Cost of goods sold** in the same entry.
- **Standalone** credit notes (no invoice) become customer credit in full.
- **Voiding** posts the reversal and the invoices it settled are owed again. It is refused while the credit note has refunds, or if returned goods have moved since.
- Database triggers (`drizzle/0013_credit_triggers.sql`) enforce the same rules, even for raw SQL.

## Recurring invoices

- **A schedule** (Sales → Recurring Invoices) has a customer, lines, a start date, how often (every N weeks, months, quarters or years), an optional end date and payment terms.
- **Dates are counted from the start**, so monthly from 31 January gives 28 February, then 31 March.
- **Creating due invoices** makes one **draft** per date up to today, at most 24 per schedule at a time, and never the same date twice. You review and issue each draft; nothing is posted before that.
  - From the **Create due invoices** button (the dashboard shows when schedules are due), or `npm run recurring` from cron for every company.
  - A schedule that can't run (inactive customer or account) is reported and stays due; the others still run.
- **Pause** stops a schedule; resuming skips the dates missed meanwhile. A schedule finishes after its end date.
- Start date and frequency are fixed once a schedule has created invoices; everything else can be edited and applies from the next run. A schedule that created invoices can't be deleted.

## Email and PDF

- **Download PDF** on an invoice or credit note gives the document as a PDF (`/invoices/<id>/pdf`); access is checked like any page.
- **Email** on an issued invoice or credit note sends it with the PDF attached: up to 5 addresses (the customer's email by default), a subject and a message you can edit. Replies go to the user who sent it.
- **Every attempt is logged** on the document (sent or failed, with the error) and in the audit log.
- **Setup** in `.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (`true` for port 465), `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` (for example `"Acme Billing <billing@acme.example>"`). Without `SMTP_HOST` and `MAIL_FROM` the Email button explains that email isn't set up.

## Purchases

- **Suppliers** hold contact details and payment terms (days, default 30). They are available to every company; inventory isn't needed.
- **Bills** record what a supplier charges. Drafts can be edited and deleted and post nothing. **Posting** assigns the next gapless number (BILL-0001, ...) and posts **Dr each line's account / Dr Taxes Payable (the tax) / Cr Accounts Payable**, dated on the bill date in an open period.
  - Tax on bills is **reclaimed**: it is debited to the sales tax account, so Taxes Payable shows the net owed.
  - Line accounts are active, postable expense, asset or liability accounts. Control accounts (stock comes through receipts), income, equity, Accounts Payable, Accounts Receivable and the tax account are refused.
  - The supplier's own invoice number is stored as the reference; the same reference twice for one supplier is refused.
  - The due date defaults to the bill date plus the supplier's terms.
- **Receipts become bills.** A stock receipt posted on Accounts Payable gets a posted bill in the same transaction, sharing its journal entry (nothing posts twice). Voiding the receipt voids the bill; that is refused while the bill has payments, and the bill can't be voided on its own.
- **Posted bills are frozen.** Void one to cancel it (a reversing entry is posted); a bill with payments can't be voided until its payments are.
- **Supplier payments** (Purchases → Supplier payments) pick the supplier, date, account paid from (cash or bank), method and reference, then apply amounts to open bills. Each gets a gapless number (BP-0001, ...) and posts **Dr Accounts Payable / Cr paid-from account** at once. Fully applied, partial payments fine, no overpayment. Void to correct.
- **Derived status.** Bills are never modified by payments; Paid, Partially paid and Overdue come from posted payments.
- **Reconciliation.** Accounts Payable stays a normal account; the dashboard compares its balance with unpaid bills.
- **Settings** (Bills → Settings): the payable account and the default "pay from" account. The payable account can't change while bills are unpaid.
- Database triggers (`drizzle/0011_purchasing_triggers.sql`) enforce the same rules, even for raw SQL.

## Banking

Banking checks the books against the bank. Nothing here changes the ledger by itself: reconciling posts nothing, and imported statement rows are the bank's side of the story, never ledger data.

- **Bank accounts** (Banking → Bank Accounts) are cash and bank accounts, each linked to one ledger account: an active, postable asset that is not Accounts Receivable or a control account. New companies get 1010 Cash on Hand and 1020 Bank Account. The ledger account can't be changed; an account with history is deactivated, not removed.
- **Import a statement** (Import statement on a bank account): choose the CSV from your online banking, say which column is which, check the preview, import.
  - Comma, semicolon or tab separated; dates as DD/MM/YYYY, MM/DD/YYYY, YYYY-MM-DD or DD MMM YYYY; one signed amount column or separate money in / money out columns; decimal point or comma. Currency symbols, thousands separators, bracketed negatives and CR / DR are read.
  - The mapping is remembered for the account.
  - **Duplicates are skipped:** a row with the same date, amount, description and reference as one already imported is left out, so overlapping files are fine. Two identical rows in one file both import.
  - One row that can't be read stops the whole import. Up to 1 MB and 5,000 rows per file.
- **Match the rows.** Each row is matched to one entry in the books of the same amount and direction on that account.
  - **Suggestions:** an unmatched entry of the same amount dated from 7 days before to 3 days after the row. If several fit, the one whose number or reference the bank quotes wins; otherwise you choose. Accept them one by one or all at once; nothing is matched silently.
  - **Not in the books yet?** *Add it to the books* posts a one-line entry on the row's date (Dr the account you pick / Cr bank for money out, the other way round for money in): bank fees, interest, drawings, or a transfer to another bank account. *Receive payment* and *Pay supplier* open the normal payment forms with the date, amount and account filled in, and match the row when you save, so receivables and payables only ever move through payments.
  - A row can be **ignored** (the bank listed it twice, for example).
  - One row matches one entry. A single deposit covering several payments is reconciled by ticking those entries by hand.
- **Reconcile** (Reconcile on a bank account), one statement at a time.
  - Enter the statement's end date and closing balance. The opening balance is the last reconciliation's closing balance (zero the first time); it isn't typed.
  - Tick every entry the statement shows. *Tick matched to the statement* ticks the entries matched to imported rows; it also works with no import at all, ticking by hand.
  - **Finish** is allowed only when opening balance + ticked money in − ticked money out equals the closing balance, to the cent. After that the reconciliation and its ticks are locked. An entry is cleared once, ever.
  - Only the **latest** reconciliation of an account can be reopened, by an owner. One in progress can be discarded.
  - **Voids:** a voided payment's reversing entry is its own line. If the original never cleared, the two cancel and are ticked together; if it already cleared, the reversal stays outstanding until the bank shows it.
- **Reconciliation report** (a finished reconciliation, also as CSV): statement balance + deposits not yet on the statement − payments not yet on it = the balance in the books on that date. It is rebuilt as of the statement, so later reconciliations don't change an old report.
- Journal entries show **Reconciled** on cleared bank lines, and the dashboard says when statement rows are waiting for review.
- Database triggers (`drizzle/0015_banking_triggers.sql`) enforce the same rules, even for raw SQL.

## Multiple currencies

A company keeps its books in one **base currency**. It can also invoice, be billed and hold bank accounts in other currencies. Nothing changes for a company that never adds one.

- **The ledger stays in the base currency.** Debits and credits are always base amounts, so the trial balance, P&L, balance sheet and cash flow work as before. A foreign document keeps its own amounts, the **rate it was booked at** and its **base value**; changing the rate table later never changes a posted document.
- **Currencies and rates** (Settings → Currencies): add the currencies you use, then type rates per currency and date. A rate is how many units of the base currency one unit of the foreign currency is worth, with up to 8 decimals. A document proposes the latest rate on or before its date; you can type another on the document.
- **Exchange accounts:** *Exchange Gains and Losses* (4910, realised) and *Unrealised Exchange Gains and Losses* (4920) are created when the first currency is added, or pick your own on the same page.
- **Customers and suppliers** each have one currency, chosen when they are created. It can't change once they have documents; create a second customer or supplier for another currency.
- **Invoices, credit notes and bills** are in that currency, with the same rounding as always. Posting converts each revenue or expense account and the tax at the document's rate; a cent of rounding goes to the largest line, so the entry balances and the receivable or payable equals the base total exactly.
  - A draft with no rate takes the rate table's when it is issued (this is how recurring drafts work).
  - A credit note for an invoice uses that invoice's rate, so crediting an invoice makes no exchange difference.
  - Catalog prices and the cost of goods sold stay in the base currency.
- **Payments** go into (or out of) an account in the document's currency or in the base currency.
  - Same currency: confirm the rate. Base-currency account: type the base amount that actually moved; the rate follows from it.
  - The difference between what the money was worth and what the invoices or bills were booked at is the **realised exchange gain or loss**, posted in the payment's entry. Part payments take their share of the booked value and the last one takes what is left, so Accounts Receivable and Payable return to zero exactly.
  - Unapplied customer credit stays in Accounts Receivable at the payment's own rate. Applying it later to an invoice booked at another rate posts only that difference; a refund posts the difference to the refund's rate.
  - Voids are mirror reversals and never create an exchange difference.
- **Stock receipts** from a foreign supplier have unit costs in their currency and are valued in base at the receipt's rate. They always go on Accounts Payable (they become a bill) and are paid with a supplier payment.
- **Foreign bank accounts** (Banking → Add bank account → Currency): the ledger account must have no entries yet. Statements, matching and reconciliation are in the account's currency; every line on the account keeps the foreign amount next to its base value.
  - *Add it to the books* on a statement row converts at the rate table's rate on the row's date.
  - In a journal entry, a line on a foreign account has an extra *Amount in EUR* field. A transfer between currencies is one entry with both amounts.
- **Revaluation** (Accounting → Revaluation → New), usually at month end: per currency it shows the foreign balance, the rate, the value in the books and the adjustment.
  - Open receivables and payables are adjusted against the unrealised account on the date and **undone the next day**, so documents keep their booked rates and settlement gains stay exact.
  - Foreign bank accounts are adjusted and not undone: the balance keeps its new value.
  - Both dates need an open period. A revaluation is dated after the last one, and only the latest can be voided.
- **Reports:** company-wide reports are in the base currency. Aged receivables and payables count foreign documents at their booked value, show the foreign balance beside it and show a revaluation as its own line on the day it applies; a customer's or supplier's own page is in their currency. CSV exports gain currency, rate and base amount columns.
- **Limits:** every currency is rounded to 2 decimals. A payment's account is in the document's currency or the base currency, not a third one. A base-currency customer can't pay straight into a foreign account (record the receipt, then a transfer). Manual journal entries can't post foreign amounts to Accounts Receivable or Payable. Rates are typed in, never downloaded.
- Database triggers (`drizzle/0017_currency_triggers.sql`) enforce the same rules, even for raw SQL.

## Products, services and inventory (optional)

- **Modules.** Each company turns on only what it needs in **Settings → Features** (owners only), or at setup ("This business buys and sells physical stock"). With inventory off, none of its screens, fields or rules appear, which suits service firms, consultancies and non-profits.
- **Catalog (everyone).** Products & Services saves items with a default price, tax rate and revenue account. Picking one on an invoice line fills the line in.
- **Inventory (when on).**
  - Items marked "Track stock" are counted per **location**, at **weighted-average cost**.
  - **Documents:**
    - **Stock receipts:** drafts, then posting does Dr Inventory / Cr Payables or cash. A receipt on Payables becomes a bill.
    - **Transfers:** quantity only, no journal entry.
    - **Adjustments:** loss, damage, found stock.
    - **Opening stock:** against equity, or "already in the ledger".
    - **Stock count:** enter counted quantities, and the differences are posted.
  - Each document gets a gapless number (RCV-, TRF-, ADJ-) and needs an open fiscal period.
- **Selling stock.** Invoices pick a ship-from location. Issuing blocks if there isn't enough stock there, and posts **Dr COGS / Cr Inventory** at average cost in the same entry as the sale. Voiding puts the stock back at the cost it left at.
- **Reconciled ledger.**
  - The Inventory account is a control account: manual journal entries can't post to it, and document entries can only be undone by voiding or adjusting the document.
  - The **Inventory valuation** report (any as-of date) compares stock value with the GL balance, and the dashboard flags any difference.
  - Stock moves are an immutable ledger. Database triggers (`drizzle/0006_inventory_triggers.sql`) keep stock caches in step and refuse negative stock.
- **Full guide:** [docs/inventory.md](docs/inventory.md) covers documents, costing with a worked example, reconciliation and enforcement.
- **Simplifications for now:** inventory and COGS accounts are company-wide settings (not per item); a receipt can be voided only while its stock is untouched.

## Users and access

- **Sign-in.** Email and password. Passwords are hashed with argon2id (Node's built-in `crypto.argon2`). Sessions are stored in the database: the HttpOnly cookie holds a random token and only its SHA-256 hash is saved. Sessions last 30 days, are extended when used, and are revoked on sign-out.
- **Brute-force protection.** Login errors never reveal whether an email exists. After 5 failed attempts the account locks for 15 minutes.
- **Companies.** A user sees only the books of a company they belong to (`company_members`, role `owner` or `member`). Owners add people (who must register first) and remove them on the Members page. A company always keeps at least one owner. Anyone without a company can set up their own.
- **Registration** is open by default. Set `REGISTRATION_OPEN=false` in `.env` to close it.
- **Accountability.** The audit log records the user behind every change, and journal entries record who created and who posted them.
- **Where it's enforced.** Every page and server action checks the session against the database, plus membership for ledger data. `src/proxy.ts` only redirects visitors with no cookie to `/login` early.

## Layout

```
src/db/schema.ts          tables
drizzle/                  migrations (0001, 0004, 0006, 0008, 0011, 0013, 0015, 0017 = triggers, hand-written)
src/lib/ledger/           ledger service: accounts, periods, entries, reports, statements (P&L, balance sheet), cash flow, audit log
src/lib/invoicing/        customers, invoices, payments, credit notes, credits (apply, refund), recurring, pdf, email, aging
src/lib/banking/          bank accounts, statement import (mapping, duplicates), matching, quick entry, reconciliation
src/lib/currency/         currencies, rate table, conversion, settlement (realised differences), revaluation
src/lib/mail.ts           SMTP transport (nodemailer)
src/lib/catalog/          products & services
src/lib/inventory/        module switch, locations, suppliers, receipts, adjustments, transfers, reports
src/lib/features.ts       per-company optional modules
src/lib/auth/             users, passwords, sessions, memberships
src/lib/money.ts          exact decimal helpers;  src/lib/csv.ts + exports.ts  CSV reading and export (route: src/app/(app)/export/[report])
docs/                     guides (inventory.md)
src/app/(app)/            signed-in pages;  src/app/(auth)/  login + register
src/app/actions/          server actions (ledger.ts, invoicing.ts, credits.ts, purchasing.ts, banking.ts, currency.ts, inventory.ts, auth.ts; member.ts = asMember)
tests/                    service tests + raw-SQL database guard tests
```
