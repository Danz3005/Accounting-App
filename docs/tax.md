# Sales tax

Tax codes, the tax on invoices, credit notes, bills and supplier credit notes, and the tax report.

**Code:** `src/lib/tax`, triggers in `drizzle/0019_tax_triggers.sql` (supplier credit notes: `drizzle/0021_supplier_credit_triggers.sql`)

[← Back to the README](../README.md) · [All guides](../README.md#guides)

The app handles one kind of tax: a percentage added to a line (VAT, GST, sales tax). Tax charged to customers and tax paid to suppliers go to the same ledger account, so its balance is what the company owes the tax office (or is owed by it).

- **Tax codes** (Settings → Tax codes, owners and accountants) are the rates a company uses: a short code (`VAT12`), a name and a rate from 0 to 100 %. A zero-rated or exempt code is a code at 0 %, so those sales show on their own line of the report.
  - A code that is no longer used is made **inactive**: it stays on its documents but can't be picked on new invoices or bills. Codes are never deleted.
  - A draft invoice or bill that still has an inactive code can't be issued or posted: open it and pick another code first. This also holds for drafts a recurring schedule creates from a code deactivated since.
  - **The rate is fixed once a posted document uses the code.** A new rate is a new code (`VAT13`); make the old one inactive. Before that the rate can be corrected: products, services and recurring invoices that carry the code take the new rate at once, and a draft saved at the old rate must be opened and saved again before it can be issued or posted.
- **On a document**, each line of an invoice, credit note, bill, supplier credit note or recurring invoice picks a tax code or **No tax**. The line keeps its own copy of the rate. Amounts are as before: tax = line amount x rate, rounded half up to cents per line.
  - A product or service can have a default tax code; picking the item on a line fills it in. If that code was deactivated, the line shows it as inactive and an invoice needs another code before it can be saved.
  - A credit note or supplier credit note may use an inactive code, so an old invoice or bill can still be credited at the rate it was charged at.
  - Stock receipts carry no tax. To record tax on stock bought, enter it on a bill.
  - [Opening invoices, bills and credit](opening-balances.md) brought over from another system carry no tax and write no tax rows: their tax was reported there.
- **Posting is unchanged.** Invoices and supplier credit notes credit the tax account (Invoices → Settings; 2100 Taxes Payable for new companies), bills and credit notes debit it. There is one tax account, not one per code.
- **Tax rows.** When a document is issued or posted, one row per tax code is written with the net amount and the tax, in the same transaction as its journal entry. This is what the report reads.
  - Rows are in the **base currency**. A foreign document's rows are converted at its booked rate and add up exactly to what was posted (a rounding cent goes to the largest row).
  - Invoices and bills are positive, credit notes and supplier credit notes negative (a supplier credit note takes purchases and reclaimed tax back).
  - Rows are never changed or deleted. **Voiding** a document writes mirror rows dated on the void date, so a period that was already reported stays as it was and the correction shows in the period of the void.
- **Tax report** (**Tax report** in the sidebar) for any date range; the default is this year to date.
  - **Sales** and **Purchases**, one line per tax code, with the net amount and the tax. Lines saved without a code are grouped by rate ("No tax", "8% (no tax code)").
  - **Net tax** = tax on sales − tax on purchases. Positive is owed to the tax office, negative is reclaimable.
  - **It ties to the ledger:** balance of the tax account at the start + net tax + other entries = balance at the end, and the page shows the check. *Other entries* are postings to the tax account that are not document tax, such as a payment to the tax office (a journal entry or bank item: Dr Taxes Payable / Cr bank). If the tax account was changed, the report covers the old and the new account, and a bill line debited to the old account counts as an other entry.
  - Below is every document in the range, with links. Both parts export as CSV.
  - The report is on an **accrual (invoice) basis**: tax counts on the document date, not when it is paid.
- **Documents from before tax codes** keep their typed rates. The migration wrote their tax rows from the posted entries, without a code, so the report covers them and ties from the first day.
- **Limits:** one tax per line (no compound or stacked taxes). Prices are tax-exclusive. Tax on purchases is always reclaimed in full (no partly deductible tax). No cash-basis reporting, no country-specific return forms and no e-filing. Manual journal entries to the tax account appear only under *Other entries*.
- Database triggers (`drizzle/0019_tax_triggers.sql`) enforce the same rules, even for raw SQL: a tax code belongs to the line's company, tax rows are immutable, a document can't be issued or posted unless its tax rows add up to its total, and can't be voided unless they net to zero.
