import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// A viewer can change nothing (server actions refuse them), and the screens
// must not offer what will be refused. This reads every page of the app and
// fails when one forgets. It can't prove a page hides the right things, only
// that the page thought about it; the server-side check is what counts.

const APP = path.resolve(__dirname, "../src/app/(app)");

/** Every route with a page, as its folder under the app ("" is the dashboard). */
function routes(dir = APP, prefix = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return routes(path.join(dir, e.name), prefix ? `${prefix}/${e.name}` : e.name);
    return e.name === "page.tsx" ? [prefix] : [];
  });
}
const source = (route: string) => readFileSync(path.join(APP, route, "page.tsx"), "utf8");

/** Folders whose page only enters or changes something. */
const WRITE_SEGMENTS = ["new", "edit", "import", "apply-credit", "spend", "receive", "count"];
/** The same, for pages not named that way. */
const WRITE_ROUTES = ["settings/opening-balances/accounts"];
/** Not part of a company's books: first-run setup, the no-company page and the message itself. */
const EXEMPT = ["setup", "welcome", "view-only"];

const isWriteRoute = (route: string) => WRITE_SEGMENTS.includes(route.split("/").at(-1)!) || WRITE_ROUTES.includes(route);

/** A link to a page that enters or changes something. */
const WRITE_LINK = new RegExp(`href=\\{?[\`"][^\`"]*/(${[...WRITE_SEGMENTS, ...WRITE_ROUTES].join("|")})[\`"?]`);
/** A form or action button (components are named for what they are), or a server action used directly. */
const ACTION = /<(?!PrintButton\b)([A-Z]\w*(Form|Forms|Actions|Button)|StatementTable|Workspace)\b|@\/app\/actions\//;
/** The page looked at the role: `canWrite` from the context, or a narrower `can(role, ...)`. */
const ROLE_CHECK = /\bcanWrite\b|\bcan\(role\b/;
const WRITE_CONTEXT = /\b(writeContext|inventoryWriteContext|bankingWriteContext|multiCurrencyWriteContext)\(/;

describe("view-only access", () => {
  const all = routes().filter((r) => !EXEMPT.includes(r));

  it("finds the app's pages", () => {
    expect(all.length).toBeGreaterThan(90);
    expect(all).toContain("invoices/new");
    expect(all).toContain("");
  });

  it("sends viewers away from every page that only enters or changes something", () => {
    const open = all.filter(isWriteRoute).filter((r) => !WRITE_CONTEXT.test(source(r)));
    expect(open, "these pages must use writeContext(), inventoryWriteContext(), bankingWriteContext() or multiCurrencyWriteContext()").toEqual([]);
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

  // Banking is behind one switch (src/lib/banking/enabled.ts): its pages answer 404 through their context.
  it("keeps every banking page behind the banking switch", () => {
    const banking = all.filter((r) => r === "banking" || r.startsWith("banking/"));
    expect(banking.length).toBeGreaterThan(5);
    const open = banking.filter((r) => !/\b(bankingContext|bankingWriteContext)\(/.test(source(r)));
    expect(open, "these pages must use bankingContext() or bankingWriteContext()").toEqual([]);
  });

  // So is inventory (src/lib/inventory/enabled.ts): `inventoryContext()` answers 404 while it is off.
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
});
