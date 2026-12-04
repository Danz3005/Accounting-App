import { runMigrations } from "../src/db/migrate";

runMigrations()
  .then(() => console.log(`Migrations applied to ${process.env.DB_NAME}.`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
