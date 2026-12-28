/** The launch spec (E02 story 6): `devMcpServers` reaches a host only from a dev core. */

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { createPaths } from "@agent-hub/platform/paths";
import { HostSpec } from "@agent-hub/session-host/protocol";
import { describe, expect, it } from "vitest";
import { pipeIpc } from "../../../../test-support/pipe-ipc.ts";
import {
  claudeExe,
  cleanHostEnv,
  Launcher,
  launchSpecOf,
  resolveClaudeExe,
  SAFE_MODEL,
} from "./launcher.ts";

const SERVERS = {
  "agent-hub": { type: "stdio", command: "/usr/local/bin/node", args: ["main.ts"] },
};

function spec(
  coreDev: boolean,
  devMcpServers?: Record<string, unknown>,
  swttchHolder?: { registryDir: string } | null,
) {
  return launchSpecOf({
    sessionId: "11111111-1111-4111-8111-111111111111",
    projectRoot: "/w/proj",
    input: { model: "haiku" },
    title: null,
    config: { claudeBin: "/bin/claude", hostIdleStopMin: 60, devMcpServers },
    paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
    coreDev,
    swttchHolder,
  });
}

describe("launchSpecOf", () => {
  it("copies devMcpServers into the host spec only for a dev core", () => {
    const dev = HostSpec.parse(spec(true, SERVERS));
    expect(dev).toMatchObject({ coreDev: true, devMcpServers: SERVERS, model: "haiku" });
    const prod = HostSpec.parse(spec(false, SERVERS));
    expect(prod.coreDev).toBe(false);
    expect("devMcpServers" in prod).toBe(false);
    expect("devMcpServers" in HostSpec.parse(spec(true))).toBe(false);
  });

  it("carries swttchHolder only when the gate gave a registry dir (FB-7)", () => {
    const on = HostSpec.parse(spec(false, undefined, { registryDir: "/r/cli-registry" }));
    expect(on.swttchHolder).toEqual({ registryDir: "/r/cli-registry" });
    expect("swttchHolder" in HostSpec.parse(spec(false, undefined, null))).toBe(false);
    expect("swttchHolder" in HostSpec.parse(spec(false))).toBe(false);
  });

  it("asks for prompt suggestions only with the option on (FB-115)", () => {
    const base = {
      sessionId: "11111111-1111-4111-8111-111111111111",
      projectRoot: "/w/proj",
      input: {},
      title: null,
      paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
      coreDev: false,
    };
    const config = { claudeBin: "/bin/claude", hostIdleStopMin: 60 };
    const on = launchSpecOf({ ...base, config: { ...config, promptSuggestions: true } });
    expect(HostSpec.parse(on).promptSuggestions).toBe(true);
    const off = launchSpecOf({ ...base, config: { ...config, promptSuggestions: false } });
    expect("promptSuggestions" in HostSpec.parse(off)).toBe(false);
  });

  it("lets a session accept peer messages only in the listed folders (FB-119)", () => {
    const base = {
      sessionId: "11111111-1111-4111-8111-111111111111",
      projectRoot: "/w/proj",
      input: {},
      title: null,
      paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
      coreDev: false,
    };
    const config = { claudeBin: "/bin/claude", hostIdleStopMin: 60 };
    const on = launchSpecOf({ ...base, config: { ...config, peerMessageProjects: ["/w"] } });
    expect(HostSpec.parse(on).peerMessages).toBe(true);
    const off = launchSpecOf({ ...base, config: { ...config, peerMessageProjects: ["/w/pro"] } });
    expect("peerMessages" in HostSpec.parse(off)).toBe(false);
  });

  it("starts at the project root", () => {
    expect(spec(false)).toMatchObject({ mode: "launch", projectRoot: "/w/proj", cwd: "/w/proj" });
  });
});

