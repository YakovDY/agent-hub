import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { serviceManager } from "./service.ts";
import { buildUnit } from "./service-systemd.ts";
import { depsOf, failure, recorder, specOf, tempDir } from "./service-test-support.ts";

describe("systemd user unit", () => {
  it("holds special characters escaped", () => {
    const unit = buildUnit(
      specOf("/h", {
        nodePath: "/opt/n o/100%/node",
        coreMain: '/home/Іван/a&b "q" $HOME/c\\d/main.js',
        stateDir: "/home/u/50%/.agent-hub",
        portOffset: 5,
        outLog: "/home/u/a b/out%.log",
        pathBin: "/home/u/.local/bin/claude",
      }),
    );
    expect(unit).toContain(
      'ExecStart="/opt/n o/100%%/node" "/home/Іван/a&b \\"q\\" $$HOME/c\\\\d/main.js"',
    );
    expect(unit).toContain('Environment="AGENT_HUB_HOME=/home/u/50%%/.agent-hub"');
    expect(unit).toContain('Environment="AGENT_HUB_PORT_OFFSET=5"');
    expect(unit).toContain('Environment="PATH=/home/u/.local/bin:');
    expect(unit).toContain("StandardOutput=append:/home/u/a b/out%%.log");
    for (const line of [
      "Restart=on-failure",
      "RestartSec=10",
      "StartLimitIntervalSec=0",
      "KillMode=process",
      "WantedBy=default.target",
    ]) {
      expect(unit).toContain(line);
    }
    expect(unit.indexOf("StartLimitIntervalSec")).toBeLessThan(unit.indexOf("[Service]"));
  });

  it("does not escape $ in the program path or Environment=", () => {
    const unit = buildUnit(specOf("/h", { nodePath: "/o$p/node", stateDir: "/s$t" }));
    expect(unit).toContain('ExecStart="/o$p/node"');
    expect(unit).toContain('Environment="AGENT_HUB_HOME=/s$t"');
  });

  it("installs and uninstalls in the documented order and writes the unit 0644", async () => {
    const dir = tempDir();
    const rec = recorder();
    const manager = await serviceManager(
      "systemd-user",
      depsOf(dir, { run: rec.run, release: () => "6.1.0-generic" }),
    );
    expect(manager.path).toBe(`${dir}/.config/systemd/user/agent-hub-core.service`);
    const steps: string[] = [];
    expect(await manager.install(specOf(dir), (s) => steps.push(s))).toEqual({ ok: true });
    expect(statSync(manager.path).mode & 0o777).toBe(0o644);
    expect(readFileSync(manager.path, "utf8")).toBe(buildUnit(specOf(dir)));
    await manager.restart();
    await manager.uninstall((s) => steps.push(s));
    expect(rec.calls).toEqual([
      "systemctl --user daemon-reload",
      "systemctl --user enable agent-hub-core.service",
      "systemctl --user restart agent-hub-core.service",
      "systemctl --user restart agent-hub-core.service",
      "systemctl --user disable --now agent-hub-core.service",
      "systemctl --user daemon-reload",
    ]);
    expect(steps).toEqual(["unit file", "systemctl", "systemctl", "unit file"]);
    expect(existsSync(manager.path)).toBe(false);
  });

  it("honours XDG_CONFIG_HOME and the recorded path", async () => {
    const dir = tempDir();
    const xdg = await serviceManager(
      "systemd-user",
      depsOf(dir, { env: { XDG_CONFIG_HOME: "/xdg" }, release: () => "6.1" }),
    );
    expect(xdg.path).toBe("/xdg/systemd/user/agent-hub-core.service");
    const recorded = await serviceManager(
      "systemd-user",
      depsOf(dir, { recordedPath: "/rec/unit.service" }),
    );
    expect(recorded.path).toBe("/rec/unit.service");
  });

  it("refuses when systemctl --user is unreachable, naming how to start the core", async () => {
    const dir = tempDir();
    const rec = recorder((_f, args) =>
      args[1] === "show-environment" ? failure("1", "no bus") : undefined,
    );
    const manager = await serviceManager(
      "systemd-user",
      depsOf(dir, { run: rec.run, release: () => "6.1" }),
    );
    const problem = await manager.problem(specOf(dir));
    expect(problem).toContain("no bus");
    expect(problem).toContain(`AGENT_HUB_HOME='${specOf(dir).stateDir}'`);
    expect(await manager.problem(specOf(dir, { coreMain: "/a\nb" }))).toContain(
      "control character",
    );
  });

  it("WSL without systemd names /etc/wsl.conf and wsl --shutdown", async () => {
    const rec = recorder((_f, args) => (args[1] === "show-environment" ? failure() : undefined));
    const manager = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { run: rec.run, release: () => "5.15.0-microsoft-standard-WSL2" }),
    );
    const problem = await manager.problem();
    expect(problem).toContain("/etc/wsl.conf");
    expect(problem).toContain("systemd=true");
    expect(problem).toContain("wsl --shutdown");
  });

  it("notes linger off and a WSL that Windows does not start", async () => {
    const rec = recorder((file) => (file === "loginctl" ? { stdout: "Linger=no\n" } : undefined));
    const manager = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { run: rec.run, release: () => "5.15-microsoft-standard" }),
    );
    const notes = await manager.notes();
    expect(notes.join("\n")).toContain("loginctl enable-linger u");
    expect(notes.join("\n")).toContain("does not start this WSL distro");
    expect(rec.calls[0]).toBe("loginctl show-user u --property=Linger");
    const quiet = recorder((file) =>
      file === "loginctl" ? { stdout: "Linger=yes\n" } : undefined,
    );
    const other = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { run: quiet.run, release: () => "6.1" }),
    );
    expect(await other.notes()).toEqual([]);
  });

  it("reads status from show", async () => {
    const rec = recorder(() => ({ stdout: "LoadState=loaded\nActiveState=active\n" }));
    const manager = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { run: rec.run, release: () => "6.1" }),
    );
    expect(await manager.status()).toEqual({ loaded: true, running: true });
  });

  it("a failed disable --now needs the core gone; then the wants link goes too", async () => {
    const dir = tempDir();
    const run = (answer: "stopped" | "timeout") => {
      const rec = recorder((_f, args) =>
        args[1] === "disable" ? failure("1", "busy") : undefined,
      );
      return serviceManager(
        "systemd-user",
        depsOf(dir, {
          run: rec.run,
          release: () => "6.1",
          requestShutdown: async () => answer,
        }),
      );
    };
    const stuck = await run("timeout");
    await expect(stuck.uninstall(() => undefined)).rejects.toThrow(/disable --now failed.*busy/);
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const wants = `${dir}/.config/systemd/user/default.target.wants/agent-hub-core.service`;
    mkdirSync(`${dir}/.config/systemd/user/default.target.wants`, { recursive: true });
    writeFileSync(wants, "x");
    writeFileSync(stuck.path, "x");
    expect(existsSync(stuck.path)).toBe(true);
    const gone = await run("stopped");
    expect(await gone.uninstall(() => undefined)).toEqual([]);
    expect(existsSync(wants)).toBe(false);
    expect(existsSync(gone.path)).toBe(false);
  });

  it("the by-hand command quotes the paths and carries the port offset", async () => {
    const rec = recorder((_f, args) => (args[1] === "show-environment" ? failure() : undefined));
    const manager = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { run: rec.run, release: () => "6.1" }),
    );
    const problem = await manager.problem(
      specOf("/h", { stateDir: "/s p/it's", portOffset: 4, coreMain: "/c d/main.js" }),
    );
    expect(problem).toContain(
      "AGENT_HUB_HOME='/s p/it'\\''s' AGENT_HUB_PORT_OFFSET=4 '/opt/node/bin/node' '/c d/main.js'",
    );
  });
});

