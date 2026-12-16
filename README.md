# Ledger: double-entry accounting

[![CI](https://github.com/Danz3005/Accounting-App/actions/workflows/ci.yml/badge.svg)](https://github.com/Danz3005/Accounting-App/actions/workflows/ci.yml)

Accounting software with a strict double-entry ledger: invoicing, purchases, fixed assets, multiple currencies, reports, company documents and optional inventory, all posting to one set of books that always balances.

**Stack:** Next.js 16 (App Router, TypeScript), MariaDB 11.8, Drizzle ORM.

## Quick start

You need two things installed:

- **Node.js 24.7 or newer** ([nodejs.org](https://nodejs.org))
- **Docker**, running ([get Docker](https://docs.docker.com/get-docker/))

Then, in the project folder:

```bash
npm run dev
```

That one command sets everything up, starts the app and opens it in your browser at http://localhost:3000. The first run takes a few minutes while it downloads packages and the database image; after that it starts in seconds.

**In the browser:** under the sign-in form click **Create one**, register an account, then fill in **Set up your company**. You are now the owner of an empty set of books with a starter chart of accounts.

Press `Ctrl+C` to stop the app.

### What `npm run dev` does

Each step is skipped when it is already done, so this is also the command to use every day.

| Step | What happens |
|---|---|
| 1. Check | Makes sure Node and Docker are there, and tells you what to install if not. |
| 2. `.env` | Copies `.env.example` to `.env` and generates the database passwords. |
| 3. Packages | Runs `npm install` when packages are missing or `package-lock.json` changed. |
| 4. Services | Starts MariaDB and Mailpit in Docker and waits until they are ready. |
| 5. Database | Applies new migrations: tables and integrity triggers. |
| 6. Storage | Sets up Garage, the storage for uploaded files (the Documents page): its container, bucket and key, and the `S3_` lines in `.env`. A problem here only warns: the app still starts, without uploads. |
| 7. App | Starts the Next.js dev server and opens the browser. |

**The database starts empty.** No sample company or user is created; you make your own by registering. Whatever you enter is kept between runs, and nothing is ever deleted by `npm run dev`.

Options: `npm run dev -- --no-open` leaves the browser alone, `npm run dev -- --no-storage` skips the storage step, and `PORT=4000 npm run dev` uses another port. If port 3000 is busy, the next free one is used and printed.

### File storage (Garage)

Uploading files (past invoices, receipts and other papers on the **Documents** page) needs S3-compatible storage. In development that is **Garage**, in its own Docker container, and `npm run dev` sets it up for you (step 6): the first run writes Garage's config in `~/garage` (outside the project, so its secret never reaches git), downloads and starts the container, creates the bucket and the app's key, and fills in the `S3_` lines in `.env`. After that the step only checks, in a second.

If the step prints a warning, fix what it says and run `npm run storage:setup`, which does the same on its own and shows every step. A Garage set up by hand with [the manual steps](docs/files.md#setting-up-storage-garage) is found and reused.

Everything else in the app works without Garage; only uploads and downloads fail. Open the app at `http://localhost:3000` (or `3001`), not `127.0.0.1`: the bucket only accepts uploads from those two addresses.

## Commands

### Every day

| Command | What it does |
|---|---|
| `npm run dev` | Set up whatever is missing, start the app, open the browser. |
| `npm test` | Run the tests (Vitest). They use their own database, `accounting_test`, rebuilt on every run, so your data is safe. |
| `npm run typecheck` | Check TypeScript types (regenerates the route types first, so it is right after pulling new pages). |
| `npm run lint` | Run ESLint. |

### Database

| Command | What it does |
|---|---|
| `npm run db:reset` | **Deletes everything** in your development database and rebuilds it empty. Asks you to type the database name first. |
| `npm run db:seed-demo -- <email>` | Fills that user's company with about six months of realistic activity to explore: sales, purchases and stock, credit notes and refunds on both sides, goods returned to a supplier, opening balances brought over from old books, and a euro customer, supplier and bank account with a month-end revaluation. Register and set up a company first; the command turns inventory on for it (the stock and currency screens stay hidden while those features are switched off). Run it again after an update: it adds only what is missing. |
| `npm run db:generate` | Creates a migration from your changes to `src/db/schema.ts`. |
| `npm run db:migrate` | Applies new migrations (`npm run dev` already does this). |
| `npm run db:studio` | Opens Drizzle Studio to browse the development database in your browser (https://local.drizzle.studio). Look, don't edit: changes there skip the app's rules (the triggers still apply). |
| `npm run db:up` / `npm run db:down` | Start / stop the Docker services. Stopping keeps your data. |

### Other

| Command | What it does |
|---|---|
| `npm run dev:next` | Only the Next.js dev server, when the database is already running. |
| `npm run build` / `npm start` | Production build, and serving it. |
| `npm run user:reset-password -- <email>` | Set a user's password from the terminal. |
| `npm run recurring` | Create the draft invoices that recurring schedules owe, for every company. Meant for a daily cron job; an optional date argument replaces today. |
| `npm run storage:setup` | The storage step of `npm run dev` on its own, showing every step: checks and repairs Garage (container, bucket, key, the `S3_` lines in `.env`, CORS). Safe to run again. |
| `npx tsx --env-file=.env scripts/garage-cors.ts` | Let browsers on `localhost:3000` and `localhost:3001` upload to the storage bucket (CORS). Once per bucket, and again after changing its list of addresses. |
| `npm run files:cleanup` | Clear uploads that were started but never confirmed (older than 24 hours, or pass minutes: `-- 60`), for every company. Meant for a nightly cron job. |
| `npm run files:load-test -- --customer <id>` | Load-test file uploads through the running app and storage (`LEDGER_SESSION=<cookie>`; see `docs/files.md`). Development data only. |
| `npm run db:seed-e2e` | Demo user (owner), a second user with view-only access and their company in the **test** database, for the `web-e2e` server on port 3001 (sign-in details in `scripts/seed-e2e.ts`). |

## Troubleshooting

| What you see | What to do |
|---|---|
| "Docker is installed but not running" | Start Docker Desktop (or the Docker service) and run `npm run dev` again. |
| "port is already allocated" | Another program uses port 3306, often a local MySQL. Change `DB_PORT` in `.env` (for example to `3307`) and run `npm run dev` again. |
| "Access denied for user" | The passwords in `.env` are not the ones the database was created with (a new `.env` next to an old database). Put the old `.env` back, or delete the database with `docker compose down -v` and run `npm run dev` again. |
| "There is no .env here, but a database from an earlier checkout already exists" | The same mismatch, caught before anything is created: follow the two choices it prints. |
| The page shows an old error after pulling changes | Stop the app, delete the `.next` folder, run `npm run dev`. |
| You want a clean slate | `npm run db:reset` empties the database but keeps Docker and `.env`. `docker compose down -v` removes the database volume entirely. |
| Tests fail to connect | The database isn't running: `npm run db:up`. |
| `npm start` says "address already in use :::3000" | Another program uses port 3000. Stop it, or serve on another port: `npm start -- -p 3001`. |
| An upload fails with "blocked by CORS policy" | Open the app at `http://localhost:3000` or `:3001` (not `127.0.0.1`), and run `npx tsx --env-file=.env scripts/garage-cors.ts` again. |
| An upload fails with "Failed to fetch" or "The upload to storage failed" | Garage isn't running, or the `S3_` lines in `.env` are wrong. Run `npm run storage:setup`: it starts Garage and corrects `.env`. |
| `npm run files:cleanup` says a file "was not cleared (it stays pending)" | Storage couldn't be reached. Start Garage; the next run clears it. |

## Guides

How each part of the app works, for users and developers.

| Guide | What it covers |
|---|---|
| [Features](docs/features.md) | Everything the app does, and what is not built yet. |
| [The ledger](docs/ledger.md) | The rules every journal entry obeys and how they are enforced. Read this first. |
| [Invoicing and getting paid](docs/invoicing.md) | Customers, invoices, payments, customer credit, credit notes, recurring invoices, email and PDF. |
| [Purchases](docs/purchasing.md) | Suppliers, bills, supplier payments, supplier credit notes and supplier credit. |
| [Multiple currencies](docs/currencies.md) | Foreign customers, suppliers and cash accounts, exchange gains and losses, revaluation. Switched off in the app for now. |
| [Sales tax](docs/tax.md) | Tax codes, tax on documents and the tax report. |
| [Importing lists and documents](docs/imports.md) | Customers, suppliers, products & services, the chart of accounts, invoices, bills, journal entries and opening documents from a CSV file. |
| [Opening balances](docs/opening-balances.md) | Moving from another system: account balances, unpaid invoices and bills, credit and stock. |
| [Reports](docs/reports.md) | Profit & loss (also by month), balance sheet, aged receivables and payables, cash flow, tax report, audit log, CSV export. |
| [Fixed assets](docs/fixed-assets.md) | Asset classes, the register, depreciation runs and the fixed asset schedule. |
| [Tax & zakat estimate](docs/tax-estimate.md) | A calculator on the year's profit for a sole proprietor in Malaysia. |
| [Inventory](docs/inventory.md) | The optional stock module: documents, costing, reconciliation. Switched off in the app for now. |
| [Users and access](docs/users-and-access.md) | Sign-in, sessions, companies, roles. |
| [File storage](docs/files.md) | The Documents page for past invoices and receipts, the JSON API, upload flow, rules, and setting up Garage. |

## Contributing

[CONTRIBUTING.md](CONTRIBUTING.md) has the project layout, the rules that must not be broken, how to add a feature step by step, and the checklist before you open a pull request.
