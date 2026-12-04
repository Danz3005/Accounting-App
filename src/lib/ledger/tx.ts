import type { Executor, Tx } from "@/db";
import { findMysqlError, translateDbError } from "./errors";

const DEADLOCK = 1213;
const MAX_ATTEMPTS = 4;

/**
 * Runs fn in a transaction. InnoDB may abort a transaction with a deadlock
 * under concurrency; that is safe to retry, so a top-level transaction is
 * retried a few times.
 *
 * Called with a transaction already open, fn simply joins it (no
 * savepoint): a deadlock rolls back the whole outer transaction, and the
 * outer runTx is the one that retries. Database rule violations are
 * translated into LedgerErrors.
 */
export async function runTx<T>(db: Executor, fn: (tx: Tx) => Promise<T>): Promise<T> {
  if ("rollback" in db) {
    try {
      return await fn(db as Tx);
    } catch (err) {
      if (findMysqlError(err)?.errno === DEADLOCK) throw err; // let the outer runTx retry
      translateDbError(err);
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction(fn);
    } catch (err) {
      if (attempt < MAX_ATTEMPTS && findMysqlError(err)?.errno === DEADLOCK) {
        await new Promise((r) => setTimeout(r, attempt * 15 + Math.random() * 25));
        continue;
      }
      translateDbError(err);
    }
  }
}
