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

## Auth rules
- Every page reads ledger data through `ledgerContext()` (session + membership). Every server action re-checks the session and membership (`asMember` in `src/app/actions/member.ts`) and runs inside `runAs(actor)`, so audit rows and journal entries record the user.
- Never select `users.password_hash` outside `src/lib/auth`. Login errors stay generic (no user enumeration).
- Don't cache the session (`use cache: private`): revoked sessions must stop working immediately.

## Commands
- `npm test` (Vitest, uses the `accounting_test` DB), `npm run typecheck`, `npm run lint`, `npm run build`
- `npm run db:up | db:migrate | db:seed | db:generate`. `npm run db:seed-e2e` seeds a demo user and company into the test DB for the web-e2e server (port 3001). The DB runs in Docker (`docker-compose.yml`, project name `ledger`).
- Next.js 16 with Cache Components: pages read the DB via `ledgerContext()` (calls `connection()`), and each route folder has a `loading.tsx` Suspense boundary.
