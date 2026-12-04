import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "./schema";

export type DB = MySql2Database<typeof schema>;
/** A Drizzle transaction handle, or the db itself. Ledger functions accept either. */
export type Tx = Parameters<Parameters<DB["transaction"]>[0]>[0];
export type Executor = DB | Tx;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

export function createPool(database = required("DB_NAME")) {
  const pool = mysql.createPool({
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DB_PORT ?? 3306),
    user: required("DB_USER"),
    password: required("DB_PASSWORD"),
    database,
    connectionLimit: 10,
    // Keep money exact: DECIMAL columns come back as strings.
    decimalNumbers: false,
    supportBigNumbers: true,
    bigNumberStrings: false,
    timezone: "Z",
  });
  // READ COMMITTED: no InnoDB gap locks, so unrelated companies never block
  // or deadlock each other. Ledger correctness relies on explicit row locks
  // (the company row is locked FOR UPDATE by every ledger write), not on
  // repeatable-read snapshots.
  pool.pool.on("connection", (conn) => {
    conn.query("SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED");
  });
  return pool;
}

// One pool per process, reused across Next.js dev hot reloads.
const globalForDb = globalThis as unknown as { __ledgerPool?: mysql.Pool; __ledgerDb?: DB };

export function getPool(): mysql.Pool {
  globalForDb.__ledgerPool ??= createPool();
  return globalForDb.__ledgerPool;
}

export function getDb(): DB {
  globalForDb.__ledgerDb ??= drizzle(getPool(), { schema, mode: "default" });
  return globalForDb.__ledgerDb;
}

export async function closeDb(): Promise<void> {
  await globalForDb.__ledgerPool?.end();
  globalForDb.__ledgerPool = undefined;
  globalForDb.__ledgerDb = undefined;
}

export { schema };
