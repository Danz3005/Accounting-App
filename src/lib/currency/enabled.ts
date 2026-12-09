/**
 * Multiple currencies are switched off for now: foreign currencies, the rate
 * table, foreign-currency customers, suppliers and cash accounts, and
 * revaluation. Set this to `true` to bring them back; nothing else needs to
 * change.
 *
 * Off means the app offers none of it: `ledgerContext()` reports no foreign
 * currency (so no form offers one and the Revaluation menu entry is gone),
 * Settings → Currencies and every page under /revaluation answer 404
 * (`multiCurrencyContext()` in src/lib/context.ts), and the currency server actions are refused.
 *
 * The tables, triggers, `src/lib/currency` and its tests are untouched, and
 * the rows a company already has stay: a document already in a foreign
 * currency keeps its rate and base value, and the library still settles it.
 *
 * This file imports nothing, so client components can read it too.
 */
export const MULTI_CURRENCY_ENABLED: boolean = false;

/** The message a refused currency action shows. */
export const MULTI_CURRENCY_OFF_MESSAGE = "Multiple currencies are switched off for now.";
