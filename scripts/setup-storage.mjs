#!/usr/bin/env node
/**
 * File storage for development: `npm run dev` runs this as one of its steps,
 * and `npm run storage:setup` runs it on its own (to check or repair).
 *
 * Sets up Garage, the S3-compatible storage that File Storage uses, in Docker:
 *   1. checks Docker and the project's .env
 *   2. writes Garage's config in ~/garage (outside the project, so its secret
 *      never reaches git), the first time
 *   3. starts the `garage` container, creating it the first time
 *   4. gives the Garage node a role in the cluster, the first time
 *   5. creates the bucket and the app's key, and lets the key use the bucket
 *   6. writes the S3_ lines in .env
 *   7. lets the app's pages upload to the bucket (CORS)
 *
 * Every step is skipped when it is already done, so it is safe to run again,
 * and it never deletes anything. A Garage that was set up by hand with the
 * steps in docs/files.md is found and reused.
 *
 * Plain Node like scripts/dev.mjs; only step 7 uses the project's packages
 * (it runs `npm install` first if they are missing). Inside `npm run dev`,
 * step 7 only runs when something was created or changed, and a problem is
 * thrown as a StorageSetupError so the app can start without storage.
 */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.chdir(root);

const isWindows = process.platform === "win32";
const CONTAINER = "garage";
const IMAGE = "dxflrs/garage:v2.1.0";
const KEY_NAME = "accounting-app";
const GARAGE_DIR = path.join(os.homedir(), "garage");
const S3_PORT = 3900;

let compact = false; // inside `npm run dev`: notes only, no step headings
const step = (text) => {
  if (!compact) console.log(`\n\x1b[1m› ${text}\x1b[0m`);
};
const note = (text) => console.log(`  ${text}`);
/** A note that nothing needed doing: shown by `npm run storage:setup`, not by `npm run dev`. */
const info = (text) => {
  if (!compact) note(text);
};

/** A setup problem, with what to do about it. */
export class StorageSetupError extends Error {
  constructor(message, hints = []) {
    super(message);
    this.hints = hints;
  }
}

function fail(message, hints = []) {
  throw new StorageSetupError(message, hints);
}

/** Runs a command and returns its exit status and output, without showing it. */
function capture(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8", shell: isWindows });
  return { ok: result.status === 0, out: `${result.stdout ?? ""}`, err: `${result.stderr ?? ""}` };
}

/** Runs the Garage command line inside the container. */
function garage(...args) {
  return capture("docker", ["exec", CONTAINER, "/garage", ...args]);
}

