/**
 * `hook.token` (AD-27): one header line, `Authorization: Bearer <43-char base64url>`, mode
 * 0600, which the shim passes to curl as a header file so the token never appears in `argv`.
 * A core with no valid token creates one; the installer (story 1.6) reuses it.
 */
import { randomBytes } from "node:crypto";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";

const TOKEN_LINE = /^Authorization: Bearer ([A-Za-z0-9_-]{43})\r?\n?$/;

/** The token of a `hook.token` file's text, or null when the text is not one valid line. */
export function parseHookToken(text: string): string | null {
  return TOKEN_LINE.exec(text)?.[1] ?? null;
}

/**
 * Returns the token in `path`, creating the file (atomically, 0600) when it is missing or
 * malformed. An existing valid file is kept and set to 0600. Throws on I/O errors.
 */
export function ensureHookToken(path: string): string {
  let text: string | null = null;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const existing = text === null ? null : parseHookToken(text);
  if (existing !== null) {
    chmodSync(path, 0o600);
    return existing;
  }
  const token = randomBytes(32).toString("base64url");
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `Authorization: Bearer ${token}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  return token;
}
