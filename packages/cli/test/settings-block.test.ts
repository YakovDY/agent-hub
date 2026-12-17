import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConcurrentEditError, editAtomically } from "../src/install/atomic.ts";
import { defaultInstallContext } from "../src/install/context.ts";
import { readManifest } from "../src/install/manifest.ts";
import { buildPlist } from "../src/install/plist.ts";
import {
  applyAllowRule,
  applyBlock,
  buildBlock,
  formatSettings,
  hasAllowRule,
  isAgentHubGroup,
  readEvents,
  settingsShapeProblem,
  shellQuote,
  stripAllowRule,
  stripBlock,
} from "../src/install/settings-block.ts";

const SHIM = "/Users/u/.agent-hub/bin/agent-hub-hook";
const HOME = "/Users/u/.agent-hub";
const events = readEvents(defaultInstallContext().eventsPath);

const ours = (command = `${SHIM} Stop 3 ${HOME}`) => ({
  hooks: [{ type: "command", command, async: true, timeout: 10 }],
});

describe("agent-hub block identification", () => {
  it("is every group whose hooks all run the shim, plain or shell-quoted", () => {
    expect(isAgentHubGroup(ours(), SHIM)).toBe(true);
    expect(isAgentHubGroup(ours(`${SHIM} Stop 3`), SHIM)).toBe(true);
    expect(isAgentHubGroup(ours(SHIM), SHIM)).toBe(true);
    expect(isAgentHubGroup(ours(`${shellQuote(SHIM)} Stop 3 '${HOME}'`), SHIM)).toBe(true);
    expect(isAgentHubGroup({ matcher: "Bash", ...ours() }, SHIM)).toBe(true);
    const spaced = "/Users/a b/.agent-hub/bin/agent-hub-hook";
    expect(isAgentHubGroup(ours(`'/Users/a b/.agent-hub/bin/agent-hub-hook' Stop 3`), spaced)).toBe(
      true,
    );
  });

  it("is not an empty group, a mixed group, another file or another home's shim", () => {
    expect(isAgentHubGroup({ hooks: [] }, SHIM)).toBe(false);
    expect(isAgentHubGroup({}, SHIM)).toBe(false);
    expect(
      isAgentHubGroup(
        { hooks: [...ours().hooks, { type: "command", command: "echo foreign" }] },
        SHIM,
      ),
    ).toBe(false);
    expect(isAgentHubGroup(ours(`${SHIM}-other Stop 3`), SHIM)).toBe(false);
    expect(isAgentHubGroup(ours(`/Users/v/.agent-hub/bin/agent-hub-hook Stop 3`), SHIM)).toBe(
      false,
    );
    expect(isAgentHubGroup(ours(`echo ${SHIM}`), SHIM)).toBe(false);
    expect(isAgentHubGroup({ hooks: [{ type: "prompt", prompt: "x" }] }, SHIM)).toBe(false);
    expect(isAgentHubGroup(null, SHIM)).toBe(false);
  });
});

