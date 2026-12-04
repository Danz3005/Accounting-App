import { defineConfig } from "vitest/config";
import path from "node:path";

process.loadEnvFile?.(".env");

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    environment: "node",
    globalSetup: ["./tests/global-setup.ts"],
    // Tests always run against the separate test database, never the dev one.
    env: { DB_NAME: process.env.DB_NAME_TEST ?? "accounting_test" },
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
