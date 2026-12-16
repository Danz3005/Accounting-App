import type { ReactNode } from "react";

/**
 * SupplierPayments section. The modal slot shows "Pay supplier" as pop-ups over the list when opened from it
 * (intercepted routes in @modal, like invoices); opened directly, they are ordinary pages.
 */
export default function SupplierPaymentsLayout({ children, modal }: { children: ReactNode; modal: ReactNode }) {
  return (
    <>
      {children}
      {modal}
    </>
  );
}
