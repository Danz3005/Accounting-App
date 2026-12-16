import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A viewer can change nothing (server actions refuse them), and the screens
// must not offer what will be refused. This reads every page of the app and
// fails when one forgets. It can't prove a page hides the right things, only
// that the page thought about it; the server-side check is what counts.

const APP = path.resolve(__dirname, "../src/app/(app)");

/** Every route with a page, as its folder under the app ("" is the dashboard). Pop-up slots (@modal) included. */
function routes(dir = APP, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return routes(path.join(dir, e.name), prefix ? `${prefix}/${e.name}` : e.name);
    return e.name === "page.tsx" ? [prefix] : [];
  });
}
/** A page in a pop-up slot: it shows another route's page over a list, so that page's checks are the ones that count. */
const inSlot = (route: string) => route.split("/").some((segment) => segment.startsWith("@"));
/**
 * A page's source, plus the shared file it renders when the page and its pop-up share one: `content`, or
 * `form-page` (a New form, whose own address shows its list with the form in a pop-up).
 */
const source = (route: string) => {
  const page = readFileSync(path.join(APP, route, "page.tsx"), "utf8");
  const shared = /from "(\.{1,2}\/[^"]*(?:content|form-page))"/.exec(page);
  return shared ? page + readFileSync(path.join(APP, route, `${shared[1]}.tsx`), "utf8") : page;
};

/** Folders whose page only enters or changes something. */
const WRITE_SEGMENTS = ["new", "edit", "import", "apply-credit", "count"];
/** The same, for pages not named that way. */
const WRITE_ROUTES = ["settings/opening-balances/accounts"];
/** Not part of a company's books: first-run setup, the no-company page and the message itself. */
const EXEMPT = ["setup", "welcome", "view-only"];

const isWriteRoute = (route: string) => WRITE_SEGMENTS.includes(route.split("/").at(-1)!) || WRITE_ROUTES.includes(route);

/** A link to a page that enters or changes something. */
const WRITE_LINK = new RegExp(`href=\\{?[\`"][^\`"]*/(${[...WRITE_SEGMENTS, ...WRITE_ROUTES].join("|")})[\`"?]`);
/** A form or action button (components are named for what they are), or a server action used directly. */
const ACTION = /<(?!PrintButton\b|FilterForm\b)([A-Z]\w*(Form|Forms|Actions|Button)|StatementTable|Workspace)\b|@\/app\/actions\//;
/** The page looked at the role: `canWrite` from the context, or a narrower `can(role, ...)`. */
const ROLE_CHECK = /\bcanWrite\b|\bcan\(role\b/;
const WRITE_CONTEXT = /\b(writeContext|inventoryWriteContext|multiCurrencyWriteContext|catalogWriteContext)\(/;

describe("view-only access", () => {
  const all = routes().filter((r) => !EXEMPT.includes(r) && !inSlot(r));
  const slots = routes().filter(inSlot);

  it("finds the app's pages", () => {
    expect(all.length).toBeGreaterThan(90);
    expect(all).toContain("invoices/new");
    expect(all).toContain("");
  });

  // "New ..." (or a settings gear) opened from a list is the same page in a pop-up (an intercepted `(.)new` route): it
  // must render that page or its shared content, so the page's own checks still apply. The slot's other pages show nothing.
  it("shows only the real page in each pop-up", () => {
    expect(slots.length).toBeGreaterThan(20);
    const intercepted = slots.filter((r) => r.includes("/(.)"));
    expect(intercepted.length).toBeGreaterThan(8);
    const wrong = intercepted.filter((r) => {
      // "invoices/@modal/(.)recurring/new" shows "invoices/recurring/new", imported from "../../../recurring/new/page".
      const target = r.split("/(.)")[1];
      const up = "../".repeat(target.split("/").length + 1);
      return !["page", "content", "form-page"].some((file) => source(r).includes(`from "${up}${target}/${file}"`));
    });
    expect(wrong, "these pop-ups must render the page they intercept (../../new/page, content or form-page)").toEqual([]);
    const others = slots.filter((r) => !intercepted.includes(r)).filter((r) => !/return null;/.test(source(r)));
    expect(others, "a pop-up slot's own pages show nothing").toEqual([]);
  });

  it("sends viewers away from every page that only enters or changes something", () => {
    const open = all.filter(isWriteRoute).filter((r) => !WRITE_CONTEXT.test(source(r)));
    expect(open, "these pages must use writeContext(), inventoryWriteContext(), multiCurrencyWriteContext() or catalogWriteContext()").toEqual([]);
  });

  it("keeps the view-only redirect off pages that are for reading", () => {
    const closed = all.filter((r) => !isWriteRoute(r)).filter((r) => WRITE_CONTEXT.test(source(r)));
    expect(closed, "these pages can be read by a viewer, so they must use ledgerContext()").toEqual([]);
  });

  it("checks the role on every page that offers a change", () => {
    const unchecked = all
      .filter((r) => !isWriteRoute(r))
      .filter((r) => {
        const s = source(r);
        return (WRITE_LINK.test(s) || ACTION.test(s)) && !ROLE_CHECK.test(s);
      });
    expect(unchecked, "these pages show a write link, form or action without looking at canWrite").toEqual([]);
  });

  // Inventory is behind one switch (src/lib/inventory/enabled.ts): `inventoryContext()` answers 404 while it is off.
  it("keeps every inventory page behind the inventory switch", () => {
    const inventory = all.filter(
      (r) => r === "inventory" || r.startsWith("inventory/") || r === "reports/inventory-valuation",
    );
    expect(inventory.length).toBeGreaterThan(10);
    const open = inventory.filter((r) => !/\b(inventoryContext|inventoryWriteContext)\(/.test(source(r)));
    expect(open, "these pages must use inventoryContext() or inventoryWriteContext()").toEqual([]);
  });

  // And multiple currencies (src/lib/currency/enabled.ts).
  it("keeps every currency page behind the currency switch", () => {
    const currency = all.filter(
      (r) => r === "settings/currencies" || r === "revaluation" || r.startsWith("revaluation/"),
    );
    expect(currency.length).toBe(4);
    const open = currency.filter((r) => !/\b(multiCurrencyContext|multiCurrencyWriteContext)\(/.test(source(r)));
    expect(open, "these pages must use multiCurrencyContext() or multiCurrencyWriteContext()").toEqual([]);
  });

  // And the product & service catalog (src/lib/catalog/enabled.ts).
  it("keeps every product & service page behind the catalog switch", () => {
    const catalog = all.filter((r) => r === "items" || r.startsWith("items/"));
    expect(catalog.length).toBe(4);
    const open = catalog.filter((r) => !/\b(catalogContext|catalogWriteContext)\(/.test(source(r)));
    expect(open, "these pages must use catalogContext() or catalogWriteContext()").toEqual([]);
  });
});
