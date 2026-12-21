/** FB-95: folder trust from the profile's `.claude.json` and Claude Code's own transcripts. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { folderTrustOf } from "./folder-trust.ts";
import { projectFolderName } from "./transcript/stitch.ts";

describe("folderTrustOf", () => {
  let profile: string;
  const env = () => ({ CLAUDE_CONFIG_DIR: profile });
  const record = (projects: unknown) =>
    writeFileSync(join(profile, ".claude.json"), JSON.stringify({ projects }));
  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), "ah-trust-"));
  });
  afterEach(() => rmSync(profile, { recursive: true, force: true }));

  it("asks when the profile is empty, the file is missing, unreadable or has no record", () => {
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    writeFileSync(join(profile, ".claude.json"), "{not json");
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    record({ "/w/a": { hasTrustDialogAccepted: false }, "/w/b": { hasTrustDialogAccepted: true } });
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    record(null);
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
  });

  it("trusts the root itself and any folder above it, never one below or beside it", () => {
    record({ "/w": { hasTrustDialogAccepted: true } });
    expect(folderTrustOf("/w", { env: env() })).toBe("trusted");
    expect(folderTrustOf("/w/a/sub", { env: env() })).toBe("trusted");
    expect(folderTrustOf("/other", { env: env() })).toBe("ask");
    record({ "/w/a/sub": { hasTrustDialogAccepted: true } });
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
  });

  it("compares Windows paths with either separator and ignores case", () => {
    record({ "C:\\Work": { hasTrustDialogAccepted: true } });
    expect(folderTrustOf("c:/work", { env: env(), platform: "win32" })).toBe("trusted");
    expect(folderTrustOf("c:/work", { env: env(), platform: "linux" })).toBe("ask");
  });

  it("trusts a root Claude Code already has a transcript of, and never writes the profile", () => {
    const folder = join(profile, "projects", projectFolderName("/w/a"));
    mkdirSync(folder, { recursive: true });
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    writeFileSync(join(folder, "s1.jsonl"), "{}\n");
    expect(folderTrustOf("/w/a", { env: env() })).toBe("trusted");
    expect(folderTrustOf("/w/b", { env: env() })).toBe("ask");
  });
});
