/** The start kit (FB-106): what a person without our repo gets. */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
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
import {
  ActivityKind,
  AnswerAt,
  AttentionKind,
  SessionAlert,
  SessionState,
  SubagentState,
} from "@agent-hub/contract";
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
/** The code blocks of the guide, by language. */
const blocks = (language: string) =>
  [...read("README.md").matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)]
    .filter((match) => match[1] === language)
    .map((match) => match[2] ?? "");
const read = (...parts: string[]) => readFileSync(join(kit, ...parts), "utf8");

beforeAll(() => {
  // Through a link, as a release reaches its temp worktree on macOS.
  symlinkSync(REPO, join(work, "repo"), "junction");
  const builder = join(work, "repo", "packages", "client", "scripts", "build-kit.ts");
  node([builder, "--version", "9.8.7", "--out", kit]);
}, 180_000);
afterAll(() => rmSync(work, { recursive: true, force: true }));

/** GitHub's anchors of a page's headings. */
function anchorsOf(text: string): Set<string> {
  const prose = text.replace(/^```[\s\S]*?^```$/gm, "");
  return new Set(
    [...prose.matchAll(/^#+ (.+)$/gm)].map((match) =>
      (match[1] ?? "")
        .toLowerCase()
        .replace(/[^a-z0-9 _-]/g, "")
        .replaceAll(" ", "-"),
    ),
  );
}

/** Links of a page whose file or heading is not there. */
function brokenLinks(folder: string, page: string): string[] {
  const text = readFileSync(join(folder, page), "utf8");
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1] ?? "")
    .filter((link) => !/^https?:/.test(link))
    .filter((link) => {
      const [path = "", anchor] = link.split("#");
      const file = join(folder, path === "" ? page : path);
      if (!existsSync(file)) return true;
      return anchor !== undefined && !anchorsOf(readFileSync(file, "utf8")).has(anchor);
    });
}

describe("the start kit", () => {
  it("holds the guide, the brief, the reference, the licences and a site of its own", () => {
    const files = readdirSync(kit, { recursive: true, encoding: "utf8" })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => !file.startsWith("client/types/"));
    expect(files.sort()).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "LICENSE",
      "LICENSES.txt",
      "README.md",
      "client",
      "client/LICENSE",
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
    expect(read("LICENSE")).toMatch(/Apache License\s+Version 2\.0/);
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

  it("has an example that uses the library as its types say", () => {
    const site = join(work, "typed-site");
    cpSync(join(kit, "site"), site, { recursive: true });
    cpSync(join(kit, "client"), join(work, "client"), { recursive: true });
    // Beside the bundle, where the compiler looks for its types.
    rmSync(join(site, "hub-client.js"));
    writeFileSync(
      join(site, "hub-client.d.ts"),
      'export * from "../client/types/client/index.js";\n',
    );
    // The page's own helpers take any element and any arguments; the hub's types are checked.
    writeFileSync(join(site, "hub.d.ts"), "type Hub = import('./hub-client.js').Hub;\n");
    for (const file of ["requests.js", "session.js"]) {
      const code = readFileSync(join(site, file), "utf8");
      const typed = code.replace(
        /^export function create\w+\(hub, changed\)/m,
        (line) => `/** @param {Hub} hub */\n${line}`,
      );
      expect(typed).not.toBe(code);
      writeFileSync(join(site, file), typed);
    }
    const dom = readFileSync(join(site, "dom.js"), "utf8");
    writeFileSync(
      join(site, "dom.js"),
      dom.replace("export const $ =", "/** @type {(selector: string) => any} */\nexport const $ ="),
    );
    writeFileSync(
      join(site, "tsconfig.json"),
      JSON.stringify({ compilerOptions: LOOSE, include: ["*.js", "*.d.ts"] }),
    );
    expect(compile(site)).toBe("");
  }, 60_000);
});

/** Plain JavaScript: what is checked is how the hub is used, not the page's own habits. */
const LOOSE = {
  allowJs: true,
  checkJs: true,
  noEmit: true,
  strict: false,
  target: "es2024",
  lib: ["es2024", "dom", "dom.iterable"],
  module: "esnext",
  moduleResolution: "bundler",
  skipLibCheck: true,
  types: [] as string[],
};

/** The compiler's complaints about the project in `dir`; empty when there are none. */
function compile(dir: string): string {
  try {
    node([TSC, "-p", "."], dir);
    return "";
  } catch (error) {
    return String((error as { stdout?: string }).stdout ?? error);
  }
}

describe("the guide", () => {
  const docs = join(REPO, "docs", "interface");

  it("links to what is there, in the repository and in the kit", () => {
    for (const page of ["README.md", "AI-BRIEF.md", "reference.md"]) {
      expect(brokenLinks(docs, page), page).toEqual([]);
    }
    for (const page of ["README.md", "AGENTS.md", "reference/reference.md"]) {
      const folder = join(kit, dirname(page));
      expect(brokenLinks(folder, page.split("/").at(-1) ?? ""), page).toEqual([]);
    }
  });

  it("has only code that fits the library", () => {
    const dir = join(work, "guide");
    mkdirSync(join(dir, "node_modules", "@agent-hub"), { recursive: true });
    cpSync(join(kit, "client"), join(dir, "client"), { recursive: true });
    cpSync(join(kit, "client"), join(dir, "node_modules", "@agent-hub", "client"), {
      recursive: true,
    });
    for (const name of ["vite", "@types"]) {
      symlinkSync(join(REPO, "node_modules", name), join(dir, "node_modules", name), "junction");
    }
    const types = 'export * from "./types/client/index.js";\n';
    writeFileSync(join(dir, "client", "hub-client.d.ts"), types);
    writeFileSync(join(dir, "hub-client.d.ts"), types.replace("./types", "./client/types"));
    // What the text says is there: the hub, one session, one request, a chosen file.
    writeFileSync(
      join(dir, "given.d.ts"),
      `type Library = typeof import("./hub-client.js");
declare const hub: import("./hub-client.js").Hub;
declare const session: import("./hub-client.js").Session;
declare const request: import("./hub-client.js").AttentionSummary;
declare const file: File;
declare function show(text: string): void;
declare function words(code: string): string;
`,
    );
    writeFileSync(join(dir, "package.json"), '{"type":"module"}\n');
    const scripts = blocks("js");
    expect(scripts.length).toBeGreaterThan(12);
    scripts.forEach((code, index) => {
      // `watch.js` imports `device.js` by its name.
      const name = code.includes("export function fileStore") ? "device" : `block-${index}`;
      // Every piece is a module of its own, although it does not say so.
      writeFileSync(join(dir, `${name}.js`), `${code}\nexport {};\n`);
    });
    blocks("ts").forEach((code, index) => {
      writeFileSync(join(dir, `typed-${index}.ts`), code);
    });
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: { ...LOOSE, types: ["node"] },
        include: ["*.js", "*.ts"],
      }),
    );
    expect(compile(dir)).toBe("");
  }, 60_000);

  it("names every value an author has to give words to", () => {
    const text = read("README.md");
    for (const value of [
      ...SessionState.options,
      ...ActivityKind.options,
      ...Object.values(SessionAlert),
      ...AttentionKind.options,
      ...AnswerAt.unwrap().options,
      ...SubagentState.options,
    ]) {
      expect(text, value).toContain(`\`${value}\``);
    }
  });
});
