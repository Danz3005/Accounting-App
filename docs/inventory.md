# Inventory

Inventory is an **optional module**. A company turns it on only if it buys and sells physical stock. With it off, none of its pages, fields or rules appear, and the app works fully for service firms, consultancies and non-profits.

This page explains how the module works, for users and for developers. The short rules for working on the code are in `CLAUDE.md`.

[← Back to the README](../README.md) · [All guides](../README.md#guides)

> **Switched off for now.** `INVENTORY_ENABLED` in `src/lib/inventory/enabled.ts` is `false`, so the app offers none of this: no company can turn the module on (the tick at setup and the card under Settings → Features are gone), every page under `/inventory` and the valuation report answer 404, the stock actions are refused and the inventory exports answer 404. Set it to `true` to bring everything back; nothing else needs to change. The tables, the triggers, `src/lib/inventory` and its tests are untouched, so what follows still describes how it works.
>
> While it is off:
> - the Products & Services catalog is switched off too (`CATALOG_ENABLED` in `src/lib/catalog/enabled.ts`, see below). Inventory needs it: stocked items are catalog items, so switch the catalog back on first;
> - a company that had the module on keeps its stock, its Inventory account (still a control account) and every posted document, but has no screen for them. Nothing is migrated or deleted;
> - invoices, credit notes, bills and supplier credit notes work as they do for a company without the module: no ship-from location, no stock lines, no returns to or from stock.

> **The Products & Services catalog is switched off as well.** `CATALOG_ENABLED` in `src/lib/catalog/enabled.ts` is `false`: there is no Products & Services menu entry, the pages under `/items` answer 404, items can't be added, changed, imported or exported, and invoice, credit note and recurring invoice lines have no item picker (every line is typed in full). An invoice CSV import ignores an item column. The `items` table, `src/lib/catalog` and the tests are untouched; a line that already names an item keeps it. Set it to `true` to bring the catalog back.

- [In short](#in-short)
- [The model](#the-model)
- [Turning it on and off](#turning-it-on-and-off)
- [Items and locations](#items-and-locations)
- [Stock documents](#stock-documents)
- [Selling stock on invoices](#selling-stock-on-invoices)
- [Returns on credit notes](#returns-on-credit-notes)
- [Returns to suppliers](#returns-to-suppliers)
- [Weighted-average costing](#weighted-average-costing)
- [Reports and reconciliation](#reports-and-reconciliation)
- [How correctness is enforced](#how-correctness-is-enforced)
- [Code map](#code-map)
- [Limits for now](#limits-for-now)

## In short

- **Modules.** Each company turns on only what it needs in **Settings → Features** (owners only), or at setup ("This business buys and sells physical stock"). With inventory off, none of its screens, fields or rules appear, which suits service firms, consultancies and non-profits.
- **Catalog (everyone).** Products & Services saves items with a default price, tax rate and revenue account. On an invoice, credit note or recurring invoice line, typing in the description box suggests items; picking one links the line to it and fills in the price, tax and account (all still editable). **Other** keeps what you typed as a line of your own, with no item.
- **Inventory (when on).**
  - Items marked "Track stock" are counted per **location**, at **weighted-average cost**.
  - **Documents:**
    - **Stock receipts:** drafts, then posting does Dr Inventory / Cr Payables or cash. A receipt on Payables becomes a bill.
    - **Transfers:** quantity only, no journal entry.
    - **Adjustments:** loss, damage, found stock.
    - **Opening stock:** against equity, or "already in the ledger".
    - **Stock count:** enter counted quantities, and the differences are posted.
  - Each document gets a gapless number (RCV-, TRF-, ADJ-) and needs an open fiscal period.
- **Returning stock to a supplier.** A supplier credit note line ticked "Return from stock" takes the goods out at average cost and credits Inventory in the credit note's own entry.
- **Selling stock.** Invoices pick a ship-from location. Issuing blocks if there isn't enough stock there, and posts **Dr COGS / Cr Inventory** at average cost in the same entry as the sale. Voiding puts the stock back at the cost it left at.
- **Reconciled ledger.**
  - The Inventory account is a control account: manual journal entries can't post to it, and document entries can only be undone by voiding or adjusting the document.
  - The **Inventory valuation** report (any as-of date) compares stock value with the GL balance, and the dashboard flags any difference.
  - Stock moves are an immutable ledger. Database triggers (`drizzle/0006_inventory_triggers.sql`) keep stock caches in step and refuse negative stock.
- **Simplifications for now:** inventory and COGS accounts are company-wide settings (not per item); a receipt can be voided only while its stock is untouched.

## The model

- **Perpetual inventory.** Stock quantity and value change the moment a document is posted, not at period end. The Inventory account in the general ledger always holds the value of the stock on hand.
- **Weighted-average cost.**
  - Each item has one quantity and one total value for the whole company.
  - Its average cost is value ÷ quantity.
  - Quantity is also tracked per location, but value is not: a unit costs the same wherever it sits.
- **A ledger of stock moves.**
  - Every change in stock is an immutable row in `stock_moves`: item, location, date, kind, quantity and value, signed so that in is positive and out is negative.
  - Each row is written in the same transaction as the journal entry that values it.
  - Stock levels are caches built from these rows, never edited directly.

## Turning it on and off

**Settings → Features** (owners only), or during company setup ("This business buys and sells physical stock").

Turning it on asks for these accounts:

| Setting | Type | Used for |
|---|---|---|
| Inventory | Asset | Value of stock on hand |
| Cost of goods sold | Expense | Cost of stock sold on invoices |
| Inventory adjustments | Expense | Default offset for losses, damage and count differences; must differ from COGS |
| Accounts payable | Liability, optional | Default "paid by" account on stock receipts (shared with Bills settings) |

When it turns on:
- The Inventory account becomes a **control account**: manual journal entries can no longer post to it.
- A first location, **Main** (`MAIN`), is created if the company has none.
- The change is written to the audit log.

**Turning it off** works only when no item has stock on hand and there are no draft receipts. All history is kept, and the Inventory account stops being a control account.

**Changing the Inventory account** later (the gear next to the Inventory title) is only allowed while no stock is held, because the stock's value lives in that account. The other accounts can change at any time.

## Items and locations

**Items.**
- The Products & Services catalog (`items`) is for every company, with or without inventory.
- Ticking **Track stock** on an item needs the inventory module.
- A tracked item:
  - starts with no stock; stock only comes from documents.
  - can't stop tracking stock or be deactivated while it holds stock (adjust it to zero first).
  - can have a **reorder level**; items at or below it count as "low stock".
- Items are never deleted, only deactivated.

**Locations** are warehouses, shops, vans and so on.
- A location that still holds stock can't be deactivated; transfer or adjust the stock out first.
- At least one location must stay active.

**Suppliers** (the `/suppliers` page) are chosen on stock receipts. Inactive suppliers can't be used on new receipts.

## Stock documents

Every stock document:
- needs a date in an **open fiscal period**, even a transfer, which posts nothing.
- gets a **gapless number** from the `companies` row, assigned under the company row lock.
- is immutable once posted.

| Document | Number | Stock | Journal entry |
|---|---|---|---|
| Stock receipt | RCV-0001 | In, at one location | Dr Inventory / Cr payable or cash |
| Transfer | TRF-0001 | Out of one location, into another | None |
| Adjustment | ADJ-0001 | In or out | Dr Inventory / Cr offset (increase), or Dr offset / Cr Inventory (decrease) |
| Stock count | ADJ- | The differences from a count | As an adjustment |
| Opening stock | ADJ- | In | Against equity, or none if already in the ledger |
| Issued invoice | INV- | Out, from the ship-from location | Dr COGS / Cr Inventory, in the sale's entry |

### Stock receipts (`/inventory/receipts`)

Receipts record stock bought from a supplier.

1. **Draft.** Choose the supplier, the location, the account that pays for it, and lines of item, quantity and unit cost. Drafts can be edited or deleted and touch nothing.
2. **Post.** Assigns the RCV number, adds the stock at its cost (qty × unit cost, rounded to cents) and posts **Dr Inventory / Cr the paying account** for the total.
   - The paying account must be an active, postable asset or liability account (Accounts Payable or a cash or bank account) and not a control account.
   - **On Accounts Payable, the receipt becomes a bill.** In the same transaction a posted bill (BILL-0001…) is created for the same supplier, date and total, due after the supplier's terms. It shares the receipt's journal entry, so nothing posts twice, and shows the receipt's lines. Pay it with a supplier payment like any other bill. Paid from cash or bank, no bill is created.
3. **Void.** Takes the stock back out at exactly the cost it came in at, and posts the reversing entry. The void date can't be before the receipt date.
   - This is allowed only while **none of the receipt's items has moved since**: not sold, adjusted, transferred or received again. Otherwise the averages would no longer be exact.
   - In that case, correct the mistake with a stock adjustment.
   - A receipt with a bill voids the bill in the same transaction. This is refused while the bill has payments: void those first. The bill itself can't be voided on its own.

### Transfers (`/inventory/transfers`)

Move quantity from one location to another. Value doesn't change, because cost is company-wide, so **no journal entry is posted**. The source location must hold enough of each item.

### Adjustments (`/inventory/adjustments`)

These cover losses, damage, theft, found stock and similar changes. Each line has a signed quantity: `-3` takes three units out, `2` adds two.

- **Out** is valued at the current average cost.
- **In** uses the unit cost entered. Without one, it uses:
  1. the current average cost;
  2. if there is no stock, the item's last posted receipt cost;
  3. otherwise zero.
- The net value change posts against an **offset account**. The default is the inventory adjustments expense account; any active, postable account other than a control account or the Inventory account itself can be chosen.
- An adjustment is posted as soon as it is saved. To fix a mistake, post another adjustment.

### Stock count (`/inventory/count`)

Pick a location. The count sheet lists every active tracked item with its expected quantity there. Enter what was counted: only the differences are posted, as one adjustment of kind `count`. If every count matches the records, nothing is posted.

### Opening stock

This is an adjustment of kind `opening`, for stock the business already had when it started using the app. Only increases are allowed. Two ways to post it:

- **Against equity** (or another offset account): Dr Inventory / Cr equity. Use this when the ledger doesn't hold the stock's value yet. The form proposes the company's opening balance account, the same one the rest of the [opening balances](opening-balances.md) post against.
- **Already in the ledger:** stock only, no journal entry. Use this only when Inventory was debited before the module was switched on (the opening balances entry can't post to Inventory while it is a control account).

## Selling stock on invoices

An invoice line that uses a tracked item is a stocked line. A draft invoice touches neither stock nor ledger. When an invoice with stocked lines is **issued**, in the same transaction:

1. The invoice must have a **ship-from location**.
2. Stock is checked at that location, and **overselling is refused**. The error says how much is there, for example "Only 3 pcs of Widget in stock at Main".
3. Each stocked line is costed at the current average cost and recorded as a `sale` move.
4. The invoice's single journal entry gets **Dr Cost of goods sold / Cr Inventory** in addition to the usual Dr Accounts Receivable / Cr revenue / Cr sales tax lines.

The invoice page then shows the cost and the gross margin.

**Voiding** the invoice reverses that whole entry and returns the goods to the same location at **exactly the cost they left at** (a `sale_void` move), so the reversal and the stock agree to the cent. Voiding an invoice that sold stock needs the inventory module to be on.

## Returns on credit notes

A customer who sends goods back gets a **credit note** for the invoice (Credit note on the invoice page). Tick **Return** on each stocked line that comes back and choose the **Return to** location; it defaults to where the goods shipped from, and can be another one.

When the credit note is issued, in the same transaction and the same journal entry as the credit itself:

1. Each returned line must be an item that was **sold on that invoice**, and the quantity can't be more than was sold less what earlier credit notes already returned.
2. The goods come back at **the cost they left at**: the invoice's cost for that item × quantity returned / quantity sold, rounded half up to cents. The last unit returned takes whatever is left, so returning everything brings back exactly the cost that went out.
3. Each line is recorded as a `return` move with the credit note's id, and the entry gets **Dr Inventory / Cr Cost of goods sold**.

A line without the tick credits the price only: nothing comes back into stock (a discount, or goods written off at the customer).

Returns change the item's average cost like any other stock coming in, since the goods return at their old cost, not today's average.

**Voiding** the credit note takes the returned goods back out at the same value (a `return_void` move). Like voiding a receipt, that is allowed only while the item hasn't moved since the return; after that, correct it with a new invoice or an adjustment. An invoice with issued credit notes can't be voided, so stock never comes back twice.

## Returns to suppliers

Goods that go back to a supplier leave stock on the **supplier credit note** the supplier sends for them (**Credit notes** in the sidebar, *Supplier* tab, or **Return to supplier** on a posted stock receipt, which lists the receipt's items). Tick **Return from stock** on the line, pick the item and choose the **Leaves from** location.

When the credit note is posted, in the same transaction:

1. Each returned item must be a stocked item with enough on hand **at that location**; otherwise posting is refused. Several lines of one item are taken out together.
2. The goods leave at the item's **average cost** (the same `costOut` as a sale), so the average cost of what stays does not change. There is no limit per receipt: average cost needs no link to the receipt the goods came in on.
3. Each item is recorded as a `supplier_return` move with the credit note's id, and the entry is **Dr Accounts Payable** (what the supplier credits) **/ Cr Inventory** (the stock value that leaves).
4. The supplier usually credits the price that was paid, not today's average. The difference goes to the **Inventory adjustments** account: a credit when the supplier credits more than the stock value, a debit when less.

A returned line carries **no tax**, like the receipt the goods came in on; tax the supplier gives back goes on an ordinary line of the same credit note. For a foreign supplier the credit is converted to base currency as usual and compared with the stock value, which is always in base currency.

The credit note itself works as always: linked to a bill (a receipt's bill included) it settles that bill, otherwise it becomes supplier credit to apply or get refunded. So goods bought for cash can go back too: credit note, then supplier refund.

**Voiding** the credit note puts the goods back at the value they left at (a `supplier_return_void` move). Like voiding a receipt, that is allowed only while none of the items has moved since; after that, correct it with a stock adjustment. A receipt whose items were returned can no longer be voided, for the same reason.

## Weighted-average costing

All in `src/lib/inventory/costing.ts`, as pure functions:

- **In:** value added = quantity × unit cost, rounded half up to cents.
- **Out:** value removed = item value × quantity out ÷ quantity on hand, rounded half up to cents.
- **Last units:** when the quantity out equals everything on hand, all the remaining value goes with it, so an item with no stock always has no value and no stray cents.

Example:

| Step | Quantity | Value | Average |
|---|---|---|---|
| Receive 10 at 5.00 | 10 | 50.00 | 5.0000 |
| Receive 5 at 6.00 | 15 | 80.00 | 5.3333 |
| Sell 4: 80.00 × 4 ÷ 15 = 21.333… → **21.33** | 11 | 58.67 | 5.3336 |
| Sell 11, the last units: takes **58.67** | 0 | 0.00 | – |

When one document has several lines for the same item, each line is costed after the previous one (the `StockLedger` helper in `moves.ts` keeps the running totals).

## Reports and reconciliation

- **Stock on hand** (`/inventory`): every tracked item with its quantity per location, total on hand, average cost and value, plus a count of items below their reorder level and a filter to show only those.
- **Item movements** (on the item's page under Products & Services): every move of one item, oldest first, with the running quantity and value.
- **Inventory valuation** (`/reports/inventory-valuation`):
  - Stock per item and per location as of any date, rebuilt from the stock moves.
  - Compared with the Inventory account's GL balance on the same date.
  - The two must always match. The dashboard shows a badge and turns red if they don't.

The figures match because every move's value is posted to the Inventory account in the same transaction, and the Inventory account can't be touched any other way.

## How correctness is enforced

The service layer (`src/lib/inventory`) checks every rule and returns friendly errors. Triggers in `drizzle/0006_inventory_triggers.sql` enforce the core rules again, even for raw SQL.

- **Transactions.** Every stock document runs inside `runTx`. It locks the company row first, which also checks that the module is on and its accounts are set (`lockInventory`), then locks the items and the per-location stock rows `FOR UPDATE`. Two sales can't take the same last unit.
- **One writer for the caches.**
  - The trigger `stock_moves_bi` is the only code that updates `items.quantity_on_hand` and `items.inventory_value` (company-wide) and `item_stock` (per location).
  - It refuses moves that would make stock negative at a location or company-wide, or leave value on an item with no stock.
  - It refuses transfers that carry value.
  - Direct writes to the caches are refused.
- **Immutability.**
  - Stock moves can't be updated or deleted.
  - Posted receipts change only by being voided once.
  - Adjustments, transfers and their lines are immutable.
  - Items are never deleted.
- **Same company.** Items, locations, suppliers and accounts on a document must all belong to the document's company.
- **Control account.** Manual journal entries can't use the Inventory account; documents pass `allowControl`. `reverseEntry` refuses to reverse a document's entry directly, so it can only be undone through its document: voiding a receipt or invoice, or posting an adjustment.
- **Periods.** Stock documents need an open fiscal period, so a closed period's stock can't change.
- **Audit.** Every document writes an `audit_log` row naming the user, and every stock move records who made it.

## Code map

```
src/lib/features.ts                  per-company modules (hasFeature, requireFeature)
src/lib/catalog/items.ts             products & services, the track-stock switch
src/lib/inventory/
  module.ts        turn on/off, account settings, lockInventory, accountNet
  costing.ts       weighted-average maths, document numbers
  moves.ts         insertMoves, stock lookups, StockLedger, open-period check
  receipts.ts      stock receipts: draft, post, void
  adjustments.ts   adjustments, stock counts, opening stock
  transfers.ts     transfers between locations
  locations.ts     locations
  suppliers.ts     re-exports src/lib/purchasing/suppliers.ts
  reports.ts       valuation, item movements, dashboard summary
src/lib/purchasing/bills.ts          bills for receipts on Accounts Payable
src/lib/invoicing/invoices.ts        stocked invoice lines: COGS on issue, stock back on void
src/lib/invoicing/credit-notes.ts    returns to stock on credit notes
src/lib/purchasing/supplier-credits.ts   returns to suppliers on supplier credit notes
src/app/(app)/inventory/             pages (each uses inventoryContext(): 404 when the module is off)
src/app/actions/inventory.ts         server actions
drizzle/0006_inventory_triggers.sql  database guards (0013_credit_triggers.sql for returns, 0026_supplier_return_triggers.sql for returns to suppliers)
tests/                               service and raw-SQL guard tests
```

## Limits for now

- Inventory and COGS accounts are company-wide settings, not per item or category.
- Weighted-average costing only (no FIFO, no standard cost).
- Stock is valued in the base currency only. A receipt from a foreign-currency supplier is converted at the receipt's rate and must be on Accounts Payable (see [Multiple currencies](currencies.md)).
- A receipt can be voided only while its stock is untouched; after that, use an adjustment.
- One unit of measure per item (quantities may be fractional, such as 2.5 kg). There are no unit conversions, batches, lots or serial numbers.
