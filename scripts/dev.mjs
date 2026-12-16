#!/usr/bin/env node
/**
 * One command for development: `npm run dev`.
 *
 * Gets a fresh clone to a running app and opens it in the browser:
 *   1. checks Node and Docker
 *   2. creates .env from .env.example (with generated database passwords)
 *   3. installs npm packages when they are missing or out of date
 *   4. starts MariaDB and Mailpit in Docker and waits until they are healthy
 *   5. applies pending migrations (tables and triggers only, no sample data)
 *   6. sets up Garage, the storage for uploaded files (scripts/setup-storage.mjs);
 *      a problem here only warns, because everything but uploads works without it
 *   7. starts the Next.js dev server and opens the browser
 *
 * Every step is skipped when it is already done, so it is also the command
 * to run every day. It never deletes data; `npm run db:reset` does that.
 *
 *   npm run dev                 start everything
 *   npm run dev -- --no-open    don't open the browser
 *   npm run dev -- --no-storage skip the file storage step
 *   PORT=4000 npm run dev       use another port (default 3000)
 *
 * Plain Node with no imports from node_modules, because it has to work
 * before `npm install` has run.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupStorage } from "./setup-storage.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const MIN_NODE = [24, 7]; // crypto.argon2 (password hashing) is built in from Node 24.7
const isWindows = process.platform === "win32";
const openBrowser = !process.argv.includes("--no-open") && !process.env.CI;
const withStorage = !process.argv.includes("--no-storage");

const step = (text) => console.log(`\n\x1b[1m› ${text}\x1b[0m`);
const note = (text) => console.log(`  ${text}`);

function fail(message, hints = []) {
  console.error(`\n\x1b[31m✖ ${message}\x1b[0m`);
  for (const hint of hints) console.error(`  ${hint}`);
  process.exit(1);
}

/** Runs a command and waits for it, showing its output. Returns true on success. */
function run(command, args) {
  const result = spawnSync(command, args, { stdio: "inherit", shell: isWindows });
  return result.status === 0;
}

/** Runs a command without showing its output. Returns true on success. */
function quiet(command, args) {
  const result = spawnSync(command, args, { stdio: "ignore", shell: isWindows });
  return result.status === 0;
}

function checkNode() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < MIN_NODE[0] || (major === MIN_NODE[0] && minor < MIN_NODE[1])) {
    fail(`Node ${MIN_NODE.join(".")} or newer is needed; this is Node ${process.versions.node}.`, [
      "Install a newer Node from https://nodejs.org and run the command again.",
    ]);
  }
}

function checkDocker() {
  if (!quiet("docker", ["compose", "version"])) {
    fail("Docker with Compose v2 was not found.", [
      "Install Docker Desktop (or Docker Engine with the compose plugin): https://docs.docker.com/get-docker/",
    ]);
  }
  if (!quiet("docker", ["info"])) {
    fail("Docker is installed but not running.", ["Start Docker and run the command again."]);
  }
}

/** Creates .env on the first run, with generated database passwords. */
function ensureEnvFile() {
  if (existsSync(".env")) return;
  // The database keeps the passwords it was first created with, so a new
  // .env cannot open a database that an earlier checkout left behind.
  if (quiet("docker", ["volume", "inspect", "ledger_dbdata"])) {
    fail("There is no .env here, but a database from an earlier checkout already exists.", [
      "Keep that data: copy the .env from the earlier checkout into this folder.",
      "Or start empty: `docker compose down -v` deletes the old database.",
      "Then run `npm run dev` again.",
    ]);
  }
  step("Creating .env from .env.example");
  const secret = () => randomBytes(18).toString("base64url");
  const text = readFileSync(".env.example", "utf8")
    .replace(/^DB_PASSWORD=.*$/m, `DB_PASSWORD=${secret()}`)
    .replace(/^MARIADB_ROOT_PASSWORD=.*$/m, `MARIADB_ROOT_PASSWORD=${secret()}`);
  writeFileSync(".env", text, { mode: 0o600 });
  note("Done, with generated database passwords. The file is yours to edit and is never committed.");
}

/** Reads one value from .env (enough for the simple KEY=value lines we use). */
function envValue(name, fallback) {
  const match = readFileSync(".env", "utf8").match(new RegExp(`^${name}=(.*)$`, "m"));
  return match ? match[1].trim().replace(/^"(.*)"$/, "$1") : fallback;
}

function ensurePackages() {
  const installed = "node_modules/.package-lock.json";
  if (existsSync(installed) && statSync(installed).mtimeMs >= statSync("package-lock.json").mtimeMs) return;
  step("Installing npm packages");
  if (!run("npm", ["install", "--no-audit", "--no-fund", "--loglevel=error"])) fail("npm install failed.");
  // npm leaves the marker alone when nothing changed; touch it so the next start skips this step.
  if (existsSync(installed)) utimesSync(installed, new Date(), new Date());
}

