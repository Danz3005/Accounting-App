/**
 * Lets the browser upload to and download from the bucket (CORS).
 * Run once per bucket: npx tsx --env-file=.env scripts/garage-cors.ts
 */
import { PutBucketCorsCommand, S3Client } from "@aws-sdk/client-s3";

/** The pages allowed to upload: `npm run dev` (3000) and the e2e server (3001). Add a real domain here. */
const ORIGINS = ["http://localhost:3000", "http://localhost:3001"];

async function main() {
  const s3 = new S3Client({
    endpoint: process.env.S3_ENDPOINT,
    region: process.env.S3_REGION,
    forcePathStyle: true,
    credentials: {
      accessKeyId: process.env.S3_ACCESS_KEY_ID!,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY!,
    },
  });

  await s3.send(
    new PutBucketCorsCommand({
      Bucket: process.env.S3_BUCKET,
      CORSConfiguration: {
        // One rule per origin: Garage answers with every origin of the matching
        // rule, and browsers refuse an answer that names more than one.
        CORSRules: ORIGINS.map((origin) => ({
          AllowedOrigins: [origin],
          AllowedMethods: ["PUT", "GET"],
          AllowedHeaders: ["content-type"],
          MaxAgeSeconds: 3000,
        })),
      },
    }),
  );
  console.log(`Pages on ${ORIGINS.join(" and ")} can now upload to ${process.env.S3_BUCKET}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
