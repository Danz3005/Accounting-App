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
- Issued invoices are immutable; cancel by voiding (`voidInvoice` posts the reversal), or credit part of one with a credit note. Invoices are never deleted once issued, and an invoice's journal entry can only be reversed through `voidInvoice`.
- Line amount = qty x price, tax = amount x rate, each rounded half up to cents (`calc.ts`, shared with the browser form). Totals are sums of rounded lines.
- Triggers in `drizzle/0004_invoice_triggers.sql` duplicate these rules.

## Customer payments and credit (`src/lib/invoicing/payments.ts`, `credits.ts`, `settled.ts`)
- Recording a payment (inside `runTx`, company row locked, invoices locked `FOR UPDATE`) assigns the gapless `companies.next_payment_number` and posts Dr deposit account / Cr receivable at once. The deposit account is a non-control asset and never the receivable account.
- Allocations go to issued invoices of the same customer, never beyond an invoice's balance, and may add up to less than the amount (even zero): the rest is customer credit. Credit stays in AR; there is no deposits account.
- A credit source is a posted payment or an issued credit note; unused = amount - allocations - posted refunds (`paymentUnusedSql`, `creditNoteUnusedSql`). `applyCredit` inserts allocation rows and posts nothing for a base-currency customer (for a foreign one only the exchange difference, see Currencies); `applied_date` is on/after both the source date and the invoice date, in an open period.
- Refunds (`recordRefund`, gapless `next_refund_number`) pay unused credit back from one source: Dr AR / Cr a non-control asset (not AR), never above the unused credit; void via `voidRefund`. `reverseEntry` refuses refund entries.
- Invoices are never updated for payments: amount settled = payment allocations of posted payments + credit note allocations of issued credit notes (`invoiceSettledSql`); Paid / Partially paid is derived. Payments, allocations and refunds are immutable; correct by `voidPayment` (posts the reversal; `reverseEntry` refuses payment entries otherwise). A payment with posted refunds can't be voided.
- An invoice with posted payments can't be voided; void the payments first. AR stays a normal account; the dashboard compares its balance to unpaid invoices less unused credit (`receivablesCheck`), and aged receivables shows the credit as of the date.
- Triggers in `drizzle/0008_payment_triggers.sql` and `drizzle/0013_credit_triggers.sql` duplicate these rules.

## Credit notes (`src/lib/invoicing/credit-notes.ts`)
- Credit notes mirror invoices: drafts touch no ledger; issuing (inside `runTx`, company row locked) assigns the gapless `companies.next_credit_note_number` and posts Dr revenue per account / Dr sales tax / Cr receivable. Same rounding as `calc.ts`. Issued credit notes are immutable; void posts the reversal.
- A credit note may link to an issued invoice of the same customer, dated on/after it; the issued credit notes on one invoice never exceed its total. On issue it is allocated to that invoice up to its balance; the rest is customer credit.
- Lines ticked `return_to_stock` need inventory on and the linked invoice: the item was sold on it, quantity <= sold - already returned, value = the invoice's sale cost x qty returned / qty sold (`costOut`, last unit takes the rest). They add `return` stock moves and Dr Inventory / Cr COGS to the same entry.
- `voidCreditNote` is refused while the credit note has posted refunds, and while its returned stock has moved since (`assertUntouchedSince`); it inserts `return_void` moves. An invoice with an issued credit note can't be voided. `reverseEntry` refuses credit note entries.
- Triggers in `drizzle/0013_credit_triggers.sql` duplicate these rules.

## Recurring invoices and email (`src/lib/invoicing/recurring.ts`, `email.ts`, `pdf.ts`, `src/lib/mail.ts`)
- Schedules only ever create draft invoices (`createDueInvoices`, one `runTx` per schedule); nothing is issued or posted automatically. Run dates count from the start date (`runDate`), and `invoices_recurring_run_uq` stops a date being created twice.
- `npm run recurring` (`scripts/recurring.ts`) runs every company, for cron. Start date and frequency are fixed once a schedule has run; resuming a paused schedule skips the missed dates.
- Email is sent outside any database transaction and only for issued documents. Every attempt is logged in `document_emails` (sent or failed) with an audit row. Without `SMTP_HOST` and `MAIL_FROM` sending is refused (`mailAvailable`).
- PDF routes (`/invoices/[id]/pdf`, `/credit-notes/[id]/pdf`) check access like pages (`ledgerContext()`). `pdfkit` stays in `serverExternalPackages`.

