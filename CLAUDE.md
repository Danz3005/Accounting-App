This project is an accounting software with strict double entry ledgering.
Stack that will be used for this software is, node.js, next.js and MariaDB for the database. 

## Ledger rules (do not weaken)
- All ledger writes go through `src/lib/ledger` inside `runTx` (deadlock retry, joins an outer tx when nested) and lock the company row first (`lockCompany`). Connections run at READ COMMITTED.
- Posted journal entries are immutable; corrections are reversing entries. Never add UPDATE/DELETE paths for posted rows.
- Money is `DECIMAL(19,4)`, handled as strings + decimal.js (`src/lib/money.ts`). Never use JS numbers for amounts.
- MariaDB triggers in `drizzle/0001_ledger_triggers.sql` duplicate the core rules; keep them in sync when rules change.
- Every table row belongs to a `company_id`; queries must filter by it.

## Commands
- `npm test` (Vitest, uses the `accounting_test` DB), `npm run typecheck`, `npm run lint`, `npm run build`
- `npm run db:up | db:migrate | db:seed | db:generate`. The DB runs in Docker (`docker-compose.yml`, project name `ledger`).
- Next.js 16 with Cache Components: pages read the DB via `ledgerContext()` (calls `connection()`), and each route folder has a `loading.tsx` Suspense boundary.
