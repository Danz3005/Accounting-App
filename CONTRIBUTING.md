# Contributing

Welcome. This page gets you from a fresh clone to a change that is ready for review.

- [1. Run the app](#1-run-the-app)
- [2. Where things live](#2-where-things-live)
- [3. How a request flows](#3-how-a-request-flows)
- [4. Rules that must not be broken](#4-rules-that-must-not-be-broken)
- [5. Adding a feature, step by step](#5-adding-a-feature-step-by-step)
- [6. Tests](#6-tests)
- [7. Before you open a pull request](#7-before-you-open-a-pull-request)

## 1. Run the app

```bash
npm run dev
```

That is the whole setup: it creates `.env`, installs packages, starts the database in Docker, applies migrations, starts the app and opens the browser. Register an account and set up a company to get an empty set of books. Details and fixes for common problems are in the [README](README.md#quick-start).

Want data to look at? After setting up a company **with inventory switched on**, run `npm run db:seed-demo -- <your email>` for about six months of realistic activity. Running it again later adds only the parts your company does not have yet. `npm run db:reset` takes you back to an empty database.

## 2. Where things live

```
src/db/schema.ts        every table (Drizzle)
drizzle/                migrations; the *_triggers.sql files are written by hand
src/lib/                the business logic ("service layer"): all rules live here
  ledger/                 accounts, periods, journal entries, statements, cash flow, audit log, runTx
  invoicing/              customers, invoices, payments, credit notes, credit, recurring, PDF, email, aging
  purchasing/             suppliers, bills, supplier payments, aging
  banking/                bank accounts, statement import, matching, quick entry, reconciliation
  currency/               currencies, rate table, conversion, settlement (realised differences), revaluation
  inventory/              optional module: locations, receipts, adjustments, transfers, costing, reports
  catalog/                products & services
  auth/                   users, passwords, sessions, memberships
  money.ts                exact decimal helpers (decimal.js)
  csv.ts, exports.ts      CSV writing and the export route's data
  features.ts             per-company optional modules
  context.ts              ledgerContext() / inventoryContext() for pages
src/app/(app)/          signed-in pages, one folder per route, each with a loading.tsx
src/app/(auth)/         login and register
src/app/actions/        server actions: thin wrappers that check access, then call src/lib
src/components/         shared React components and forms
scripts/                command-line tools behind the npm scripts (dev.mjs is `npm run dev`)
tests/                  Vitest: service tests, plus raw-SQL tests that the triggers hold
docs/                   one guide per area of the app
```

Each area has a guide in [`docs/`](README.md#guides). Read [The ledger](docs/ledger.md) first, then the guide for the area you are changing.

## 3. How a request flows

```
page (src/app/(app)/…)        reads through ledgerContext(): signed-in user + their company
  └─ form → server action (src/app/actions/…)
        └─ asMember(...)      re-checks session and membership, runs as that user
              └─ service function (src/lib/…)
                    └─ runTx(...)        one transaction, company row locked first
                          └─ MariaDB     triggers check the same rules again
```

- **Pages and actions hold no business rules.** They check access and call a function in `src/lib`.
- **Services return friendly errors** (`LedgerError`); the triggers are the safety net for anything that bypasses them.

## 4. Rules that must not be broken

These keep the books correct. A change that weakens one will be sent back.

**Ledger**

- Every ledger write goes through `src/lib/ledger`, inside `runTx`, and locks the company row first (`lockCompany`).
- **Posted entries are immutable.** Corrections are reversing entries. Never add a way to update or delete posted rows. The same holds for issued invoices and credit notes, posted bills, payments, refunds and stock moves: they are cancelled by **voiding**, which posts the reversal.
- **Money is never a JS number.** It is `DECIMAL(19,4)` in the database and a string in code, calculated with decimal.js through `src/lib/money.ts`.
- **Document numbers are gapless** (INV-, PAY-, BILL-, …): assigned from a counter on `companies` in the same transaction that posts.
- **Every row belongs to a company.** Every query filters by `company_id`.

**Two layers**

- Each rule is enforced twice: in the service (clear error message) and in a MariaDB trigger or CHECK constraint (`drizzle/*_triggers.sql`). **When you change a rule, change both**, and add a test for each.

**Access**

- Pages read ledger data only through `ledgerContext()` (or `inventoryContext()` for inventory pages).
- Every server action re-checks the session and membership with `asMember` and runs as that user, so the audit log records who did it.
- Never select `users.password_hash` outside `src/lib/auth`. Login errors stay generic. Don't cache the session.

**Optional modules**

- The app must work fully with every module off. Inventory services call `requireFeature`; inventory pages use `inventoryContext()`.

The complete list, area by area, is in [`CLAUDE.md`](CLAUDE.md). It is written for AI coding assistants but is the most precise statement of the rules for people too.

## 5. Adding a feature, step by step

1. **Schema.** Edit `src/db/schema.ts`, then run `npm run db:generate` to create the migration in `drizzle/`. Read the SQL it wrote.
2. **Database guards.** If the feature has rules, add a hand-written trigger migration: `npx drizzle-kit generate --custom --name=<area>_triggers` creates an empty one to fill in. Separate statements with `--> statement-breakpoint`, as the existing trigger files do.
3. **Apply.** `npm run db:migrate` (or just restart `npm run dev`). Never edit a migration that is already merged; add a new one.
4. **Service.** Write the logic in `src/lib/<area>/`, inside `runTx`. Validate input with zod, throw `LedgerError` for broken rules, write an audit row.
5. **Tests.** Cover the service in `tests/<area>.test.ts` and the triggers with raw SQL (see `tests/db-guards.test.ts`).
6. **Server action.** Add a thin action in `src/app/actions/` wrapped in `asMember`.
7. **Page.** Add the route under `src/app/(app)/`, reading through `ledgerContext()`, with a `loading.tsx` next to it. Forms with controlled fields submit through `submitWithoutReset(action)` (`src/components/action-form.tsx`), not `<form action>`.
8. **Docs.** Update the guide in `docs/`, the checklist in `docs/features.md`, and `CLAUDE.md` if a rule changed.

**Next.js note:** this project is on Next.js 16 with Cache Components, which differs from older versions. Check `node_modules/next/dist/docs/` before relying on what you remember (see `AGENTS.md`).

## 6. Tests

```bash
npm test                          # everything
npx vitest run tests/banking.test.ts   # one file
npm run test:watch                # re-run on save
```

- Tests run against the separate `accounting_test` database, which is dropped and rebuilt from the migrations at the start of every run. Your development data is never touched.
- Each test creates its own company with `freshCompany()` (`tests/helpers.ts`), so tests don't depend on each other.
- The database must be running: `npm run dev` or `npm run db:up`.
- `tests/demo-seed.test.ts` builds the whole demo company (`scripts/demo-data.ts`, the code behind `npm run db:seed-demo`) and checks that everything still reconciles. If your change breaks it, the demo data needs the same change. When you add a feature worth showing, add it there as a new part with its own marker, so companies seeded earlier get it too.

## 7. Before you open a pull request

- [ ] `npm run typecheck`, `npm run lint` and `npm test` all pass. CI (`.github/workflows/ci.yml`) runs the same three and `npm run build` on every pull request, against the same MariaDB as `npm run db:up`.
- [ ] A changed rule is changed in **both** the service and the trigger, with a test for each.
- [ ] No JS numbers for money; every new query filters by `company_id`.
- [ ] New pages use `ledgerContext()` and new actions use `asMember`.
- [ ] The app still works with inventory switched off.
- [ ] The guide in `docs/` matches the new behaviour.
- [ ] `.env` and other secrets are not in the commit.