describe("agent-hub block build, apply and strip", () => {
  it("builds one group per events.json entry, async only when true, args quoted when needed", () => {
    const block = buildBlock(events, SHIM, HOME);
    expect(block.map((b) => b.event)).toEqual(events.map((e) => e.event));
    expect(block.find((b) => b.event === "PreToolUse")?.group).toEqual({
      hooks: [
        { type: "command", command: `${SHIM} PreToolUse 3 ${HOME}`, async: true, timeout: 10 },
      ],
    });
    expect(block.find((b) => b.event === "PermissionRequest")?.group).toEqual({
      hooks: [
        { type: "command", command: `${SHIM} PermissionRequest 86400 ${HOME}`, timeout: 86400 },
      ],
    });
    const spaced = buildBlock(events, "/a b/bin/agent-hub-hook", "/a b");
    expect(spaced[0]?.group).toMatchObject({
      hooks: [{ command: "'/a b/bin/agent-hub-hook' SessionStart 3 '/a b'" }],
    });
  });

  it("holds async SubagentStart and SubagentStop groups (E04, AD-70)", () => {
    const block = buildBlock(events, SHIM, HOME);
    for (const event of ["SubagentStart", "SubagentStop"]) {
      expect(block.find((b) => b.event === event)?.group).toEqual({
        hooks: [
          { type: "command", command: `${SHIM} ${event} 3 ${HOME}`, async: true, timeout: 10 },
        ],
      });
    }
    const applied = applyBlock({}, events, SHIM, HOME).settings.hooks as Record<string, unknown[]>;
    expect(Object.keys(applied)).toEqual(expect.arrayContaining(["SubagentStart", "SubagentStop"]));
  });

  it("applies idempotently and keeps foreign hooks, matchers and keys", () => {
    const foreign = {
      model: "opus",
      hooks: {
        Stop: [{ hooks: [{ type: "command", command: "say done" }] }],
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "guard" }] }],
      },
      after: 1,
    };
    const once = applyBlock(foreign, events, SHIM, HOME);
    expect(once.removed).toBe(0);
    const twice = applyBlock(once.settings, events, SHIM, HOME);
    expect(twice.removed).toBe(events.length);
    expect(formatSettings(twice.settings).equals(formatSettings(once.settings))).toBe(true);
    const hooks = once.settings.hooks as Record<string, unknown[]>;
    expect(hooks.Stop?.[0]).toEqual(foreign.hooks.Stop[0]);
    expect(hooks.Stop).toHaveLength(2);
    expect(hooks.PreToolUse?.[0]).toEqual(foreign.hooks.PreToolUse[0]);
    expect(Object.keys(once.settings)).toEqual(["model", "hooks", "after"]);
    expect(foreign.hooks.Stop).toHaveLength(1); // input not mutated
  });

  it("strip at install keeps emptied containers; strip at uninstall drops only what it emptied", () => {
    const installed = applyBlock({ hooks: { PreCompact: [] } }, events, SHIM, HOME).settings;
    const kept = stripBlock(installed, SHIM, { dropEmptied: false }).settings;
    expect(kept.hooks).toMatchObject({ PreCompact: [], SessionStart: [] });
    const dropped = stripBlock(installed, SHIM, { dropEmptied: true }).settings;
    expect(dropped).toEqual({ hooks: { PreCompact: [] } });

    const onlyOurs = applyBlock({}, events, SHIM, HOME).settings;
    expect(stripBlock(onlyOurs, SHIM, { dropEmptied: true }).settings).toEqual({});
    expect(stripBlock({ hooks: {} }, SHIM, { dropEmptied: true }).settings).toEqual({ hooks: {} });
  });

  it("refuses settings whose hooks are not an object of arrays", () => {
    expect(() => applyBlock({ hooks: [] }, events, SHIM, HOME)).toThrow(/hooks/);
    expect(() => applyBlock({ hooks: { Stop: {} } }, events, SHIM, HOME)).toThrow(/Stop/);
  });
});

