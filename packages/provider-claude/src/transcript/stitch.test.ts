/**
 * FB-52: a transcript whose reply was never written (full disk) leaves the next message with
 * a `parentUuid` that is not in the file. The reader runs the real Agent SDK against a temp
 * `CLAUDE_CONFIG_DIR` so the SDK's own chain walk and row filtering are what is stitched.
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSdkConversationReader, flatItems } from "./conversation.ts";
import { GAP_NOTICE_SUBTYPE, projectFolderName } from "./stitch.ts";

const SESSION = "5b0d5f5e-6c0a-4a54-9d5a-0f52a1c0fb52";
const DIR = "/sandbox-root/orphan";
const FIXTURE = new URL(
  "../../../core/fixtures/claude-2.1.341/conversation/orphan-parent.jsonl",
  import.meta.url,
);

let root = "";
let configDir = "";
let previousConfig: string | undefined;

function transcript(sessionId: string, text: string): void {
  const folder = join(root, projectFolderName(DIR));
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, `${sessionId}.jsonl`), text);
}

beforeAll(() => {
  configDir = mkdtempSync(join(tmpdir(), "fb52-"));
  root = join(configDir, "projects");
  previousConfig = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = configDir;
});

afterAll(() => {
  if (previousConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = previousConfig;
  rmSync(configDir, { recursive: true, force: true });
});

function idsOf(messages: Array<{ uuid: string }>): string[] {
  return messages.map((m) => m.uuid);
}

describe("orphan parent stitch (FB-52)", () => {
  it("returns the full history with a gap marker at the join", async () => {
    mkdirSync(join(root, projectFolderName(DIR)), { recursive: true });
    copyFileSync(FIXTURE, join(root, projectFolderName(DIR), `${SESSION}.jsonl`));
    const reader = createSdkConversationReader(undefined, { transcriptRoot: root });
    const mapped = await reader.read(SESSION, DIR);
    expect(idsOf(mapped)).toEqual(["u-1", "a-1", "u-2", "a-2", "u-3", "gap-u-4", "u-4", "a-4"]);
    const gap = flatItems(mapped).find((item) => item.itemId === "gap-u-4:0");
    expect(gap).toMatchObject({
      kind: "system_notice",
      notice: { subtype: GAP_NOTICE_SUBTYPE },
      at: "2026-12-11T12:13:00.000Z",
    });
    expect(flatItems(mapped).filter((i) => i.kind === "system_notice")).toHaveLength(1);
  });

  it("applies offset to the stitched list", async () => {
    const reader = createSdkConversationReader(undefined, { transcriptRoot: root });
    await reader.read(SESSION, DIR);
    const tail = await reader.read(SESSION, DIR, { offset: 5 });
    expect(idsOf(tail)).toEqual(["gap-u-4", "u-4", "a-4"]);
  });

  it("stitches again when the earlier part breaks as well", async () => {
    const rows = readFileSync(FIXTURE, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    // a second break: u-2 names a reply that was never written either
    const second = rows.map((row) =>
      row.uuid === "u-2" ? { ...row, parentUuid: "a-lost-1" } : row,
    );
    const id = "6c1e6f6f-7d1b-4b65-8e6b-1a63b2d1fc63";
    transcript(id, `${second.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const reader = createSdkConversationReader(undefined, { transcriptRoot: root });
    const mapped = await reader.read(id, DIR);
    expect(idsOf(mapped)).toEqual([
      "u-1",
      "a-1",
      "gap-u-2",
      "u-2",
      "a-2",
      "u-3",
      "gap-u-4",
      "u-4",
      "a-4",
    ]);
  });

  it("adds no marker to an intact chain", async () => {
    const rows = readFileSync(FIXTURE, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .map((row) => (row.uuid === "u-4" ? { ...row, parentUuid: "u-3" } : row));
    const id = "7d2f7a7a-8e2c-4c76-9f7c-2b74c3e2ad74";
    transcript(id, `${rows.map((r) => JSON.stringify(r)).join("\n")}\n`);
    const reader = createSdkConversationReader(undefined, { transcriptRoot: root });
    const mapped = await reader.read(id, DIR);
    expect(idsOf(mapped)).toEqual(["u-1", "a-1", "u-2", "a-2", "u-3", "u-4", "a-4"]);
    expect(flatItems(mapped).some((i) => i.kind === "system_notice")).toBe(false);
    expect(idsOf(await reader.read(id, DIR, { offset: 5 }))).toEqual(["u-4", "a-4"]);
  });

  it("returns the SDK's answer when the transcript file cannot be found", async () => {
    const reader = createSdkConversationReader(undefined, {
      transcriptRoot: join(configDir, "nowhere"),
    });
    const mapped = await reader.read(SESSION, DIR);
    // the SDK still finds the real file through CLAUDE_CONFIG_DIR: only the later segment
    expect(idsOf(mapped)).toEqual(["u-4", "a-4"]);
  });
});
