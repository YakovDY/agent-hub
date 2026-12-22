/**
 * FB-105: the one package a release does not carry. `bundle.json` pins it (`npm`: name, version,
 * SHA-512); `completeVersion` puts it at `<version folder>/node_modules/<name>`, from the folder
 * given, from `<install root>/npm/` or from the npm registry, and keeps the checked file in
 * `<install root>/npm/`. Nothing is unpacked before its hash is right, no `npm`, no `tar` and no
 * install script runs, and the folder appears by one rename. A version folder without a pin
 * (0.3.x and older, today's bundles) and a checkout are left alone.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";
import { listVersions, VERSIONS_NAME } from "./layout.ts";
import { UpdateFetchError } from "./update-error.ts";
import { safeEntryName } from "./zip-extract.ts";

/** The only package a release may pin. */
export const SDK_PACKAGE = "@anthropic-ai/claude-agent-sdk";
export const DEFAULT_NPM_REGISTRY = "https://registry.npmjs.org";
/** Anthropic's terms for what is fetched. */
export const SDK_TERMS_URL = "https://code.claude.com/docs/en/legal-and-compliance";
/** The folder of the install root that keeps the checked files. */
export const NPM_DIR = "npm";

export interface NpmPin {
  name: string;
  version: string;
  /** `sha512-<base64>`, as npm's lockfile writes it. */
  integrity: string;
}

export interface NpmFetchOptions {
  /** A folder that is searched first (`--from`, or a release source that is a folder). */
  folder?: string | undefined;
  /** The registry's address (default: npm's). */
  registry?: string | undefined;
  fetch?: typeof fetch | undefined;
  /** Free bytes on the volume of `dir`, or null when unknown (default: `statfs`). */
  freeBytes?: ((dir: string) => number | null) | undefined;
  /** Headers (60 s), idle without a byte (60 s), whole download (5 min), the file's size (20 MiB). */
  limits?:
    | Partial<{
        requestMs: number;
        idleMs: number;
        npmTotalMs: number;
        npmBytes: number;
      }>
    | undefined;
  /** Called only when the package has to be put in place, before it is read or downloaded. */
  onFetch?: ((info: { name: string; version: string; from: string }) => void) | undefined;
}

const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const FILE_NAME = /^claude-agent-sdk-\d[0-9A-Za-z.-]*\.tgz$/;
const MAX_BYTES = 20 * 1024 * 1024;
const MAX_UNPACKED = 40 * 1024 * 1024;
const MAX_ENTRIES = 2000;
const ROOM_BYTES = 50 * 1024 * 1024;
const RENAME_TRIES = 6;

/**
 * The pins of a version folder. None when `bundle.json` has no `npm` (or there is no
 * `bundle.json`: a checkout); anything else that is not exactly the one expected package throws.
 */
export function readNpmPins(versionDir: string): NpmPin[] {
  let raw: unknown;
  try {
    raw = (JSON.parse(readFileSync(join(versionDir, "bundle.json"), "utf8")) as { npm?: unknown })
      .npm;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new UpdateFetchError("unpack", "bundle.json cannot be read");
  }
  if (raw === undefined) return [];
  const bad = () => new UpdateFetchError("unpack", "bundle.json has a pin that is not understood");
  if (!Array.isArray(raw) || raw.length > 1) throw bad();
  return raw.map((entry: unknown) => {
    const { name, version, integrity } = (entry ?? {}) as Record<string, unknown>;
    if (
      name !== SDK_PACKAGE ||
      typeof version !== "string" ||
      !VERSION.test(version) ||
      typeof integrity !== "string" ||
      !INTEGRITY.test(integrity)
    ) {
      throw bad();
    }
    return { name, version, integrity };
  });
}

/** `claude-agent-sdk-<version>.tgz`: the registry's own file name. */
export const npmFileName = (pin: NpmPin): string =>
  `${pin.name.slice(pin.name.indexOf("/") + 1)}-${pin.version}.tgz`;

/** The registry: the configured one, else `AGENT_HUB_NPM_REGISTRY`, else npm's. */
export function npmRegistry(configured: unknown, env: NodeJS.ProcessEnv = process.env): string {
  if (typeof configured === "string" && configured !== "") return configured;
  return env.AGENT_HUB_NPM_REGISTRY || DEFAULT_NPM_REGISTRY;
}

