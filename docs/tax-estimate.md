# Tax & zakat estimate

A calculator for a sole proprietor in Malaysia: the year's profit, zakat, personal tax reliefs, and the tax left to pay after the zakat rebate.

**Code:** `src/lib/tax-estimate` (`reliefs.ts` is the list to update each year)

[← Back to the README](../README.md) · [All guides](../README.md#guides)

It is **an estimate only**. It posts nothing, no report reads it, and it is not a tax return. It has nothing to do with sales tax (see [Sales tax](tax.md)).

**Tax & zakat estimate** in the sidebar, for a calendar year:

1. **Profit before zakat and tax** is the year's net profit from the profit & loss (1 January to 31 December). It is read from the books every time, never saved.
2. **Zakat due** = profit × the rate you type, rounded half up to cents. A loss gives no zakat.
3. **Reliefs** (section A): 25 items, each up to its limit. Everyone gets the first (9,000). For the others type what was spent, or a number:
   - children are a number of children times a fixed amount;
   - the mother and father reliefs are shared equally by everyone claiming them: type how many people claim;
   - item 2 is claimed one way or the other (medical expenses for parents, or the mother and father reliefs): the option worth more counts;
   - items 6 to 9 (serious disease, fertility treatment, vaccination, medical examination) share one limit, taken in that order.
4. **Chargeable income** = profit − reliefs, before zakat. Zero or less means no tax.
5. **Tax charged** is typed. Income tax rates change every year, so the app keeps no rate table: work the tax out from the current one. The page shows how (78,000 in a band where the first 70,000 is charged 4,400 and the rest 21% gives 4,400 + 1,680 = 6,080).
6. **Tax to pay** = tax charged − zakat and fitrah already paid, never below zero.

- What is typed is saved per company and year (`tax_estimates`), with an audit row. Viewers see the estimate without the Save button.
- The same pure function (`estimateTax`) runs in the browser as figures are typed and on the server when saved.

## Limits

- **The reliefs and limits are the ones in the workbook this was taken from, which does not say which year of assessment they are for.** They change with every budget. Check them against the current LHDN list; they are all in `src/lib/tax-estimate/reliefs.ts`.
- One estimate per company and year, for one person: a partnership or a company (Sdn Bhd) is taxed differently.
- No rate table, no instalments (CP500), no other income, no tax rebates other than zakat.
