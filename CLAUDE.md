This project is an accounting software with strict double entry ledgering.
Stack that will be used for this software is, node.js, next.js and MariaDB for the database. 

## Ledger rules (do not weaken)
- All ledger writes go through `src/lib/ledger` inside `runTx` (deadlock retry, joins an outer tx when nested) and lock the company row first (`lockCompany`). Connections run at READ COMMITTED.
- Posted journal entries are immutable; corrections are reversing entries. Never add UPDATE/DELETE paths for posted rows.
- Money is `DECIMAL(19,4)`, handled as strings + decimal.js (`src/lib/money.ts`). Never use JS numbers for amounts.
- MariaDB triggers in `drizzle/0001_ledger_triggers.sql` duplicate the core rules; keep them in sync when rules change.
- Every table row belongs to a `company_id`; queries must filter by it.

## Invoicing rules (`src/lib/invoicing`)
- Draft invoices touch no ledger. Issuing (inside `runTx`, company row locked) assigns the gapless `companies.next_invoice_number` and posts Dr receivable / Cr revenue per account / Cr sales tax in the same transaction.
- Issued invoices are immutable; cancel by voiding (`voidInvoice` posts the reversal). Invoices are never deleted once issued, and an invoice's journal entry can only be reversed through `voidInvoice`.
- Line amount = qty x price, tax = amount x rate, each rounded half up to cents (`calc.ts`, shared with the browser form). Totals are sums of rounded lines.
- Triggers in `drizzle/0004_invoice_triggers.sql` duplicate these rules.

## Customer payments (`src/lib/invoicing/payments.ts`)
- Recording a payment (inside `runTx`, company row locked, invoices locked `FOR UPDATE`) assigns the gapless `companies.next_payment_number` and posts Dr deposit account / Cr receivable at once. The deposit account is a non-control asset and never the receivable account.
- A payment must be fully applied: allocations sum exactly to the amount, each to an issued invoice of the same customer dated on/after its issue date, never beyond its balance (no overpayment, no unapplied cash). Partial payment of an invoice is fine.
- Invoices are never updated for payments: amount paid = sum of allocations of posted payments (`invoicePaidSql`); Paid / Partially paid is derived. Payments and allocations are immutable; correct by `voidPayment` (posts the reversal; `reverseEntry` refuses payment entries otherwise).
- An invoice with posted payments can't be voided; void the payments first. AR stays a normal account; the dashboard compares its balance to unpaid invoices (`receivablesCheck`).
- Triggers in `drizzle/0008_payment_triggers.sql` duplicate these rules.

## Purchasing rules (`src/lib/purchasing`)
- Suppliers are for every company (no `requireFeature`). Bills mirror invoices: drafts touch no ledger; posting (inside `runTx`, company row locked) assigns the gapless `companies.next_bill_number` and posts Dr line accounts / Dr sales tax account (tax is reclaimed) / Cr `companies.payable_account_id`. Same rounding as `calc.ts`.
- Bill line accounts: active, postable, not control, income, equity, AP, AR or the tax account. A supplier reference is unique per supplier among non-void bills.
- A stock receipt posted on the AP account gets a posted bill in the same transaction (`createBillForReceipt`), sharing its journal entry and with no bill lines. Voiding the receipt voids the bill (refused while it has payments); `voidBill` refuses receipt bills.
- Posted bills are immutable; void posts the reversal. A bill with posted payments can't be voided. Paid status is derived (`billPaidSql`), bills are never updated for payments.
- Supplier payments mirror customer payments: gapless `next_supplier_payment_number`, Dr AP / Cr a non-control asset (not AR), fully applied to posted bills of the same supplier, never beyond balance; void via `voidSupplierPayment`. `reverseEntry` refuses bill and supplier payment entries.
- AP stays a normal account; `payablesCheck` and aged payables (`aging.ts`, rebuilt as of a date) reconcile to it. The AP account can't change while bills are unpaid.
- Triggers in `drizzle/0011_purchasing_triggers.sql` duplicate these rules.

## Reports (`src/lib/ledger/statements.ts`, `src/lib/invoicing/aging.ts`, `src/lib/purchasing/aging.ts`, `src/lib/exports.ts`)
- Reports read posted entries only. The year-end close is computed, never posted: fiscal years are calendar years, and the balance sheet shows earlier years' profit (retained earnings) and this year's (current year earnings) as computed equity lines. Don't add closing entries.
- Aged receivables and payables are rebuilt as of a date (later voids and payments don't count) and must reconcile to the AR / AP balance on that date.
- CSV goes through `toCsv` (`src/lib/csv.ts`), which neutralises formula-like text. Export routes check access like pages (`ledgerContext()`; audit log owners only; inventory exports 404 when the module is off).

## Optional modules and inventory (`src/lib/features.ts`, `src/lib/inventory`, `src/lib/catalog`)
- Modules are per company: a `company_features` row means on. The app must work fully with every module off (service firms, non-profits...). Inventory pages use `inventoryContext()` (404 when off); services call `requireFeature`. The product & service catalog (`items`) is for everyone; `track_stock` items need inventory.
- Perpetual, weighted-average inventory. Stock value and quantity are per item (company-wide); quantity is also kept per location. Out = value x qty / on hand, rounded half up to cents; the last unit takes the remaining value. Transfers move quantity only and post nothing.
- Every stock change is an immutable `stock_moves` row inserted in the same transaction as its journal entry. Trigger `stock_moves_bi` is the only writer of the `items` / `item_stock` caches and refuses negative stock. Never update caches directly.
- The inventory account is a control account (`accounts.is_control`): manual entries can't use it; only documents pass `allowControl`. A document's entry (invoice, receipt, adjustment) is reversed only through that document (`reverseEntry` refuses otherwise; void receipts only while their stock is untouched).
- Issuing an invoice with stocked lines checks stock at its ship-from location (blocks oversell) and adds Dr COGS / Cr Inventory to the same entry. Stock documents (incl. transfers) need an open period. RCV/ADJ/TRF numbers are gapless on `companies`.
- The valuation report must always reconcile to the inventory GL balance. Triggers in `drizzle/0006_inventory_triggers.sql` duplicate these rules.
- `docs/inventory.md` explains the module in full; update it when inventory behaviour changes.

## Auth rules
- Every page reads ledger data through `ledgerContext()` (session + membership). Every server action re-checks the session and membership (`asMember` in `src/app/actions/member.ts`) and runs inside `runAs(actor)`, so audit rows and journal entries record the user.
- Never select `users.password_hash` outside `src/lib/auth`. Login errors stay generic (no user enumeration).
- Don't cache the session (`use cache: private`): revoked sessions must stop working immediately.

## Commands
- `npm test` (Vitest, uses the `accounting_test` DB), `npm run typecheck`, `npm run lint`, `npm run build`
- `npm run db:up | db:migrate | db:seed | db:generate`. `npm run db:seed-e2e` seeds a demo user and company into the test DB for the web-e2e server (port 3001). The DB runs in Docker (`docker-compose.yml`, project name `ledger`).
- Next.js 16 with Cache Components: pages read the DB via `ledgerContext()` (calls `connection()`), and each route folder has a `loading.tsx` Suspense boundary.
- Forms with controlled fields submit through `submitWithoutReset(action)` (`src/components/action-form.tsx`), not `<form action>`, so React's post-action reset doesn't blank their selects.