export const npmFileUrl = (registry: string, pin: NpmPin): string =>
  `${registry.replace(/\/+$/, "")}/${pin.name}/-/${npmFileName(pin)}`;

/** The end of a terminal message: how to do by hand what did not work. */
export function npmWayOut(error: unknown, again: string): string {
  if (!(error instanceof UpdateFetchError) || error.way === undefined) return "";
  return `Without access to npm: download ${error.way.url} yourself, save it as ${error.way.file}, then run ${again} again.\n`;
}

/** The version of the package at `dir`, when it is this package. */
function installedVersion(dir: string, name: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      name?: unknown;
      version?: unknown;
    };
    return raw.name === name && typeof raw.version === "string" ? raw.version : null;
  } catch {
    return null;
  }
}

const integrityOf = (bytes: Uint8Array): string =>
  `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

function defaultFreeBytes(dir: string): number | null {
  try {
    const stats = statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

/** A file system error as a code: a full disk is `space`, anything else `unpack`. */
function fileError(error: unknown, what: string): UpdateFetchError {
  if (error instanceof UpdateFetchError) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ENOSPC" || code === "EDQUOT") {
    return new UpdateFetchError("space", `${what}: the disk is full`);
  }
  return new UpdateFetchError("unpack", `${what}: ${code ?? (error as Error).message}`);
}

/**
 * Makes the version folder complete: every pinned package is at its place with the pinned
 * version. `fetched` lists what had to be put there (empty: nothing was touched, no request).
 */
export async function completeVersion(
  versionDir: string,
  options: NpmFetchOptions = {},
): Promise<{ fetched: string[] }> {
  const fetched: string[] = [];
  const installRoot = dirname(dirname(resolve(versionDir)));
  for (const pin of readNpmPins(versionDir)) {
    const target = join(versionDir, "node_modules", ...pin.name.split("/"));
    if (installedVersion(target, pin.name) === pin.version) continue;
    const url = npmFileUrl(options.registry || DEFAULT_NPM_REGISTRY, pin);
    const way = { url, file: join(installRoot, NPM_DIR, npmFileName(pin)) };
    try {
      const free = (options.freeBytes ?? defaultFreeBytes)(versionDir);
      if (free !== null && free < ROOM_BYTES) {
        throw new UpdateFetchError(
          "space",
          `${Math.ceil(ROOM_BYTES / 1e6)} MB are needed, ${Math.floor(free / 1e6)} MB are free`,
        );
      }
      const bytes = await packageFile(installRoot, pin, url, options);
      await place(bytes, pin, target);
      keep(installRoot, pin, bytes);
    } catch (error) {
      const failure = fileError(error, `${pin.name} ${pin.version}`);
      failure.way = way;
      throw failure;
    }
    fetched.push(`${pin.name}@${pin.version}`);
  }
  return { fetched };
}

/**
 * The package's file with the right hash, from the folder, the kept files or the registry. A
 * local file that is wrong or unreadable is passed over (a cut copy in `npm/` must not block
 * every update); it is named only when no other source has the right one.
 */
async function packageFile(
  installRoot: string,
  pin: NpmPin,
  url: string,
  options: NpmFetchOptions,
): Promise<Buffer> {
  const name = npmFileName(pin);
  const max = options.limits?.npmBytes ?? MAX_BYTES;
  const wrong = (where: string) =>
    new UpdateFetchError(
      "npm_hash",
      `${where} is not the file this release expects (${pin.name} ${pin.version}: its SHA-512 differs); nothing of it was unpacked`,
    );
  const folders = [options.folder, join(installRoot, NPM_DIR)];
  let refused: string | null = null;
  for (const folder of folders) {
    if (folder === undefined || folder === "") continue;
    const file = join(folder, name);
    if (!existsSync(file)) continue;
    const bytes = readLocal(file, max);
    if (bytes === null || integrityOf(bytes) !== pin.integrity) {
      refused ??= file;
      continue;
    }
    options.onFetch?.({ name: pin.name, version: pin.version, from: file });
    return bytes;
  }
  options.onFetch?.({ name: pin.name, version: pin.version, from: url });
  let bytes: Buffer;
  try {
    bytes = await download(url, pin, max, options);
  } catch (error) {
    if (refused === null) throw error;
    const failure = wrong(refused);
    failure.message += `; and ${(error as Error).message}`;
    throw failure;
  }
  if (integrityOf(bytes) !== pin.integrity) throw wrong(url);
  return bytes;
}

/** The bytes of a local file, or null when it is no file, too large or cannot be read. */
function readLocal(file: string, max: number): Buffer | null {
  try {
    const stat = statSync(file);
    return stat.isFile() && stat.size <= max ? readFileSync(file) : null;
  } catch {
    return null;
  }
}

async function download(
  url: string,
  pin: NpmPin,
  max: number,
  options: NpmFetchOptions,
): Promise<Buffer> {
  if (!/^https?:\/\//i.test(url)) {
    throw new UpdateFetchError("npm_network", "the npm registry is not an http(s) address");
  }
  const limits = options.limits ?? {};
  const controller = new AbortController();
  const stop = () => controller.abort();
  const total = setTimeout(stop, limits.npmTotalMs ?? 5 * 60_000);
  let wait = setTimeout(stop, limits.requestMs ?? 60_000);
  try {
    const response = await (options.fetch ?? fetch)(url, {
      signal: controller.signal,
      redirect: "follow",
    });
    if (!response.ok || response.body === null) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 404) {
        throw new UpdateFetchError(
          "npm_not_found",
          `${pin.name} ${pin.version} is not at ${url} (404)`,
        );
      }
      throw new UpdateFetchError("npm_network", `${url} answered ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let seen = 0;
    const idle = () => {
      clearTimeout(wait);
      wait = setTimeout(stop, limits.idleMs ?? 60_000);
    };
    idle();
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      idle();
      seen += chunk.length;
      if (seen > max) {
        throw new UpdateFetchError("npm_hash", `${url} is larger than this package can be`);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof UpdateFetchError) throw error;
    throw new UpdateFetchError(
      "npm_network",
      controller.signal.aborted
        ? `the download of ${url} stalled or took too long`
        : `${url} could not be downloaded`,
    );
  } finally {
    clearTimeout(total);
    clearTimeout(wait);
  }
}

