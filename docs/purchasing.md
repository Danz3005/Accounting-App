# Purchases

Suppliers, supplier bills, supplier payments, supplier credit notes and supplier credit.

**Code:** `src/lib/purchasing`, triggers in `drizzle/0011_purchasing_triggers.sql` and `drizzle/0021_supplier_credit_triggers.sql`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

- **Suppliers** hold contact details and payment terms (days, default 30). They are available to every company; inventory isn't needed. New supplier opens as a pop-up over the Suppliers list, which shows what you owe each one (see [lists-and-pop-ups.md](lists-and-pop-ups.md)).
- **Bills** record what a supplier charges. Drafts can be edited and deleted and post nothing. **Posting** assigns the next gapless number (BILL-0001, ...) and posts **Dr each line's account / Dr Taxes Payable (the tax) / Cr Accounts Payable**, dated on the bill date in an open period.
  - Tax on bills is **reclaimed**: it is debited to the sales tax account, so Taxes Payable shows the net owed. Each line picks a tax code or No tax; see [Sales tax](tax.md).
  - Line accounts are active, postable expense, asset or liability accounts. Control accounts (stock comes through receipts), income, equity, Accounts Payable, Accounts Receivable and the tax account are refused.
  - The supplier's own invoice number is stored as the reference; the same reference twice for one supplier is refused.
  - The due date defaults to the bill date plus the supplier's terms.
- **Receipts become bills.** A stock receipt posted on Accounts Payable gets a posted bill in the same transaction, sharing its journal entry (nothing posts twice). Voiding the receipt voids the bill; that is refused while the bill has payments, and the bill can't be voided on its own.
- **Posted bills are frozen.** Void one to cancel it (a reversing entry is posted). A bill with payments, credit applied to it or a posted credit note written for it can't be voided until those are.
- **Supplier payments** (**Payments** in the sidebar, *Made* tab) pick the supplier, date, account paid from (cash or bank), method and reference, then apply amounts to open bills. Each gets a gapless number (BP-0001, ...) and posts **Dr Accounts Payable / Cr paid-from account** at once. Void to correct.
  - **Amount paid.** By default it is the sum applied to bills. Enter more and the rest is kept as **supplier credit**; enter an amount with nothing applied to record a prepayment. Partial payments are fine; applying more than a bill's balance is refused.
- **Derived status.** Bills are never modified: the amount settled is the sum of posted payments and posted credit notes applied to them, so a bill shows Paid, Partially paid or Overdue.
- **Reconciliation.** Accounts Payable stays a normal account; the dashboard compares its balance with unpaid bills less unused supplier credit, and aged payables shows the credit as of its date.
- **Settings** (Bills → Settings): the payable account and the default "pay from" account. The payable account can't change while bills are unpaid or supplier credit is unused.
- Database triggers (`drizzle/0011_purchasing_triggers.sql`, `drizzle/0021_supplier_credit_triggers.sql`) enforce the same rules, even for raw SQL.

## Supplier credit notes

- **A supplier credit note is the opposite of a bill**: the supplier's own credit note for a return, a discount or a mistake (**Credit notes** in the sidebar, *Supplier* tab). Drafts post nothing. **Posting** assigns the next gapless number (SCN-0001, ...) and posts **Dr Accounts Payable / Cr each line's account / Cr Taxes Payable (the tax)** in an open period. Posted credit notes are frozen; **void** to cancel.
  - Lines use the same accounts as bill lines, and the supplier's own credit note number is kept as the reference.
  - The tax on it gives reclaimed tax back: it shows as negative purchases on the [tax report](tax.md). A line may use an inactive tax code, so an old bill is credited at the rate it was charged at.
  - A credit note may come from an inactive supplier.
- **From a bill** (Credit note on a posted bill): the bill's lines are copied; keep what the supplier credited.
  - The credit notes on one bill can't add up to more than its total, and can't be dated before it.
  - On posting the credit note settles the bill's balance. If the bill was already paid, the rest becomes supplier credit.
  - A bill from a stock receipt can be credited too (it has no lines to copy).
- **Standalone** credit notes (no bill) become supplier credit in full.
- **Voiding** posts the reversal and the bills it settled are owed again. It is refused while the credit note has refunds.
- **Goods sent back to the supplier** (Inventory module on): tick **Return from stock** on a line, pick the stocked item and choose the **Leaves from** location. Posting takes the goods out of stock in the same entry.
  - The goods leave at the item's **average cost**, like a sale: **Cr Inventory** for that value. What the supplier credits above or below it goes to the **Inventory adjustments** account (a gain or a loss).
  - A returned line has no account to pick and **no tax** (like a stock receipt). Tax the supplier gives back goes on an ordinary line of the same credit note.
  - Posting is refused when the location does not hold enough of an item.
  - **Return to supplier** on a posted stock receipt starts the credit note with the receipt's items listed as returns. A receipt on Accounts Payable links it to the receipt's bill; one paid in cash becomes supplier credit, to get refunded.
  - Voiding puts the goods back at the value they left at, while none of the items has moved since. After that, correct it with a stock adjustment.
  - Lines without the tick change no stock: a credit note for a discount or a price correction only corrects what is owed. See [Inventory](inventory.md#returns-to-suppliers).

## Supplier credit and refunds

- **Where credit comes from:** the part of a supplier payment not applied to bills (prepayments, overpayments), and the part of a posted credit note not used on its bill.
- **It stays in Accounts Payable.** A supplier who owes you simply has a debit balance there; there is no separate prepayments account.
- **Applying credit** (Apply credit on the payment, credit note or supplier page) chooses a date and amounts for the supplier's unpaid bills.
  - It posts **nothing**: the credit and the bill are both in Accounts Payable. It records which bills were settled, and from when.
  - The date must be on or after both the credit's date and the bill's, in an open period.
- **Supplier refunds** (Record refund on the payment or credit note) record money the supplier paid back out of unused credit: gapless number (SRF-0001, ...), **Dr cash or bank / Cr Accounts Payable**, never more than what is unused. Void to correct.
- A source's unused credit = its amount − what was applied − posted refunds.
- A payment or credit note with posted refunds can't be voided until the refunds are.
- **Foreign suppliers:** a credit note on a bill is booked at the bill's rate. Applying credit booked at another rate posts only the exchange difference, and a refund posts the difference to the rate the credit was booked at. See [Currencies](currencies.md).
- **Limits:** supplier credit notes are not emailed or printed as PDF (they are the supplier's documents).
