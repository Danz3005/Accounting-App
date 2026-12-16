# Multiple currencies

Foreign-currency customers, suppliers and cash accounts, exchange gains and losses, and month-end revaluation. The books themselves always stay in the base currency.

**Code:** `src/lib/currency`, triggers in `drizzle/0017_currency_triggers.sql`

[← Back to the README](../README.md) · [All guides](../README.md#guides)

> **Switched off for now.** `MULTI_CURRENCY_ENABLED` in `src/lib/currency/enabled.ts` is `false`, so the app is single-currency: Settings → Currencies and Revaluation answer 404 and are out of the menus, the currency actions are refused, and no form offers a currency (customers, suppliers and their documents are all in the base currency). Set it to `true` to bring everything back; nothing else needs to change. The tables, the triggers, `src/lib/currency` and its tests are untouched, so what follows still describes how it works.
>
> While it is off, a company that already has foreign customers, suppliers or documents keeps them, and the library still books them correctly, but it can't add rates or revalue. Nothing is migrated or deleted.

A company keeps its books in one **base currency**. It can also invoice, be billed and hold cash or bank accounts in other currencies. Nothing changes for a company that never adds one.

- **The ledger stays in the base currency.** Debits and credits are always base amounts, so the trial balance, P&L, balance sheet and cash flow work as before. A foreign document keeps its own amounts, the **rate it was booked at** and its **base value**; changing the rate table later never changes a posted document.
- **Currencies and rates** (Settings → Currencies): add the currencies you use, then type rates per currency and date. A rate is how many units of the base currency one unit of the foreign currency is worth, with up to 8 decimals. A document proposes the latest rate on or before its date; you can type another on the document.
- **Exchange accounts:** *Exchange Gains and Losses* (4910, realised) and *Unrealised Exchange Gains and Losses* (4920) are created when the first currency is added, or pick your own on the same page.
- **Customers and suppliers** each have one currency, chosen when they are created. It can't change once they have documents; create a second customer or supplier for another currency.
- **Invoices, credit notes, bills and supplier credit notes** are in that currency, with the same rounding as always. Posting converts each revenue or expense account and the tax at the document's rate; a cent of rounding goes to the largest line, so the entry balances and the receivable or payable equals the base total exactly.
  - A draft with no rate takes the rate table's when it is issued (this is how recurring drafts work).
  - A credit note for an invoice uses that invoice's rate, so crediting an invoice makes no exchange difference. A supplier credit note for a bill uses the bill's rate in the same way.
  - Catalog prices and the cost of goods sold stay in the base currency.
- **Payments** go into (or out of) an account in the document's currency or in the base currency.
  - Same currency: confirm the rate. Base-currency account: type the base amount that actually moved; the rate follows from it.
  - The difference between what the money was worth and what the invoices or bills were booked at is the **realised exchange gain or loss**, posted in the payment's entry. Part payments take their share of the booked value and the last one takes what is left, so Accounts Receivable and Payable return to zero exactly.
  - Unapplied customer credit stays in Accounts Receivable at the payment's own rate. Applying it later to an invoice booked at another rate posts only that difference; a refund posts the difference to the refund's rate. Supplier credit works the same way in Accounts Payable.
  - Voids are mirror reversals and never create an exchange difference.
- **Stock receipts** from a foreign supplier have unit costs in their currency and are valued in base at the receipt's rate. They always go on Accounts Payable (they become a bill) and are paid with a supplier payment.
- **Foreign cash accounts** (`setAccountCurrency` in `src/lib/currency/currencies.ts`; there is no screen for it while currencies are off): a postable, non-control asset account other than Accounts Receivable, with no entries yet. It becomes a cash account, and every line on it keeps the foreign amount next to its base value.
  - In a journal entry, a line on a foreign account has an extra *Amount in EUR* field. A transfer between currencies is one entry with both amounts.
- **Revaluation** (**Revaluation** in the sidebar → New), usually at month end: per currency it shows the foreign balance, the rate, the value in the books and the adjustment.
  - Open receivables and payables are adjusted against the unrealised account on the date and **undone the next day**, so documents keep their booked rates and settlement gains stay exact.
  - Foreign cash accounts are adjusted and not undone: the balance keeps its new value. Their revaluation lines name the account (`fx_revaluation_lines.account_id`; the stored kind is still `bank`).
  - Both dates need an open period. A revaluation is dated after the last one, and only the latest can be voided.
- **Reports:** company-wide reports are in the base currency. Aged receivables and payables count foreign documents at their booked value, show the foreign balance beside it and show a revaluation as its own line on the day it applies; a customer's or supplier's own page is in their currency. CSV exports gain currency, rate and base amount columns.
- **Limits:** every currency is rounded to 2 decimals. A payment's account is in the document's currency or the base currency, not a third one. A base-currency customer can't pay straight into a foreign account (record the receipt, then a transfer). Manual journal entries can't post foreign amounts to Accounts Receivable or Payable. Rates are typed in, never downloaded.
- Database triggers (`drizzle/0017_currency_triggers.sql`; supplier credit in `drizzle/0021_supplier_credit_triggers.sql`) enforce the same rules, even for raw SQL.
