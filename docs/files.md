# File storage

The company's documents: past invoices, receipts, statements and other papers uploaded on the **Documents** page and kept with the books. The same storage can also attach a file to one record (journal entry, invoice, credit note, bill, customer or supplier) through the API; no screen does that for now.

**Code:** `src/lib/files` (rules and storage), `src/app/api/files` (JSON API), `src/lib/api.ts` (shared API helpers), `src/app/(app)/documents` (the Documents page), `src/components/attachments.tsx` and `attachments-panel.tsx` (its list of files)

[← Back to the README](../README.md) · [All guides](../README.md#guides)

The bytes of each file live in S3-compatible storage: Garage in development, Amazon S3 or another S3-compatible service in production. The `files` table holds what the books need to know: the record the file is attached to, its name, type and size, the storage key, its status and who uploaded or removed it.

- **Owned by the company or attached to one of its records** (`FILE_ENTITY_TYPES`): `company` (the Documents page; `entity_id` is the company's id), or a journal entry, invoice, credit note, bill, customer or supplier.
- **What can be uploaded:** PDF, PNG or JPEG, up to 10 MB. The type the browser announces is checked against the file's first bytes when the upload is confirmed, so a program renamed to `.pdf` is refused.
- **Storage keys** look like `companies/<company id>/<random id>`. They never contain the file name, so two files called `receipt.pdf` never clash.
- **Uploads and downloads go straight between the browser and storage** with links that work for 5 minutes. File bytes never pass through the Next.js server.

## In the app

**Accounting → Documents** (`/documents`) holds the company's own documents. Uploading one posts nothing and changes no report.

- **Attach files** picks one or more PDF, PNG or JPEG files (10 MB each) and uploads them one after another through the API below. A wrong type or size is refused before anything is sent; the server checks again.
- **The file name** downloads the file. Each row shows its size, the day it was uploaded and who uploaded it. The search box filters the list by file name.
- **Remove** is always offered: company documents are never locked (only files on a posted or issued record are).
- **Viewers** see the list and can download, nothing else. The list is left out when printing.
- **Without storage** (the `S3_` lines in `.env` empty, `fileStorageAvailable()` in `src/lib/files/config.ts`) the page says so instead of offering the upload button.

The page renders `Attachments` (`entityType="company"`, `entityId` = the company's id), a server component that reads `attachmentsFor`: the ready files with the uploader's name, and whether they are locked. After an upload or a removal it refreshes the page. Record pages have no file card: files attached to records earlier stay in the table, untouched, and the API still lists and downloads them.

## The API

Every request needs a signed-in member of the company. A request without a session cookie gets `401 { "error": "Sign in first." }` straight from `src/proxy.ts`, never the login page. Listing and downloading are open to every role, viewers included; uploading, confirming and removing need a role that can change the books (bookkeeper, accountant or owner). Errors are JSON, `{ "error": "message" }`, with a status: 400 bad input, 401 not signed in, 403 no access, 404 not found (also for another company's files), 409 a rule refused it.

| Request | Body or query | Answer |
|---|---|---|
| `POST /api/files` | `{ entityType, entityId, fileName, fileSize, mimeType }` | `201 { id, storageKey, uploadUrl }`: the file is `pending` |
| `POST /api/files/:id/confirm` | none | `200` the file, now `ready`, once storage has it with the announced size and its bytes are really that type |
| `GET /api/files?entityType=bill&entityId=12` | query string | `200` the `ready` files on that record, oldest first |
| `GET /api/files/:id/download` | none | `302` redirect to a 5-minute download link; works as a plain `<a href>` |
| `DELETE /api/files/:id` | none | `200 { removed: id }`, or `409` if the file supports a posted or issued record |

## Uploading from a page

An upload takes three requests: ask for a link, send the file to storage, confirm.

```js
async function uploadFile(file, entityType, entityId) {
  const start = await fetch("/api/files", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entityType, entityId, fileName: file.name, fileSize: file.size, mimeType: file.type }),
  });
  if (!start.ok) throw new Error((await start.json()).error);
  const { id, uploadUrl } = await start.json();

  const put = await fetch(uploadUrl, { method: "PUT", headers: { "Content-Type": file.type }, body: file });
  if (!put.ok) throw new Error("The upload to storage failed.");

  const done = await fetch(`/api/files/${id}/confirm`, { method: "POST" });
  if (!done.ok) throw new Error((await done.json()).error);
  return done.json();
}
```

`file` is a `File` from an `<input type="file">`. The upload link only accepts exactly the type and size that were announced.

## Removing files

Removing a file is a soft delete: the row and the stored object are kept, and the file stops being listed or downloadable.

| The file is on | Can it be removed? |
|---|---|
| A draft journal entry, invoice, credit note or bill | Yes |
| A posted journal entry or bill | No (409) |
| An issued or void invoice or credit note | No (409) |
| A customer or supplier | Yes |
| Anything, when the upload was never confirmed | Yes |

Files on posted or issued records are the evidence behind the books, so they stay. Attaching more files to such a record is allowed. `removeFile` locks the company row first, like posting and issuing do, so a record can't be posted halfway through the check.

Every upload start, confirmed upload and removal is written to the audit log (record type "File") with the user who did it.

## The database checks too

`drizzle/0034_file_triggers.sql` (with `files_bi` recreated in `0036_company_document_triggers.sql` to accept `company`) repeats these rules in MariaDB triggers, so raw SQL or a bug can't break them:

- A new file must point at an existing record of its own company, and starts `pending`.
- A file's details (company, record, name, size, type, storage key, who uploaded it, when) never change.
- Status only moves forward: `pending` → `ready` → `deleted`, or `pending` → `deleted`. A deleted file stays deleted, and only a deleted file has `deleted_by` and `deleted_at` (`deleted_at` is required).
- A `ready` file on a posted journal entry or an issued, posted or void invoice, credit note or bill can't be marked deleted.
- `DELETE FROM files` is always refused.

A refusal reads `LEDGER: ...` and reaches the app as a `DB_RULE` error (409 from the API).

## Clearing abandoned uploads

An upload that is started but never confirmed stays `pending`, and its link stops working after 5 minutes. `npm run files:cleanup` (`scripts/files-cleanup.ts`) clears them in every company with `clearAbandonedUploads`: each one is marked `deleted` (with `deleted_at`, no `deleted_by`) and an audit row `clear_abandoned`, and any bytes that did reach storage are deleted. Ready files are never touched.

Each file is cleared in its own transaction with its row locked, and its bytes are deleted before the row is marked. If storage can't be reached, that file's transaction rolls back and it stays `pending` for the next run; the other files are still cleared, and the command lists the ones that failed and exits with code 1. A confirm that races the cleanup waits for the row and then answers "File not found."

By default it clears uploads started more than 24 hours ago; pass another age in minutes (10 at least) to change that:

```bash
npm run files:cleanup          # older than 24 hours
npm run files:cleanup -- 60    # older than an hour
```

It is safe to run as often as you like. In production, run it from cron, for example every night: `0 3 * * *  cd /path/to/app && npm run files:cleanup`.

## Setting up storage (Garage)

`npm run dev` does this for you: its storage step (`scripts/setup-storage.mjs`) does the five steps below and skips each one that is already done. A problem there only warns, because the rest of the app works without storage. `npm run storage:setup` runs the same step on its own and shows every step, which is the way to check or repair a setup (a stopped container, a wrong key in `.env`, missing CORS). Neither ever deletes anything, and both reuse a Garage set up by hand. `npm run dev -- --no-storage` skips the step.

The steps by hand:

Garage keeps its files outside the project, in `~/garage`, so its secrets never end up in git.

1. Write the config (the `openssl` parts generate a random secret):

   ```bash
   mkdir -p ~/garage/meta ~/garage/data
   cat > ~/garage/garage.toml <<EOF
   metadata_dir = "/var/lib/garage/meta"
   data_dir = "/var/lib/garage/data"
   db_engine = "sqlite"
   replication_factor = 1

   rpc_bind_addr = "[::]:3901"
   rpc_public_addr = "127.0.0.1:3901"
   rpc_secret = "$(openssl rand -hex 32)"

   [s3_api]
   s3_region = "garage"
   api_bind_addr = "[::]:3900"
   EOF
   ```

2. Start it:

   ```bash
   docker run -d --name garage --restart unless-stopped \
     -p 127.0.0.1:3900:3900 \
     -v ~/garage/garage.toml:/etc/garage.toml \
     -v ~/garage/meta:/var/lib/garage/meta \
     -v ~/garage/data:/var/lib/garage/data \
     dxflrs/garage:v2.1.0
   ```

3. Give it a layout, a bucket and a key:

   ```bash
   alias garage="docker exec -ti garage /garage"
   garage status                                  # copy the node ID
   garage layout assign -z dc1 -c 1G <node-id>
   garage layout apply --version 1
   garage bucket create accounting-files
   garage key create accounting-app               # copy the Key ID and Secret key
   garage bucket allow --read --write --owner accounting-files --key accounting-app
   ```

4. Fill in the `S3_` lines in your `.env` (the template is in `.env.example`) and restart `npm run dev`.

5. Let browsers upload to the bucket (CORS), once per bucket:

   ```bash
   npx tsx --env-file=.env scripts/garage-cors.ts
   ```

   For a real domain, add it to `ORIGINS` in that script and run it against the production bucket. Each origin gets its own rule: Garage answers with every origin of a rule, and browsers refuse an answer that names more than one.

## Load testing

`npm run files:load-test` (`scripts/files-load-test.ts`) uploads many small real PDFs to one customer through the running app and real storage, all at once, then checks every step: each upload is confirmed and listed, a few downloads come back byte for byte, every file is removed, and the database holds each file in the right status with its audit rows. It prints how long each step took and exits with code 1 on any problem.

```bash
LEDGER_SESSION=<cookie> npm run files:load-test -- --customer 1 --count 100 --parallel 20
```

`LEDGER_SESSION` is the `ledger_session` cookie from the browser (developer tools, Application, Cookies), for a user who can change the books. Options: `--count` (default 50), `--parallel` (default 10), `--url` (default `http://localhost:3000`), `--keep` to leave the files in place. It only removes what it uploaded. Use development data: removed files stay in the table as `deleted` rows, like any removal. For timings close to production, run it against `npm run build && npm start` rather than `npm run dev`.

## Tests

`tests/files.test.ts` replaces `storage.ts` with an in-memory stand-in, so `npm test` needs no Garage. It covers the upload rules, the content check, removal, clearing abandoned uploads (including storage failing midway), races (30 uploads at once, two removals at once, removal against posting, confirm against the cleanup), the triggers (with raw SQL) and the 401 for signed-out API calls.
