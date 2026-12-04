# Ledger: double-entry accounting

Next.js 16 (App Router, TypeScript), MariaDB 11.8, Drizzle ORM.

## Getting started

```bash
cp .env.example .env      # then set passwords
npm install
npm run db:up             # MariaDB in Docker (creates accounting + accounting_test)
npm run db:migrate        # tables + integrity triggers
npm run db:seed           # "My Company", starter chart of accounts, fiscal periods
npm run dev               # http://localhost:3000
```

If you skip the seed, the app opens a setup page to create your company.

## Scripts

| Script | What it does |
|---|---|
| `npm test` | Vitest against `accounting_test` (rebuilt from migrations on every run) |
| `npm run typecheck` / `npm run lint` | TypeScript and ESLint |
| `npm run db:generate` | New migration from changes in `src/db/schema.ts` |
| `npm run db:migrate` | Apply pending migrations to `DB_NAME` |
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

## Layout

```
src/db/schema.ts          tables
drizzle/                  migrations (0001 = triggers, hand-written)
src/lib/ledger/           ledger service: accounts, periods, entries, reports
src/lib/money.ts          exact decimal helpers
src/app/                  pages + server actions (src/app/actions/ledger.ts)
tests/                    service tests + raw-SQL database guard tests
```
