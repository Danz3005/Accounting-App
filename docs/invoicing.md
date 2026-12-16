# Invoicing and getting paid

Customers, invoices, payments, customer credit, credit notes, customer statements, recurring invoices and email.

**Code:** `src/lib/invoicing`, `src/lib/mail.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

## Invoices

- **Customers** hold name, email, phone, billing address and tax ID. Inactive customers keep their invoices but can't be invoiced. The Customers list is laid out like the invoice list: what customers owe and their unused credit, Active / Inactive chips, search, and each customer's overdue, owed and credit amounts. New customer opens as a pop-up.
- **Drafts** can be saved, edited and deleted freely. They have no number and post nothing.
- **Issuing** assigns the next gapless number (INV-0001, ...) and, in the same transaction, posts **Dr Accounts Receivable / Cr revenue (per line account) / Cr Taxes Payable**, dated on the issue date. The issue date must be in an open fiscal period. If posting fails, nothing is issued and no number is used.
- **Issued invoices are frozen** (service layer and triggers in `drizzle/0004_invoice_triggers.sql`). To cancel one, **void** it: a reversing entry is posted and the invoice stays on file, marked void, with its number. Its journal entry can't be reversed directly.
- **Amounts:** line = qty x unit price, tax = line x rate %, each rounded half up to cents. Totals add up the rounded lines, so the posted entry always balances.
- **Tax:** each line picks a tax code (Settings → Tax codes) or No tax; the code sets the rate. See [Sales tax](tax.md).
- **Stored invoices:** the Invoices page lists everything, 25 per page, with status chips (All, Draft, Sent = issued and still owed, Overdue, Paid; void invoices show under All), an issue-date period (this month, last month, this quarter, this year, all time), search by number, customer or reference, and outstanding and overdue totals. Each row's "..." menu opens the invoice, edits a draft or downloads the PDF; issuing, voiding and payments stay on the invoice page. Export CSV downloads every row matching the filters, not just the page. Each invoice has a printable view and a PDF download.
- **Pop-ups on the list:** "New invoice" and the gear next to the title open the new-invoice form and invoice settings as pop-ups over the list (intercepted routes in `src/app/(app)/invoices/@modal`, dialog in `src/components/route-modal.tsx`). The URL changes; Escape, X, Cancel or Back close them, and clicking the dimmed background does nothing. In the pop-up, **Save draft** returns to the list and **Save & issue** opens the issued invoice. Opened directly (a link, a refresh), `/invoices/new` and `/invoices/settings` are ordinary pages and behave as before. Every other list and form works the same way: see [lists-and-pop-ups.md](lists-and-pop-ups.md).
- **Settings:** choose the receivable (asset) and sales tax (liability) accounts. New companies default to 1100 and 2100.
- **Settings:** also the default deposit account for payments (1020 Bank Account for new companies).

## Customer payments

- **Recording** a payment (Payments → Record payment, or from an invoice or customer page) picks the customer, date, deposit account (cash or bank), method and reference, then applies amounts to their open invoices. It gets the next gapless number (PAY-0001, ...) and posts **Dr deposit account / Cr Accounts Receivable** at once, in an open period.
- **Amount received.** By default it is the sum applied to invoices. Enter more and the rest is kept as **customer credit**; enter an amount with nothing applied to record a deposit. Partial payments are fine; applying more than an invoice's balance is refused.
- **Derived status.** Invoices are never modified: the amount settled is the sum of posted payments and issued credit notes applied to them, so an invoice shows **Paid**, **Partially paid** or **Overdue** (balance owing past the due date). Outstanding and overdue totals are balances actually owed.
- **Corrections.** Payments can't be edited or deleted. **Voiding** posts a reversing entry and the invoices are owed again; a payment with refunds can't be voided until its refunds are. An invoice with payments can't be voided until its payments are.
- **Reconciliation.** Accounts Receivable stays a normal account (manual entries allowed); the dashboard compares its balance with unpaid invoices less unused credit and flags a difference.
- Database triggers (`drizzle/0008_payment_triggers.sql`, `drizzle/0013_credit_triggers.sql`) enforce the same rules, even for raw SQL.

## Customer credit and refunds

- **Where credit comes from:** the part of a payment not applied to invoices (deposits, overpayments), and the part of an issued credit note not used on its invoice.
- **It stays in Accounts Receivable.** A customer with credit simply has a credit balance there; there is no separate deposits account.
- **Applying credit** (Apply credit on the payment, credit note, invoice or customer page) chooses a date and amounts for the customer's open invoices.
  - It posts **nothing**: the credit and the invoice are both in Accounts Receivable. It records which invoices were settled, and from when.
  - The date must be on or after both the credit's date and the invoice's, in an open period.
- **Lists in pairs.** Payments (*Received* / *Made*), Refunds (*Given* / *Received*) and Credit notes (*Customer* / *Supplier*) each show the customer and supplier side as two tabs of one page; each tab keeps its own address (`/payments` and `/supplier-payments`, ...). Payment and refund lists filter by method.
- **Refunds** (Refund on the payment or credit note) pay unused credit back: gapless number (RFD-0001, ...), **Dr Accounts Receivable / Cr cash or bank**, never more than what is unused. Void to correct.
- A source's unused credit = its amount − what was applied − posted refunds.

## Credit notes

- **A credit note is the opposite of an invoice.** Drafts post nothing. **Issuing** assigns the next gapless number (CN-0001, ...) and posts **Dr revenue (per line account) / Dr Taxes Payable / Cr Accounts Receivable** in an open period. Issued credit notes are frozen; **void** to cancel.
- **From an invoice** (Credit note on an issued invoice): the invoice's lines are copied; keep what you are crediting.
  - The credit notes on one invoice can't add up to more than its total, and can't be dated before it.
  - On issue the credit note settles the invoice's balance. If the invoice was already paid, the rest becomes customer credit.
  - An invoice with issued credit notes can't be voided.
- **Returns** (inventory on): tick **Return** on a stocked line and choose where the goods go.
  - Only what was sold on that invoice, less what was already returned.
  - They come back at the cost they left at (the invoice's cost × quantity returned / quantity sold), posted as **Dr Inventory / Cr Cost of goods sold** in the same entry.
- **Standalone** credit notes (no invoice) become customer credit in full.
- **Voiding** posts the reversal and the invoices it settled are owed again. It is refused while the credit note has refunds, or if returned goods have moved since.
- Database triggers (`drizzle/0013_credit_triggers.sql`) enforce the same rules, even for raw SQL.

## Customer statements

- **A statement of account** (Statement on a customer, or from a customer's row in aged receivables) shows what the customer owes and how it got there, for any period. The default is the first day of this month to today.
- **It starts with the balance brought forward,** then lists every document in the period with a running balance: invoices and refunds paid to the customer add to what is owed (Charges); payments and credit notes take off it (Credits). It ends with the closing balance and what is owed by age on the end date.
- **A void is its own line** on the void date (*Invoice voided*, *Payment voided*…), never a removed line, so a statement for a past period always reads the same.
- **Not on it:** drafts, and credit applied to an invoice (it moves nothing in what the customer owes). A payment kept as credit shows as the payment it is.
- **Currency:** the customer's own. Exchange differences and revaluations are bookkeeping in the base currency and never appear.
- **The closing balance equals aged receivables** for that customer on the end date (invoices owed less unused credit). A negative closing balance means the customer is in credit. The page warns if the two ever differ.
- **Download PDF** to send to the customer (`/customers/<id>/statement/pdf?from=…&to=…`), or **Export CSV**. Access is checked like any page. Statements are not emailed from the app yet.
- A statement is only a view: it posts nothing and stores nothing.

## Recurring invoices

- **A schedule** (**Recurring invoices** in the sidebar) has a customer, lines, a start date, how often (every N weeks, months, quarters or years), an optional end date and payment terms.
- **Dates are counted from the start**, so monthly from 31 January gives 28 February, then 31 March.
- **Creating due invoices** makes one **draft** per date up to today, at most 24 per schedule at a time, and never the same date twice. You review and issue each draft; nothing is posted before that.
  - From the **Create due invoices** button (the dashboard shows when schedules are due), or `npm run recurring` from cron for every company.
  - A schedule that can't run (inactive customer or account) is reported and stays due; the others still run.
- **Pause** stops a schedule; resuming skips the dates missed meanwhile. A schedule finishes after its end date.
- Start date and frequency are fixed once a schedule has created invoices; everything else can be edited and applies from the next run. A schedule that created invoices can't be deleted.

## Email and PDF

- **Download PDF** on an invoice or credit note gives the document as a PDF (`/invoices/<id>/pdf`); access is checked like any page.
- **Email** on an issued invoice or credit note sends it with the PDF attached: up to 5 addresses (the customer's email by default), a subject and a message you can edit. Replies go to the user who sent it.
- **Every attempt is logged** on the document (sent or failed, with the error) and in the audit log.
- **Setup** in `.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE` (`true` for port 465), `SMTP_USER`, `SMTP_PASSWORD` and `MAIL_FROM` (for example `"Acme Billing <billing@acme.example>"`). Without `SMTP_HOST` and `MAIL_FROM` the Email button explains that email isn't set up.
