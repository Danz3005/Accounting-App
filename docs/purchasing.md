# Purchases

Suppliers, supplier bills and supplier payments.

**Code:** `src/lib/purchasing`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

- **Suppliers** hold contact details and payment terms (days, default 30). They are available to every company; inventory isn't needed.
- **Bills** record what a supplier charges. Drafts can be edited and deleted and post nothing. **Posting** assigns the next gapless number (BILL-0001, ...) and posts **Dr each line's account / Dr Taxes Payable (the tax) / Cr Accounts Payable**, dated on the bill date in an open period.
  - Tax on bills is **reclaimed**: it is debited to the sales tax account, so Taxes Payable shows the net owed. Each line picks a tax code or No tax; see [Sales tax](tax.md).
  - Line accounts are active, postable expense, asset or liability accounts. Control accounts (stock comes through receipts), income, equity, Accounts Payable, Accounts Receivable and the tax account are refused.
  - The supplier's own invoice number is stored as the reference; the same reference twice for one supplier is refused.
  - The due date defaults to the bill date plus the supplier's terms.
- **Receipts become bills.** A stock receipt posted on Accounts Payable gets a posted bill in the same transaction, sharing its journal entry (nothing posts twice). Voiding the receipt voids the bill; that is refused while the bill has payments, and the bill can't be voided on its own.
- **Posted bills are frozen.** Void one to cancel it (a reversing entry is posted); a bill with payments can't be voided until its payments are.
- **Supplier payments** (Purchases → Supplier payments) pick the supplier, date, account paid from (cash or bank), method and reference, then apply amounts to open bills. Each gets a gapless number (BP-0001, ...) and posts **Dr Accounts Payable / Cr paid-from account** at once. Fully applied, partial payments fine, no overpayment. Void to correct.
- **Derived status.** Bills are never modified by payments; Paid, Partially paid and Overdue come from posted payments.
- **Reconciliation.** Accounts Payable stays a normal account; the dashboard compares its balance with unpaid bills.
- **Settings** (Bills → Settings): the payable account and the default "pay from" account. The payable account can't change while bills are unpaid.
- Database triggers (`drizzle/0011_purchasing_triggers.sql`) enforce the same rules, even for raw SQL.
