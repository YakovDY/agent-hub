/** FB-49 P6: the explicit provider config `agent-hub install` writes. */
import { describe, expect, it } from "vitest";
import { parseConfig } from "./config.ts";
import { explicitProviderConfig, readDefaultProviders } from "./config-defaults.ts";

const CLAUDE_PACKAGE = "@agent-hub/provider-claude";

describe("explicitProviderConfig", () => {
  it("makes an empty config explicit", () => {
    expect(explicitProviderConfig({})).toEqual({
      config: { configVersion: 2, providers: [CLAUDE_PACKAGE] },
      changed: true,
    });
  });

  it("keeps the other keys and the listed providers, Claude first, no duplicate", () => {
    const { config } = explicitProviderConfig({
      claudeBin: "/x/claude",
      apiPort: 1,
      providers: ["./mine.ts", CLAUDE_PACKAGE],
    });
    expect(config).toEqual({
      claudeBin: "/x/claude",
      apiPort: 1,
      configVersion: 2,
      providers: [CLAUDE_PACKAGE, "./mine.ts"],
      providerOptions: { claude: { claudeBin: "/x/claude" } },
    });
  });

  it("leaves an invalid providers list alone", () => {
    const raw = { providers: [1] };
    expect(explicitProviderConfig(raw).changed).toBe(false);
  });

  it("leaves a version 2 config alone", () => {
    const raw = { configVersion: 2, providers: ["./only.ts"] };
    expect(explicitProviderConfig(raw)).toEqual({ config: raw, changed: false });
  });
});

describe("default providers as data (FB-94)", () => {
  it("reads them and their metadata from the core's package.json", () => {
    expect(readDefaultProviders()).toEqual([
      expect.objectContaining({ specifier: CLAUDE_PACKAGE, id: "claude" }),
    ]);
    expect(readDefaultProviders()[0]?.legacyConfigKeys).toContain("claudeBin");
  });

  it("connects and lifts nothing when there is none", () => {
    expect(explicitProviderConfig({ claudeBin: "/x" }, [])).toEqual({
      config: { claudeBin: "/x", configVersion: 2, providers: [] },
      changed: true,
    });
    const { config } = parseConfig({ claudeBin: "/x" }, 0, []);
    expect(config.providers).toEqual([]);
    expect(config.providerOptions).toEqual({});
  });
});
