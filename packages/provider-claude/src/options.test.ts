/**
 * FB-94 A2: a setting must never be silently ignored. Every key of Claude's options, written in
 * each form `config.json` allows, against the values the core's parser gave before the keys moved
 * here (the table was run against that parser first).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigError, optionKeyPath, parseConfig } from "@agent-hub/core/internal/config";
import { describe, expect, it } from "vitest";
import pkg from "../package.json" with { type: "json" };
import {
  ClaudeOptionsError,
  ClaudeOptionsFile,
  defaultClaudeBin,
  parseClaudeOptions,
} from "./options.ts";

const CLAUDE = "@agent-hub/provider-claude";
const OFFSET = 10;

/**
 * What the hub runs with: the core's parse, then the plugin's parse of what it is handed. Before
 * the move this was `parseConfig(raw, OFFSET).config`.
 */
function effective(raw: Record<string, unknown>): Record<string, unknown> {
  const loaded = parseConfig(raw, OFFSET);
  const handed = loaded.config.providerOptions.claude ?? {};
  try {
    return { ...parseClaudeOptions(handed, OFFSET).options };
  } catch (error) {
    if (!(error instanceof ClaudeOptionsError)) throw error;
    // The path `main.ts` logs as `config_invalid`.
    throw new ConfigError(optionKeyPath(loaded.writtenOptions, "claude", error.key), error.message);
  }
}

function failingKey(raw: Record<string, unknown>): string | null {
  try {
    effective(raw);
    return null;
  } catch (error) {
    if (error instanceof ConfigError) return error.keyPath;
    throw error;
  }
}

interface Row {
  key: string;
  /** Effective value when nothing is written (`claudeBin` depends on the machine). */
  fallback: unknown;
  /** Two valid written values and what each becomes. */
  one: [written: unknown, value: unknown];
  two: [written: unknown, value: unknown];
  bad: unknown;
  /** Dotted path below the key that a bad value is reported at. */
  badAt?: string;
}

const ms = (key: string, fallback: number): Row => ({
  key,
  fallback,
  one: [1234, 1234],
  two: [4321, 4321],
  bad: 0,
});

const registry = join(homedir(), ".claude-code-gui/cli-registry");

const TABLE: Row[] = [
  {
    key: "hookPort",
    fallback: 47801 + OFFSET,
    one: [50001, 50001 + OFFSET],
    two: [0, 0],
    bad: "x",
  },
  {
    key: "claudeBin",
    fallback: undefined,
    one: ["/opt/a/claude", "/opt/a/claude"],
    two: ["~/b/claude", join(homedir(), "b/claude")],
    bad: "",
  },
  ms("pollBusyMs", 4000),
  ms("pollIdleMs", 15000),
  ms("pollDebounceMs", 300),
  ms("pollMinGapMs", 1000),
  ms("pollTimeoutMs", 4000),
  {
    key: "swttch",
    fallback: { enabled: true, holder: true, registryDir: registry },
    one: [{ enabled: false }, { enabled: false, holder: true, registryDir: registry }],
    two: [
      { holder: false, registryDir: "~/r" },
      { enabled: true, holder: false, registryDir: join(homedir(), "r") },
    ],
    bad: { enabled: "yes" },
    badAt: "enabled",
  },
  { key: "maxHosts", fallback: 12, one: [0, 0], two: [3, 3], bad: -1 },
  ms("launchTimeoutMs", 20000),
  ms("hostCommandTimeoutMs", 5000),
  { key: "allowBypassLaunch", fallback: false, one: [true, true], two: [false, false], bad: 1 },
  {
    key: "sessionHostEntry",
    fallback: undefined,
    one: ["/opt/host.js", "/opt/host.js"],
    two: ["~/host.js", join(homedir(), "host.js")],
    bad: "",
  },
  { key: "hostIdleStopMin", fallback: 60, one: [0, 0], two: [5, 5], bad: -1 },
  {
    key: "devMcpServers",
    fallback: undefined,
    one: [{ a: { command: "x" } }, { a: { command: "x" } }],
    two: [{}, {}],
    bad: [],
  },
  {
    key: "pluginAnswerFallback",
    fallback: true,
    one: [false, false],
    two: [true, true],
    bad: "on",
  },
  ms("attentionMatchWaitMs", 500),
  ms("attentionMaxHeld", 200),
  ms("reconcilePollTimeoutMs", 2000),
  ms("hookGraceMs", 1000),
  ms("endTombstoneMs", 10000),
  { key: "promptSuggestions", fallback: true, one: [false, false], two: [true, true], bad: "on" },
  {
    key: "peerMessageProjects",
    fallback: [],
    one: [["/w/a"], ["/w/a"]],
    two: [
      ["~/w", "/w/b"],
      [join(homedir(), "w"), "/w/b"],
    ],
    bad: ["rel/path"],
    badAt: "0",
  },
];

