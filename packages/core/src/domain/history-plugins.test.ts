import type { OpArgs, OpValue } from "@agent-hub/contract/provider/v2";
import { beforeEach, describe, expect, it } from "vitest";
import { claudeHistory } from "../../test/support/history-sources.ts";
import { FakeTranscriptReader } from "../../test/support/transcript.ts";
import { ApiError } from "../api/errors.ts";
import { createLogger } from "../log.ts";
import type { SessionRecord } from "../store/sessions.ts";
import {
  HISTORY_MAX_ITEMS,
  HISTORY_MAX_PAGES,
  type HistoryPlugins,
  HistoryUnavailable,
  ProjectHistory,
} from "./history.ts";

const DAY = 24 * 3_600_000;
const ROOT = "/tmp/ah-p14/proj";
const NOW = Date.UTC(2026, 11, 19, 12, 0, 0);

type Listed = OpValue<"history.list">;
type Row = Listed["items"][number];

function row(id: string, ageMs: number, extra: Partial<Row> = {}): Row {
  return {
    sessionId: id,
    cwd: ROOT,
    title: `T ${id}`,
    state: "asleep",
    lastActivityAt: new Date(NOW - ageMs).toISOString() as Row["lastActivityAt"],
    createdAt: null,
    gitBranch: null,
    ...extra,
  };
}

function claudeEntry(id: string, ageMs: number) {
  return {
    sessionId: id,
    title: `C ${id}`,
    customTitle: `C ${id}`,
    summary: null,
    lastModified: NOW - ageMs,
    createdAt: null,
    gitBranch: null,
    cwd: ROOT,
  };
}

interface Rig {
  history: ProjectHistory;
  reader: FakeTranscriptReader;
  /** Pages each provider answers, by cursor ("" is the first page); a function may throw or hang. */
  pages: Map<string, (args: OpArgs<"history.list">) => Promise<Listed>>;
  connected: string[];
  calls: Array<{ provider: string; cursor: string | undefined }>;
  logs: string[];
  clock: { now: number };
  ids(): Promise<string[]>;
  page(): Promise<{ ids: string[]; incomplete?: string[]; loading?: string[] }>;
}

function setup(
  options: {
    readMs?: number;
    waitMs?: number;
    unprefixed?: string[];
    first?: string;
    firstReadMs?: number;
  } = {},
): Rig {
  const reader = new FakeTranscriptReader();
  const pages = new Map<string, (args: OpArgs<"history.list">) => Promise<Listed>>();
  const connected = ["ref"];
  const calls: Rig["calls"] = [];
  const logs: string[] = [];
  const clock = { now: NOW };
  const unprefixed = new Set(options.unprefixed ?? []);
  const claude = claudeHistory(reader);
  const plugins: HistoryPlugins = {
    first: () => options.first ?? "claude",
    providers: () => ["claude", ...connected],
    list: (provider, args) => {
      if (provider === "claude") return claude.list(provider, args);
      calls.push({ provider, cursor: args.cursor });
      const answer = pages.get(provider);
      if (!answer) return Promise.resolve({ items: [], nextCursor: null });
      return answer(args);
    },
    coreId: (provider, own) =>
      provider === "claude" || unprefixed.has(provider) ? own : `${provider}:${own}`,
    ownId: (provider, id) =>
      provider === "claude" || unprefixed.has(provider)
        ? id
        : id.startsWith(`${provider}:`)
          ? id.slice(provider.length + 1)
          : null,
  };
  const history = new ProjectHistory({
    project: (projectId) =>
      projectId === "prj_A" ? { projectId, rootPath: ROOT, ignoredFolders: ["ignored"] } : null,
    knownCwds: () => [],
    session: () => undefined,
    historyMs: 90 * DAY,
    log: createLogger({ dir: null, mirrorToStderr: true, stderr: (l) => logs.push(l) }),
    clock: () => clock.now,
    defaultProvider: "claude",
    plugins,
    pluginWaitMs: options.waitMs ?? 20,
    ...(options.readMs === undefined ? {} : { pluginReadMs: options.readMs }),
    ...(options.firstReadMs === undefined ? {} : { firstReadMs: options.firstReadMs }),
  });
  const rig: Rig = {
    history,
    reader,
    pages,
    connected,
    calls,
    logs,
    clock,
    async page() {
      const result = await history.read("prj_A", { limit: 200, cursor: null, now: clock.now });
      if (result === "project_not_found") throw new Error("not found");
      return {
        ids: result.items.map((item) => item.sessionId),
        ...(result.incomplete ? { incomplete: result.incomplete } : {}),
        ...(result.loading ? { loading: result.loading } : {}),
      };
    },
    async ids() {
      return (await rig.page()).ids;
    },
  };
  return rig;
}

