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

  it("trusts a root Claude Code has a transcript of, by the cwd in its first rows, and never writes the profile", () => {
    const folder = join(profile, "projects", projectFolderName("/w/a"));
    mkdirSync(folder, { recursive: true });
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    writeFileSync(
      join(folder, "s1.jsonl"),
      `{"type":"summary"}\n${JSON.stringify({ type: "user", cwd: "/w/a" })}\n`,
    );
    expect(folderTrustOf("/w/a", { env: env() })).toBe("trusted");
    expect(folderTrustOf("/w/b", { env: env() })).toBe("ask");
  });

  it("a transcript of another folder with the same encoded name does not count (the encoding is lossy)", () => {
    expect(projectFolderName("/w/client-site")).toBe(projectFolderName("/w/client/site"));
    const folder = join(profile, "projects", projectFolderName("/w/client-site"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, "s1.jsonl"),
      `${JSON.stringify({ type: "user", cwd: "/w/client/site" })}\n`,
    );
    expect(folderTrustOf("/w/client-site", { env: env() })).toBe("ask");
    expect(folderTrustOf("/w/client/site", { env: env() })).toBe("trusted");
    // A session started in a folder below the root counts for the root.
    writeFileSync(join(folder, "s2.jsonl"), `${JSON.stringify({ cwd: "/w/client-site/sub" })}\n`);
    expect(folderTrustOf("/w/client-site", { env: env() })).toBe("trusted");
  });

  it("looks only at the head of the newest few files and survives cut rows", () => {
    const folder = join(profile, "projects", projectFolderName("/w/a"));
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "s1.jsonl"), `{"cwd": "/w/a"\n`); // cut
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask");
    writeFileSync(
      join(folder, "s2.jsonl"),
      `${"x".repeat(20_000)}\n${JSON.stringify({ cwd: "/w/a" })}\n`,
    );
    expect(folderTrustOf("/w/a", { env: env() })).toBe("ask"); // the row is past the head
  });
});
