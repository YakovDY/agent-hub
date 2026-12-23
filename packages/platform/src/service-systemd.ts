/**
 * systemd user unit (Linux, and WSL without a Windows logon task): `agent-hub-core.service`
 * under `$XDG_CONFIG_HOME/systemd/user`. `KillMode=process` keeps session hosts alive when the
 * unit stops; `Restart=on-failure` with no start limit keeps the core up.
 */
import { mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileGuard } from "./fs.ts";
import {
  hasControlChar,
  type ResolvedDeps,
  type ServiceManager,
  type ServiceResult,
  type ServiceSpec,
  type ToolResult,
} from "./service.ts";
import { isWsl } from "./service-task.ts";

export const SYSTEMD_UNIT = "agent-hub-core.service";
export const SYSTEMD_LABEL = "agent-hub-core";

/** Inside quotes: `\` and `"` escaped, `%` doubled; `$` doubled in arguments only. */
function quoted(value: string, argument: boolean): string {
  let text = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%");
  if (argument) text = text.replaceAll("$", "$$$$");
  return `"${text}"`;
}

/** `Environment="KEY=value"`: `%` doubled, no `$` escaping. */
function environment(key: string, value: string): string {
  return `Environment=${quoted(`${key}=${value}`, false)}`;
}

/** `append:` paths are not quoted; `%` is doubled. */
function appendPath(path: string): string {
  return `append:${path.replaceAll("%", "%%")}`;
}

export function buildUnit(spec: ServiceSpec): string {
  const lines = [
    "[Unit]",
    "Description=agent-hub core",
    "StartLimitIntervalSec=0",
    "",
    "[Service]",
    "Type=simple",
    `ExecStart=${quoted(spec.nodePath, false)} ${quoted(spec.coreMain, true)}`,
    "Restart=on-failure",
    "RestartSec=10",
    "KillMode=process",
    environment("AGENT_HUB_HOME", spec.stateDir),
  ];
  if (spec.portOffset !== 0) {
    lines.push(environment("AGENT_HUB_PORT_OFFSET", String(spec.portOffset)));
  }
  if (spec.pathBin !== null) {
    const system = ["/usr/local/sbin", "/usr/local/bin", "/usr/sbin", "/usr/bin", "/sbin", "/bin"];
    const dir = dirname(spec.pathBin);
    lines.push(environment("PATH", (system.includes(dir) ? system : [dir, ...system]).join(":")));
  }
  lines.push(
    `StandardOutput=${appendPath(spec.outLog)}`,
    `StandardError=${appendPath(spec.errLog)}`,
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  );
  return lines.join("\n");
}

