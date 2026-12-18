/**
 * `vapid.json` (AD-75): the hub's VAPID key pair for Web Push, `{publicKey, privateKey}` as
 * base64url, mode 0600, written atomically like `hook.token`. The private key is never logged.
 */
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileGuard } from "@agent-hub/platform/fs";
import webpush from "web-push";

export interface VapidKeys {
  /** Uncompressed P-256 point, 65 bytes, base64url. */
  publicKey: string;
  /** Raw P-256 scalar, 32 bytes, base64url. */
  privateKey: string;
}

export interface EnsuredVapid {
  keys: VapidKeys;
  /** True when this call wrote a new pair (the caller drops every subscription, AD-75). */
  created: boolean;
}

const PUBLIC = /^[A-Za-z0-9_-]{87}$/;
const PRIVATE = /^[A-Za-z0-9_-]{43}$/;

/** The key pair in a `vapid.json` text, or null when it is malformed. */
export function parseVapid(text: string): VapidKeys | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { publicKey, privateKey } = value as Record<string, unknown>;
  if (typeof publicKey !== "string" || typeof privateKey !== "string") return null;
  if (!PUBLIC.test(publicKey) || !PRIVATE.test(privateKey)) return null;
  // A 65-byte point starts with 0x04 ("BA" in base64url).
  if (Buffer.from(publicKey, "base64url")[0] !== 0x04) return null;
  return { publicKey, privateKey };
}

/**
 * Returns the pair in `path`, creating the file (atomically, 0600) when it is missing or
 * unreadable as a key pair. An existing valid file is kept and set to 0600. Throws on I/O errors
 * other than a missing file.
 */
export function ensureVapid(path: string): EnsuredVapid {
  let text: string | null = null;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const existing = text === null ? null : parseVapid(text);
  if (existing !== null) {
    fileGuard.secureFileSync(path);
    return { keys: existing, created: false };
  }
  const keys = webpush.generateVAPIDKeys();
  const tmp = `${path}.${process.pid}.tmp`;
  // win32: the file gets its own private list before the secret is in it (no-op elsewhere).
  fileGuard.prepareSecretSync(tmp);
  writeFileSync(tmp, `${JSON.stringify(keys)}\n`, { mode: 0o600 });
  fileGuard.secureFileSync(tmp);
  renameSync(tmp, path);
  return { keys, created: true };
}
