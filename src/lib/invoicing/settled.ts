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