const once = (items: Row[]) => async () => ({ items, nextCursor: null });

describe("history of other providers (FB-49 P14)", () => {
  let r: Rig;
  beforeEach(() => {
    r = setup();
  });

  it("merges Claude's and a plugin's sessions newest first, each naming its provider", async () => {
    r.reader.set(ROOT, [claudeEntry("c1", 2000), claudeEntry("c2", 6000)]);
    r.pages.set("ref", once([row("p1", 1000), row("p2", 4000)]));
    const result = await r.history.read("prj_A", { limit: 50, cursor: null, now: NOW });
    if (result === "project_not_found") throw new Error("no");
    expect(result.items.map((i) => [i.sessionId, i.provider])).toEqual([
      ["ref:p1", "ref"],
      ["c1", "claude"],
      ["ref:p2", "ref"],
      ["c2", "claude"],
    ]);
    expect(result.items[0]).toMatchObject({ projectId: "prj_A", state: "asleep", title: "T p1" });
  });

  it("pages over the merge with the keyset cursor", async () => {
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    r.pages.set("ref", once([row("p1", 1000), row("p2", 3000)]));
    const first = await r.history.read("prj_A", { limit: 2, cursor: null, now: NOW });
    if (first === "project_not_found") throw new Error("no");
    expect(first.items.map((i) => i.sessionId)).toEqual(["ref:p1", "c1"]);
    const second = await r.history.read("prj_A", { limit: 2, cursor: first.nextCursor, now: NOW });
    if (second === "project_not_found") throw new Error("no");
    expect(second.items.map((i) => i.sessionId)).toEqual(["ref:p2"]);
    expect(second.nextCursor).toBeNull();
  });

  it("follows nextCursor to the end of the plugin's list", async () => {
    r.pages.set("ref", async (args) =>
      args.cursor === undefined
        ? { items: [row("a", 1000)], nextCursor: "n1" }
        : { items: [row("b", 2000)], nextCursor: null },
    );
    expect(await r.ids()).toEqual(["ref:a", "ref:b"]);
    expect(r.calls.map((c) => c.cursor)).toEqual([undefined, "n1"]);
  });

  it("stops at an endless or repeating cursor and at the page bound", async () => {
    let n = 0;
    r.pages.set("ref", async () => {
      n += 1;
      return { items: [row(`s${n}`, n * 1000)], nextCursor: `c${n}` };
    });
    expect((await r.ids()).length).toBe(HISTORY_MAX_PAGES);
    r = setup();
    r.pages.set("ref", async () => ({ items: [row("same", 1000)], nextCursor: "again" }));
    expect(await r.ids()).toEqual(["ref:same"]);
    expect(r.calls.length).toBe(2);
  });

  it("stops at the item bound", async () => {
    let n = 0;
    r.pages.set("ref", async () => {
      const items = Array.from({ length: 200 }, () => {
        n += 1;
        return row(`s${n}`, n * 10);
      });
      return { items, nextCursor: `c${n}` };
    });
    await r.ids();
    expect(r.calls.length).toBe(HISTORY_MAX_ITEMS / 200);
    expect(r.logs.join("\n")).toContain('"truncated":true');
  });

  it("stops early once a newest-first page reaches back past historyDays", async () => {
    r.pages.set("ref", async (args) =>
      args.cursor === undefined
        ? { items: [row("a", 1000), row("old", 100 * DAY)], nextCursor: "n1" }
        : { items: [row("never", 200 * DAY)], nextCursor: null },
    );
    expect(await r.ids()).toEqual(["ref:a"]);
    expect(r.calls.length).toBe(1);
  });

  it("keeps reading when the plugin's order is not newest first", async () => {
    r.pages.set("ref", async (args) =>
      args.cursor === undefined
        ? { items: [row("old", 100 * DAY), row("new", 1000)], nextCursor: "n1" }
        : { items: [row("late", 2000)], nextCursor: null },
    );
    expect(await r.ids()).toEqual(["ref:new", "ref:late"]);
  });

  it("drops entries that are not the provider's own, outside the root or in an ignored folder", async () => {
    r.pages.set(
      "ref",
      once([
        row("ok", 1000),
        row("sub", 1500, { cwd: `${ROOT}/sub` }),
        row("out", 2000, { cwd: "/tmp/ah-p14/other" }),
        row("hidden", 3000, { cwd: `${ROOT}/ignored/x` }),
        row("badtime", 4000, { lastActivityAt: "not a time" as Row["lastActivityAt"] }),
        row("dots", 4500, { cwd: `${ROOT}/sub/../sub` }),
        row("slash", 4600, { cwd: `${ROOT}/sub/` }),
      ]),
    );
    expect(await r.ids()).toEqual(["ref:ok", "ref:sub", "ref:slash"]);
  });

  it("never lets a plugin without its own prefix shadow another provider's id", async () => {
    r = setup({ unprefixed: ["ref"] });
    r.reader.set(ROOT, [claudeEntry("shared", 2000)]);
    r.pages.set("ref", once([row("shared", 1000), row("other", 1500)]));
    expect(await r.ids()).toEqual(["shared"]);
  });

  it("a failing plugin leaves the default list, names itself incomplete, logs id and code only", async () => {
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    r.pages.set("ref", async () => {
      throw new ApiError(502, "channel_failed", "secret title text");
    });
    expect(await r.page()).toEqual({ ids: ["c1"], incomplete: ["ref"] });
    const log = r.logs.join("\n");
    expect(log).toContain("history_plugin_failed");
    expect(log).toContain("ref");
    expect(log).toContain("channel_failed");
    expect(log).not.toContain("secret");
  });

  it("remembers a failed read for 30 s instead of trying on every request", async () => {
    r.pages.set("ref", async () => {
      throw new Error("down");
    });
    await r.page();
    await r.page();
    await r.page();
    expect(r.calls.length).toBe(1);
    r.clock.now += HOUR_PAST_CACHE;
    await r.page();
    expect(r.calls.length).toBe(2);
  });

  it("serves the last good list when a re-read fails, still incomplete, until forgotten", async () => {
    r.pages.set("ref", once([row("p1", 1000)]));
    expect((await r.page()).ids).toEqual(["ref:p1"]);
    r.pages.set("ref", async () => {
      throw new Error("down");
    });
    r.clock.now += HOUR_PAST_CACHE;
    expect(await r.page()).toEqual({ ids: ["ref:p1"], incomplete: ["ref"] });
    r.history.forgetProvider("ref");
    expect(await r.page()).toEqual({ ids: [], incomplete: ["ref"] });
  });

  it("answers after the short wait with the plugin still loading, and the read fills the cache", async () => {
    r = setup({ waitMs: 10 });
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    let release: () => void = () => {};
    r.pages.set(
      "ref",
      () =>
        new Promise<Listed>((resolve) => {
          release = () => resolve({ items: [row("p1", 1000)], nextCursor: null });
        }),
    );
    expect(await r.page()).toEqual({ ids: ["c1"], incomplete: ["ref"], loading: ["ref"] });
    release();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await r.page()).toEqual({ ids: ["ref:p1", "c1"] });
    expect(r.calls.length).toBe(1);
  });

  it("a slow plugin is cut off at its deadline; its page loop ends with it", async () => {
    r = setup({ readMs: 40, waitMs: 5 });
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    let calls = 0;
    r.pages.set("ref", async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { items: [row(`s${calls}`, calls * 1000)], nextCursor: `c${calls}` };
    });
    expect((await r.page()).ids).toEqual(["c1"]);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const after = calls;
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(calls).toBe(after);
    expect(calls).toBeLessThanOrEqual(3);
    expect(r.logs.join("\n")).toContain("timeout");
    expect(await r.page()).toEqual({ ids: ["c1"], incomplete: ["ref"] });
  });

  it("the default provider failing shows the plugins' sessions, or is history_unavailable with none", async () => {
    r.reader.failWith = new Error("boom");
    r.pages.set("ref", once([row("p1", 1000)]));
    expect(await r.page()).toEqual({ ids: ["ref:p1"], incomplete: ["claude"] });
    r.history.forgetProvider("ref");
    r.pages.set("ref", once([]));
    await expect(r.ids()).rejects.toBeInstanceOf(HistoryUnavailable);
  });

  it("a plugin's failure alone is never history_unavailable", async () => {
    r.reader.set(ROOT, []);
    r.pages.set("ref", async () => {
      throw new Error("down");
    });
    expect(await r.page()).toEqual({ ids: [], incomplete: ["ref"] });
  });

  it("caches per project and provider for 30 s and drops a provider that goes away", async () => {
    r.pages.set("ref", once([row("p1", 1000)]));
    await r.ids();
    await r.ids();
    expect(r.calls.length).toBe(1);
    r.history.forgetProvider("ref");
    await r.ids();
    expect(r.calls.length).toBe(2);
    r.clock.now += HOUR_PAST_CACHE;
    await r.ids();
    expect(r.calls.length).toBe(3);
  });

  it("FB-94: the first provider's whole read has one deadline, then the others still show", async () => {
    r = setup({ first: "ref", firstReadMs: 60 });
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    let calls = 0;
    r.pages.set("ref", async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return { items: [row(`s${calls}`, calls * 1000)], nextCursor: `c${calls}` };
    });
    expect(await r.page()).toEqual({ ids: ["c1"], incomplete: ["ref"] });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const after = calls;
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(calls).toBe(after);
    expect(r.logs.join("\n")).toContain("timeout");
  });

  it("FB-94: a provider that goes away drops its own first list, and no other's", async () => {
    r = setup({ first: "ref" });
    r.pages.set("ref", once([row("p1", 1000)]));
    await r.ids();
    r.history.forgetProvider("claude");
    await r.ids();
    expect(r.calls.length).toBe(1);
    r.history.forgetProvider("ref");
    await r.ids();
    expect(r.calls.length).toBe(2);
  });

  it("shares one read between concurrent requests", async () => {
    r.pages.set("ref", once([row("p1", 1000)]));
    await Promise.all([r.ids(), r.ids(), r.ids()]);
    expect(r.calls.length).toBe(1);
  });

  it("shows nothing of a provider that disconnected, even while its cache lives", async () => {
    r.pages.set("ref", once([row("p1", 1000)]));
    expect(await r.ids()).toEqual(["ref:p1"]);
    r.connected.length = 0;
    expect(await r.ids()).toEqual([]);
  });

  it("locates a plugin's session by its prefix, in the plugin's list only", async () => {
    r.reader.set(ROOT, [claudeEntry("c1", 2000)]);
    r.pages.set("ref", once([row("p1", 1000, { cwd: `${ROOT}/sub` })]));
    const project = { projectId: "prj_A", rootPath: ROOT };
    expect(r.history.providerOfId("ref:p1")).toBe("ref");
    expect(r.history.providerOfId("c1")).toBeNull();
    expect(await r.history.locate("ref:p1", [project])).toMatchObject({
      projectId: "prj_A",
      dir: `${ROOT}/sub`,
    });
    expect(await r.history.locate("ref:nope", [project])).toBeNull();
    expect(await r.history.locate("c1", [project])).toMatchObject({
      projectId: "prj_A",
      dir: ROOT,
    });
  });

  it("locates a prefixed id by asking only that provider, to the first hit", async () => {
    r.pages.set("ref", once([row("p1", 1000)]));
    const projects = ["a", "b", "c", "d", "e", "f"].map((n) => ({
      projectId: `prj_${n}`,
      rootPath: ROOT,
    }));
    expect(await r.history.locate("ref:p1", projects)).toMatchObject({ projectId: "prj_a" });
    expect(r.reader.calls).toEqual([]);
    // First chunk of four is asked, the rest never.
    expect(r.calls.length).toBe(4);
  });
});

