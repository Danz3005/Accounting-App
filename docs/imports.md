# Importing lists

Bringing customers, suppliers, products & services and the chart of accounts in from a CSV file.

**Code:** `src/lib/imports`, `src/components/record-import-form.tsx`, `src/app/actions/imports.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

For bank statements see [Banking](banking.md); for balances, unpaid invoices and bills from another system see [Opening balances](opening-balances.md).

- **Where.** *Import CSV* on the Customers, Suppliers, Products & Services and Chart of Accounts pages. Choose the file, check which column is which, press **Check the file**, then import.
- **The file.** One record per row, comma, semicolon or tab separated, up to 1 MB and 2,000 rows. Only the name is needed (for accounts: code, name and type). The page offers an empty template; a file exported from this app (Export CSV) maps itself.

  | List | Columns |
  |---|---|
  | Customers | Name, Email, Phone, Address, Tax ID, Currency |
  | Suppliers | Name, Email, Phone, Address, Tax ID, Payment terms (days), Currency |
  | Products & services | SKU, Name, Description, Sale price, Unit, Tax code, Tax %, Revenue account, Track stock, Reorder level |
  | Chart of accounts | Code, Name, Type, Parent code, Header, Cash flow, Description |

  - **Currency** is only offered to a company with a foreign currency; blank means the company's own.
  - **Tax code** is the code of one of the company's tax codes (`VAT20`); **Revenue account** is the code of an income account (`4000`). Both must exist already. *Tax %* is used when the row has no tax code.
  - **Track stock** (yes / no) and **Reorder level** are only offered with the inventory module on. Stock quantities are never imported: enter them as [opening stock](opening-balances.md).
  - Prices read `1,250.50`, `$90` and, with the decimal mark set to a comma, `1.250,50`.
- **Same rules as the forms.** Every row is saved by the function its form uses (`createCustomer`, `createSupplier`, `createItem`, `createAccount`), in one transaction, with an audit row each plus one for the import. A row that breaks a rule (an invalid email, an unknown tax code, a currency that is not switched on...) stops the whole import: nothing is saved, and every such row is listed with its line number.
- **Already there = skipped.** A customer or supplier with the same name (ignoring capitals), an item with the same SKU or name, or an account with the same code, is left out, as is the second copy of a row within the file. Nothing existing is ever changed by an import, so importing a file twice adds nothing twice. To change records, edit them in the app.
- **Check the file** runs the real import and rolls it back, so it reports exactly what importing would do: how many new, how many skipped, and every row that would fail.
- Imports create records only. They post nothing to the ledger.

## The chart of accounts

A new company starts with a starter chart. A company moving in from another system adds its own accounts on top with *Import CSV* on the Chart of Accounts page; *Export CSV* there writes the same columns, so a chart can be copied from one company to another.

- **Type** is Asset, Liability, Equity, Income or Expense. Type names from other systems are understood: *Revenue*, *Sales* and *Other Income* are income; *Bank*, *Fixed Asset* and *Accounts Receivable* are assets; *Accounts Payable*, *Credit Card* and *Long Term Liability* are liabilities; *Cost of Goods Sold*, *Overhead* and *Other Expense* are expenses. A type that can't be placed is an error.
- **Parent code** is the code of a header account, one already here or one in the file. Rows can be in any order: parents are saved first. **Header** (yes / no) marks an account that only groups others; blank means an ordinary account.
- **Cash flow** is Operating, Investing or Financing, for asset, liability and equity accounts. Blank is chosen from the type and name, as the form does.
- **A code that is already here is skipped**, and the account here is never changed. When its name differs from the file's, the check lists both names so you can see which account the code means. When it is here as **another type**, or as a header against an account you post to, the import stops: give the row another code. Left alone, balances loaded by code afterwards would land in the wrong kind of account.
- **Not read:** the *Active* column of the export, balances, and foreign-currency accounts. Starter accounts that are not in the file stay; make the ones you don't use inactive on their page. No setting changes (receivable, payable, tax and the other accounts chosen in Settings stay as they are).
- **Then the balances.** Once the accounts are in, the opening trial balance can be filled in from a file by account code. See [Opening balances](opening-balances.md).

## Not imported

Documents (invoices, bills, payments, journal entries) have no CSV import. Unpaid invoices and bills from another system are typed in as [opening documents](opening-balances.md).
