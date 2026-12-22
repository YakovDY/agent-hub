import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32, deflateRawSync } from "node:zlib";
import { afterAll, describe, expect, it } from "vitest";
import { extractZip, safeEntryName } from "./zip-extract.ts";

const dir = mkdtempSync(join(tmpdir(), "zip-extract-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

interface Item {
  name: string;
  data?: Buffer;
  mode?: number;
  link?: boolean;
}

/** A zip like the release writer's: UTF-8 names flag, deflate, unix modes. */
function makeZip(items: Item[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const item of items) {
    const name = Buffer.from(item.name, "utf8");
    const raw = item.data ?? Buffer.alloc(0);
    const body = deflateRawSync(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc32(raw), 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE((3 << 8) | 20, 4);
    head.writeUInt16LE(20, 6);
    head.writeUInt16LE(0x0800, 8);
    head.writeUInt16LE(8, 10);
    head.writeUInt32LE(crc32(raw), 16);
    head.writeUInt32LE(body.length, 20);
    head.writeUInt32LE(raw.length, 24);
    head.writeUInt16LE(name.length, 28);
    const type = item.link ? 0o120000 : 0o100000;
    head.writeUInt32LE(((type | (item.mode ?? 0o644)) << 16) >>> 0, 38);
    head.writeUInt32LE(offset, 42);
    central.push(head, name);
    offset += 30 + name.length + body.length;
  }
  const size = central.reduce((n, b) => n + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(items.length, 8);
  end.writeUInt16LE(items.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

let counter = 0;
function unpack(items: Item[]): Promise<{ out: string; files: number }> {
  const file = join(dir, `a${counter}.zip`);
  const out = join(dir, `out${counter++}`);
  writeFileSync(file, makeZip(items));
  return extractZip(file, out).then((files) => ({ out, files }));
}

describe("extractZip", () => {
  it("unpacks nested files, a UTF-8 name and an empty file", async () => {
    const big = Buffer.from("hello ".repeat(5000));
    const { out, files } = await unpack([
      { name: "v/" },
      { name: "v/a/b.txt", data: big },
      { name: "v/snow \u2603/index.html", data: Buffer.from("<p>") },
      { name: "v/ключ.txt" },
      { name: "v/bin/run", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
    ]);
    expect(files).toBe(4);
    expect(readFileSync(join(out, "v/a/b.txt"))).toEqual(big);
    expect(readFileSync(join(out, "v/snow \u2603/index.html"), "utf8")).toBe("<p>");
    expect(statSync(join(out, "v/ключ.txt")).size).toBe(0);
    if (process.platform !== "win32") {
      expect(statSync(join(out, "v/bin/run")).mode & 0o111).toBe(0o111);
      expect(statSync(join(out, "v/a/b.txt")).mode & 0o111).toBe(0);
    }
  });

  it.each([
    "../evil.txt",
    "v/../../evil.txt",
    "/etc/evil",
    "C:/evil",
    "c:evil",
    "v\\..\\evil",
    "v//x",
    "./x",
    "",
  ])("refuses the name %j and writes nothing", async (name) => {
    await expect(unpack([{ name: "ok.txt", data: Buffer.from("x") }, { name }])).rejects.toThrow();
    expect(existsSync(join(dir, `out${counter - 1}`))).toBe(false);
  });

  it("refuses a link and a damaged body", async () => {
    await expect(unpack([{ name: "l", data: Buffer.from("/etc"), link: true }])).rejects.toThrow(
      /link/,
    );
    const file = join(dir, "bad.zip");
    const bytes = makeZip([{ name: "f", data: Buffer.from("some text some text") }]);
    bytes[30 + 1 + 3] = (bytes[30 + 1 + 3] ?? 0) ^ 0xff;
    writeFileSync(file, bytes);
    await expect(extractZip(file, join(dir, "bad-out"))).rejects.toThrow();
  });

  it("names the safe form", () => {
    expect(safeEntryName("v/a/")).toBe("v/a");
  });
});
