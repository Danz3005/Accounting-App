/**
 * Load test for File Storage, against the running app and real storage
 * (Garage). It signs in with your browser's session cookie, uploads many
 * small real PDFs at the same time, checks every step, downloads some back
 * and compares the bytes, removes what it uploaded, then checks that the
 * database agrees with what the API said.
 *
 *   LEDGER_SESSION=<cookie value> npm run files:load-test -- --customer 1
 *
 * Options (all optional except --customer):
 *   --customer <id>   the customer to attach the files to (one of your company's)
 *   --count <n>       how many files to upload (default 50)
 *   --parallel <n>    how many uploads run at the same time (default 10)
 *   --url <address>   where the app runs (default http://localhost:3000)
 *   --keep            leave the files in place instead of removing them
 *
 * The cookie is `ledger_session` in the browser's developer tools
 * (Application, then Cookies). Your own files are never touched: it only
 * removes what it uploaded. Run it against development data, never production.
 */
import { inArray } from "drizzle-orm";
import { closeDb, getDb } from "../src/db";
import { auditLog, files } from "../src/db/schema";
import { SESSION_COOKIE } from "../src/lib/auth/constants";

function option(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const base = (option("url", "http://localhost:3000") ?? "").replace(/\/$/, "");
const count = Number(option("count", "50"));
const parallel = Number(option("parallel", "10"));
const customer = Number(option("customer"));
const keep = process.argv.includes("--keep");
const session = process.env.LEDGER_SESSION;

type Step = "start" | "put" | "confirm" | "remove";
const timings: Record<Step, number[]> = { start: [], put: [], confirm: [], remove: [] };
const failures: string[] = [];

/** A real PDF header and trailer around `size` bytes of padding, so the content check passes. */
function pdfBytes(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size)).fill(0x20);
  bytes.set(new TextEncoder().encode("%PDF-1.4\n"));
  bytes.set(new TextEncoder().encode("\n%%EOF\n"), size - 7);
  return bytes;
}

async function timed<T>(step: Step, fn: () => Promise<T>): Promise<T> {
  const t0 = performance.now();
  try {
    return await fn();
  } finally {
    timings[step].push(performance.now() - t0);
  }
}

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${base}${path}`, {
    ...init,
    redirect: "manual",
    headers: { cookie: `${SESSION_COOKIE}=${session}`, "content-type": "application/json", ...init.headers },
  });
}

async function expectOk(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: ${res.status} ${text.slice(0, 200)}`);
  return text ? JSON.parse(text) : null;
}

/** Runs `job` for 0..n-1 with at most `limit` running at once. */
async function pool(n: number, limit: number, job: (i: number) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < n) await job(next++);
  };
  await Promise.all(Array.from({ length: Math.min(limit, n) }, worker));
}

function stats(values: number[]): string {
  if (!values.length) return "none";
  const sorted = [...values].sort((a, b) => a - b);
  const at = (q: number) => sorted.at(Math.min(sorted.length - 1, Math.floor(q * sorted.length)))!;
  return `median ${at(0.5).toFixed(0)} ms, 95% under ${at(0.95).toFixed(0)} ms, slowest ${sorted.at(-1)!.toFixed(0)} ms`;
}

