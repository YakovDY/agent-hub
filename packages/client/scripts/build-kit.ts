/**
 * The start kit that `agent-hub interface create` copies (FB-106): the example as `site/`, the
 * library as one file and as a package with types, the reference and the licences. A release
 * builds it with its own version; `npm run build` builds it into `packages/client/dist/kit`.
 *
 * Usage: node packages/client/scripts/build-kit.ts [--version x.y.z] [--out dir]
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { build, defaultClientConditions } from "vite";
// @ts-expect-error: a plain script of the release build, without types.
import { packageLicense } from "../../../scripts/release/lib/licenses.mjs";
import { scanDist } from "../../web/scripts/csp-scan.ts";
import { writeKitTypes } from "./kit-types.ts";

const CLIENT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(CLIENT, "../..");

/** The folder of the package a bundled module comes from, or null for the hub's own code. */
function packageOf(id: string): string | null {
  const parts = id.split(sep).join("/").split("/node_modules/");
  if (parts.length < 2) return null;
  const last = parts.pop() as string;
  const [first = "", second = ""] = last.split("/");
  const name = first.startsWith("@") ? `${first}/${second}` : first;
  return [...parts, name].join("/node_modules/");
}

function licences(dirs: string[]): string {
  const bar = "=".repeat(78);
  const out = ["Third-party software in this kit (in hub-client.js and in client/types).", ""];
  const packages: Array<{ name: string; version: string; license: string; texts: string[] }> =
    dirs.map((dir) => packageLicense(dir));
  for (const p of packages.sort((a, b) => a.name.localeCompare(b.name, "en"))) {
    if (p.texts.length === 0) throw new Error(`${p.name} has no licence file to put in the kit`);
    out.push(bar, `${p.name} ${p.version}`, `License: ${p.license}`, bar, p.texts.join("\n\n"), "");
  }
  return `${out.join("\n")}\n`;
}

/** Where the guide's links lead inside the kit; in the repo they lead to the files themselves. */
const KIT_LINKS: ReadonlyArray<readonly [from: string, to: string]> = [
  ["reference.md", "reference/reference.md"],
  ["AI-BRIEF.md", "AGENTS.md"],
  ["../../packages/contract/schema/openapi.json", "reference/openapi.json"],
  ["../../examples/interface-minimal/", "site/"],
];

/** A page of `docs/interface/` with its links made those of the kit's root. */
export function withKitLinks(text: string): string {
  return text.replace(/\]\((?!#|https?:)([^)\s]+)\)/g, (_, link: string) => {
    const known = KIT_LINKS.find(([from]) => link.startsWith(from));
    if (!known) throw new Error(`the guide links to ${link}, which the kit does not have`);
    return `](${known[1]}${link.slice(known[0].length)})`;
  });
}

/** The library as one file, and the packages whose code went into it. */
async function bundle(version: string): Promise<{ code: string; packages: Set<string> }> {
  const versionFile = join(CLIENT, "src", "version.ts");
  const jitless = join(CLIENT, "scripts", "kit-jitless.ts");
  const result = await build({
    configFile: false,
    root: CLIENT,
    logLevel: "warn",
    resolve: { conditions: ["development", ...defaultClientConditions] },
    plugins: [
      {
        name: "kit",
        enforce: "pre",
        transform(code, id) {
          // The library's package.json says it has no side effects; this one file has.
          if (resolve(id) === jitless) return { code, moduleSideEffects: true };
          if (resolve(id) !== versionFile) return null;
          return `export const CLIENT_VERSION = ${JSON.stringify(version)};\n`;
        },
      },
    ],
    build: {
      write: false,
      // Minified as our web client is: the CSP scan knows zod's probe in that form.
      minify: "oxc",
      rolldownOptions: { output: { minify: true } },
      target: "es2022",
      lib: { entry: join(CLIENT, "scripts", "kit-entry.ts"), formats: ["es"] },
    },
  });
  const outputs = (Array.isArray(result) ? result : [result]) as Array<{
    output: Array<{ type: string; code?: string; moduleIds?: string[] }>;
  }>;
  const files = outputs.flatMap((r) => r.output);
  const [chunk, ...more] = files;
  if (chunk?.type !== "chunk" || chunk.code === undefined || more.length > 0) {
    throw new Error("the library did not build into one file");
  }
  const packages = new Set<string>();
  for (const id of chunk.moduleIds ?? []) {
    const dir = packageOf(id);
    if (dir !== null) packages.add(dir);
  }
  return { code: chunk.code, packages };
}

