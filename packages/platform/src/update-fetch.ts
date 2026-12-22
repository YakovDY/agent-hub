/**
 * FB-64 D4: getting a release into `<install root>/versions/<version>`, for both halves (the
 * core's background download and `agent-hub update --from <folder>`): the manifest from a source,
 * then the platform's archive verified (size, SHA-256) and unpacked. A source is an `https://`
 * (or `http://`, tests) address that holds `manifest.json`, `manifest.sig` and the archives, or a
 * folder with the same files. Nothing about the user or the hub is sent; no token is ever used.
 *
 * FB-105: a version is only complete with the package its `bundle.json` pins (`npm-package.ts`),
 * so `fetchVersion` puts that in place too, also for a folder that was unpacked before.
 *
 * Every failure is an `UpdateFetchError` with a code the status shows: `network`, `not_found`,
 * `manifest`, `signature`, `platform`, `size`, `hash`, `space`, `unpack`, `npm_network`,
 * `npm_not_found`, `npm_hash`. Temp names start with a dot (never taken for a version) and are
 * removed on every exit.
 */
import { randomBytes } from "node:crypto";
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { listVersions, VERSIONS_NAME } from "./layout.ts";
import { completeVersion, type NpmFetchOptions } from "./npm-package.ts";
import { RELEASE_PUBLIC_KEYS } from "./release-keys.ts";
import {
  checkFile,
  fileForPlatform,
  openManifest,
  type ReleaseManifest,
} from "./release-manifest.ts";
import { runTool, type ToolRunner } from "./service.ts";
import { UpdateFetchError } from "./update-error.ts";
import { extractZip, ZipError } from "./zip-extract.ts";

/** Where releases come from when `updates.source` is not set (the latest GitHub release). */
export const DEFAULT_UPDATE_SOURCE =
  "https://github.com/YakovDY/agent-hub/releases/latest/download";

export { type UpdateFetchCode, UpdateFetchError } from "./update-error.ts";

export interface UpdateFetchOptions {
  /** Public keys the signature must match (default: the release keys). */
  keys?: readonly string[];
  /** `<os>-<arch>` as the manifest names it (default: this machine). */
  platform?: string;
  fetch?: typeof fetch;
  /** Runs `tar` for `.tar.gz` (default: the real one); zips are unpacked in process. */
  run?: ToolRunner;
  /** Free bytes on the volume of `dir`, or null when unknown (default: `statfs`). */
  freeBytes?: (dir: string) => number | null;
  env?: NodeJS.ProcessEnv;
  /**
   * Upper bounds: the manifest (1 MiB), the answer's headers (60 s) and a small body (60 s), a big
   * download's idle time without a byte (60 s) and its whole time (30 minutes), the unpack (120 s).
   */
  limits?: Partial<{
    manifestBytes: number;
    requestMs: number;
    idleMs: number;
    totalMs: number;
    unpackMs: number;
    npmTotalMs: number;
    npmBytes: number;
  }>;
  /** FB-105: the registry of the pinned package (default: npm's). */
  npmRegistry?: string;
  /** FB-105: called when the pinned package has to be put in place. */
  onNpmFetch?: NpmFetchOptions["onFetch"];
}

/** What `completeVersion` takes from these options; `folder` is searched for the file first. */
export function npmOptionsOf(options: UpdateFetchOptions, folder?: string): NpmFetchOptions {
  return {
    folder,
    registry: options.npmRegistry,
    fetch: options.fetch,
    freeBytes: options.freeBytes,
    limits: options.limits,
    onFetch: options.onNpmFetch,
  };
}

export interface FetchedManifest {
  manifest: ReleaseManifest;
  /** The exact bytes that were verified, and the base64 signature. */
  bytes: Uint8Array;
  signature: string;
}

const isUrl = (source: string): boolean => /^https?:\/\//i.test(source);
const join2 = (base: string, name: string): string => `${base.replace(/\/+$/, "")}/${name}`;

function platformOf(options: UpdateFetchOptions): string {
  return options.platform ?? `${process.platform}-${process.arch}`;
}

