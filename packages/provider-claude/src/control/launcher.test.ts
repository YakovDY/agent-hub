/** The launch spec (E02 story 6): `devMcpServers` reaches a host only from a dev core. */
import { HostSpec } from "@agent-hub/contract/host";
import { createPaths } from "@agent-hub/platform/paths";
import { describe, expect, it } from "vitest";
import { claudeExe, cleanHostEnv, launchSpecOf, resolveClaudeExe, SAFE_MODEL } from "./launcher.ts";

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

  it("starts at the project root", () => {
    expect(spec(false)).toMatchObject({ mode: "launch", projectRoot: "/w/proj", cwd: "/w/proj" });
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
