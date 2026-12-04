import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import path from "node:path";
import { createPool } from "./index";

/** Applies every pending migration in ./drizzle to the given database. */
export async function runMigrations(database?: string): Promise<void> {
  const pool = createPool(database);
  try {
    await migrate(drizzle(pool), { migrationsFolder: path.resolve(process.cwd(), "drizzle") });
  } finally {
    await pool.end();
  }
}