## Purchasing rules (`src/lib/purchasing`)
- Suppliers are for every company (no `requireFeature`). Bills mirror invoices: drafts touch no ledger; posting (inside `runTx`, company row locked) assigns the gapless `companies.next_bill_number` and posts Dr line accounts / Dr sales tax account (tax is reclaimed) / Cr `companies.payable_account_id`. Same rounding as `calc.ts`.
- Bill line accounts: active, postable, not control, income, equity, AP, AR or the tax account. A supplier reference is unique per supplier among non-void bills.
- A stock receipt posted on the AP account gets a posted bill in the same transaction (`createBillForReceipt`), sharing its journal entry and with no bill lines. Voiding the receipt voids the bill (refused while it has payments); `voidBill` refuses receipt bills.
- Posted bills are immutable; void posts the reversal. A bill with posted payments can't be voided. Paid status is derived (`billPaidSql`), bills are never updated for payments.
- Supplier payments mirror customer payments: gapless `next_supplier_payment_number`, Dr AP / Cr a non-control asset (not AR), fully applied to posted bills of the same supplier, never beyond balance; void via `voidSupplierPayment`. `reverseEntry` refuses bill and supplier payment entries.
- AP stays a normal account; `payablesCheck` and aged payables (`aging.ts`, rebuilt as of a date) reconcile to it. The AP account can't change while bills are unpaid.
- Triggers in `drizzle/0011_purchasing_triggers.sql` duplicate these rules.

## Banking (`src/lib/banking`)
- Banking is for every company (no `requireFeature`). A bank account (`bank_accounts`) is one postable, non-control asset ledger account, never AR; the ledger account is fixed. These accounts are "cash" in the cash flow statement (`cashAccountIds`).
- Cleared and matched state lives outside the ledger (`bank_reconciliation_lines`, `bank_statement_lines.journal_line_id`, each unique per journal line). Never update journal lines for it. Reconciling and importing post nothing.
- Reconciliations (`reconcile.ts`): one open per bank account, dated after the last; opening = the last completed closing balance (0 for the first). `completeReconciliation` only when opening + cleared debits - credits = closing; then locked. Only the latest can be reopened (owners, in the action). Lines: posted, on the bank's ledger account, dated on/before the statement date, cleared once ever.
- `reconciliationReport` is rebuilt as of the statement and must tie: statement balance + outstanding lines = ledger balance on that date.
- Statement rows (`statement.ts`) are the bank's side, never ledger data: immutable except match and `ignored`. Import is all or nothing, re-parsed on the server (`mapping.ts` is shared with the browser preview), deduplicated by `line_hash` + `occurrence`. A match is one posted line on the bank's account with debit - credit = the row's amount; it is locked once a completed reconciliation cleared the line. Matches are suggested, never made silently.
- `postBankItem` (quick entry) is an ordinary `createEntry` matched in the same transaction: never to the bank account itself, AR or AP (those move through payments, which take `statementLine` and call `matchToStatementRow`).
- Banking FKs are `restrict` (cascades skip triggers); children are deleted explicitly. Triggers in `drizzle/0015_banking_triggers.sql` duplicate these rules.

