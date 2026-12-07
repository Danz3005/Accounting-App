import mysql from "mysql2/promise";
import { runMigrations } from "./migrate";

/**
 * Drops every table in the given database (their triggers go with them) and
 * rebuilds it empty from the migrations. Everything in it is lost.
 *
 * Development and tests only: `npm test` does this to the test database
 * before every run, and `npm run db:reset` to the development one.
 */
export async function resetDatabase(database: string): Promise<void> {
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DB_PORT ?? 3306),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
  try {
    const [tables] = await conn.query<mysql.RowDataPacket[]>(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?",
      [database],
    );
    await conn.query("SET FOREIGN_KEY_CHECKS = 0");
    for (const t of tables) await conn.query(`DROP TABLE \`${t.name}\``);
    await conn.query("SET FOREIGN_KEY_CHECKS = 1");
  } finally {
    await conn.end();
  }
  await runMigrations(database);
}
