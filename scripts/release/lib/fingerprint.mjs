/**
 * The settings fingerprint: SHA-256 over canonical JSON of what `install` would write (the hook
 * block, the MCP entry, the service definitions, the permission rule), built by the built
 * modules with placeholders for every path, so it does not depend on the machine.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const load = (repo, file) => import(pathToFileURL(join(repo, file)).href);

/** What would be written, with placeholders; exported so a test can show it. */
export async function settingsPlan(repo) {
  const block = await load(repo, "packages/provider-claude/dist/setup/settings-block.js");
  const form = await load(repo, "packages/provider-claude/dist/setup/hook-form.js");
  const mcp = await load(repo, "packages/provider-claude/dist/setup/mcp.js");
  const launchd = await load(repo, "packages/platform/dist/service-launchd.js");
  const systemd = await load(repo, "packages/platform/dist/service-systemd.js");
  const task = await load(repo, "packages/platform/dist/service-task.js");

  const events = block.readEvents(join(repo, "packages/hook-shim/events.json"));
  const spec = {
    nodePath: "@NODE@",
    coreMain: "@CORE@",
    stateDir: "@STATE@",
    pathBin: "/@CLAUDE_DIR@/claude",
    portOffset: 0,
    outLog: "@OUT_LOG@",
    errLog: "@ERR_LOG@",
  };
  const action = (wsl) =>
    task.taskAction({
      spec,
      taskFile: "@TASK_FILE@",
      runner: "@RUNNER@",
      systemRoot: "@SYSTEMROOT@",
      wsl: wsl ? { sys32Win: "@SYS32@", distro: "@DISTRO@", user: "@USER@" } : null,
    });
  const taskXml = (a) =>
    task.buildTaskXml({
      sid: "@SID@",
      command: a.command,
      args: a.args,
      description: "agent-hub core",
    });
  return {
    hooks: {
      posix: block.buildBlock(events, "@SHIM@", "@STATE@", form.POSIX_FORM),
      node: block.buildBlock(events, "@SHIM@", "@STATE@", { kind: "node", nodePath: "@NODE@" }),
    },
    mcp: mcp.mcpAddArgs({ env: {}, nodePath: "@NODE@", mcpShareMain: "@MCP_SHARE@" }),
    permissions: [mcp.SHARE_ALLOW_RULE],
    service: {
      // FB-118: the LaunchAgent runs its own copy of node, not the node of the other entries.
      launchd: launchd.buildPlist({ ...spec, nodePath: "@RUNTIME_NODE@" }),
      systemd: systemd.buildUnit(spec),
      task: { action: action(false), xml: taskXml(action(false)) },
      wslTask: { action: action(true), xml: taskXml(action(true)) },
    },
  };
}

export async function settingsFingerprint(repo) {
  return createHash("sha256")
    .update(canonicalJson(await settingsPlan(repo)))
    .digest("hex");
}
