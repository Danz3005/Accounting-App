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
- [x] Customer payments (PAY-0001…): apply one payment across several invoices, partial payments, no overpayment; posts Dr bank / Cr Accounts Receivable; void to correct.
- [x] Paid / Partially paid status, balance due and payment history on invoices; open balance on customers.
- [x] Dashboard check that Accounts Receivable matches unpaid invoices.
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
- [x] CSV export of every report and list (Export CSV button on each page).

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
- [ ] Cash flow statement.
- [ ] Credit notes, unapplied payments / customer credit, recurring invoices, emailing invoices.
- [ ] Bank accounts and bank reconciliation.
- [ ] Multiple currencies (base currency only).
- [ ] CSV import.

## Getting started

```bash
cp .env.example .env      # then set passwords
npm install
npm run db:up             # MariaDB in Docker (creates accounting + accounting_test)
npm run db:migrate        # tables + integrity triggers
npm run db:seed           # "My Company", starter chart of accounts, fiscal periods
npm run dev               # http://localhost:3000
```

Open the app and **register**. The first account on a fresh installation becomes owner of the seeded company. If you skipped the seed, you'll be asked to set up a company instead.

## Scripts

| Script | What it does |
|---|---|
| `npm test` | Vitest against `accounting_test` (rebuilt from migrations on every run) |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run db:generate` | New migration from changes in `src/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations to `DB_NAME` |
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
  - It is rebuilt from history: an invoice voided later still counts, and payments made or voided later don't.
  - The total is checked against Accounts Receivable on that date; a manual journal entry to that account shows as a difference.
  - Each customer's page shows their own aging.
- **Aged payables** works the same way for suppliers: rebuilt as of the date, checked against Accounts Payable, and shown per supplier on their page.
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
- **Stored invoices:** the Invoices page lists everything with status filters (draft, issued, unpaid, paid, overdue, void), search by number, customer or reference, and outstanding and overdue totals. Each invoice has a printable view (Print / PDF).
- **Settings:** choose the receivable (asset) and sales tax (liability) accounts. New companies default to 1100 and 2100.
- **Settings:** also the default deposit account for payments (1020 Bank Account for new companies).

## Customer payments

- **Recording** a payment (Payments → Record payment, or from an invoice or customer page) picks the customer, date, deposit account (cash or bank), method and reference, then applies amounts to their open invoices. It gets the next gapless number (PAY-0001, ...) and posts **Dr deposit account / Cr Accounts Receivable** at once, in an open period.
- **Fully applied.** The amount received is the sum applied to invoices. Partial payments are fine; paying more than an invoice's balance is refused, so there is no unapplied cash or customer credit yet.
- **Derived status.** Invoices are never modified: the amount paid is the sum of posted payments applied to them, so an invoice shows **Paid**, **Partially paid** or **Overdue** (balance owing past the due date). Outstanding and overdue totals are balances actually owed.
- **Corrections.** Payments can't be edited or deleted. **Voiding** posts a reversing entry and the invoices are owed again. An invoice with payments can't be voided until its payments are.
- **Reconciliation.** Accounts Receivable stays a normal account (manual entries allowed); the dashboard compares its balance with unpaid invoices and flags a difference.
- Database triggers (`drizzle/0008_payment_triggers.sql`) enforce the same rules, even for raw SQL.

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
drizzle/                  migrations (0001, 0004, 0006, 0008 = triggers, hand-written)
src/lib/ledger/           ledger service: accounts, periods, entries, reports, statements (P&L, balance sheet), audit log
src/lib/invoicing/        customers, invoices (draft/issue/void), payments, aging, invoice settings
src/lib/catalog/          products & services
src/lib/inventory/        module switch, locations, suppliers, receipts, adjustments, transfers, reports
src/lib/features.ts       per-company optional modules
src/lib/auth/             users, passwords, sessions, memberships
src/lib/money.ts          exact decimal helpers;  src/lib/csv.ts + exports.ts  CSV export (route: src/app/(app)/export/[report])
docs/                     guides (inventory.md)
src/app/(app)/            signed-in pages;  src/app/(auth)/  login + register
src/app/actions/          server actions (ledger.ts, invoicing.ts, inventory.ts, auth.ts; member.ts = asMember)
tests/                    service tests + raw-SQL database guard tests
```