async function main() {
  if (!session) throw new Error("Set LEDGER_SESSION to your browser's ledger_session cookie first.");
  if (!Number.isInteger(customer) || customer <= 0) throw new Error("Pass --customer <id>, the id of one of your customers.");
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(parallel) || parallel < 1) {
    throw new Error("--count and --parallel must be whole numbers, 1 or more.");
  }

  const probe = await api(`/api/files?entityType=customer&entityId=${customer}`);
  const before = (await expectOk(probe, "Listing the customer's files")) as { id: number }[];
  console.log(`Uploading ${count} PDFs to customer ${customer}, ${parallel} at a time, on ${base}...`);

  const uploaded: { id: number; bytes: Uint8Array<ArrayBuffer> }[] = [];
  const t0 = performance.now();
  await pool(count, parallel, async (i) => {
    const size = 1024 + Math.floor(Math.random() * 200 * 1024); // 1 KB to 201 KB
    const bytes = pdfBytes(size);
    try {
      const started = (await timed("start", async () =>
        expectOk(
          await api("/api/files", {
            method: "POST",
            body: JSON.stringify({ entityType: "customer", entityId: customer, fileName: `load-test-${i + 1}.pdf`, fileSize: size, mimeType: "application/pdf" }),
          }),
          `Upload ${i + 1}, start`,
        ),
      )) as { id: number; uploadUrl: string };
      await timed("put", async () => {
        const res = await fetch(started.uploadUrl, { method: "PUT", headers: { "content-type": "application/pdf" }, body: bytes });
        if (!res.ok) throw new Error(`Upload ${i + 1}, sending to storage: ${res.status} ${(await res.text()).slice(0, 200)}`);
      });
      const done = (await timed("confirm", async () =>
        expectOk(await api(`/api/files/${started.id}/confirm`, { method: "POST" }), `Upload ${i + 1}, confirm`),
      )) as { status: string };
      if (done.status !== "ready") throw new Error(`Upload ${i + 1}: confirmed as ${done.status}, not ready`);
      uploaded.push({ id: started.id, bytes });
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  });
  const seconds = (performance.now() - t0) / 1000;

  // Every upload is listed, and nothing else changed.
  const after = (await expectOk(await api(`/api/files?entityType=customer&entityId=${customer}`), "Listing again")) as { id: number }[];
  const listed = new Set(after.map((f) => f.id));
  const missing = uploaded.filter((u) => !listed.has(u.id));
  if (missing.length) failures.push(`${missing.length} confirmed uploads are missing from the list.`);
  if (after.length !== before.length + uploaded.length) {
    failures.push(`The list has ${after.length} files; expected ${before.length} + ${uploaded.length}.`);
  }

  // Download a few back and compare the bytes.
  for (const u of uploaded.slice(0, 5)) {
    try {
      const res = await api(`/api/files/${u.id}/download`);
      const link = res.headers.get("location");
      if (res.status !== 302 || !link) throw new Error(`Download ${u.id}: expected a redirect, got ${res.status}`);
      const got = new Uint8Array(await (await fetch(link)).arrayBuffer());
      if (Buffer.compare(Buffer.from(got), Buffer.from(u.bytes)) !== 0) throw new Error(`Download ${u.id}: the bytes differ from what was uploaded`);
    } catch (err) {
      failures.push(err instanceof Error ? err.message : String(err));
    }
  }

  if (!keep) {
    await pool(uploaded.length, parallel, async (i) => {
      const u = uploaded.at(i)!;
      try {
        await timed("remove", async () => expectOk(await api(`/api/files/${u.id}`, { method: "DELETE" }), `Remove ${u.id}`));
      } catch (err) {
        failures.push(err instanceof Error ? err.message : String(err));
      }
    });
  }

  // The database must agree with the API: every file in the expected status, with its audit rows.
  if (uploaded.length) {
    const db = getDb();
    const ids = uploaded.map((u) => u.id);
    const rows = await db.select({ id: files.id, status: files.status }).from(files).where(inArray(files.id, ids));
    const want = keep ? "ready" : "deleted";
    const wrong = rows.filter((r) => r.status !== want);
    if (rows.length !== ids.length || wrong.length) failures.push(`${wrong.length} files are not ${want} in the database.`);
    const audit = await db.select({ id: auditLog.entityId, action: auditLog.action }).from(auditLog).where(inArray(auditLog.entityId, ids));
    const expected = ids.length * (keep ? 2 : 3);
    const fileAudit = audit.filter((a) => ["upload_start", "upload", "remove"].includes(a.action));
    if (fileAudit.length < expected) failures.push(`Expected at least ${expected} audit rows for these files, found ${fileAudit.length}.`);
  }

  console.log("");
  console.log(`Uploaded ${uploaded.length} of ${count} in ${seconds.toFixed(1)} s (${(uploaded.length / seconds).toFixed(1)} per second).`);
  console.log(`  start   ${stats(timings.start)}`);
  console.log(`  send    ${stats(timings.put)}`);
  console.log(`  confirm ${stats(timings.confirm)}`);
  if (!keep) console.log(`  remove  ${stats(timings.remove)}`);
  console.log(keep ? "Files kept (--keep)." : "Uploaded files removed (marked deleted; their bytes stay in storage as for any removal).");
  if (failures.length) {
    console.error(`\n${failures.length} problem(s):`);
    for (const f of failures.slice(0, 20)) console.error(`  - ${f}`);
    process.exitCode = 1;
  } else {
    console.log("All checks passed.");
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => closeDb());
