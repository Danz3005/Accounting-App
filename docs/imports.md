# Importing lists and documents

Bringing customers, suppliers, products & services and the chart of accounts in from a CSV file, and after them documents: invoices, bills, journal entries, and the unpaid invoices and bills of an old system.

**Code:** `src/lib/imports`, `src/components/record-import-form.tsx`, `src/app/actions/imports.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

> **Products & services are switched off for now** (`CATALOG_ENABLED` in `src/lib/catalog/enabled.ts`): there is no page to import them from, the import is refused, and an invoice file's item column is ignored (the form does not offer it and the server drops it). Everything below about items describes how it works when the catalog is on.

For account balances and stock from another system see [Opening balances](opening-balances.md). Bank statements can't be imported: banking was removed from the app.

## Lists

- **Where.** *Import CSV* on the Customers, Suppliers and Products & Services pages (*Import* on the Chart of Accounts). On Customers, Suppliers and the Chart of Accounts it opens as a pop-up over the list, like *New customer*; opened directly (a link, a refresh), `/customers/import` and the others are ordinary pages. (The Products & Services import is still a page; the catalog is switched off.) Choose the file, check which column is which, press **Check the file**, then import.
- **The file.** One record per row, comma, semicolon or tab separated, up to 1 MB and 2,000 rows. Only the name is needed (for accounts: code, name and type). The page offers an empty template; a file exported from this app (Export CSV) maps itself.

  | List | Columns |
  |---|---|
  | Customers | Name, Email, Phone, Address, Tax ID, Active, Currency |
  | Suppliers | Name, Email, Phone, Address, Tax ID, Payment terms (days), Active, Currency |
  | Products & services | SKU, Name, Description, Sale price, Unit, Tax code, Tax %, Revenue account, Track stock, Reorder level, Active |
  | Chart of accounts | Code, Name, Type, Parent code, Header, Cash flow, Description, Active |

  - **Currency** is only offered to a company with a foreign currency; blank means the company's own.
  - **Tax code** is the code of one of the company's tax codes (`VAT20`); **Revenue account** is the code of an income account (`4000`). Both must exist already. *Tax %* is used when the row has no tax code.
  - **Track stock** (yes / no) and **Reorder level** are only offered with the inventory module on. Stock quantities are never imported: enter them as [opening stock](opening-balances.md).
  - Prices read `1,250.50`, `$90` and, with the decimal mark set to a comma, `1.250,50`.
  - **Active** is yes or no; blank means yes. A row marked no is created and then made inactive, as on its edit form.
- **Its own exports come back as they were.** Export CSV puts a `'` in front of text that starts with `+ - = @` (`+60 12-345 6789` is written `'+60 12-345 6789`), so a spreadsheet doesn't run it as a formula. Every import takes that `'` off again (`unguardCell` in `src/lib/csv.ts`).
- **Same rules as the forms.** Every row is saved by the function its form uses (`createCustomer`, `createSupplier`, `createItem`, `createAccount`), in one transaction, with an audit row each plus one for the import. A row that breaks a rule (an invalid email, an unknown tax code, a currency that is not switched on...) stops the whole import: nothing is saved, and every such row is listed with its line number.
- **Already there = skipped.** A customer or supplier with the same name (ignoring capitals), an item with the same SKU or name, or an account with the same code, is left out, as is the second copy of a row within the file. Nothing existing is ever changed by an import, so importing a file twice adds nothing twice. To change records, edit them in the app.
- **Check the file** runs the real import and rolls it back, so it reports exactly what importing would do: how many new, how many skipped, and every row that would fail.
- List imports create records only. They post nothing to the ledger.

## The chart of accounts

A new company starts with a starter chart. A company moving in from another system adds its own accounts on top with *Import* on the Chart of Accounts page; *Export CSV* there writes the same columns, so a chart can be copied from one company to another.

- **Type** is Asset, Liability, Equity, Income or Expense. Type names from other systems are understood: *Revenue*, *Sales* and *Other Income* are income; *Bank*, *Fixed Asset* and *Accounts Receivable* are assets; *Accounts Payable*, *Credit Card* and *Long Term Liability* are liabilities; *Cost of Goods Sold*, *Overhead* and *Other Expense* are expenses. A type that can't be placed is an error.
- **Parent code** is the code of a header account, one already here or one in the file. Rows can be in any order: parents are saved first. **Header** (yes / no) marks an account that only groups others; blank means an ordinary account.
- **Cash flow** is Operating, Investing or Financing, for asset, liability and equity accounts. Blank is chosen from the type and name, as the form does.
- **A code that is already here is skipped**, and the account here is never changed. When its name differs from the file's, the check lists both names so you can see which account the code means. When it is here as **another type**, or as a header against an account you post to, the import stops: give the row another code. Left alone, balances loaded by code afterwards would land in the wrong kind of account.
- **Active** (yes / no, blank is yes) is read for the accounts the import creates: they are made inactive, as on their page, once every row is in, so a header can be inactive with accounts filed under it. An account that is already here keeps its own flag, even when the file says otherwise (it is skipped, like everything else about it). If the opening trial balance later has a balance on an inactive account, make it active first.
- **Not read:** balances and foreign-currency accounts. Starter accounts that are not in the file stay; make the ones you don't use inactive on their page. No setting changes (receivable, payable, tax and the other accounts chosen in Settings stay as they are).
- **Then the balances.** Once the accounts are in, the opening trial balance can be filled in from a file by account code. See [Opening balances](opening-balances.md).

