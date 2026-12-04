import mysql from "mysql2/promise";
import { runMigrations } from "../src/db/migrate";

/** Rebuilds the test database from the migrations before the test run. */
export default async function setup() {
  const database = process.env.DB_NAME_TEST ?? "accounting_test";
  if (!database.endsWith("_test")) throw new Error(`Refusing to reset non-test database "${database}"`);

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
