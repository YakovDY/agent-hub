import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { canonicalJson, settingsFingerprint, settingsPlan } from "../lib/fingerprint.mjs";

const repo = fileURLToPath(new URL("../../..", import.meta.url));
const built = existsSync(join(repo, "packages/provider-claude/dist/setup/settings-block.js"));

describe("canonicalJson", () => {
  it("sorts keys and keeps arrays in order", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
  });
});

describe.skipIf(!built)("settings fingerprint", () => {
  it("is a SHA-256, stable, and holds no path of this machine", async () => {
    const a = await settingsFingerprint(repo);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await settingsFingerprint(repo)).toBe(a);
    const text = JSON.stringify(await settingsPlan(repo));
    expect(text).not.toContain(process.env.HOME ?? "\0");
    expect(text).not.toContain(repo);
    expect(text).toContain("mcp__agent-hub__share_artifact");
  });
});
