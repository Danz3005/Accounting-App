# Lists and pop-ups

Every document and contact list works the way the invoice list does. The shared parts are in `src/components/list-page.tsx` (layout, paging, URLs), `src/components/list-controls.tsx` (period dropdown, row menu) and `src/components/route-modal.tsx` (pop-ups).

## Lists

Lists covered: invoices, bills, credit notes, supplier credit notes, payments, supplier payments, refunds, supplier refunds, recurring invoices, the journal, customers, suppliers, products & services, the fixed asset register, and stock receipts, adjustments and transfers.

- **One card per list.** Status chips (where the list has them) sit on the left. The period dropdown and search sit on the right, then the table and the footer.
- **25 per page.** The footer shows "Showing 26–50 of 112" with Previous and Next.
  - Document lists page in the database (`countX` + `listX` with `limit` / `offset`).
  - Contacts, products, recurring schedules and fixed assets are loaded whole and paged in memory (`slicePage`).
- **Period** filters on the document's own date (issue, bill, credit note, payment, refund, entry, receipt, adjustment, transfer date). The choices are this month, last month, this quarter, this year and all time (`dateRangeBounds` in `src/lib/dates.ts`). Contacts, products, recurring schedules and fixed assets have no period.
- **Filters live in the URL** (`status`, `range`, `q`, `page`), so a filtered page can be linked.
  - Export CSV uses the same filters and downloads every matching row, not just the page.
  - The journal export has its own from/to dates and is unchanged.
- **Row "..." menu:** links only.
  - View, plus Edit draft for drafts, or Download PDF for issued invoices and credit notes.
  - On contacts: New invoice / Record payment, or New bill / Pay supplier.
  - Anything that posts (issue, void, payments) stays on the document's own page, behind its confirmation.
- **Customers and suppliers** have Active / Inactive chips and stat cards.
  - Customers: customer count, owed to you, unused credit.
  - Suppliers: supplier count, you owe, overdue.
  - Each row shows what is overdue and owed, from aged receivables / payables as of today.
- **Recurring invoices** have four stat cards (`recurringStats` and `recurringDraftCount` in `src/lib/invoicing/list-stats.ts`): active schedules (with paused and finished), schedules due now, what the schedules will create in the next 30 days (due runs included; a foreign customer's runs are counted but left out of the amount), and the drafts schedules made that are not issued yet.
- **Payments, Refunds and Credit notes** have three stat cards on each tab, the supplier tab mirroring the customer one (`src/lib/invoicing/list-stats.ts`, `src/lib/purchasing/list-stats.ts`).
  - The first card is the money moved in the last 30 days up to today, compared with the 30 days before (`flowWindows` in `src/lib/flow-stats.ts`): payments received / made, refunds given / received, credit notes issued / posted. Void documents never count; opening credit notes count as unused credit but not as credited in the period.
  - Payments: unapplied money on posted payments, then still to collect (unpaid invoices) / still to pay (unpaid bills).
  - Refunds: the credit customers hold / you hold with suppliers (unused payments and credit notes, the figure the receivables / payables check uses), then refunds this calendar year.
  - Credit notes: unused credit (links to the Unused credit chip), then drafts.
  - Amounts are in the base currency, like the Invoices and Bills cards.
- **Fixed assets** have In use / Disposed chips and stat cards for the assets held (cost, accumulated depreciation, net book value). Register, Depreciation runs and Asset classes are tabs across the top, like the inventory pages.
- **Viewers** see the same lists without the write parts: no New or Import buttons, and the row menu has View only (Edit draft and the like need `canWrite`).

## Pop-ups

"New ..." buttons and settings gears open their form as a pop-up over the list. This uses intercepted routes in each section's `@modal` folder.

- **Covered:**
  - New invoice, bill, credit note, supplier credit note, recurring invoice and journal entry.
  - New fixed asset.
  - Record payment and Pay supplier.
  - New customer, supplier and item.
  - New account on the chart of accounts.
  - Import CSV on the customer, supplier, invoice, bill and journal lists, and Import on the chart of accounts (the import form, in a wide pop-up). The opening-balance imports in Settings stay pages.
  - New stock receipt, adjustment and transfer.
  - The Invoice, Bill and Inventory settings gears. Inventory settings is no longer an inventory tab.
- **Refunds have no pop-up.** A refund (customer or supplier) starts from the payment or credit note that holds the credit.
- **Behaviour:**
  - The URL changes. Escape, X, Cancel or Back close the pop-up.
  - Clicking the dimmed background does nothing.
  - Opened directly (a link, a refresh), the same URL is an ordinary page.
- **How a page becomes a pop-up:** the pop-up renders the page itself.
  - `PageHeader` hides inside a pop-up (`OutsideModal`).
  - Forms add `ModalFromField` (sends `from=modal`) and `ModalCancel`.
- **After saving** (`afterSave` in `src/lib/after-save.ts`), the redirect replaces the pop-up's history entry, so Back doesn't reopen an empty form.
  - From a pop-up, drafts, recurring schedules, contacts, items, accounts, imports and fixed assets return to the list.
  - Documents that post open the new document: issued invoices and credit notes, posted bills, supplier credit notes, entries and receipts, payments, adjustments and transfers.
  - From a full page, saving goes where it always did.
- **Adding a contact from an invoice or bill:** "+ New customer" on an invoice and "+ New supplier" on a bill open a card beside the document (`WithSidePanel` in `src/components/side-panel.tsx`). Both stay usable and keep what was typed while you move between them.
  - In the pop-up it is a second card in the same dialog (`RouteModal`'s side slot); on the full page it is a column beside the form.
  - Where they don't fit side by side (below `xl` in a pop-up, `2xl` on a page), a switch above (New invoice / New customer, New bill / New supplier) shows one at a time.
  - Saving (`createCustomerInPlaceAction`, `createSupplierInPlaceAction`) creates the contact, selects them on the document and closes the card; the document is not saved. A new supplier's payment terms set the bill's due date. Escape, the card's X or Cancel close only the card.
- **Adding a contact elsewhere:** "+ New supplier" on a stock receipt (Inventory, switched off) opens `/suppliers/new?returnTo=receipt`, and "Add a customer first" / "Add a supplier first" (a company with none yet) open `/customers/new?returnTo=invoice` and `/suppliers/new?returnTo=bill`. Saving returns to that document.
  - Old `?new=1` links redirect to these pages.
