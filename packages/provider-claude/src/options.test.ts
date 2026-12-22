/**
 * FB-94 A2: a setting must never be silently ignored. Every key of Claude's options, written in
 * each form `config.json` allows, against the values the core's parser gave before the keys moved
 * here (the table was run against that parser first).
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { ConfigError, parseConfig } from "@agent-hub/core/internal/config";
import { describe, expect, it } from "vitest";

const CLAUDE = "@agent-hub/provider-claude";
const OFFSET = 10;

function effective(raw: Record<string, unknown>): Record<string, unknown> {
  return parseConfig(raw, OFFSET).config as unknown as Record<string, unknown>;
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
];

const v2 = (rest: Record<string, unknown>) => ({
  configVersion: 2,
  providers: [CLAUDE],
  ...rest,
});
const own = (key: string, value: unknown) => ({ providerOptions: { claude: { [key]: value } } });

describe("Claude's options through every form of config.json", () => {
  it("covers the 21 keys", () => {
    expect(new Set(TABLE.map((row) => row.key)).size).toBe(21);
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

  it("without configVersion 2, providerOptions did not reach these keys", () => {
    expect(effective(own("pollBusyMs", 1234)).pollBusyMs).toBe(4000);
    expect(effective({ pollBusyMs: 7, ...own("pollBusyMs", 1234) }).pollBusyMs).toBe(7);
  });

  it("a port that the offset takes past 65535 is refused at its key", () => {
    expect(failingKey({ hookPort: 65530 })).toBe("hookPort");
    expect(failingKey(v2(own("hookPort", 65530)))).toBe("hookPort");
  });
});
