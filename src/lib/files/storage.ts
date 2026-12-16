import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

// Talks to S3-compatible storage (Garage in development), configured in .env:
// S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY.
// The browser uploads and downloads with short-lived presigned links, so file
// bytes never pass through the Next.js server.

const s3 = new S3Client({
  endpoint: process.env.S3_ENDPOINT,
  region: process.env.S3_REGION,
  forcePathStyle: true,
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
  },
  // Without this the SDK adds a checksum to upload links and browser uploads fail.
  requestChecksumCalculation: "WHEN_REQUIRED",
});

/** A 5-minute link the browser can PUT the file to, locked to this exact type and size. */
export async function createUploadUrl(storageKey: string, mimeType: string, fileSize: number) {
  const command = new PutObjectCommand({
    Bucket: process.env.S3_BUCKET,
    Key: storageKey,
    ContentType: mimeType,
    ContentLength: fileSize,
  });

  return getSignedUrl(s3, command, {
    expiresIn: 300,
    signableHeaders: new Set(["content-type", "content-length"]),
  });
}

/** The stored file's size in bytes, or null when nothing has been uploaded under that key. */
export async function getStoredFileSize(storageKey: string): Promise<number | null> {
  try {
    const head = await s3.send(new HeadObjectCommand({ Bucket: process.env.S3_BUCKET, Key: storageKey }));
    return head.ContentLength ?? null;
  } catch (err) {
    if ((err as { name?: string }).name === "NotFound") return null;
    throw err;
  }
}

/**
 * The first bytes of the stored file (up to `length`), or null when nothing
 * is stored under that key. Used to check that the contents match the type.
 */
export async function readStoredFileStart(storageKey: string, length = 1024): Promise<Uint8Array | null> {
  try {
    const res = await s3.send(
      new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: storageKey, Range: `bytes=0-${length - 1}` }),
    );
    return res.Body ? await res.Body.transformToByteArray() : new Uint8Array();
  } catch (err) {
    if ((err as { name?: string }).name === "NoSuchKey") return null;
    throw err;
  }
}

/**
 * A 5-minute link to the file under its original name. With viewAs (the stored type) the browser shows it
 * in the page instead of saving it: the Documents viewer puts a PDF in a frame and reads a CSV.
 */
export async function createDownloadUrl(storageKey: string, fileName: string, viewAs: string | null = null) {
  const command = new GetObjectCommand({
    Bucket: process.env.S3_BUCKET,
    Key: storageKey,
    ResponseContentDisposition: `${viewAs ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    ...(viewAs ? { ResponseContentType: viewAs } : {}),
  });
  return getSignedUrl(s3, command, { expiresIn: 300 });
}

/** Deletes the stored bytes. Safe to call when nothing was uploaded under that key. */
export async function deleteStoredFile(storageKey: string): Promise<void> {
  await s3.send(new DeleteObjectCommand({ Bucket: process.env.S3_BUCKET, Key: storageKey }));
}
