/**
 * Unpacks a `.zip` with `node:zlib` alone (no `tar.exe`, no `unzip`): the archive is opened once,
 * the central directory is read, and each entry is read from the file and inflated on its own, so
 * only one entry is ever held in memory. Names are UTF-8 with `/` separators (the release writer's
 * form). Hostile names are refused before anything is written: absolute paths, drive letters,
 * backslashes, `..`, empty or NUL-holding names, and links. No Zip64 (the bundles stay below it).
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { crc32, inflateRawSync } from "node:zlib";

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export interface ZipEntry {
  name: string;
  directory: boolean;
  method: number;
  compressed: number;
  size: number;
  crc: number;
  /** The Unix permission bits the writer recorded (0 when none). */
  mode: number;
  offset: number;
}

const MAX_ENTRY_BYTES = 1024 * 1024 * 1024;

/** Returns the safe relative form of an entry name, or throws. */
export function safeEntryName(name: string): string {
  if (name === "" || name.includes("\0")) throw new ZipError("an entry has an empty name");
  if (name.includes("\\")) throw new ZipError(`a backslash in the entry name ${show(name)}`);
  if (name.startsWith("/")) throw new ZipError(`an absolute entry name ${show(name)}`);
  if (/^[A-Za-z]:/.test(name)) throw new ZipError(`a drive letter in the entry name ${show(name)}`);
  const parts = name.replace(/\/$/, "").split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") {
      throw new ZipError(`the entry name ${show(name)} leaves its folder`);
    }
  }
  return parts.join("/");
}

const show = (name: string): string => JSON.stringify(name.slice(0, 80));

/** Reads the central directory of the zip at `path`. */
export async function listZip(path: string): Promise<ZipEntry[]> {
  const file = await open(path, "r");
  try {
    return await readDirectory(file);
  } finally {
    await file.close();
  }
}

type Handle = Awaited<ReturnType<typeof open>>;

async function readAt(file: Handle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await file.read(buffer, done, length - done, position + done);
    if (bytesRead === 0) throw new ZipError("the archive is cut short");
    done += bytesRead;
  }
  return buffer;
}

async function readDirectory(file: Handle): Promise<ZipEntry[]> {
  const total = (await file.stat()).size;
  const tailLength = Math.min(total, 22 + 65535);
  const tail = await readAt(file, total - tailLength, tailLength);
  let end = tail.length - 22;
  while (end >= 0 && tail.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new ZipError("the archive has no end record");
  const count = tail.readUInt16LE(end + 10);
  const size = tail.readUInt32LE(end + 12);
  const offset = tail.readUInt32LE(end + 16);
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    throw new ZipError("Zip64 archives are not supported");
  }
  if (offset + size > total) throw new ZipError("the archive's directory is out of range");
  const dir = await readAt(file, offset, size);
  const entries: ZipEntry[] = [];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > dir.length || dir.readUInt32LE(p) !== 0x02014b50) {
      throw new ZipError("the archive's directory is damaged");
    }
    const flags = dir.readUInt16LE(p + 8);
    const nameLength = dir.readUInt16LE(p + 28);
    const extraLength = dir.readUInt16LE(p + 30);
    const commentLength = dir.readUInt16LE(p + 32);
    const attributes = dir.readUInt32LE(p + 38) >>> 16;
    if (flags & 1) throw new ZipError("encrypted entries are not supported");
    const name = dir.toString("utf8", p + 46, p + 46 + nameLength);
    // Unix type bits: a link (0o120000) is never unpacked.
    if ((attributes & 0o170000) === 0o120000) throw new ZipError(`a link: ${show(name)}`);
    entries.push({
      name,
      directory: name.endsWith("/"),
      method: dir.readUInt16LE(p + 10),
      crc: dir.readUInt32LE(p + 16),
      compressed: dir.readUInt32LE(p + 20),
      size: dir.readUInt32LE(p + 24),
      mode: attributes & 0o7777,
      offset: dir.readUInt32LE(p + 42),
    });
    p += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/**
 * Unpacks the zip `archive` into `dest` (created when missing). Every name is checked first; a
 * bad one stops the run before any file is written. On POSIX the executable bit is kept; on
 * Windows no mode is set.
 */
export async function extractZip(archive: string, dest: string): Promise<number> {
  const root = resolve(dest);
  const file = await open(archive, "r");
  try {
    const entries = await readDirectory(file);
    const targets = entries.map((entry) => {
      const relative = safeEntryName(entry.name);
      const target = resolve(root, ...relative.split("/"));
      if (!target.startsWith(root + sep)) {
        throw new ZipError(`the entry name ${show(entry.name)} leaves its folder`);
      }
      if (entry.method !== 0 && entry.method !== 8) {
        throw new ZipError(`unsupported compression in ${show(entry.name)}`);
      }
      if (entry.size > MAX_ENTRY_BYTES) throw new ZipError(`${show(entry.name)} is too large`);
      return target;
    });
    mkdirSync(root, { recursive: true });
    let files = 0;
    for (const [index, entry] of entries.entries()) {
      const target = targets[index] as string;
      if (entry.directory) {
        mkdirSync(target, { recursive: true });
        continue;
      }
      const local = await readAt(file, entry.offset, 30);
      if (local.readUInt32LE(0) !== 0x04034b50) throw new ZipError("the archive is damaged");
      const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
      const body =
        entry.compressed === 0 ? Buffer.alloc(0) : await readAt(file, start, entry.compressed);
      const data = entry.method === 0 ? body : inflateRawSync(body);
      if (data.length !== entry.size || crc32(data) !== entry.crc) {
        throw new ZipError(`${show(entry.name)} is damaged`);
      }
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, data);
      if (process.platform !== "win32") chmodSync(target, entry.mode & 0o100 ? 0o755 : 0o644);
      files++;
    }
    return files;
  } finally {
    await file.close();
  }
}
