export type LedgerErrorCode =
  | "VALIDATION"
  | "NOT_FOUND"
  | "UNBALANCED"
  | "IMMUTABLE"
  | "PERIOD_CLOSED"
  | "ACCOUNT_INVALID"
  | "ALREADY_REVERSED"
  | "CONFLICT"
  | "FEATURE_DISABLED"
  | "INSUFFICIENT_STOCK"
  | "OVERPAYMENT"
  | "EMAIL_FAILED"
  | "DB_RULE";

/** An expected business-rule failure. Its message is safe to show to users. */
export class LedgerError extends Error {
  constructor(
    public readonly code: LedgerErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LedgerError";
  }
}

type MysqlError = { errno?: number; sqlState?: string; sqlMessage?: string; code?: string; cause?: unknown };

export function findMysqlError(err: unknown): MysqlError | undefined {
  let e: unknown = err;
  for (let i = 0; i < 5 && e && typeof e === "object"; i++) {
    const m = e as MysqlError;
    if (m.sqlState || m.errno) return m;
    e = m.cause;
  }
  return undefined;
}

/**
 * Converts database rule violations into LedgerErrors:
 * trigger SIGNALs ("LEDGER: ..."), CHECK constraints and duplicate keys.
 * Anything else is rethrown unchanged.
 */
export function translateDbError(err: unknown): never {
  if (err instanceof LedgerError) throw err;
  const m = findMysqlError(err);
  if (m) {
    const msg = m.sqlMessage ?? "";
    if (m.sqlState === "45000" && msg.startsWith("LEDGER:")) {
      throw new LedgerError("DB_RULE", capitalize(msg.slice("LEDGER:".length).trim()));
    }
    if (m.errno === 4025 || m.code === "ER_CONSTRAINT_FAILED") {
      throw new LedgerError("DB_RULE", `Database rule violated: ${msg}`);
    }
    if (m.errno === 1062 || m.code === "ER_DUP_ENTRY") {
      if (msg.includes("journal_entries_reversal_of_uq")) {
        throw new LedgerError("ALREADY_REVERSED", "This entry has already been reversed.");
      }
      if (msg.includes("accounts_company_code_uq")) {
        throw new LedgerError("CONFLICT", "An account with this code already exists.");
      }
      if (msg.includes("items_company_sku_uq")) {
        throw new LedgerError("CONFLICT", "Another item already uses this SKU.");
      }
      if (msg.includes("locations_company_code_uq")) {
        throw new LedgerError("CONFLICT", "Another location already uses this code.");
      }
      throw new LedgerError("CONFLICT", "A record with these values already exists.");
    }
  }
  throw err;
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1) + (s.endsWith(".") ? "" : ".");
}