function startServices() {
  step("Starting MariaDB and Mailpit in Docker");
  if (!run("docker", ["compose", "up", "-d", "--wait"])) {
    fail("The Docker services did not start.", [
      `"port is already allocated": something else uses the port. Change DB_PORT in .env (now ${envValue("DB_PORT", "3306")}).`,
      "For more detail: `docker compose logs db`.",
    ]);
  }
}

/** The migration list drizzle reads. A damaged copy fails with a JSON error that says nothing useful. */
function checkMigrationFiles() {
  const journal = path.join("drizzle", "meta", "_journal.json");
  const restore = [
    "The copy of the migrations in this folder is damaged or incomplete.",
    "  See what changed with `git status` and `git diff -- drizzle`.",
    "  Restore the files with `git checkout -- drizzle`, or clone the repository again.",
  ];
  let entries;
  try {
    entries = JSON.parse(readFileSync(journal, "utf8")).entries;
  } catch (err) {
    fail(`${journal} can't be read: ${err.message}`, restore);
  }
  if (!Array.isArray(entries)) fail(`${journal} has no list of migrations.`, restore);
  const missing = entries.filter((entry) => !existsSync(path.join("drizzle", `${entry.tag}.sql`)));
  if (missing.length > 0) fail(`Migration files are missing: ${missing.map((entry) => entry.tag).join(", ")}.`, restore);
}

function migrate() {
  step("Applying database migrations");
  checkMigrationFiles();
  const tsx = path.join("node_modules", "tsx", "dist", "cli.mjs");
  const ok = spawnSync(process.execPath, [tsx, "--env-file=.env", "scripts/migrate.ts"], { stdio: "inherit" });
  if (ok.status !== 0) {
    fail("The migrations did not apply. The error is printed above.", [
      'If it says "Access denied": the passwords in .env are not the ones the database was created with.',
      "  Use the original .env, or delete the database with `docker compose down -v` and run `npm run dev` again.",
    ]);
  }
}

/** Garage for uploaded files (the Documents page). The app starts either way; only uploads need it. */
async function storage() {
  if (!withStorage) return;
  step("Setting up file storage (Garage)");
  try {
    await setupStorage({ dev: true });
  } catch (err) {
    console.log(`  \x1b[33m⚠ ${err.message}\x1b[0m`);
    for (const hint of err.hints ?? []) console.log(`    ${hint}`);
    note("The app still starts; only file uploads (the Documents page) won't work. Fix the above, then run `npm run storage:setup`.");
  }
}

/** The first free port from `start` upwards, so a second checkout can run beside the first. */
async function freePort(start) {
  for (let port = start; port < start + 20; port++) {
    const free = await new Promise((resolve) => {
      const probe = net.createServer();
      probe.once("error", () => resolve(false));
      probe.once("listening", () => probe.close(() => resolve(true)));
      probe.listen(port);
    });
    if (free) return port;
  }
  fail(`No free port between ${start} and ${start + 19}.`, ["Set another one: PORT=4000 npm run dev"]);
}

/** Resolves once the dev server answers (any HTTP status counts). */
async function waitForServer(url, isAlive) {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline && isAlive()) {
    try {
      await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
      return true;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  return false;
}

function openInBrowser(url) {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : isWindows
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {}); // no browser (a server, a container): the URL is printed anyway
    child.unref();
  } catch {
    // same as above
  }
}

async function startApp() {
  const wanted = Number(process.env.PORT) || 3000;
  const port = await freePort(wanted);
  const url = `http://localhost:${port}`;

  step("Starting the app");
  if (port !== wanted) note(`Port ${wanted} is busy, using ${port}.`);
  if (withStorage && port !== 3000 && port !== 3001) {
    note(`File uploads only work from ports 3000 and 3001 (see ORIGINS in scripts/garage-cors.ts).`);
  }
  const next = path.join("node_modules", "next", "dist", "bin", "next");
  const server = spawn(process.execPath, [next, "dev", "-p", String(port)], { stdio: "inherit" });

  let running = true;
  server.on("exit", (code, signal) => {
    running = false;
    console.log("\nThe app has stopped. The database is still running in Docker; `npm run db:down` stops it.");
    process.exit(code ?? (signal ? 0 : 1));
  });
  // Ctrl+C reaches the dev server too (same terminal); wait for it to finish.
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      if (running) server.kill(signal);
    });
  }

  if (!(await waitForServer(`${url}/login`, () => running))) return;
  console.log(
    [
      "",
      `  \x1b[1mLedger is running\x1b[0m   ${url}`,
      "  Email inbox         http://127.0.0.1:8025  (Mailpit: mail the app sends lands here)",
      "  First time?         Register an account, then set up your company.",
      "  Stop                Ctrl+C",
      "",
    ].join("\n"),
  );
  if (openBrowser) openInBrowser(url);
}

checkNode();
checkDocker();
ensureEnvFile();
ensurePackages();
startServices();
migrate();
await storage();
await startApp();
