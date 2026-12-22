import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, defaultClaudeBin, loadConfig, parseConfig } from "./config.ts";
import { UPDATE_SOURCE } from "./config-defaults.ts";
import { readSettings, SettingsError } from "./settings.ts";

function failingKey(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof ConfigError) return error.keyPath;
    throw error;
  }
  throw new Error("expected a ConfigError");
}

describe("config.json", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agent-hub-config-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("uses the arch-epic defaults when the file is missing", () => {
    const { config, unknownKeys } = loadConfig(join(dir, "config.json"), 0);
    expect(unknownKeys).toEqual([]);
    expect(config).toMatchObject({
      apiPort: 47800,
      hookPort: 47801,
      pollBusyMs: 4000,
      pollIdleMs: 15000,
      pollDebounceMs: 300,
      pollMinGapMs: 1000,
      pollTimeoutMs: 4000,
      reconcilePollTimeoutMs: 2000,
      hookGraceMs: 1000,
      endTombstoneMs: 10000,
      wakeJumpMs: 30000,
      wakeTickMs: 1000,
      rosterWindowHours: 24,
      historyDays: 90,
      conversationReadDebounceMs: 300,
      conversationSafetyPollMs: 5000,
      swttch: {
        enabled: true,
        holder: true,
        registryDir: join(homedir(), ".claude-code-gui/cli-registry"),
      },
      allowedHosts: [],
      artifactMaxBytes: 20971520,
      pluginAnswerFallback: true,
    });
    expect(config.devMcpServers).toBeUndefined();
    expect(config.claudeBin.length).toBeGreaterThan(0);
  });

  it("reads pluginAnswerFallback (E03 story 4, default on since 3.6)", () => {
    expect(parseConfig({ pluginAnswerFallback: false }, 0).config.pluginAnswerFallback).toBe(false);
    expect(failingKey(() => parseConfig({ pluginAnswerFallback: "on" }, 0))).toBe(
      "pluginAnswerFallback",
    );
  });

  it("adds the port offset to both ports", () => {
    const { config } = parseConfig({ apiPort: 50000 }, 100);
    expect(config.apiPort).toBe(50100);
    expect(config.hookPort).toBe(47901);
  });

  it("names the failing key path", () => {
    expect(failingKey(() => parseConfig({ apiPort: "x" }, 0))).toBe("apiPort");
    expect(failingKey(() => parseConfig({ swttch: { enabled: "yes" } }, 0))).toBe("swttch.enabled");
    expect(failingKey(() => parseConfig({ swttch: { holder: 1 } }, 0))).toBe("swttch.holder");
    expect(failingKey(() => parseConfig({ pollBusyMs: -1 }, 0))).toBe("pollBusyMs");
    expect(failingKey(() => parseConfig({ allowedHosts: [1] }, 0))).toBe("allowedHosts.0");
    expect(failingKey(() => parseConfig({ apiPort: 65535 }, 1))).toBe("apiPort");
    expect(failingKey(() => parseConfig([], 0))).toBe("(root)");
    expect(failingKey(() => parseConfig({ artifactMaxBytes: 0 }, 0))).toBe("artifactMaxBytes");
    expect(failingKey(() => parseConfig({ devMcpServers: [] }, 0))).toBe("devMcpServers");
  });

  it("reads artifactMaxBytes and the dev-only devMcpServers (E02 story 6)", () => {
    const servers = { "agent-hub": { type: "stdio", command: "/bin/node", args: ["main.ts"] } };
    const { config, unknownKeys } = parseConfig(
      { artifactMaxBytes: 1024, devMcpServers: servers },
      0,
    );
    expect(unknownKeys).toEqual([]);
    expect(config.artifactMaxBytes).toBe(1024);
    expect(config.devMcpServers).toEqual(servers);
  });

  it("refuses a file that is not JSON", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, "{nope");
    expect(failingKey(() => loadConfig(path, 0))).toBe("(root)");
  });

  it("loginShellPath defaults on and can be turned off", () => {
    expect(parseConfig({}, 0).config.loginShellPath).toBe(true);
    expect(parseConfig({ loginShellPath: false }, 0).config.loginShellPath).toBe(false);
  });

  it("ignores unknown keys and reports them by name", () => {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ hookPort: 50001, future: 1, swttch: { extra: true } }));
    const { config, unknownKeys } = loadConfig(path, 0);
    expect(config.hookPort).toBe(50001);
    expect(unknownKeys).toEqual(["future", "swttch.extra"]);
    expect("future" in config).toBe(false);
  });
});

