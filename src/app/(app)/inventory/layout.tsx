import type { ReactNode } from "react";

/**
 * Inventory section. The modal slot shows new stock receipts, adjustments, transfers and "Inventory settings" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function InventoryLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
