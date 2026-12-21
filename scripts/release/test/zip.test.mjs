import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readZip, zipChunks } from "../lib/zip.mjs";

const dir = mkdtempSync(join(tmpdir(), "rel-zip-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const entries = [
  { name: "v/a.txt", data: Buffer.from("hello ".repeat(500)), mode: 0o644 },
  { name: "v/bin/run", data: Buffer.from("#!/bin/sh\n"), mode: 0o755 },
  { name: "v/ключ.txt", data: Buffer.alloc(0), mode: 0o644 },
];
const bytes = Buffer.concat(zipChunks(entries, Date.UTC(2026, 11, 1, 10)));
const hasUnzip = spawnSync("unzip", ["-v"]).status === 0;

describe("zip writer", () => {
  it("reads back with our reader, modes kept", () => {
    const z = readZip(bytes);
    expect([...z.keys()]).toEqual(entries.map((e) => e.name));
    expect(z.get("v/a.txt").data().toString()).toBe("hello ".repeat(500));
    expect(z.get("v/bin/run").mode).toBe(0o755);
    expect(z.get("v/ключ.txt").data().length).toBe(0);
  });
  it("is the same bytes twice", () => {
    expect(Buffer.concat(zipChunks(entries, Date.UTC(2026, 11, 1, 10)))).toEqual(bytes);
  });
  it.skipIf(!hasUnzip)("passes `unzip -t` and keeps the executable bit and UTF-8 names", () => {
    const file = join(dir, "t.zip");
    writeFileSync(file, bytes);
    expect(spawnSync("unzip", ["-t", file], { encoding: "utf8" }).status).toBe(0);
    const out = join(dir, "out");
    expect(spawnSync("unzip", ["-q", file, "-d", out]).status).toBe(0);
    const listing = spawnSync("unzip", ["-Z", file], { encoding: "utf8" }).stdout;
    expect(listing).toMatch(/-rwxr-xr-x.*v\/bin\/run/);
    expect(readdirSync(join(out, "v"))).toContain("ключ.txt");
  });
});
