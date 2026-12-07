import { sql } from "drizzle-orm";

// What settles invoices, and what is left as customer credit. Shared by
// invoices, payments, credit notes, refunds and the receivables checks.
//
// settled(invoice) = allocations from posted payments + allocations from
//                    issued credit notes
// unused(payment)  = amount - its allocations - its posted refunds
// unused(credit)   = total  - its allocations - its posted refunds
// Allocations of a void payment or credit note no longer count.

/** Amount settled per invoice (correlated on `invoices.id`). */
export const invoiceSettledSql = sql<string>`(COALESCE((
  SELECT SUM(pa.amount) FROM payment_allocations pa
  JOIN customer_payments cp ON cp.id = pa.payment_id
  WHERE pa.invoice_id = invoices.id AND cp.status = 'posted'), 0) + COALESCE((
  SELECT SUM(ca.amount) FROM credit_note_allocations ca
  JOIN credit_notes cn ON cn.id = ca.credit_note_id
  WHERE ca.invoice_id = invoices.id AND cn.status = 'issued'), 0))`;

/** Unused credit per payment (correlated on `customer_payments.id`; 0 meaning for void ones is up to the caller). */
export const paymentUnusedSql = sql<string>`(customer_payments.amount - COALESCE((
  SELECT SUM(pa.amount) FROM payment_allocations pa WHERE pa.payment_id = customer_payments.id), 0) - COALESCE((
  SELECT SUM(r.amount) FROM customer_refunds r WHERE r.payment_id = customer_payments.id AND r.status = 'posted'), 0))`;

/** Unused credit per credit note (correlated on `credit_notes.id`). */
export const creditNoteUnusedSql = sql<string>`(credit_notes.total - COALESCE((
  SELECT SUM(ca.amount) FROM credit_note_allocations ca WHERE ca.credit_note_id = credit_notes.id), 0) - COALESCE((
  SELECT SUM(r.amount) FROM customer_refunds r WHERE r.credit_note_id = credit_notes.id AND r.status = 'posted'), 0))`;

// The same in base currency: the booked value settled and the value unused.
// For base-currency customers these equal the amounts above.

/** Booked base value settled per invoice (correlated on `invoices.id`). */
export const invoiceSettledBaseSql = sql<string>`(COALESCE((
  SELECT SUM(pa.base_amount) FROM payment_allocations pa
  JOIN customer_payments cp ON cp.id = pa.payment_id
  WHERE pa.invoice_id = invoices.id AND cp.status = 'posted'), 0) + COALESCE((
  SELECT SUM(ca.base_amount) FROM credit_note_allocations ca
  JOIN credit_notes cn ON cn.id = ca.credit_note_id
  WHERE ca.invoice_id = invoices.id AND cn.status = 'issued'), 0))`;

/** Base value of a payment's unused credit (correlated on `customer_payments.id`). */
export const paymentUnusedBaseSql = sql<string>`(customer_payments.base_amount - COALESCE((
  SELECT SUM(pa.source_base_amount) FROM payment_allocations pa WHERE pa.payment_id = customer_payments.id), 0) - COALESCE((
  SELECT SUM(r.source_base_amount) FROM customer_refunds r WHERE r.payment_id = customer_payments.id AND r.status = 'posted'), 0))`;

/** Base value of a credit note's unused credit (correlated on `credit_notes.id`). */
export const creditNoteUnusedBaseSql = sql<string>`(credit_notes.base_total - COALESCE((
  SELECT SUM(ca.source_base_amount) FROM credit_note_allocations ca WHERE ca.credit_note_id = credit_notes.id), 0) - COALESCE((
  SELECT SUM(r.source_base_amount) FROM customer_refunds r WHERE r.credit_note_id = credit_notes.id AND r.status = 'posted'), 0))`;
