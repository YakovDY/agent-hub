import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { serviceManager } from "./service.ts";
import { buildPlist, launchdPath } from "./service-launchd.ts";
import { depsOf, failure, recorder, specOf, tempDir } from "./service-test-support.ts";

const GOLDEN = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>local.agent-hub.core</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/opt/n o/bin/node</string>
\t\t<string>/Users/Іван/a&amp;b/core.js</string>
\t</array>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>AbandonProcessGroup</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>10</integer>
\t<key>EnvironmentVariables</key>
\t<dict>
\t\t<key>AGENT_HUB_HOME</key>
\t\t<string>/Users/u/.agent-hub</string>
\t\t<key>AGENT_HUB_PORT_OFFSET</key>
\t\t<string>7</string>
\t\t<key>PATH</key>
\t\t<string>/Users/u/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
\t</dict>
\t<key>StandardOutPath</key>
\t<string>/o.log</string>
\t<key>StandardErrorPath</key>
\t<string>/e.log</string>
</dict>
</plist>
`;

describe("launchd service", () => {
  it("golden: the plist holds these exact bytes", () => {
    expect(
      buildPlist({
        nodePath: "/opt/n o/bin/node",
        coreMain: "/Users/Іван/a&b/core.js",
        stateDir: "/Users/u/.agent-hub",
        pathBin: "/Users/u/.local/bin/claude",
        portOffset: 7,
        outLog: "/o.log",
        errLog: "/e.log",
      }),
    ).toBe(GOLDEN);
  });

  it("escapes XML characters and does not repeat a system dir in PATH", () => {
    const text = buildPlist(specOf("/x", { coreMain: `/a<b>"c'&d` }));
    expect(text).toContain("<string>/a&lt;b&gt;&quot;c&apos;&amp;d</string>");
    expect(launchdPath("/usr/bin/claude")).toBe("/usr/bin:/bin:/usr/sbin:/sbin");
  });

  it("install, reinstall, restart and uninstall call launchctl in the documented order", async () => {
    const dir = tempDir();
    const rec = recorder((_file, args) => (args[0] === "bootout" ? failure("3", "") : undefined));
    const manager = await serviceManager(
      "launchd",
      depsOf(dir, { run: rec.run, uid: 501, launchctl: "/bin/launchctl" }),
    );
    const steps: string[] = [];
    const spec = specOf(dir);
    expect(await manager.problem(spec)).toBeNull();
    expect(rec.calls).toEqual([]);
    expect(await manager.install(spec, (step) => steps.push(step))).toEqual({ ok: true });
    await manager.install(spec, () => undefined);
    expect(await manager.restart()).toEqual({ ok: true });
    await manager.uninstall((step) => steps.push(step));
    const target = "gui/501/local.agent-hub.core";
    const plist = join(dir, "Library", "LaunchAgents", "local.agent-hub.core.plist");
    expect(rec.calls).toEqual([
      `/bin/launchctl bootout ${target}`,
      `/bin/launchctl bootstrap gui/501 ${plist}`,
      `/bin/launchctl bootout ${target}`,
      `/bin/launchctl bootstrap gui/501 ${plist}`,
      `/bin/launchctl kickstart -k ${target}`,
      `/bin/launchctl bootout ${target}`,
    ]);
    expect(steps).toEqual(["LaunchAgent", "launchctl", "launchctl", "LaunchAgent"]);
    expect(existsSync(plist)).toBe(false);
    expect(manager.restartHint).toBe(`launchctl kickstart -k ${target}`);
  });

  it("writes the plist 0644 and retries bootstrap three times, one second apart", async () => {
    const dir = tempDir();
    const sleeps: number[] = [];
    const rec = recorder((_f, args) =>
      args[0] === "bootstrap" ? failure("5", "nope") : undefined,
    );
    const manager = await serviceManager(
      "launchd",
      depsOf(dir, { run: rec.run, uid: 1, sleep: async (ms) => void sleeps.push(ms) }),
    );
    const result = await manager.install(specOf(dir), () => undefined);
    expect(result).toEqual({ ok: false, action: "launchctl bootstrap", code: "5", stderr: "nope" });
    expect(rec.calls.filter((c) => c.includes("bootstrap"))).toHaveLength(3);
    expect(sleeps).toEqual([1000, 1000]);
    expect(statSync(manager.path).mode & 0o777).toBe(0o644);
    expect(readFileSync(manager.path, "utf8")).toBe(buildPlist(specOf(dir)));
  });

  it("plans the texts macOS printed before", async () => {
    const dir = tempDir();
    const manager = await serviceManager("launchd", depsOf(dir, { uid: 501 }));
    const spec = specOf(dir);
    expect(manager.planInstall(spec)).toEqual([
      `LaunchAgent: ${manager.path}`,
      `  label local.agent-hub.core, runs ${spec.nodePath} ${spec.coreMain}`,
      `  logs ${spec.outLog}, ${spec.errLog}`,
      "",
      "launchctl:",
      "  launchctl bootout gui/501/local.agent-hub.core (errors ignored)",
      `  launchctl bootstrap gui/501 ${manager.path}`,
    ]);
    expect(manager.planUninstall()).toEqual([
      "launchctl bootout gui/501/local.agent-hub.core (errors ignored)",
      `LaunchAgent: ${manager.path} (absent)`,
    ]);
  });
});

it("launchd is never asked whether it can start the core again (FB-112)", async () => {
  const rec = recorder();
  const manager = await serviceManager(
    "launchd",
    depsOf(tempDir(), { platform: "darwin", run: rec.run }),
  );
  expect(await manager.startProblem()).toBeNull();
  expect(rec.calls).toEqual([]);
});
