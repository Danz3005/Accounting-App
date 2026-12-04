import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";

const argon2Async = promisify(argon2);

/** OWASP-recommended argon2id settings: 19 MiB memory, 2 passes, 1 lane. */
const PARAMS = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 } as const;

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/**
 * Unicode-normalizes a password (NFKC, as NIST SP 800-63B recommends) so the
 * same characters typed on different keyboards or input methods produce the
 * same bytes. Example: "é" can arrive as one code point or as "e" + accent.
 */
export function normalizePassword(password: string): string {
  return password.normalize("NFKC");
}

/** Returns a PHC string: $argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash> */
export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16);
  const hash = await argon2Async("argon2id", { message: normalizePassword(password), nonce, ...PARAMS });
  return `$argon2id$v=19$m=${PARAMS.memory},t=${PARAMS.passes},p=${PARAMS.parallelism}$${b64(nonce)}$${b64(hash)}`;
}

interface Parsed {
  memory: number;
  passes: number;
  parallelism: number;
  nonce: Buffer;
  hash: Buffer;
}

function parse(phc: string): Parsed | null {
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/.exec(phc);
  if (!m) return null;
  return {
    memory: Number(m[1]),
    passes: Number(m[2]),
    parallelism: Number(m[3]),
    nonce: Buffer.from(m[4], "base64"),
    hash: Buffer.from(m[5], "base64"),
  };
}

/**
 * Constant-time check of a password against a stored hash, using the hash's
 * own parameters. Tries the normalized password first; hashes made before
 * normalization existed are still accepted with the password as typed.
 */
export async function verifyPassword(password: string, phc: string): Promise<boolean> {
  const normalized = normalizePassword(password);
  if (await matches(normalized, phc)) return true;
  return normalized !== password && matches(password, phc);
}

async function matches(password: string, phc: string): Promise<boolean> {
  const p = parse(phc);
  if (!p) return false;
  const candidate = await argon2Async("argon2id", {
    message: password,
    nonce: p.nonce,
    memory: p.memory,
    passes: p.passes,
    parallelism: p.parallelism,
    tagLength: p.hash.length,
  });
  return candidate.length === p.hash.length && timingSafeEqual(candidate, p.hash);
}

/** True if the hash was made with weaker settings than today's. */
export function needsRehash(phc: string): boolean {
  const p = parse(phc);
  return !p || p.memory < PARAMS.memory || p.passes < PARAMS.passes || p.hash.length < PARAMS.tagLength;
}

/** A real hash of a random password, so unknown emails cost the same time as known ones. */
let dummyHash: Promise<string> | undefined;
export function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  return dummyHash;
}

function b64(buf: Buffer): string {
  return buf.toString("base64").replace(/=+$/, "");
}
