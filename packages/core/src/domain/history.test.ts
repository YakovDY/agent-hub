import { SessionHistoryItem } from "@agent-hub/contract";
import { type HistoryEntry, toHistoryEntry } from "@agent-hub/provider-claude/transcript/index";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeHistory } from "../../test/support/history-sources.ts";
import { FakeTranscriptReader, loadListSessionsFixture } from "../../test/support/transcript.ts";
import { createLogger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import {
  BadCursor,
  decodeCursor,
  encodeCursor,
  HISTORY_CACHE_MS,
  HistoryUnavailable,
  ProjectHistory,
} from "./history.ts";

const DAY = 24 * 3_600_000;
const SANDBOX = "/tmp/ah-sandbox";
const ROOT = `${SANDBOX}/e2e/record`;
const SUB = `${ROOT}/sub`;

const fixture = loadListSessionsFixture(SANDBOX);
const fixtureEntries = new Map(
  fixture.dirs.map((d) => [
    d.dir,
    d.sessions.flatMap((info) => {
      const entry = toHistoryEntry(info);
      return entry ? [entry] : [];
    }),
  ]),
);
const rootEntries = fixtureEntries.get(ROOT) ?? [];
const subEntries = fixtureEntries.get(SUB) ?? [];
const NOW = Math.max(...[...rootEntries, ...subEntries].map((e) => e.lastModified)) + 60_000;

function entry(sessionId: string, lastModified: number, extra: Partial<HistoryEntry> = {}) {
  const title = extra.title === undefined ? `T ${sessionId}` : extra.title;
  return {
    sessionId,
    title,
    customTitle: title,
    summary: null,
    lastModified,
    createdAt: lastModified - 1000,
    gitBranch: "main",
    cwd: ROOT,
    ...extra,
  };
}

function record(sessionId: string, extra: Partial<SessionRecord> = {}): SessionRecord {
  return {
    sessionId,
    projectId: "prj_A",
    cwd: ROOT,
    relativeCwd: "",
    title: "hub title",
    hubTitle: null,
    origin: "plugin",
    kind: "interactive",
    state: "asleep",
    stateSince: NOW - DAY,
    waitingFor: null,
    activityKind: "sleeping",
    activitySince: NOW - DAY,
    currentTool: null,
    live: false,
    pid: null,
    backgroundId: null,
    provider: "claude",
    backgroundState: null,
    holder: "none",
    endReason: null,
    removedAt: null,
    firstSeenAt: NOW - 2 * DAY,
    startedAt: null,
    lastActivityAt: NOW - DAY,
    lastHookAt: null,
    alert: null,
    alertAt: null,
    lastTurnEndAt: null,
    seenTurnEndAt: null,
    prompted: true,
    warning: null,
    updatedAt: NOW - DAY,
    ...extra,
  };
}

interface Harness {
  history: ProjectHistory;
  reader: FakeTranscriptReader;
  records: Map<string, SessionRecord>;
  memory: Map<string, string>;
  cwds: string[];
  health: boolean[];
  logLines: string[];
  clock: { now: number };
  read(options?: {
    limit?: number;
    cursor?: string | null;
    now?: number;
  }): ReturnType<ProjectHistory["read"]>;
}

function setup(): Harness {
  const reader = new FakeTranscriptReader();
  const records = new Map<string, SessionRecord>();
  const memory = new Map<string, string>();
  const cwds: string[] = [];
  const health: boolean[] = [];
  const logLines: string[] = [];
  const clock = { now: NOW };
  const history = new ProjectHistory({
    defaultProvider: "claude",
    plugins: claudeHistory(reader, {
      onHistory: (ok) => health.push(ok),
      heldTitle: (sessionId) => memory.get(sessionId) ?? null,
    }),
    project: (projectId) => (projectId === "prj_A" ? { projectId, rootPath: ROOT } : null),
    knownCwds: () => cwds,
    session: (sessionId) => records.get(sessionId),
    historyMs: 90 * DAY,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logLines.push(l) }),
    clock: () => clock.now,
  });
  return {
    history,
    reader,
    records,
    memory,
    cwds,
    health,
    logLines,
    clock,
    read: (options = {}) =>
      history.read("prj_A", {
        limit: options.limit ?? 50,
        cursor: options.cursor ?? null,
        now: options.now ?? NOW,
      }),
  };
}

async function page(h: Harness, options?: Parameters<Harness["read"]>[0]) {
  const result = await h.read(options);
  if (result === "project_not_found") throw new Error("not found");
  for (const item of result.items) SessionHistoryItem.parse(item);
  return result;
}