/** Runs a Garage command that must succeed, and returns its output. */
function garageOrFail(what, ...args) {
  const result = garage(...args);
  if (!result.ok) fail(`${what} failed.`, [`garage ${args.join(" ")}`, ...`${result.err}${result.out}`.trim().split("\n").slice(-5)]);
  return result.out;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** True when something is already listening on the port on this machine. */
function portInUse(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

// ---------------------------------------------------------------------------
// 1. Docker and .env
// ---------------------------------------------------------------------------
function checkDockerAndEnv() {
  step("Checking Docker and .env");
  if (!capture("docker", ["--version"]).ok) {
    fail("Docker is not installed.", ["Install it from https://docs.docker.com/get-docker/ and run this again."]);
  }
  if (!capture("docker", ["info"]).ok) {
    fail("Docker is installed but not running.", ["Start Docker Desktop (or the Docker service) and run this again."]);
  }
  if (!existsSync(".env")) {
    fail("There is no .env in this folder yet.", ["Run `npm run dev` once first: it creates .env. Then run this again."]);
  }
  info("Docker is running and .env exists.");
}

// ---------------------------------------------------------------------------
// 2 and 3. Config and container
// ---------------------------------------------------------------------------
function containerState() {
  const result = capture("docker", ["inspect", "-f", "{{.State.Running}}", CONTAINER]);
  if (!result.ok) return "missing";
  return result.out.trim() === "true" ? "running" : "stopped";
}

function writeConfig() {
  const file = path.join(GARAGE_DIR, "garage.toml");
  mkdirSync(path.join(GARAGE_DIR, "meta"), { recursive: true });
  mkdirSync(path.join(GARAGE_DIR, "data"), { recursive: true });
  if (existsSync(file)) {
    info(`Using the existing config in ${file}.`);
    return file;
  }
  const config = [
    'metadata_dir = "/var/lib/garage/meta"',
    'data_dir = "/var/lib/garage/data"',
    'db_engine = "sqlite"',
    "replication_factor = 1",
    "",
    'rpc_bind_addr = "[::]:3901"',
    'rpc_public_addr = "127.0.0.1:3901"',
    `rpc_secret = "${randomBytes(32).toString("hex")}"`,
    "",
    "[s3_api]",
    's3_region = "garage"',
    `api_bind_addr = "[::]:${S3_PORT}"`,
    "",
  ].join("\n");
  writeFileSync(file, config);
  note(`Wrote ${file} (with a new random secret).`);
  return file;
}

/** What this run created or changed; inside `npm run dev`, CORS is only set again then. */
const changes = [];

async function startContainer() {
  step("Starting Garage");
  const state = containerState();
  if (state === "running") {
    info(`The \`${CONTAINER}\` container is already running.`);
  } else if (state === "stopped") {
    if (!capture("docker", ["start", CONTAINER]).ok) fail(`Could not start the \`${CONTAINER}\` container.`, ["Try `docker start garage` to see why."]);
    note(`Started the existing \`${CONTAINER}\` container.`);
  } else {
    if (await portInUse(S3_PORT)) {
      fail(`Port ${S3_PORT} is already in use by another program.`, [
        `Garage needs it. Find the program with \`ss -ltnp 'sport = :${S3_PORT}'\` (Linux) or \`lsof -i :${S3_PORT}\` (Mac), stop it, and run this again.`,
      ]);
    }
    const config = writeConfig();
    note(`Creating the \`${CONTAINER}\` container (the first time downloads ${IMAGE})...`);
    const created = capture("docker", [
      "run",
      "-d",
      "--name",
      CONTAINER,
      "--restart",
      "unless-stopped",
      "-p",
      `127.0.0.1:${S3_PORT}:${S3_PORT}`,
      "-v",
      `${config}:/etc/garage.toml`,
      "-v",
      `${path.join(GARAGE_DIR, "meta")}:/var/lib/garage/meta`,
      "-v",
      `${path.join(GARAGE_DIR, "data")}:/var/lib/garage/data`,
      IMAGE,
    ]);
    if (!created.ok) fail(`Could not create the \`${CONTAINER}\` container.`, created.err.trim().split("\n").slice(-5));
    note("Created and started it. It starts with Docker from now on.");
    changes.push("container");
  }

  // Wait until Garage answers.
  for (let i = 0; i < 30; i++) {
    if (garage("status").ok) return;
    await sleep(1000);
  }
  fail("Garage didn't become ready within 30 seconds.", ["See its log with `docker logs garage`."]);
}

// ---------------------------------------------------------------------------
// 4. Cluster layout: one node, with a role
// ---------------------------------------------------------------------------
function ensureLayout() {
  step("Checking Garage's cluster layout");
  const status = garageOrFail("Reading Garage's status", "status");
  if (!/NO ROLE ASSIGNED|pending\.\.\./.test(status)) {
    info("The node already has a role.");
    return;
  }
  if (status.includes("NO ROLE ASSIGNED")) {
    const idLine = garageOrFail("Reading the node id", "node", "id", "-q").trim().split("\n")[0];
    const nodeId = idLine.split("@")[0];
    if (!/^[0-9a-f]{16,}$/.test(nodeId)) fail("Couldn't read Garage's node id.", [idLine]);
    garageOrFail("Assigning the node a role", "layout", "assign", "-z", "dc1", "-c", "1G", nodeId);
  }
  const show = garageOrFail("Reading the layout", "layout", "show");
  const version = show.match(/garage layout apply --version (\d+)/)?.[1];
  if (!version) fail("Couldn't find the layout version to apply.", show.trim().split("\n").slice(-8));
  garageOrFail("Applying the layout", "layout", "apply", "--version", version);
  changes.push("layout");
  note(`Gave the node a role (layout version ${version}).`);
}

// ---------------------------------------------------------------------------
// 5. Bucket and key
// ---------------------------------------------------------------------------
function ensureBucketAndKey(bucket) {
  step(`Checking the bucket \`${bucket}\` and the key \`${KEY_NAME}\``);
  if (garage("bucket", "info", bucket).ok) {
    info("The bucket already exists.");
  } else {
    garageOrFail("Creating the bucket", "bucket", "create", bucket);
    changes.push("bucket");
    note("Created the bucket.");
  }

  let keyInfo = garage("key", "info", KEY_NAME, "--show-secret");
  if (keyInfo.ok) {
    info("The key already exists.");
  } else {
    garageOrFail("Creating the key", "key", "create", KEY_NAME);
    changes.push("key");
    keyInfo = garage("key", "info", KEY_NAME, "--show-secret");
    if (!keyInfo.ok) fail("Couldn't read the new key.", keyInfo.err.trim().split("\n").slice(-5));
    note("Created the key.");
  }
  const id = keyInfo.out.match(/Key ID:\s+(\S+)/)?.[1];
  const secret = keyInfo.out.match(/Secret key:\s+([0-9a-f]+)/)?.[1];
  if (!id || !secret) fail("Couldn't read the key's id and secret from Garage.", ["Run `docker exec garage /garage key info accounting-app --show-secret` to see them."]);

  garageOrFail("Letting the key use the bucket", "bucket", "allow", "--read", "--write", "--owner", bucket, "--key", KEY_NAME);
  info("The key can read and write the bucket.");
  return { id, secret };
}

// ---------------------------------------------------------------------------
// 6. .env
// ---------------------------------------------------------------------------
function readEnv() {
  const values = {};
  for (const line of readFileSync(".env", "utf8").split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) values[m[1]] = m[2];
  }
  return values;
}

function writeEnv(wanted) {
  step("Writing the S3_ lines in .env");
  let text = readFileSync(".env", "utf8");
  const changed = [];
  for (const [name, value] of Object.entries(wanted)) {
    const line = new RegExp(`^${name}=.*$`, "m");
    if (line.test(text)) {
      const current = text.match(line)[0].slice(name.length + 1);
      if (current === value) continue;
      text = text.replace(line, `${name}=${value}`);
    } else {
      text = `${text.replace(/\n?$/, "\n")}${name}=${value}\n`;
    }
    changed.push(name);
  }
  if (changed.length) {
    writeFileSync(".env", text);
    changes.push(".env");
    note(`Updated ${changed.join(", ")}.`);
  } else {
    info(".env already has the right values.");
  }
  return changed.length > 0;
}

// ---------------------------------------------------------------------------
// 7. CORS
// ---------------------------------------------------------------------------
function allowBrowsers() {
  step("Letting the app's pages upload to the bucket (CORS)");
  if (!existsSync("node_modules")) {
    note("Installing packages first...");
    if (spawnSync("npm", ["install"], { stdio: "inherit", shell: isWindows }).status !== 0) fail("npm install failed.");
  }
  const tsx = path.join("node_modules", "tsx", "dist", "cli.mjs");
  const result = spawnSync(process.execPath, [tsx, "--env-file=.env", "scripts/garage-cors.ts"], { stdio: "inherit" });
  if (result.status !== 0) {
    fail("Setting CORS on the bucket failed.", ["Check that Garage is running (`docker ps`) and that the S3_ lines in .env match its key."]);
  }
}

// ---------------------------------------------------------------------------

/**
 * Sets up (or checks) Garage. `dev: true` is the quiet mode `npm run dev`
 * uses: notes only, and CORS is set only when something was created or
 * changed. Throws a StorageSetupError when something needs fixing.
 */
export async function setupStorage({ dev = false } = {}) {
  compact = dev;
  changes.length = 0;
  if (!dev) console.log("\x1b[1mSetting up file storage (Garage) for development\x1b[0m");
  checkDockerAndEnv();
  const env = readEnv();
  const bucket = env.S3_BUCKET?.trim() || "accounting-files";

  await startContainer();
  ensureLayout();
  const key = ensureBucketAndKey(bucket);
  const envChanged = writeEnv({
    S3_ENDPOINT: `http://127.0.0.1:${S3_PORT}`,
    S3_REGION: "garage",
    S3_BUCKET: bucket,
    S3_ACCESS_KEY_ID: key.id,
    S3_SECRET_ACCESS_KEY: key.secret,
  });
  if (!dev || changes.length) allowBrowsers();

  if (dev) {
    note(changes.length ? `File storage is ready (set up: ${changes.join(", ")}).` : "File storage is ready.");
    return;
  }
  console.log("\n\x1b[32m✔ File storage is ready.\x1b[0m");
  if (envChanged) note("If `npm run dev` is running, stop it (Ctrl+C) and start it again so it reads the new .env.");
  note("Uploads work from http://localhost:3000 and http://localhost:3001.");
}

// Run on its own: `npm run storage:setup`.
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await setupStorage();
  } catch (err) {
    console.error(`\n\x1b[31m✖ ${err.message}\x1b[0m`);
    for (const hint of err.hints ?? []) console.error(`  ${hint}`);
    process.exit(1);
  }
}