async function readSmall(
  source: string,
  name: string,
  options: UpdateFetchOptions,
  max: number,
): Promise<Uint8Array> {
  if (!isUrl(source)) {
    try {
      const bytes = readFileSync(join(source, name));
      if (bytes.length > max) throw new UpdateFetchError("manifest", `${name} is too large`);
      return bytes;
    } catch (error) {
      if (error instanceof UpdateFetchError) throw error;
      const code = (error as NodeJS.ErrnoException).code;
      throw new UpdateFetchError(
        code === "ENOENT" ? "not_found" : "network",
        `${name}: ${code ?? "error"}`,
      );
    }
  }
  const request = await get(join2(source, name), options);
  // The headers came; a small body gets the same time again.
  const timer = setTimeout(request.abort, options.limits?.requestMs ?? 60_000);
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await request.response.arrayBuffer());
  } catch {
    throw new UpdateFetchError("network", `${name}: the answer broke off`);
  } finally {
    clearTimeout(timer);
  }
  if (bytes.length > max) throw new UpdateFetchError("manifest", `${name} is too large`);
  return bytes;
}

/** A request that is aborted by `abort()`; `headersDone` ends the wait for the answer's headers. */
interface Request {
  response: Response;
  abort(): void;
}

async function get(url: string, options: UpdateFetchOptions): Promise<Request> {
  const requestMs = options.limits?.requestMs ?? 60_000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), requestMs);
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(url, {
      signal: controller.signal,
      redirect: "follow",
    });
  } catch {
    throw new UpdateFetchError("network", "the address did not answer");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 404) throw new UpdateFetchError("not_found", "not found (404)");
  if (!response.ok)
    throw new UpdateFetchError("network", `the address answered ${response.status}`);
  return { response, abort: () => controller.abort() };
}

