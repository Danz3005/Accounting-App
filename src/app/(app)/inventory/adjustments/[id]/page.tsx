import Link from "next/link";
import { inventoryContext } from "@/lib/context";
import { formatQty, getAdjustment } from "@/lib/inventory";
import { orNotFound, parseId } from "@/lib/load";
import { formatDate } from "@/lib/dates";
import { money } from "@/lib/money";
import { Amount, Card, PageHeader, td, tdRight, th, thRight, rowClickable, rowLink, BoxTitle } from "@/components/ui";

export const metadata = { title: "Stock adjustment" };

const KIND = { adjustment: "Stock adjustment", count: "Stock count", opening: "Opening stock" } as const;

const signed = (q: string) => `${money(q).gt(0) ? "+" : ""}${formatQty(q)}`;

export default async function AdjustmentPage({ params }: PageProps<"/inventory/adjustments/[id]">) {
  const { db, companyId } = await inventoryContext();
  const id = parseId((await params).id);
  const a = await orNotFound(getAdjustment(db, companyId, id));
  const isCount = a.kind === "count";

  return (
    <>
      <PageHeader
        back={{ href: "/inventory/adjustments", label: "Stock adjustments" }}
        title={`${KIND[a.kind]} ${a.label}`}
        subtitle={`${a.locationName} · ${formatDate(a.adjustmentDate)}`}
      />
      <div className="mb-4 rounded-md border border-neutral-200 bg-white px-4 py-3 text-sm text-neutral-700">
        {a.journalEntry ? (
          <>
            Posted as{" "}
            <Link href={`/journal/${a.journalEntry.id}`} className="font-medium underline">
              entry #{a.journalEntry.entryNumber}
            </Link>
            {a.offsetAccount && ` against ${a.offsetAccount.code} ${a.offsetAccount.name}`}.
          </>
        ) : a.offsetAccountId === null ? (
          "Opening stock already in the ledger: no journal entry was posted."
        ) : (
          "The value did not change, so no journal entry was needed."
        )}{" "}
        Adjustments cannot be edited; post another one to correct it.
      </div>

      <Card className="mb-6 p-4 text-sm">
        <span className="text-[13px] text-slate-600">Reason</span>
        <p className="mt-0.5">{a.reason}</p>
      </Card>

      <BoxTitle>Items</BoxTitle>
      <Card className="overflow-x-auto">
        <table className="w-full">
          <thead className="border-b border-slate-200">
            <tr>
              <th className={th}>Item</th>
              {isCount && <th className={thRight}>Expected</th>}
              {isCount && <th className={thRight}>Counted</th>}
              <th className={thRight}>Change</th>
              <th className={thRight}>Value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-neutral-100">
            {a.lines.map((l) => (
              <tr key={l.id} className={rowClickable}>
                <td className={td}>
                  <Link href={`/items/${l.itemId}`} className={`hover:underline ${rowLink}`}>
                    {l.itemName}
                  </Link>
                  {l.sku && <span className="ml-2 text-xs text-neutral-500">{l.sku}</span>}
                </td>
                {isCount && <td className={`${tdRight} tabular-nums`}>{l.expectedQuantity ? formatQty(l.expectedQuantity) : ""}</td>}
                {isCount && <td className={`${tdRight} tabular-nums`}>{l.countedQuantity ? formatQty(l.countedQuantity) : ""}</td>}
                <td className={`${tdRight} tabular-nums ${money(l.quantity).lt(0) ? "text-red-700" : "text-emerald-700"}`}>
                  {signed(l.quantity)} <span className="text-xs text-neutral-500">{l.unit}</span>
                </td>
                <td className={tdRight}>
                  <Amount value={l.value} />
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="border-t border-neutral-200">
            <tr>
              <td colSpan={isCount ? 4 : 2} className={`${tdRight} font-semibold`}>
                Value change
              </td>
              <td className={`${tdRight} font-semibold`}>
                <Amount value={a.valueChange} />
              </td>
            </tr>
          </tfoot>
        </table>
      </Card>
    </>
  );
}