/** Builds the kit of `version` into `out`, which is replaced. */
export async function buildKit(version: string, out: string): Promise<void> {
  // The declarations are tsc's: bring them up to date first.
  const tsc = createRequire(import.meta.url).resolve("typescript/package.json");
  execFileSync(process.execPath, [join(dirname(tsc), "bin", "tsc"), "-b", CLIENT], {
    stdio: "inherit",
  });
  const { code, packages } = await bundle(version);

  rmSync(out, { recursive: true, force: true });
  const site = join(out, "site");
  const client = join(out, "client");
  cpSync(join(REPO, "examples", "interface-minimal"), site, {
    recursive: true,
    // Markdown is for the repo's readers: `site/` is served to anybody who asks.
    filter: (from) => !/(^|[\\/])(\.[^\\/]*|[^\\/]*\.md)$/.test(from.slice(REPO.length)),
  });
  writeFileSync(join(site, "hub-client.js"), code);
  mkdirSync(client, { recursive: true });
  writeFileSync(join(client, "hub-client.js"), code);

  const zod = dirname(createRequire(join(CLIENT, "package.json")).resolve("zod/package.json"));
  writeKitTypes(
    { client: join(CLIENT, "dist"), contract: join(REPO, "packages", "contract", "dist"), zod },
    join(client, "types"),
    (file, text) =>
      file === join("client", "version.d.ts")
        ? text.replace(/(CLIENT_VERSION = )"[^"]*"/, `$1${JSON.stringify(version)}`)
        : text,
  );
  writeFileSync(
    join(client, "package.json"),
    `${JSON.stringify(
      {
        name: "@agent-hub/client",
        version,
        private: true,
        license: "Apache-2.0",
        type: "module",
        exports: {
          ".": { types: "./types/client/index.d.ts", default: "./hub-client.js" },
        },
      },
      null,
      2,
    )}\n`,
  );

  mkdirSync(join(out, "reference"), { recursive: true });
  for (const [from, to] of [
    ["docs/interface/reference.md", "reference/reference.md"],
    ["packages/contract/schema/openapi.json", "reference/openapi.json"],
  ] as const) {
    copyFileSync(join(REPO, from), join(out, to));
  }
  for (const [from, to] of [
    ["docs/interface/README.md", "README.md"],
    ["docs/interface/AI-BRIEF.md", "AGENTS.md"],
  ] as const) {
    writeFileSync(join(out, to), withKitLinks(readFileSync(join(REPO, from), "utf8")));
  }
  writeFileSync(join(out, "CLAUDE.md"), "@AGENTS.md\n");
  const text = licences([...new Set([...packages, zod])]);
  writeFileSync(join(out, "LICENSES.txt"), text);
  writeFileSync(join(client, "LICENSES.txt"), text);
  // The kit's own licence: the example and the library are the hub's code.
  copyFileSync(join(REPO, "LICENSE"), join(out, "LICENSE"));
  copyFileSync(join(REPO, "LICENSE"), join(client, "LICENSE"));

  const findings = scanDist(site);
  if (findings.length > 0) {
    throw new Error(
      `the kit would not run under the core's CSP:\n${findings
        .map((f) => `  ${f.rule} in ${f.file}: ${f.excerpt}`)
        .join("\n")}`,
    );
  }
  if (!existsSync(join(site, "index.html"))) throw new Error("the example has no index.html");
}

// Not a compare of paths: a release runs this in a temp folder that macOS reaches through a link.
if (import.meta.main) {
  const { values } = parseArgs({
    options: { version: { type: "string" }, out: { type: "string" } },
  });
  const version =
    values.version ?? JSON.parse(readFileSync(join(REPO, "package.json"), "utf8")).version;
  await buildKit(version, resolve(values.out ?? join(CLIENT, "dist", "kit")));
}
