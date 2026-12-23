import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigError, loadConfig, parseConfig } from "./config.ts";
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
      wakeJumpMs: 30000,
      wakeTickMs: 1000,
      rosterWindowHours: 24,
      historyDays: 90,
      conversationReadDebounceMs: 300,
      conversationSafetyPollMs: 5000,
      allowedHosts: [],
      artifactMaxBytes: 20971520,
    });
  });

  it("adds the port offset to its own port", () => {
    expect(parseConfig({ apiPort: 50000 }, 100).config.apiPort).toBe(50100);
  });

  it("names the failing key path", () => {
    expect(failingKey(() => parseConfig({ apiPort: "x" }, 0))).toBe("apiPort");
    expect(failingKey(() => parseConfig({ wakeJumpMs: -1 }, 0))).toBe("wakeJumpMs");
    expect(failingKey(() => parseConfig({ allowedHosts: [1] }, 0))).toBe("allowedHosts.0");
    expect(failingKey(() => parseConfig({ apiPort: 65535 }, 1))).toBe("apiPort");
    expect(failingKey(() => parseConfig([], 0))).toBe("(root)");
    expect(failingKey(() => parseConfig({ artifactMaxBytes: 0 }, 0))).toBe("artifactMaxBytes");
  });

  it("reads artifactMaxBytes (E02 story 6)", () => {
    const { config, unknownKeys } = parseConfig({ artifactMaxBytes: 1024 }, 0);
    expect(unknownKeys).toEqual([]);
    expect(config.artifactMaxBytes).toBe(1024);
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
    writeFileSync(path, JSON.stringify({ hookPort: 50001, future: 1, uploads: { extra: true } }));
    const { config, unknownKeys } = loadConfig(path, 0);
    expect(config.providerOptions.claude).toEqual({ hookPort: 50001 });
    expect(unknownKeys).toEqual(["future", "uploads.extra"]);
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
    // As written: the port offset is the plugin's to add.
    expect(config.providerOptions).toEqual({ claude: { hookPort: 47901 } });
    expect(unknownKeys).toEqual([]);
  });

  it("AD-117: a legacy config naming the Claude package twice lists it once", () => {
    const { config } = parseConfig({ providers: ["@agent-hub/provider-claude", "/abs/x.mjs"] }, 0);
    expect(config.providers).toEqual(["@agent-hub/provider-claude", "/abs/x.mjs"]);
  });

  it("AD-117: a v2 config lifts the top-level keys too, providerOptions first", () => {
    const loaded = parseConfig(
      {
        configVersion: 2,
        hookPort: 1111,
        maxHosts: 2,
        providers: ["@agent-hub/provider-claude"],
        providerOptions: { claude: { hookPort: 47901, claudeBin: "/bin/claude" } },
      },
      0,
    );
    expect(loaded.config.providerOptions.claude).toEqual({
      hookPort: 47901,
      maxHosts: 2,
      claudeBin: "/bin/claude",
    });
    expect(loaded.writtenOptions.claude).toEqual({ hookPort: 47901, claudeBin: "/bin/claude" });
    expect(loaded.unknownKeys).toEqual([]);
  });

  it("FB-94: a second entry that claims Claude's id does not drop Claude's lifted keys", () => {
    const plugin = mkdtempSync(join(tmpdir(), "agent-hub-config-"));
    writeFileSync(join(plugin, "package.json"), JSON.stringify({ agentHub: { id: "claude" } }));
    writeFileSync(join(plugin, "index.mjs"), "");
    const { config } = parseConfig(
      {
        configVersion: 2,
        providers: ["@agent-hub/provider-claude", join(plugin, "index.mjs")],
        hookPort: 47901,
        providerOptions: { claude: { maxHosts: 2 } },
      },
      0,
    );
    rmSync(plugin, { recursive: true, force: true });
    expect(config.providerOptions.claude).toEqual({ hookPort: 47901, maxHosts: 2 });
  });

  it("FB-94: with Claude not connected, its top-level keys are unknown and lifted nowhere", () => {
    const loaded = parseConfig(
      { configVersion: 2, providers: ["/abs/x.mjs"], hookPort: 1, swttch: { enabled: false } },
      0,
    );
    expect(loaded.config.providerOptions).toEqual({});
    expect(loaded.unknownKeys).toEqual(["hookPort", "swttch"]);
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

describe("updates config (FB-64)", () => {
  it("defaults to automatic checks of the latest GitHub release", () => {
    const { config, unknownKeys } = parseConfig({}, 0);
    expect(config.updates).toEqual({ auto: true, autoInstall: false, source: UPDATE_SOURCE });
    expect(UPDATE_SOURCE).toMatch(/^https:\/\/github\.com\/.+\/releases\/latest\/download$/);
    expect(unknownKeys).toEqual([]);
  });

  it("takes a source and a switch, and names an unknown nested key", () => {
    const loaded = parseConfig({ updates: { auto: false, source: "/tmp/releases", x: 1 } }, 0);
    expect(loaded.config.updates).toEqual({
      auto: false,
      autoInstall: false,
      source: "/tmp/releases",
    });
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
