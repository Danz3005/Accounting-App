import { sql } from "drizzle-orm";

// What settles bills, and what is left as supplier credit. Shared by bills,
// supplier payments, supplier credit notes, supplier refunds and the payables
// checks.
//
// paid(bill)       = allocations from posted supplier payments + allocations
//                    from posted supplier credit notes
// unused(payment)  = amount - its allocations - its posted refunds
// unused(credit)   = total  - its allocations - its posted refunds
// Allocations of a void payment or credit note no longer count.

/** Amount settled per bill (correlated on `bills.id`). */
export const billPaidSql = sql<string>`(COALESCE((
  SELECT SUM(spa.amount) FROM supplier_payment_allocations spa
  JOIN supplier_payments sp ON sp.id = spa.payment_id
  WHERE spa.bill_id = bills.id AND sp.status = 'posted'), 0) + COALESCE((
  SELECT SUM(sca.amount) FROM supplier_credit_allocations sca
  JOIN supplier_credits sc ON sc.id = sca.credit_id
  WHERE sca.bill_id = bills.id AND sc.status = 'posted'), 0))`;

/** Unused credit per supplier payment (correlated on `supplier_payments.id`; what 0 means for void ones is up to the caller). */
export const supplierPaymentUnusedSql = sql<string>`(supplier_payments.amount - COALESCE((
  SELECT SUM(spa.amount) FROM supplier_payment_allocations spa WHERE spa.payment_id = supplier_payments.id), 0) - COALESCE((
  SELECT SUM(r.amount) FROM supplier_refunds r WHERE r.payment_id = supplier_payments.id AND r.status = 'posted'), 0))`;

/** Unused credit per supplier credit note (correlated on `supplier_credits.id`). */
export const supplierCreditUnusedSql = sql<string>`(supplier_credits.total - COALESCE((
  SELECT SUM(sca.amount) FROM supplier_credit_allocations sca WHERE sca.credit_id = supplier_credits.id), 0) - COALESCE((
  SELECT SUM(r.amount) FROM supplier_refunds r WHERE r.credit_id = supplier_credits.id AND r.status = 'posted'), 0))`;

// The same in base currency: the booked value settled and the value unused.
// For base-currency suppliers these equal the amounts above.

/** Booked base value settled per bill (correlated on `bills.id`). */
export const billPaidBaseSql = sql<string>`(COALESCE((
  SELECT SUM(spa.base_amount) FROM supplier_payment_allocations spa
  JOIN supplier_payments sp ON sp.id = spa.payment_id
  WHERE spa.bill_id = bills.id AND sp.status = 'posted'), 0) + COALESCE((
  SELECT SUM(sca.base_amount) FROM supplier_credit_allocations sca
  JOIN supplier_credits sc ON sc.id = sca.credit_id
  WHERE sca.bill_id = bills.id AND sc.status = 'posted'), 0))`;

/** Base value of a supplier payment's unused credit (correlated on `supplier_payments.id`). */
export const supplierPaymentUnusedBaseSql = sql<string>`(supplier_payments.base_amount - COALESCE((
  SELECT SUM(spa.source_base_amount) FROM supplier_payment_allocations spa WHERE spa.payment_id = supplier_payments.id), 0) - COALESCE((
  SELECT SUM(r.source_base_amount) FROM supplier_refunds r WHERE r.payment_id = supplier_payments.id AND r.status = 'posted'), 0))`;

/** Base value of a supplier credit note's unused credit (correlated on `supplier_credits.id`). */
export const supplierCreditUnusedBaseSql = sql<string>`(supplier_credits.base_total - COALESCE((
  SELECT SUM(sca.source_base_amount) FROM supplier_credit_allocations sca WHERE sca.credit_id = supplier_credits.id), 0) - COALESCE((
  SELECT SUM(r.source_base_amount) FROM supplier_refunds r WHERE r.credit_id = supplier_credits.id AND r.status = 'posted'), 0))`;