export function systemdManager(deps: ResolvedDeps): ServiceManager {
  const configHome = deps.env.XDG_CONFIG_HOME?.startsWith("/")
    ? deps.env.XDG_CONFIG_HOME
    : join(deps.homeDir, ".config");
  const path = deps.recordedPath ?? join(configHome, "systemd", "user", SYSTEMD_UNIT);
  const write = deps.writeFile ?? ((p, bytes, mode) => fileGuard.writeAtomic(p, bytes, mode));
  const systemctl = (...args: string[]): Promise<ToolResult> =>
    deps.run("systemctl", ["--user", ...args]);
  const failed = (action: string, result: ToolResult): ServiceResult => ({
    ok: false,
    action: `systemctl --user ${action}`,
    code: result.code,
    stderr: result.stderr,
  });
  const wsl = isWsl(deps);
  const user = deps.env.USER ?? deps.env.LOGNAME ?? "";
  const sh = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const handRun = (spec?: ServiceSpec) =>
    spec === undefined
      ? "start the core by hand: node packages/core/dist/main.js"
      : `start the core by hand: AGENT_HUB_HOME=${sh(spec.stateDir)}${
          spec.portOffset === 0 ? "" : ` AGENT_HUB_PORT_OFFSET=${spec.portOffset}`
        } ${sh(spec.nodePath)} ${sh(spec.coreMain)}`;

  async function simple(action: string): Promise<ServiceResult> {
    const result = await systemctl(action, SYSTEMD_UNIT);
    return result.ok ? { ok: true } : failed(action, result);
  }

  return {
    kind: "systemd-user",
    label: SYSTEMD_LABEL,
    path,
    restartHint: null,
    async problem(spec) {
      if (spec !== undefined) {
        for (const value of Object.values(spec)) {
          if (typeof value === "string" && hasControlChar(value)) {
            return "a path holds a control character, which a unit file cannot hold";
          }
        }
      }
      const shown = await systemctl("show-environment");
      if (shown.ok) return null;
      const reason = shown.stderr || `exit ${shown.code}`;
      if (wsl) {
        return (
          `systemctl --user is not reachable (${reason}). Windows programs cannot be called from ` +
          "this distro either. Turn systemd on: put [boot] systemd=true into /etc/wsl.conf, run " +
          `"wsl --shutdown" in Windows and open the distro again. Until then ${handRun(spec)}`
        );
      }
      return `systemctl --user is not reachable (${reason}). Without it the core cannot start by itself; ${handRun(spec)}`;
    },
    async startProblem() {
      let shown = await systemctl("show-environment");
      if (!shown.ok && shown.timedOut) shown = await systemctl("show-environment");
      if (!shown.ok) {
        if (shown.timedOut) return null;
        return {
          kind: "unreachable",
          why: `systemctl --user is not reachable (${shown.stderr || `exit ${shown.code}`})`,
          fix: wsl
            ? 'Put [boot] systemd=true into /etc/wsl.conf, run "wsl --shutdown" in Windows and open the distro again.'
            : "Log in to this computer again, so that systemctl --user answers.",
        };
      }
      const unit = await systemctl("show", SYSTEMD_UNIT, "--property=LoadState");
      if (unit.ok && /^LoadState=masked$/m.test(unit.stdout)) {
        return {
          kind: "disabled",
          why: `the service (systemd user unit ${SYSTEMD_UNIT}) is masked`,
          fix: `Run "systemctl --user unmask ${SYSTEMD_UNIT}" (then agent-hub install, if it is not registered any more).`,
        };
      }
      if (unit.ok && /^LoadState=not-found$/m.test(unit.stdout)) {
        return {
          kind: "unregistered",
          why: `the service (systemd user unit ${SYSTEMD_UNIT}) is not registered`,
          fix: "Run agent-hub install to register it again.",
        };
      }
      return null;
    },
    planInstall: (spec) => [
      `systemd user unit: ${path}`,
      `  runs ${spec.nodePath} ${spec.coreMain}`,
      `  logs ${spec.outLog}, ${spec.errLog}`,
      "",
      "systemctl:",
      "  systemctl --user daemon-reload",
      `  systemctl --user enable ${SYSTEMD_UNIT}`,
      `  systemctl --user restart ${SYSTEMD_UNIT}`,
    ],
    planUninstall: () => [
      `systemctl --user disable --now ${SYSTEMD_UNIT} (errors ignored)`,
      `systemd user unit: ${path} (${deps.exists(path) ? "delete" : "absent"})`,
    ],
    async install(spec, onStep) {
      onStep("unit file");
      mkdirSync(dirname(path), { recursive: true });
      write(path, Buffer.from(buildUnit(spec), "utf8"), 0o644);
      onStep("systemctl");
      for (const args of [["daemon-reload"], ["enable", SYSTEMD_UNIT], ["restart", SYSTEMD_UNIT]]) {
        const result = await systemctl(...args);
        if (!result.ok) return failed(args.join(" "), result);
      }
      return { ok: true };
    },
    async uninstall(onStep) {
      onStep("systemctl");
      const disabled = await systemctl("disable", "--now", SYSTEMD_UNIT);
      if (!disabled.ok) {
        // The core may still run: only a core that is gone lets the unit be removed.
        let answer: string;
        try {
          answer = (await deps.requestShutdown?.()) ?? "unsupported";
        } catch {
          answer = "error";
        }
        if (answer !== "stopped" && answer !== "not_running") {
          throw new Error(
            `systemctl --user disable --now failed (${disabled.code}): ${disabled.stderr}`,
          );
        }
        rmSync(join(dirname(path), "default.target.wants", SYSTEMD_UNIT), { force: true });
      }
      onStep("unit file");
      rmSync(path, { force: true });
      await systemctl("daemon-reload");
      return [];
    },
    start: () => simple("start"),
    stop: () => simple("stop"),
    restart: () => simple("restart"),
    async status() {
      const shown = await systemctl(
        "show",
        SYSTEMD_UNIT,
        "--property=LoadState",
        "--property=ActiveState",
      );
      if (!shown.ok) return { loaded: false, running: null };
      const load = /^LoadState=(.*)$/m.exec(shown.stdout)?.[1]?.trim();
      const active = /^ActiveState=(.*)$/m.exec(shown.stdout)?.[1]?.trim();
      return {
        loaded: load === "loaded",
        running: active === undefined ? null : active === "active",
      };
    },
    async notes() {
      const notes: string[] = [];
      const linger = await deps.run("loginctl", [
        "show-user",
        ...(user === "" ? [] : [user]),
        "--property=Linger",
      ]);
      if (linger.ok && /^Linger=no$/m.test(linger.stdout)) {
        notes.push(
          "Linger is off: the core starts at your first login and stops at your last logout. " +
            `To keep it running, run: loginctl enable-linger${user === "" ? "" : ` ${user}`}`,
        );
      }
      if (wsl) {
        notes.push(
          "Windows does not start this WSL distro by itself, so the core runs only while the distro is running.",
        );
      }
      return notes;
    },
  };
}
