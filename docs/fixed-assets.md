# Fixed assets

The register of equipment, vehicles and other long-lived assets, and their depreciation.

**Code:** `src/lib/assets`, triggers in `drizzle/0028_fixed_asset_triggers.sql`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

Fixed assets are for every company; there is nothing to switch on. The register is a **subledger**: it lists the assets behind the balances of the asset and accumulated depreciation accounts, and it posts one thing only, depreciation.

- **Asset classes** (**Fixed assets** in the sidebar, *Asset classes* tab; owners and accountants) group assets that are depreciated alike: "Office equipment, 20% a year".
  - A class has a **yearly rate** in percent (0 for assets that are not depreciated, such as land) and three accounts: the **asset account** its cost sits on, the **accumulated depreciation** account (an asset account with a credit balance) and the **depreciation expense** account.
  - All three are active, postable, in the base currency, never a control account and never Accounts Receivable. The cost and accumulated depreciation accounts are assets and must differ; the expense account is an expense. Classes may share accounts.
  - The rate and the accounts are fixed once an asset of the class has been depreciated. For new terms, add a new class and make the old one inactive. An inactive class takes no new assets.
- **Assets** (**Fixed assets** in the sidebar, then *New asset*, which opens as a pop-up over the register): a name, a tag or serial number, the class, the date bought and the cost.
  - **Adding an asset posts nothing.** The purchase is already in the books, or should be: a bill line or a journal entry on the class's asset account.
  - An asset brought over from another system also takes the **depreciation already charged** there and the month to **depreciate here from**.
  - The class, cost and dates can change until the asset is depreciated; the name, reference and notes always. An asset no run ever charged can be deleted.
- **Depreciation** is straight line on cost: by the end of month *n* (counted from the month depreciation starts) an asset has lost `cost × rate × n ÷ 12`, rounded half up to cents, and never more than its cost less what was charged elsewhere.
  - A **depreciation run** (**Fixed assets** in the sidebar, *Depreciation runs* tab, then *New run*) brings every asset up to a month end. It charges each asset the difference between that figure and what earlier runs charged, so a month that was skipped, an asset entered late and the last odd cents are all caught up by the next run. Run it every month, or once a year.
  - A run posts one journal entry on its date: **Dr depreciation expense / Cr accumulated depreciation**, one line per account. Runs are numbered without gaps (DEP-0001…), dated the last day of a month, after the last run, in an open period.
  - The page shows what a run will charge, asset by asset, before it is posted. A run with nothing to charge is refused.
  - Posted runs are immutable. **Only the latest run can be voided**: its entry is reversed on the run's own date and the next run charges those months again. A run's entry can't be reversed from the journal.
- **Selling or scrapping an asset** (on the asset's page): type the disposal date. The asset leaves the register on that date and is not depreciated from that month on (the month of disposal is not charged, so it can't be a month a run already charged). A disposal can be undone.
  - **Nothing is posted.** Record the sale as a journal entry: debit the money received and the accumulated depreciation, credit the cost, and put the difference to a gain or loss account.
- **The register agrees with the ledger** when purchases and sales are in the books. The register page and the schedule compare, per account, the cost and accumulated depreciation of the assets held with the ledger balance on that date, and list the accounts that differ. A difference means a purchase or a sale is in one place and not the other; it is shown, never corrected automatically.
- **Fixed asset schedule** (**Fixed asset schedule** in the sidebar) for a calendar year, per class: opening net book value + additions − depreciation − disposals = closing net book value.
  - Additions are assets bought in the year, at cost less any depreciation brought over with them. Disposals are the net book value of the assets that left.
  - It is rebuilt from the register as of the year: a void run counts nowhere, and what happened later does not change an earlier year.
- Both the register and the schedule export to CSV.

## How correctness is enforced

- `postDepreciationRun` and `voidDepreciationRun` run inside `runTx` with the company row locked and post through `createEntry` / `reverseEntry`, like every other document. `documentOwningEntry` names the run, so `reverseEntry` refuses its entries.
- The triggers repeat the rules for raw SQL: class accounts, fixed terms after depreciation, runs born posted on a month end with their posted entry and dated after the last, only the latest voided and only with the reversal of its entry, lines immutable, an asset never charged below zero, nothing deleted.

## Limits for now

- Straight line on cost only: no reducing balance, no residual value, no useful life in years (use the rate: 5 years is 20%).
- One rate per class; an asset has no rate of its own.
- A sale is a journal entry; the app does not post the disposal or work out the gain or loss.
- No revaluation, impairment or part disposal of an asset.
- Depreciation counts whole months, from the month of purchase to the month before disposal.
