/**
 * FB-97: the folder listing in a real child process: a normal listing, and a hung one that is
 * killed at the limit without blocking the core's own file work.
 */
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FolderRunner } from "../src/domain/folders-child.ts";
import { createSandbox, type Sandbox } from "./support/sandbox.ts";

const request = (path: string) => ({
  path,
  hidden: false,
  homeDir: "/nonexistent-home",
  platform: process.platform,
  projects: [],
});

describe("FolderRunner (FB-97)", () => {
  let sandbox: Sandbox;
  beforeEach(() => {
    sandbox = createSandbox("folders-child");
  });
  afterEach(() => sandbox.remove());

  it("lists a folder through the real child and leaves no child behind", async () => {
    sandbox.dir("p/a");
    sandbox.dir("p/b");
    const runner = new FolderRunner();
    const result = await runner.list(request(join(sandbox.dir("p"))));
    expect(result.ok && result.listing.folders.map((f) => f.name)).toEqual(["a", "b"]);
    expect(runner.running).toBe(0);
  });

  it("kills a hung child at the limit, and the core's own file calls keep working", async () => {
    const fifo = join(sandbox.dir("x"), "pipe");
    execFileSync("mkfifo", [fifo]);
    const stub = new URL("./support/folders-hang-stub.mjs", import.meta.url);
    const runner = new FolderRunner({ entry: stub, limitMs: 400, maxChildren: 2 });
    // Five requests: two run (and hang five opens each), three wait for a slot and give up.
    const results = await Promise.all(Array.from({ length: 5 }, () => runner.list(request(fifo))));
    for (const result of results) expect(result).toEqual({ ok: false, code: "path_not_readable" });
    expect(runner.running).toBe(0);
    const file = join(sandbox.dir("y"), "f.txt");
    await writeFile(file, "alive");
    expect(await readFile(file, "utf8")).toBe("alive");
  });

  it("refuses new work after stop", async () => {
    const runner = new FolderRunner();
    runner.stop();
    expect(await runner.list(request("/"))).toEqual({ ok: false, code: "path_not_readable" });
  });
});