describe("atomic settings edit", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ahs-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the mode, creates a missing file 0600, and edits a symlink at its target", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "{}\n", { mode: 0o640 });
    editAtomically(file, () => ({ write: Buffer.from("[1]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[1]\n");
    expect(statSync(file).mode & 0o777).toBe(0o640);

    const fresh = join(dir, "new.json");
    editAtomically(fresh, (before) => {
      expect(before.bytes).toBeNull();
      return { write: Buffer.from("{}\n") };
    });
    expect(statSync(fresh).mode & 0o777).toBe(0o600);

    const link = join(dir, "link.json");
    symlinkSync("s.json", link);
    editAtomically(link, () => ({ write: Buffer.from("[2]\n") }));
    expect(readFileSync(file, "utf8")).toBe("[2]\n");
    expect(readFileSync(link, "utf8")).toBe("[2]\n");
  });

  it("redoes the edit when the file changed before the rename, and gives up after 3", () => {
    const file = join(dir, "s.json");
    writeFileSync(file, "a\n");
    let calls = 0;
    const outcome = editAtomically(
      file,
      (before) => {
        calls += 1;
        return { write: Buffer.concat([before.bytes ?? Buffer.alloc(0), Buffer.from("ours\n")]) };
      },
      {
        beforeCommit: (attempt) => {
          if (attempt === 1) writeFileSync(file, "a\nforeign\n");
        },
      },
    );
    expect(calls).toBe(2);
    expect(outcome.before.bytes?.toString()).toBe("a\nforeign\n");
    expect(readFileSync(file, "utf8")).toBe("a\nforeign\nours\n");

    let n = 0;
    expect(() =>
      editAtomically(file, () => ({ write: Buffer.from("never\n") }), {
        beforeCommit: () => writeFileSync(file, `other ${++n}\n`),
      }),
    ).toThrow(ConcurrentEditError);
    expect(readFileSync(file, "utf8")).toBe("other 3\n");
    expect(readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });
});

describe("LaunchAgent plist", () => {
  it("escapes values and adds the port offset only when non-zero", () => {
    const input = {
      nodePath: "/opt/node/bin/node",
      coreMain: "/r/a&b/packages/core/dist/main.js",
      stateDir: "/Users/u/.agent-hub",
      claudeBin: "/Users/u/.local/bin/claude",
      portOffset: 0,
      outLog: "/Users/u/.agent-hub/logs/launchd.out.log",
      errLog: "/Users/u/.agent-hub/logs/launchd.err.log",
    };
    const plain = buildPlist(input);
    expect(plain).toContain("<string>/r/a&amp;b/packages/core/dist/main.js</string>");
    expect(plain).toContain("<string>/Users/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>");
    expect(plain).not.toContain("AGENT_HUB_PORT_OFFSET");
    expect(buildPlist({ ...input, portOffset: 1600 })).toContain(
      "<key>AGENT_HUB_PORT_OFFSET</key>\n\t\t<string>1600</string>",
    );
    expect(buildPlist(input)).toBe(plain);
  });
});

describe("the share tool allow rule (E02 story 6)", () => {
  const RULE = "mcp__agent-hub__share_artifact";

  it("appends the rule once, creating permissions and allow when missing", () => {
    expect(applyAllowRule({}, RULE)).toEqual({
      settings: { permissions: { allow: [RULE] } },
      added: true,
    });
    const foreign = { model: "x", permissions: { deny: ["Read"], allow: ["Bash(ls)"] } };
    const once = applyAllowRule(foreign, RULE);
    expect(once).toEqual({
      settings: { model: "x", permissions: { deny: ["Read"], allow: ["Bash(ls)", RULE] } },
      added: true,
    });
    expect(foreign.permissions.allow).toEqual(["Bash(ls)"]);
    expect(applyAllowRule(once.settings, RULE)).toEqual({ settings: once.settings, added: false });
    expect(hasAllowRule(once.settings, RULE)).toBe(true);
    expect(hasAllowRule(foreign, RULE)).toBe(false);
  });

  it("strips the rule and only the containers that removal emptied", () => {
    expect(stripAllowRule({ permissions: { allow: [RULE] } }, RULE)).toEqual({
      settings: {},
      removed: true,
    });
    expect(stripAllowRule({ permissions: { allow: [RULE], deny: [] } }, RULE)).toEqual({
      settings: { permissions: { deny: [] } },
      removed: true,
    });
    expect(stripAllowRule({ permissions: { allow: ["Bash(ls)", RULE] } }, RULE)).toEqual({
      settings: { permissions: { allow: ["Bash(ls)"] } },
      removed: true,
    });
    expect(stripAllowRule({ permissions: { allow: ["Bash(ls)"] } }, RULE).removed).toBe(false);
    expect(stripAllowRule({ model: "x" }, RULE)).toEqual({
      settings: { model: "x" },
      removed: false,
    });
  });

  it("refuses settings whose permissions or allow have the wrong shape", () => {
    expect(settingsShapeProblem({ permissions: [] })).toMatch(/permissions/);
    expect(settingsShapeProblem({ permissions: { allow: "x" } })).toMatch(/permissions.allow/);
    expect(() => applyAllowRule({ permissions: { allow: {} } }, RULE)).toThrow();
  });

  it("reads manifests from before story 6 with nothing added", () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-manifest-"));
    try {
      const path = join(dir, "install-manifest.json");
      const base = {
        version: "0.1.0",
        installedAt: "2026-12-01T10:00:00.000Z",
        preSha256: null,
        postSha256: "a",
        backupPath: null,
        settingsWasAbsent: true,
        events: ["Stop"],
        plistPath: "/p",
        label: "l",
      };
      writeFileSync(path, JSON.stringify(base));
      expect(readManifest(path)).toMatchObject({
        mcpServerAdded: false,
        allowRuleAdded: false,
        claudeBin: null,
      });
      writeFileSync(
        path,
        JSON.stringify({ ...base, mcpServerAdded: true, allowRuleAdded: true, claudeBin: "/c" }),
      );
      expect(readManifest(path)).toMatchObject({
        mcpServerAdded: true,
        allowRuleAdded: true,
        claudeBin: "/c",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Node hook form (FB-82 X2)", () => {
  const NODE = "C:\\node\\node.exe";
  const form = { kind: "node" as const, nodePath: NODE };
  const nodeOurs = () => buildBlock(events, SHIM, HOME, form)[0]?.group;

  it("builds exec-form hooks: node as command, shim.mjs first in args", () => {
    const block = buildBlock(events, SHIM, HOME, form);
    expect(block).toHaveLength(events.length);
    for (const [i, { event, group }] of block.entries()) {
      const entry = events[i];
      expect(event).toBe(entry?.event);
      expect(group).toEqual({
        hooks: [
          {
            type: "command",
            command: NODE,
            args: [`${SHIM}.mjs`, event, String(entry?.maxTimeSec), HOME],
            ...(entry?.async ? { async: true } : {}),
            timeout: entry?.timeoutSec,
          },
        ],
      });
    }
    const held = block.find((b) => b.event === "PermissionRequest")?.group as {
      hooks: Array<Record<string, unknown>>;
    };
    expect(held.hooks[0]?.timeout).toBe(86400);
    expect(held.hooks[0]?.async).toBeUndefined();
  });

  it("keeps the POSIX block unchanged when no form or the posix form is given", () => {
    expect(buildBlock(events, SHIM, HOME, { kind: "posix" })).toEqual(
      buildBlock(events, SHIM, HOME),
    );
  });

  it("recognises both forms on any platform and leaves foreign hooks alone", () => {
    expect(isAgentHubGroup(nodeOurs(), SHIM)).toBe(true);
    const foreignMjs = {
      hooks: [{ type: "command", command: NODE, args: ["/other/hook.mjs", "Stop", "3", HOME] }],
    };
    expect(isAgentHubGroup(foreignMjs, SHIM)).toBe(false);
    const settings = {
      hooks: {
        Stop: [ours(), nodeOurs(), foreignMjs, { hooks: [{ type: "command", command: "x" }] }],
      },
    };
    const stripped = stripBlock(settings, SHIM, { dropEmptied: true });
    expect(stripped.removed).toBe(2);
    expect((stripped.settings.hooks as { Stop: unknown[] }).Stop).toEqual([
      foreignMjs,
      { hooks: [{ type: "command", command: "x" }] },
    ]);
  });

  it("applyBlock with the node form replaces a POSIX block", () => {
    const first = applyBlock({}, events, SHIM, HOME).settings;
    const second = applyBlock(first, events, SHIM, HOME, form);
    expect(second.removed).toBe(events.length);
    expect(JSON.stringify(second.settings)).not.toContain(`${SHIM} `);
    expect(JSON.stringify(second.settings)).toContain(`${SHIM}.mjs`);
  });
});
