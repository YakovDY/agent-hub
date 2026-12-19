/**
 * `host.token` (AD-44): 32 random bytes as base64url on one line, mode 0600. The core presents
 * it in `hello`; each session host reads it from the path in its spec, so the token never
 * appears in argv or env. A core with no valid token creates one.
 */

import { randomBytes } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileGuard } from "@agent-hub/platform/fs";

const TOKEN = /^([A-Za-z0-9_-]{43})\r?\n?$/;

/** The token of a `host.token` file's text, or null when it is not one valid line. */
export function parseHostToken(text: string): string | null {
  return TOKEN.exec(text)?.[1] ?? null;
}

/** Returns the token in `path`, creating the file (atomically, 0600) when missing or malformed. */
export function ensureHostToken(path: string): string {
  let text: string | null = null;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const existing = text === null ? null : parseHostToken(text);
  if (existing !== null) {
    fileGuard.secureFileSync(path);
    return existing;
  }
  const token = randomBytes(32).toString("base64url");
  const tmp = `${path}.${process.pid}.tmp`;
  // win32: the file gets its own private list before the secret is in it (no-op elsewhere).
  fileGuard.prepareSecretSync(tmp);
  writeFileSync(tmp, `${token}\n`, { mode: 0o600 });
  fileGuard.secureFileSync(tmp);
  renameSync(tmp, path);
  return token;
}