describe("FB-119 peer messages in the spec a host gets", () => {
  /** Runs the private `run` until the spec reaches the host's stdin; the host then exits. */
  async function specOnStdin(mode: "launch" | "continue", cwd: string): Promise<HostSpec> {
    const stdin = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      pid: 31337,
      exitCode: null as number | null,
      signalCode: null,
      stdin,
      unref() {},
    });
    const exit = () => {
      child.exitCode = 1;
      child.emit("exit", 1);
    };
    let written = "";
    stdin.on("data", (chunk) => {
      written += String(chunk);
      setTimeout(exit, 0);
    });
    const launcher = new Launcher({
      ipc: { pipes: false, probe: async () => "absent" },
      lifecycle: {
        startTimeOf: async () => null,
        spawnDetached: () => child,
        isAlive: () => false,
        killTree: async () => true,
      },
      hosts: { get: () => null, put: () => {}, end: () => false, backfillStartTime: () => {} },
      links: { get: () => undefined, options: { token: "t" } },
      roster: { entry: () => undefined },
      log: { info: () => {}, warn: () => {}, error: () => {} },
      config: {
        claudeBin: process.execPath,
        maxHosts: 4,
        launchTimeoutMs: 500,
        allowBypassLaunch: false,
        hostIdleStopMin: 60,
        sessionHostEntry: "/x/host.js",
        peerMessageProjects: ["/w/proj"],
      },
      paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
      coreDev: false,
      onSignal: () => {},
    } as never);
    const plan = { mode, projectRoot: "/w", cwd, firstMessage: "hi", title: null };
    await expect(
      (launcher as unknown as { run(id: string, plan: unknown): Promise<void> }).run("s1", plan),
    ).rejects.toThrow();
    return JSON.parse(written) as HostSpec;
  }

  it.each(["launch", "continue"] as const)("%s: by the session's cwd", async (mode) => {
    expect((await specOnStdin(mode, "/w/proj/.claude/worktrees/x")).peerMessages).toBe(true);
    expect("peerMessages" in (await specOnStdin(mode, "/w/project"))).toBe(false);
  });
});

describe("FB-68 model and effort", () => {
  it("carries the effort into the host spec only when given", () => {
    const base = {
      sessionId: "11111111-1111-4111-8111-111111111111",
      projectRoot: "/w/proj",
      title: null,
      config: { claudeBin: "/bin/claude", hostIdleStopMin: 60 },
      paths: { hosts: "/h/hosts", hostToken: "/h/host.token", logs: "/h/logs" },
      coreDev: false,
    };
    const withEffort = HostSpec.parse(launchSpecOf({ ...base, input: { effort: "xhigh" } }));
    expect(withEffort.effort).toBe("xhigh");
    expect("effort" in HostSpec.parse(launchSpecOf({ ...base, input: {} }))).toBe(false);
  });

  it("accepts model aliases and ids and refuses anything else", () => {
    for (const ok of ["opus", "claude-opus-4-8", "opus[1m]", "claude-haiku-4-5-20251001"]) {
      expect(SAFE_MODEL.test(ok), ok).toBe(true);
    }
    for (const bad of ["", "-x", "a b", "a;b", "a\nb", "$(x)", "x".repeat(101)]) {
      expect(SAFE_MODEL.test(bad), bad).toBe(false);
    }
  });
});