const HOUR_PAST_CACHE = 3_600_000;

describe("FB-123: a removed, live session of another computer", () => {
  const PC = "m_pc";
  const THERE = "/home/u/proj";
  const listed = (id: string, ageMs: number) => row(id, ageMs, { cwd: THERE });

  function record(id: string, ageMs: number, extra: Partial<SessionRecord> = {}): SessionRecord {
    return {
      sessionId: `${PC}:${id}`,
      provider: PC,
      projectId: "prj_A",
      cwd: `${THERE}/sub`,
      relativeCwd: "sub",
      title: `R ${id}`,
      hubTitle: null,
      origin: "ide",
      state: "idle",
      live: true,
      removedAt: NOW - 100,
      lastActivityAt: NOW - ageMs,
      ...extra,
    } as SessionRecord;
  }

  function machine(records: SessionRecord[], rows: Row[] | "offline") {
    const connected = [PC];
    const history = new ProjectHistory({
      project: () => ({ projectId: "prj_A", rootPath: THERE, owner: PC }),
      knownCwds: () => [],
      session: (id) => records.find((one) => one.sessionId === id),
      removedLive: () => records.filter((one) => one.live && one.removedAt !== null),
      historyMs: 90 * DAY,
      clock: () => NOW,
      defaultProvider: "claude",
      pluginWaitMs: 20,
      plugins: {
        first: () => "claude",
        providers: (owner) => (owner === PC ? connected : ["claude", ...connected]),
        list: async () => {
          if (rows === "offline") throw new ApiError(502, "channel_failed", "offline");
          return { items: rows, nextCursor: null };
        },
        coreId: (provider, own) => `${provider}:${own}`,
        ownId: (provider, id) =>
          id.startsWith(`${provider}:`) ? id.slice(provider.length + 1) : null,
      },
    });
    const read = async (limit = 50, cursor: string | null = null) => {
      const result = await history.read("prj_A", { limit, cursor, now: NOW });
      if (result === "project_not_found") throw new Error("no");
      return result;
    };
    return { read, connected };
  }

  it("is added from the hub's record, sorted and paged with the list", async () => {
    const { read } = machine(
      [record("run", 2000, { createdAt: NOW - 9000 })],
      [listed("a", 1000), listed("b", 3000)],
    );
    const first = await read(2);
    expect(first.items.map((item) => item.sessionId)).toEqual([`${PC}:a`, `${PC}:run`]);
    expect(first.items[1]).toMatchObject({
      title: "R run",
      relativeCwd: "sub",
      state: "asleep",
      removed: true,
      live: true,
      origin: "ide",
      provider: PC,
      lastActivityAt: new Date(NOW - 2000).toISOString(),
      createdAt: new Date(NOW - 9000).toISOString(),
    });
    const second = await read(2, first.nextCursor);
    expect(second.items.map((item) => item.sessionId)).toEqual([`${PC}:b`]);
    expect(second.nextCursor).toBeNull();
  });

  it("is listed once when the other hub lists it too", async () => {
    const { read } = machine([record("run", 2000)], [listed("a", 1000), listed("run", 3000)]);
    const { items } = await read();
    expect(items.map((item) => [item.sessionId, item.live])).toEqual([
      [`${PC}:a`, undefined],
      [`${PC}:run`, true],
    ]);
  });

  it("follows the history's cut and project rules", async () => {
    const { read } = machine(
      [
        record("old", 100 * DAY),
        record("other", 1000, { projectId: "prj_B" }),
        record("outside", 1000, { cwd: "/home/u/elsewhere" }),
        record("shown", 1000, { removedAt: null }),
        record("over", 1000, { live: false }),
      ],
      [],
    );
    expect((await read()).items).toEqual([]);
  });

  it("adds nothing when the read fails or no history of that computer is read", async () => {
    const failed = await machine([record("run", 1000)], "offline").read();
    expect(failed.items).toEqual([]);
    expect(failed.incomplete).toEqual([PC]);
    const gone = machine([record("run", 1000)], []);
    gone.connected.length = 0;
    expect((await gone.read()).items).toEqual([]);
  });
});
