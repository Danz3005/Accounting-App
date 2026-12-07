import { resetDatabase } from "../src/db/reset";

/** Rebuilds the test database from the migrations before the test run. */
export default async function setup() {
  const database = process.env.DB_NAME_TEST ?? "accounting_test";
  if (!database.endsWith("_test")) throw new Error(`Refusing to reset non-test database "${database}"`);
  await resetDatabase(database);
}
