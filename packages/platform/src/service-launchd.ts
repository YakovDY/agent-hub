/** launchd (macOS): the LaunchAgent plist and the `launchctl` calls (AD-1, AD-28). */
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileGuard } from "./fs.ts";
import {
  escapeXml,
  type ResolvedDeps,
  type ServiceManager,
  type ServiceResult,
  type ServiceSpec,
  type ToolResult,
} from "./service.ts";

export const LAUNCHD_LABEL = "local.agent-hub.core";

/** `<dir of pathBin>:/usr/bin:/bin:/usr/sbin:/sbin`, without repeating a system dir. */
export function launchdPath(pathBin: string | null): string {
  const system = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
  if (pathBin === null) return system.join(":");
  const dir = dirname(pathBin);
  return (system.includes(dir) ? system : [dir, ...system]).join(":");
}

/**
 * The LaunchAgent plist: deterministic XML, so a re-install writes the same bytes.
 * `AbandonProcessGroup` (E02 AD-47) keeps launchd from killing the core's process group when it
 * stops the job: session hosts run in their own groups and must outlive the core (AD-39).
 */
export function buildPlist(input: ServiceSpec): string {
  const s = (value: string) => `<string>${escapeXml(value)}</string>`;
  const env: Array<[string, string]> = [["AGENT_HUB_HOME", input.stateDir]];
  if (input.portOffset !== 0) env.push(["AGENT_HUB_PORT_OFFSET", String(input.portOffset)]);
  env.push(["PATH", launchdPath(input.pathBin)]);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "\t<key>Label</key>",
    `\t${s(LAUNCHD_LABEL)}`,
    "\t<key>ProgramArguments</key>",
    "\t<array>",
    `\t\t${s(input.nodePath)}`,
    `\t\t${s(input.coreMain)}`,
    "\t</array>",
    "\t<key>RunAtLoad</key>",
    "\t<true/>",
    "\t<key>KeepAlive</key>",
    "\t<true/>",
    "\t<key>AbandonProcessGroup</key>",
    "\t<true/>",
    "\t<key>ThrottleInterval</key>",
    "\t<integer>10</integer>",
    "\t<key>EnvironmentVariables</key>",
    "\t<dict>",
    ...env.flatMap(([key, value]) => [`\t\t<key>${escapeXml(key)}</key>`, `\t\t${s(value)}`]),
    "\t</dict>",
    "\t<key>StandardOutPath</key>",
    `\t${s(input.outLog)}`,
    "\t<key>StandardErrorPath</key>",
    `\t${s(input.errLog)}`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");
}

export function launchdManager(deps: ResolvedDeps): ServiceManager {
  const launchctl = deps.launchctl ?? "/bin/launchctl";
  const domain = `gui/${deps.uid ?? process.getuid?.() ?? 0}`;
  const target = `${domain}/${LAUNCHD_LABEL}`;
  const agentsDir = join(deps.homeDir, "Library", "LaunchAgents");
  const path = join(agentsDir, `${LAUNCHD_LABEL}.plist`);
  const call = (...args: string[]): Promise<ToolResult> => deps.run(launchctl, args);
  const failed = (action: string, result: ToolResult): ServiceResult => ({
    ok: false,
    action: `launchctl ${action}`,
    code: result.code,
    stderr: result.stderr,
  });
  const write = deps.writeFile ?? ((p, bytes, mode) => fileGuard.writeAtomic(p, bytes, mode));

  /** A service still going down after `bootout` can make it fail once: 3 tries, 1 s apart. */
  async function bootstrap(): Promise<ToolResult> {
    let result = await call("bootstrap", domain, path);
    for (let attempt = 2; attempt <= 3 && !result.ok; attempt += 1) {
      await deps.sleep(1000);
      result = await call("bootstrap", domain, path);
    }
    return result;
  }

  return {
    kind: "launchd",
    label: LAUNCHD_LABEL,
    path,
    restartHint: `launchctl kickstart -k ${target}`,
    problem: async () => null,
    startProblem: async () => null,
    planInstall: (spec) => [
      `LaunchAgent: ${path}`,
      `  label ${LAUNCHD_LABEL}, runs ${spec.nodePath} ${spec.coreMain}`,
      `  logs ${spec.outLog}, ${spec.errLog}`,
      "",
      "launchctl:",
      `  launchctl bootout ${target} (errors ignored)`,
      `  launchctl bootstrap ${domain} ${path}`,
    ],
    planUninstall: () => [
      `launchctl bootout ${target} (errors ignored)`,
      `LaunchAgent: ${path} (${deps.exists(path) ? "delete" : "absent"})`,
    ],
    async install(spec, onStep) {
      onStep("LaunchAgent");
      mkdirSync(agentsDir, { recursive: true });
      write(path, Buffer.from(buildPlist(spec), "utf8"), 0o644);
      onStep("launchctl");
      await call("bootout", target);
      const loaded = await bootstrap();
      return loaded.ok ? { ok: true } : failed("bootstrap", loaded);
    },
    async uninstall(onStep) {
      onStep("launchctl");
      await call("bootout", target);
      onStep("LaunchAgent");
      rmSync(path, { force: true });
      return [];
    },
    async start() {
      const result = await bootstrap();
      return result.ok ? { ok: true } : failed("bootstrap", result);
    },
    async stop() {
      const result = await call("bootout", target);
      return result.ok ? { ok: true } : failed("bootout", result);
    },
    async restart() {
      const result = await call("kickstart", "-k", target);
      return result.ok ? { ok: true } : failed("kickstart", result);
    },
    async status() {
      const result = await call("print", target);
      if (!result.ok) return { loaded: false, running: false };
      const state = /\bstate = (\w+)/.exec(result.stdout)?.[1];
      return { loaded: true, running: state === undefined ? null : state === "running" };
    },
    notes: async () => [],
  };
}