describe("X7: host environment and the claude program on win32", () => {
  it("matches the prefixes and PWD case-insensitively on win32 only", () => {
    const env = {
      Claude_Code_X: "1",
      claudecode: "1",
      agent_hub_home: "/h",
      Pwd: "/old",
      Path: "C:\\bin",
    };
    expect(cleanHostEnv(env, "C:\\w", "win32")).toEqual({ Path: "C:\\bin", PWD: "C:\\w" });
    expect(cleanHostEnv(env, "/w", "darwin")).toEqual({ ...env, PWD: "/w" });
    expect(
      cleanHostEnv(
        { CLAUDE_X: "1", CLAUDECODE: "1", AGENT_HUB_X: "1", A: "b", PWD: "/o" },
        "/w",
        "darwin",
      ),
    ).toEqual({ A: "b", PWD: "/w" });
    // FB-95: only an absolute path of the profile folder stays.
    expect(cleanHostEnv({ CLAUDE_CONFIG_DIR: "profile" }, "/w", "darwin")).toEqual({ PWD: "/w" });
    expect(cleanHostEnv({ CLAUDE_CONFIG_DIR: "C:\\p" }, "C:\\w", "win32")).toEqual({
      CLAUDE_CONFIG_DIR: "C:\\p",
      PWD: "C:\\w",
    });
    expect(cleanHostEnv({ CLAUDE_CONFIG_DIR: "C:\\p" }, "/w", "darwin")).toEqual({ PWD: "/w" });
    expect(cleanHostEnv({ CLAUDE_CONFIG_DIR: "/p", CLAUDE_X: "1" }, "/w", "darwin")).toEqual({
      CLAUDE_CONFIG_DIR: "/p",
      PWD: "/w",
    });
  });

  it("resolves a claude.cmd shim to its exe; the host spec and the poller get the exe", () => {
    const dir = "C:\\npm";
    const exe = `${dir}\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe`;
    const paths = createPaths({
      platform: "win32",
      env: { PATH: dir },
      isFile: (f) => f.toLowerCase() === `${dir}\\claude.cmd`.toLowerCase() || f === exe,
      readText: () =>
        `"%_prog%" "%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe" %*`,
    });
    const options = { platform: "win32", paths };
    expect(resolveClaudeExe("claude", options)).toBe(exe);
    expect(claudeExe("claude", options)).toBe(exe);
    const none = createPaths({ platform: "win32", env: { PATH: dir }, isFile: () => false });
    expect(resolveClaudeExe("claude", { platform: "win32", paths: none })).toBeNull();
    expect(claudeExe("claude", { platform: "win32", paths: none })).toBe("claude");
  });

  it("POSIX: claudeBin is returned as it is, or null when unusable", () => {
    expect(resolveClaudeExe("/bin/sh", { platform: "darwin" })).toBe("/bin/sh");
    expect(resolveClaudeExe("/nonexistent/claude", { platform: "darwin" })).toBeNull();
    expect(claudeExe("claude", { platform: "darwin" })).toBe("claude");
  });
});

describe("X7: cleanup after a failed launch", () => {
  /** Runs the private cleanup with fakes; `exitOn` is the step after which the host is gone. */
  async function cleanup(platform: string, exitOn: string | null) {
    const steps: string[] = [];
    const child = { pid: 4242, exitCode: null as number | null, signalCode: null };
    let gone = () => {};
    const exit = new Promise<void>((resolve) => {
      gone = resolve;
    });
    const step = (name: string) => {
      steps.push(name);
      if (name === exitOn) {
        child.exitCode = 0;
        gone();
      }
    };
    const launcher = new Launcher({
      platform,
      // win32 runs over pipes (FB-82 X8): nothing here touches a file or a socket.
      ...(platform === "win32" ? { ipc: pipeIpc("/tmp") } : {}),
      lifecycle: {
        isAlive: () => child.exitCode === null,
        killTree: async (pid: number, signal: string, options: { exited: () => boolean }) => {
          step(`${signal} ${pid}${options.exited() ? " (exited)" : ""}`);
          return true;
        },
      },
      onSignal: () => steps.push("link_lost"),
      hosts: { end: () => false, get: () => null },
    } as never);
    const link = {
      hostPid: 4242,
      command: async (frame: { t: string }) => step(`ask ${frame.t}`),
      close: () => step("close"),
    };
    await (launcher as unknown as { cleanup: (...args: unknown[]) => Promise<void> }).cleanup(
      "s",
      "/nonexistent/s.sock",
      child,
      exit,
      link,
    );
    return steps;
  }

  it("win32: asks the host to stop before closing the link, then kills the tree", async () => {
    expect(await cleanup("win32", null)).toEqual([
      "ask stop",
      "close",
      "SIGTERM 4242",
      "SIGKILL 4242",
      "SIGKILL 4242",
      "link_lost",
    ]);
  });

  it("win32: a host that stopped when asked gets no kill of its (reusable) pid", async () => {
    expect(await cleanup("win32", "ask stop")).toEqual([
      "ask stop",
      "close",
      "SIGKILL 4242 (exited)",
      "link_lost",
    ]);
  });

  it("macOS: the signals and their order are the old ones, nothing is asked", async () => {
    expect(await cleanup("darwin", "SIGTERM 4242")).toEqual([
      "close",
      "SIGTERM 4242",
      "SIGKILL 4242 (exited)",
      "link_lost",
    ]);
  });
});
