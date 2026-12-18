/**
 * The plugin's change source for live conversations (FB-49 P5): the transcript file watcher, the
 * path validation, and the nudges of a watched session. Fake timers and a fake watcher; the
 * file test uses a real temp directory.
 */
import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, normalize, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConversationWatcher,
  validTranscriptPath,
  watchTranscriptFile,
} from "./conversation-watch.ts";

const ROOT = "/claude/projects";

describe("transcript file watcher", () => {
  it("triggers on append and on rename, then closes on rename", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ah-watch-"));
    const file = join(dir, "s1.jsonl");
    writeFileSync(file, "a\n");
    let changes = 0;
    const handle = watchTranscriptFile(file, () => {
      changes += 1;
    });
    const until = async (check: () => boolean) => {
      const deadline = Date.now() + 3000;
      while (!check() && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    try {
      await new Promise((resolve) => setTimeout(resolve, 50));
      appendFileSync(file, "b\n");
      await until(() => changes > 0);
      expect(changes).toBeGreaterThan(0);
      expect(handle.closed).toBe(false);
      const before = changes;
      renameSync(file, join(dir, "moved.jsonl"));
      await until(() => handle.closed);
      expect(handle.closed).toBe(true);
      expect(changes).toBeGreaterThan(before);
    } finally {
      handle.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

it("ignores transcript paths that are not the session's file under the root", () => {
  expect(validTranscriptPath(`${ROOT}/p/s1.jsonl`, "s1", ROOT)).toBe(`${ROOT}/p/s1.jsonl`);
  expect(validTranscriptPath(`${ROOT}/p/s2.jsonl`, "s1", ROOT)).toBeNull();
  expect(validTranscriptPath("/etc/s1.jsonl", "s1", ROOT)).toBeNull();
  expect(validTranscriptPath(`${ROOT}/../x/s1.jsonl`, "s1", ROOT)).toBeNull();
  expect(validTranscriptPath("p/s1.jsonl", "s1", ROOT)).toBeNull();
  expect(validTranscriptPath(null, "s1", ROOT)).toBeNull();
});

describe("conversation watcher", () => {
  interface Armed {
    path: string;
    fire: () => void;
    closed: boolean;
  }
  let emitted: string[];
  let armed: Armed[];
  let watcher: ConversationWatcher;
  const path = `${ROOT}/-p/s1.jsonl`;

  beforeEach(() => {
    vi.useFakeTimers();
    emitted = [];
    armed = [];
    watcher = new ConversationWatcher({
      emit: (sessionId) => emitted.push(sessionId),
      transcriptRoot: ROOT,
      watchFile: (file, onChange) => {
        const entry: Armed = { path: file, fire: onChange, closed: false };
        armed.push(entry);
        return {
          get closed() {
            return entry.closed;
          },
          close() {
            entry.closed = true;
          },
        };
      },
    });
  });
  afterEach(() => {
    watcher.stop();
    vi.useRealTimers();
  });

  it("emits nothing for a session nobody watches, and remembers its path", () => {
    watcher.notify("s1", path);
    expect(emitted).toEqual([]);
    expect(armed).toEqual([]);
    watcher.watch("s1", true);
    expect(armed.map((a) => a.path)).toEqual([path]);
    expect(watcher.isWatching("s1")).toBe(true);
  });

  it("nudges on a hook, a file change, and a quiet poll; stops when unwatched", async () => {
    watcher.watch("s1", true);
    watcher.notify("s1", path);
    expect(emitted).toEqual(["s1"]);
    armed[0]?.fire();
    expect(emitted).toEqual(["s1", "s1"]);
    // The first tick after a nudge stays quiet, the next quiet one nudges.
    await vi.advanceTimersByTimeAsync(5000);
    expect(emitted).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(emitted).toHaveLength(3);
    watcher.watch("s1", false);
    expect(armed[0]?.closed).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(emitted).toHaveLength(3);
    expect(watcher.watchedSessions()).toEqual([]);
  });

  it("re-arms a watcher closed by a rename on the next hook, not twice while open", () => {
    watcher.watch("s1", true);
    watcher.notify("s1", path);
    watcher.notify("s1", path);
    expect(armed).toHaveLength(1);
    const first = armed[0];
    if (first) first.closed = true;
    watcher.notify("s1", path);
    expect(armed).toHaveLength(2);
    expect(armed[1]?.closed).toBe(false);
  });
});

it("FB-82 X6: on win32 a transcript path is under the root case-insensitively with either separator", () => {
  const root = "C:\\Users\\Me\\.claude\\projects";
  const file = "c:\\users\\me\\.claude\\projects\\p\\s1.jsonl";
  expect(validTranscriptPath(file, "s1", root, "win32")).toBe(file);
  expect(validTranscriptPath(file, "s1", "C:\\\\Other", "win32")).toBeNull();
  expect(validTranscriptPath(file, "s2", root, "win32")).toBeNull();
  expect(validTranscriptPath(file, "s1", root, "darwin")).toBeNull();
  expect(validTranscriptPath("/x/p/s1.jsonl", "s1", "/x", "linux")).toBe("/x/p/s1.jsonl");
});

it("X6: validTranscriptPath on macOS equals the old rule over a generated set", () => {
  const old = (path: string, id: string, root: string): string | null => {
    if (!isAbsolute(path) || normalize(path) !== path) return null;
    if (basename(path) !== `${id}.jsonl`) return null;
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    return path.startsWith(prefix) ? path : null;
  };
  const roots = ["/r", "/r/", "/R", "/r b", "/Users/\u00fc"];
  const dirs = [
    "/r/p",
    "/r//p",
    "/r/../x",
    "/R/p",
    "/r b/p",
    "/Users/\u00fc/p",
    "/Users/u\u0308/p",
    "/rp",
    "r/p",
    "C:\\r\\p",
    "/r/p/",
  ];
  for (const dir of dirs) {
    for (const r of roots) {
      const path = `${dir}/s1.jsonl`;
      expect(validTranscriptPath(path, "s1", r, "darwin"), path).toBe(old(path, "s1", r));
    }
  }
});
