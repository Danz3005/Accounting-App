// Whether file storage is set up in .env. Kept apart from storage.ts, which
// the tests replace with an in-memory stand-in.

/** True when every S3_ setting the storage client needs is filled in. */
export function fileStorageAvailable(): boolean {
  return ["S3_ENDPOINT", "S3_REGION", "S3_BUCKET", "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"].every(
    (name) => (process.env[name] ?? "").trim() !== "",
  );
}