## Documents

*Import CSV* on the Invoices, Bills and Journal pages (a pop-up over the list, like the list imports), and in steps 2 and 3 of Settings → Opening balances (a page). The screen is the same as for lists, with two more choices: how the file writes its **dates** (guessed from the file) and its **decimal mark**.

- **Everything they name must be here already.** Customers and suppliers are found by name, accounts and tax codes by code, items by SKU or name. A name that is not here, or that two customers share, is an error on that row: import the lists first.
- **All or nothing**, and *Check the file* is the real import rolled back, as for lists. The counts are documents, not rows.
- **Same rules as the forms.** Each document is saved by the function its form uses (`createInvoice`, `createBill`, `createEntry`, `createOpeningDocument`), so a rule that would stop you on the form stops the row, with the row's line number.

### Invoices, bills and journal entries: drafts

One row per line. Rows with the same number are one document. The number is needed on every row; the document's own columns (customer or supplier, dates, notes, exchange rate) are taken from the first row that gives them and may be blank after it. A later row that says otherwise is an error.

| Import | Columns (bold = needed) |
|---|---|
| Invoices | **Invoice number**, **Customer**, **Issue date**, Due date, Item, Description, Quantity, Unit price, Tax code, Tax %, Revenue account, Reference, Notes, Exchange rate |
| Bills | **Supplier invoice**, **Supplier**, **Bill date**, Due date, **Description**, Quantity, **Unit price**, **Account**, Tax code, Tax %, Notes, Exchange rate |
| Journal entries | **Entry**, **Date**, **Description**, Reference, **Account code**, Debit, Credit, Memo, Amount in currency |

- **Drafts only.** The import never issues or posts: no journal entry is written and no invoice or bill number is taken. Open each draft, check it, and issue or post it as usual. A draft that is wrong is deleted.
- **The number in the file is kept as the reference** (the supplier's invoice number on a bill; for an invoice or a journal entry, its *Reference* when the file has one). The app gives the document its own number when it is issued or posted.
- **Already there = skipped**, so a file can be imported twice: an invoice of that customer with the same reference (as for journal entries, only invoices that were here before the import), a bill of that supplier with the same supplier invoice number (void ones don't count), a journal entry with the same reference on the same date (only entries that were here before the import: two entries of one file may share a reference).
- **Invoices.** *Item* fills in what the row leaves blank: description, price, tax and revenue account. A row that says anything about tax (a code or a %) keeps its own. Without an item the row needs a description, a price and a revenue account code. Quantity blank is 1; due date blank is the issue date. For a customer in a foreign currency the price must be in the file (the item's price is in the company's currency). A draft with stocked items has no ship-from location yet: choose it before issuing.
- **Bills.** Quantity blank is 1. Due date blank is the bill date plus the supplier's payment terms. Two suppliers may use the same invoice number: rows are one bill when the supplier and the number are the same.
- **Journal entries.** Each entry must balance (a typed draft may be out of balance; a file that is not is a mistake in the file). A zero in the other column is read as blank. The same account rules as a typed entry apply. The journal's *Export CSV* has the columns the import reads, so entries can be copied to another company; each entry keeps its reference, and one without a reference gets its entry number. A draft has no number yet, so the export labels it `Draft 12` (its id) to keep its lines together, and that label becomes its reference. *Amount in currency* is for a line on a bank account kept in a foreign currency.
- *Exchange rate* and *Amount in currency* are only offered to a company with a foreign currency.

### Opening documents: posted

One row per document, for moving in: *Import CSV* under **What customers owe** and **What you owe suppliers** in [Opening balances](opening-balances.md).

- **Columns:** **Customer** (or **Supplier**), **Number**, **Amount**, Due date, Notes, Exchange rate. The amount is what is still open, tax included. This is the shape of an aged receivables or payables list.
- **A negative amount is unused credit**: an opening credit note (or supplier credit) instead of an invoice (or bill). Zero is an error.
- The **opening date** is typed once on the screen and used for every row. *Due date* is the original one and may be earlier; blank is the opening date. Credit has no due date.
- **Posted at once**, against the opening balance account and without tax, exactly as when typed. A mistake found later is fixed by voiding that document.
- **Already there = skipped:** an opening document of the same kind (invoice, credit, bill, supplier credit) for the same customer or supplier with the same number, void ones aside. That is why the number is needed.

### Copying invoices and bills from this app

*Export CSV* on the Invoices and Bills pages has one row per document without its lines, so it can't be imported back. **Export lines** next to it writes one row per line in exactly the columns the import reads, for the invoices or bills the page shows (its filter and search apply):

- Void ones and opening documents are left out: a void one would come back as a live draft, and opening documents are brought over with the opening import below.
- A draft has no number yet, so it is labelled `Draft 12` (its id) to keep its lines together. An invoice keeps its own *Reference*; one without gets its number (or that label). A bill's number is the supplier's invoice number, or this app's number when the bill has none.
- Everything comes in as drafts in the other company, to check and issue or post there.

### Opening documents from aged lists

The opening imports read the app's own *Aged receivables* and *Aged payables* exports as they are: the amount is the *Balance* column (never *Days past due*), and the *Unused credit* row of a customer or supplier comes in as credit. The number of an opening bill is this app's bill number (the *Bill* column); choose *Supplier invoice* instead on the screen if you prefer.

## Not imported

Payments, credit notes, refunds and stock receipts have no CSV import.
