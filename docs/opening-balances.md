# Opening balances

Bringing a company's books over from another system: account balances, unpaid invoices and bills, unused credit and stock.

**Code:** `src/lib/opening`, triggers in `drizzle/0023_opening_triggers.sql`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

Everything is entered under **Settings → Opening balances**, in any order. Each part posts against one equity account, the **opening balance account** (3990 Opening Balance Equity for new companies; an older company picks an equity account or has one added on the page). The old books balanced, so once everything is in, that account is back to zero. The page shows its balance: anything left over is what still has to be entered.

- **Date.** Date everything on the day the books start here (or the day before). The date must be in an open period, so create the fiscal year first if needed. The forms propose the date already in use, else the first day of the earliest open period.
- **1. Account balances** (`/settings/opening-balances/accounts`): the old system's closing trial balance, typed as one debit or credit per account. It is posted as one journal entry ("Opening balances", reference `OPENING`); whatever the typed balances don't balance by goes to the opening balance account.
  - **Accounts Receivable, Accounts Payable and Inventory (while the inventory module is on) are not typed here.** They are built from the documents below, so that the customer, supplier and stock records agree with the ledger from the first day.
  - A bank account kept in a foreign currency needs its balance in that currency too.
  - Moving in the middle of a year: type the income and expense balances for the year so far as well. Earlier years' profit goes to an equity account such as Retained Earnings.
  - **From a file:** *Fill in from a CSV file* reads the old system's trial balance: a `Code` column with the account codes used here, and `Debit` and `Credit` columns or one `Balance` column (debit balances positive). It only fills in the boxes: codes that are not in the chart of accounts are listed and left out, as are Accounts Receivable, Accounts Payable and stock. Check the result, then post as usual. To bring the old system's accounts in first, [import the chart of accounts](imports.md#the-chart-of-accounts).
  - The entry can't be edited or reversed by hand. **Void** it on the page (a reversing entry is posted) and enter the balances again. Several opening entries are allowed, for example one per part of the trial balance.
- **2. What customers owe:** one **opening invoice** for each invoice that was still unpaid, for the amount still open (tax included). It gets the next invoice number, keeps the old system's number as its reference and posts Dr Accounts Receivable / Cr the opening balance account.
  - **No tax** is posted and nothing appears on the tax report: the sale and its tax were reported in the old system.
  - The **due date** is the original one and may be before the opening date, so aged receivables shows how late the invoice really is.
  - From then on it is an ordinary invoice: payments and credit are applied to it, it can be emailed, and a mistake is fixed by voiding it.
  - Money a customer had paid in advance, or a credit note not used yet, comes over as **customer credit**: an opening credit note (Dr the opening balance account / Cr Accounts Receivable) that can be applied to invoices or refunded.
  - **From a file:** *Import CSV* takes the old system's aged receivables list: one row per unpaid invoice with the customer, the invoice's number and the amount still open (a negative amount is credit), and optionally the due date. The opening date is typed once for the whole file. Every row is posted exactly like a typed one, and a number already brought over for that customer is skipped. See [Importing documents](imports.md#opening-documents-posted).
- **3. What you owe suppliers:** the same with **opening bills** (Dr the opening balance account / Cr Accounts Payable) and **supplier credit** (an opening supplier credit note). The supplier's invoice number must still be unique among that supplier's bills. *Import CSV* there takes an aged payables list in the same way.
- **4. Stock on hand** (inventory module): [opening stock](inventory.md#opening-stock), balanced against the opening balance account.
- **Foreign currencies.** A foreign customer's or supplier's opening document is in their currency and booked at the rate typed on the form, or the rate table's on the opening date. Use the rate the old system closed at, so Accounts Receivable and Payable come over at the same base value.
- **Bank reconciliation.** The first reconciliation of a bank account starts from zero: tick the opening balance line on it. Cheques and deposits that had not cleared in the old system are not separate lines; if they matter, leave them out of the opening balance and enter them as their own journal entries.

## Rules

- An opening document is flagged `is_opening` from the start, and the flag never changes. It has only untaxed lines on the opening balance account, no items, no linked invoice or bill, and no tax rows (`assertOpeningLines`; the `*_opening_bu` triggers and `supplier_credits_bu`).
- Only opening invoices and bills may be due before their date (`invoices_dates_chk`, `bills_dates_chk`).
- The opening entry never touches Accounts Receivable or Payable (`opening_balances_bi`), and control accounts are refused like on any manual entry.
- `opening_balances` rows are born posted and immutable; voiding needs the posted reversal of their entry. `reverseEntry` refuses their entries.
- The opening balance account is a postable equity account in the base currency that is not a control account (`companies_opening_bu`).

## Code map

```
src/lib/opening/
  settings.ts    the opening balance account: choose, or add one
  balances.ts    the opening entry for account balances; void; what the account holds
  documents.ts   opening invoices, bills and credit notes; the list of them
                 (the CSV import of them is in src/lib/imports/documents.ts)
  rules.ts       what an opening document's lines may be (used by the posting code)
src/app/(app)/settings/opening-balances/   the pages
src/app/actions/opening.ts                 the server actions
```

The four posting functions (`issueInvoiceWithinTx`, `issueCreditNoteWithinTx`, `postBillWithinTx`, `postSupplierCreditWithinTx`) handle an opening document themselves: they check its lines with `assertOpeningLines` instead of the usual account and tax code rules, and skip `recordDocumentTax`.
