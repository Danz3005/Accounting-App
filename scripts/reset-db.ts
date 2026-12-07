/**
 * Empties the DEVELOPMENT database (DB_NAME in .env) and rebuilds its tables
 * from the migrations: every user, company and entry in it is deleted.
 * For starting over on your own machine; it refuses to run in production.
 *
 *   npm run db:reset             asks you to type the database name first
 *   npm run db:reset -- --yes    no question (for scripts)
 *
 * The test database is not touched (`npm test` rebuilds that one itself).
 */
import { createInterface } from "node:readline/promises";
import { resetDatabase } from "../src/db/reset";

async function main() {
  const database = process.env.DB_NAME;
  if (!database) throw new Error("DB_NAME is not set. Run `npm run dev` once to create .env.");
  if (process.env.NODE_ENV === "production") throw new Error("Refusing to reset a database in production.");

  if (!process.argv.includes("--yes")) {
    if (!process.stdin.isTTY) throw new Error("Not an interactive terminal. Pass --yes to reset without the question.");
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    const answer = await prompt.question(
      `This deletes EVERYTHING in the database "${database}" on ${process.env.DB_HOST ?? "127.0.0.1"}.\n` +
        `Type the database name to continue: `,
    );
    prompt.close();
    if (answer.trim() !== database) {
      console.log("Nothing was changed.");
      return;
    }
  }

  await resetDatabase(database);
  console.log(`"${database}" is empty again: tables and triggers only. Register a new account in the app.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
