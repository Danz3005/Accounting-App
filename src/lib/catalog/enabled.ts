/**
 * The product & service catalog is switched off for now: the code, the
 * `items` table and its tests stay, but the app offers none of it. The menu
 * entry and the item picker on invoice lines are gone, the pages under
 * /items answer 404 (`catalogContext()` in src/lib/context.ts), the item
 * actions, the item import and the item export are refused.
 *
 * Inventory needs the catalog (stocked items are catalog items): switch this
 * back on before `INVENTORY_ENABLED`.
 *
 * Set to `true` to bring it back. This file imports nothing, so client
 * components can read it too.
 */
export const CATALOG_ENABLED: boolean = false;

export const CATALOG_OFF_MESSAGE = "Products & services are switched off for now.";