describe("watchdog config (E04 req 8)", () => {
  it("req 8: defaults", () => {
    const { config } = parseConfig({}, 0);
    expect({
      enabled: config.watchdogEnabled,
      silent: config.watchdogSilentMs,
      ask: config.watchdogAskMs,
      flag: config.watchdogFlagMs,
      slow: config.watchdogAllowSlowFlag,
      long: config.watchdogLongRunningMs,
      cpu: config.watchdogCpuLifeMs,
      auto: config.watchdogAutoAsk,
      cap: config.watchdogAskDailyCap,
    }).toEqual({
      enabled: true,
      silent: 360000,
      ask: 360000,
      flag: 540000,
      slow: false,
      long: 3600000,
      cpu: 50,
      auto: false,
      cap: 20,
    });
  });

  it("req 8: changed values take effect", () => {
    const { config } = parseConfig(
      {
        watchdogSilentMs: 15000,
        watchdogAskMs: 20000,
        watchdogFlagMs: 30000,
        watchdogEnabled: false,
      },
      0,
    );
    expect([config.watchdogSilentMs, config.watchdogAskMs, config.watchdogFlagMs]).toEqual([
      15000, 20000, 30000,
    ]);
    expect(config.watchdogEnabled).toBe(false);
  });

  it.each([
    ["ask at the flag", { watchdogAskMs: 540000 }, "watchdogFlagMs"],
    ["ask above the flag", { watchdogAskMs: 600000, watchdogFlagMs: 540000 }, "watchdogFlagMs"],
    ["silent above ask", { watchdogSilentMs: 400000 }, "watchdogAskMs"],
    ["slow flag without the opt-in", { watchdogFlagMs: 600000 }, "watchdogFlagMs"],
    ["cpu life 0", { watchdogCpuLifeMs: 0 }, "watchdogCpuLifeMs"],
    ["negative cap", { watchdogAskDailyCap: -1 }, "watchdogAskDailyCap"],
  ])("req 8: refuses %s", (_name, raw, key) => {
    try {
      parseConfig(raw, 0);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).keyPath).toBe(key);
    }
  });

  it("FB-15/FB-49: providers takes absolute paths and package names and refuses relative ones", () => {
    expect(parseConfig({}, 0).config.providers).toEqual(["@agent-hub/provider-claude"]);
    expect(parseConfig({ providers: ["/opt/p/demo.mjs"] }, 0).config.providers).toEqual([
      "@agent-hub/provider-claude",
      "/opt/p/demo.mjs",
    ]);
    expect(failingKey(() => parseConfig({ providers: ["./demo.mjs"] }, 0))).toBe("providers.0");
    expect(failingKey(() => parseConfig({ providers: ["~/demo.mjs"] }, 0))).toBe("providers.0");
    expect(failingKey(() => parseConfig({ providers: ["/a.mjs", "Bad Name"] }, 0))).toBe(
      "providers.1",
    );
  });

  it("AD-117: no config means Claude only, with empty providerOptions", () => {
    const { config } = parseConfig({}, 0);
    expect(config.providers).toEqual(["@agent-hub/provider-claude"]);
    expect(config.providerOptions).toEqual({});
  });

  it("AD-117: a legacy config lifts Claude's keys into providerOptions.claude", () => {
    const { config, unknownKeys } = parseConfig({ hookPort: 47901, providers: ["/abs/x.mjs"] }, 10);
    expect(config.providers).toEqual(["@agent-hub/provider-claude", "/abs/x.mjs"]);
    expect(config.providerOptions).toEqual({ claude: { hookPort: 47901 } });
    expect(config.hookPort).toBe(47911);
    expect(unknownKeys).toEqual([]);
  });

  it("AD-117: a legacy config naming the Claude package twice lists it once", () => {
    const { config } = parseConfig({ providers: ["@agent-hub/provider-claude", "/abs/x.mjs"] }, 0);
    expect(config.providers).toEqual(["@agent-hub/provider-claude", "/abs/x.mjs"]);
  });

  it("AD-117: an invalid lowered value is reported under providerOptions.claude", () => {
    expect(
      failingKey(() =>
        parseConfig({ configVersion: 2, providerOptions: { claude: { hookPort: "x" } } }, 0),
      ),
    ).toBe("providerOptions.claude.hookPort");
    expect(
      failingKey(() =>
        parseConfig(
          { configVersion: 2, providerOptions: { claude: { swttch: { enabled: 1 } } } },
          0,
        ),
      ),
    ).toBe("providerOptions.claude.swttch.enabled");
  });

  it("AD-117: a v2 config is read as written and lowered for today's wiring", () => {
    const { config } = parseConfig(
      {
        configVersion: 2,
        hookPort: 1111,
        providers: ["/abs/x.mjs"],
        providerOptions: { claude: { hookPort: 47901, claudeBin: "/bin/claude" } },
      },
      0,
    );
    expect(config.providers).toEqual(["/abs/x.mjs"]);
    expect(config.hookPort).toBe(47901);
    expect(config.claudeBin).toBe("/bin/claude");
    expect(config.providerOptions.claude).toEqual({ hookPort: 47901, claudeBin: "/bin/claude" });
  });

  it("req 8: a slow flag is allowed with watchdogAllowSlowFlag", () => {
    expect(
      parseConfig({ watchdogFlagMs: 600000, watchdogAllowSlowFlag: true }, 0).config.watchdogFlagMs,
    ).toBe(600000);
  });
});

