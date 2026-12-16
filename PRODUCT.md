# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Small Malaysian companies, owner-led. Two people share one set of books:

- **The owner**, who is usually not an accountant. They run the day-to-day money work: setting up customers and products, issuing invoices, recording customer payments, and checking where the business stands on the dashboard.
- **The accountant or bookkeeper**, who reviews the books. They post and correct journal entries, check the trial balance and other reports, close periods, and look through the audit log.

The app has two roles, owner and member. Owners also control company-level settings such as which modules are switched on. A user can belong to more than one company.

## Product Purpose

Ledger is a strict double-entry accounting system for a small company. It covers the chart of accounts, journal, invoicing and customer payments, optional perpetual inventory, and the core reports (trial balance, account ledger, profit & loss, balance sheet, inventory valuation).

Success means an owner can run invoicing and payments without accounting training, and the accountant can trust that the books balance, reconcile and carry a full audit trail without having to re-check them.

## Positioning

Not decided yet. The candidates the codebase supports:

- integrity built into the design: immutable posted entries, gapless document numbers, and the same rules enforced again by database triggers;
- a modular core that works fully for service firms and non-profits with every module off;
- possibly self-hosting.

None of these has been confirmed as the claim. Do not write positioning or comparison copy against other products until it is decided.

## Operating Context

- **Shared records between two people.** The owner creates the documents and the accountant reviews and corrects them, so status, who did what, and corrections have to stay readable to both.
- **Document lifecycles:**
  - journal entries go from draft to posted, and are reversed rather than edited;
  - invoices go from draft to issued to void, with derived Paid and Partially paid statuses;
  - payments are posted, and voided to correct them;
  - stock receipts go from draft to posted to void.
- **Numbering:** INV-, PAY-, RCV-, ADJ- and TRF- numbers are gapless per company.
- **Period work:** fiscal years and periods. Nothing posts into a closed period.
- **Outputs:** invoices and reports print, export to PDF through the print view, and export to CSV for Excel.
- **Navigation:** global search (⌘K) across accounts, customers, products, invoices and journal entries, by text or by exact amount.
- **Deployment:** not decided yet. It could be hosted SaaS, self-hosted or internal. Registration can already be switched off (`REGISTRATION_OPEN=false`).

## Capabilities and Constraints

- **Stack (existing):** Next.js 16 (App Router, Cache Components), React 19, Tailwind CSS 4, Drizzle ORM, MariaDB 11.8 in Docker. Ledger, invoicing, inventory and auth rules are in `CLAUDE.md` and must not be weakened by UI work.
- **Money:** amounts are exact `DECIMAL(19,4)` values, rounded half up to cents on documents, and never handled as JS numbers. There is one base currency per company; multi-currency is not built.
- **Immutability is a product rule, not a UI choice.** Posted entries, issued invoices, payments and stock moves cannot be edited or deleted. The UI must offer reverse or void instead, and must never suggest that an edit is possible.
- **Modules:** they are switched on per company. The app must stay complete and coherent with every module off. Inventory screens appear only when inventory is on.
- **Malaysia first.** The current code uses US conventions, which future work should address:
  - `en-US` date formatting;
  - "sales tax" as the tax term;
  - no explicit currency.

  Malaysian conventions are:
  - SST (Sales and Service Tax);
  - MYR (RM);
  - DD/MM dates;
  - possibly Bahasa Malaysia alongside English.

  The tax treatment, the language(s), and any LHDN e-Invoicing (MyInvois) requirement are **open decisions**. Do not claim compliance with any of them.
- **Not built yet:**
  - supplier bills and payables;
  - cash flow statement;
  - aged receivables and payables;
  - credit notes and customer credit;
  - recurring and emailed invoices;
  - bank reconciliation;
  - multi-currency;
  - CSV import.

  Do not present any of these as available.

## Brand Commitments

- **Name:** "Ledger". Page titles follow the pattern "Page · Ledger".
- **Logo and voice:** there is no logo or other brand asset in the repository, and no voice has been confirmed beyond plain, direct product copy.

## Evidence on Hand

- `README.md`: the feature list (built and not built).
- `docs/inventory.md`: the inventory module in full.
- Demo data: `npm run db:seed` for development and `npm run db:seed-e2e` for the e2e server.
- There are no customers, testimonials, pricing, certifications or compliance claims. Do not invent any.

## Product Principles

1. **The books are always right.** No screen offers or implies an action that the ledger rules forbid. Corrections are visible reversals, not silent edits.
2. **Readable by an owner, trusted by an accountant.** Use plain language and clear status for the person doing the work. Keep precise numbers, document references and the audit trail for the person checking it.
3. **Show the state, then the action.** Draft, posted, issued, paid, void, and open or closed period are always obvious before the user acts on a record.
4. **Complete with nothing switched on.** The base product never feels like it is missing modules. Optional features add to it without crowding the core.
5. **Local by default.** Malaysian currency, dates, tax terms and language decisions win over US defaults once they are decided.

## Accessibility & Inclusion

- **Target:** WCAG 2.2 AA.
- **Keyboard:** full keyboard use, including global search, tables and forms.
- **Status:** statuses are never conveyed by colour alone.
- **Tables:** numeric tables are announced correctly by screen readers.
- **Errors:** validation errors (for example an unbalanced entry, overpayment or oversell) are announced and linked to their fields.