interface TarFile {
  /** The name below `package/`. */
  name: string;
  data: Buffer;
  executable: boolean;
}

/**
 * The files of a gzipped tar: plain files under `package/` only (no folders, links or long-name
 * records), safe names, within the size limits, ended by the tar's zero block.
 */
export function readPackageTar(bytes: Uint8Array, maxBytes = MAX_UNPACKED): TarFile[] {
  const bad = (why: string) =>
    new UpdateFetchError("unpack", `the package cannot be unpacked: ${why}`);
  let tar: Buffer;
  try {
    // Room for the headers and the padding on top of the files.
    tar = gunzipSync(bytes, { maxOutputLength: maxBytes + (MAX_ENTRIES + 4) * 1024 });
  } catch (error) {
    throw bad(
      (error as NodeJS.ErrnoException).code === "ERR_BUFFER_TOO_LARGE"
        ? "it is too large"
        : "it is cut short or not gzip",
    );
  }
  const text = (from: number, length: number) => {
    const field = tar.subarray(from, from + length);
    const end = field.indexOf(0);
    return field.toString("utf8", 0, end < 0 ? field.length : end);
  };
  const octal = (from: number, length: number) => {
    const value = text(from, length).trim();
    if (!/^[0-7]+$/.test(value)) throw bad("a damaged header");
    return Number.parseInt(value, 8);
  };
  const files: TarFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let at = 0; at + 512 <= tar.length; ) {
    const header = tar.subarray(at, at + 512);
    if (header.every((byte) => byte === 0)) {
      if (files.length === 0) throw bad("it holds no file");
      return files;
    }
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += i >= 148 && i < 156 ? 32 : (header[i] as number);
    if (sum !== octal(at + 148, 8)) throw bad("a damaged header");
    const type = header[156] as number;
    if (type !== 0 && type !== 0x30) throw bad("an entry that is not a plain file");
    const ustar = text(at + 257, 6).startsWith("ustar");
    const prefix = ustar ? text(at + 345, 155) : "";
    const full = prefix === "" ? text(at, 100) : `${prefix}/${text(at, 100)}`;
    let safe: string;
    try {
      safe = safeEntryName(full);
    } catch (error) {
      throw bad((error as Error).message);
    }
    if (safe !== full || !full.startsWith("package/")) throw bad("an entry outside package/");
    const size = octal(at + 124, 12);
    total += size;
    if (total > maxBytes || files.length >= MAX_ENTRIES) throw bad("it is too large");
    if (at + 512 + size > tar.length) throw bad("it is cut short");
    const name = safe.slice("package/".length);
    if (seen.has(name)) throw bad("the same file twice");
    seen.add(name);
    files.push({
      name,
      data: tar.subarray(at + 512, at + 512 + size),
      executable: (octal(at + 100, 8) & 0o100) !== 0,
    });
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw bad("it is cut short");
}