describe("environment settings", () => {
  it("defaults to ~/.agent-hub, offset 0, not dev", () => {
    expect(readSettings({})).toEqual({
      home: join(homedir(), ".agent-hub"),
      portOffset: 0,
      dev: false,
      throwaway: false,
      hookRecordDir: null,
    });
  });

  it("reads AGENT_HUB_HOME, AGENT_HUB_PORT_OFFSET and AGENT_HUB_DEV", () => {
    expect(
      readSettings({ AGENT_HUB_HOME: "/tmp/x", AGENT_HUB_PORT_OFFSET: "100", AGENT_HUB_DEV: "1" }),
    ).toEqual({
      home: "/tmp/x",
      portOffset: 100,
      dev: true,
      throwaway: false,
      hookRecordDir: null,
    });
  });

  it("honours AGENT_HUB_HOOK_RECORD_DIR only on a dev core", () => {
    expect(
      readSettings({ AGENT_HUB_DEV: "1", AGENT_HUB_HOOK_RECORD_DIR: "/tmp/rec" }).hookRecordDir,
    ).toBe("/tmp/rec");
    expect(readSettings({ AGENT_HUB_HOOK_RECORD_DIR: "/tmp/rec" }).hookRecordDir).toBeNull();
    expect(readSettings({ AGENT_HUB_DEV: "1", AGENT_HUB_HOOK_RECORD_DIR: "" }).hookRecordDir).toBe(
      null,
    );
  });

  it("refuses a bad port offset", () => {
    expect(() => readSettings({ AGENT_HUB_PORT_OFFSET: "-1" })).toThrow(SettingsError);
    expect(() => readSettings({ AGENT_HUB_PORT_OFFSET: "abc" })).toThrow(SettingsError);
  });
});

describe("remote origin keys (AD-71)", () => {
  it("defaults to no remote origin and trusting the forwarded host", () => {
    const { config } = parseConfig({}, 0);
    expect(config.remoteOrigin).toBeNull();
    expect(config.trustForwardedHost).toBe(true);
  });

  it("accepts an https origin, with or without a port, and the boolean", () => {
    expect(
      parseConfig({ remoteOrigin: "https://desk.tailnet.ts.net", trustForwardedHost: false }, 0)
        .config,
    ).toMatchObject({ remoteOrigin: "https://desk.tailnet.ts.net", trustForwardedHost: false });
    expect(parseConfig({ remoteOrigin: "https://desk.ts.net:8443" }, 0).config.remoteOrigin).toBe(
      "https://desk.ts.net:8443",
    );
  });

  it("refuses http, paths, queries, user info, IP literals and loopback names", () => {
    for (const bad of [
      "http://desk.ts.net",
      "https://desk.ts.net/",
      "https://desk.ts.net/x",
      "https://desk.ts.net?x=1",
      "https://desk.ts.net#a",
      "https://user@desk.ts.net",
      "https://127.0.0.1",
      "https://127.0.0.1:47800",
      "https://[::1]",
      "https://localhost",
      "https://a.localhost",
      "desk.ts.net",
      "",
    ]) {
      expect(
        failingKey(() => parseConfig({ remoteOrigin: bad }, 0)),
        bad,
      ).toBe("remoteOrigin");
    }
    expect(failingKey(() => parseConfig({ trustForwardedHost: "yes" }, 0))).toBe(
      "trustForwardedHost",
    );
  });
});

describe("push config (E06 story 3)", () => {
  it("defaults to the browser push services, a 3 s delay and a 1 h TTL", () => {
    const { config } = parseConfig({}, 0);
    expect(config).toMatchObject({ pushEnabled: true, pushTtlSec: 3600, pushDelayMs: 3000 });
    expect(config.pushEndpointHosts).toEqual([
      "fcm.googleapis.com",
      "updates.push.services.mozilla.com",
      "*.notify.windows.com",
      "web.push.apple.com",
    ]);
  });

  it("keeps the delay within 0..60000 ms and the TTL within 60..86400 s", () => {
    expect(parseConfig({ pushDelayMs: 0 }, 0).config.pushDelayMs).toBe(0);
    expect(parseConfig({ pushDelayMs: 60000 }, 0).config.pushDelayMs).toBe(60000);
    expect(failingKey(() => parseConfig({ pushDelayMs: 60001 }, 0))).toBe("pushDelayMs");
    expect(failingKey(() => parseConfig({ pushDelayMs: -1 }, 0))).toBe("pushDelayMs");
    expect(failingKey(() => parseConfig({ pushTtlSec: 59 }, 0))).toBe("pushTtlSec");
    expect(failingKey(() => parseConfig({ pushTtlSec: 86401 }, 0))).toBe("pushTtlSec");
    expect(failingKey(() => parseConfig({ pushEndpointHosts: [""] }, 0))).toBe(
      "pushEndpointHosts.0",
    );
    expect(failingKey(() => parseConfig({ pushEnabled: "no" }, 0))).toBe("pushEnabled");
  });
});

