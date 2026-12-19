/**
 * The Claude plugin's manifest and package metadata (FB-49 P4): what the runtime validates at
 * `hello`, the first-party flags the resolver honours, and the refusal to connect without the
 * core's services.
 */
import { readFileSync } from "node:fs";
import { Manifest, ProviderPackageMeta } from "@agent-hub/contract/provider/v2";
import { CLAUDE_LEGACY_KEYS } from "@agent-hub/core/internal/config-defaults";
import { describe, expect, it } from "vitest";
import { PERMISSIONS_OPTION } from "./control-ops.ts";
import plugin, { manifest } from "./plugin.ts";

describe("provider-claude plugin", () => {
  it("declares a valid v2 manifest with the project markers", () => {
    expect(Manifest.parse(manifest)).toMatchObject({
      id: "claude",
      api: 2,
      projectMarkers: [".claude", "CLAUDE.md", "CLAUDE.local.md", ".mcp.json"],
    });
    expect(manifest.capabilities).toMatchObject({ sessions: true, launch: true, attention: {} });
    expect(manifest.capabilities.context).toEqual({ categories: true });
  });

  it("has a text for every code its launch option and notice name (AD-114)", () => {
    const option = PERMISSIONS_OPTION;
    const codes = [
      option.labelCode,
      `${option.labelCode}.default`,
      `${option.labelCode}.default.help`,
      ...option.choices.flatMap((c) => [c.labelCode, ...(c.helpCode ? [c.helpCode] : [])]),
      "poll_failing",
      "poll_failing.body",
      "no-hooks",
      "no-hooks.body",
    ];
    expect(codes.filter((code) => !Object.hasOwn(manifest.texts, code))).toEqual([]);
  });

  it("carries the first-party flags and the legacy config keys in package.json", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      agentHub: unknown;
    };
    const meta = ProviderPackageMeta.parse(pkg.agentHub);
    expect(meta).toMatchObject({ firstParty: true, required: true, unprefixedIds: true });
    // The core's lift (`config-defaults.ts`) and the package's own list must not drift apart.
    expect(meta.legacyConfigKeys).toEqual([...CLAUDE_LEGACY_KEYS]);
    expect(meta.legacyConfigKeys).toEqual(
      expect.arrayContaining(["hookPort", "claudeBin", "swttch"]),
    );
  });

  it("is an api 2 module and refuses to connect without the core's services", () => {
    expect(plugin.api).toBe(2);
    const channel = { send() {}, onMessage() {} };
    expect(() => plugin.connect(channel)).toThrow(/first-party/);
    expect(() => plugin.connect(channel, { nothing: true })).toThrow(/first-party/);
  });
});