/** Reads and verifies `manifest.json` with `manifest.sig` (signature first, then the content). */
export async function fetchManifest(
  source: string,
  options: UpdateFetchOptions = {},
): Promise<FetchedManifest> {
  const max = options.limits?.manifestBytes ?? 1024 * 1024;
  const bytes = await readSmall(source, "manifest.json", options, max);
  const signature = Buffer.from(await readSmall(source, "manifest.sig", options, 4096))
    .toString("utf8")
    .trim();
  try {
    return {
      manifest: openManifest(bytes, signature, options.keys ?? RELEASE_PUBLIC_KEYS),
      bytes,
      signature,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new UpdateFetchError(
      message.includes("signature") || message.includes("unsigned") ? "signature" : "manifest",
      message,
    );
  }
}

function defaultFreeBytes(dir: string): number | null {
  try {
    const stats = statfsSync(dir);
    return Number(stats.bavail) * Number(stats.bsize);
  } catch {
    return null;
  }
}

export interface FetchedVersion {
  version: string;
  /** `<install root>/versions/<version>`. */
  dir: string;
  /** False when the folder was already there and valid (nothing downloaded). */
  fresh: boolean;
}

/**
 * Downloads (or copies) the platform's archive of `manifest`, checks its size and SHA-256,
 * unpacks it beside the versions and renames it to `versions/<version>`. A valid folder of that
 * version that is already there is kept. Checks the free space first (archive plus unpacked, at
 * least four times the archive). Then the version's pinned package is put in place; when that
 * fails the unpacked folder stays, and the next call only does this step.
 */
export async function fetchVersion(
  source: string,
  manifest: ReleaseManifest,
  installRoot: string,
  options: UpdateFetchOptions = {},
): Promise<FetchedVersion> {
  const version = manifest.version;
  const dir = join(installRoot, VERSIONS_NAME, version);
  const npm = npmOptionsOf(options, isUrl(source) ? undefined : source);
  if (listVersions(installRoot).includes(version)) {
    await completeVersion(dir, npm);
    return { version, dir, fresh: false };
  }
  const entry = fileForPlatform(manifest, platformOf(options));
  if (entry === null) {
    throw new UpdateFetchError("platform", `this release has no file for ${platformOf(options)}`);
  }
  const versions = join(installRoot, VERSIONS_NAME);
  mkdirSync(versions, { recursive: true });
  const free = (options.freeBytes ?? defaultFreeBytes)(versions);
  if (free !== null && free < entry.size * 4) {
    throw new UpdateFetchError(
      "space",
      `${Math.ceil((entry.size * 4) / 1e6)} MB are needed, ${Math.floor(free / 1e6)} MB are free`,
    );
  }
  const tag = randomBytes(4).toString("hex");
  const part = join(installRoot, `.download-${tag}-${entry.name}`);
  const unpack = join(versions, `.unpack-${tag}`);
  try {
    await place(source, entry.name, part, entry.size, options);
    const problem = await checkFile(part, entry);
    if (problem !== null) {
      throw new UpdateFetchError(problem.startsWith("size") ? "size" : "hash", problem);
    }
    mkdirSync(unpack, { recursive: true });
    if (entry.name.endsWith(".zip")) {
      // Our own reader: Windows has no tool this can lean on (tar.exe fails on non-ASCII names).
      try {
        await extractZip(part, unpack);
      } catch (error) {
        const why = error instanceof ZipError ? error.message : "the file cannot be read";
        throw new UpdateFetchError("unpack", `the archive cannot be unpacked: ${why}`);
      }
    } else {
      const tar = await (options.run ?? runTool)("tar", ["-xf", part, "-C", unpack], {
        timeoutMs: options.limits?.unpackMs ?? 120_000,
      });
      if (!tar.ok) throw new UpdateFetchError("unpack", `tar failed (${tar.code})`);
    }
    if (readdirSync(unpack).join("|") !== version) {
      throw new UpdateFetchError(
        "unpack",
        "the archive does not hold exactly one folder named for the version",
      );
    }
    const inner = join(unpack, version);
    const named = readBundleName(inner);
    if (named !== version)
      throw new UpdateFetchError("unpack", "bundle.json does not name this version");
    if (existsSync(dir))
      throw new UpdateFetchError("unpack", `${dir} exists and is not a valid version`);
    renameSync(inner, dir);
  } finally {
    rmSync(part, { force: true });
    rmSync(unpack, { recursive: true, force: true });
  }
  await completeVersion(dir, npm);
  return { version, dir, fresh: true };
}

function readBundleName(dir: string): string | null {
  try {
    const raw = JSON.parse(readFileSync(join(dir, "bundle.json"), "utf8")) as { version?: unknown };
    return typeof raw.version === "string" ? raw.version : null;
  } catch {
    return null;
  }
}

/** Copies or downloads `name` of the source to `to`, never more than `size` bytes. */
async function place(
  source: string,
  name: string,
  to: string,
  size: number,
  options: UpdateFetchOptions,
): Promise<void> {
  mkdirSync(dirname(to), { recursive: true });
  let body: Readable;
  let touch = (): void => {};
  let idle: NodeJS.Timeout | undefined;
  let total: NodeJS.Timeout | undefined;
  if (isUrl(source)) {
    const request = await get(join2(source, name), options);
    if (request.response.body === null) throw new UpdateFetchError("network", "empty answer");
    body = Readable.fromWeb(request.response.body as never);
    // 60 s without a byte, 30 minutes at most (a slow but steady link finishes).
    const idleMs = options.limits?.idleMs ?? 60_000;
    const totalMs = options.limits?.totalMs ?? 30 * 60_000;
    const stop = () => {
      request.abort();
      body.destroy(new UpdateFetchError("network", "the download stalled or took too long"));
    };
    touch = () => {
      clearTimeout(idle);
      idle = setTimeout(stop, idleMs);
    };
    touch();
    total = setTimeout(stop, totalMs);
  } else {
    const from = join(source, name);
    if (!existsSync(from)) throw new UpdateFetchError("not_found", `${name} is not in ${source}`);
    body = createReadStream(from);
  }
  let seen = 0;
  body.on("data", (chunk: Buffer) => {
    touch();
    seen += chunk.length;
    if (seen > size)
      body.destroy(new UpdateFetchError("size", "more bytes than the manifest says"));
  });
  try {
    await pipeline(body, createWriteStream(to, { mode: 0o600 }));
  } catch (error) {
    if (error instanceof UpdateFetchError) throw error;
    throw new UpdateFetchError("network", "the download broke off");
  } finally {
    clearTimeout(idle);
    clearTimeout(total);
  }
}