describe("project history", () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it("title order: customTitle, then hub memory title, then summary (FB-5)", async () => {
    h.reader.set(ROOT, [
      entry("a", NOW - 1000, { customTitle: "Mine", summary: "S", title: "Mine" }),
      entry("b", NOW - 2000, { customTitle: null, summary: "S", title: "S" }),
      entry("c", NOW - 3000, { customTitle: null, summary: null, title: null }),
    ]);
    h.memory.set("a", "H");
    h.memory.set("b", "H");
    const result = await page(h);
    const titles = Object.fromEntries(result.items.map((i) => [i.sessionId, i.title]));
    expect(titles).toEqual({ a: "Mine", b: "H", c: null });
  });

  it("FB-101: locate hands back the title the list shows, by the same order", async () => {
    const project = { projectId: "prj_A", rootPath: ROOT };
    h.reader.set(ROOT, [
      entry("a", NOW - 1000, { customTitle: "Claude", title: "Claude" }),
      entry("b", NOW - 2000, { customTitle: null, summary: "S", title: "S" }),
      entry("c", NOW - 3000, { customTitle: null, summary: null, title: null }),
    ]);
    h.records.set("a", record("a", { hubTitle: "Mine" }));
    h.memory.set("b", "H");
    expect((await h.history.locate("a", [project]))?.title).toBe("Mine");
    expect((await h.history.locate("b", [project]))?.title).toBe("H");
    expect((await h.history.locate("c", [project]))?.title).toBeNull();
  });

  it("the hub title (FB-57) tops every other history title", async () => {
    h.reader.set(ROOT, [entry("a", NOW - 1000, { customTitle: "Claude", title: "Claude" })]);
    h.records.set("a", record("a", { hubTitle: "Mine" }));
    h.memory.set("a", "H");
    const result = await page(h);
    expect(result.items.map((i) => i.title)).toEqual(["Mine"]);
  });

  it("reads the root and every known subfolder (fixture), merged; outside cwds are not read", async () => {
    expect(rootEntries.length).toBeGreaterThan(0);
    expect(subEntries.length).toBeGreaterThan(0);
    h.reader.set(ROOT, rootEntries);
    h.reader.set(SUB, subEntries);
    h.cwds.push(ROOT, SUB, "/elsewhere/project", `${ROOT}-sibling`);
    const result = await page(h);
    expect(h.reader.calls).toEqual([ROOT, SUB]);
    for (const dir of h.reader.calls) expect(dir.length).toBeGreaterThan(0);
    const ids = result.items.map((i) => i.sessionId).sort();
    expect(ids).toEqual([...rootEntries, ...subEntries].map((e) => e.sessionId).sort());
    const sub = result.items.find((i) => i.sessionId === subEntries[0]?.sessionId);
    // Unknown to the hub: asleep, not removed, no origin; relativeCwd from its own cwd.
    expect(sub).toMatchObject({
      projectId: "prj_A",
      relativeCwd: "sub",
      state: "asleep",
      removed: false,
      origin: null,
      title: subEntries[0]?.title,
      gitBranch: subEntries[0]?.gitBranch,
    });
    expect(result.nextCursor).toBeNull();
    expect(h.health).toEqual([true]);
    expect(h.logLines.some((l) => l.includes('"history_read"') && l.includes('"dirs":2'))).toBe(
      true,
    );
  });

  it("merges a session listed under two dirs: the latest lastModified wins", async () => {
    h.cwds.push(SUB);
    h.reader.set(ROOT, [entry("s1", NOW - 5000, { title: "old" })]);
    h.reader.set(SUB, [entry("s1", NOW - 1000, { title: "new", cwd: SUB })]);
    const result = await page(h);
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({ title: "new", relativeCwd: "sub" });
  });

  it("leaves out a git worktree session whose cwd is outside the root", async () => {
    h.reader.set(ROOT, [
      entry("inside", NOW - 2000),
      entry("worktree", NOW - 1000, { cwd: "/elsewhere/proj-a-worktree" }),
    ]);
    const result = await page(h);
    expect(result.items.map((i) => i.sessionId)).toEqual(["inside"]);
  });

  it("joins the hub index: live dropped; state, removed, origin and the later activity", async () => {
    h.reader.set(ROOT, [
      entry("live", NOW - 1000),
      entry("removed-live", NOW - 1000),
      entry("ended", NOW - 2 * DAY),
      entry("removed", NOW - 3 * DAY),
      entry("aged", NOW - 60 * DAY),
      entry("other-project", NOW - 1000),
    ]);
    h.records.set("live", record("live", { live: true, state: "idle" }));
    h.records.set("removed-live", record("removed-live", { live: true, removedAt: NOW }));
    h.records.set(
      "ended",
      record("ended", { state: "ended", lastActivityAt: NOW - DAY, origin: "cli" }),
    );
    h.records.set(
      "removed",
      record("removed", { removedAt: NOW - DAY, relativeCwd: "deep/dir", lastActivityAt: 0 }),
    );
    h.records.set("aged", record("aged", { lastActivityAt: NOW - 50 * DAY }));
    h.records.set("other-project", record("other-project", { projectId: "prj_B" }));
    const result = await page(h);
    // A removed live session is listed with `live` (FB-90); an unremoved live one is not.
    expect(result.items.map((i) => i.sessionId)).toEqual([
      "removed-live",
      "ended",
      "removed",
      "aged",
    ]);
    expect(result.items[0]).toMatchObject({ removed: true, live: true });
    expect(result.items[1]?.live).toBeUndefined();
    expect(result.items[1]).toMatchObject({
      state: "ended",
      removed: false,
      origin: "cli",
      // max(SDK lastModified, hub lastActivityAt)
      lastActivityAt: new Date(NOW - DAY).toISOString(),
      title: "T ended",
    });
    expect(result.items[2]).toMatchObject({
      state: "asleep",
      removed: true,
      origin: "plugin",
      relativeCwd: "deep/dir",
      lastActivityAt: new Date(NOW - 3 * DAY).toISOString(),
    });
    expect(result.items[3]?.lastActivityAt).toBe(new Date(NOW - 50 * DAY).toISOString());
  });

  it("cuts items whose merged lastActivityAt is older than historyDays", async () => {
    h.reader.set(ROOT, [
      entry("old", NOW - 91 * DAY),
      entry("old-but-hub-recent", NOW - 120 * DAY),
      entry("edge", NOW - 90 * DAY),
    ]);
    h.records.set(
      "old-but-hub-recent",
      record("old-but-hub-recent", { lastActivityAt: NOW - DAY }),
    );
    const result = await page(h);
    expect(result.items.map((i) => i.sessionId)).toEqual(["old-but-hub-recent", "edge"]);
  });

  it("orders newest first, then by sessionId, and pages by cursor without gaps or repeats", async () => {
    const entries = [
      entry("b", NOW - 1000),
      entry("a", NOW - 1000),
      entry("c", NOW - 2000),
      entry("d", NOW - 3000),
      entry("e", NOW - 3000),
    ];
    h.reader.set(ROOT, entries);
    const first = await page(h, { limit: 2 });
    expect(first.items.map((i) => i.sessionId)).toEqual(["a", "b"]);
    expect(first.nextCursor).not.toBeNull();
    const second = await page(h, { limit: 2, cursor: first.nextCursor });
    expect(second.items.map((i) => i.sessionId)).toEqual(["c", "d"]);
    const third = await page(h, { limit: 2, cursor: second.nextCursor });
    expect(third.items.map((i) => i.sessionId)).toEqual(["e"]);
    expect(third.nextCursor).toBeNull();
    const exact = await page(h, { limit: 5 });
    expect(exact.nextCursor).toBeNull();
    // A cursor past the end gives an empty last page.
    const past = await page(h, { cursor: encodeCursor({ t: 0, id: "z" }) });
    expect(past).toEqual({ items: [], nextCursor: null });
  });

  it("rejects malformed cursors", async () => {
    for (const bad of ["!!", "bm90IGpzb24", encodeCursor({ t: 1, id: "" }).slice(0, -2), "e30"]) {
      await expect(h.read({ cursor: bad })).rejects.toBeInstanceOf(BadCursor);
    }
    expect(decodeCursor(encodeCursor({ t: 5, id: "x" }))).toEqual({ t: 5, id: "x" });
    expect(h.reader.calls).toEqual([]);
  });

  it("answers project_not_found without reading", async () => {
    const result = await h.history.read("prj_nope", { limit: 50, cursor: null, now: NOW });
    expect(result).toBe("project_not_found");
    // The project is looked up before the cursor is decoded.
    expect(await h.history.read("prj_nope", { limit: 50, cursor: "!!", now: NOW })).toBe(
      "project_not_found",
    );
    expect(h.reader.calls).toEqual([]);
  });

  it("caches the SDK merge 30 s per project; the hub join runs per request", async () => {
    h.reader.set(ROOT, [entry("s1", NOW - 1000)]);
    expect((await page(h)).items).toHaveLength(1);
    // A session going live shows at once, without a new read.
    h.records.set("s1", record("s1", { live: true }));
    expect((await page(h)).items).toHaveLength(0);
    expect(h.reader.calls).toHaveLength(1);
    h.clock.now += HISTORY_CACHE_MS - 1;
    await page(h);
    expect(h.reader.calls).toHaveLength(1);
    h.clock.now += 1;
    await page(h);
    expect(h.reader.calls).toHaveLength(2);
  });

  it("shares a read in flight", async () => {
    h.reader.set(ROOT, [entry("s1", NOW - 1000)]);
    const [a, b] = await Promise.all([h.read(), h.read()]);
    expect(a).toEqual(b);
    expect(h.reader.calls).toHaveLength(1);
  });

  it("a newly known cwd invalidates the cache", async () => {
    await page(h);
    h.cwds.push(SUB);
    await page(h);
    expect(h.reader.calls).toEqual([ROOT, ROOT, SUB]);
  });

  it("a failed read is HistoryUnavailable, reports failing and is not cached", async () => {
    h.reader.failWith = new Error(`ENOENT ${ROOT} secret path`);
    await expect(h.read()).rejects.toBeInstanceOf(HistoryUnavailable);
    await expect(h.read()).rejects.toBeInstanceOf(HistoryUnavailable);
    expect(h.reader.calls).toHaveLength(2);
    expect(h.health).toEqual([false, false]);
    h.reader.failWith = null;
    await page(h);
    expect(h.health).toEqual([false, false, true]);
    const failed = h.logLines.filter((l) => l.includes('"history_failed"'));
    expect(failed).toHaveLength(2);
    expect(failed.join("")).not.toContain("secret");
    expect(h.logLines.join("")).not.toContain(ROOT);
  });
});
