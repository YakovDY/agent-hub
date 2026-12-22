import { describe, expect, it } from "vitest";
import type { ServiceSpec } from "./service.ts";
import { definitionNodePath } from "./service.ts";
import { decodeTaskFile, splitWinArgs, systemdNodePath, taskNodePath } from "./service-read.ts";
import { buildUnit } from "./service-systemd.ts";
import { buildTaskXml, quoteArg, runnerArgs, taskBytes } from "./service-task.ts";

function spec(over: Partial<ServiceSpec> = {}): ServiceSpec {
  return {
    nodePath: "/usr/bin/node",
    coreMain: "/home/u/agent-hub/packages/core/dist/main.js",
    stateDir: "/home/u/.agent-hub",
    pathBin: null,
    portOffset: 0,
    outLog: "/home/u/.agent-hub/logs/service.out.log",
    errLog: "/home/u/.agent-hub/logs/service.err.log",
    ...over,
  };
}

/** Task XML as the task manager builds it for the win32 and WSL branches. */
function task(node: string, runner: string, s: ServiceSpec, wsl: string | null): string {
  const inner = [node, runner].map((word) => quoteArg(word, true));
  const rest = runnerArgs(s, "C:\\task.xml").map((word) => quoteArg(word));
  const args =
    wsl === null
      ? ["--headless", ...inner, ...rest]
      : [
          "--headless",
          quoteArg("C:\\Windows\\System32\\wsl.exe", true),
          "-d",
          quoteArg(wsl),
          "--exec",
          ...inner,
          ...rest,
        ];
  return buildTaskXml({
    sid: "S-1-5-21-1-2-3-1001",
    command: "C:\\Windows\\System32\\conhost.exe",
    args: args.join(" "),
    description: "agent-hub core",
  });
}

describe("what the writers wrote is read back", () => {
  it("systemd: a plain path and one with spaces, quotes, % and Cyrillic", () => {
    for (const node of ["/usr/bin/node", '/opt/my "node" 100%/Вузол/node']) {
      const unit = buildUnit(spec({ nodePath: node }));
      expect(systemdNodePath(unit)).toBe(node);
      expect(definitionNodePath("systemd-user", Buffer.from(unit))).toBe(node);
    }
  });

  it("task scheduler: UTF-16LE file with a BOM, spaces and Cyrillic in the path", () => {
    const node = "C:\\Program Files\\nodejs\\node.exe";
    const s = spec({ nodePath: node, stateDir: "C:\\Users\\Тарас\\.agent-hub" });
    const bytes = taskBytes(task(node, "C:\\hub\\service-runner.js", s, null));
    expect(bytes[0]).toBe(0xff);
    expect(definitionNodePath("task-scheduler", bytes)).toBe(node);
    const cyrillic = "D:\\Інструменти\\node v26\\node.exe";
    expect(
      definitionNodePath("task-scheduler", taskBytes(task(cyrillic, "C:\\r.js", s, null))),
    ).toBe(cyrillic);
  });

  it("WSL task: the node inside the distro, after --exec", () => {
    const bytes = taskBytes(
      task(
        "/home/тарас/.nvm/versions/node/v26/bin/node",
        "/mnt/c/hub/service-runner.js",
        spec(),
        "Ubuntu 24.04",
      ),
    );
    expect(definitionNodePath("wsl-task", bytes)).toBe(
      "/home/тарас/.nvm/versions/node/v26/bin/node",
    );
  });

  it("launchd is read by the CLI, not here", () => {
    expect(definitionNodePath("launchd", Buffer.from("<plist/>"))).toBeNull();
  });
});

describe("not what the writers write", () => {
  it("returns null", () => {
    expect(systemdNodePath("[Service]\nRestart=always\n")).toBeNull();
    expect(systemdNodePath("ExecStart=/bin/node core.js\n")).toBeNull();
    expect(taskNodePath("<Task/>", "task-scheduler")).toBeNull();
    expect(taskNodePath("<Arguments>--headless</Arguments>", "task-scheduler")).toBeNull();
    expect(taskNodePath("<Arguments>-d x</Arguments>", "wsl-task")).toBeNull();
  });
});

describe("splitWinArgs and decodeTaskFile", () => {
  it("follows the command-line rules", () => {
    expect(splitWinArgs('a "b c" d\\e "f\\\\" "g\\"h" ""')).toEqual([
      "a",
      "b c",
      "d\\e",
      "f\\",
      'g"h',
      "",
    ]);
    expect(splitWinArgs("  ")).toEqual([]);
  });
  it("decodes UTF-16LE with a BOM and plain UTF-8", () => {
    expect(decodeTaskFile(taskBytes("<a>Тарас</a>"))).toBe("<a>Тарас</a>");
    expect(decodeTaskFile(Buffer.from("<a>x</a>"))).toBe("<a>x</a>");
  });
});
