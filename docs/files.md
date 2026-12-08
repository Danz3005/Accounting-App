# File storage

Attachments on records: receipts on journal entries and bills, purchase orders on invoices, contracts on customers and suppliers.

**Code:** `src/lib/files` (rules and storage), `src/app/api/files` (JSON API), `src/lib/api.ts` (shared API helpers)

[← Back to the README](../README.md) · [All guides](../README.md#guides)

The bytes of each file live in S3-compatible storage: Garage in development, Amazon S3 or another S3-compatible service in production. The `files` table holds what the books need to know: the record the file is attached to, its name, type and size, the storage key, its status and who uploaded or removed it.

- **Attached to one record** of the same company: a journal entry, invoice, credit note, bill, customer or supplier (`FILE_ENTITY_TYPES`).
- **What can be uploaded:** PDF, PNG or JPEG, up to 10 MB.
- **Storage keys** look like `companies/<company id>/<random id>`. They never contain the file name, so two files called `receipt.pdf` never clash.
- **Uploads and downloads go straight between the browser and storage** with links that work for 5 minutes. File bytes never pass through the Next.js server.

## The API

Every request needs a signed-in member of the company. Listing and downloading are open to every role, viewers included; uploading, confirming and removing need a role that can change the books (bookkeeper, accountant or owner). Errors are JSON, `{ "error": "message" }`, with a status: 400 bad input, 401 not signed in, 403 no access, 404 not found (also for another company's files), 409 a rule refused it.

| Request | Body or query | Answer |
|---|---|---|
| `POST /api/files` | `{ entityType, entityId, fileName, fileSize, mimeType }` | `201 { id, storageKey, uploadUrl }`: the file is `pending` |
| `POST /api/files/:id/confirm` | none | `200` the file, now `ready`, once storage has it with the announced size |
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

## Setting up storage (Garage)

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

   For a real domain, add it to `AllowedOrigins` in that script and run it against the production bucket.

## Tests

`tests/files.test.ts` replaces `storage.ts` with an in-memory stand-in, so `npm test` needs no Garage.
