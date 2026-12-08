# Importing lists

Bringing customers, suppliers and products & services in from a CSV file.

**Code:** `src/lib/imports`, `src/components/record-import-form.tsx`, `src/app/actions/imports.ts`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

For bank statements see [Banking](banking.md); for balances, unpaid invoices and bills from another system see [Opening balances](opening-balances.md).

- **Where.** *Import CSV* on the Customers, Suppliers and Products & Services pages. Choose the file, check which column is which, press **Check the file**, then import.
- **The file.** One record per row, comma, semicolon or tab separated, up to 1 MB and 2,000 rows. Only the name is needed. The page offers an empty template; a file exported from this app (Export CSV) maps itself.

  | List | Columns |
  |---|---|
  | Customers | Name, Email, Phone, Address, Tax ID, Currency |
  | Suppliers | Name, Email, Phone, Address, Tax ID, Payment terms (days), Currency |
  | Products & services | SKU, Name, Description, Sale price, Unit, Tax code, Tax %, Revenue account, Track stock, Reorder level |

  - **Currency** is only offered to a company with a foreign currency; blank means the company's own.
  - **Tax code** is the code of one of the company's tax codes (`VAT20`); **Revenue account** is the code of an income account (`4000`). Both must exist already. *Tax %* is used when the row has no tax code.
  - **Track stock** (yes / no) and **Reorder level** are only offered with the inventory module on. Stock quantities are never imported: enter them as [opening stock](opening-balances.md).
  - Prices read `1,250.50`, `$90` and, with the decimal mark set to a comma, `1.250,50`.
- **Same rules as the forms.** Every row is saved by the function its form uses (`createCustomer`, `createSupplier`, `createItem`), in one transaction, with an audit row each plus one for the import. A row that breaks a rule (an invalid email, an unknown tax code, a currency that is not switched on...) stops the whole import: nothing is saved, and every such row is listed with its line number.
- **Already there = skipped.** A customer or supplier with the same name (ignoring capitals), or an item with the same SKU or name, is left out, as is the second copy of a row within the file. Nothing existing is ever changed by an import, so importing a file twice adds nothing twice. To change records, edit them in the app.
- **Check the file** runs the real import and rolls it back, so it reports exactly what importing would do: how many new, how many skipped, and every row that would fail.
- Imports create records only. They post nothing to the ledger.

## Not imported

Documents (invoices, bills, payments, journal entries) and the chart of accounts have no CSV import. Unpaid invoices and bills from another system are typed in as [opening documents](opening-balances.md).
