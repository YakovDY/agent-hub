import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSubagentFiles, META_MAX_BYTES, parseSubagentMeta } from "./subagent-files.ts";

const SESSION = "5b0f6f6e-0000-4000-8000-000000000001";
const FIXTURE = new URL(
  "../../../core/fixtures/claude-2.1.334/subagent-meta.json",
  import.meta.url,
);

describe("SubagentFiles (Claude Code 2.1.334 layout)", () => {
  let dir: string;
  let transcriptPath: string;
  let folder: string;
  const files = createSubagentFiles();
  const ref = (agentId: string) => ({ transcriptPath, sessionId: SESSION, agentId });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "ah-subfiles-"));
    transcriptPath = join(dir, `${SESSION}.jsonl`);
    folder = join(dir, SESSION, "subagents");
    mkdirSync(folder, { recursive: true });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("finds meta.json next to the session transcript", () => {
    expect(files.metaPath(ref("a1"))).toBe(join(folder, "agent-a1.meta.json"));
  });

  it("reads the recorded foreground, background and finished meta.json", () => {
    const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
      files: Array<Record<string, unknown>>;
    };
    const [foreground, background, finished] = fixture.files;
    writeFileSync(join(folder, "agent-fg.meta.json"), JSON.stringify(foreground));
    writeFileSync(join(folder, "agent-bg.meta.json"), JSON.stringify(background));
    writeFileSync(join(folder, "agent-done.meta.json"), JSON.stringify(finished));
    expect(files.readMeta(ref("fg"))).toMatchObject({
      toolUseId: "toolu_redacted",
      requestShape: "foreground",
      finished: false,
    });
    expect(files.readMeta(ref("bg"))).toMatchObject({
      requestShape: "background",
      finished: false,
    });
    expect(files.readMeta(ref("done"))).toMatchObject({ finished: true });
    expect(files.readMeta(ref("fg"))?.keys).toEqual(
      expect.arrayContaining(["toolUseId", "requestShape", "agentType"]),
    );
  });

  it("keeps no value but the three it needs: the description never leaves the adapter", () => {
    writeFileSync(
      join(folder, "agent-x.meta.json"),
      JSON.stringify({
        description: "SECRET TASK",
        toolUseId: "toolu_1",
        requestShape: "foreground",
      }),
    );
    const meta = files.readMeta(ref("x"));
    expect(JSON.stringify(meta)).not.toContain("SECRET");
    expect(meta).toEqual({
      toolUseId: "toolu_1",
      requestShape: "foreground",
      finished: false,
      keys: ["description", "toolUseId", "requestShape"],
    });
  });

  it("is null for a missing, invalid, non-object or oversized file", () => {
    expect(files.readMeta(ref("missing"))).toBeNull();
    writeFileSync(join(folder, "agent-bad.meta.json"), "{not json");
    expect(files.readMeta(ref("bad"))).toBeNull();
    writeFileSync(join(folder, "agent-arr.meta.json"), "[1]");
    expect(files.readMeta(ref("arr"))).toBeNull();
    writeFileSync(
      join(folder, "agent-big.meta.json"),
      JSON.stringify({ toolUseId: "t", pad: "x".repeat(META_MAX_BYTES) }),
    );
    expect(files.readMeta(ref("big"))).toBeNull();
  });

  it("takes a half-filled file as it is: other shapes and a missing toolUseId are null", () => {
    expect(parseSubagentMeta('{"requestShape":"sideways","toolUseId":7}')).toEqual({
      toolUseId: null,
      requestShape: null,
      finished: false,
      keys: ["requestShape", "toolUseId"],
    });
  });

  it("stats the trace without reading it", () => {
    expect(files.traceSize(ref("a1"))).toBeNull();
    writeFileSync(join(folder, "agent-a1.jsonl"), "x".repeat(123));
    expect(files.traceSize(ref("a1"))).toBe(123);
  });

  it("refuses ids that would leave the subagents folder", () => {
    expect(files.metaPath(ref("../../etc/passwd"))).toBeNull();
    expect(files.metaPath({ transcriptPath, sessionId: "../x", agentId: "a" })).toBeNull();
    expect(files.readMeta(ref("a/b"))).toBeNull();
    expect(files.traceSize(ref(""))).toBeNull();
  });
});