describe("uploads config (FB-62)", () => {
  it("defaults to the contract limits, lowers them and refuses to raise them", () => {
    expect(parseConfig({}, 0).config.uploads).toEqual({
      ttlHours: 12,
      maxTotalBytes: 2 * 1024 * 1024 * 1024,
    });
    expect(
      parseConfig({ uploads: { ttlHours: 1, maxTotalBytes: 1000 } }, 0).config.uploads,
    ).toEqual({
      ttlHours: 1,
      maxTotalBytes: 1000,
    });
    expect(() => parseConfig({ uploads: { ttlHours: 13 } }, 0)).toThrow(
      /uploads\.ttlHours|too big|<=/i,
    );
    expect(() => parseConfig({ uploads: { maxTotalBytes: 3 * 1024 ** 3 } }, 0)).toThrow();
    expect(parseConfig({ uploads: { nope: 1 } }, 0).unknownKeys).toEqual(["uploads.nope"]);
  });
});

describe("X7: defaultClaudeBin", () => {
  it("POSIX: ~/.local/bin/claude when it exists, else the bare name", () => {
    expect(defaultClaudeBin({ platform: "darwin", home: "/h", exists: () => true })).toBe(
      "/h/.local/bin/claude",
    );
    expect(defaultClaudeBin({ platform: "darwin", home: "/h", exists: () => false })).toBe(
      "claude",
    );
  });
  it("win32: claude.exe in ~/.local/bin, else what resolveProgram finds, else the bare name", () => {
    const home = "C:\\Users\\u";
    expect(defaultClaudeBin({ platform: "win32", home, exists: () => true })).toBe(
      "C:\\Users\\u\\.local\\bin\\claude.exe",
    );
    const resolveProgram = (name: string) => (name === "claude" ? "C:\\npm\\claude.exe" : null);
    expect(defaultClaudeBin({ platform: "win32", home, exists: () => false, resolveProgram })).toBe(
      "C:\\npm\\claude.exe",
    );
    expect(
      defaultClaudeBin({
        platform: "win32",
        home,
        exists: () => false,
        resolveProgram: () => null,
      }),
    ).toBe("claude");
  });
});

describe("updates config (FB-64)", () => {
  it("defaults to automatic checks of the latest GitHub release", () => {
    const { config, unknownKeys } = parseConfig({}, 0);
    expect(config.updates).toEqual({ auto: true, source: UPDATE_SOURCE });
    expect(UPDATE_SOURCE).toMatch(/^https:\/\/github\.com\/.+\/releases\/latest\/download$/);
    expect(unknownKeys).toEqual([]);
  });

  it("takes a source and a switch, and names an unknown nested key", () => {
    const loaded = parseConfig({ updates: { auto: false, source: "/tmp/releases", x: 1 } }, 0);
    expect(loaded.config.updates).toEqual({ auto: false, source: "/tmp/releases" });
    expect(loaded.unknownKeys).toEqual(["updates.x"]);
    expect(() => parseConfig({ updates: { auto: "yes" } }, 0)).toThrow(/boolean/);
  });
});

describe("interfaceDir (FB-106)", () => {
  it("is none by default and takes an absolute path", () => {
    expect(parseConfig({}, 0).config.interfaceDir).toBeNull();
    const dir = process.platform === "win32" ? "C:\\ui" : "/srv/ui";
    const loaded = parseConfig({ interfaceDir: dir }, 0);
    expect(loaded.config.interfaceDir).toBe(dir);
    expect(loaded.unknownKeys).toEqual([]);
    expect(loaded.interfaceDirProblem).toBeUndefined();
  });

  it("never stops the core on a wrong value: it means none, with a reason", () => {
    for (const value of [5, false, {}, [], "relative/dir"]) {
      const loaded = parseConfig({ interfaceDir: value }, 0);
      expect(loaded.config.interfaceDir).toBeNull();
      expect(loaded.interfaceDirProblem).toBeDefined();
    }
  });
});
