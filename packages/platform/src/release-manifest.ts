/**
 * The release manifest (FB-98 D2): what `scripts/release` writes and the updater reads. Pure
 * apart from `checkFile`, which streams a file. The signature is Ed25519 over the exact bytes
 * of `manifest.json`, checked against a list of public keys (raw 32 bytes, base64).
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { createReadStream } from "node:fs";

export interface ManifestFile {
  /** `<os>-<arch>`, as Node names them: `darwin-arm64`, `win32-x64`, `linux-x64`. */
  platform: string;
  name: string;
  size: number;
  sha256: string;
}

export interface ReleaseManifest {
  schema: 1;
  version: string;
  commit: string;
  createdAt: string;
  notes?: string;
  /** SHA-256 of what `install` writes into Claude Code's settings, the service and the MCP entry. */
  settings: string;
  files: ManifestFile[];
}

const SEMVER =
  /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const PLATFORM = /^(darwin|win32|linux)-(x64|arm64)$/;
const HEX64 = /^[0-9a-f]{64}$/;

export interface Version {
  core: [number, number, number];
  pre: string[];
}

/** Parses `x.y.z[-pre][+build]`; build data is dropped. Null when it is not semver. */
export function parseVersion(text: string): Version | null {
  const m = SEMVER.exec(text);
  if (m === null) return null;
  const core = [Number(m[1]), Number(m[2]), Number(m[3])] as [number, number, number];
  if (!core.every(Number.isSafeInteger)) return null;
  return { core, pre: m[4] === undefined ? [] : m[4].split(".") };
}

/** Negative when `a` is lower, positive when higher, 0 when equal (build data ignored; a prerelease is lower). */
export function compareVersions(a: string, b: string): number {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (x === null || y === null) throw new Error(`not a semver version: ${x === null ? a : b}`);
  for (let i = 0; i < 3; i++) {
    const d = (x.core[i] as number) - (y.core[i] as number);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  if (x.pre.length === 0 || y.pre.length === 0) {
    return x.pre.length === y.pre.length ? 0 : x.pre.length === 0 ? 1 : -1;
  }
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i];
    const q = y.pre[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Number(p) < Number(q) ? -1 : 1;
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
  return 0;
}

export function isNewerVersion(candidate: string, installed: string): boolean {
  return compareVersions(candidate, installed) > 0;
}

function fileProblem(entry: unknown, index: number): string | null {
  const at = `files[${index}]`;
  if (typeof entry !== "object" || entry === null) return `${at} is not an object`;
  const f = entry as Record<string, unknown>;
  if (typeof f.platform !== "string" || !PLATFORM.test(f.platform)) return `${at}.platform`;
  if (
    typeof f.name !== "string" ||
    f.name === "" ||
    f.name === "." ||
    f.name === ".." ||
    /[/\\]/.test(f.name) ||
    [...f.name].some((c) => c.charCodeAt(0) < 32)
  ) {
    return `${at}.name must be a plain file name`;
  }
  if (typeof f.size !== "number" || !Number.isSafeInteger(f.size) || f.size <= 0) {
    return `${at}.size`;
  }
  if (typeof f.sha256 !== "string" || !HEX64.test(f.sha256)) return `${at}.sha256`;
  return null;
}

/** Parses and validates `manifest.json`; throws an Error naming the first problem. */
export function parseManifest(text: string | Uint8Array): ReleaseManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(typeof text === "string" ? text : Buffer.from(text).toString("utf8"));
  } catch {
    throw new Error("manifest is not JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("manifest is not an object");
  }
  const m = raw as Record<string, unknown>;
  const bad = (what: string): never => {
    throw new Error(`manifest: ${what}`);
  };
  if (m.schema !== 1) bad("unsupported schema");
  if (typeof m.version !== "string" || parseVersion(m.version) === null) bad("version");
  if (typeof m.commit !== "string" || !/^[0-9a-f]{7,64}$/.test(m.commit)) bad("commit");
  if (typeof m.createdAt !== "string" || Number.isNaN(Date.parse(m.createdAt))) bad("createdAt");
  if (m.notes !== undefined && typeof m.notes !== "string") bad("notes");
  if (typeof m.settings !== "string" || !HEX64.test(m.settings)) bad("settings");
  if (!Array.isArray(m.files) || m.files.length === 0) bad("files");
  const seen = new Set<string>();
  for (const [i, entry] of (m.files as unknown[]).entries()) {
    const problem = fileProblem(entry, i);
    if (problem !== null) bad(problem);
    const platform = (entry as ManifestFile).platform;
    if (seen.has(platform)) bad(`two files for ${platform}`);
    seen.add(platform);
  }
  return m as unknown as ReleaseManifest;
}

// DER header of an Ed25519 SubjectPublicKeyInfo; the 32 raw key bytes follow.
const SPKI_ED25519_PREFIX = Buffer.of(
  0x30,
  0x2a,
  0x30,
  0x05,
  0x06,
  0x03,
  0x2b,
  0x65,
  0x70,
  0x03,
  0x21,
  0x00,
);

/** True when `signature` (base64) is an Ed25519 signature of exactly `bytes` by any of `keys` (base64 raw public keys). */
export function verifyManifestSignature(
  bytes: Uint8Array,
  signature: string,
  keys: readonly string[],
): boolean {
  const sig = Buffer.from(signature.trim(), "base64");
  if (sig.length !== 64) return false;
  for (const key of keys) {
    const raw = Buffer.from(key, "base64");
    if (raw.length !== 32) continue;
    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_ED25519_PREFIX, raw]),
      format: "der",
      type: "spki",
    });
    if (verify(null, bytes, publicKey, sig)) return true;
  }
  return false;
}

/** The manifest's file for `platform`, or null. */
export function fileForPlatform(manifest: ReleaseManifest, platform: string): ManifestFile | null {
  return manifest.files.find((f) => f.platform === platform) ?? null;
}

/** Streams `path` and compares size and SHA-256 with `entry`; the problem as text, or null when it matches. */
export async function checkFile(
  path: string,
  entry: Pick<ManifestFile, "size" | "sha256">,
): Promise<string | null> {
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of createReadStream(path)) {
      size += (chunk as Buffer).length;
      hash.update(chunk as Buffer);
    }
  } catch (error) {
    return `cannot read the file: ${(error as NodeJS.ErrnoException).code ?? "error"}`;
  }
  if (size !== entry.size) return `size ${size}, expected ${entry.size}`;
  if (hash.digest("hex") !== entry.sha256) return "SHA-256 does not match";
  return null;
}
