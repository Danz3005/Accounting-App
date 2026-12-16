# The ledger

The rules every journal entry obeys, and how the app makes sure they are never broken. Everything else (invoices, bills, payments, stock) ends up as entries that follow these rules.

**Code:** `src/lib/ledger`, triggers in `drizzle/0001_ledger_triggers.sql`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

## How the ledger stays correct

- **Every entry balances.** Total debits equal total credits, with at least two lines. Each line is a positive debit *or* a positive credit.
- **Posted entries are immutable.** You correct an entry by posting a reversing entry. Drafts can be edited or deleted.
- **Posting needs an open fiscal period**, and only active, postable (non-header) accounts of the same company can be used.
- **Fiscal periods** are calendar months, added a year at a time (a year that already exists is refused; a year before the books' first year is allowed, for old books or catching up, but the page asks first and the server refuses it unconfirmed). Owners and accountants close and reopen them; each change is audited. Periods never overlap, their dates never change and they are never deleted. Rows that are dated but post nothing on their own (applied credit, stock moves) also need an open period; the triggers in `drizzle/0037_period_triggers.sql` check them.
- **Entry numbers are gapless.** They're assigned when an entry is posted, under a per-company row lock.
- **Money is exact.** Amounts are `DECIMAL(19,4)` in the database and strings plus decimal.js in code. JS floats are never used.
- **Two layers of enforcement.** The service layer (`src/lib/ledger`) checks every rule and returns friendly errors. MariaDB triggers and CHECK constraints (`drizzle/0001_ledger_triggers.sql`) enforce the same rules again, even for raw SQL.
- **Concurrency.** Every ledger write locks its company row first. Connections use READ COMMITTED (no gap locks between companies), and `runTx` retries a transaction that InnoDB aborts with a deadlock.
- **Audit log.** Every change is written to `audit_log` in the same transaction.
