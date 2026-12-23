/**
 * FB-83 (AD-119, design 2.5): the guard of owner routing. A project may be a folder of another
 * computer, and an unknown session may be another provider's. Every place that reads a root, takes
 * the default provider or touches the disk is listed here with the number of uses and why they are
 * safe. A new use fails: decide whose project or session it is (`domain/owners.ts`), give the disk
 * only `localRoot`, then update the number.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGES = fileURLToPath(new URL("../../", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

/** Comments removed: a name in prose is no use. */
function code(path: string): string {
  return readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

function uses(bases: readonly string[], pattern: RegExp): Record<string, number> {
  const found: Record<string, number> = {};
  for (const base of bases) {
    for (const path of walk(join(PACKAGES, base))) {
      if (!path.endsWith(".ts") || path.endsWith(".test.ts") || path.includes("test-support")) {
        continue;
      }
      const count = code(path).match(pattern)?.length ?? 0;
      if (count > 0) found[relative(PACKAGES, path).replaceAll("\\", "/")] = count;
    }
  }
  return found;
}

const BOTH = ["core/src", "provider-claude/src"];

describe("owner routing (FB-83, AD-119)", () => {
  it("a project's root as a plain path is read only where the owner is decided", () => {
    expect(uses(BOTH, /\brootPath\b|\broot_path\b/g)).toEqual({
      // Local projects only (`localRoot`): the folder browser and `projects.register`.
      "core/src/api/folders-route.ts": 3,
      "core/src/api/project-commands.ts": 3,
      "core/src/domain/folders-run.ts": 1,
      "core/src/domain/folders.ts": 3,
      "core/src/domain/projects.ts": 21,
      // `HistoryProject.rootPath` with its `owner`: a machine's goes to that machine's plugin and
      // is compared as strings (`foreign-paths.ts`), never read by the default provider.
      "core/src/domain/history.ts": 13,
      // `at` of a read: never for a session of a machine's project (FB-94).
      "core/src/domain/conversation.ts": 1,
      "core/src/domain/owners.ts": 1,
      // `Root.rootPath` of this computer only (`roots()` in main.ts leaves machines' out).
      "core/src/domain/membership.ts": 5,
      "core/src/main.ts": 3,
      // The column, and the wire.
      "core/src/store/projects.ts": 9,
      "core/src/store/sessions.ts": 5,
      // Claude's ports, filled from `localRoot` or `roots()`, which leaves machines' out.
      "provider-claude/src/wiring.ts": 4,
      // Its own search and the `at` check, over `roots()`, which leaves machines' out (FB-94).
      "provider-claude/src/conversation.ts": 7,
    });
  });

  it("the owner's path (`ownerPath`, `root.path`, a foreign root) is used only for the owner", () => {
    expect(uses(BOTH, /\.root\.path\b|\bownerPath\(|kind: "foreign"|kind === "foreign"/g)).toEqual({
      // Commands and models: sent with the owner as the provider.
      "core/src/api/project-commands-route.ts": 1,
      // A report: compared with the same machine's earlier report only.
      "core/src/domain/foreign-projects.ts": 3,
      // `historyProject` and `rootOf` (launch, continue: the launchers are the owner alone).
      "core/src/domain/owners.ts": 2,
      // The root a machine's relative folder is cut from.
      "core/src/main.ts": 1,
      "core/src/store/projects.ts": 8,
    });
  });

  it("the default provider is taken for a session or project only where listed", () => {
    // FB-94: the default is data: the unprefixed provider of this run, or the bridged one.
    const taken =
      /\bCLAUDE_PROVIDER(_ID)?\b|\bunprefixedProvider\(|\boptions\??\.defaultProvider\b|(?<!this\.|private )\bdefaultProvider\(\)|\bisBridged\b/g;
    expect(uses(BOTH, taken)).toEqual({
      // An unknown id is the default's only without a prefix.
      "core/src/api/steer-control.ts": 1,
      "core/src/domain/artifacts.ts": 1,
      "core/src/domain/conversation.ts": 2,
      "core/src/domain/history.ts": 4,
      // Which provider a session is, what only the bridged one does, and doctor's census, which
      // is asked of the unprefixed one (FB-94; this computer's only).
      "core/src/main.ts": 14,
      "core/src/providers/first-party.ts": 3,
      // Project lists: main and the route pass a machine as the provider for its projects. The
      // history's first provider: the unprefixed one keeps its place while it is off (FB-94).
      "core/src/providers/gateway-reads.ts": 4,
      "core/src/providers/runtime/runtime.ts": 1,
      // Inside Claude's own plugin: its own id.
      "provider-claude/src/attention/domain.ts": 3,
      "provider-claude/src/conversation.ts": 2,
      "provider-claude/src/index.ts": 2,
      "provider-claude/src/sessions.ts": 5,
      "provider-claude/src/wiring.ts": 2,
    });
  });

  it("the core touches the disk only where listed; a machine's path reaches none of these", () => {
    expect(uses(["core/src"], /\brealpath(Sync)?\b|\blstat(Sync)?\b|\bstat(Sync)?\(/g)).toEqual({
      // The hub's own files and packages.
      "core/src/api/admin-listen.ts": 2,
      "core/src/providers/runtime/resolve.ts": 2,
      // `config.json` only (FB-99, FB-108).
      "core/src/config-write.ts": 3,
      "core/src/store/retention.ts": 1,
      // The upload store (no upload is kept for a machine's session).
      "core/src/domain/attachments.ts": 1,
      "core/src/domain/uploads.ts": 12,
      // Given `localRoot` only: a null root refuses before any of these.
      "core/src/domain/artifacts.ts": 7,
      // Local registration and browsing.
      "core/src/domain/folders.ts": 8,
      "core/src/domain/projects.ts": 7,
      // The user's own interface: its path comes from this computer's config.json only (FB-106).
      "core/src/domain/interface-run.ts": 1,
      // Never asked for a machine's session (`Roster` places it by the reported project).
      "core/src/domain/membership.ts": 7,
      // Markers are matched in `projects()` of the runtime, which holds local projects only.
      "core/src/providers/runtime/markers.ts": 2,
    });
  });
});