const v2 = (rest: Record<string, unknown>) => ({
  configVersion: 2,
  providers: [CLAUDE],
  ...rest,
});
const own = (key: string, value: unknown) => ({ providerOptions: { claude: { [key]: value } } });

describe("Claude's options through every form of config.json", () => {
  it("covers the 23 keys", () => {
    expect(new Set(TABLE.map((row) => row.key)).size).toBe(23);
  });

  describe.each(TABLE)("$key", ({ key, fallback, one, two, bad, badAt }) => {
    const got = (raw: Record<string, unknown>) => effective(raw)[key];
    const at = badAt ? `${key}.${badAt}` : key;

    it("has its default when nothing is written", () => {
      if (key === "claudeBin") {
        expect(got({})).toMatch(/claude(\.exe)?$/);
        expect(got(v2({}))).toBe(got({}));
      } else {
        expect(got({})).toEqual(fallback);
        expect(got(v2({}))).toEqual(fallback);
      }
    });

    it("legacy top level", () => {
      expect(got({ [key]: one[0] })).toEqual(one[1]);
    });

    it("version 2 top level", () => {
      expect(got(v2({ [key]: one[0] }))).toEqual(one[1]);
    });

    it("providerOptions", () => {
      expect(got(v2(own(key, one[0])))).toEqual(one[1]);
      expect(got(v2(own(key, two[0])))).toEqual(two[1]);
    });

    it("both: providerOptions wins", () => {
      expect(got(v2({ [key]: one[0], ...own(key, two[0]) }))).toEqual(two[1]);
    });

    it("a bad value is reported where the user wrote it", () => {
      expect(failingKey({ [key]: bad })).toBe(at);
      expect(failingKey(v2({ [key]: bad }))).toBe(at);
      expect(failingKey(v2(own(key, bad)))).toBe(`providerOptions.claude.${at}`);
      expect(failingKey(v2({ [key]: one[0], ...own(key, bad) }))).toBe(
        `providerOptions.claude.${at}`,
      );
    });
  });

  // Two changes on purpose against the recorded values, both of settings the old parser read
  // past: `providerOptions` without `configVersion: 2` (the gateway already used it for its
  // timeouts), and the key path of a port the offset takes past 65535.
  it("without configVersion 2, providerOptions wins too", () => {
    expect(effective(own("pollBusyMs", 1234)).pollBusyMs).toBe(1234);
    expect(effective({ pollBusyMs: 7, ...own("pollBusyMs", 1234) }).pollBusyMs).toBe(1234);
  });

  it("a port that the offset takes past 65535 is refused at its key", () => {
    expect(failingKey({ hookPort: 65530 })).toBe("hookPort");
    expect(failingKey(v2(own("hookPort", 65530)))).toBe("providerOptions.claude.hookPort");
  });

  it("the package names exactly the schema's keys, and the core keeps none of them", () => {
    const keys = Object.keys(ClaudeOptionsFile.shape).sort();
    expect([...pkg.agentHub.legacyConfigKeys].sort()).toEqual(keys);
    const { config, unknownKeys } = parseConfig(
      Object.fromEntries(TABLE.map((row) => [row.key, row.one[0]])),
      OFFSET,
    );
    expect(keys.filter((key) => key in config)).toEqual([]);
    expect(unknownKeys).toEqual([]);
  });

  it("names an unknown key inside swttch", () => {
    expect(parseClaudeOptions({ swttch: { extra: true } }, 0).unknownKeys).toEqual([
      "swttch.extra",
    ]);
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
