/** The start kit (FB-106): what a person without our repo gets. */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { scanDist } from "../../web/scripts/csp-scan.ts";
import * as library from "../src/index.ts";

const REPO = join(import.meta.dirname, "..", "..", "..");
const TSC = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin",
  "tsc",
);
const work = mkdtempSync(join(tmpdir(), "ah-kit-"));
const kit = join(work, "kit");
const node = (args: string[], cwd = work) =>
  execFileSync(process.execPath, args, { cwd, encoding: "utf8" });
const read = (...parts: string[]) => readFileSync(join(kit, ...parts), "utf8");

beforeAll(() => {
  // Through a link, as a release reaches its temp worktree on macOS.
  symlinkSync(REPO, join(work, "repo"), "junction");
  const builder = join(work, "repo", "packages", "client", "scripts", "build-kit.ts");
  node([builder, "--version", "9.8.7", "--out", kit]);
}, 180_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("the start kit", () => {
  it("holds the guide, the brief, the reference, the licences and a site of its own", () => {
    const files = readdirSync(kit, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => !file.startsWith("client/types/"));
    expect(files.sort()).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "LICENSES.txt",
      "README.md",
      "client",
      "client/LICENSES.txt",
      "client/hub-client.js",
      "client/package.json",
      "client/types",
      "reference",
      "reference/openapi.json",
      "reference/reference.md",
      "site",
      "site/app.js",
      "site/dom.js",
      "site/errors.js",
      "site/hub-client.js",
      "site/index.html",
      "site/requests.js",
      "site/session.js",
      "site/style.css",
    ]);
    for (const part of [/^ulid \d/m, /^zod \d/m, /Permission is hereby granted/]) {
      expect(read("LICENSES.txt")).toMatch(part);
    }
  });

  it("carries the version it was built with", async () => {
    expect(JSON.parse(read("client", "package.json")).version).toBe("9.8.7");
    expect(read("client", "types", "client", "version.d.ts")).toContain('"9.8.7"');
    const built = await import(pathToFileURL(join(kit, "site", "hub-client.js")).href);
    expect(built.CLIENT_VERSION).toBe("9.8.7");
  });

  it("exports the names of the main entry and no others", async () => {
    const built = await import(pathToFileURL(join(kit, "client", "hub-client.js")).href);
    expect(Object.keys(built).sort()).toEqual(Object.keys(library).sort());
    expect(readdirSync(join(kit, "client", "types", "client"))).not.toContain("internal.d.ts");
  });

  it("runs under the core's CSP: no code is made from text", () => {
    expect(scanDist(join(kit, "site"))).toEqual([]);
    // In a process of its own: what zod decides when a schema is built cannot be undone.
    const seen = node([
      "--input-type=module",
      "-e",
      `let made = 0;
       const real = Function;
       globalThis.Function = new Proxy(real, {
         construct: (t, a) => (made++, Reflect.construct(t, a)),
         apply: (t, s, a) => (made++, Reflect.apply(t, s, a)),
       });
       const api = await import(${JSON.stringify(pathToFileURL(join(kit, "site", "hub-client.js")).href)});
       api.createHub({ baseUrl: "http://127.0.0.1:1", store: api.memoryStore() });
       console.log(made);`,
    ]);
    expect(seen.trim()).toBe("0");
  });

  it("gives a strict TypeScript consumer in an empty folder all its types", () => {
    const app = join(work, "app");
    cpSync(join(kit, "client"), join(app, "node_modules", "@agent-hub", "client"), {
      recursive: true,
    });
    writeFileSync(join(app, "package.json"), '{"type":"module"}\n');
    cpSync(join(import.meta.dirname, "readme-example.ts"), join(app, "readme.ts"));
    writeFileSync(
      join(app, "types.ts"),
      `import { createHub, memoryStore, type Hub, type Session } from "@agent-hub/client";

export async function probe(): Promise<number> {
  const hub: Hub = createHub({ baseUrl: "http://127.0.0.1:1", store: memoryStore() });
  const session: Session | undefined = hub.roster.state.sessions[0];
  const snapshot = await hub.request("GET /api/v1/snapshot");
  await hub.command("sessions.sendMessage", { sessionId: session?.sessionId ?? "", text: "x" });
  // These fail only while the types are really there: nothing is \`any\`.
  // @ts-expect-error a state is not a number
  const state: number | undefined = session?.state;
  // @ts-expect-error there is no such command
  void hub.command("sessions.nothing", {});
  // @ts-expect-error the body is typed
  void hub.command("sessions.sendMessage", { sessionId: 1, text: "x" });
  return snapshot.sessions.length + (state ?? 0);
}
`,
    );
    for (const resolution of [
      { module: "nodenext" },
      { module: "esnext", moduleResolution: "bundler", exactOptionalPropertyTypes: true },
    ]) {
      writeFileSync(
        join(app, "tsconfig.json"),
        JSON.stringify({
          compilerOptions: {
            strict: true,
            noEmit: true,
            target: "es2024",
            types: [],
            skipLibCheck: false,
            ...resolution,
          },
          include: ["*.ts"],
        }),
      );
      expect(() => node([TSC, "-p", "."], app)).not.toThrow();
    }
  }, 60_000);
});
