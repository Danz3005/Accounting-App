# Users and access

Sign-in, sessions, companies and who can see what.

**Code:** `src/lib/auth`, `src/app/actions/member.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

- **Sign-in.** Email and password. Passwords are hashed with argon2id (Node's built-in `crypto.argon2`). Sessions are stored in the database: the HttpOnly cookie holds a random token and only its SHA-256 hash is saved. Sessions last 30 days, are extended when used, and are revoked on sign-out.
- **Brute-force protection.** Login errors never reveal whether an email exists. After 5 failed attempts the account locks for 15 minutes.
- **Companies.** A user sees only the books of a company they belong to (`company_members`). Owners add people (who must register first), change their roles and remove them on the Members page. A company always keeps at least one owner. Anyone without a company can set up their own.
- **Roles.** Each person has one role per company. Everyone can read the books, run reports and export them; the role decides what they may change (see below).
- **Registration** is open by default. Set `REGISTRATION_OPEN=false` in `.env` to close it.
- **Accountability.** The audit log records the user behind every change, and journal entries record who created and who posted them.
- **Where it's enforced.** Every page and server action checks the session against the database, plus membership for ledger data. Server actions also check the role (`asMember(fn, permission)`); pages only hide what a role can't do. `src/proxy.ts` only redirects visitors with no cookie to `/login` early.

## Roles

| | Owner | Accountant | Bookkeeper | Viewer |
|---|:-:|:-:|:-:|:-:|
| Read the books, reports and exports | ✓ | ✓ | ✓ | ✓ |
| Enter and change transactions (`books.write`) | ✓ | ✓ | ✓ | |
| Close and reopen periods, add fiscal years (`periods.manage`) | ✓ | ✓ | | |
| Change tax codes, asset classes, currencies and the exchange difference accounts (`accounting.settings`) | ✓ | ✓ | | |
| Reopen a finished bank reconciliation (`reconciliation.reopen`) | ✓ | ✓ | | |
| See and export the audit log (`audit.view`) | ✓ | ✓ | | |
| Switch modules on and off (`features.manage`) | ✓ | | | |
| Manage people and roles (`members.manage`) | ✓ | | | |

- The table lives in one place, `src/lib/auth/permissions.ts` (`can`, `requirePermission`). The roles are fixed: there are no custom roles and no permissions per person.
- The Bookkeeper role is stored as `member` (the role everyone but owners had before roles were added), so existing members became bookkeepers. **They can no longer close or reopen periods**: an owner makes them Accountant on the Members page if they should.
- `books.write` covers everything a bookkeeper does day to day: customers, suppliers, invoices, bills, credit notes, payments, banking, journal entries, the chart of accounts, stock, recurring schedules, exchange rates, revaluation, opening balances, the fixed asset register, depreciation runs and the tax & zakat estimate.
- A viewer sees the books without the buttons and forms they can't use, with a notice at the top of every page that their access is view-only:
  - lists and documents show no New, Edit, Import, Record payment, Void, Email, Issue, Post, Delete or Match buttons; filters, PDF, Print and Export CSV stay;
  - pages that hold details in a form (a customer, a supplier, a product, an account, the settings pages) show the fields greyed out, with no Save button;
  - pages that only enter or change something (`…/new`, `…/edit`, `…/import`, apply credit, spend and receive money, the stock count) are not linked any more; typed or bookmarked, they lead to a short "You have view-only access" page;
  - a bank account shows its statement rows, and a reconciliation its lines, without the controls to match, ignore, tick or finish.
- The screens only hide; the server is what refuses. A page takes `canWrite` from `ledgerContext()` to hide its buttons, a page that only enters or changes something calls `writeContext()` (or `inventoryWriteContext()`), and `tests/view-only.test.ts` reads every page and fails when a new one forgets.
- Changing a role is written to the audit log and takes effect on that person's next click.