## Currencies (`src/lib/currency`)
- The ledger is always in the base currency (`companies.base_currency`): debits and credits are base amounts and every report reads them. A NULL `currency` anywhere means base. A foreign currency is on once it is in `company_currencies`; there is no module switch, and a single-currency company must see nothing new.
- A rate is base units per 1 foreign unit, `DECIMAL(18,8)`. The rate table (`exchange_rates`, `rateOn` = latest on/before the date) only proposes rates: a posted document keeps its own `exchange_rate` and base value, and nothing ever re-converts it.
- A customer or supplier has one currency, fixed once they have documents. Their documents take it (never typed on the document). Posting converts with `bookDocument` (`posting.ts`): parts rounded half up to cents, the rounding cent goes to the largest part, so the entry balances and AR / AP gets `base_total` exactly. A credit note linked to an invoice is booked at that invoice's rate.
- Every allocation keeps two base values: `base_amount` (what it settles of the invoice's or bill's booked value) and `source_base_amount` (what the payment or credit was worth). The difference is the realised gain or loss, posted in the same entry to `companies.fx_gain_loss_account_id` (`allocateBase`, `exchangeLine` in `settlement.ts`). Shares use `baseShare`: the part that uses up a side takes all the base value left on it. Open balances in base are `invoiceSettledBaseSql`, `paymentUnusedBaseSql`, `creditNoteUnusedBaseSql`, `billPaidBaseSql`.
- A payment's or refund's bank account is in the document's currency (rate typed or from the table) or in the base currency (base amount typed; the rate is implied), never a third currency (`bankSide`).
- `applyCredit` for a foreign customer posts only the exchange difference (AR against the realised account) and stores the entry in `fx_entry_id` on the allocations; voiding the payment or credit note reverses it. `reverseEntry` refuses these entries.
- Journal lines carry `currency` + `foreign_amount` together: always on an account with `accounts.currency` (a foreign bank account), otherwise only on the AR / AP line of a foreign document (`fx: true` in `createEntry`; manual entries can't). A zero foreign amount is a base-only adjustment (revaluation, exchange difference).
- A foreign bank account's currency is set when it is created, on a ledger account without lines. Balances, statement rows, matching and reconciliation use the foreign amount (`ledgerBalanceSql`, `ownDebitSql`, `ownCreditSql`); revaluation lines never appear on a statement (`onStatementSql`).
- Revaluation (`revaluation.ts`, gapless `next_revaluation_number`): one entry adjusting AR / AP against `fx_unrealised_account_id` on the date plus its undo the next day, and one entry for foreign bank accounts that is not undone. Dated after the last one; only the latest can be voided (`voidRevaluation`); `reverseEntry` refuses its entries. `receivablesCheck`, `payablesCheck` and both aging reports add the revaluation that is not yet undone on the date (`openItemsRevaluation`).
- Foreign stock receipts must be on AP; lines keep `base_amount` and stock is valued in base.
- Triggers in `drizzle/0017_currency_triggers.sql` duplicate these rules (and recreate the banking triggers of 0015 to compare in the bank account's currency).

## Sales tax (`src/lib/tax`)
- Tax codes (`tax_codes`, owners only) are per company: `code` unique, `rate` in percent. The rate is fixed once the code has `tax_transactions`; codes are made inactive, never deleted. Posting is unchanged: one tax account (`companies.sales_tax_account_id`), no account per code.
- Lines (invoice, credit note, bill, recurring, and `items` as a default) carry a nullable `tax_code_id` next to their own `tax_rate`. A line with a code takes the code's rate when saved (`applyTaxCodes`); issuing or posting refuses a draft whose rate no longer matches (`assertTaxCodeRates`). Inactive codes are refused on invoices and bills, when saved and again when issued or posted; they are allowed on credit notes and on drafts a schedule creates (which then need an active code before issuing). Picking an item in the form keeps the item's code even if inactive, never a bare rate in its place.
- `tax_transactions` are immutable rows (like `stock_moves`), one per tax code and rate per document, in base currency, inserted in the same transaction as the journal entry and before the document's status update (`recordDocumentTax`). Invoices and bills are positive, credit notes negative. Net + tax of a document's rows = its `base_total` exactly (`convertLines`). A void adds mirror rows on the reversing entry, dated the void date (`reverseDocumentTax`); never update or delete rows.
- Stock receipts and their bills carry no tax and no tax rows.
- The tax report (`report.ts`) reads `tax_transactions` and must tie to the tax account: opening + net tax + other entries = closing (`reconciles`). The tax accounts are every account tax rows name plus the current one. Other entries are the lines on them that are not a document's tax line: no tax row of the same entry names that account.
- Triggers in `drizzle/0019_tax_triggers.sql` duplicate these rules (they run after the other document triggers; don't add `FOLLOWS`). `docs/tax.md` explains the area; update it when tax behaviour changes.

## Reports (`src/lib/ledger/statements.ts`, `src/lib/ledger/cash-flow.ts`, `src/lib/invoicing/aging.ts`, `src/lib/purchasing/aging.ts`, `src/lib/exports.ts`)
- Reports read posted entries only. The year-end close is computed, never posted: fiscal years are calendar years, and the balance sheet shows earlier years' profit (retained earnings) and this year's (current year earnings) as computed equity lines. Don't add closing entries.
- Aged receivables and payables are rebuilt as of a date (later voids, payments and credit applied later don't count; allocations carry `applied_date`) and must reconcile to the AR / AP balance on that date. Receivables are net of unused customer credit. Company-wide they are in base currency at booked values; for one customer or supplier they are in that party's currency.
- The cash flow statement (`src/lib/ledger/cash-flow.ts`) is indirect and classified by account: `accounts.cash_flow_category` (operating / investing / financing) is set exactly for asset, liability and equity accounts (CHECK), null for income and expense. It must always tie to the change in the bank accounts (`reconciles`).
- CSV goes through `toCsv` (`src/lib/csv.ts`), which neutralises formula-like text. Export routes check access like pages (`ledgerContext()`; audit log owners only; inventory exports 404 when the module is off).

## Optional modules and inventory (`src/lib/features.ts`, `src/lib/inventory`, `src/lib/catalog`)
- Modules are per company: a `company_features` row means on. The app must work fully with every module off (service firms, non-profits...). Inventory pages use `inventoryContext()` (404 when off); services call `requireFeature`. The product & service catalog (`items`) is for everyone; `track_stock` items need inventory.
- Perpetual, weighted-average inventory. Stock value and quantity are per item (company-wide); quantity is also kept per location. Out = value x qty / on hand, rounded half up to cents; the last unit takes the remaining value. Transfers move quantity only and post nothing.
- Every stock change is an immutable `stock_moves` row inserted in the same transaction as its journal entry. Trigger `stock_moves_bi` is the only writer of the `items` / `item_stock` caches and refuses negative stock. Never update caches directly.
- The inventory account is a control account (`accounts.is_control`): manual entries can't use it; only documents pass `allowControl`. A document's entry (invoice, credit note, receipt, adjustment) is reversed only through that document (`reverseEntry` refuses otherwise; void receipts only while their stock is untouched).
- Issuing an invoice with stocked lines checks stock at its ship-from location (blocks oversell) and adds Dr COGS / Cr Inventory to the same entry. Stock documents (incl. transfers) need an open period. RCV/ADJ/TRF numbers are gapless on `companies`.
- The valuation report must always reconcile to the inventory GL balance. Triggers in `drizzle/0006_inventory_triggers.sql` duplicate these rules.
- `docs/inventory.md` explains the module in full; update it when inventory behaviour changes.

## Auth rules
- Every page reads ledger data through `ledgerContext()` (session + membership). Every server action re-checks the session and membership (`asMember` in `src/app/actions/member.ts`) and runs inside `runAs(actor)`, so audit rows and journal entries record the user.
- Never select `users.password_hash` outside `src/lib/auth`. Login errors stay generic (no user enumeration).
- Don't cache the session (`use cache: private`): revoked sessions must stop working immediately.

## Commands
- `npm run dev` (`scripts/dev.mjs`) is the one command for development: creates `.env`, installs packages, starts Docker, migrates, starts Next.js and opens the browser. It is plain Node with no `node_modules` imports (it runs before `npm install`) and never deletes data. `npm run dev:next` is only `next dev`.
- The database starts empty: there is no seed. A developer registers and sets up a company in the app. Don't add automatic seeding to `npm run dev`.
- `npm test` (Vitest, uses the `accounting_test` DB), `npm run typecheck` (runs `next typegen` first, so route types in `.next` are never stale), `npm run lint`, `npm run build`
- `npm run db:up | db:down | db:migrate | db:generate | db:reset`. `db:reset` (`scripts/reset-db.ts`, `resetDatabase` in `src/db/reset.ts`) drops and rebuilds the dev DB after a typed confirmation; tests use the same function on the test DB. `npm run db:up` also starts Mailpit (SMTP 127.0.0.1:1025, inbox at http://127.0.0.1:8025) for email in development. `npm run db:seed-demo -- <email>` adds demo activity to an existing user's company; `npm run db:seed-e2e` seeds a demo user and company into the test DB for the web-e2e server (port 3001). The DB runs in Docker (`docker-compose.yml`, project name `ledger`).
- Docs: `README.md` is setup and commands only; each area has a guide in `docs/` (update it when behaviour changes); `CONTRIBUTING.md` is the workflow for contributors.
- Next.js 16 with Cache Components: pages read the DB via `ledgerContext()` (calls `connection()`), and each route folder has a `loading.tsx` Suspense boundary.
- Forms with controlled fields submit through `submitWithoutReset(action)` (`src/components/action-form.tsx`), not `<form action>`, so React's post-action reset doesn't blank their selects.