// FB-82 X11: when `systemd-analyze` is installed (Linux CI, a container with systemd), the unit
// is checked by systemd itself: syntax, keys and values. `verify` needs no rights and starts nothing.
const analyze = spawnSync("systemd-analyze", ["--version"], { stdio: "ignore" });
describe.skipIf(analyze.error !== undefined || process.platform !== "linux")(
  "systemd user unit, verified by systemd-analyze",
  () => {
    it("is a valid unit file, also with special characters in its paths", () => {
      const dir = tempDir();
      for (const spec of [
        specOf(dir),
        specOf(dir, {
          nodePath: process.execPath,
          coreMain: process.execPath,
          stateDir: "/home/u/50%/.agent-hub",
          portOffset: 5,
          outLog: "/home/u/a b/out%.log",
          pathBin: "/home/u/.local/bin/claude",
        }),
      ]) {
        const file = join(dir, "agent-hub-core.service");
        writeFileSync(file, buildUnit(spec));
        const result = spawnSync("systemd-analyze", ["--user", "verify", file], {
          encoding: "utf8",
        });
        // A missing ExecStart binary is reported too: the fixtures point at real files.
        expect(`${result.stdout}${result.stderr}`.trim(), "systemd-analyze output").not.toMatch(
          /Unknown key|Unknown section|Invalid|not valid|Failed to parse/i,
        );
      }
    });
  },
);

describe("startProblem (FB-112)", () => {
  const ask = async (script: Parameters<typeof recorder>[0]) => {
    const rec = recorder(script);
    const manager = await serviceManager(
      "systemd-user",
      depsOf(tempDir(), { platform: "linux", release: () => "6.1.0", run: rec.run }),
    );
    return { problem: await manager.startProblem(), calls: rec.calls };
  };

  it("a loaded unit and one that cannot be told: nothing holds back", async () => {
    expect((await ask(() => undefined)).problem).toBeNull();
    const slow = await ask(() => ({ ...failure("error", ""), timedOut: true }));
    expect(slow.problem).toBeNull();
    expect(slow.calls).toHaveLength(2);
  });

  it("no user manager or no unit: a problem", async () => {
    expect((await ask(() => failure("1", "Failed to connect to bus"))).problem?.kind).toBe(
      "unreachable",
    );
    const missing = await ask((_file, args) =>
      args.includes("--property=LoadState") ? { stdout: "LoadState=not-found\n" } : undefined,
    );
    expect(missing.problem?.kind).toBe("unregistered");
    const masked = await ask((_file, args) =>
      args.includes("--property=LoadState") ? { stdout: "LoadState=masked\n" } : undefined,
    );
    expect(masked.problem?.kind).toBe("disabled");
    expect(masked.problem?.fix).toContain("unmask");
  });
});
