/**
 * The Inventory module is switched off for now: stock receipts, locations,
 * transfers, adjustments, stock counts and the valuation report. Set this to
 * `true` to bring it back; nothing else needs to change.
 *
 * Off means no company can use it, whatever its `company_features` row says:
 * no menu entry, every inventory page answers 404 (`inventoryContext()`), the
 * stock server actions are refused, setup and Settings → Features don't offer
 * it and the inventory exports answer 404. The product & service catalog
 * stays (it is for every company), without "Track stock".
 *
 * The tables, triggers, `src/lib/inventory` and its tests are untouched: the
 * library still reads `company_features` (`hasFeature`), so a company that
 * had the module on keeps its stock rules, only without the screens.
 *
 * This file imports nothing, so client components can read it too.
 */
export const INVENTORY_ENABLED: boolean = false;

/** The message a refused inventory action shows. */
export const INVENTORY_OFF_MESSAGE = "Inventory is switched off for now.";
