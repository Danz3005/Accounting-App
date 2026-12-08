/**
 * Banking screens are switched off for now: bank accounts, statement imports,
 * matching, reconciliation and spend / receive money. Set this to `true` to
 * bring them back; nothing else needs to change.
 *
 * Off means the app offers none of it: no menu entry, every page under
 * /banking answers 404 (`bankingContext()`), banking server actions are
 * refused and the bank exports answer 404. The tables, triggers, `src/lib/banking` and its
 * tests are untouched, and the rows a company already has stay: the cash flow
 * statement still reads `bank_accounts` to know which accounts are cash.
 *
 * This file imports nothing, so client components can read it too.
 */
export const BANKING_ENABLED: boolean = false;

/** The message a refused banking action shows. */
export const BANKING_OFF_MESSAGE = "Banking is switched off for now.";