/** Unpacks into a dot-named folder beside the target, then one rename. */
async function place(bytes: Buffer, pin: NpmPin, target: string): Promise<void> {
  const files = readPackageTar(bytes);
  const scope = dirname(target);
  mkdirSync(scope, { recursive: true });
  const stage = join(scope, `.npm-${randomBytes(4).toString("hex")}`);
  const aside = `${stage}.old`;
  try {
    mkdirSync(stage);
    for (const file of files) {
      const path = resolve(stage, ...file.name.split("/"));
      if (!path.startsWith(resolve(stage) + sep)) {
        throw new UpdateFetchError("unpack", "an entry leaves its folder");
      }
      mkdirSync(dirname(path), { recursive: true });
      // Flushed: after a power loss `package.json` must not vouch for files that are empty.
      writeFileSync(path, file.data, { flag: "wx", flush: true });
      if (process.platform !== "win32") chmodSync(path, file.executable ? 0o755 : 0o644);
    }
    if (installedVersion(stage, pin.name) !== pin.version) {
      throw new UpdateFetchError("unpack", "the package does not hold the pinned name and version");
    }
    await moveInto(stage, aside, target, pin);
  } finally {
    removeSoft(stage);
    removeSoft(aside);
  }
}

/** Removes a temporary path; one that is held (Windows) stays and never hides how the step ended. */
function removeSoft(path: string): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch {
    // a leftover with a dot-name is harmless
  }
}

/**
 * The rename, with a few tries (Windows: a virus scanner may hold a new file). Another process
 * that was faster is as good: its folder is used.
 */
async function moveInto(stage: string, aside: string, target: string, pin: NpmPin): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    if (installedVersion(target, pin.name) === pin.version) return;
    try {
      // Something that is not the pinned package goes out of the way, only now that ours is ready.
      if (existsSync(target)) renameSync(target, aside);
      renameSync(stage, target);
      return;
    } catch (error) {
      if (installedVersion(target, pin.name) === pin.version) return;
      if (attempt >= RENAME_TRIES) throw error;
      await new Promise((done) => setTimeout(done, 200 * attempt));
    }
  }
}

/** Keeps the checked file for the next version. It never fails what is already in place. */
function keep(installRoot: string, pin: NpmPin, bytes: Buffer): void {
  const folder = join(installRoot, NPM_DIR);
  const file = join(folder, npmFileName(pin));
  const part = join(folder, `.${randomBytes(4).toString("hex")}.part`);
  try {
    if (existsSync(file) && integrityOf(readFileSync(file)) === pin.integrity) return;
    mkdirSync(folder, { recursive: true });
    writeFileSync(part, bytes, { flush: true });
    renameSync(part, file);
  } catch {
    // the next version downloads it again
  } finally {
    removeSoft(part);
  }
}

/**
 * Removes the kept files that no installed version pins. When one version's pin cannot be read,
 * nothing is removed.
 */
export function pruneNpmFiles(installRoot: string): void {
  const folder = join(installRoot, NPM_DIR);
  let names: string[];
  const pinned = new Set<string>();
  try {
    names = readdirSync(folder);
    for (const version of listVersions(installRoot)) {
      for (const pin of readNpmPins(join(installRoot, VERSIONS_NAME, version))) {
        pinned.add(npmFileName(pin));
      }
    }
  } catch {
    return;
  }
  for (const name of names) {
    const leftover = name.startsWith(".") && name.endsWith(".part");
    if (leftover || (FILE_NAME.test(name) && !pinned.has(name))) {
      rmSync(join(folder, name), { force: true });
    }
  }
}
