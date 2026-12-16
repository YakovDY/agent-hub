/** FB-49 P6: the explicit provider config `agent-hub install` writes. */
import { describe, expect, it } from "vitest";
import { CLAUDE_PACKAGE, explicitProviderConfig } from "./config-defaults.ts";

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
